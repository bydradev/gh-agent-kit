// The settings job of each workflow: its first step, which reads
// .github/gh-agent-kit.yml from the default branch and the repository
// variables, run against the stub gh; the checks that the five copies of
// it agree with each other, with the workflows' jobs and with the setup
// guide; the validation steps' errors naming a setting's source; and the
// review's skip steps, which now look past runs whose review job was
// skipped.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { ghCalls, root, stubGh, tempDir } from "./helpers/server.mjs";
import { needsBash4, oneError, runStep, stepScript } from "./helpers/workflow.mjs";
import { ifOf, jobOutputs, value } from "./helpers/expression.mjs";

const READ = "Read the settings file and variables";
const WORKFLOWS = {
  "pr-review.yml": { job: "review", switch: "KIT_REVIEW_MODE" },
  "security-scan.yml": { job: "security", switch: "KIT_SECURITY_SCAN" },
  "issue-triage.yml": { job: "triage", switch: "KIT_ISSUE_TRIAGE" },
  "kit-update-check.yml": { job: "check", switch: "KIT_UPDATE_CHECK" },
  "pr-issue-link.yml": { job: "link", switch: "KIT_ISSUE_LINK_CHECK" },
};
const CONTENTS = "^api repos/acme/widgets/contents/\\.github/gh-agent-kit\\.yml ";

function workflow(file) {
  return fs.readFileSync(path.join(root, ".github/workflows", file), "utf8");
}

// The names listed under the settings job's SETTINGS.
function settingsNames(text) {
  const m = text.match(/\n {6}SETTINGS: >-\n((?: {8}KIT_\w+\n)+)/);
  assert.ok(m, "no SETTINGS list");
  return m[1].trim().split(/\s+/);
}

function knownNames() {
  const m = stepScript("pr-review.yml", READ).match(/^known=\(\n([\s\S]*?)\n\)$/m);
  assert.ok(m, "no known list");
  return m[1].trim().split(/\s+/);
}

// The read step against a stub gh that serves `file` (a string), a 404
// (null) or the given rule.
function read(
  t,
  { file = null, vars = {}, settings = "KIT_REVIEW_MODE KIT_REVIEW_MAX_TURNS", rule } = {},
) {
  const dir = tempDir(t);
  const contents =
    rule ??
    (file === null
      ? { match: CONTENTS, stderr: "gh: Not Found (HTTP 404)\n", status: 1 }
      : {
          match: CONTENTS,
          json: {
            type: "file",
            size: Buffer.byteLength(file),
            content: Buffer.from(file).toString("base64"),
          },
        });
  const stub = stubGh(dir, [contents]);
  const envFile = path.join(dir, "github-env");
  fs.writeFileSync(envFile, "");
  const r = runStep(dir, stepScript("pr-review.yml", READ), {
    PATH: `${stub.bin}${path.delimiter}${process.env.PATH}`,
    GH_STUB_RULES: stub.rulesFile,
    GH_STUB_LOG: stub.log,
    GITHUB_ENV: envFile,
    REPO: "acme/widgets",
    VARS: JSON.stringify(vars),
    SETTINGS: settings,
  });
  const env = Object.fromEntries(
    fs
      .readFileSync(envFile, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => l.split(/=(.*)/s).slice(0, 2)),
  );
  return { ...r, env, calls: ghCalls(stub) };
}

test("the five workflows run the same read step, over names it knows", () => {
  const script = stepScript("pr-review.yml", READ);
  const known = knownNames();
  for (const [file, { job, switch: name }] of Object.entries(WORKFLOWS)) {
    assert.equal(
      stepScript(file, READ),
      script,
      `${file}'s read step differs from pr-review.yml's`,
    );
    const text = workflow(file);
    const names = settingsNames(text);
    assert.equal(names[0], name, `${file}: the switch comes first`);
    for (const n of names) {
      assert.ok(known.includes(n), `${file}: ${n} is not in the known list`);
      // Each is an output of the settings job and, but for the update
      // check, which reads only its switch, taken by the main job's first
      // step (or read there when the settings job was skipped). The
      // issue-link check has no settings job: its one job reads them.
      if (file === "pr-issue-link.yml") continue;
      assert.ok(
        text.includes(`      ${n}: \${{ steps.pass.outputs.${n} }}\n`),
        `${file}: no output ${n}`,
      );
      if (file !== "kit-update-check.yml" && file !== "pr-issue-link.yml")
        assert.ok(
          text.includes(`          echo "${n}=\${{ needs.settings.outputs.${n} }}" >> "$GITHUB_ENV"\n`),
          `${file}: the main job does not take ${n} from the settings job`,
        );
    }
    const main = text.slice(text.indexOf(`\n  ${job}:\n`));
    if (file === "pr-issue-link.yml") {
      // One job: it reads the settings itself, first, and checks the body
      // only when its switch is on.
      const steps = [...main.matchAll(/^ {6}- name: (.*)$/gm)].map((m) => m[1]);
      assert.equal(steps[0], READ, file);
      assert.doesNotMatch(text, /\n {2}settings:\n|needs\.settings/, file);
    } else {
    // The main job waits for the settings and takes its switch from them
    // (or reads it itself when the settings job was skipped).
    assert.match(main, /\n {4}needs: settings\n(?: {4}#.*\n)* {4}if: /, file);
    assert.match(main, /needs\.settings\.outputs\./, file);
    if (file !== "kit-update-check.yml")
      assert.match(main, /needs\.settings\.result == 'skipped'/, file);
    // A newer run cancels an older one still reading its settings, so the
    // older one's main job cannot start after the newer one's.
    if (file !== "kit-update-check.yml")
      assert.match(
        text,
        new RegExp(
          `\n {4}name: ${file.slice(0, -4)} settings\n(?: {4}#.*\n)* {4}concurrency:\n {6}group: ${file.slice(0, -4)}-settings-`,
        ),
        file,
      );
    }
    // The only KIT_ variables read directly are the switch and the timeout in
    // job if:s, for the early skip and the consolidation; the rest go through
    // the settings job.
    const direct = [...new Set([...text.matchAll(/vars\.(KIT_[A-Z_]+)/g)].map((m) => m[1]))].sort();
    assert.deepEqual(
      direct,
      {
        "pr-review.yml": ["KIT_REVIEW_MODE", "KIT_REVIEW_TIMEOUT_MINUTES"],
        "security-scan.yml": ["KIT_SECURITY_SCAN", "KIT_SECURITY_TIMEOUT_MINUTES"],
        "issue-triage.yml": ["KIT_ISSUE_TRIAGE", "KIT_TRIAGE_TIMEOUT_MINUTES"],
        "pr-issue-link.yml": ["KIT_ISSUE_LINK_CHECK"],
      }[file] ?? [],
      file,
    );
  }
  // Together the workflows read every name the step knows.
  const used = Object.keys(WORKFLOWS).flatMap((f) => settingsNames(workflow(f)));
  assert.deepEqual([...used].sort(), [...known].sort());
});

// The runner has bash 5, so the test workflow never skips a bash 4 step test.
test("on Linux, every step test runs with a bash 4+", {
  skip: process.platform !== "linux" && "only the runner's platform is held to it",
}, () => {
  assert.equal(needsBash4, false);
});

test("the setup guide lists exactly the settings the step knows", () => {
  const guide = fs.readFileSync(path.join(root, "docs/setup.md"), "utf8");
  const listed = new Set();
  for (const m of guide.matchAll(/^\| `(KIT_\w+)` \| (?!Secret)/gm)) listed.add(m[1]);
  assert.deepEqual([...listed].sort(), [...knownNames()].sort());
});

test("a --- is skipped only before the first setting", { skip: needsBash4 }, (t) => {
  const r = read(t, { file: "KIT_REVIEW_MODE: open\n---\n" });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /\.github\/gh-agent-kit\.yml line 2 is not a NAME: value line/);
  oneError(r.stdout);
});

test("the file sets what no variable does, and a variable wins", { skip: needsBash4 }, (t) => {
  const file = [
    "# kit settings",
    "---",
    "KIT_REVIEW_MODE: open # on open only",
    'KIT_REVIEW_MAX_TURNS: "120"',
    "KIT_REVIEW_EFFORT:",
    "KIT_REVIEW_MODEL: 'claude-opus-5-5'\r",
    "",
  ].join("\n");
  const r = read(t, {
    file,
    vars: { KIT_REVIEW_MODEL: "claude-sonnet-5-5", OTHER: "x" },
    settings:
      "KIT_REVIEW_MODE KIT_REVIEW_MAX_TURNS KIT_REVIEW_EFFORT KIT_REVIEW_MODEL KIT_REVIEW_PROVIDER",
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.env.KIT_REVIEW_MODE, "open");
  assert.equal(r.env.FROM_KIT_REVIEW_MODE, ".github/gh-agent-kit.yml line 3");
  assert.equal(r.env.KIT_REVIEW_MAX_TURNS, "120");
  assert.equal(r.env.KIT_REVIEW_EFFORT, "");
  assert.equal(r.env.FROM_KIT_REVIEW_EFFORT, "unset");
  assert.equal(r.env.KIT_REVIEW_MODEL, "claude-sonnet-5-5");
  assert.equal(r.env.FROM_KIT_REVIEW_MODEL, "the repository variable");
  assert.equal(r.env.KIT_REVIEW_PROVIDER, "");
  assert.equal(r.env.OTHER, undefined, "a name outside SETTINGS is not passed on");
  // Read from the contents API's default ref: no ref, so not a head.
  assert.equal(r.calls.length, 1);
  assert.doesNotMatch(r.calls[0].args.join(" "), /ref=/);
});

test("no file leaves the variables and the defaults", { skip: needsBash4 }, (t) => {
  const r = read(t, { vars: { KIT_REVIEW_MODE: "push" } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /no \.github\/gh-agent-kit\.yml on the default branch/);
  assert.equal(r.env.KIT_REVIEW_MODE, "push");
  assert.equal(r.env.KIT_REVIEW_MAX_TURNS, "");
});

test("a file that cannot be read fails the run instead of using the defaults", (t) => {
  const r = read(t, {
    rule: { match: CONTENTS, stderr: "gh: Server Error (HTTP 500)\n", status: 1 },
  });
  assert.equal(r.status, 1);
  assert.match(
    r.stdout,
    /::error::could not read \.github\/gh-agent-kit\.yml from the default branch/,
  );
  oneError(r.stdout);
  const dir = read(t, { rule: { match: CONTENTS, json: [{ type: "file" }] } });
  assert.equal(dir.status, 1, "a directory at the path is refused");
  const big = read(t, {
    rule: { match: CONTENTS, json: { type: "file", size: 20000, content: "" } },
  });
  assert.equal(big.status, 1, "a file over 16 KiB is refused");
});

test("a line the kit does not read fails the run, naming the line but never printing it", { skip: needsBash4 }, (t) => {
  for (const [file, message] of [
    ["KIT_REVIEW_MODE: open\nANTHROPIC_API_KEY: sk-ant-not-a-key\n", /line 2 names a secret/],
    ["KIT_READ_TOKEN: ghp_not-a-token\n", /line 1 names a secret/],
    ["KIT_REVIEW_MOD: open\n", /line 1: KIT_REVIEW_MOD is not a setting the kit reads/],
    ["DEBUG: on\n", /line 1 is not a kit setting/],
    ["review:\n  mode: open\n", /line 1 is not a NAME: value line/],
    ["  KIT_REVIEW_MODE: open\n", /line 1 is not a NAME: value line/],
    [
      "KIT_REVIEW_MODE: open\nKIT_REVIEW_MODE: push\n",
      /sets KIT_REVIEW_MODE twice, on lines 1 and 2/,
    ],
    ["KIT_REVIEW_MODE:open\n", /line 1: KIT_REVIEW_MODE must be one word or number/],
    ["KIT_REVIEW_MODE: open#x\n", /line 1: KIT_REVIEW_MODE must be one word or number/],
    ["KIT_REVIEW_MODE: [open]\n", /line 1: KIT_REVIEW_MODE must be one word or number/],
    ["KIT_REVIEW_MODE: open push\n", /line 1: KIT_REVIEW_MODE must be one word or number/],
    ['KIT_REVIEW_MODE: "open\\n"\n', /line 1: KIT_REVIEW_MODE must be one word or number/],
  ]) {
    const r = read(t, { file });
    assert.equal(r.status, 1, file);
    assert.match(r.stdout, message, file);
    oneError(r.stdout);
    for (const secret of ["sk-ant-not-a-key", "ghp_not-a-token"])
      assert.ok(
        !r.stdout.includes(secret) && !r.stderr.includes(secret),
        `${file} printed a value`,
      );
  }
});

test("a variable that is not one word fails before it reaches GITHUB_ENV", { skip: needsBash4 }, (t) => {
  const r = read(t, { vars: { KIT_REVIEW_MODE: "open\nBASH_ENV=/tmp/x" } });
  assert.equal(r.status, 1);
  assert.match(
    r.stdout,
    /the setting KIT_REVIEW_MODE must be one word or number.*\(the repository variable\)/,
  );
  oneError(r.stdout);
  assert.equal(r.env.BASH_ENV, undefined);
  oneError(r.stdout);
  // A setting that is not a switch is stopped by the same check.
  const turns = read(t, { vars: { KIT_REVIEW_MAX_TURNS: "40\nBASH_ENV=/tmp/x" } });
  assert.equal(turns.status, 1);
  assert.match(turns.stdout, /the setting KIT_REVIEW_MAX_TURNS must be one word or number/);
  assert.equal(turns.env.BASH_ENV, undefined);
  oneError(turns.stdout);
});

// KIT_REVIEW_SKILLS alone takes a list: names joined by commas. Every
// workflow knows it, so the file's line fails none of them.
test("only the list setting takes commas, from the file or a variable", { skip: needsBash4 }, (t) => {
  for (const file of [
    "KIT_REVIEW_SKILLS: acme-review,acme-api\n",
    'KIT_REVIEW_SKILLS: "acme-review,acme-api" # two\n',
  ]) {
    const r = read(t, { file, settings: "KIT_REVIEW_SKILLS" });
    assert.equal(r.status, 0, file + r.stdout);
    assert.equal(r.env.KIT_REVIEW_SKILLS, "acme-review,acme-api", file);
    assert.equal(r.env.FROM_KIT_REVIEW_SKILLS, ".github/gh-agent-kit.yml line 1", file);
  }
  // Another workflow's settings job, which does not read it, still accepts
  // the line.
  const other = read(t, { file: "KIT_REVIEW_SKILLS: a,b\nKIT_ISSUE_TRIAGE: on\n", settings: "KIT_ISSUE_TRIAGE" });
  assert.equal(other.status, 0, other.stdout);
  const variable = read(t, { vars: { KIT_REVIEW_SKILLS: "a,b" }, settings: "KIT_REVIEW_SKILLS" });
  assert.equal(variable.status, 0, variable.stdout);
  assert.equal(variable.env.KIT_REVIEW_SKILLS, "a,b");
  for (const [opts, message] of [
    [
      { file: "KIT_REVIEW_SKILLS: a, b\n", settings: "KIT_REVIEW_SKILLS" },
      /line 1: KIT_REVIEW_SKILLS must be names joined by commas, with no spaces, quoted or not/,
    ],
    [
      { file: "KIT_REVIEW_SKILLS: [a, b]\n", settings: "KIT_REVIEW_SKILLS" },
      /line 1: KIT_REVIEW_SKILLS must be names joined by commas, with no spaces, quoted or not/,
    ],
    [
      { file: "KIT_REVIEW_MODE: open,push\n" },
      /line 1: KIT_REVIEW_MODE must be one word or number, quoted or not/,
    ],
    [
      { vars: { KIT_REVIEW_MODEL: "claude-a,claude-b" }, settings: "KIT_REVIEW_MODEL" },
      /the setting KIT_REVIEW_MODEL must be one word or number, as the kit's setup guide lists \(the repository variable\)/,
    ],
    [
      { vars: { KIT_REVIEW_SKILLS: "a b" }, settings: "KIT_REVIEW_SKILLS" },
      /the setting KIT_REVIEW_SKILLS must be names joined by commas, with no spaces, as the kit's setup guide lists \(the repository variable\)/,
    ],
  ]) {
    const r = read(t, opts);
    assert.equal(r.status, 1, JSON.stringify(opts));
    assert.match(r.stdout, message, JSON.stringify(opts));
    oneError(r.stdout, JSON.stringify(opts));
  }
});

test("a switch takes only its states, so a typo fails instead of turning a workflow off", { skip: needsBash4 }, (t) => {
  for (const [name, states] of [
    ["KIT_REVIEW_MODE", ["push", "open", "off"]],
    ["KIT_SECURITY_SCAN", ["push", "open", "off"]],
    ["KIT_ISSUE_TRIAGE", ["on", "off"]],
    ["KIT_UPDATE_CHECK", ["on", "off"]],
    ["KIT_ISSUE_LINK_CHECK", ["on", "off"]],
  ]) {
    for (const v of states) {
      const r = read(t, { vars: { [name]: v }, settings: name });
      assert.equal(r.status, 0, `${name}=${v}: ${r.stdout}`);
      assert.equal(r.env[name], v);
    }
    const unset = read(t, { settings: name });
    assert.equal(unset.status, 0, `${name} unset: ${unset.stdout}`);
    assert.equal(unset.env[name], "");
    const allowed = `${states.join(", ")} or unset`;
    for (const [v, opts, from] of [
      ["Push", { vars: { [name]: "Push" } }, "the repository variable"],
      ["true", { file: `${name}: true\n` }, ".github/gh-agent-kit.yml line 1"],
      ["1", { vars: { [name]: "1" } }, "the repository variable"],
    ]) {
      const r = read(t, { ...opts, settings: name });
      assert.equal(r.status, 1, `${name}=${v} was accepted`);
      assert.ok(
        r.stdout.includes(`the setting ${name} must be ${allowed}, not '${v}' (${from})`),
        `${name}=${v}: ${r.stdout}`,
      );
      assert.equal(r.env[name], undefined, `${name}=${v} reached GITHUB_ENV`);
    }
  }
  // A setting that is not a switch keeps its own check, later.
  const other = read(t, { vars: { KIT_REVIEW_MODEL: "anything" }, settings: "KIT_REVIEW_MODEL" });
  assert.equal(other.status, 0, other.stdout);
});

test("a value out of range names where it came from", (t) => {
  for (const [file, step, env, message] of [
    [
      "pr-review.yml",
      "Read the review settings",
      { MAX_TURNS: "9999", FROM_KIT_REVIEW_MAX_TURNS: ".github/gh-agent-kit.yml line 4" },
      /the setting KIT_REVIEW_MAX_TURNS must be a whole number from 1 to 500, not '9999' \(\.github\/gh-agent-kit\.yml line 4\)/,
    ],
    [
      "security-scan.yml",
      "Read the scan settings",
      { PROVIDER: "unknown", FROM_KIT_SECURITY_PROVIDER: "the repository variable" },
      /the setting KIT_SECURITY_PROVIDER must be anthropic, opencode-go, openai or unset, not 'unknown' \(the repository variable\)/,
    ],
    [
      "issue-triage.yml",
      "Read the triage settings",
      { TIMEOUT: "0", FROM_KIT_TRIAGE_TIMEOUT_MINUTES: ".github/gh-agent-kit.yml line 2" },
      /the setting KIT_TRIAGE_TIMEOUT_MINUTES must be a whole number from 1 to 360, not '0' \(\.github\/gh-agent-kit\.yml line 2\)/,
    ],
  ]) {
    const dir = tempDir(t);
    const envFile = path.join(dir, "github-env");
    fs.writeFileSync(envFile, "");
    const r = runStep(dir, stepScript(file, step), { GITHUB_ENV: envFile, ...env });
    assert.equal(r.status, 1, file);
    assert.match(r.stdout, message, file);
    oneError(r.stdout);
  }
});

// The workflows with a settings job: the issue-link check reads its
// settings in its one job.
const WITH_SETTINGS_JOB = Object.keys(WORKFLOWS).filter((f) => f !== "pr-issue-link.yml");

test("each workflow's pass step hands every setting on as an output", (t) => {
  for (const file of WITH_SETTINGS_JOB) {
    const dir = tempDir(t);
    const out = path.join(dir, "github-output");
    fs.writeFileSync(out, "");
    const r = runStep(dir, stepScript(file, "Pass the settings on"), {
      GITHUB_OUTPUT: out,
      SETTINGS: "KIT_SECURITY_SCAN KIT_SECURITY_MODEL KIT_SECURITY_EFFORT",
      KIT_SECURITY_SCAN: "open",
      KIT_SECURITY_MODEL: "claude-opus-5-5",
    });
    assert.equal(r.status, 0, `${file}: ${r.stderr}`);
    assert.equal(
      fs.readFileSync(out, "utf8"),
      "KIT_SECURITY_SCAN=open\nKIT_SECURITY_MODEL=claude-opus-5-5\nKIT_SECURITY_EFFORT=\n",
      file,
    );
  }
});

// Each settings job output, as GitHub evaluates it, is the value its pass
// step wrote, the early skip's SKIP included where the job has one.
test("each settings job hands on every value its pass step wrote", (t) => {
  for (const file of WITH_SETTINGS_JOB) {
    const names = settingsNames(workflow(file));
    const dir = tempDir(t);
    const out = path.join(dir, "github-output");
    fs.writeFileSync(out, "");
    const env = { GITHUB_OUTPUT: out, SETTINGS: names.join(" "), RUN: "false" };
    for (const n of names) env[n] = `value-of-${n}`;
    const r = runStep(dir, stepScript(file, "Pass the settings on"), env);
    assert.equal(r.status, 0, `${file}: ${r.stderr}`);
    const wrote = Object.fromEntries(
      fs.readFileSync(out, "utf8").split("\n").filter(Boolean).map((l) => l.split(/=(.*)/s).slice(0, 2)),
    );
    const mapped = jobOutputs(file, "settings");
    assert.deepEqual(Object.keys(mapped).sort(), Object.keys(wrote).sort(), file);
    for (const [name, expression] of Object.entries(mapped))
      assert.equal(value(expression, { steps: { pass: { outputs: wrote } } }), wrote[name], `${file}: ${name}`);
  }
});

// With a settings job, a run whose review job was skipped (the review off)
// concludes "success", so the skip steps look at the review job itself.
const PUSH_SKIP = 'Skip a push in mode "open" once a review succeeded';
const HEAD = "a".repeat(40);
const BASE = "b".repeat(40);
const TITLE = "feat: a title";
function pushSkip(t, runs, { reviewedBase = BASE, baseNow = BASE, reviewedTitle = TITLE, body = "" } = {}) {
  const dir = tempDir(t);
  const report = `## Review R1: Approve\n\nCloses reviewed: none\nBase reviewed: main at ${reviewedBase}\nTitle reviewed: ${reviewedTitle}\nHead reviewed: ${HEAD}\n`;
  const rules = [
    {
      match: "^api --paginate repos/acme/widgets/issues/7/comments ",
      json: [{ user: { login: "github-actions[bot]" }, body: report }],
    },
    {
      match: "^api --method GET repos/acme/widgets/git/ref/heads/main --jq ",
      json: { object: { sha: baseNow } },
    },
    {
      match: `^api --method GET repos/acme/widgets/actions/workflows/pr-review\\.yml/runs\\?head_sha=${HEAD}&per_page=100 `,
      json: {
        workflow_runs: runs.map(({ id, updated, conclusion }) => ({
          id,
          updated_at: updated,
          status: "completed",
          conclusion,
        })),
      },
    },
    ...runs.map(({ id, review, steps }) => ({
      match: `^api repos/acme/widgets/actions/runs/${id}/jobs `,
      json: {
        jobs: [
          { name: "pr-review settings", conclusion: "success" },
          ...(review ? [{ name: "pr-review", conclusion: review, ...(steps ? { steps } : {}) }] : []),
        ],
      },
    })),
  ];
  const stub = stubGh(dir, rules);
  const envFile = path.join(dir, "github-env");
  fs.writeFileSync(envFile, "");
  const event = path.join(dir, "event.json");
  fs.writeFileSync(event, JSON.stringify({ pull_request: { title: TITLE, body } }));
  const r = runStep(dir, stepScript("pr-review.yml", PUSH_SKIP), {
    PATH: `${stub.bin}${path.delimiter}${process.env.PATH}`,
    GH_STUB_RULES: stub.rulesFile,
    GH_STUB_LOG: stub.log,
    GITHUB_ENV: envFile,
    GITHUB_RUN_ID: "99",
    REPO: "acme/widgets",
    PR: "7",
    WORKFLOW_FILE: "acme/widgets/.github/workflows/pr-review.yml@refs/pull/7/merge",
    BASE: "main",
    GITHUB_EVENT_PATH: event,
  });
  return { ...r, skipped: fs.readFileSync(envFile, "utf8").includes("RUN=false") };
}

test("a run whose review job was skipped does not stand for a review", (t) => {
  // The newest run is the review switched off (its review job skipped);
  // the one before it reviewed successfully.
  const off = pushSkip(t, [
    { id: 1, updated: "2026-10-26T01:00:00Z", conclusion: "success", review: "success" },
    { id: 2, updated: "2026-10-26T02:00:00Z", conclusion: "success", review: "skipped" },
  ]);
  assert.equal(off.status, 0, off.stdout + off.stderr);
  assert.ok(off.skipped, off.stdout);

  // The review failed, and a later run with the review off must not turn
  // that into a success.
  const failed = pushSkip(t, [
    { id: 1, updated: "2026-10-26T01:00:00Z", conclusion: "failure", review: "failure" },
    { id: 2, updated: "2026-10-26T02:00:00Z", conclusion: "success", review: null },
  ]);
  assert.equal(failed.status, 0, failed.stdout + failed.stderr);
  assert.ok(!failed.skipped, failed.stdout);
  assert.match(failed.stdout, /concluded 'failure'; reviewing this head/);

  const none = pushSkip(t, [
    { id: 2, updated: "2026-10-26T02:00:00Z", conclusion: "success", review: "skipped" },
  ]);
  assert.ok(!none.skipped);

  // A report against an older base does not stand for a push: its pending
  // base-change run may have been replaced.
  const moved = pushSkip(t, [
    { id: 1, updated: "2026-10-26T01:00:00Z", conclusion: "success", review: "success" },
  ], { reviewedBase: "c".repeat(40) });
  assert.ok(!moved.skipped, moved.stdout);
  assert.match(moved.stdout, /reviewing this head/);
  // A review job that succeeded but skipped its model step stands for no
  // review: the older failure is not hidden behind it.
  const noop = pushSkip(t, [
    { id: 1, updated: "2026-10-26T01:00:00Z", conclusion: "failure", review: "failure" },
    {
      id: 2,
      updated: "2026-10-26T02:00:00Z",
      conclusion: "success",
      review: "success",
      steps: [{ name: "Run the review", conclusion: "skipped" }],
    },
  ]);
  assert.ok(!noop.skipped, noop.stdout);
  assert.match(noop.stdout, /concluded 'failure'; reviewing this head/);
  assert.match(none.stdout, /concluded 'none'/);
  // A title or closing-reference change the report did not review reviews.
  const title = pushSkip(t, [
    { id: 1, updated: "2026-10-26T01:00:00Z", conclusion: "success", review: "success" },
  ], { reviewedTitle: "feat: another title" });
  assert.ok(!title.skipped, title.stdout);
  assert.match(title.stdout, /the title differs/);
  const closes = pushSkip(t, [
    { id: 1, updated: "2026-10-26T01:00:00Z", conclusion: "success", review: "success" },
  ], { body: "Closes #1" });
  assert.ok(!closes.skipped, closes.stdout);
  assert.match(closes.stdout, /the closing references differ/);
});

// A failed settings job must not leave the review or the scan skipped,
// which branch protection reads as passing and which leaves an earlier
// verdict or record standing: the main job runs and fails first thing.
test("the review and the scan fail, rather than skip, when the settings job fails", () => {
  for (const [file, job, before] of [
    [
      "pr-review.yml",
      "review",
      "Refuse a pull request event from an author or actor without write access",
    ],
    ["security-scan.yml", "security", null],
  ]) {
    const text = workflow(file);
    const main = text.slice(text.indexOf(`\n  ${job}:\n`));
    const cond = main.slice(main.indexOf("\n    if: "), main.indexOf("\n    runs-on:")).replace(/\s+/g, " ");
    assert.match(cond, /needs\.settings\.result == 'failure'/, file);
    const steps = [...main.matchAll(/^ {6}- (?:name|uses): (.*)$/gm)].map((m) => m[1]);
    const at = steps.indexOf("Fail when the settings job failed");
    assert.notEqual(at, -1, file);
    if (before) assert.ok(at > steps.indexOf(before), `${file}: ${steps.slice(0, 3)}`);
    // It still fails before the checkout, whatever reads the settings first.
    const checkout = steps.findIndex((s) => s.startsWith("actions/checkout@"));
    if (checkout !== -1) assert.ok(at < checkout, file);
    assert.match(
      main,
      /- name: Fail when the settings job failed\n {8}if: needs\.settings\.result == 'failure'\n/,
    );
  }
});

// The issue-link check reads its settings in its own job: a read that fails
// fails the job, and so the check, since the step has no if: and nothing
// after it runs; a skipped check would count as passed.
test("the issue-link check fails, rather than skips, when its settings cannot be read", { skip: needsBash4 }, (t) => {
  const text = workflow("pr-issue-link.yml");
  assert.equal(ifOf("pr-issue-link.yml", { step: READ }), "", "the read step has no if:");
  // Nothing lets a later step run, or the job pass, after the read failed.
  assert.doesNotMatch(text, /continue-on-error|always\(\)|failure\(\)/);
  const r = read(t, { file: "KIT_ISSUE_LINK_CHECK: maybe\n", settings: "KIT_ISSUE_LINK_CHECK" });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /::error::the setting KIT_ISSUE_LINK_CHECK must be on, off or unset, not 'maybe'/);
});

// When the settings job failed, the scan's mode is unknown, so the notice
// says neither mode's rule.
test("the scan's notice names no mode when the settings job failed", (t) => {
  const dir = tempDir(t);
  const temp = path.join(dir, "temp");
  fs.mkdirSync(temp);
  const record = "<!-- security-scan-record -->\nSecurity scan record: scanned head x";
  const stub = stubGh(dir, [
    {
      match: "^api --paginate repos/acme/widgets/issues/7/comments",
      json: [{ id: 5, user: { login: "github-actions[bot]" }, body: record }],
    },
    { match: "^api repos/acme/widgets/issues/comments/5 ", json: { body: record } },
    { match: "^api --method PATCH repos/acme/widgets/issues/comments/5", stdout: "u\n" },
  ]);
  const r = runStep(dir, stepScript("security-scan.yml", "Record that the scan did not complete"), {
    PATH: `${stub.bin}${path.delimiter}${process.env.PATH}`,
    GH_STUB_RULES: stub.rulesFile,
    GH_STUB_LOG: stub.log,
    RUNNER_TEMP: temp,
    REPO: "acme/widgets",
    PR: "7",
    HEAD: "b".repeat(40),
    MODE: "",
    JOB_STATUS: "failure",
    GITHUB_RUN_ID: "1",
    RUN_URL: "https://github.com/acme/widgets/actions/runs/1/attempts/1",
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const patch = ghCalls(stub).find((c) => c.args.includes("PATCH"));
  const body = patch.args[patch.args.indexOf("-f") + 1];
  assert.match(body, /Fix the settings the run's log names, then re-run it to scan again\./);
  assert.doesNotMatch(body, /mode open|push to scan again/);
});

// Rules a rule-by-rule sweep found only a source comparison catching (#94).
test("the read step refuses a path that is not a file, and reads a last line with no newline", { skip: needsBash4 }, (t) => {
  for (const type of ["symlink", "submodule"]) {
    const r = read(t, { rule: { match: CONTENTS, json: { type, size: 10, content: Buffer.from("KIT_REVIEW_MODE: off\n").toString("base64") } } });
    assert.equal(r.status, 1, `${type}: ${r.stdout}`);
    assert.match(r.stdout, /::error::could not read \.github\/gh-agent-kit\.yml from the default branch/, type);
    oneError(r.stdout);
  }
  const last = read(t, { file: "KIT_REVIEW_MAX_TURNS: 90\nKIT_REVIEW_MODE: open" });
  assert.equal(last.status, 0, last.stdout + last.stderr);
  assert.equal(last.env.KIT_REVIEW_MODE, "open");
});

// Every copy of a step's run script, in file order.
function stepScripts(text, name) {
  const lines = text.split("\n");
  const bodies = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim() !== `- name: ${name}`) continue;
    let at = -1;
    for (let j = i + 1; j < lines.length && !/^ {6}- /.test(lines[j]); j++)
      if (lines[j] === "        run: |") {
        at = j;
        break;
      }
    if (at < 0) continue;
    const body = [];
    for (let j = at + 1; j < lines.length && (lines[j] === "" || lines[j].startsWith("          ")); j++)
      body.push(lines[j]);
    while (body.length && body[body.length - 1] === "") body.pop();
    bodies.push(body.join("\n"));
  }
  return bodies;
}

test("the main job's copy of each settings step matches the settings job's", () => {
  for (const [file, validate] of [
    ["pr-review.yml", "Read the review settings"],
    ["security-scan.yml", "Read the scan settings"],
    ["issue-triage.yml", "Read the triage settings"],
  ]) {
    const text = workflow(file);
    for (const name of [READ, validate]) {
      const copies = stepScripts(text, name);
      assert.equal(copies.length, 2, `${file}: ${copies.length} copies of ${name}`);
      assert.equal(copies[1], copies[0], `${file}: the in-job copy of ${name} differs`);
    }
    const lists = [...text.matchAll(/\n +SETTINGS: >-\n((?: +KIT_\w+\n)+)/g)].map((m) =>
      m[1].trim().split(/\s+/),
    );
    assert.equal(lists.length, 2, `${file}: ${lists.length} SETTINGS lists`);
    assert.deepEqual(lists[1], lists[0], `${file}: the in-job SETTINGS list differs`);
  }
});

test("the main job's timeout reads the variable, then the settings output, then the default", () => {
  for (const [file, name, fallback] of [
    ["pr-review.yml", "KIT_REVIEW_TIMEOUT_MINUTES", "30"],
    ["security-scan.yml", "KIT_SECURITY_TIMEOUT_MINUTES", "30"],
    ["issue-triage.yml", "KIT_TRIAGE_TIMEOUT_MINUTES", "15"],
  ]) {
    const text = workflow(file);
    assert.ok(
      text.includes(
        "timeout-minutes: ${{ fromJSON(vars." + name + " || needs.settings.outputs." + name + " || '" + fallback + "') }}",
      ),
      file,
    );
  }
});

test("the three review_conclusion copies agree", () => {
  const text = workflow("pr-review.yml");
  const copies = [...text.matchAll(/ {10}review_conclusion\(\) \{\n([\s\S]*?)\n {10}\}\n/g)].map((m) => m[1]);
  assert.equal(copies.length, 3);
  assert.equal(copies[1], copies[0]);
  assert.equal(copies[2], copies[0]);
});
