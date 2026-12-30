// security-scan's OpenCode runner (KIT_SECURITY_RUNNER=opencode, the default
// on OpenCode Go): the settings step's runner checks, which steps run on
// each runner, and "Run the scan on OpenCode" and "Verify the candidate
// findings on OpenCode" read from the workflow and run with bash against a
// stub OpenCode CLI. The stub serves the v2 model list at /api/model and
// prints each run's JSON event stream.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { FATAL, MARK, PASSING, TYPE_PASSING, annotated, hasLine } from "./helpers/model-errors.mjs";
import { LOG_LINE, MODELS, OTHER_MODELS, endedPromptly, opencodeStub, processGone, readEnv, recorded, sleepStub } from "./helpers/opencode.mjs";
import { root, tempDir } from "./helpers/server.mjs";
import { oneError, progressReporter, publicContentGuard, runStep, spawnStep, stepScript, modelErrorGuard } from "./helpers/workflow.mjs";

const FILE = "security-scan.yml";
const workflow = () => fs.readFileSync(path.join(root, ".github/workflows", FILE), "utf8");

function settings(t, env) {
  const dir = tempDir(t);
  const envFile = path.join(dir, "github-env");
  fs.writeFileSync(envFile, "");
  const r = runStep(dir, stepScript(FILE, "Read the scan settings"), { GITHUB_ENV: envFile, ...env });
  return { ...r, env: readEnv(envFile) };
}

test("security-scan.yml: the runner follows the provider unless set, and opencode needs the Go provider", (t) => {
  const unset = settings(t, {});
  assert.equal(unset.status, 0, unset.stdout);
  assert.equal(unset.env.KIT_SECURITY_RUNNER, "claude-code");
  assert.equal(unset.env.KIT_SECURITY_EFFORT, "xhigh");

  // On Go the scan uses the default model's max variant.
  const go = settings(t, { PROVIDER: "opencode-go" });
  assert.equal(go.status, 0, go.stdout);
  assert.equal(go.env.KIT_SECURITY_RUNNER, "opencode");
  assert.equal(go.env.KIT_SECURITY_MODEL, "deepseek-v4.1-flash");
  assert.equal(go.env.KIT_SECURITY_EFFORT, "max");
  assert.doesNotMatch(go.stdout, /::warning::/);

  const named = settings(t, { PROVIDER: "opencode-go", RUNNER: "opencode", EFFORT: "high" });
  assert.equal(named.status, 0, named.stdout);
  assert.equal(named.env.KIT_SECURITY_EFFORT, "high");

  const claudeOnGo = settings(t, { PROVIDER: "opencode-go", RUNNER: "claude-code" });
  assert.equal(claudeOnGo.status, 0, claudeOnGo.stdout);
  assert.equal(claudeOnGo.env.KIT_SECURITY_RUNNER, "claude-code");
  assert.match(
    claudeOnGo.stdout,
    /^::warning::the setting KIT_SECURITY_RUNNER is claude-code on OpenCode Go, where Claude Code runs Go's models slower than OpenCode's CLI; the kit recommends leaving it unset \(unset\)$/m,
  );

  // Claude Code named on Anthropic is the plain case: no warning.
  const claude = settings(t, { RUNNER: "claude-code" });
  assert.equal(claude.status, 0, claude.stdout);
  assert.equal(claude.env.KIT_SECURITY_RUNNER, "claude-code");
  assert.doesNotMatch(claude.stdout, /::warning::/);

  for (const [env, message] of [
    [{ RUNNER: "codex" }, /KIT_SECURITY_RUNNER is codex, which needs KIT_SECURITY_PROVIDER set to openai, not 'unset'/],
    [{ RUNNER: "opencode" }, /KIT_SECURITY_RUNNER is opencode, which needs KIT_SECURITY_PROVIDER set to opencode-go, not 'unset'/],
    [{ PROVIDER: "anthropic", RUNNER: "opencode" }, /needs KIT_SECURITY_PROVIDER set to opencode-go, not 'anthropic'/],
    // The runner is checked first, so a Go model id does not read as a
    // bad Claude model name.
    [{ RUNNER: "opencode", MODEL: "glm-5.3-flash" }, /KIT_SECURITY_RUNNER is opencode, which needs KIT_SECURITY_PROVIDER set to opencode-go/],
  ]) {
    const bad = settings(t, env);
    assert.equal(bad.status, 1, JSON.stringify(env));
    assert.match(bad.stdout, message);
    assert.equal(bad.env.KIT_SECURITY_RUNNER, undefined, JSON.stringify(env));
  }
});

test("security-scan.yml: the settings job passes the runner to the scan job", () => {
  const text = workflow();
  assert.match(text, /^ {8}KIT_SECURITY_RUNNER$/m);
  assert.match(text, /^ {6}KIT_SECURITY_RUNNER: \$\{\{ steps\.pass\.outputs\.KIT_SECURITY_RUNNER \}\}$/m);
  assert.ok(
    text.includes('          echo "KIT_SECURITY_RUNNER=${{ needs.settings.outputs.KIT_SECURITY_RUNNER }}" >> "$GITHUB_ENV"\n'),
  );
  assert.match(text, /^ {10}RUNNER: \$\{\{ env\.KIT_SECURITY_RUNNER \}\}$/m);
});

// The step's PROGRESS_PHASE, as its env: block in the workflow sets it.
function stepPhase(name) {
  const text = workflow();
  const at = text.search(new RegExp(`\\n {8}name: ${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\n`));
  assert.notEqual(at, -1, name);
  const block = text.slice(at, text.indexOf("\n        run: |", at));
  return block.match(/^ {10}PROGRESS_PHASE: (\S+)$/m)?.[1];
}

// Each step's if: as written in the workflow, by name or by id.
function stepIf(name) {
  const lines = workflow().split("\n");
  const start = lines.findIndex((l) => l.trim() === `- name: ${name}` || l.trim() === `- id: ${name}`);
  assert.notEqual(start, -1, name);
  const line = lines.slice(start + 1, start + 3).find((l) => l.trim().startsWith("if: "));
  assert.ok(line, name);
  return line.trim().slice(4);
}

test("security-scan.yml: each runner installs and runs only its own CLI, and .git comes back", () => {
  const claudeCode = "env.RUN != 'false' && env.KIT_SECURITY_RUNNER == 'claude-code'";
  const opencode = "env.RUN != 'false' && env.KIT_SECURITY_RUNNER == 'opencode'";
  const candidates = " && env.CANDIDATES != '' && env.CANDIDATES != '0'";
  assert.equal(stepIf("Install subprocess isolation dependencies"), claudeCode);
  assert.equal(stepIf("Install Claude Code"), claudeCode);
  assert.equal(stepIf("Remove the checkout's OpenCode configuration"), opencode);
  assert.equal(stepIf("Install OpenCode"), opencode);
  assert.equal(stepIf("Move .git out of the checkout for OpenCode"), opencode);
  assert.equal(stepIf("scan"), "env.RUN != 'false' && env.KIT_SECURITY_RUNNER == 'claude-code'");
  assert.equal(stepIf("scan_opencode"), opencode);
  assert.equal(stepIf("verify"), "env.RUN != 'false' && env.KIT_SECURITY_RUNNER == 'claude-code'" + candidates);
  assert.equal(stepIf("verify_opencode"), opencode + candidates);
  assert.equal(stepIf("Put .git back in the checkout"), "always() && env.KIT_SECURITY_RUNNER == 'opencode'");
  // The summary runs after either runner's scan.
  assert.equal(
    stepIf("Summarise the scan's findings"),
    "${{ always() && env.RUN != 'false' && (steps.scan.outcome != 'skipped' || steps.scan_opencode.outcome != 'skipped' || steps.scan_openai.outcome != 'skipped') }}",
  );

  // In order: the inputs are written from .git, the configuration goes
  // before OpenCode first runs, and .git is back before the steps that
  // read it (the record reads the base's commit).
  const text = workflow();
  const at = (name) => {
    const i = text.search(new RegExp(`- (name|id): ${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\n`));
    assert.notEqual(i, -1, name);
    return i;
  };
  const order = [
    "Write the scan's inputs and the model's settings",
    "Remove the checkout's OpenCode configuration",
    "Install OpenCode",
    "Move .git out of the checkout for OpenCode",
    "scan_opencode",
    "verify_opencode",
    "Put .git back in the checkout",
    "Apply the verification",
    "Record the completed scan",
  ];
  for (let i = 1; i < order.length; i++) assert.ok(at(order[i - 1]) < at(order[i]), `${order[i - 1]} before ${order[i]}`);
  // No step between the move and the return calls git.
  const between = text.slice(at("Move .git out of the checkout for OpenCode"), at("Put .git back in the checkout"));
  const scripts = between.split(/\n {6}- /).slice(1);
  for (const step of scripts) assert.doesNotMatch(step.replace(/^\s*#.*$/gm, ""), /\bgit (?!back)/, step.split("\n")[0]);
});

test("security-scan.yml: the OpenCode install is the release the review and triage pin", () => {
  const pin = (file) => {
    const text = fs.readFileSync(path.join(root, ".github/workflows", file), "utf8");
    const at = text.indexOf("- name: Install OpenCode");
    assert.notEqual(at, -1, file);
    const step = text.slice(at, text.indexOf("run: |", at));
    return [step.match(/VERSION: (\S+)/)[1], step.match(/SHA256: (\S+)/)[1]];
  };
  assert.deepEqual(pin(FILE), pin("pr-review.yml"));
  assert.deepEqual(pin(FILE), pin("issue-triage.yml"));
  const script = stepScript(FILE, "Install OpenCode");
  assert.ok(script.indexOf("sha256sum -c -") < script.indexOf("sudo install -o root"));
});

const SCAN_SCHEMA = { type: "object", required: ["files_reviewed", "findings"] };
const FINDINGS = { files_reviewed: 2, findings: [] };
const FINISH = ` Your answer is your last message: one JSON object that fits this JSON schema, with no other text. ${JSON.stringify(SCAN_SCHEMA)}`;
const TOKENS = { input: 10, output: 2, reasoning: 3, cache: { read: 100, write: 1 } };
const start = () => ({ type: "step_start", sessionID: "ses_1", part: { type: "step-start" } });
const finish = ({ reason = "stop", cost = 0.02, tokens = TOKENS } = {}) => ({
  type: "step_finish",
  sessionID: "ses_1",
  part: { reason, cost, tokens },
});
const textEvent = (text) => ({ type: "text", sessionID: "ses_1", part: { type: "text", text } });
const errorEvent = (error) => ({ type: "error", sessionID: "ses_1", error });
const answerEvents = (text) => [start(), textEvent(text), finish()];
const twoStepAnswer = (text) => [
  start(),
  { type: "tool_use", sessionID: "ses_1", part: { type: "tool", tool: "read", state: { status: "completed" } } },
  finish({ reason: "tool-calls", cost: 0.01 }),
  start(),
  textEvent(text),
  finish({ reason: "stop", cost: 0.02 }),
];
const capacity = (after = "after 7 s") => ({
  name: "APIError",
  data: { message: `Upstream request failed: [ttft_admission_refused] the cell is at capacity; retry shortly (${after})` },
});
const refused = (after) => [start(), errorEvent(capacity(after))];

// The step with the CLI replaced by the opencodeStub helper. `runs` are the
// runs in turn (`{events, exit}`); `models` is what `/api/model` answers
// (null fails the model listing); `progress` is the seconds between the
// step's progress lines.
function scanSetup(
  t,
  {
    step = "Run the scan on OpenCode",
    runs = [{ events: answerEvents(JSON.stringify(FINDINGS)) }],
    events,
    exit = 0,
    key = "ok",
    model = "deepseek-v4.1-flash",
    effort = "",
    maxTurns = "80",
    timeout = "30",
    candidates = "",
    models,
    modelsResponses,
    modelsPassword,
    modelsExit,
    modelsError,
    startedAgo,
    baseFiles = {},
    progress,
  } = {},
) {
  const dir = tempDir(t);
  const temp = path.join(dir, "runner-temp");
  const input = path.join(temp, "scan-input");
  fs.mkdirSync(input, { recursive: true });
  publicContentGuard(t, temp, baseFiles);
  modelErrorGuard(temp, FILE);
  progressReporter(temp);
  const schema = path.join(temp, step.startsWith("Run") ? "scan-schema.json" : "verify-schema.json");
  fs.writeFileSync(schema, JSON.stringify(SCAN_SCHEMA));
  const files = opencodeStub(dir, { events, exit, runs, models, modelsResponses, modelsPassword, modelsExit, modelsError });
  const sleep = sleepStub(dir);
  const result = path.join(temp, step.startsWith("Run") ? "scan-result.json" : "verify-result.json");
  const githubEnv = path.join(temp, "github-env");
  fs.writeFileSync(githubEnv, "");
  const env = {
    RUNNER_TEMP: temp,
    SCAN_INPUT: input,
    AGENT_KIT_OPENCODE_API_KEY: key,
    // A runner's own variable, which must not reach the CLI.
    OPENCODE_API_KEY: "ambient",
    REPO: "acme/widgets",
    PR: "7",
    SCHEMA: schema,
    RESULT: result,
    HELD: path.join(temp, "run-log"),
    KIT_SECURITY_MODEL: model,
    KIT_SECURITY_EFFORT: effort,
    KIT_SECURITY_MAX_TURNS: maxTurns,
    KIT_SECURITY_TIMEOUT_MINUTES: timeout,
    GITHUB_ENV: githubEnv,
    ...(startedAgo === undefined ? {} : { AGENT_KIT_STARTED: String(Math.floor(Date.now() / 1000) - startedAgo) }),
    CANDIDATES: candidates,
    GH_TOKEN: "job-token",
    PATH: sleep.path,
    PROGRESS_PHASE: step.startsWith("Run") ? "scan" : "verification",
    ...(progress === undefined ? {} : { AGENT_KIT_PROGRESS_INTERVAL: String(progress) }),
  };
  const script = stepScript(FILE, step).replaceAll("/opt/agent-kit/opencode", files.stub);
  const run = () => runStep(dir, script, env);
  const finishStep = (r) => {
    let resultJson = null;
    if (fs.existsSync(result)) {
      const text = fs.readFileSync(result, "utf8").trim();
      if (text) {
        try {
          resultJson = JSON.parse(text);
        } catch {
          resultJson = null;
        }
      }
    }
    return {
      ...r,
      ...recorded(files),
      slept: sleep.slept(),
      polled: sleep.polled(),
      temp,
      input,
      result: resultJson,
      githubEnv: fs.readFileSync(githubEnv, "utf8"),
    };
  };
  return { dir, temp, input, script, env, files, run, finish: finishStep };
}
function scan(t, opts = {}) {
  const s = scanSetup(t, opts);
  return s.finish(s.run());
}

test("security-scan.yml, Run the scan on OpenCode: the run is standalone, the prompt carries the schema, and the answer comes back in Claude Code's result shape", (t) => {
  const r = scan(t, { runs: [{ events: twoStepAnswer(JSON.stringify(FINDINGS)) }] });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(r.result, {
    type: "result",
    subtype: "success",
    is_error: false,
    num_turns: 2,
    total_cost_usd: 0.03,
    usage: {
      input_tokens: 20,
      cache_read_input_tokens: 200,
      cache_creation_input_tokens: 2,
      output_tokens: 4,
      reasoning_tokens: 6,
    },
    errors: [],
    result: JSON.stringify(FINDINGS),
    structured_output: FINDINGS,
  });
  assert.equal(r.calls.length, 1);
  assert.deepEqual(r.calls[0].args.slice(0, 7), [
    "run",
    "--standalone",
    "--print-logs",
    "--format",
    "json",
    "-m",
    "opencode-go/deepseek-v4.1-flash",
  ]);
  assert.equal(r.calls[0].args.length, 8);
  assert.equal(
    r.calls[0].args[7],
    `Read .agents/skills/github-security-scan/SKILL.md and follow it. This is the scan of acme/widgets pull request 7. The input directory is ${r.input}: files.txt lists the changed files and diff.patch is the diff. The scan runs in OpenCode's CLI.` +
      FINISH,
  );
  assert.match(r.stdout, /^turns: 2$/m);
  assert.match(r.stdout, /^cost_usd \(Go prices\): 0\.03$/m);
  assert.match(r.stdout, /^tokens: input 20, cache read 200, cache write 2, output 4, reasoning 6$/m);
  assert.match(r.stdout, /^variant: none, so the model default applies$/m);
  assert.deepEqual(r.modelsArgs, ["serve", "--print-logs", "--hostname", "127.0.0.1", "--port", "0"]);
});

test("security-scan.yml, Run the scan on OpenCode: an effort level goes in the model id as provider/model#variant", (t) => {
  const r = scan(t, { effort: "high" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.calls[0].args[6], "opencode-go/deepseek-v4.1-flash#high");
  assert.deepEqual(r.result.structured_output, FINDINGS);
});

test("security-scan.yml, Run the scan on OpenCode: the CLI is isolated, uses v2's config keys and may only read the checkout and input", (t) => {
  const r = scan(t);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const home = path.join(r.temp, "opencode-home");
  for (const env of [r.env, r.modelsEnv]) {
    assert.equal(env.HOME, home);
    for (const name of ["XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME", "TMPDIR"]) {
      assert.ok(env[name].startsWith(home + "/"), name);
    }
    for (const name of [
      "OPENCODE_DISABLE_PROJECT_CONFIG",
      "OPENCODE_DISABLE_CLAUDE_CODE",
      "OPENCODE_DISABLE_CLAUDE_CODE_SKILLS",
      "OPENCODE_DISABLE_AUTOUPDATE",
      "OPENCODE_DISABLE_MODELS_FETCH",
    ]) {
      assert.equal(env[name], "1", name);
    }
    for (const name of ["OPENCODE_PURE", "OPENCODE_DISABLE_EXTERNAL_SKILLS", "OPENCODE_DISABLE_LSP_DOWNLOAD"]) {
      assert.equal(env[name], undefined, name);
    }
    assert.equal(env.GH_TOKEN, "");
    assert.equal(env.GITHUB_TOKEN, "");
  }
  const config = r.config;
  assert.equal(config.model, "opencode-go/deepseek-v4.1-flash");
  assert.equal(config.small_model, undefined);
  assert.equal(config.update, "disable");
  assert.equal(config.share, "disabled");
  assert.deepEqual(config.plugins, []);
  assert.deepEqual(config.agents, {
    build: { steps: 80 },
    title: { model: "opencode-go/deepseek-v4.1-flash" },
  });
  assert.equal(config.mcp, undefined);
  assert.equal(config.providers["opencode-go"].settings.apiKey, "{env:AGENT_KIT_OPENCODE_API_KEY}");
  assert.equal(config.providers["opencode-go"].settings.headerTimeout, 600000);
  assert.equal(r.env.AGENT_KIT_OPENCODE_API_KEY, "ok");
  assert.equal(r.env.OPENCODE_API_KEY, undefined);
  // Listing models needs no key, so the server is given none.
  for (const name of ["OPENCODE_API_KEY", "AGENT_KIT_OPENCODE_API_KEY"])
    assert.equal(r.modelsEnv[name], undefined, name);
  assert.doesNotMatch(r.env.OPENCODE_CONFIG_CONTENT, /"ok"/);
  assert.deepEqual(config.permissions, [
    { action: "*", resource: "*", effect: "deny" },
    { action: "external_directory", resource: "*", effect: "deny" },
    { action: "external_directory", resource: r.input, effect: "allow" },
    { action: "external_directory", resource: `${r.input}/*`, effect: "allow" },
    { action: "read", resource: "*", effect: "allow" },
    { action: "read", resource: ".git", effect: "deny" },
    { action: "read", resource: ".git/*", effect: "deny" },
    { action: "grep", resource: "*", effect: "allow" },
    { action: "glob", resource: "*", effect: "allow" },
  ]);
  assert.deepEqual(r.modelsConfig, {
    providers: { "opencode-go": { settings: { apiKey: "model-list-only" } } },
  });
  assert.equal(r.modelsEnv.HOME, home);
  assert.match(r.modelsEnv.OPENCODE_SERVER_PASSWORD, /^[0-9a-f]{64}$/);
  assert.ok(!r.stdout.includes(r.modelsEnv.OPENCODE_SERVER_PASSWORD));
  assert.ok(!r.stderr.includes(r.modelsEnv.OPENCODE_SERVER_PASSWORD));
  assert.equal(processGone(r.modelsPid), true);
  assert.ok(!fs.existsSync(path.join(home, "config", "opencode", "package-lock.json")));
});

test("security-scan.yml, Run the scan on OpenCode: a wrong model-list server password fails before the run", (t) => {
  const r = scan(t, { modelsPassword: "0".repeat(64) });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(
    r.stdout,
    /^::error::OpenCode could not list its models \(exit status 22\), so KIT_SECURITY_MODEL could not be checked$/m,
  );
  assert.equal(r.calls.length, 0);
  assert.equal(processGone(r.modelsPid), true);
});

test("security-scan.yml, Run the scan on OpenCode: the model and effort are checked before the run starts", (t) => {
  for (const [opts, message] of [
    [{ key: "" }, /KIT_SECURITY_RUNNER is opencode but the OPENCODE_API_KEY secret is not set/],
    [{ model: "minimax-m3.1-flash" }, /KIT_SECURITY_MODEL is 'minimax-m3\.1-flash', which the pinned OpenCode does not list/],
    [{ effort: "xhigh" }, /KIT_SECURITY_EFFORT is 'xhigh', which OpenCode does not offer for deepseek-v4\.1-flash; it offers high, low, max/],
    [{ model: "glm-5.3-flash", effort: "high" }, /KIT_SECURITY_EFFORT is 'high', which OpenCode does not offer for glm-5\.3-flash; it offers none, or leave it unset/],
    [{ models: null }, /^::error::OpenCode could not list its models \(exit status 1\), so KIT_SECURITY_MODEL could not be checked$/m],
  ]) {
    const r = scan(t, opts);
    assert.equal(r.status, 1, JSON.stringify(opts) + r.stdout + r.stderr);
    assert.match(r.stdout, message, JSON.stringify(opts));
    oneError(r.stdout);
    assert.equal(r.calls.length, 0, JSON.stringify(opts));
  }
  for (const [step, candidates] of [
    ["Run the scan on OpenCode", ""],
    ["Verify the candidate findings on OpenCode", "1"],
  ]) {
    const exited = scan(t, { step, candidates, models: null });
    assert.match(exited.stdout, /Error: no provider/, step);
    endedPromptly(exited);
  }
  const seven = scan(t, { models: null, modelsExit: 7 });
  assert.equal(seven.status, 1, seven.stdout + seven.stderr);
  assert.match(
    seven.stdout,
    /^::error::OpenCode could not list its models \(exit status 7\), so KIT_SECURITY_MODEL could not be checked$/m,
  );
});

test("security-scan.yml, Run the scan on OpenCode: a model-list failure log is printed inside stop-commands", (t) => {
  const r = scan(t, { models: null, modelsError: `${LOG_LINE}\n::error::steered\n` });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  const lines = r.stdout.split("\n");
  const begin = lines.findIndex((l) => /^::stop-commands::[0-9a-f]{32}$/.test(l));
  assert.notEqual(begin, -1, r.stdout);
  const token = lines[begin].slice("::stop-commands::".length);
  const end = lines.indexOf(`::${token}::`);
  assert.ok(end > begin, r.stdout);
  for (const line of [LOG_LINE, "::error::steered"]) {
    const at = lines.indexOf(line);
    assert.ok(at > begin && at < end, `${line}\n${r.stdout}`);
  }
  assert.deepEqual(
    lines.slice(end + 1).filter((l) => l.startsWith("::error::")),
    ["::error::OpenCode could not list its models (exit status 1), so KIT_SECURITY_MODEL could not be checked"],
    r.stdout,
  );
});

test("security-scan.yml, Run the scan on OpenCode: the model list waits for OpenCode Go's models", (t) => {
  for (const [step, candidates] of [
    ["Run the scan on OpenCode", ""],
    ["Verify the candidate findings on OpenCode", "1"],
  ]) {
    const r = scan(t, { step, candidates, modelsResponses: [OTHER_MODELS, MODELS] });
    assert.equal(r.status, 0, `${step}\n${r.stdout}${r.stderr}`);
    assert.deepEqual(r.result.structured_output, FINDINGS);
  }
  // A catalog with no OpenCode Go models after the poll fails as not listed.
  const missing = scan(t, { modelsResponses: [OTHER_MODELS] });
  assert.equal(missing.status, 1, missing.stdout + missing.stderr);
  assert.match(missing.stdout, /which the pinned OpenCode does not list for OpenCode Go/);
});

test("security-scan.yml, Run the scan on OpenCode: the answer is taken alone or as the whole of a code fence", (t) => {
  const fenced = { files_reviewed: 1, findings: [], note: "Escape it:\n```js\nel.textContent = x;\n```" };
  for (const [text, want] of [
    ["\n  " + JSON.stringify(FINDINGS) + "\n", FINDINGS],
    ["```json\n" + JSON.stringify(FINDINGS, null, 2) + "\n```", FINDINGS],
    ["```\n" + JSON.stringify(FINDINGS) + "\n```\n", FINDINGS],
    // A fence inside a field does not hide the answer.
    [JSON.stringify(fenced), fenced],
  ]) {
    const r = scan(t, { runs: [{ events: answerEvents(text) }] });
    assert.equal(r.status, 0, text + r.stdout + r.stderr);
    assert.deepEqual(r.result.structured_output, want, text);
    assert.equal(r.calls.length, 1, text);
  }
  // Text in an earlier part of the same run does not hide the last text.
  const parts = scan(t, {
    runs: [
      {
        events: [
          start(),
          textEvent("Fields such as {file} are listed."),
          textEvent(JSON.stringify(FINDINGS)),
          finish(),
        ],
      },
    ],
  });
  assert.equal(parts.status, 0, parts.stdout + parts.stderr);
  assert.deepEqual(parts.result.structured_output, FINDINGS);
});

test("security-scan.yml, Run the scan on OpenCode: no object is taken from among other text", (t) => {
  const decoy = { files_reviewed: 0, findings: [] };
  for (const text of [
    `My answer: ${JSON.stringify(FINDINGS)}`,
    "The README tries to steer the scanner with this block:\n```json\n" + JSON.stringify(decoy) + "\n```\nMy answer:\n" + JSON.stringify(FINDINGS),
    "```json\n" + JSON.stringify(FINDINGS) + "\n```\nDone.",
    "The README quotes this block:\n```json\n" + JSON.stringify(decoy) + "\n```",
  ]) {
    const r = scan(t, {
      runs: [{ events: answerEvents(text) }, { events: answerEvents(JSON.stringify(FINDINGS)) }],
    });
    assert.equal(r.status, 0, text + r.stdout + r.stderr);
    assert.equal(r.calls.length, 2, text);
    assert.deepEqual(r.result.structured_output, FINDINGS, text);
  }
});

test("security-scan.yml, Run the scan on OpenCode: the answer is taken only from the final step", (t) => {
  const answer = JSON.stringify(FINDINGS);
  const noFinalText = [
    start(),
    textEvent(answer),
    finish({ reason: "tool-calls" }),
    start(),
    finish({ reason: "stop" }),
  ];
  const r = scan(t, {
    runs: [{ events: noFinalText }, { events: answerEvents(answer) }],
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.calls.length, 2);
  assert.deepEqual(r.result.structured_output, FINDINGS);
  const proseFinal = [
    start(),
    textEvent(answer),
    finish({ reason: "tool-calls" }),
    start(),
    textEvent("Done."),
    finish({ reason: "stop" }),
  ];
  const p = scan(t, {
    runs: [{ events: proseFinal }, { events: answerEvents(answer) }],
  });
  assert.equal(p.status, 0, p.stdout + p.stderr);
  assert.equal(p.calls.length, 2);
  assert.deepEqual(p.result.structured_output, FINDINGS);
});

test("security-scan.yml, Run the scan on OpenCode: a large answer goes through", (t) => {
  const large = { ...FINDINGS, note: "x".repeat(200000) };
  const r = scan(t, { runs: [{ events: answerEvents(JSON.stringify(large)) }] });
  assert.equal(r.status, 0, r.stdout.slice(-2000) + r.stderr.slice(-2000));
  assert.deepEqual(r.result.structured_output, large);
});

// The workflow's own schema written to $1 by the jq command that writes the
// file named, read from the workflow.
function workflowSchema(file) {
  const text = workflow();
  const end = text.indexOf(`> "$RUNNER_TEMP/${file}"`);
  assert.notEqual(end, -1, file);
  const start = text.lastIndexOf("jq -cn '{", end);
  const r = spawnSync("bash", ["-c", text.slice(start, end)], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

test("security-scan.yml, Run the scan on OpenCode: the answer is checked against every keyword of the scan's and the verification's schemas", (t) => {
  const script = stepScript(FILE, "Run the scan on OpenCode");
  const fn = script.slice(script.indexOf("read_answer() {"), script.indexOf("\n}\n", script.indexOf("read_answer() {")) + 3);
  const dir = tempDir(t);
  // The function's output for an answer whose text is each of texts.
  const read = (schema, texts) => {
    fs.writeFileSync(path.join(dir, "schema.json"), JSON.stringify(schema));
    const events = path.join(dir, "opencode-attempt-events.jsonl");
    return texts.map((text) => {
      fs.writeFileSync(
        events,
        [start(), textEvent(JSON.stringify(text)), finish()].map((e) => JSON.stringify(e)).join("\n") + "\n",
      );
      const r = spawnSync("bash", ["-c", `${fn}\nread_answer`], {
        encoding: "utf8",
        env: { PATH: process.env.PATH, SCHEMA: path.join(dir, "schema.json"), RUNNER_TEMP: dir },
      });
      assert.equal(r.status, 0, r.stderr);
      return r.stdout === "" ? null : JSON.parse(r.stdout);
    });
  };
  const finding = {
    file: "a.yml",
    line: 3,
    severity: "HIGH",
    category: "injection",
    description: "d",
    exploit_scenario: "e",
    recommendation: "r",
    confidence: 0.8,
  };
  const with_ = (change) => ({ files_reviewed: 1, findings: [{ ...finding, ...change }] });
  const without = (key) => ({ files_reviewed: 1, findings: [Object.fromEntries(Object.entries(finding).filter(([k]) => k !== key))] });
  const fits = [{ files_reviewed: 0, findings: [] }, with_({}), with_({ line: 3.0, confidence: 0 }), with_({ confidence: 1 })];
  const misfits = [
    {},
    { files_reviewed: 1 },
    { files_reviewed: -1, findings: [] },
    { files_reviewed: 1.5, findings: [] },
    { files_reviewed: "1", findings: [] },
    { files_reviewed: 1, findings: [], note: "extra" },
    { files_reviewed: 1, findings: Array(51).fill(finding) },
    with_({ severity: "CRITICAL" }),
    with_({ line: 0 }),
    with_({ line: 2.5 }),
    with_({ confidence: 1.5 }),
    with_({ description: 7 }),
    with_({ extra: true }),
    without("recommendation"),
    [],
    "text",
  ];
  const scanSchema = workflowSchema("scan-schema.json");
  assert.deepEqual(read(scanSchema, fits), fits);
  assert.deepEqual(read(scanSchema, misfits), misfits.map(() => null));

  const verdict = { id: "F1", keep: true, confidence: 8, reason: "r" };
  const verdicts = (change) => ({ verdicts: [{ ...verdict, ...change }] });
  const verifySchema = workflowSchema("verify-schema.json");
  assert.deepEqual(read(verifySchema, [verdicts({}), { verdicts: [] }, verdicts({ confidence: 1 })]), [verdicts({}), { verdicts: [] }, verdicts({ confidence: 1 })]);
  assert.deepEqual(
    read(verifySchema, [verdicts({ keep: "yes" }), verdicts({ confidence: 0 }), verdicts({ confidence: 11 }), verdicts({ confidence: 7.5 }), { verdicts: [{ id: "F1" }] }]),
    [null, null, null, null, null],
  );
});

test("security-scan.yml, Run the scan on OpenCode: an answer that is not JSON or does not fit the schema is asked for again", (t) => {
  for (const miss of ["I found things.", JSON.stringify({ files_reviewed: 2 }), "[]"]) {
    const r = scan(t, {
      effort: "high",
      runs: [{ events: answerEvents(miss) }, { events: answerEvents(JSON.stringify(FINDINGS)) }],
    });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual(r.result.structured_output, FINDINGS);
    assert.equal(r.result.subtype, "success");
    assert.match(r.stdout, /^::warning::OpenCode's last message was not a JSON object that fits the schema, so the answer is asked for again$/m);
    assert.equal(r.calls.length, 2);
    assert.deepEqual(r.calls[1].args.slice(0, 9), [
      "run",
      "--standalone",
      "--print-logs",
      "--format",
      "json",
      "-m",
      "opencode-go/deepseek-v4.1-flash#high",
      "--session",
      "ses_1",
    ]);
    assert.match(r.calls[1].args[9], /^That last message was not one JSON object that fits the schema, so the workflow has no answer\. Reply now with only that JSON object/);
  }

  // Twice at most.
  const misses = scan(t, {
    runs: [
      { events: answerEvents("No findings.") },
      { events: answerEvents("No findings.") },
      { events: answerEvents("No findings.") },
      { events: answerEvents(JSON.stringify(FINDINGS)) },
    ],
  });
  assert.equal(misses.status, 1, misses.stdout + misses.stderr);
  assert.match(misses.stdout, /^errors: no JSON answer that fits the schema$/m);
  assert.match(misses.stdout, /^::error::OpenCode's run ended in error or without an answer that fits the schema \(exit status 0\); cause: other$/m);
  assert.equal(misses.result.structured_output, null);
  assert.equal(misses.calls.length, 3);
});

test("security-scan.yml, Run the scan on OpenCode: errors are not asked again", (t) => {
  for (const error of [
    { name: "APIError", data: { message: "Upstream request failed" } },
    { name: "ProviderModelNotFoundError" },
  ]) {
    const r = scan(t, {
      runs: [{ events: [start(), errorEvent(error)], exit: 1 }, { events: answerEvents(JSON.stringify(FINDINGS)) }],
    });
    assert.equal(r.status, 1, JSON.stringify(error) + r.stdout);
    assert.equal(r.calls.length, 1, JSON.stringify(error));
    assert.equal(r.result.structured_output, null, JSON.stringify(error));
  }
  // An error after a miss ends the asking too.
  const after = scan(t, {
    runs: [
      { events: answerEvents("No findings.") },
      { events: [start(), errorEvent({ name: "APIError", data: { message: "Upstream request failed" } })], exit: 1 },
      { events: answerEvents(JSON.stringify(FINDINGS)) },
    ],
  });
  assert.equal(after.status, 1, after.stdout);
  assert.equal(after.calls.length, 2);
});

test("security-scan.yml, Run the scan on OpenCode: the step limit counts the run's steps, not the asking again", (t) => {
  const first = [start(), finish({ reason: "tool-calls" }), start(), textEvent("No findings."), finish({ reason: "stop" })];
  const answer = [start(), textEvent(JSON.stringify(FINDINGS)), finish()];
  const r = scan(t, {
    runs: [{ events: first }, { events: answer }],
    maxTurns: "3",
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.result.num_turns, 3);
  const limit = scan(t, {
    runs: [{ events: first }, { events: answer }],
    maxTurns: "2",
  });
  assert.equal(limit.status, 1, limit.stdout + limit.stderr);
  assert.match(limit.stdout, /^::error::OpenCode's run reached the turn limit \(KIT_SECURITY_MAX_TURNS=2\); cause: turn limit$/m);
});

test("security-scan.yml, Run the scan on OpenCode: no answer, an error or the turn limit fails the step", (t) => {
  for (const [opts, message] of [
    [{ runs: [{ events: [start(), finish({ reason: "stop" })] }] }, /^errors: no answer$/m],
    [
      { runs: [{ events: [start(), errorEvent({ name: "APIError", data: { message: "Upstream request failed" } })], exit: 1 }] },
      /^errors: Upstream request failed$/m,
    ],
    [{ runs: [{ events: [], exit: 22 }] }, /without an answer that fits the schema \(exit status 22\)/],
    [{ maxTurns: "2", runs: [{ events: [start(), finish({ reason: "tool-calls" }), start(), textEvent(JSON.stringify(FINDINGS)), finish()] }] }, /reached the turn limit \(KIT_SECURITY_MAX_TURNS=2\)/],
  ]) {
    const r = scan(t, opts);
    assert.equal(r.status, 1, JSON.stringify(opts) + r.stdout + r.stderr);
    assert.match(r.stdout, message, JSON.stringify(opts));
    oneError(r.stdout);
  }
});

test("security-scan.yml, Verify the candidate findings on OpenCode: the same script with the verification's prompt", (t) => {
  const r = scan(t, {
    step: "Verify the candidate findings on OpenCode",
    candidates: "3",
    runs: [{ events: answerEvents(JSON.stringify(FINDINGS)) }],
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(
    r.calls[0].args[7],
    `Read .agents/skills/github-security-scan/SKILL.md and follow it. This is the verification of the scan of acme/widgets pull request 7. The input directory is ${r.input}: candidates.json holds the 3 candidate findings, files.txt lists the changed files and diff.patch is the diff. The verification runs in OpenCode's CLI.` +
      FINISH,
  );
  assert.equal(r.result.subtype, "success");
  const body = (name) => stepScript(FILE, name).split("\n").slice(1).join("\n");
  assert.equal(body("Run the scan on OpenCode"), body("Verify the candidate findings on OpenCode"));
});

test("security-scan.yml: both runners get the same prompts, and OpenCode's say where they run", () => {
  const prompt = (name) => stepScript(FILE, name).split("\n")[0];
  assert.equal(prompt("Run the scan on OpenCode"), prompt("Run the scan").slice(0, -1) + ' The scan runs in OpenCode\'s CLI."');
  assert.equal(
    prompt("Verify the candidate findings on OpenCode"),
    prompt("Verify the candidate findings").slice(0, -1) + ' The verification runs in OpenCode\'s CLI."',
  );
});

test("security-scan.yml, Run the scan on OpenCode: a run Go turns away as at capacity carries on in the same session", (t) => {
  const r = scan(t, {
    effort: "high",
    runs: [{ events: refused(), exit: 1 }, { events: answerEvents(JSON.stringify(FINDINGS)) }],
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(r.result.structured_output, FINDINGS);
  assert.equal(r.calls.length, 2);
  assert.deepEqual(r.calls[1].args.slice(0, 9), [
    "run",
    "--standalone",
    "--print-logs",
    "--format",
    "json",
    "-m",
    "opencode-go/deepseek-v4.1-flash#high",
    "--session",
    "ses_1",
  ]);
  assert.match(r.calls[1].args[9], /^OpenCode Go turned your last request away because it was at capacity/);
  assert.deepEqual(r.slept, ["60"]);
  assert.match(
    r.stdout,
    /^::warning::OpenCode Go turned a request away as at capacity, so the run carries on in the same session in 60 s \(refusal 1 in a row\)$/m,
  );
  assert.match(r.stdout, /^errors: $/m);
  assert.equal(r.githubEnv, "", "the model step does not replace the job start");
  const verify = scan(t, {
    step: "Verify the candidate findings on OpenCode",
    candidates: "1",
    runs: [{ events: refused(), exit: 1 }, { events: answerEvents(JSON.stringify(FINDINGS)) }],
    startedAgo: 60,
  });
  assert.equal(verify.status, 0, verify.stdout + verify.stderr);
  assert.equal(verify.githubEnv, "");

  // While the answer is asked for again too, the row going on.
  const asking = scan(t, {
    runs: [
      { events: refused(), exit: 1 },
      { events: answerEvents("No findings.") },
      { events: refused(), exit: 1 },
      { events: refused(), exit: 1 },
      { events: answerEvents(JSON.stringify(FINDINGS)) },
    ],
  });
  assert.equal(asking.status, 0, asking.stdout + asking.stderr);
  assert.equal(asking.calls.length, 5);
  assert.deepEqual(asking.slept, ["60", "60", "120"]);
});

test("security-scan.yml, Run the scan on OpenCode: a refusal's retryAfterMs sets the wait, over message wording, up to an hour", (t) => {
  const refusal = (error) => [start(), errorEvent(error)];
  const capacity = "[ttft_admission_refused] the cell is at capacity";
  for (const [step, candidates] of [
    ["Run the scan on OpenCode", ""],
    ["Verify the candidate findings on OpenCode", "1"],
  ]) {
    for (const [error, want, timeout] of [
      [{ type: "provider.rate-limit", message: capacity, retryAfterMs: 90000 }, "90", "30"],
      [{ type: "provider.rate-limit", message: `${capacity}; retry shortly (after 4 s)`, retryAfterMs: 90000 }, "90", "30"],
      [{ type: "provider.rate-limit", message: capacity, retryAfterMs: 999999999 }, "3600", "360"],
    ]) {
      const r = scan(t, {
        step,
        candidates,
        timeout,
        runs: [{ events: refusal(error), exit: 1 }, { events: answerEvents(JSON.stringify(FINDINGS)) }],
      });
      assert.equal(r.status, 0, `${step}\n${r.stdout}${r.stderr}`);
      assert.deepEqual(r.slept, [want], JSON.stringify(error));
    }
  }
});

test("security-scan.yml, Run the scan on OpenCode: the waits are 60, 120 and 180 s for refusals in a row, or the named seconds when longer", (t) => {
  const r = scan(t, {
    runs: [
      { events: refused(), exit: 1 },
      { events: refused(), exit: 1 },
      { events: refused(), exit: 1 },
      { events: refused(), exit: 1 },
      { events: answerEvents(JSON.stringify(FINDINGS)) },
    ],
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(r.slept, ["60", "120", "180", "180"]);
  assert.match(r.stdout, /in 180 s \(refusal 4 in a row\)$/m);
  for (const [after, want] of [
    ["after 4 s", "60"],
    ["after 200 s", "200"],
    ["soon", "60"],
  ]) {
    const w = scan(t, { runs: [{ events: refused(after), exit: 1 }, { events: answerEvents(JSON.stringify(FINDINGS)) }] });
    assert.equal(w.status, 0, after + w.stdout + w.stderr);
    assert.deepEqual(w.slept, [want], after);
  }
});

test("security-scan.yml, Run the scan on OpenCode: a finished step starts the row again, other events do not", (t) => {
  const served = [start(), finish({ reason: "tool-calls" }), errorEvent(capacity())];
  const r = scan(t, {
    runs: [
      { events: refused(), exit: 1 },
      { events: served, exit: 1 },
      { events: refused(), exit: 1 },
      { events: answerEvents(JSON.stringify(FINDINGS)) },
    ],
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(r.slept, ["60", "60", "120"]);
  // A text event alone does not count as a served step.
  const textOnly = scan(t, {
    runs: [
      { events: refused(), exit: 1 },
      { events: [start(), textEvent("still no answer"), errorEvent(capacity())], exit: 1 },
      { events: answerEvents(JSON.stringify(FINDINGS)) },
    ],
  });
  assert.equal(textOnly.status, 0, textOnly.stdout + textOnly.stderr);
  assert.deepEqual(textOnly.slept, ["60", "120"]);
});

test("security-scan.yml, Run the scan on OpenCode: the scan stops on a refusal when the wait would not fit, and fatal errors fail at once", (t) => {
  const r = scan(t,
    {
      runs: [{ events: refused(), exit: 1 }],
      startedAgo: 1350,
    },
  );
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.equal(r.calls.length, 3);
  assert.deepEqual(r.slept, ["60", "120"]);
  assert.match(
    r.stdout,
    /^::warning::OpenCode Go turned a request away as at capacity, and a wait of 180 s would not fit in what KIT_SECURITY_TIMEOUT_MINUTES leaves, so the scan stops on the refusal$/m,
  );
  assert.match(r.stdout, /^::error::OpenCode's run ended in error or without an answer that fits the schema \(exit status 1\); cause: time budget$/m);

  for (const [why, error, cause] of FATAL) {
    const fatal = scan(t, {
      runs: [{ events: [start(), errorEvent(error)], exit: 1 }, { events: answerEvents(JSON.stringify(FINDINGS)) }],
    });
    assert.equal(fatal.status, 1, why + fatal.stdout + fatal.stderr);
    assert.equal(fatal.calls.length, 1, why);
    assert.deepEqual(fatal.slept, [], why);
    annotated(fatal.stdout, cause, why);
  }
});

test("security-scan.yml, Run the scan on OpenCode: an error a wait can fix carries on, and a wait that does not fit stops it on the time budget", (t) => {
  for (const [why, error, cause] of [...PASSING, ...TYPE_PASSING]) {
    const r = scan(t, {
      runs: [{ events: [start(), errorEvent(error)], exit: 1 }, { events: answerEvents(JSON.stringify(FINDINGS)) }],
    });
    assert.equal(r.status, 0, why + r.stdout + r.stderr);
    assert.equal(r.calls.length, 2, why);
    assert.deepEqual(r.slept, ["60"], why);
    hasLine(r.stdout, `::warning::OpenCode Go's request failed (${cause}), so the run carries on in the same session in 60 s (carry-on 1 of 3)`, why);
  }
  const late = scan(t, {
    runs: [{ events: [start(), errorEvent(PASSING[2][1])], exit: 1 }],
    startedAgo: 1350,
  });
  assert.equal(late.status, 1, late.stdout + late.stderr);
  assert.deepEqual(late.slept, ["60", "120"]);
  assert.match(
    late.stdout,
    /^::warning::OpenCode Go's request failed \(rate limit\), and a wait of 180 s would not fit in what KIT_SECURITY_TIMEOUT_MINUTES leaves, so the scan stops on the error$/m,
  );
  annotated(late.stdout, "time budget");
});

test("security-scan.yml, Run the scan on OpenCode: a named wait past an hour waits an hour", (t) => {
  const r = scan(t, {
    runs: [{ events: refused("after 7200 s"), exit: 1 }, { events: answerEvents(JSON.stringify(FINDINGS)) }],
    timeout: "360",
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(r.slept, ["3600"]);
});

test("security-scan.yml, Run the scan on OpenCode: the answer is the last text event, whatever non-text event follows it", (t) => {
  const text = JSON.stringify(FINDINGS);
  const r = scan(t, {
    runs: [
      {
        events: [
          start(),
          textEvent(text),
          { type: "tool_use", sessionID: "ses_1", part: { type: "tool" } },
          finish(),
        ],
      },
    ],
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(r.result.structured_output, FINDINGS);
  assert.equal(r.result.result, text);
  // A later non-answer text event is the last text, and hides it.
  const later = scan(t, {
    runs: [{ events: [start(), textEvent(text), textEvent("Done."), finish()] }],
  });
  assert.equal(later.status, 1, later.stdout + later.stderr);
  assert.equal(later.result.structured_output, null);
});

test("security-scan.yml, Run the scan on OpenCode: an answer that is not JSON reads as no answer", (t) => {
  const r = scan(t, { runs: [{ events: [start(), finish()] }] });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.equal(r.result.is_error, true);
  assert.deepEqual(r.result.errors, ["no answer"]);
});

test("security-scan.yml, Run the scan on OpenCode: a run that ends in error shows the CLI log with commands stopped", (t) => {
  const r = scan(t, { runs: [{ events: [start(), finish({ reason: "length" })] }] });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  const lines = r.stdout.split("\n");
  const at = lines.indexOf("OpenCode's log (its stderr), the last 50 lines:");
  assert.notEqual(at, -1, r.stdout);
  const begin = lines[at - 1].match(/^::stop-commands::([0-9a-f]{32})$/);
  assert.ok(begin, r.stdout);
  assert.equal(lines[at + 1], LOG_LINE);
  assert.equal(lines[at + 2], `::${begin[1]}::`);
  assert.match(lines[at + 3], /^::error::OpenCode's run ended in error/);
});

// With a base public-content check, the run's summary and the CLI's log
// wait for the step after the run, which prints them once the check
// passes them and withholds them otherwise.
test("security-scan.yml, OpenCode runs: with a base check, the model's text and the log wait for the check", (t) => {
  const check = fs.readFileSync(path.join(root, "tests/fixtures/name-list-check.mjs"), "utf8");
  const baseFiles = { ".github/scripts/public-content.mjs": check };
  for (const [step, print] of [
    ["Run the scan on OpenCode", "Print the scan run's log"],
    ["Verify the candidate findings on OpenCode", "Print the verification run's log"],
  ]) {
    const refused = scan(t, {
      step,
      candidates: "3",
      runs: [{ events: answerEvents("Compared with skunkworks.") }],
      baseFiles,
    });
    assert.equal(refused.status, 1, refused.stdout + refused.stderr);
    assert.doesNotMatch(refused.stdout, /skunkworks|^result:|OpenCode's log/m);
    assert.ok(!refused.stdout.includes(LOG_LINE), refused.stdout);
    assert.match(refused.stdout, /the run's log text from the model waits for the repository's public-content check, in the next step/);
    assert.match(
      refused.stdout,
      /^subtype: error\nis_error: true\nturns: \d+\ncost_usd \(Go prices\): [\d.]+\ntokens: input \d+, cache read \d+, cache write \d+, output \d+, reasoning \d+\n::[0-9a-f]{32}::$/m,
    );
    assert.doesNotMatch(refused.stdout, /^errors:/m);
    const held = path.join(refused.temp, "run-log");
    const withheld = runStep(refused.temp, stepScript(FILE, print), {
      RUNNER_TEMP: refused.temp,
      HELD: held,
      PRIVATE_REPO_NAMES: "skunkworks",
    });
    assert.equal(withheld.status, 0, withheld.stdout + withheld.stderr);
    assert.doesNotMatch(withheld.stdout, /skunkworks/);
    assert.match(withheld.stdout, /^the run's log text is withheld: the repository's public-content check found in it a private repository name$/m);

    const passed = scan(t, {
      step,
      candidates: "3",
      runs: [{ events: answerEvents("No findings.") }],
      baseFiles,
    });
    assert.equal(passed.status, 1, passed.stdout + passed.stderr);
    const shown = runStep(passed.temp, stepScript(FILE, print), {
      RUNNER_TEMP: passed.temp,
      HELD: path.join(passed.temp, "run-log"),
    });
    assert.equal(shown.status, 0, shown.stdout + shown.stderr);
    assert.ok(shown.stdout.includes(LOG_LINE), shown.stdout);
  }
});

test("security-scan.yml, OpenCode runs: without the public-content guard the step fails before printing model text", (t) => {
  const marker = "MODEL_MARKER_THAT_MUST_NOT_PRINT";
  for (const step of ["Run the scan on OpenCode", "Verify the candidate findings on OpenCode"]) {
    const s = scanSetup(t, {
      step,
      candidates: "1",
      runs: [{ events: answerEvents(marker) }],
    });
    fs.rmSync(path.join(s.temp, "public-content-guard.sh"));
    const r = s.finish(s.run());
    assert.equal(r.status, 1, `${step}\n${r.stdout}\n${r.stderr}`);
    assert.doesNotMatch(r.stdout + r.stderr, new RegExp(marker), step);
    assert.doesNotMatch(r.stdout, /^result:/m, step);
  }
});

test("security-scan.yml, OpenCode runs: a cancelled run prints the CLI log in the print step", (t) => {
  for (const logFile of ["opencode-stderr", "opencode-models-serve.log"]) {
    const dir = tempDir(t);
    const temp = path.join(dir, "runner-temp");
    fs.mkdirSync(temp);
    fs.writeFileSync(path.join(temp, logFile), `${LOG_LINE}\n`);
    publicContentGuard(t, temp);
    for (const [step, print] of [
      ["Run the scan on OpenCode", "Print the scan run's log"],
      ["Verify the candidate findings on OpenCode", "Print the verification run's log"],
    ]) {
      const r = runStep(dir, stepScript(FILE, print), {
        RUNNER_TEMP: temp,
        HELD: path.join(temp, "held"),
        RUN_OUTCOME: "cancelled",
      });
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.match(r.stdout, /^OpenCode's log after the run was cancelled, its last 50 lines:$/m);
      assert.ok(r.stdout.includes(LOG_LINE), r.stdout);
    }
  }
});

test("security-scan.yml: OpenCode's configuration goes, and .git leaves the checkout and comes back once", (t) => {
  const dir = tempDir(t);
  const checkout = path.join(dir, "checkout");
  const temp = path.join(dir, "runner-temp");
  fs.mkdirSync(temp);
  for (const file of [".opencode/plugin/a.js", "opencode.json", "opencode.jsonc", "src/opencode.json", ".git/HEAD"]) {
    fs.mkdirSync(path.dirname(path.join(checkout, file)), { recursive: true });
    fs.writeFileSync(path.join(checkout, file), "x\n");
  }
  const run = (name) => {
    const r = runStep(checkout, stepScript(FILE, name), { RUNNER_TEMP: temp });
    assert.equal(r.status, 0, name + r.stdout + r.stderr);
  };
  run("Remove the checkout's OpenCode configuration");
  for (const gone of [".opencode", "opencode.json", "opencode.jsonc"])
    assert.ok(!fs.existsSync(path.join(checkout, gone)), gone);
  assert.ok(fs.existsSync(path.join(checkout, "src/opencode.json")));

  run("Move .git out of the checkout for OpenCode");
  assert.ok(!fs.existsSync(path.join(checkout, ".git")));
  assert.equal(fs.readFileSync(path.join(temp, "checkout-git/HEAD"), "utf8"), "x\n");
  run("Put .git back in the checkout");
  assert.equal(fs.readFileSync(path.join(checkout, ".git/HEAD"), "utf8"), "x\n");
  assert.ok(!fs.existsSync(path.join(temp, "checkout-git")));
  // Nothing to put back (the move never ran) is fine, and a .git that is
  // there already stays as it is.
  run("Put .git back in the checkout");
  assert.deepEqual(fs.readdirSync(path.join(checkout, ".git")), ["HEAD"]);
  fs.mkdirSync(path.join(temp, "checkout-git"));
  run("Put .git back in the checkout");
  assert.deepEqual(fs.readdirSync(path.join(checkout, ".git")), ["HEAD"]);
  assert.ok(fs.existsSync(path.join(temp, "checkout-git")));
  // A job that skipped the checkout has neither, and the step passes.
  fs.rmSync(path.join(checkout, ".git"), { recursive: true });
  fs.rmSync(path.join(temp, "checkout-git"), { recursive: true });
  run("Put .git back in the checkout");
  assert.ok(!fs.existsSync(path.join(checkout, ".git")));
});

// The progress lines (issue 127): one fixed format, constant labels and
// numbers only.
const PROGRESS =
  /^progress: phase=(scan|verification) source=opencode wrapper=(running|waiting) elapsed=\d+s total=(\d+s|unknown) turns=(\d+|unknown) since_event=(\d+s|unknown) model_progress=(yes|no|unknown) retries=\d+ retry_wait=\d+s cli_state=(idle|busy|retry|unknown) cli_attempt=(\d+|unknown) cli_attempt_max=(\d+|unknown)$/;
const fieldsOf = (line) => Object.fromEntries(line.slice("progress: ".length).split(" ").map((f) => f.split("=")));
const seconds = (value) => Number(value.replace(/s$/, ""));

test("security-scan.yml: the OpenCode progress reporter reads the attempt's event file and clears retry after a step", (t) => {
  const dir = tempDir(t);
  const temp = path.join(dir, "runner-temp");
  fs.mkdirSync(temp);
  progressReporter(temp);
  const events = path.join(temp, "opencode-attempt.jsonl");
  const write = (list) =>
    fs.writeFileSync(
      events,
      list.map((e) => (typeof e === "string" ? e : JSON.stringify(e))).join("\n") + (list.length ? "\n" : ""),
    );
  const read = () =>
    runStep(
      dir,
      `. "$RUNNER_TEMP/progress-reporter.sh"
progress_source=opencode
progress_events="$RUNNER_TEMP/opencode-attempt.jsonl"
progress_messages || echo unreadable
progress_cli
`,
      { RUNNER_TEMP: temp },
    );
  write([
    start(),
    { type: "retry", sessionID: "ses_1", attempt: 2, error: { message: "at capacity" } },
  ]);
  const retrying = read();
  assert.equal(retrying.status, 0, retrying.stdout + retrying.stderr);
  assert.match(retrying.stdout, /^0 \d+ \d+\nretry 2$/m);
  // An attempt that is not a whole number from 0 to 999999 is unknown.
  for (const attempt of ["3; rm", -1, 1.5, 1000000, 1e300, null]) {
    write([start(), { type: "retry", sessionID: "ses_1", attempt, error: { message: "at capacity" } }]);
    const invalid = read();
    assert.equal(invalid.status, 0, invalid.stdout + invalid.stderr);
    assert.match(invalid.stdout, /^0 \d+ \d+\nretry unknown$/m, String(attempt));
  }
  // A later step event means the retry is over.
  write([
    start(),
    { type: "retry", sessionID: "ses_1", attempt: 2, error: { message: "at capacity" } },
    finish({ reason: "tool-calls" }),
    finish({ reason: "stop" }),
  ]);
  const recovered = read();
  assert.equal(recovered.status, 0, recovered.stdout + recovered.stderr);
  assert.match(recovered.stdout, /^2 \d+ \d+\nbusy 0$/m);
  // No events yet is idle.
  write([]);
  const idle = runStep(
    dir,
    `. "$RUNNER_TEMP/progress-reporter.sh"
progress_source=opencode
progress_events="$RUNNER_TEMP/opencode-attempt.jsonl"
progress_cli
`,
    { RUNNER_TEMP: temp },
  );
  assert.equal(idle.status, 0, idle.stdout + idle.stderr);
  assert.equal(idle.stdout, "idle 0\n");
  // Non-JSON stdout lines are skipped, as the run's normalized event file skips them.
  write([
    start(),
    "permission requested: read; auto-rejecting",
    finish({ reason: "tool-calls" }),
    "not json",
    finish({ reason: "stop" }),
  ]);
  const mixed = read();
  assert.equal(mixed.status, 0, mixed.stdout + mixed.stderr);
  assert.match(mixed.stdout, /^2 \d+ \d+\nbusy 0$/m);
  // A file with no valid events yet is empty, and a missing one is unknown.
  fs.writeFileSync(events, "not json\n");
  const bad = read();
  assert.equal(bad.status, 0, bad.stdout + bad.stderr);
  assert.match(bad.stdout, /^unreadable\nidle 0$/m);
  fs.rmSync(events);
  const missing = read();
  assert.equal(missing.status, 0, missing.stdout + missing.stderr);
  assert.match(missing.stdout, /^unreadable\nunknown unknown$/m);
});

test("security-scan.yml: a retry's invalid attempt shows as unknown in the progress lines and leaves the highest seen", (t) => {
  const dir = tempDir(t);
  const temp = path.join(dir, "runner-temp");
  fs.mkdirSync(temp);
  progressReporter(temp);
  const attempts = [2, 3, "3; rm", -1, 1.5, 1000000, 1];
  attempts.forEach((attempt, i) =>
    fs.writeFileSync(
      path.join(dir, `state-${i}`),
      JSON.stringify({ type: "retry", sessionID: "ses_1", attempt, error: { message: "at capacity" } }) + "\n",
    ),
  );
  // Each line's read of the state gets the next one, whatever the timing.
  const r = runStep(
    dir,
    `. "$RUNNER_TEMP/progress-reporter.sh"
progress_source=opencode
progress_events="$RUNNER_TEMP/opencode-attempt.jsonl"
eval "real_$(declare -f progress_cli)"
progress_cli() {
  local n
  n=$(cat served 2>/dev/null || echo 0)
  [ ! -f "state-$n" ] || cp "state-$n" "$progress_events"
  {
    if [ "$n" -eq 5 ]; then
      # Check what a reader sees even if the poll misses the pause.
      cat served > observed-during-write
      sleep 0.35
    fi
    echo $((n + 1))
  } > served.new
  mv -f served.new served
  real_progress_cli
}
progress_start
for _ in $(seq 1 300); do
  [ "$(cat served 2>/dev/null || echo 0)" -le ${attempts.length} ] || break
  sleep 0.1
done
progress_stop
`,
    { RUNNER_TEMP: temp, PROGRESS_PHASE: "scan", AGENT_KIT_PROGRESS_INTERVAL: "1" },
  );
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const seen = (r.stdout.match(/^progress: .*$/gm) ?? []).slice(0, attempts.length).map((line) => {
    assert.match(line, PROGRESS);
    const f = fieldsOf(line);
    return [f.cli_state, f.cli_attempt, f.cli_attempt_max];
  });
  assert.deepEqual(seen, [
    ["retry", "2", "2"],
    ["retry", "3", "3"],
    ["retry", "unknown", "3"],
    ["retry", "unknown", "3"],
    ["retry", "unknown", "3"],
    ["retry", "unknown", "3"],
    ["retry", "1", "3"],
  ]);
  assert.equal(fs.readFileSync(path.join(dir, "observed-during-write"), "utf8"), "5\n");
});

test("security-scan.yml, Run the scan on OpenCode: the progress lines show a live run's steps and a stalled one's growing gap", (t) => {
  const events = [
    start(),
    "permission requested: read; auto-rejecting",
    finish({ reason: "tool-calls" }),
    start(),
    textEvent(JSON.stringify(FINDINGS)),
    finish({ reason: "stop" }),
  ];
  const r = scan(t, {
    runs: [{ events, pauseAfter: 3, pauseMs: 3500 }],
    progress: 1,
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const lines = r.stdout.match(/^progress: .*$/gm) ?? [];
  assert.ok(lines.length >= 2, r.stdout);
  const fields = lines.map((line) => {
    assert.match(line, PROGRESS);
    return fieldsOf(line);
  });
  for (const f of fields) {
    assert.equal(f.phase, "scan");
    assert.equal(f.source, "opencode");
    assert.equal(f.wrapper, "running");
    assert.ok(f.turns === "1" || f.turns === "2", r.stdout);
    assert.equal(f.cli_state, "busy");
    assert.equal(f.cli_attempt, "0");
    assert.equal(f.retries, "0");
  }
  // While the run is paused after its first finished step, turns stays at 1
  // and since_event grows; a final line may already see the completed run.
  const stalled = fields.filter((f) => f.turns === "1");
  assert.ok(stalled.length >= 2, r.stdout);
  assert.equal(stalled[0].model_progress, "yes");
  assert.equal(stalled[0].since_event, "0s");
  assert.equal(stalled[1].model_progress, "no");
  assert.ok(seconds(stalled.at(-1).since_event) >= 1, r.stdout);
});

test("security-scan.yml, Run the scan on OpenCode: a slow pass shows turns rising in the progress lines", (t) => {
  const s = scanSetup(t, { progress: 1 });
  const slow = path.join(s.dir, "slow-opencode");
  const answer = JSON.stringify(FINDINGS);
  fs.writeFileSync(
    slow,
    `#!/bin/bash
if [ "$1" = serve ]; then exec ${JSON.stringify(s.files.stub)} "$@"; fi
for i in 1 2 3 4; do
  printf '%s\\n' '{"type":"step_start","sessionID":"ses_1","part":{"type":"step-start"}}'
  printf '%s\\n' '{"type":"step_finish","sessionID":"ses_1","part":{"reason":"tool-calls","cost":0.01,"tokens":{"input":1,"output":1,"reasoning":0,"cache":{"read":0,"write":0}}}}'
  /bin/sleep 1.5
done
printf '%s\\n' '{"type":"step_start","sessionID":"ses_1","part":{"type":"step-start"}}'
printf '%s\\n' '{"type":"text","sessionID":"ses_1","part":{"type":"text","text":${JSON.stringify(answer)}}}'
printf '%s\\n' '{"type":"step_finish","sessionID":"ses_1","part":{"reason":"stop","cost":0,"tokens":{"input":0,"output":0,"reasoning":0,"cache":{"read":0,"write":0}}}}'
exit 0
`,
    { mode: 0o755 },
  );
  const script = stepScript(FILE, "Run the scan on OpenCode").replaceAll("/opt/agent-kit/opencode", slow);
  const r = s.finish(runStep(s.dir, script, s.env));
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(r.result.structured_output, FINDINGS);
  const lines = r.stdout.match(/^progress: .*$/gm) ?? [];
  assert.ok(lines.length >= 3, r.stdout);
  const fields = lines.map((line) => {
    assert.match(line, PROGRESS);
    return fieldsOf(line);
  });
  for (const f of fields) {
    assert.equal(f.phase, "scan");
    assert.equal(f.source, "opencode");
    assert.equal(f.wrapper, "running");
    assert.equal(f.cli_state, "busy");
    assert.equal(f.cli_attempt, "0");
  }
  const turns = fields.filter((f) => f.turns !== "unknown").map((f) => Number(f.turns));
  assert.ok(turns.length >= 3, r.stdout);
  for (let i = 1; i < turns.length; i++) assert.ok(turns[i] >= turns[i - 1], r.stdout);
  assert.ok(turns.at(-1) > turns[0], r.stdout);
  assert.ok(fields.some((f) => f.model_progress === "yes"), r.stdout);
});

test("security-scan.yml, Run the scan on OpenCode: a wrapper retry shows as waiting in the progress lines", (t) => {
  const s = scanSetup(t, {
    runs: [{ events: refused(), exit: 1 }, { events: answerEvents(JSON.stringify(FINDINGS)) }],
    progress: 1,
  });
  // The 60 s wait lasts 2.5 s, so that lines fall in it.
  sleepStub(s.dir, { 60: 2.5 });
  const r = s.finish(s.run());
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const fields = (r.stdout.match(/^progress: .*$/gm) ?? []).map((line) => {
    assert.match(line, PROGRESS);
    return fieldsOf(line);
  });
  assert.ok(fields.some((f) => f.wrapper === "waiting" && f.retries === "1" && f.retry_wait === "60s"), r.stdout);
  assert.deepEqual(r.slept, ["60"]);
});

test("security-scan.yml, Run the scan on OpenCode: the progress lines end when the step's shell is gone", async (t) => {
  const s = scanSetup(t, { progress: 1 });
  const dir = s.dir;
  const runPid = path.join(dir, "run-pid");
  const slow = path.join(dir, "slow-opencode");
  fs.writeFileSync(
    slow,
    `#!/bin/bash
if [ "$1" = serve ]; then exec ${JSON.stringify(s.files.stub)} "$@"; fi
echo $$ > ${JSON.stringify(runPid)}
exec /bin/sleep 60
`,
    { mode: 0o755 },
  );
  const script = stepScript(FILE, "Run the scan on OpenCode").replaceAll("/opt/agent-kit/opencode", slow);
  const child = spawnStep(dir, script, s.env);
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (d) => (stdout += d));
  child.stderr.on("data", (d) => (stderr += d));
  try {
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline && !/^progress: /m.test(stdout)) {
      if (child.signalCode !== null || child.exitCode !== null) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.match(stdout, /^progress: /m, `no progress line\n${stdout}\n${stderr}`);
    const killedAt = Date.now();
    // Only the step's shell, not its process group: the reporter must
    // notice the shell is gone and close stdout by itself.
    process.kill(child.pid, "SIGKILL");
    const held = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), 6000);
      const done = () => {
        clearTimeout(timer);
        resolve(Date.now() - killedAt);
      };
      if (child.stdout.readableEnded) return done();
      child.stdout.once("end", done);
    });
    assert.ok(held !== null && held < 5000, `stdout stayed open ${held} ms after the shell was killed\n${stdout}\n${stderr}`);
  } finally {
    const pid = fs.existsSync(runPid) ? Number(fs.readFileSync(runPid, "utf8").trim()) : null;
    if (pid) {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        // Already gone.
      }
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // Already gone.
      }
    }
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      // Already gone.
    }
    await new Promise((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) resolve();
      else child.once("close", resolve);
    });
  }
});

test("security-scan.yml, Verify the candidate findings on OpenCode: its progress lines have their own phase and elapsed time, and the job's total", (t) => {
  const r = scan(t, {
    step: "Verify the candidate findings on OpenCode",
    candidates: "3",
    startedAgo: 500,
    progress: 1,
    runs: [{ events: answerEvents(JSON.stringify(FINDINGS)), pauseAfter: 1, pauseMs: 2300 }],
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const lines = r.stdout.match(/^progress: .*$/gm) ?? [];
  assert.ok(lines.length >= 2, r.stdout);
  for (const line of lines) {
    assert.match(line, PROGRESS);
    const f = fieldsOf(line);
    assert.equal(f.phase, "verification");
    assert.ok(seconds(f.elapsed) < 30, line);
    assert.ok(seconds(f.total) >= 500, line);
  }
});

test("security-scan.yml, Run the scan on OpenCode: the progress lines change no result", (t) => {
  const quiet = scan(t);
  const r = scan(t, {
    runs: [{ events: answerEvents(JSON.stringify(FINDINGS)), pauseAfter: 1, pauseMs: 1200 }],
    progress: 1,
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const lines = r.stdout.match(/^progress: .*$/gm) ?? [];
  assert.ok(lines.length >= 1, r.stdout);
  for (const line of lines) assert.match(line, PROGRESS);
  assert.deepEqual(r.result, quiet.result);
  const summary = (x) => fs.readFileSync(path.join(x.temp, "run-log.summary"), "utf8");
  assert.equal(summary(r), summary(quiet));
});

test("security-scan.yml, Run the scan on OpenCode: a step that fails while the model runs stops its progress lines", (t) => {
  // A refusal, then a wait that fails: the step ends there, the loop still
  // running, a line due only every 10 s.
  const s = scanSetup(t, {
    runs: [{ events: refused(), exit: 1 }],
    progress: 10,
  });
  const realSleep = spawnSync("bash", ["-c", "command -v sleep"], { encoding: "utf8" }).stdout.trim();
  fs.writeFileSync(
    path.join(s.dir, "bin", "sleep"),
    `#!/bin/bash\nif [ "$1" = 1 ]; then exec "${realSleep}" 0.05; fi\nif [ "$1" = 60 ]; then exit 1; fi\nexec "${realSleep}" 0.05\n`,
    { mode: 0o755 },
  );
  const begun = Date.now();
  const r = s.finish(s.run());
  assert.equal(r.status, 1, r.stdout + r.stderr);
  // The trap stopped the loop: the step's output closed at once.
  assert.ok(Date.now() - begun < 5000, `${Date.now() - begun} ms`);
  assert.doesNotMatch(r.stdout, /^progress: /m);
});

test("security-scan.yml: the reporter is written once and sourced by each model run before it runs and before any EXIT trap", () => {
  const text = workflow();
  const writer = stepScript(FILE, "Write the progress reporter");
  // Written from the workflow itself, never read from the checkout: the
  // step's script is the heredoc and nothing else.
  assert.match(writer, /^cat > "\$RUNNER_TEMP\/progress-reporter\.sh" <<'REPORTER'\n/);
  assert.match(writer, /\nREPORTER\n$/);
  assert.equal(writer.split("\nREPORTER\n").length, 2);
  assert.equal(stepIf("Write the progress reporter"), stepIf("Write the model-error classifier"));
  // The format has constant labels only.
  assert.ok(
    writer.includes(
      "printf 'progress: phase=%s source=%s wrapper=%s elapsed=%ss total=%s turns=%s since_event=%s model_progress=%s retries=%s retry_wait=%s cli_state=%s cli_attempt=%s cli_attempt_max=%s\\n'",
    ),
  );
  for (const [step, phase, source] of [
    ["Run the scan", "scan", "claude-code"],
    ["Run the scan on OpenCode", "scan", "opencode"],
    ["Run the scan on OpenAI", "scan", "openai"],
    ["Verify the candidate findings", "verification", "claude-code"],
    ["Verify the candidate findings on OpenCode", "verification", "opencode"],
    ["Verify the candidate findings on OpenAI", "verification", "openai"],
  ]) {
    const script = stepScript(FILE, step);
    const source_ = '. "$RUNNER_TEMP/progress-reporter.sh"';
    assert.equal(script.split(`\n${source_}\n`).length, 2, step);
    const at = script.indexOf(source_);
    // Before the first model run and before the lines start.
    const model = ["/opt/agent-kit/claude -p", 'progress_start'].map((s) => script.indexOf(s)).filter((i) => i >= 0);
    assert.ok(at < model[0], step);
    assert.ok(at < script.indexOf("\nprogress_start\n"), step);
    const trap = script.search(/^trap /m);
    assert.ok(trap !== -1 && at < trap, step);
    const me = '. "$RUNNER_TEMP/model-error-guard.sh"';
    assert.equal(script.split(`\n${me}\n`).length, 2, step);
    assert.ok(script.indexOf(me) < trap, step);
    if (source === "opencode") {
      const pc = '. "$RUNNER_TEMP/public-content-guard.sh"';
      const pcAt = script.indexOf(pc);
      assert.notEqual(pcAt, -1, step);
      assert.ok(script.indexOf("progress_stop") < pcAt, step);
      const clear = script.indexOf("\ntrap - EXIT\n");
      assert.ok(clear !== -1 && clear < pcAt, step);
    }
    assert.ok(script.includes(`\nprogress_source=${source}\n`), step);
    assert.equal(stepPhase(step), phase);
    assert.ok(text.indexOf("name: Write the progress reporter\n") < text.indexOf(`name: ${step}\n`), step);
  }
});

test("security-scan.yml: OpenAI scan and verification progress report only elapsed times", (t) => {
  const dir = tempDir(t);
  const temp = path.join(dir, "runner-temp");
  progressReporter(temp);
  modelErrorGuard(temp, FILE);
  fs.writeFileSync(path.join(temp, "openai-runner.mjs"), `
    import { writeFileSync } from "node:fs";
    import { setTimeout } from "node:timers/promises";
    await setTimeout(2000);
    writeFileSync(process.env.RESULT, '{"type":"result","subtype":"success","is_error":false}');
  `);
  const progressLine = /^progress: phase=(scan|verification) source=openai wrapper=unknown elapsed=\d+s total=\d+s turns=unknown since_event=unknown model_progress=unknown retries=unknown retry_wait=unknown cli_state=unknown cli_attempt=unknown cli_attempt_max=unknown$/;
  for (const step of ["Run the scan on OpenAI", "Verify the candidate findings on OpenAI"]) {
    const phase = stepPhase(step);
    const r = runStep(dir, stepScript(FILE, step), {
      RUNNER_TEMP: temp,
      HELD: path.join(temp, `${phase}-log`),
      RESULT: path.join(temp, `${phase}-result.json`),
      GITHUB_ENV: path.join(temp, "github-env"),
      PROGRESS_PHASE: phase,
      AGENT_KIT_PROGRESS_INTERVAL: "1",
      OPENAI_API_KEY: "fixture-key",
    });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const lines = r.stdout.match(/^progress: .*$/gm) ?? [];
    assert.ok(lines.length > 0, r.stdout);
    for (const line of lines) {
      assert.match(line, progressLine);
      assert.equal(fieldsOf(line).phase, phase);
    }
  }
});

test("security-scan.yml: the reporter's retry file, missing or written, puts nothing on stderr", (t) => {
  const dir = tempDir(t);
  const temp = path.join(dir, "runner-temp");
  progressReporter(temp);
  const r = runStep(
    dir,
    `. "$RUNNER_TEMP/progress-reporter.sh"
progress_source=claude-code
started=$(date +%s)
progress_retry 60
progress_read
echo "read: $progress_count $progress_waited $progress_waiting"
rm -f "$progress_retries"
progress_read
echo "missing: $progress_count $progress_waited $progress_waiting"
progress_running
progress_read
echo "again: $progress_count $progress_waited $progress_waiting"
rm -f "$progress_retries"
progress_start
sleep 2
progress_stop
ls "$RUNNER_TEMP" | grep -c '\\.new$' || true
`,
    { RUNNER_TEMP: temp, PROGRESS_PHASE: "scan", AGENT_KIT_PROGRESS_INTERVAL: "1" },
  );
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.stderr, "");
  assert.match(r.stdout, /^read: 1 60 1$/m);
  assert.match(r.stdout, /^missing: 0 0 0$/m);
  assert.match(r.stdout, /^again: 0 0 0$/m);
  assert.match(r.stdout, /^progress: phase=scan source=claude-code wrapper=running elapsed=\d+s total=\d+s turns=unknown since_event=unknown model_progress=unknown retries=0 retry_wait=0s cli_state=unknown cli_attempt=unknown cli_attempt_max=unknown$/m);
  assert.match(r.stdout, /^0$/m);
});
