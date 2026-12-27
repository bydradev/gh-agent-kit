import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { ifOf, runs } from "./helpers/expression.mjs";
import { ghCalls, root, stubGh, tempDir } from "./helpers/server.mjs";
import {
  modelErrorGuard,
  oneError,
  progressReporter,
  publicContentGuard,
  runStep,
  stepScript,
} from "./helpers/workflow.mjs";

const INSTALL = "Install the default branch's OpenAI runner";
const SCAN_FILE = "security-scan.yml";
const jobs = [
  ["pr-review.yml", "REVIEW", [["review", "Run the review on OpenAI"]]],
  ["issue-triage.yml", "TRIAGE", [["triage", "Run the triage on OpenAI"]]],
  [
    SCAN_FILE,
    "SECURITY",
    [
      ["scan", "Run the scan on OpenAI"],
      ["verify", "Verify the candidate findings on OpenAI"],
    ],
  ],
];
const workflow = (file) => fs.readFileSync(path.join(root, ".github/workflows", file), "utf8");

for (const [file, kind, phases] of jobs) {
  test(`${file}: the OpenAI key is scoped to the OpenAI run steps`, () => {
    const text = workflow(file);
    const steps = text.split(/^ {6}- /m).slice(1);
    const hasApiKey = steps.filter((step) => step.includes("secrets.OPENAI_API_KEY"));
    assert.deepEqual(
      hasApiKey.map((step) => step.match(/^ *(?:name: )(.+)$/m)[1]),
      phases.map(([, step]) => step),
    );
    for (const block of hasApiKey) {
      assert.match(block, /^ {10}OPENAI_API_KEY: \$\{\{ secrets.OPENAI_API_KEY \}\}$/m);
      assert.doesNotMatch(
        block,
        /secrets\.(?:GITHUB_TOKEN|ANTHROPIC_API_KEY|OPENCODE_API_KEY|PRIVATE_REPO_NAMES)/,
      );
    }
    const install = steps.find((step) => step.startsWith(`name: ${INSTALL}\n`));
    assert.match(install, /^ {8}working-directory: \$\{\{ runner\.temp \}\}$/m);
    assert.match(install, /^ {10}GH_TOKEN: \$\{\{ secrets.GITHUB_TOKEN \}\}$/m);
    for (const [, step] of phases) assert.ok(text.indexOf(INSTALL) < text.indexOf(step));

    const env = { [`KIT_${kind}_RUNNER`]: "codex", CANDIDATES: "1" };
    for (const [phase, name] of [["install", INSTALL], ...phases]) {
      const condition = ifOf(file, { step: name });
      assert.equal(runs(condition, { env }), true, name);
      for (const runner of ["claude-code", "opencode"]) {
        assert.equal(
          runs(condition, { env: { ...env, [`KIT_${kind}_RUNNER`]: runner } }),
          false,
          name,
        );
      }
      if (kind === "TRIAGE") {
        assert.equal(
          runs(condition, { env, steps: { gate: { outputs: { skip: "true" } } } }),
          false,
          name,
        );
      } else {
        assert.equal(runs(condition, { env: { ...env, RUN: "false" } }), false, name);
      }
      if (phase === "verify") {
        for (const CANDIDATES of ["", "0"]) {
          assert.equal(runs(condition, { env: { ...env, CANDIDATES } }), false, name);
        }
      }
      assert.equal(runs(condition, { env, status: "failure" }), false, name);
    }
    for (const step of [
      "Install Claude Code",
      "Install subprocess isolation dependencies",
      "Install OpenCode",
    ]) {
      assert.equal(runs(ifOf(file, { step }), { env }), false, step);
    }
  });
}

const runnerSource = 'console.log("trusted runner");\n';
const blob = createHash("sha1")
  .update(`blob ${Buffer.byteLength(runnerSource)}\0`)
  .update(runnerSource)
  .digest("hex");
const [commit, rootTree, githubTree, scriptsTree] = ["1", "2", "3", "4"].map((digit) =>
  digit.repeat(40),
);
const repo = "repos/acme/widgets";
const branch = "maintenance/default#next";
const endpoint = (suffix) => `${repo}/git/${suffix}`;
const installPaths = [
  repo,
  endpoint("ref/heads/maintenance/default%23next"),
  endpoint(`commits/${commit}`),
  endpoint(`trees/${rootTree}`),
  endpoint(`trees/${githubTree}`),
  endpoint(`trees/${scriptsTree}`),
  endpoint(`blobs/${blob}`),
];

function installRunner(t, file, alter = () => {}) {
  const dir = tempDir(t);
  const checkout = path.join(dir, "checkout");
  const temp = path.join(dir, "temp");
  fs.mkdirSync(path.join(checkout, ".github/scripts"), { recursive: true });
  fs.writeFileSync(path.join(checkout, ".github/scripts/openai-runner.mjs"), "unsafe checkout");
  fs.mkdirSync(temp);
  const tree = (sha, entry) => ({ sha, truncated: false, tree: [entry] });
  const subtree = (sha, path) => ({ sha, path, type: "tree", mode: "040000" });
  const responses = [
    { default_branch: branch },
    { ref: `refs/heads/${branch}`, object: { type: "commit", sha: commit } },
    { sha: commit, tree: { sha: rootTree } },
    tree(rootTree, subtree(githubTree, ".github")),
    tree(githubTree, subtree(scriptsTree, "scripts")),
    tree(scriptsTree, { sha: blob, path: "openai-runner.mjs", type: "blob", mode: "100755" }),
    {
      sha: blob,
      size: runnerSource.length,
      encoding: "base64",
      content: Buffer.from(runnerSource).toString("base64"),
    },
  ];
  alter(responses);
  const rules = responses.map((json, i) => ({
    match: `^api ${installPaths[i]}${i === 0 ? " --jq \\.default_branch" : ""}$`,
    ...(json === null ? { status: 1 } : { json }),
  }));
  const stub = stubGh(dir, rules);
  const result = runStep(temp, stepScript(file, INSTALL), {
    GITHUB_REPOSITORY: "acme/widgets",
    GITHUB_WORKSPACE: checkout,
    RUNNER_TEMP: temp,
    GH_TOKEN: "job-token",
    PATH: `${stub.bin}${path.delimiter}${process.env.PATH}`,
    GH_STUB_RULES: stub.rulesFile,
    GH_STUB_LOG: stub.log,
  });
  return {
    ...result,
    calls: ghCalls(stub).map(({ args }) => args[1]),
    installed: path.join(temp, "openai-runner.mjs"),
    temp,
  };
}

test("each OpenAI bootstrap follows the default branch ref to a single commit and validates the runner blob", (t) => {
  for (const [file] of jobs) {
    const r = installRunner(t, file);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual(r.calls, installPaths);
    assert.equal(fs.readFileSync(r.installed, "utf8"), runnerSource);
    assert.equal(fs.statSync(r.installed).mode & 0o077, 0);
    assert.deepEqual(fs.readdirSync(r.temp).sort(), ["openai-runner.mjs", "step.sh"]);
  }
});

test("OpenAI bootstrap rejects a moving or malformed path and an invalid blob without using the checkout", (t) => {
  const cases = [
    [1, (r) => (r.ref = "refs/heads/another"), 2],
    [2, (r) => (r.sha = scriptsTree), 3],
    [3, (r) => (r.tree[0].mode = "120000"), 4],
    [4, (r) => (r.truncated = true), 5],
    [5, (r) => (r.tree[0].mode = "120000"), 6],
    [5, (r) => (r.tree = []), 6],
    [6, (r) => (r.content = Buffer.from("bad runner").toString("base64")), 7],
  ];
  for (const [entry, mutate, calls] of cases) {
    const r = installRunner(t, SCAN_FILE, (responses) => mutate(responses[entry]));
    assert.equal(r.status, 1, `malformed response ${entry}`);
    assert.deepEqual(r.calls, installPaths.slice(0, calls));
    assert.match(r.stdout, /could not load .* as a regular file from the default branch/);
    oneError(r.stdout);
    assert.equal(fs.existsSync(r.installed), false);
    assert.deepEqual(fs.readdirSync(r.temp), ["step.sh"]);
  }
});

const success = { type: "result", subtype: "success", is_error: false };

function runOpenAI(
  t,
  file,
  kind,
  phase,
  step,
  { env = {}, answer = success, status = 0, closed = false } = {},
) {
  const dir = tempDir(t);
  const temp = path.join(dir, "temp");
  const checkout = path.join(dir, "checkout");
  const input = path.join(temp, "scan-input");
  fs.mkdirSync(checkout, { recursive: true });
  fs.mkdirSync(input, { recursive: true });
  modelErrorGuard(temp, file);
  if (kind === "SECURITY") progressReporter(temp);
  const runner = path.join(temp, "openai-runner.mjs");
  const held = path.join(temp, phase + "-log");
  const result = path.join(temp, phase + "-result.json");
  const capture = path.join(temp, "capture.json");
  fs.writeFileSync(result, "stale result");
  if (closed) fs.writeFileSync(path.join(temp, "agent-kit-state.json"), '{"closed":true}');
  fs.writeFileSync(
    runner,
    `
    import fs from "node:fs";
    fs.writeFileSync(${JSON.stringify(capture)}, JSON.stringify({ args: process.argv.slice(2), env: process.env }));
    ${answer === null ? "" : `fs.writeFileSync(process.env.RESULT, ${JSON.stringify(JSON.stringify(answer))});`}
    ${closed ? "" : 'console.error("sanitized status");'}
    process.exit(${status});
  `,
  );
  const selected = {
    OPENAI_API_KEY: "api-key",
    GH_TOKEN: "job-token",
    GITHUB_TOKEN: "also-job-token",
    PROMPT: "Read the appropriate kit skill.",
    MCP_CONFIG: '{"mcpServers":{}}',
    MCP_MODE: "triage",
    ALLOWED: "Read,mcp__agent-kit__view",
    REVIEW_ALLOWED: "Read,mcp__agent-kit__files",
    SCAN_ALLOWED: "Read,Grep,Glob",
    SCAN_INPUT: input,
    GITHUB_WORKSPACE: checkout,
    RUNNER_TEMP: temp,
    REPO: "acme/widgets",
    PR: "3",
    CANDIDATES: "1",
    RESULT: result,
    HELD: held,
    PROGRESS_PHASE: phase === "verify" ? "verification" : phase,
    GITHUB_ENV: path.join(temp, "env"),
    [`KIT_${kind}_MODEL`]: "model.1",
    [`KIT_${kind}_EFFORT`]: "high",
    [`KIT_${kind}_MAX_TURNS`]: "50",
    [`KIT_${kind}_TIMEOUT_MINUTES`]: "12",
    ...env,
  };
  const r = runStep(checkout, stepScript(file, step), selected);
  return {
    ...r,
    seen: fs.existsSync(capture) ? JSON.parse(fs.readFileSync(capture)) : null,
    selected,
    result,
    temp,
    dir,
    held,
    input,
  };
}

for (const [file, kind, phases] of jobs) {
  for (const [phase, step] of phases) {
    test(`${step}: the wrapper runs the trusted script and fails closed`, (t) => {
      const ok = runOpenAI(t, file, kind, phase, step);
      assert.equal(ok.status, 0, ok.stdout + ok.stderr);
      assert.deepEqual(ok.seen.args, [phase]);
      for (const key of [
        "OPENAI_API_KEY",
        "RESULT",
        "GITHUB_WORKSPACE",
        "RUNNER_TEMP",
        ...["MODEL", "EFFORT", "MAX_TURNS", "TIMEOUT_MINUTES"].map(
          (suffix) => `KIT_${kind}_${suffix}`,
        ),
      ]) {
        assert.equal(ok.seen.env[key], ok.selected[key], key);
      }
      assert.equal(ok.seen.env.GH_TOKEN, undefined);
      assert.equal(ok.seen.env.GITHUB_TOKEN, undefined);
      assert.deepEqual(JSON.parse(fs.readFileSync(ok.result)), success);
      if (kind === "SECURITY") {
        assert.equal(ok.seen.env.SCAN_INPUT, ok.input);
        assert.equal(ok.seen.env.SCAN_ALLOWED, ok.selected.SCAN_ALLOWED);
        assert.match(ok.seen.env.PROMPT, /acme\/widgets pull request 3/);
        assert.equal(ok.seen.env.PROMPT.includes("candidates.json"), phase === "verify");
        assert.doesNotMatch(ok.stdout, /sanitized status/);
        assert.match(fs.readFileSync(ok.held, "utf8"), /sanitized status/);
      } else {
        assert.equal(ok.seen.env.MCP_CONFIG, ok.selected.MCP_CONFIG);
        assert.equal(
          ok.seen.env[`${kind}_ALLOWED`],
          kind === "TRIAGE" ? ok.selected.ALLOWED : ok.selected.REVIEW_ALLOWED,
        );
        if (kind === "REVIEW")
          assert.match(ok.seen.env.PROMPT, /\*Reviewer\* line to OpenAI Responses \(model\.1\)/);
        const closed = runOpenAI(t, file, kind, phase, step, { closed: true, status: 10 });
        assert.equal(closed.status, 1);
        assert.match(closed.stdout, /held a private repository name/);
        assert.doesNotMatch(closed.stdout, /cause:|the OpenAI run failed/);
        assert.equal(closed.stderr, "");
        oneError(closed.stdout);
      }
      const missingKey = runOpenAI(t, file, kind, phase, step, { env: { OPENAI_API_KEY: "" } });
      assert.equal(missingKey.status, 1);
      assert.equal(missingKey.seen, null);
      assert.match(missingKey.stdout, /openai but the OPENAI_API_KEY secret is not set/);
      const noResult = runOpenAI(t, file, kind, phase, step, { answer: null });
      assert.equal(noResult.status, 1);
      assert.equal(fs.existsSync(noResult.result), false);
      assert.match(noResult.stdout, /produced no successful result/);
      const failed = runOpenAI(t, file, kind, phase, step, { status: 7 });
      assert.equal(failed.status, 1);
      assert.match(failed.stdout, /the OpenAI run failed \(exit status 7\)/);
    });
  }
}

test("OpenAI wrappers report one annotation with a fixed cause", (t) => {
  const phases = jobs.flatMap(([file, kind, entries]) =>
    entries.map(([phase, step]) => ({ file, kind, phase, step })),
  );
  phases.push({ ...phases.find(({ phase }) => phase === "triage"), env: { MCP_MODE: "sweep" } });
  for (const { file, kind, phase, step, env } of phases) {
    for (const [status, cause] of [
      [10, "key or credit"],
      [11, "rate limit"],
      [12, "provider overload or server error"],
      [13, "turn limit"],
      [14, "time budget"],
      [15, "runner shutdown or cancel"],
      [7, "other"],
    ]) {
      const failed = runOpenAI(t, file, kind, phase, step, { status, env });
      assert.equal(failed.status, 1, step);
      assert.ok(
        failed.stdout.includes(
          `::error::the OpenAI run failed (exit status ${status}); cause: ${cause}\n`,
        ),
        failed.stdout,
      );
      oneError(failed.stdout + failed.stderr);
      if (kind === "SECURITY") {
        assert.doesNotMatch(failed.stdout + failed.stderr, /sanitized status/);
        assert.match(fs.readFileSync(failed.held, "utf8"), /sanitized status/);
      } else {
        assert.equal(failed.stderr, "sanitized status\n");
      }
    }
  }
});

test("OpenAI triage sweeps use only listing and dispatch, with an explicit sweep prompt", (t) => {
  const allow = "mcp__agent-kit__list_eligible,mcp__agent-kit__dispatch";
  const { seen, status } = runOpenAI(
    t,
    "issue-triage.yml",
    "TRIAGE",
    "triage",
    "Run the triage on OpenAI",
    {
      env: { MCP_MODE: "sweep", ALLOWED: allow, PROMPT: "Read the kit skill." },
    },
  );
  assert.equal(status, 0);
  assert.equal(seen.env.TRIAGE_ALLOWED, allow);
  assert.match(seen.env.PROMPT, /list_eligible tool and use its dispatch tool/);
  assert.doesNotMatch(seen.env.PROMPT, /Read the kit skill/);
});

test("the OpenAI scan's results pass through candidate collection and fresh verification", (t) => {
  const finding = {
    file: "app.js",
    line: 2,
    severity: "LOW",
    category: "example",
    description: "example finding",
    exploit_scenario: "example scenario",
    recommendation: "example change",
    confidence: 0.8,
  };
  const scanned = runOpenAI(t, SCAN_FILE, "SECURITY", "scan", "Run the scan on OpenAI", {
    answer: { ...success, structured_output: { files_reviewed: 1, findings: [finding] } },
  });
  assert.equal(scanned.status, 0, scanned.stdout + scanned.stderr);
  publicContentGuard(t, scanned.temp);
  const collected = runStep(
    scanned.dir,
    stepScript(SCAN_FILE, "Collect the scan's candidate findings"),
    scanned.selected,
  );
  assert.equal(collected.status, 0, collected.stdout + collected.stderr);
  const candidates = path.join(scanned.input, "candidates.json");
  assert.deepEqual(JSON.parse(fs.readFileSync(candidates)).findings, [{ ...finding, id: "F1" }]);

  const verified = runOpenAI(
    t,
    SCAN_FILE,
    "SECURITY",
    "verify",
    "Verify the candidate findings on OpenAI",
    {
      env: { SCAN_INPUT: scanned.input },
      answer: {
        ...success,
        structured_output: {
          verdicts: [{ id: "F1", keep: true, confidence: 9, reason: "verified" }],
        },
      },
    },
  );
  assert.equal(verified.status, 0, verified.stdout + verified.stderr);
  publicContentGuard(t, verified.temp);
  const results = path.join(verified.temp, "scan-results.json");
  const applied = runStep(verified.dir, stepScript(SCAN_FILE, "Apply the verification"), {
    ...verified.selected,
    RESULTS: results,
  });
  assert.equal(applied.status, 0, applied.stdout + applied.stderr);
  assert.deepEqual(JSON.parse(fs.readFileSync(results)).findings, [
    {
      ...finding,
      id: "F1",
      _filter_metadata: { verified: true, confidence: 9, justification: "verified" },
    },
  ]);
});
