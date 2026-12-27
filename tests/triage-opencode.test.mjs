// issue-triage's OpenCode runner (KIT_TRIAGE_RUNNER=opencode, the default
// on OpenCode Go): the settings step's runner checks, which steps run on
// each runner, and "Run the triage on OpenCode" read from the workflow and
// run with bash against a stub OpenCode CLI that lists its models, records
// its environment, its arguments and the configuration it was given, and
// answers with the events of a run.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { PASSING, annotated, cliCarryOnTests } from "./helpers/model-errors.mjs";
import { LOG_LINE, MODELS, OTHER_MODELS, endedPromptly, opencodeStub, ownEnvNames, processGone, recorded, sleepStub } from "./helpers/opencode.mjs";
import { root, tempDir } from "./helpers/server.mjs";
import { oneError, runStep, stepScript, modelErrorGuard } from "./helpers/workflow.mjs";

const FILE = "issue-triage.yml";
const TRIAGE_ALLOWED =
  "Read,Grep,Glob,mcp__agent-kit__view,mcp__agent-kit__comments,mcp__agent-kit__comment_body,mcp__agent-kit__search,mcp__agent-kit__read_issue,mcp__agent-kit__open_prs,mcp__agent-kit__info,mcp__agent-kit__add_label,mcp__agent-kit__remove_label,mcp__agent-kit__comment";
const SWEEP_ALLOWED = "mcp__agent-kit__list_eligible,mcp__agent-kit__dispatch";

function settings(t, env) {
  const dir = tempDir(t);
  const envFile = path.join(dir, "github-env");
  fs.writeFileSync(envFile, "");
  const r = runStep(dir, stepScript(FILE, "Read the triage settings"), { GITHUB_ENV: envFile, ...env });
  const written = Object.fromEntries(
    fs
      .readFileSync(envFile, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => l.split(/=(.*)/s).slice(0, 2)),
  );
  return { ...r, env: written };
}

test("issue-triage.yml: the runner follows the provider unless set, and opencode needs the Go provider", (t) => {
  const unset = settings(t, {});
  assert.equal(unset.status, 0, unset.stdout);
  assert.equal(unset.env.KIT_TRIAGE_RUNNER, "claude-code");
  assert.doesNotMatch(unset.stdout, /::warning::/);

  // On Go triage runs in OpenCode's CLI unless the setting says not.
  const go = settings(t, { PROVIDER: "opencode-go" });
  assert.equal(go.status, 0, go.stdout);
  assert.equal(go.env.KIT_TRIAGE_RUNNER, "opencode");
  assert.equal(go.env.KIT_TRIAGE_MODEL, "deepseek-v4.1-flash");
  assert.doesNotMatch(go.stdout, /::warning::/);

  // An effort level goes on to the run step, which passes it as a variant.
  const named = settings(t, { PROVIDER: "opencode-go", RUNNER: "opencode", EFFORT: "high" });
  assert.equal(named.status, 0, named.stdout);
  assert.equal(named.env.KIT_TRIAGE_EFFORT, "high");

  // Claude Code on Go runs when the setting asks for it, with a warning.
  const claudeOnGo = settings(t, { PROVIDER: "opencode-go", RUNNER: "claude-code" });
  assert.equal(claudeOnGo.status, 0, claudeOnGo.stdout);
  assert.equal(claudeOnGo.env.KIT_TRIAGE_RUNNER, "claude-code");
  assert.match(
    claudeOnGo.stdout,
    /^::warning::the setting KIT_TRIAGE_RUNNER is claude-code on OpenCode Go, where Claude Code runs Go's models slower than OpenCode's CLI; the kit recommends leaving it unset \(unset\)$/m,
  );

  // A model Go serves only on its Chat Completions endpoint is a Go model
  // id like any other.
  const chat = settings(t, { PROVIDER: "opencode-go", RUNNER: "opencode", MODEL: "glm-5.3-flash" });
  assert.equal(chat.status, 0, chat.stdout);
  assert.equal(chat.env.KIT_TRIAGE_MODEL, "glm-5.3-flash");

  for (const [env, message] of [
    [{ RUNNER: "codex" }, /KIT_TRIAGE_RUNNER is codex, which needs KIT_TRIAGE_PROVIDER set to openai, not 'unset'/],
    // The error names where the value came from.
    [
      { RUNNER: "codex", FROM_KIT_TRIAGE_RUNNER: ".github/gh-agent-kit.yml line 3" },
      /not 'unset' \(\.github\/gh-agent-kit\.yml line 3; KIT_TRIAGE_PROVIDER: unset\)/,
    ],
    [{ RUNNER: "opencode" }, /KIT_TRIAGE_RUNNER is opencode, which needs KIT_TRIAGE_PROVIDER set to opencode-go, not 'unset'/],
    [{ PROVIDER: "anthropic", RUNNER: "opencode" }, /needs KIT_TRIAGE_PROVIDER set to opencode-go, not 'anthropic'/],
    // The runner is checked first, so a Go model id does not read as a
    // bad Claude model name.
    [{ RUNNER: "opencode", MODEL: "glm-5.3-flash" }, /KIT_TRIAGE_RUNNER is opencode, which needs KIT_TRIAGE_PROVIDER set to opencode-go/],
    [{ PROVIDER: "opencode-go", RUNNER: "opencode", MODEL: "muse-spark-1.3-contributor" }, /Contributor model/],
  ]) {
    const bad = settings(t, env);
    assert.equal(bad.status, 1, JSON.stringify(env));
    assert.match(bad.stdout, message);
    // A refused runner is never passed on.
    if (message.source.includes("KIT_TRIAGE_RUNNER")) assert.equal(bad.env.KIT_TRIAGE_RUNNER, undefined, JSON.stringify(env));
  }
});

test("issue-triage.yml: the turn and time limits default, and a value out of range fails", (t) => {
  const unset = settings(t, {});
  assert.equal(unset.status, 0, unset.stdout);
  assert.equal(unset.env.KIT_TRIAGE_MAX_TURNS, "40");
  assert.equal(unset.env.KIT_TRIAGE_TIMEOUT_MINUTES, "15");
  const set = settings(t, { MAX_TURNS: "500", TIMEOUT: "360" });
  assert.equal(set.status, 0, set.stdout);
  assert.equal(set.env.KIT_TRIAGE_MAX_TURNS, "500");
  assert.equal(set.env.KIT_TRIAGE_TIMEOUT_MINUTES, "360");
  // Claude Code on the Anthropic API, as set, gives no warning.
  const claude = settings(t, { PROVIDER: "anthropic", RUNNER: "claude-code" });
  assert.equal(claude.status, 0, claude.stdout);
  assert.doesNotMatch(claude.stdout, /::warning::/);
  // A number too long for bash's test would read as not too large.
  for (const [env, name, value, max] of [
    [{ MAX_TURNS: "501" }, "KIT_TRIAGE_MAX_TURNS", "501", 500],
    [{ MAX_TURNS: "1".repeat(21) }, "KIT_TRIAGE_MAX_TURNS", "1".repeat(21), 500],
    [{ TIMEOUT: "361" }, "KIT_TRIAGE_TIMEOUT_MINUTES", "361", 360],
  ]) {
    const bad = settings(t, env);
    assert.equal(bad.status, 1, JSON.stringify(env));
    assert.match(bad.stdout, new RegExp(`::error::the setting ${name} must be a whole number from 1 to ${max}, not '${value}' \\(unset\\)`));
    assert.equal(bad.env[name], undefined, JSON.stringify(env));
  }
});

// Each step's if: as written in the workflow.
function stepIf(name) {
  const lines = fs.readFileSync(path.join(root, ".github/workflows", FILE), "utf8").split("\n");
  const start = lines.findIndex((l) => l.trim() === `- name: ${name}`);
  assert.notEqual(start, -1, name);
  const line = lines[start + 1].trim();
  assert.match(line, /^if: /, name);
  return line.slice(4);
}

test("issue-triage.yml: each runner installs and runs only its own CLI", () => {
  // Every step reads the value the settings job checked, so an unknown
  // runner never reaches the triage job.
  const claudeCode = "env.KIT_TRIAGE_RUNNER == 'claude-code' && steps.gate.outputs.skip != 'true'";
  assert.equal(stepIf("Install subprocess isolation dependencies"), claudeCode);
  assert.equal(stepIf("Install Claude Code"), claudeCode);
  assert.equal(stepIf("Install OpenCode"), "env.KIT_TRIAGE_RUNNER == 'opencode' && steps.gate.outputs.skip != 'true'");
  assert.equal(stepIf("Run the triage"), "env.KIT_TRIAGE_RUNNER == 'claude-code' && steps.gate.outputs.skip != 'true'");
  assert.equal(stepIf("Run the triage on OpenCode"), "env.KIT_TRIAGE_RUNNER == 'opencode' && steps.gate.outputs.skip != 'true'");
});

test("issue-triage.yml: the OpenCode install checks the binary before installing it", () => {
  const script = stepScript(FILE, "Install OpenCode");
  const check = script.indexOf("sha256sum -c -");
  const install = script.indexOf("sudo install");
  assert.ok(check !== -1 && install !== -1 && check < install);
  assert.match(script, /github\.com\/anomalyco\/opencode\/releases\/download\/v\$VERSION\/opencode-linux-x64\.tar\.gz/);
});

const SUCCESS = [
  { type: "step_start", part: { type: "step-start" } },
  { type: "tool_use", part: { type: "tool", tool: "read", state: { status: "completed" } } },
  {
    type: "step_finish",
    part: { reason: "tool-calls", cost: 0.25, tokens: { input: 10, output: 2, reasoning: 1, cache: { read: 5, write: 0 } } },
  },
  { type: "step_start", part: { type: "step-start" } },
  { type: "text", part: { type: "text", text: "Triaged." } },
  {
    type: "step_finish",
    part: { reason: "stop", cost: 0.5, tokens: { input: 1, output: 3, reasoning: 0, cache: { read: 7, write: 2 } } },
  },
];

// The run step with the CLI replaced by a stub that serves `/api/model`, writes
// what the run was started with and prints `events` (one JSON object a
// line) with `exit`, or each of `runs` in turn, and sleep replaced by one
// that records its waits.
function run(
  t,
  {
    events = SUCCESS,
    exit = 0,
    runs,
    key = "ok",
    allowed = TRIAGE_ALLOWED,
    maxTurns = "40",
    timeout = "30",
    startedAgo,
    effort = "",
    serverArgs,
    serverEnv = {},
    models,
    modelsResponses,
    modelsExit,
    modelsError,
    modelsPassword,
    model = "glm-5.3-flash",
    state,
    result,
  } = {},
) {
  const dir = tempDir(t);
  const temp = path.join(dir, "runner-temp");
  fs.mkdirSync(temp);
  modelErrorGuard(temp, FILE);
  // state: the server's state file; result: what the events file held before.
  const stateFile = path.join(temp, "agent-kit-state.json");
  if (state) fs.writeFileSync(stateFile, JSON.stringify(state));
  if (result !== undefined) fs.writeFileSync(path.join(temp, "opencode-events.jsonl"), result);
  const files = opencodeStub(dir, { events, exit, runs, models, modelsResponses, modelsExit, modelsError, modelsPassword, stateFile });
  const sleep = sleepStub(dir);
  const githubEnv = path.join(temp, "github-env");
  fs.writeFileSync(githubEnv, "");
  const mcp = {
    mcpServers: {
      "agent-kit": {
        command: "node",
        args: serverArgs ?? ["/opt/agent-kit/mcp-server.mjs", "triage"],
        env: { GH_TOKEN_FILE: path.join(temp, "gh-token"), GITHUB_REPOSITORY: "acme/widgets", TRIAGE_ISSUE: "8", ...serverEnv },
      },
    },
  };
  const script = stepScript(FILE, "Run the triage on OpenCode").replaceAll("/opt/agent-kit/opencode", files.stub);
  const r = runStep(dir, script, {
    RUNNER_TEMP: temp,
    RESULT: path.join(temp, "opencode-events.jsonl"),
    GITHUB_WORKSPACE: dir,
    AGENT_KIT_OPENCODE_API_KEY: key,
    // A runner's own variable, which must not reach the CLI.
    OPENCODE_API_KEY: "ambient",
    ALLOWED: allowed,
    MCP_CONFIG: JSON.stringify(mcp),
    KIT_TRIAGE_MODEL: model,
    KIT_TRIAGE_EFFORT: effort,
    KIT_TRIAGE_MAX_TURNS: maxTurns,
    KIT_TRIAGE_TIMEOUT_MINUTES: timeout,
    GITHUB_ENV: githubEnv,
    ...(startedAgo === undefined ? {} : { AGENT_KIT_STARTED: String(Math.floor(Date.now() / 1000) - startedAgo) }),
    PROMPT: "Read the skill.",
    GH_TOKEN: "job-token",
    PATH: sleep.path,
  });
  return { ...r, ...recorded(files), slept: sleep.slept(), polled: sleep.polled(), githubEnv: fs.readFileSync(githubEnv, "utf8"), temp, dir };
}

test("issue-triage.yml, Run the triage on OpenCode: the run gets the Go model and an isolated configuration", (t) => {
  const r = run(t);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(r.args, ["run", "--standalone", "--print-logs", "--format", "json", "-m", "opencode-go/glm-5.3-flash", "Read the skill."]);
  assert.equal(r.config.model, "opencode-go/glm-5.3-flash");
  assert.equal(r.config.small_model, undefined);
  assert.equal(r.config.update, "disable");
  assert.equal(r.config.share, "disabled");
  assert.deepEqual(r.config.agents, {
    build: { steps: 40 },
    title: { model: "opencode-go/glm-5.3-flash" },
  });
  // The key reaches OpenCode by its environment, never in the configuration.
  assert.equal(r.env.AGENT_KIT_OPENCODE_API_KEY, "ok");
  assert.equal(r.env.OPENCODE_API_KEY, undefined);
  // Listing models needs no key, so the server is given none.
  for (const name of ["OPENCODE_API_KEY", "AGENT_KIT_OPENCODE_API_KEY"])
    assert.equal(r.modelsEnv[name], undefined, name);
  assert.equal(r.config.providers["opencode-go"].settings.apiKey, "{env:AGENT_KIT_OPENCODE_API_KEY}");
  // 10 minutes for the response headers, not 1.19.3's 5 (#198).
  assert.equal(r.config.providers["opencode-go"].settings.headerTimeout, 600000);
  assert.doesNotMatch(r.env.OPENCODE_CONFIG_CONTENT, /"ok"/);
  assert.deepEqual(r.config.plugins, []);
  for (const name of [
    "OPENCODE_DISABLE_PROJECT_CONFIG",
    "OPENCODE_DISABLE_CLAUDE_CODE",
    "OPENCODE_DISABLE_CLAUDE_CODE_SKILLS",
    "OPENCODE_DISABLE_AUTOUPDATE",
    "OPENCODE_DISABLE_MODELS_FETCH",
  ]) {
    assert.equal(r.env[name], "1", name);
  }
  for (const name of ["OPENCODE_PURE", "OPENCODE_DISABLE_EXTERNAL_SKILLS", "OPENCODE_DISABLE_LSP_DOWNLOAD"]) {
    assert.equal(r.env[name], undefined, name);
  }
  const home = path.join(r.temp, "opencode-home");
  assert.equal(r.env.HOME, home);
  for (const name of ["XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME", "TMPDIR"]) {
    assert.ok(r.env[name].startsWith(home + "/"), name);
  }
  assert.equal(r.env.GH_TOKEN, "");
  assert.equal(r.env.GITHUB_TOKEN, "");
  assert.match(r.stdout, /^steps: 2$/m);
  assert.match(r.stdout, /^cost_usd \(Go prices\): 0\.75$/m);
  assert.match(r.stdout, /^tokens: input 11, cache read 12, cache write 2, output 5, reasoning 1$/m);
  assert.match(r.stdout, /^result: Triaged\.$/m);
  assert.deepEqual(r.modelsArgs, ["serve", "--print-logs", "--hostname", "127.0.0.1", "--port", "0"]);
  assert.deepEqual(r.modelsConfig, {
    providers: { "opencode-go": { settings: { apiKey: "model-list-only" } } },
  });
  assert.equal(r.modelsEnv.HOME, home);
  assert.match(r.modelsEnv.OPENCODE_SERVER_PASSWORD, /^[0-9a-f]{64}$/);
  assert.ok(!r.stdout.includes(r.modelsEnv.OPENCODE_SERVER_PASSWORD));
  assert.ok(!r.stderr.includes(r.modelsEnv.OPENCODE_SERVER_PASSWORD));
  assert.equal(processGone(r.modelsPid), true);
  // No v1 plugin-install seed is written into the empty home.
  assert.ok(!fs.existsSync(path.join(home, "config", "opencode", "package-lock.json")));
});

test("issue-triage.yml, Run the triage on OpenCode: a wrong model-list server password fails before the run", (t) => {
  const r = run(t, { modelsPassword: "0".repeat(64) });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(
    r.stdout,
    /^::error::OpenCode could not list its models \(exit status 22\), so KIT_TRIAGE_MODEL could not be checked$/m,
  );
  assert.equal(r.calls.length, 0);
  assert.equal(processGone(r.modelsPid), true);
});

test("issue-triage.yml, Run the triage on OpenCode: the model must be listed and an effort level one of its variants", (t) => {
  // glm-5.3-flash has no variants in the stub's list.
  const r = run(t, { effort: "high" });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /^::error::the setting KIT_TRIAGE_EFFORT is 'high', which OpenCode does not offer for glm-5\.3-flash; it offers none, or leave it unset$/m);
  assert.equal(r.env, null);
  const script = stepScript(FILE, "Run the triage on OpenCode");
  assert.match(script, /model_arg="\$model_arg#\$KIT_TRIAGE_EFFORT"/);
  const unlisted = run(t, { models: "" });
  assert.equal(unlisted.status, 1, unlisted.stdout + unlisted.stderr);
  assert.match(unlisted.stdout, /^::error::the setting KIT_TRIAGE_MODEL is 'glm-5\.3-flash', which the pinned OpenCode does not list for OpenCode Go$/m);
  assert.equal(unlisted.env, null);
  const failed = run(t, { modelsExit: 1, models: "Error: no provider\n" });
  endedPromptly(failed);
  assert.equal(failed.status, 1, failed.stdout + failed.stderr);
  assert.match(failed.stdout, /^::error::OpenCode could not list its models \(exit status 1\), so KIT_TRIAGE_MODEL could not be checked$/m);
  oneError(failed.stdout);
  assert.match(failed.stdout, /Error: no provider/);
  assert.equal(failed.env, null);
});

test("issue-triage.yml, Run the triage on OpenCode: a model-list failure log is printed inside stop-commands", (t) => {
  const r = run(t, {
    modelsExit: 1,
    models: "Error: no provider\n",
    modelsError: `${LOG_LINE}\n::error::steered\n`,
  });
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
    ["::error::OpenCode could not list its models (exit status 1), so KIT_TRIAGE_MODEL could not be checked"],
    r.stdout,
  );
});

test("issue-triage.yml, Run the triage on OpenCode: everything is denied but reads and the run's server tools", (t) => {
  const triage = run(t).config.permissions;
  assert.deepEqual(triage.slice(0, 7), [
    { action: "*", resource: "*", effect: "deny" },
    { action: "external_directory", resource: "*", effect: "deny" },
    { action: "read", resource: "*", effect: "allow" },
    { action: "read", resource: ".git", effect: "deny" },
    { action: "read", resource: ".git/*", effect: "deny" },
    { action: "grep", resource: "*", effect: "allow" },
    { action: "glob", resource: "*", effect: "allow" },
  ]);
  const tools = TRIAGE_ALLOWED.split(",")
    .filter((n) => n.startsWith("mcp__"))
    .map((n) => n.replace("mcp__agent-kit__", "agent-kit_"));
  assert.deepEqual(
    triage.slice(7),
    tools.map((tool) => ({ action: tool, resource: "*", effect: "allow" })),
  );
  for (const k of ["bash", "edit", "webfetch", "websearch", "task", "skill"]) {
    assert.ok(!triage.some((rule) => rule.action === k), k);
  }

  // The sweep's tools only, but still the reads the skill needs.
  const sweep = run(t, { allowed: SWEEP_ALLOWED }).config.permissions;
  assert.deepEqual(
    sweep.filter((rule) => rule.action.startsWith("agent-kit_")),
    [
      { action: "agent-kit_list_eligible", resource: "*", effect: "allow" },
      { action: "agent-kit_dispatch", resource: "*", effect: "allow" },
    ],
  );
  assert.ok(sweep.some((rule) => rule.action === "read" && rule.resource === "*" && rule.effect === "allow"));

  const unknown = run(t, { allowed: "Read,Bash" });
  assert.equal(unknown.status, 5, unknown.stdout + unknown.stderr);
  assert.match(unknown.stderr, /no OpenCode permission for the allowed tool Bash/);
  assert.equal(unknown.env, null);
});

test("issue-triage.yml, Run the triage on OpenCode: the MCP server starts with its own variables and no key", (t) => {
  const dump = path.join(tempDir(t), "dump-env.mjs");
  fs.writeFileSync(dump, "process.stdout.write(JSON.stringify(process.env));\n");
  const r = run(t, { serverArgs: [dump] });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const command = r.config.mcp.servers["agent-kit"].command;
  assert.equal(r.config.mcp.servers["agent-kit"].type, "local");
  assert.deepEqual(r.config.mcp.servers["agent-kit"].timeout, {
    startup: 120000,
    catalog: 120000,
    execution: 120000,
  });
  assert.deepEqual(command.slice(0, 2), ["/usr/bin/env", "-i"]);
  assert.equal(command.at(-1), dump);
  // Started as OpenCode would start it, with the key in the parent's
  // environment.
  const started = spawnSync(command[0], command.slice(1), {
    encoding: "utf8",
    env: { ...process.env, AGENT_KIT_OPENCODE_API_KEY: "ok", GH_TOKEN: "job-token" },
  });
  assert.equal(started.status, 0, started.stderr);
  const env = JSON.parse(started.stdout);
  assert.equal(env.AGENT_KIT_OPENCODE_API_KEY, undefined);
  assert.equal(env.GH_TOKEN, undefined);
  assert.deepEqual(ownEnvNames(env), [
    "GH_TOKEN_FILE",
    "GITHUB_REPOSITORY",
    "GITHUB_WORKSPACE",
    "HOME",
    "PATH",
    "TRIAGE_ISSUE",
  ]);
  assert.equal(env.GITHUB_WORKSPACE, r.dir);
  assert.notEqual(env.HOME, path.join(r.temp, "opencode-home"));
});

test("issue-triage.yml, Run the triage on OpenCode: a failed, unfinished or exhausted run fails the step", (t) => {
  const finish = (reason) => ({ type: "step_finish", part: { reason, cost: 0, tokens: {} } });
  const start = { type: "step_start", part: {} };
  for (const [opts, message] of [
    [
      {
        events: [{ type: "error", error: { name: "APIError", data: { message: "Upstream request failed: Invalid credential" } } }],
        exit: 1,
      },
      /^errors: Upstream request failed: Invalid credential$/m,
    ],
    [{ events: [start, { type: "error", error: { name: "ProviderModelNotFoundError" } }, finish("stop")] }, /^errors: ProviderModelNotFoundError$/m],
    [{ events: SUCCESS, exit: 3 }, /OpenCode's run ended in error \(exit status 3\)/],
    [{ events: [start, finish("length")] }, /^last step: length$/m],
    [{ events: [start, finish("tool-calls"), start, finish("stop")], maxTurns: "2" }, /reached the turn limit \(KIT_TRIAGE_MAX_TURNS=2\)/],
    [{ events: ["not json", ""] }, /OpenCode exited with status 0 and no events/],
  ]) {
    const r = run(t, opts);
    assert.equal(r.status, 1, JSON.stringify(opts) + r.stdout);
    assert.match(r.stdout, message, JSON.stringify(opts));
    oneError(r.stdout);
  }
  // A line that is not an event is left out of the summary.
  const noisy = run(t, { events: ["starting", "42", '"text"', ...SUCCESS] });
  assert.equal(noisy.status, 0, noisy.stdout + noisy.stderr);
});

test("issue-triage.yml, Run the triage on OpenCode: the model's text cannot run workflow commands", (t) => {
  const text = "Triaged.\n::error::steered\n::add-mask::x";
  const events = SUCCESS.map((e) => (e.type === "text" ? { ...e, part: { ...e.part, text } } : e));
  const r = run(t, { events });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const lines = r.stdout.split("\n");
  const begin = lines.findIndex((l) => /^::stop-commands::[0-9a-f]{32}$/.test(l));
  assert.notEqual(begin, -1, r.stdout);
  const end = lines.indexOf(`::${lines[begin].slice("::stop-commands::".length)}::`);
  const steered = lines.indexOf("::error::steered");
  assert.ok(begin < steered && steered < end, r.stdout);
  assert.ok(lines.indexOf("::add-mask::x") < end, r.stdout);
});

test("issue-triage.yml, Run the triage on OpenCode: no key fails before the CLI starts", (t) => {
  const r = run(t, { key: "" });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /KIT_TRIAGE_RUNNER is opencode but the OPENCODE_API_KEY secret is not set/);
  assert.equal(r.env, null);
});

test("issue-triage.yml: the checkout's OpenCode configuration goes before OpenCode first runs", (t) => {
  const NAME = "Remove the checkout's OpenCode configuration";
  assert.equal(
    stepIf(NAME),
    "env.KIT_TRIAGE_RUNNER == 'opencode' && steps.gate.outputs.skip != 'true'",
  );
  const text = fs.readFileSync(path.join(root, ".github/workflows", FILE), "utf8");
  const at = (name) => {
    const i = text.indexOf(`- name: ${name}\n`);
    assert.notEqual(i, -1, name);
    return i;
  };
  assert.ok(at(NAME) < at("Install OpenCode"));
  assert.ok(at("Install OpenCode") < at("Run the triage on OpenCode"));

  // The plugins 1.19.3 imports even with the project's configuration
  // turned off go; the rest of the checkout stays.
  const dir = tempDir(t);
  for (const file of [".opencode/plugin/a.js", ".opencode/plugins/b.ts", "opencode.json", "opencode.jsonc", "src/opencode.json", "README.md"]) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), "x\n");
  }
  const script = path.join(dir, "step.sh");
  fs.writeFileSync(script, stepScript(FILE, NAME));
  const r = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", script], {
    cwd: dir,
    encoding: "utf8",
    env: { PATH: process.env.PATH, HOME: dir },
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  for (const gone of [".opencode", "opencode.json", "opencode.jsonc"]) {
    assert.ok(!fs.existsSync(path.join(dir, gone)), gone);
  }
  for (const kept of ["src/opencode.json", "README.md", "step.sh"]) {
    assert.ok(fs.existsSync(path.join(dir, kept)), kept);
  }
});

// Either runner's read tool follows a symlink, so every run removes the
// checkout's symlinks before the model starts; on OpenCode .git then
// moves out too.
test("issue-triage.yml: before either runner runs, the checkout's symlinks are removed", (t) => {
  const NAME = "Remove the checkout's symlinks";
  assert.equal(stepIf(NAME), "steps.gate.outputs.skip != 'true'");
  const dir = tempDir(t);
  const work = path.join(dir, "checkout");
  fs.mkdirSync(path.join(work, ".git"), { recursive: true });
  fs.writeFileSync(path.join(work, ".git", "config"), "[core]\n");
  // A link under .git is git's own, and stays.
  fs.symlinkSync("config", path.join(work, ".git", "config-link"));
  fs.mkdirSync(path.join(work, ".claude", "skills"), { recursive: true });
  fs.mkdirSync(path.join(work, ".agents", "skills", "triage"), { recursive: true });
  fs.writeFileSync(path.join(work, ".agents", "skills", "triage", "SKILL.md"), "skill\n");
  fs.symlinkSync("../../.agents/skills/triage", path.join(work, ".claude", "skills", "triage"));
  fs.symlinkSync("/proc/self/environ", path.join(work, "environ"));
  fs.symlinkSync("../runner-temp/gh-token", path.join(work, "notes"));
  const script = path.join(dir, "step.sh");
  fs.writeFileSync(script, stepScript(FILE, NAME));
  const r = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", script], {
    cwd: work,
    encoding: "utf8",
    env: { PATH: process.env.PATH, HOME: dir },
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  for (const link of ["environ", "notes", ".claude/skills/triage"]) {
    assert.throws(() => fs.lstatSync(path.join(work, link)), { code: "ENOENT" }, link);
  }
  assert.ok(fs.lstatSync(path.join(work, ".git", "config-link")).isSymbolicLink());
  assert.equal(fs.readFileSync(path.join(work, ".git", "config"), "utf8"), "[core]\n");
  assert.equal(fs.readFileSync(path.join(work, ".agents", "skills", "triage", "SKILL.md"), "utf8"), "skill\n");
  assert.match(r.stdout, /^removed a symlink: \.\/environ$/m);
  assert.match(r.stdout, /^removed a symlink: \.\/notes$/m);
  // It comes before either runner first runs, and before .git moves.
  const text = fs.readFileSync(path.join(root, ".github/workflows", FILE), "utf8");
  const at = (name) => text.indexOf(`- name: ${name}\n`);
  for (const later of ["Run the triage", "Hide .git from OpenCode", "Run the triage on OpenCode"]) {
    assert.notEqual(at(later), -1, later);
    assert.ok(at(NAME) < at(later), `${NAME} before ${later}`);
  }
});

test("issue-triage.yml: before OpenCode runs, .git leaves the checkout", (t) => {
  const NAME = "Hide .git from OpenCode";
  assert.equal(
    stepIf(NAME),
    "env.KIT_TRIAGE_RUNNER == 'opencode' && steps.gate.outputs.skip != 'true'",
  );
  const dir = tempDir(t);
  const temp = path.join(dir, "runner-temp");
  fs.mkdirSync(temp);
  const work = path.join(dir, "checkout");
  fs.mkdirSync(path.join(work, ".git"), { recursive: true });
  fs.writeFileSync(path.join(work, ".git", "config"), "[core]\n");
  fs.writeFileSync(path.join(work, "README.md"), "readme\n");
  const script = path.join(dir, "step.sh");
  fs.writeFileSync(script, stepScript(FILE, NAME));
  const r = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", script], {
    cwd: work,
    encoding: "utf8",
    env: { PATH: process.env.PATH, HOME: dir, RUNNER_TEMP: temp },
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(!fs.existsSync(path.join(work, ".git")));
  assert.equal(fs.readFileSync(path.join(temp, "checkout-git", "config"), "utf8"), "[core]\n");
  assert.equal(fs.readFileSync(path.join(work, "README.md"), "utf8"), "readme\n");
  // It comes before OpenCode first runs.
  const text = fs.readFileSync(path.join(root, ".github/workflows", FILE), "utf8");
  assert.ok(text.indexOf(`- name: ${NAME}\n`) < text.indexOf("- name: Run the triage on OpenCode\n"));
});

test("issue-triage.yml, Run the triage on OpenCode: the model list waits for OpenCode Go's models", (t) => {
  const r = run(t, { modelsResponses: [OTHER_MODELS, MODELS] });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.config.model, "opencode-go/glm-5.3-flash");
});

test("issue-triage.yml, Run the triage on OpenCode: a capacity refusal's retryAfterMs sets the wait", (t) => {
  const error = {
    type: "provider.rate-limit",
    message: "Upstream request failed: [ttft_admission_refused] the cell is at capacity",
    retryAfterMs: 90000,
  };
  const first = [
    { type: "step_start", sessionID: "ses_1", part: {} },
    { type: "error", sessionID: "ses_1", error },
  ];
  const r = run(t, {
    runs: [{ events: first, exit: 1 }, { events: SUCCESS.map((e) => ({ sessionID: "ses_1", ...e })) }],
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(r.slept, ["90"]);
});

test("issue-triage.yml, Run the triage on OpenCode: an effort level the model offers becomes its variant, and one it lacks names those it has", (t) => {
  const r = run(t, { model: "deepseek-v4.1-flash", effort: "high" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(r.args, ["run", "--standalone", "--print-logs", "--format", "json", "-m", "opencode-go/deepseek-v4.1-flash#high", "Read the skill."]);
  const lacking = run(t, { model: "deepseek-v4.1-flash", effort: "medium" });
  assert.equal(lacking.status, 1, lacking.stdout + lacking.stderr);
  assert.match(lacking.stdout, /^::error::the setting KIT_TRIAGE_EFFORT is 'medium', which OpenCode does not offer for deepseek-v4\.1-flash; it offers high, low, max, or leave it unset$/m);
});

test("issue-triage.yml, Run the triage on OpenCode: the events file starts empty, so an earlier run's events are not read", (t) => {
  const stale = JSON.stringify({ type: "step_finish", part: { reason: "error", cost: 9 } }) + "\n";
  const r = run(t, { result: stale });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^last step: stop$/m);
  assert.match(r.stdout, /^cost_usd \(Go prices\): 0\.75$/m);
});

test("issue-triage.yml, Run the triage on OpenCode: the last step is the last step_finish, whatever event follows it", (t) => {
  const r = run(t, { events: [...SUCCESS, { type: "text", part: { type: "text", text: "" } }] });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^last step: stop$/m);
});

test("issue-triage.yml, Run the triage on OpenCode: a run the server closed on a private name withholds its text, errors and log, and fails", (t) => {
  const closed = { closed: true };
  const withheld = "(withheld: the run closed on a private repository name)";
  const error = { type: "error", error: { name: "APIError", data: { message: "about skunkworks" } } };
  const STEER = "::error::A text the run was to post held a private repository name, so it posted nothing more, and its last message and log are withheld";
  for (const [name, events, errors] of [
    ["a run that finished", SUCCESS.map((e) => (e.type === "text" ? { ...e, part: { ...e.part, text: "It was skunkworks." } } : e)), ""],
    ["a run that ended in error", [...SUCCESS, error], withheld],
  ]) {
    const r = run(t, { events, state: closed });
    assert.equal(r.status, 1, name);
    assert.doesNotMatch(r.stdout, /skunkworks/, name);
    assert.ok(r.stdout.split("\n").includes(`result: ${withheld}`), `${name}: ${r.stdout}`);
    assert.ok(r.stdout.split("\n").includes(`errors: ${errors}`), `${name}: ${r.stdout}`);
    assert.ok(r.stdout.split("\n").includes(STEER), name);
  }
  // With no events, its log stays out too.
  const none = run(t, { events: [], exit: 1, state: closed });
  assert.equal(none.status, 1);
  assert.match(none.stdout, /^OpenCode's log: \(withheld: the run closed on a private repository name\)$/m);
  assert.match(none.stdout, /^::error::OpenCode exited with status 1 and no events; cause: other$/m);
  oneError(none.stdout);
});

// Go's capacity refusal, as the run's error event gives it.
const refused = (after = "after 7 s") => ({
  type: "error",
  sessionID: "ses_1",
  error: {
    name: "APIError",
    data: { message: `Upstream request failed: [ttft_admission_refused] the cell is at capacity; retry shortly (${after})` },
  },
});
const inSession = (events) => events.map((e) => (typeof e === "string" ? e : { sessionID: "ses_1", ...e }));
// Two steps, the second refused.
const REFUSED = inSession([
  { type: "step_start", part: {} },
  { type: "step_finish", part: { reason: "tool-calls", cost: 0.1, tokens: { input: 4 } } },
  { type: "step_start", part: {} },
  refused(),
]);
const CARRY_ON =
  "OpenCode Go turned your last request away because it was at capacity, so your work stopped there. Carry on with the same task from where it stopped: the work you have done is in this session, so do not start again.";

test("issue-triage.yml, Run the triage on OpenCode: the refusal read is the attempt's last error, not its last event", (t) => {
  const r = run(t, { runs: [{ events: [...REFUSED, { type: "text", sessionID: "ses_1", part: { type: "text", text: "" } }], exit: 1 }, { events: inSession(SUCCESS) }] });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.calls.length, 2);
  assert.deepEqual(r.slept, ["60"]);
});

// One step, refused before it served anything.
const STALLED = inSession([{ type: "step_start", part: {} }, refused()]);

test("issue-triage.yml, Run the triage on OpenCode: a run Go turns away as at capacity carries on in the same session", (t) => {
  const r = run(t, { runs: [{ events: REFUSED, exit: 1 }, { events: inSession(SUCCESS) }] });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.calls.length, 2);
  assert.deepEqual(r.calls[0].args, ["run", "--standalone", "--print-logs", "--format", "json", "-m", "opencode-go/glm-5.3-flash", "Read the skill."]);
  // The second run continues the session with the steps the first left.
  assert.deepEqual(r.calls[1].args, ["run", "--standalone", "--print-logs", "--format", "json", "-m", "opencode-go/glm-5.3-flash", "--session", "ses_1", CARRY_ON]);
  assert.deepEqual(r.calls[1].config.agents, {
    build: { steps: 38 },
    title: { model: "opencode-go/glm-5.3-flash" },
  });
  assert.deepEqual({ ...r.calls[1].config, agents: null }, { ...r.calls[0].config, agents: null });
  assert.deepEqual(r.slept, ["60"]);
  assert.match(
    r.stdout,
    /^::warning::OpenCode Go turned a request away as at capacity, so the run carries on in the same session in 60 s \(refusal 1 in a row\)$/m,
  );
  // Steps, cost and tokens are both runs'; the refusal it carried on from
  // is not an error of the run.
  assert.match(r.stdout, /^steps: 4$/m);
  assert.match(r.stdout, /^cost_usd \(Go prices\): 0\.85$/m);
  assert.match(r.stdout, /^tokens: input 15, /m);
  assert.match(r.stdout, /^errors: $/m);
  assert.match(r.stdout, /^result: Triaged\.$/m);
  assert.equal(fs.readFileSync(path.join(r.temp, "opencode-events.jsonl"), "utf8").trim().split("\n").length, REFUSED.length + SUCCESS.length);
  // The step's start is kept for the job's later steps, and one kept
  // already is not replaced.
  assert.match(r.githubEnv, /^AGENT_KIT_STARTED=\d+$/m);
  const later = run(t, { runs: [{ events: REFUSED, exit: 1 }, { events: inSession(SUCCESS) }], startedAgo: 60 });
  assert.equal(later.status, 0, later.stdout + later.stderr);
  assert.equal(later.githubEnv, "");
});

test("issue-triage.yml, Run the triage on OpenCode: the waits are 60, 120 and 180 s for refusals in a row, or the named seconds when longer", (t) => {
  const r = run(t, { runs: [...Array(4).fill({ events: STALLED, exit: 1 }), { events: inSession(SUCCESS) }] });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(r.slept, ["60", "120", "180", "180"]);
  assert.match(r.stdout, /in 180 s \(refusal 4 in a row\)$/m);
  // Each run gets the steps the ones before it left.
  assert.deepEqual(
    r.calls.map((c) => c.config.agents.build.steps),
    [40, 39, 38, 37, 36],
  );
  for (const [after, want] of [
    ["after 7 s", "60"],
    ["after 59s", "60"],
    ["after 200 s", "200"],
    ["soon", "60"],
  ]) {
    const events = inSession([{ type: "step_start", part: {} }, refused(after)]);
    const w = run(t, { runs: [{ events, exit: 1 }, { events: inSession(SUCCESS) }] });
    assert.equal(w.status, 0, after + w.stdout + w.stderr);
    assert.deepEqual(w.slept, [want], after);
  }
  // Without the number, the refusal still reads as one.
  const plain = run(t, {
    runs: [
      { events: inSession([{ type: "step_start", part: {} }, { ...refused(), error: { name: "APIError", data: { message: "the cell is at capacity" } } }]), exit: 1 },
      { events: inSession(SUCCESS) },
    ],
  });
  assert.deepEqual(plain.slept, ["60"]);
});

test("issue-triage.yml, Run the triage on OpenCode: a step served between refusals starts the row again", (t) => {
  const r = run(t, {
    runs: [
      { events: STALLED, exit: 1 },
      { events: STALLED, exit: 1 },
      { events: REFUSED, exit: 1 },
      { events: REFUSED, exit: 1 },
      { events: REFUSED, exit: 1 },
      { events: inSession(SUCCESS) },
    ],
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  // Five refusals in the step, which the earlier three-refusal bound
  // would have ended on the fourth.
  assert.deepEqual(r.slept, ["60", "120", "60", "60", "60"]);
});

test("issue-triage.yml, Run the triage on OpenCode: the run stops on a refusal when the wait would not fit in the job's time limit", (t) => {
  // 15 minutes less the 300 s reserve leaves 600 s from the start; 450 s
  // gone leaves 150, enough for 60 and 120 s but not 180.
  const r = run(t, { runs: [{ events: STALLED, exit: 1 }], timeout: "15", startedAgo: 450 });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.equal(r.calls.length, 3);
  assert.deepEqual(r.slept, ["60", "120"]);
  assert.match(
    r.stdout,
    /^::warning::OpenCode Go turned a request away as at capacity, and a wait of 180 s would not fit in what KIT_TRIAGE_TIMEOUT_MINUTES leaves, so the run stops on the refusal$/m,
  );
  assert.match(r.stdout, /^errors: Upstream request failed: \[ttft_admission_refused\] the cell is at capacity; retry shortly \(after 7 s\)$/m);
  assert.match(r.stdout, /^::error::OpenCode's run ended in error \(exit status 1\); cause: time budget$/m);
  // A time limit within the reserve leaves no carry-on at all.
  const none = run(t, { runs: [{ events: STALLED, exit: 1 }], timeout: "5" });
  assert.equal(none.status, 1, none.stdout + none.stderr);
  assert.equal(none.calls.length, 1);
  assert.deepEqual(none.slept, []);
  assert.match(none.stdout, /a wait of 60 s would not fit/);
  // A named wait is an hour at most, however long the number.
  const huge = run(t, { runs: [{ events: inSession([{ type: "step_start", part: {} }, refused("after 99999999999999999999999 s")]), exit: 1 }] });
  assert.equal(huge.status, 1, huge.stdout + huge.stderr);
  assert.deepEqual(huge.slept, []);
  assert.match(huge.stdout, /a wait of 3600 s would not fit/);
});

test("issue-triage.yml, Run the triage on OpenCode: other errors, no session or no steps left end the run", (t) => {
  // A passing error in place of the refusal.
  const PASSED = REFUSED.map((e) => (e.type === "error" ? { ...e, error: PASSING[0][1] } : e));
  for (const [opts, calls, cause] of [
    // Another error.
    [{ runs: [{ events: [...REFUSED.slice(0, -1), { ...refused(), error: { name: "APIError", data: { message: "Upstream request failed: Invalid credential" } } }], exit: 1 }] }, 1, "key or credit"],
    // An earlier refusal is not the attempt's last error.
    [{ runs: [{ events: [...REFUSED, { type: "error", sessionID: "ses_1", error: { name: "UnknownError" } }], exit: 1 }] }, 1, "other"],
    // No session to carry on.
    [{ runs: [{ events: REFUSED.map((e) => ({ ...e, sessionID: undefined })), exit: 1 }] }, 1, "capacity refusal"],
    [{ runs: [{ events: PASSED.map((e) => ({ ...e, sessionID: undefined })), exit: 1 }] }, 1, "provider overload or server error"],
    // Every step used.
    [{ runs: [{ events: REFUSED, exit: 1 }], maxTurns: "2" }, 1, "capacity refusal"],
    [{ runs: [{ events: PASSED, exit: 1 }], maxTurns: "2" }, 1, "provider overload or server error"],
  ]) {
    const r = run(t, opts);
    assert.equal(r.status, 1, JSON.stringify(opts) + r.stdout);
    assert.equal(r.calls.length, calls, JSON.stringify(opts));
    assert.deepEqual(r.slept, [], JSON.stringify(opts));
    annotated(r.stdout, cause, JSON.stringify(opts));
  }
});

test("issue-triage.yml, Run the triage on OpenCode: a run that ends in error shows what the CLI printed, with commands stopped", (t) => {
  const stub = run(t, { events: [{ type: "step_start", part: {} }, { type: "step_finish", part: { reason: "length" } }] });
  assert.equal(stub.status, 1, stub.stdout + stub.stderr);
  const lines = stub.stdout.split("\n");
  const at = lines.indexOf("OpenCode's log (its stderr), the last 50 lines:");
  assert.notEqual(at, -1, stub.stdout);
  const begin = lines[at - 1].match(/^::stop-commands::([0-9a-f]{32})$/);
  assert.ok(begin, stub.stdout);
  // The log line --print-logs gave, ended so the token has a line of its own.
  assert.equal(lines[at + 1], LOG_LINE);
  assert.equal(lines[at + 2], `::${begin[1]}::`);
  assert.match(lines[at + 3], /^::error::OpenCode's run ended in error/);
});

test("issue-triage.yml, Run the triage on OpenCode: a run with no events shows OpenCode's log, with commands stopped", (t) => {
  const r = run(t, { events: [], exit: 2 });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  const lines = r.stdout.split("\n");
  const at = lines.indexOf(LOG_LINE);
  assert.notEqual(at, -1, r.stdout);
  const begin = lines[at - 1].match(/^::stop-commands::([0-9a-f]{32})$/);
  assert.ok(begin, r.stdout);
  assert.equal(lines[at + 1], `::${begin[1]}::`);
  assert.equal(lines[at + 2], "::error::OpenCode exited with status 2 and no events; cause: other");
  assert.doesNotMatch(r.stderr, /stream error/);
});

test("issue-triage.yml: .git comes back after the run, whether or not it succeeded", (t) => {
  const NAME = "Put .git back in the checkout";
  assert.equal(stepIf(NAME), "always() && env.KIT_TRIAGE_RUNNER == 'opencode' && steps.gate.outputs.skip != 'true'");
  const text = fs.readFileSync(path.join(root, ".github/workflows", FILE), "utf8");
  const at = (name) => {
    const i = text.indexOf(`- name: ${name}\n`);
    assert.notEqual(i, -1, name);
    return i;
  };
  const order = ["Hide .git from OpenCode", "Run the triage on OpenCode", NAME, "Remove the token file"];
  for (let i = 1; i < order.length; i++) assert.ok(at(order[i - 1]) < at(order[i]), `${order[i - 1]} before ${order[i]}`);
  // No step between the move and the return calls git.
  const between = text.slice(at(order[0]), at(NAME));
  for (const step of between.split(/\n {6}- /).slice(1)) {
    assert.doesNotMatch(step.replace(/^\s*#.*$/gm, ""), /\bgit (?!back)/, step.split("\n")[0]);
  }

  const dir = tempDir(t);
  const temp = path.join(dir, "runner-temp");
  fs.mkdirSync(temp);
  const work = path.join(dir, "checkout");
  fs.mkdirSync(path.join(work, ".git"), { recursive: true });
  fs.writeFileSync(path.join(work, ".git", "config"), "[core]\n");
  const step = (name) =>
    spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", stepScript(FILE, name)], {
      cwd: work,
      encoding: "utf8",
      env: { PATH: process.env.PATH, HOME: dir, RUNNER_TEMP: temp },
    });
  const hidden = step(order[0]);
  assert.equal(hidden.status, 0, hidden.stdout + hidden.stderr);
  assert.ok(!fs.existsSync(path.join(work, ".git")));
  const back = step(NAME);
  assert.equal(back.status, 0, back.stdout + back.stderr);
  assert.equal(fs.readFileSync(path.join(work, ".git", "config"), "utf8"), "[core]\n");
  assert.ok(!fs.existsSync(path.join(temp, "checkout-git")));
  // Nothing moved (a run that stopped before the move): nothing to do.
  const again = step(NAME);
  assert.equal(again.status, 0, again.stdout + again.stderr);
  assert.ok(fs.existsSync(path.join(work, ".git", "config")));
});

test("issue-triage.yml, Run the triage on OpenCode: the server gets the public-content check and the names file", (t) => {
  const dump = path.join(tempDir(t), "dump-env.mjs");
  fs.writeFileSync(dump, "process.stdout.write(JSON.stringify(process.env));\n");
  const serverEnv = {
    PUBLIC_CONTENT_CHECK: "/opt/agent-kit/public-content.mjs",
    PRIVATE_REPO_NAMES_FILE: "/runner/temp/private-repo-names",
  };
  const r = run(t, { serverArgs: [dump], serverEnv });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const command = r.config.mcp.servers["agent-kit"].command;
  const started = spawnSync(command[0], command.slice(1), { encoding: "utf8" });
  assert.equal(started.status, 0, started.stderr);
  const env = JSON.parse(started.stdout);
  assert.equal(env.PUBLIC_CONTENT_CHECK, serverEnv.PUBLIC_CONTENT_CHECK);
  assert.equal(env.PRIVATE_REPO_NAMES_FILE, serverEnv.PRIVATE_REPO_NAMES_FILE);
});

// Errors other than Go's capacity refusal (#133).
cliCarryOnTests(test, { file: FILE, step: "Run the triage on OpenCode", kind: "TRIAGE", run, done: SUCCESS });
