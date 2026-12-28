// issue-triage's set-up steps, read from the workflow and run with bash
// against stubs: the tools each run is given, the sweep's list of issues it
// may dispatch, the start record a dispatched run reads, and the MCP
// server's configuration.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { stubGh, tempDir } from "./helpers/server.mjs";
import { runStep, stepScript } from "./helpers/workflow.mjs";

const FILE = "issue-triage.yml";
const envOf = (file) =>
  Object.fromEntries(
    fs
      .readFileSync(file, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => l.split(/=(.*)/s).slice(0, 2)),
  );

// A sudo stub that copies what `sudo install` installs into installed/.
function sudoStub(t) {
  const bin = tempDir(t);
  const installed = path.join(bin, "installed");
  fs.mkdirSync(installed);
  fs.writeFileSync(
    path.join(bin, "sudo"),
    `#!/bin/bash
[ "$1" = install ] || exit 0
[ "$2" = -d ] && exit 0
args=("$@"); n=\${#args[@]}
cp -- "\${args[n-2]}" "${installed}/$(basename -- "\${args[n-1]}")"
`,
    { mode: 0o755 },
  );
  return { bin, installed };
}

test("the tools step installs and scopes the server to one issue", (t) => {
  const dir = tempDir(t);
  fs.mkdirSync(path.join(dir, ".github/scripts"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".github/scripts/mcp-server.mjs"), "// the server\n");
  const sudo = sudoStub(t);
  const githubEnv = path.join(dir, "github-env");
  fs.writeFileSync(githubEnv, "");
  const script = stepScript(FILE, "Scope the bot's tools to this run");
  const args = {
    PATH: `${sudo.bin}${path.delimiter}${process.env.PATH}`,
    GITHUB_ENV: githubEnv,
    GITHUB_WORKSPACE: "/w",
  };
  for (const number of ["", "0", "8e2"]) {
    const r = runStep(dir, script, { ...args, TRIAGE_ISSUE: number });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.deepEqual(fs.readdirSync(sudo.installed), []);
  }
  const r = runStep(dir, script, { ...args, TRIAGE_ISSUE: "8" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const env = envOf(githubEnv);
  assert.deepEqual(Object.keys(env), ["DENIED", "ALLOWED"]);
  assert.match(env.DENIED, /^Bash,Edit,Write,.*,Read\(\/\/w\/\.git\/\*\*\)$/);
  assert.match(env.ALLOWED, /^Read,Grep,Glob,mcp__agent-kit__view,.*,mcp__agent-kit__comment$/);
  assert.equal(fs.readFileSync(path.join(sudo.installed, "mcp-server.mjs"), "utf8"), "// the server\n");
});

// Root copies the server from the checkout before the checkout's symlinks
// are removed, so a link on its path is refused and nothing is installed.
test("the tools step refuses to install the server through a symlink", (t) => {
  for (const linked of [".github", ".github/scripts", ".github/scripts/mcp-server.mjs"]) {
    const dir = tempDir(t);
    const outside = tempDir(t);
    fs.mkdirSync(path.join(outside, "scripts"), { recursive: true });
    fs.writeFileSync(path.join(outside, "scripts/mcp-server.mjs"), "// elsewhere\n");
    fs.writeFileSync(path.join(outside, "secret"), "token\n");
    if (linked === ".github") fs.symlinkSync(outside, path.join(dir, ".github"));
    else {
      fs.mkdirSync(path.join(dir, ".github"), { recursive: true });
      if (linked === ".github/scripts") fs.symlinkSync(path.join(outside, "scripts"), path.join(dir, ".github/scripts"));
      else {
        fs.mkdirSync(path.join(dir, ".github/scripts"));
        fs.symlinkSync(path.join(outside, "secret"), path.join(dir, ".github/scripts/mcp-server.mjs"));
      }
    }
    const sudo = sudoStub(t);
    const githubEnv = path.join(dir, "github-env");
    fs.writeFileSync(githubEnv, "");
    const r = runStep(dir, stepScript(FILE, "Scope the bot's tools to this run"), {
      PATH: `${sudo.bin}${path.delimiter}${process.env.PATH}`,
      TRIAGE_ISSUE: "8",
      GITHUB_ENV: githubEnv,
      RUNNER_TEMP: "/rt",
      GITHUB_WORKSPACE: "/w",
    });
    assert.equal(r.status, 1, linked);
    assert.ok(
      r.stdout.split("\n").includes(`::error::${linked} is a symlink; the triage server is not installed through one`),
      r.stdout,
    );
    assert.deepEqual(fs.readdirSync(sudo.installed), [], linked);
  }
});

const DAY = 86400 * 1000;
const ago = (days) => new Date(Date.now() - days * DAY).toISOString().replace(/\.\d+Z$/, "Z");

// The sweep's issue listing and per-issue revalidation, followed by the
// handoff to the job that owns the dispatch token.
function sweep(t, issues, { comments = {}, live = {}, permissions = {}, failures = [] } = {}) {
  const dir = tempDir(t);
  const issue = ({ number, login = "maint", type = "User", labels = [], updated = ago(1), pr, state = "open" }) => ({
    number,
    user: { login, type },
    labels: labels.map((name) => ({ name })),
    updated_at: updated,
    state,
    ...(pr ? { pull_request: { url: "x" } } : {}),
  });
  const stub = stubGh(dir, [
    ...failures,
    {
      match: "^api --paginate repos/acme/widgets/issues\\?state=open&per_page=100 --jq",
      json: issues.map(issue),
    },
    ...issues.map((candidate) => ({
      match: `^api --method GET repos/acme/widgets/issues/${candidate.number} --jq`,
      json: issue({ ...candidate, ...live[candidate.number] }),
    })),
    ...Object.entries(comments).map(([number, list]) => ({
      match: `^api --paginate repos/acme/widgets/issues/${number}/comments --jq`,
      json: list,
    })),
    ...Object.entries(permissions).map(([login, response]) => ({
      match: `^api --method GET repos/acme/widgets/collaborators/${login}/permission --jq`,
      ...response,
    })),
    { match: "^api --method GET repos/acme/widgets/collaborators/maint/permission --jq", json: { permission: "write" } },
  ]);
  const githubEnv = path.join(dir, "github-env");
  const output = path.join(dir, "github-output");
  fs.writeFileSync(githubEnv, "");
  fs.writeFileSync(output, "");
  const env = {
    PATH: `${stub.bin}${path.delimiter}${process.env.PATH}`,
    GH_STUB_RULES: stub.rulesFile,
    GH_STUB_LOG: stub.log,
    REPO: "acme/widgets",
    RUNNER_TEMP: dir,
    GITHUB_ENV: githubEnv,
    GITHUB_OUTPUT: output,
  };

  const r = runStep(dir, stepScript(FILE, "List the issues a sweep dispatches"), env);
  const paths = envOf(githubEnv);
  const pass = runStep(dir, stepScript(FILE, "Pass the sweep's dispatches on"), { ...env, ...paths });
  assert.equal(pass.status, 0, pass.stdout + pass.stderr);
  const read = (f) => (fs.existsSync(f) ? fs.readFileSync(f, "utf8") : null);
  const calls = fs
    .readFileSync(stub.log, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l).args.join(" "));
  return {
    ...r,
    eligible: read(paths.ELIGIBLE_ISSUES),
    log: read(paths.DISPATCH_LOG),
    queue: read(paths.DISPATCH_QUEUE),
    handedOff: envOf(output).issues,
    calls,
  };
}

test("the sweep queues needs-triage, unlabelled and stale in-progress issues", (t) => {
  const r = sweep(t, [
    { number: 1, labels: ["needs-triage"] },
    { number: 2, labels: ["bug"] },
    { number: 3, labels: ["triaged"] },
    { number: 4, labels: ["in-progress"], updated: ago(8) },
    { number: 5, labels: ["in-progress"], updated: ago(6) },
    { number: 6, labels: ["needs-triage"], pr: true },
    { number: 7, labels: ["needs-triage"], login: "ci[bot]", type: "Bot" },
    { number: 8, labels: ["needs-operator"] },
  ], { comments: { 4: [] } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.eligible, "1\n2\n4\n");
  assert.equal(r.queue, r.eligible);
  assert.equal(r.log, r.eligible);
  assert.equal(r.handedOff, "1 2 4 ");
});

test("the model-free sweep accounts for 40 unique issues in numerical order", (t) => {
  const dir = tempDir(t);
  const githubEnv = path.join(dir, "github-env");
  const output = path.join(dir, "github-output");
  const reads = path.join(dir, "reads");
  fs.writeFileSync(githubEnv, "");
  fs.writeFileSync(output, "");
  fs.writeFileSync(reads, "");
  const numbers = Array.from({ length: 40 }, (_, i) => i + 1);
  // Simulate the already-filtered API output with a lightweight stub.
  // The smaller eligibility fixtures run the workflow's jq filters.
  fs.writeFileSync(path.join(dir, "gh"), `#!/bin/sh
case "$*" in
  'api --paginate repos/acme/widgets/issues?'*) printf '%s\\n' 40 ${numbers.toReversed().join(" ")} 1 ;;
  'api --method GET repos/acme/widgets/issues/'*)
    printf '%s\\n' "${'$'}{4##*/}" >> "$READS"
    printf 'maint\\neligible\\n' ;;
  'api --method GET repos/acme/widgets/collaborators/maint/permission '*) printf 'write\\n' ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
  for (const file of ["dispatched", "dispatch-queue", "eligible-issues"]) {
    fs.writeFileSync(path.join(dir, file), "old\n");
  }
  const env = {
    PATH: `${dir}${path.delimiter}${process.env.PATH}`,
    REPO: "acme/widgets",
    RUNNER_TEMP: dir,
    GITHUB_ENV: githubEnv,
    GITHUB_OUTPUT: output,
    READS: reads,
  };
  const r = runStep(dir, stepScript(FILE, "List the issues a sweep dispatches"), env);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const files = envOf(githubEnv);
  const expected = numbers.join("\n") + "\n";
  for (const file of [reads, files.DISPATCH_LOG, files.DISPATCH_QUEUE, files.ELIGIBLE_ISSUES]) {
    assert.equal(fs.readFileSync(file, "utf8"), expected);
  }
  const pass = runStep(dir, stepScript(FILE, "Pass the sweep's dispatches on"), { ...env, ...files });
  assert.equal(pass.status, 0, pass.stdout + pass.stderr);
  assert.equal(envOf(output).issues, numbers.join(" ") + " ");
});

test("revalidation skips closed, claimed, triaged, bot-authored and pull-request records", (t) => {
  const r = sweep(t, Array.from({ length: 6 }, (_, i) => ({ number: i + 1 })), {
    live: {
      1: { state: "closed" },
      2: { labels: ["in-progress"] },
      3: { labels: ["triaged"] },
      4: { type: "Bot" },
      5: { pr: true },
    },
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.log, "1\n2\n3\n4\n5\n6\n");
  assert.equal(r.queue, "6\n");
  assert.equal(r.handedOff, "6 ");
  for (let i = 1; i <= 5; i++) assert.ok(r.stdout.includes(`not dispatched: #${i} `));
});

test("the sweep skips read-only authors and permission lookups that return 404", (t) => {
  const r = sweep(t, [
    { number: 1 },
    { number: 2, login: "reader", labels: ["needs-triage"] },
    { number: 3, login: "missing", labels: ["needs-triage"] },
    { number: 4 },
  ], {
    permissions: {
      reader: { json: { permission: "read" } },
      missing: { status: 1, stderr: "gh: Not Found (HTTP 404)\n" },
    },
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.stderr, "");
  assert.equal(r.eligible, "1\n2\n3\n4\n");
  assert.equal(r.log, "1\n2\n3\n4\n");
  assert.equal(r.queue, "1\n4\n");
  assert.equal(r.handedOff, "1 4 ");
  assert.match(r.stdout, /^not dispatched: #2 author lacks write access$/m);
  assert.match(r.stdout, /^not dispatched: #3 author lacks write access$/m);
});

test("the sweep fails on a permission error other than 404 and hands off only previously validated issues", (t) => {
  const error = "gh: Bad Gateway (HTTP 502)\n";
  const r = sweep(t, [
    { number: 1 },
    { number: 2, login: "unavailable", labels: ["needs-triage"] },
    { number: 3 },
  ], {
    permissions: { unavailable: { status: 1, stderr: error } },
  });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.equal(r.stderr, error);
  assert.equal(r.eligible, "1\n2\n3\n");
  assert.equal(r.log, "1\n");
  assert.equal(r.queue, "1\n");
  assert.equal(r.handedOff, "1 ");
  assert.equal(r.calls.at(-1), "api --method GET repos/acme/widgets/collaborators/unavailable/permission --jq .permission");
});

test("a stale in-progress issue already warned by the bot is not dispatched again", (t) => {
  const warning = (login, body) => ({ id: 1, user: { login }, body });
  const stale = (number, labels = ["in-progress"]) => ({ number, labels, updated: ago(8) });
  const r = sweep(t, [stale(1), stale(2), stale(3), stale(4), stale(5, ["in-progress", "needs-triage"])], {
    comments: {
      1: [warning("github-actions[bot]", "## Triage: stale claim\n\nNo activity.")],
      2: [warning("someone", "## Triage: stale claim\n")],
      3: [warning("github-actions[bot]", "Quoting: ## Triage: stale claim")],
      4: [],
    },
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.queue, "2\n3\n4\n5\n");
  assert.equal(r.log, "1\n2\n3\n4\n5\n");
  assert.match(r.stdout, /not dispatched: #1 already has a stale claim warning/);
  // needs-triage asks for a fresh triage, so the sweep skips reading comments.
  assert.ok(!r.calls.some((c) => c.includes("issues/5/comments")));
});

test("the sweep fails on issue and comment API failures and passes only validated entries", (t) => {
  for (const match of ["^api --method GET repos/acme/widgets/issues/2 ", "^api --paginate repos/acme/widgets/issues/2/comments "]) {
    const r = sweep(t, [{ number: 1 }, { number: 2, labels: ["in-progress"], updated: ago(8) }], {
      failures: [{ match, status: 1, stderr: "gh: Bad Gateway (HTTP 502)\n" }],
    });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /HTTP 502/);
    assert.equal(r.eligible, "1\n2\n");
    assert.equal(r.log, "1\n");
    assert.equal(r.handedOff, "1 ");
  }
});

test("a failed paginated listing queues nothing even if a page returned issue numbers", (t) => {
  const r = sweep(t, [{ number: 1 }], {
    failures: [{ match: "^api --paginate", status: 1, stdout: "1\n", stderr: "gh: Bad Gateway (HTTP 502)\n" }],
  });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /HTTP 502/);
  assert.equal(r.log, "");
  assert.equal(r.handedOff, "");
  assert.equal(r.calls.length, 1);
});

// GNU date reads -d; macOS's does not, and the runner's is GNU's.
const gnuDate = spawnSync("date", ["-u", "-d", "2026-01-01T00:00:00Z", "+%s"]).status === 0;

// The start record, for an event (workflow_dispatch or issues) on issue
// TRIAGE_ISSUE whose labels and last update the API returns.
function started(t, { event, issue = "8", labels = [], updated = ago(1) }) {
  const dir = tempDir(t);
  const stub = stubGh(dir, [
    {
      match: "^api --method GET repos/acme/widgets/issues/8 --jq",
      json: { labels: labels.map((name) => ({ name })), updated_at: updated },
    },
  ]);
  const githubEnv = path.join(dir, "github-env");
  fs.writeFileSync(githubEnv, "");
  const script = stepScript(FILE, "Record when the run started").replaceAll("${{ github.event_name }}", event);
  const r = runStep(dir, script, {
    PATH: `${stub.bin}${path.delimiter}${process.env.PATH}`,
    GH_STUB_RULES: stub.rulesFile,
    GH_STUB_LOG: stub.log,
    REPO: "acme/widgets",
    TRIAGE_ISSUE: issue,
    GITHUB_ENV: githubEnv,
  });
  return { ...r, env: envOf(githubEnv), calls: fs.readFileSync(stub.log, "utf8").split("\n").filter(Boolean).length };
}

test("a dispatched run records a re-triage and a stale claim; other runs record neither", { skip: !gnuDate && "needs GNU date" }, (t) => {
  for (const [name, over, retriage, stale, calls] of [
    ["a dispatch of a needs-triage issue", { event: "workflow_dispatch", labels: ["needs-triage"] }, "true", "false", 1],
    ["a dispatch of a stale in-progress issue", { event: "workflow_dispatch", labels: ["in-progress"], updated: ago(8) }, "false", "true", 1],
    ["a dispatch of a recent in-progress issue", { event: "workflow_dispatch", labels: ["in-progress"], updated: ago(6) }, "false", "false", 1],
    ["a dispatch of an old issue not in progress", { event: "workflow_dispatch", labels: ["bug"], updated: ago(8) }, "false", "false", 1],
    ["an issue event", { event: "issues", labels: ["needs-triage", "in-progress"], updated: ago(8) }, "false", "false", 0],
    ["a sweep", { event: "workflow_dispatch", issue: "" }, "false", "false", 0],
  ]) {
    const r = started(t, over);
    assert.equal(r.status, 0, `${name}: ${r.stdout}${r.stderr}`);
    assert.match(r.env.STARTED ?? "", /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/, name);
    assert.equal(r.env.RETRIAGE, retriage, name);
    assert.equal(r.env.STALE, stale, name);
    assert.equal(r.calls, calls, name);
  }
});

test("the server's configuration carries the vouched hash only when the gate set one, and the token in a private file", (t) => {
  for (const vouched of ["", "abc123"]) {
    const dir = tempDir(t);
    const githubEnv = path.join(dir, "github-env");
    fs.writeFileSync(githubEnv, "");
    const r = runStep(dir, stepScript(FILE, "Write the model's settings and the MCP server's configuration"), {
      GH_TOKEN: "tok",
      RUNNER_TEMP: dir,
      GITHUB_ENV: githubEnv,
      REPO: "acme/widgets",
      TRIAGE_ISSUE: "8",
      VOUCHED_TEXT_SHA256: vouched,
    });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const env = JSON.parse(envOf(githubEnv).MCP_CONFIG).mcpServers["agent-kit"].env;
    assert.equal(env.VOUCHED_TEXT_SHA256, vouched || undefined, JSON.stringify(vouched));
    const token = path.join(dir, "gh-token");
    assert.equal(fs.readFileSync(token, "utf8"), "tok");
    assert.equal(fs.statSync(token).mode & 0o777, 0o600);
  }
});

test(".git comes back only when it was moved out and nothing took its place", (t) => {
  const script = stepScript(FILE, "Put .git back in the checkout");
  for (const [name, saved, present, want] of [
    ["moved out", true, false, { git: "saved", temp: false }],
    ["never moved", false, false, { git: null, temp: false }],
    ["a .git there already", true, true, { git: "present", temp: true }],
  ]) {
    const dir = tempDir(t);
    const temp = path.join(dir, "temp");
    fs.mkdirSync(temp);
    if (saved) fs.mkdirSync(path.join(temp, "checkout-git")), fs.writeFileSync(path.join(temp, "checkout-git", "HEAD"), "saved");
    if (present) fs.mkdirSync(path.join(dir, ".git")), fs.writeFileSync(path.join(dir, ".git", "HEAD"), "present");
    const r = runStep(dir, script, { RUNNER_TEMP: temp });
    assert.equal(r.status, 0, `${name}: ${r.stdout}${r.stderr}`);
    const head = path.join(dir, ".git", "HEAD");
    assert.equal(fs.existsSync(head) ? fs.readFileSync(head, "utf8") : null, want.git, name);
    assert.equal(fs.existsSync(path.join(temp, "checkout-git")), want.temp, name);
    assert.equal(fs.existsSync(path.join(dir, ".git", "checkout-git")), false, name);
  }
});

test("the token and the private names are removed", (t) => {
  const dir = tempDir(t);
  for (const f of ["gh-token", "private-repo-names", "other"]) fs.writeFileSync(path.join(dir, f), "x");
  const r = runStep(dir, stepScript(FILE, "Remove the token file"), { RUNNER_TEMP: dir });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f !== "step.sh").sort(), ["other"]);
});
