// pr-review's OpenCode runner (KIT_REVIEW_RUNNER=opencode, the default on
// OpenCode Go): the settings step's runner checks, which steps run on each
// runner, the removal of the checkout's OpenCode configuration, the .git
// move, and "Run the review on OpenCode" read from the workflow and run with
// bash against a stub OpenCode CLI that lists its models, records its
// environment, its arguments and the configuration it was given, and
// answers with the events of a run.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { PASSING, annotated, cliCarryOnTests, hasLine } from "./helpers/model-errors.mjs";
import { LOG_LINE, MODELS, OTHER_MODELS, endedPromptly, opencodeStub, ownEnvNames, processGone, recorded, sleepStub } from "./helpers/opencode.mjs";
import { root, stubGh, tempDir } from "./helpers/server.mjs";
import { oneError, runStep, stepScript, modelErrorGuard } from "./helpers/workflow.mjs";

const FILE = "pr-review.yml";
const REVIEW_ALLOWED =
  "Read,Grep,Glob,mcp__agent-kit__inline_comment,mcp__agent-kit__pr,mcp__agent-kit__conversation,mcp__agent-kit__inline,mcp__agent-kit__reviews,mcp__agent-kit__checks,mcp__agent-kit__issue,mcp__agent-kit__issue_comments,mcp__agent-kit__comment_body,mcp__agent-kit__files,mcp__agent-kit__diff,mcp__agent-kit__show,mcp__agent-kit__log,mcp__agent-kit__range_diff,mcp__agent-kit__file_issue,mcp__agent-kit__post_report";

// The first line of the review's own block after the shared loop.
const ASK_AGAIN_BLOCK = "# The review's own, after the loop and the checks it shares with\n";

const workflow = () => fs.readFileSync(path.join(root, ".github/workflows", FILE), "utf8");

function settings(t, env) {
  const dir = tempDir(t);
  const envFile = path.join(dir, "github-env");
  fs.writeFileSync(envFile, "");
  const r = runStep(dir, stepScript(FILE, "Read the review settings"), { GITHUB_ENV: envFile, ...env });
  const written = Object.fromEntries(
    fs
      .readFileSync(envFile, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => l.split(/=(.*)/s).slice(0, 2)),
  );
  return { ...r, env: written };
}

test("pr-review.yml: the runner follows the provider unless set, and opencode needs the Go provider", (t) => {
  const unset = settings(t, {});
  assert.equal(unset.status, 0, unset.stdout);
  assert.equal(unset.env.KIT_REVIEW_RUNNER, "claude-code");
  assert.equal(unset.env.KIT_REVIEW_MODEL, "claude-opus-5-5");
  assert.doesNotMatch(unset.stdout, /::warning::/);

  // On Go the review runs in OpenCode's CLI unless the setting says not.
  const go = settings(t, { PROVIDER: "opencode-go" });
  assert.equal(go.status, 0, go.stdout);
  assert.equal(go.env.KIT_REVIEW_RUNNER, "opencode");
  assert.equal(go.env.KIT_REVIEW_MODEL, "deepseek-v4.1-flash");
  assert.doesNotMatch(go.stdout, /::warning::/);

  // An effort level goes on to the run step, which passes it as a variant.
  const named = settings(t, { PROVIDER: "opencode-go", RUNNER: "opencode", EFFORT: "high" });
  assert.equal(named.status, 0, named.stdout);
  assert.equal(named.env.KIT_REVIEW_RUNNER, "opencode");
  assert.equal(named.env.KIT_REVIEW_EFFORT, "high");

  // Claude Code on Go runs when the setting asks for it, with a warning.
  const claudeOnGo = settings(t, {
    PROVIDER: "opencode-go",
    RUNNER: "claude-code",
    EFFORT: "low",
    FROM_KIT_REVIEW_RUNNER: "the variable",
  });
  assert.equal(claudeOnGo.status, 0, claudeOnGo.stdout);
  assert.equal(claudeOnGo.env.KIT_REVIEW_RUNNER, "claude-code");
  assert.equal(claudeOnGo.env.KIT_REVIEW_EFFORT, "low");
  assert.match(
    claudeOnGo.stdout,
    /^::warning::the setting KIT_REVIEW_RUNNER is claude-code on OpenCode Go, where Claude Code runs Go's models slower than OpenCode's CLI and reviews can hit the time limit; the kit recommends leaving it unset \(the variable\)$/m,
  );

  // Claude Code on the Anthropic API, named or not, warns of nothing.
  const anthropic = settings(t, { PROVIDER: "anthropic", RUNNER: "claude-code" });
  assert.equal(anthropic.status, 0, anthropic.stdout);
  assert.equal(anthropic.env.KIT_REVIEW_RUNNER, "claude-code");
  assert.doesNotMatch(anthropic.stdout, /::warning::/);

  for (const [env, message] of [
    [{ RUNNER: "codex" }, /KIT_REVIEW_RUNNER is codex, which needs KIT_REVIEW_PROVIDER set to openai, not 'unset'/],
    [{ RUNNER: "unknown" }, /KIT_REVIEW_RUNNER must be claude-code, opencode, codex or unset, not 'unknown' \(unset\)/],
    // The error names where the value came from.
    [
      { RUNNER: "unknown", FROM_KIT_REVIEW_RUNNER: ".github/gh-agent-kit.yml line 3" },
      /not 'unknown' \(\.github\/gh-agent-kit\.yml line 3\)/,
    ],
    [{ RUNNER: "opencode" }, /KIT_REVIEW_RUNNER is opencode, which needs KIT_REVIEW_PROVIDER set to opencode-go, not 'unset'/],
    [{ PROVIDER: "anthropic", RUNNER: "opencode" }, /needs KIT_REVIEW_PROVIDER set to opencode-go, not 'anthropic'/],
    // The runner is checked first, so a Go model id does not read as a
    // bad Claude model name.
    [{ RUNNER: "opencode", MODEL: "glm-5.3-flash" }, /KIT_REVIEW_RUNNER is opencode, which needs KIT_REVIEW_PROVIDER set to opencode-go/],
    [{ PROVIDER: "opencode-go", MODEL: "muse-spark-1.3-contributor" }, /Contributor model/],
    [{ PROVIDER: "opencode-go", EFFORT: "extreme" }, /KIT_REVIEW_EFFORT must be low, medium, high, xhigh or max, not 'extreme'/],
  ]) {
    const bad = settings(t, env);
    assert.equal(bad.status, 1, JSON.stringify(env));
    assert.match(bad.stdout, message);
    // A refused runner is never passed on.
    if (message.source.includes("KIT_REVIEW_RUNNER")) assert.equal(bad.env.KIT_REVIEW_RUNNER, undefined, JSON.stringify(env));
  }
});

test("pr-review.yml: the settings job passes the runner to the review job", () => {
  const text = workflow();
  assert.match(text, /^ {8}KIT_REVIEW_RUNNER$/m);
  assert.match(text, /^ {6}KIT_REVIEW_RUNNER: \$\{\{ steps\.pass\.outputs\.KIT_REVIEW_RUNNER \}\}$/m);
  assert.ok(
    text.includes('          echo "KIT_REVIEW_RUNNER=${{ needs.settings.outputs.KIT_REVIEW_RUNNER }}" >> "$GITHUB_ENV"\n'),
  );
  assert.match(text, /^ {10}RUNNER: \$\{\{ env\.KIT_REVIEW_RUNNER \}\}$/m);
});

// Each step's if: as written in the workflow.
function stepIf(name) {
  const lines = workflow().split("\n");
  const start = lines.findIndex((l) => l.trim() === `- name: ${name}`);
  assert.notEqual(start, -1, name);
  const line = lines[start + 1].trim();
  assert.match(line, /^if: /, name);
  return line.slice(4);
}

test("pr-review.yml: each runner installs and runs only its own implementation", () => {
  // Every step reads the value the settings job checked, so an unknown
  // runner never reaches the review job.
  const claude = "env.RUN != 'false' && env.KIT_REVIEW_RUNNER == 'claude-code'";
  const openai = "env.RUN != 'false' && env.KIT_REVIEW_RUNNER == 'codex'";
  const opencode = "env.RUN != 'false' && env.KIT_REVIEW_RUNNER == 'opencode'";
  assert.equal(stepIf("Install subprocess isolation dependencies"), claude);
  assert.equal(stepIf("Install Claude Code"), claude);
  assert.equal(stepIf("Remove the checkout's OpenCode configuration"), opencode);
  assert.equal(stepIf("Install OpenCode"), opencode);
  assert.equal(stepIf("Run the review"), claude);
  assert.equal(stepIf("Install the default branch's OpenAI runner"), openai);
  assert.equal(stepIf("Run the review on OpenAI"), openai);
  assert.equal(stepIf("Move .git out of the checkout for OpenCode"), opencode);
  assert.equal(stepIf("Run the review on OpenCode"), opencode);
  assert.equal(stepIf("Put .git back in the checkout"), "always() && env.KIT_REVIEW_RUNNER == 'opencode'");
});

test("pr-review.yml: the checkout's OpenCode configuration goes before OpenCode first runs", (t) => {
  const text = workflow();
  const at = (name) => {
    const i = text.indexOf(`- name: ${name}\n`);
    assert.notEqual(i, -1, name);
    return i;
  };
  assert.ok(at("Remove the checkout's OpenCode configuration") < at("Install OpenCode"));
  assert.ok(at("Install OpenCode") < at("Run the review on OpenCode"));

  // The plugins 1.19.3 imports even with the project's configuration
  // turned off go; the rest of the checkout stays.
  const dir = tempDir(t);
  for (const file of [".opencode/plugin/a.js", ".opencode/plugins/b.ts", ".opencode/agents/c.md", "opencode.json", "opencode.jsonc", "src/opencode.json", "README.md"]) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), "x\n");
  }
  const r = runStep(dir, stepScript(FILE, "Remove the checkout's OpenCode configuration"), {});
  assert.equal(r.status, 0, r.stdout + r.stderr);
  for (const gone of [".opencode", "opencode.json", "opencode.jsonc"]) {
    assert.ok(!fs.existsSync(path.join(dir, gone)), gone);
  }
  for (const kept of ["src/opencode.json", "README.md"]) {
    assert.ok(fs.existsSync(path.join(dir, kept)), kept);
  }
  // A checkout without any is fine too.
  const again = runStep(dir, stepScript(FILE, "Remove the checkout's OpenCode configuration"), {});
  assert.equal(again.status, 0, again.stdout + again.stderr);
});

test("pr-review.yml: the OpenCode install checks the binary before installing it, at triage's pin", () => {
  const script = stepScript(FILE, "Install OpenCode");
  const check = script.indexOf("sha256sum -c -");
  const install = script.indexOf("sudo install");
  assert.ok(check !== -1 && install !== -1 && check < install);
  assert.match(script, /github\.com\/anomalyco\/opencode\/releases\/download\/v\$VERSION\/opencode-linux-x64\.tar\.gz/);
  // One OpenCode release for the kit: the same VERSION and SHA256 lines.
  const pin = (file) => {
    const text = fs.readFileSync(path.join(root, ".github/workflows", file), "utf8");
    const at = text.indexOf("- name: Install OpenCode");
    assert.notEqual(at, -1, file);
    const step = text.slice(at, text.indexOf("run: |", at));
    return [step.match(/VERSION: (\S+)/)[1], step.match(/SHA256: (\S+)/)[1]];
  };
  assert.deepEqual(pin(FILE), pin("issue-triage.yml"));
});

test("pr-review.yml: all runners get the same base skill list, and OpenCode's prompt says where it runs", () => {
  const prompts = workflow()
    .split("\n")
    .filter((l) => l.trim().startsWith('PROMPT: "Read .agents/skills/github-pr-review/SKILL.md'))
    .map((l) => l.trim());
  assert.equal(prompts.length, 3);
  const baseSkills = "Repository review skills restored from the base branch: ${{ env.KIT_BASE_REVIEW_SKILLS || '(none)' }}.";
  assert.ok(prompts[0].includes(baseSkills));
  assert.equal(prompts[2], prompts[0]);
  assert.ok(stepScript(FILE, "Run the review on OpenAI").includes("OpenAI Responses ($KIT_REVIEW_MODEL)"));
  assert.equal(prompts[1], prompts[0].slice(0, -1) + ' The review runs in OpenCode\'s CLI."');
});

test("github-pr-review: the Reviewer line and the round search name all runners", () => {
  const skill = fs.readFileSync(path.join(root, ".agents/skills/github-pr-review/SKILL.md"), "utf8");
  const flat = skill.replace(/\s+/g, " ");
  assert.match(flat, /Include the \*Reviewer\* line in every report and addendum/);
  assert.match(flat, /`OpenAI Responses \(<model>\)` for the hosted OpenAI runner/);
  assert.match(flat, /`OpenCode \(<model>\)` for OpenCode's CLI/);
  assert.match(flat, /`Claude Code \(<model>\)` for Claude Code/);
  assert.match(flat, /whose \*Reviewer\* line names Claude Code, OpenCode or OpenAI Responses/);
});

const SUCCESS = [
  { type: "step_start", part: { type: "step-start" } },
  { type: "tool_use", part: { type: "tool", tool: "agent-kit_pr", state: { status: "completed" } } },
  {
    type: "step_finish",
    part: { reason: "tool-calls", cost: 0.25, tokens: { input: 10, output: 2, reasoning: 1, cache: { read: 5, write: 0 } } },
  },
  { type: "step_start", part: { type: "step-start" } },
  { type: "text", part: { type: "text", text: "Posted the report." } },
  {
    type: "step_finish",
    part: { reason: "stop", cost: 0.5, tokens: { input: 1, output: 3, reasoning: 0, cache: { read: 7, write: 2 } } },
  },
];

// The run step with the CLI replaced by a stub that serves `/api/model`, writes
// what the run was started with and prints `events` (one JSON object a
// line) with `exit`.
function run(
  t,
  {
    events = SUCCESS,
    exit = 0,
    runs,
    key = "ok",
    allowed = REVIEW_ALLOWED,
    maxTurns = "120",
    timeout = "30",
    startedAgo,
    model = "deepseek-v4.1-flash",
    effort = "",
    models,
    modelsResponses,
    modelsExit,
    modelsError,
    modelsPassword,
    serverArgs,
    serverEnv = {},
    state,
    noGithubEnv = false,
    timeoutStub,
  } = {},
) {
  const dir = tempDir(t);
  const temp = path.join(dir, "runner-temp");
  fs.mkdirSync(temp);
  modelErrorGuard(temp, FILE);
  const stateFile = path.join(temp, "agent-kit-state.json");
  if (state) fs.writeFileSync(stateFile, JSON.stringify(state));
  const files = opencodeStub(dir, { events, exit, runs, models, modelsResponses, modelsExit, modelsError, modelsPassword, stateFile });
  const sleep = sleepStub(dir);
  const timeoutArgs = path.join(dir, "timeout-args");
  if (timeoutStub) writeTimeoutStub(dir, timeoutStub, timeoutArgs);
  const githubEnv = path.join(temp, "github-env");
  fs.writeFileSync(githubEnv, "");
  const mcp = {
    mcpServers: {
      "agent-kit": {
        command: "node",
        args: serverArgs ?? ["/opt/agent-kit/mcp-server.mjs", "review"],
        env: {
          GH_TOKEN_FILE: path.join(temp, "gh-token"),
          GITHUB_REPOSITORY: "acme/widgets",
          PR: "7",
          GITHUB_WORKSPACE: dir,
          HEAD_SHA: "a".repeat(40),
          BASE: "main",
          GITHUB_RUN_ID: "11",
          GITHUB_RUN_ATTEMPT: "1",
          ...serverEnv,
        },
      },
    },
  };
  const script = stepScript(FILE, "Run the review on OpenCode").replaceAll("/opt/agent-kit/opencode", files.stub);
  const r = runStep(dir, script, {
    RUNNER_TEMP: temp,
    RESULT: path.join(temp, "opencode-events.jsonl"),
    GITHUB_WORKSPACE: dir,
    AGENT_KIT_OPENCODE_API_KEY: key,
    // A runner's own variable, which must not reach the CLI.
    OPENCODE_API_KEY: "ambient",
    REVIEW_ALLOWED: allowed,
    MCP_CONFIG: JSON.stringify(mcp),
    KIT_REVIEW_MODEL: model,
    KIT_REVIEW_EFFORT: effort,
    KIT_REVIEW_MAX_TURNS: maxTurns,
    KIT_REVIEW_TIMEOUT_MINUTES: timeout,
    GITHUB_ENV: noGithubEnv ? "" : githubEnv,
    ...(startedAgo === undefined ? {} : { AGENT_KIT_STARTED: String(Math.floor(Date.now() / 1000) - startedAgo) }),
    PROMPT: "Read the skill.",
    GH_TOKEN: "job-token",
    PATH: sleep.path,
  });
  return {
    ...r,
    ...recorded(files),
    slept: sleep.slept(),
    polled: sleep.polled(),
    githubEnv: fs.readFileSync(githubEnv, "utf8"),
    timeoutArgs: fs.existsSync(timeoutArgs) ? fs.readFileSync(timeoutArgs, "utf8").split("\n").slice(0, -1) : null,
    temp,
    dir,
  };
}

// A timeout for dir/bin (ahead of the real one on PATH, beside the stub
// sleep) that records its arguments in `args` and, by `mode`: runs the
// command (run); exits 124 as when it stopped the command at the limit;
// exits 137 at once, as for a command killed for another reason before
// the limit (137); or moves a stub clock on by the seconds it was given
// and exits 137, as when it had to kill the command at the limit
// (137-late). The stub date reads that clock once it is set, so no test
// waits on a real one.
const realDate = spawnSync("bash", ["-c", "command -v date"], { encoding: "utf8" }).stdout.trim();
function writeTimeoutStub(dir, mode, args) {
  const bin = path.join(dir, "bin");
  const clock = path.join(dir, "clock");
  fs.writeFileSync(
    path.join(bin, "timeout"),
    `#!/bin/bash
printf '%s\\n' "$@" > "${args}"
case ${mode} in
  run) shift 3; exec "$@" ;;
  124) exit 124 ;;
  137) exit 137 ;;
  137-late) echo $(( $("${realDate}" +%s) + $3 )) > "${clock}"; exit 137 ;;
esac
exit 99
`,
    { mode: 0o755 },
  );
  fs.writeFileSync(
    path.join(bin, "date"),
    `#!/bin/bash
if [ "$1" = +%s ] && [ -f "${clock}" ]; then cat "${clock}"; else exec "${realDate}" "$@"; fi
`,
    { mode: 0o755 },
  );
}

test("pr-review.yml, Run the review on OpenCode: the run gets the Go model and an isolated configuration", (t) => {
  const r = run(t);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(r.args, ["run", "--standalone", "--print-logs", "--format", "json", "-m", "opencode-go/deepseek-v4.1-flash", "Read the skill."]);
  assert.equal(r.config.model, "opencode-go/deepseek-v4.1-flash");
  assert.equal(r.config.small_model, undefined);
  assert.equal(r.config.update, "disable");
  assert.equal(r.config.share, "disabled");
  assert.deepEqual(r.config.agents, {
    build: { steps: 120 },
    title: { model: "opencode-go/deepseek-v4.1-flash" },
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
  assert.match(r.stdout, /^variant: none, so the model default applies$/m);
  assert.match(r.stdout, /^steps: 2$/m);
  assert.match(r.stdout, /^cost_usd \(Go prices\): 0\.75$/m);
  assert.match(r.stdout, /^tokens: input 11, cache read 12, cache write 2, output 5, reasoning 1$/m);
  assert.match(r.stdout, /^result: Posted the report\.$/m);
  // The model list comes from a short-lived isolated v2 server, given only
  // the provider.
  assert.deepEqual(r.modelsArgs, ["serve", "--print-logs", "--hostname", "127.0.0.1", "--port", "0"]);
  assert.deepEqual(r.modelsConfig, {
    providers: { "opencode-go": { settings: { apiKey: "model-list-only" } } },
  });
  assert.equal(r.modelsEnv.HOME, home);
  assert.equal(r.modelsEnv.OPENCODE_DISABLE_PROJECT_CONFIG, "1");
  assert.equal(r.modelsEnv.OPENCODE_DISABLE_MODELS_FETCH, "1");
  assert.equal(r.modelsEnv.GH_TOKEN, "");
  assert.match(r.modelsEnv.OPENCODE_SERVER_PASSWORD, /^[0-9a-f]{64}$/);
  assert.ok(!r.stdout.includes(r.modelsEnv.OPENCODE_SERVER_PASSWORD));
  assert.ok(!r.stderr.includes(r.modelsEnv.OPENCODE_SERVER_PASSWORD));
  assert.equal(processGone(r.modelsPid), true);
  // No v1 plugin-install seed is written into the empty home.
  assert.ok(!fs.existsSync(path.join(home, "config", "opencode", "package-lock.json")));
});

test("pr-review.yml, Run the review on OpenCode: a wrong model-list server password fails before the run", (t) => {
  const r = run(t, { modelsPassword: "0".repeat(64) });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(
    r.stdout,
    /^::error::OpenCode could not list its models \(exit status 22\), so KIT_REVIEW_MODEL could not be checked$/m,
  );
  assert.equal(r.calls.length, 0);
  assert.equal(processGone(r.modelsPid), true);
});

test("pr-review.yml, Run the review on OpenCode: the model list waits for OpenCode Go's models", (t) => {
  const r = run(t, { modelsResponses: [OTHER_MODELS, MODELS] });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(r.config.model, "opencode-go/deepseek-v4.1-flash");
});

test("pr-review.yml, Run the review on OpenCode: a capacity refusal's retryAfterMs sets the wait", (t) => {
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

test("the sleep stub tells a one-second wait after a model run from the model-list polls before it", (t) => {
  const dir = tempDir(t);
  const sleep = sleepStub(dir);
  const r = runStep(dir, "sleep 1\nsleep 0.5\necho 1 > runs\nsleep 1\nsleep 60\n", { PATH: sleep.path });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(sleep.polled(), ["1", "0.5"]);
  assert.deepEqual(sleep.slept(), ["1", "60"]);
  assert.deepEqual(sleep.rawSlept(), ["1", "0.5", "1", "60"]);
});

test("pr-review.yml, Run the review on OpenCode: an effort level is a variant the model offers", (t) => {
  const max = run(t, { effort: "max" });
  assert.equal(max.status, 0, max.stdout + max.stderr);
  assert.deepEqual(max.args, ["run", "--standalone", "--print-logs", "--format", "json", "-m", "opencode-go/deepseek-v4.1-flash#max", "Read the skill."]);
  assert.match(max.stdout, /^variant: max$/m);

  // OpenCode 2.5.1 fails a run whose variant the model lacks ("Variant
  // unavailable", provider.no-route), so the step refuses it before the run
  // and names the ones there are.
  for (const [opts, message] of [
    [{ effort: "medium" }, /^::error::the setting KIT_REVIEW_EFFORT is 'medium', which OpenCode does not offer for deepseek-v4\.1-flash; it offers high, low, max, or leave it unset$/m],
    [{ effort: "xhigh" }, /KIT_REVIEW_EFFORT is 'xhigh', which OpenCode does not offer/],
    [{ model: "glm-5.3-flash", effort: "low" }, /does not offer for glm-5\.3-flash; it offers none, or leave it unset$/m],
  ]) {
    const r = run(t, opts);
    assert.equal(r.status, 1, JSON.stringify(opts) + r.stdout + r.stderr);
    assert.match(r.stdout, message, JSON.stringify(opts));
    oneError(r.stdout);
    assert.equal(r.env, null, JSON.stringify(opts));
  }
  // The last model in the list is read whole too.
  const last = run(t, { model: "glm-5.3-flash" });
  assert.equal(last.status, 0, last.stdout + last.stderr);
  assert.deepEqual(last.args, ["run", "--standalone", "--print-logs", "--format", "json", "-m", "opencode-go/glm-5.3-flash", "Read the skill."]);
});

test("pr-review.yml, Run the review on OpenCode: a model the pinned CLI does not list fails before the run", (t) => {
  for (const opts of [
    { model: "minimax-m3.1-flash" },
    // Only the whole id matches.
    { model: "deepseek-v4" },
    { model: "deepseek-v4.1" },
    // A CLI that lists nothing lists no model.
    { models: "" },
  ]) {
    const r = run(t, opts);
    assert.equal(r.status, 1, JSON.stringify(opts) + r.stdout + r.stderr);
    assert.match(
      r.stdout,
      new RegExp(`^::error::the setting KIT_REVIEW_MODEL is '${(opts.model ?? "deepseek-v4.1-flash").replaceAll(".", "\\.")}', which the pinned OpenCode does not list for OpenCode Go$`, "m"),
      JSON.stringify(opts),
    );
    assert.equal(r.env, null, JSON.stringify(opts));
  }
  // A CLI that cannot list its models says so, with what it printed.
  const failed = run(t, { modelsExit: 1, models: "Error: no provider\n" });
  endedPromptly(failed);
  assert.equal(failed.status, 1, failed.stdout + failed.stderr);
  assert.match(
    failed.stdout,
    /^::error::OpenCode could not list its models \(exit status 1\), so KIT_REVIEW_MODEL could not be checked$/m,
  );
  oneError(failed.stdout);
  assert.match(failed.stdout, /Error: no provider/);
  assert.equal(failed.env, null);
});

test("pr-review.yml, Run the review on OpenCode: a model-list failure log is printed inside stop-commands", (t) => {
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
    ["::error::OpenCode could not list its models (exit status 1), so KIT_REVIEW_MODEL could not be checked"],
    r.stdout,
  );
});

test("pr-review.yml, Run the review on OpenCode: everything is denied but reads and the review's server tools", (t) => {
  const permission = run(t).config.permissions;
  assert.deepEqual(permission.slice(0, 7), [
    { action: "*", resource: "*", effect: "deny" },
    { action: "external_directory", resource: "*", effect: "deny" },
    { action: "read", resource: "*", effect: "allow" },
    { action: "read", resource: ".git", effect: "deny" },
    { action: "read", resource: ".git/*", effect: "deny" },
    { action: "grep", resource: "*", effect: "allow" },
    { action: "glob", resource: "*", effect: "allow" },
  ]);
  const tools = REVIEW_ALLOWED.split(",")
    .filter((n) => n.startsWith("mcp__"))
    .map((n) => n.replace("mcp__agent-kit__", "agent-kit_"));
  assert.deepEqual(
    permission.slice(7),
    tools.map((tool) => ({ action: tool, resource: "*", effect: "allow" })),
  );
  for (const k of ["bash", "edit", "write", "webfetch", "websearch", "task", "skill"]) {
    assert.ok(!permission.some((rule) => rule.action === k), k);
  }

  const unknown = run(t, { allowed: "Read,Bash" });
  assert.equal(unknown.status, 5, unknown.stdout + unknown.stderr);
  assert.match(unknown.stderr, /no OpenCode permission for the allowed tool Bash/);
  assert.equal(unknown.env, null);
});

test("pr-review.yml, Run the review on OpenCode: the workflow's tool list maps onto OpenCode's", (t) => {
  // The list the "Write the model's settings" step hands both runners.
  const line = stepScript(FILE, "Write the model's settings and the MCP server's configuration")
    .split("\n")
    .find((l) => l.startsWith('echo "REVIEW_ALLOWED='));
  const allowed = line.match(/^echo "REVIEW_ALLOWED=([^"]+)" >> "\$GITHUB_ENV"$/)[1];
  assert.equal(allowed, REVIEW_ALLOWED);
  const r = run(t, { allowed });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test("pr-review.yml, Run the review on OpenCode: the MCP server starts with its own variables, the moved .git and no key", (t) => {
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
    "BASE",
    "GH_TOKEN_FILE",
    "GITHUB_REPOSITORY",
    "GITHUB_RUN_ATTEMPT",
    "GITHUB_RUN_ID",
    "GITHUB_WORKSPACE",
    "GIT_DIR",
    "HEAD_SHA",
    "HOME",
    "PATH",
    "PR",
  ]);
  assert.equal(env.GITHUB_WORKSPACE, r.dir);
  assert.equal(env.GIT_DIR, path.join(r.temp, "checkout-git"));
  assert.notEqual(env.HOME, path.join(r.temp, "opencode-home"));
});

test("pr-review.yml, Run the review on OpenCode: a failed, unfinished or exhausted run fails the step", (t) => {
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
    [{ events: [start, finish("tool-calls"), start, finish("stop")], maxTurns: "2" }, /reached the turn limit \(KIT_REVIEW_MAX_TURNS=2\)/],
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

test("pr-review.yml, Run the review on OpenCode: the model's text cannot run workflow commands", (t) => {
  const text = "Done.\n::error::steered\n::add-mask::x";
  const events = SUCCESS.map((e) => (e.type === "text" ? { ...e, part: { ...e.part, text } } : e));
  const r = run(t, { events });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const lines = r.stdout.split("\n");
  const begin = lines.findIndex((l) => /^::stop-commands::[0-9a-f]{32}$/.test(l));
  assert.notEqual(begin, -1, r.stdout);
  const token = lines[begin].slice("::stop-commands::".length);
  const end = lines.indexOf(`::${token}::`);
  const steered = lines.indexOf("::error::steered");
  assert.ok(begin < steered && steered < end, r.stdout);
  assert.ok(lines.indexOf("::add-mask::x") < end, r.stdout);
});

test("pr-review.yml, Run the review on OpenCode: no key fails before the CLI starts", (t) => {
  const r = run(t, { key: "" });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /KIT_REVIEW_RUNNER is opencode but the OPENCODE_API_KEY secret is not set/);
  assert.equal(r.env, null);
});

test("pr-review.yml: .git leaves the checkout for OpenCode, the server still reads it, and it comes back", (t) => {
  const dir = tempDir(t);
  const temp = path.join(dir, "runner-temp");
  fs.mkdirSync(temp);
  const work = path.join(dir, "checkout");
  fs.mkdirSync(work);
  const git = (args, opts = {}) => {
    const r = spawnSync("git", args, { cwd: work, encoding: "utf8", ...opts });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  git(["init", "-q", "-b", "main"]);
  fs.writeFileSync(path.join(work, "a.txt"), "one\n");
  git(["add", "a.txt"]);
  git(["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "one"]);
  const head = git(["rev-parse", "HEAD"]);
  const step = (name) =>
    spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", stepScript(FILE, name)], {
      cwd: work,
      encoding: "utf8",
      env: { PATH: process.env.PATH, HOME: dir, RUNNER_TEMP: temp },
    });

  const moved = step("Move .git out of the checkout for OpenCode");
  assert.equal(moved.status, 0, moved.stdout + moved.stderr);
  assert.ok(!fs.existsSync(path.join(work, ".git")));
  // The server's git calls run in the checkout with GIT_DIR set, as the
  // run step starts it.
  const gitDir = path.join(temp, "checkout-git");
  const env = { PATH: process.env.PATH, HOME: dir, GIT_DIR: gitDir };
  assert.equal(git(["rev-parse", "HEAD"], { env }), head);
  assert.equal(git(["show", "HEAD:a.txt"], { env }), "one");
  assert.equal(git(["status", "--porcelain"], { env }), "");

  const back = step("Put .git back in the checkout");
  assert.equal(back.status, 0, back.stdout + back.stderr);
  assert.ok(fs.existsSync(path.join(work, ".git", "HEAD")));
  assert.ok(!fs.existsSync(gitDir));
  assert.equal(git(["rev-parse", "HEAD"]), head);
  // Nothing moved (a run that stopped before the move): nothing to do.
  const again = step("Put .git back in the checkout");
  assert.equal(again.status, 0, again.stdout + again.stderr);
  assert.ok(fs.existsSync(path.join(work, ".git", "HEAD")));
});

test("pr-review.yml, Run the review on OpenCode: a run Go turns away as at capacity carries on in the same session", (t) => {
  const refused = {
    type: "error",
    sessionID: "ses_1",
    error: { name: "APIError", data: { message: "Upstream request failed: [ttft_admission_refused] the cell is at capacity; retry shortly (after 12 s)" } },
  };
  const first = [{ type: "step_start", sessionID: "ses_1", part: {} }, refused];
  const r = run(t, { runs: [{ events: first, exit: 1 }, { events: SUCCESS.map((e) => ({ sessionID: "ses_1", ...e })) }], effort: "high" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.calls.length, 2);
  assert.deepEqual(r.calls[1].args.slice(0, 9), ["run", "--standalone", "--print-logs", "--format", "json", "-m", "opencode-go/deepseek-v4.1-flash#high", "--session", "ses_1"]);
  assert.match(r.calls[1].args[9], /^OpenCode Go turned your last request away because it was at capacity/);
  assert.deepEqual(r.calls[1].config.agents, {
    build: { steps: 119 },
    title: { model: "opencode-go/deepseek-v4.1-flash" },
  });
  assert.deepEqual(r.slept, ["60"]);
  assert.match(r.stdout, /in 60 s \(refusal 1 in a row\)$/m);
  assert.match(r.stdout, /^errors: $/m);
  assert.match(r.githubEnv, /^AGENT_KIT_STARTED=\d+$/m);
  // The job's time limit bounds the review's carry-ons too.
  const late = run(t, { runs: [{ events: first, exit: 1 }], timeout: "5" });
  assert.equal(late.status, 1, late.stdout + late.stderr);
  assert.deepEqual(late.slept, []);
  assert.match(late.stdout, /a wait of 60 s would not fit in what KIT_REVIEW_TIMEOUT_MINUTES leaves/);

  // The same loop as triage's, on the review's settings, and the same
  // summary and error output after it, to the end of triage's step: the
  // review's step goes on with its own block, which asks a run without a
  // report for it once more (#134).
  const loop = (file, kind) => {
    const script = stepScript(file, kind === "REVIEW" ? "Run the review on OpenCode" : "Run the triage on OpenCode");
    const own = script.indexOf(ASK_AGAIN_BLOCK);
    assert.equal(own === -1, kind !== "REVIEW", `${file}: the review's own block, and only there`);
    return script
      .slice(script.indexOf("# Go turns a request away"), own === -1 ? undefined : own)
      .replaceAll(`KIT_${kind}_`, "KIT_X_")
      .replace("# pull request steered could", "# issue steered could");
  };
  assert.ok(loop(FILE, "REVIEW").length > 3000);
  assert.match(loop(FILE, "REVIEW"), /OpenCode's run reached the turn limit/);
  assert.equal(loop(FILE, "REVIEW"), loop("issue-triage.yml", "TRIAGE"));
});

test("pr-review.yml, Run the review on OpenCode: a run that ends in error shows OpenCode's log, with commands stopped", (t) => {
  const r = run(t, { events: [{ type: "step_start", part: {} }, { type: "step_finish", part: { reason: "length" } }] });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  const lines = r.stdout.split("\n");
  const at = lines.indexOf("OpenCode's log (its stderr), the last 50 lines:");
  assert.notEqual(at, -1, r.stdout);
  const begin = lines[at - 1].match(/^::stop-commands::([0-9a-f]{32})$/);
  assert.ok(begin, r.stdout);
  // The log line --print-logs gave, ended so the token has a line of its own.
  assert.equal(lines[at + 1], LOG_LINE);
  assert.equal(lines[at + 2], `::${begin[1]}::`);
  assert.match(lines[at + 3], /^::error::OpenCode's run ended in error/);
});

// A run the MCP server closed on a private repository name: the model knows
// a text held one, so neither its last message nor OpenCode's log, which
// can carry the model's text, reaches the job log.
test("pr-review.yml, Run the review on OpenCode: a run closed on a private name withholds its message and log", (t) => {
  const state = { report: false, closed: true };
  const done = run(t, { state });
  assert.equal(done.status, 1);
  assert.doesNotMatch(done.stdout, /Posted the report/);
  assert.match(done.stdout, /^result: \(withheld: the run closed on a private repository name\)$/m);
  assert.match(done.stdout, /::error::A text the run was to post held a private repository name/);
  const failed = run(t, { state, events: [{ type: "step_start", part: {} }, { type: "step_finish", part: { reason: "length" } }] });
  assert.equal(failed.status, 1);
  assert.doesNotMatch(failed.stdout, /OpenCode's log \(its stderr\)/);
  assert.ok(!failed.stdout.includes(LOG_LINE));
  const empty = run(t, { state, events: [], exit: 1 });
  assert.equal(empty.status, 1);
  assert.ok(!empty.stdout.includes(LOG_LINE));
  assert.match(empty.stdout, /^OpenCode's log: \(withheld: the run closed on a private repository name\)$/m);
  // A cut state file is the closed case too, and says so.
  const cut = run(t, { state: "{" });
  assert.equal(cut.status, 1);
  assert.match(cut.stdout, /^result: \(withheld: the run closed on a private repository name\)$/m);
  assert.match(cut.stderr, /the run state file .* could not be read; treating the run as closed/);
});

test("pr-review.yml, Run the review on OpenCode: the server gets the public-content check and the names file", (t) => {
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

test("pr-review.yml: .git comes back only when it was moved out and nothing took its place", (t) => {
  const dir = tempDir(t);
  const temp = path.join(dir, "runner-temp");
  const work = path.join(dir, "checkout");
  fs.mkdirSync(temp);
  fs.mkdirSync(work);
  const back = () =>
    spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", stepScript(FILE, "Put .git back in the checkout")], {
      cwd: work,
      encoding: "utf8",
      env: { PATH: process.env.PATH, HOME: dir, RUNNER_TEMP: temp },
    });
  // Neither: a run that failed before the checkout had a .git.
  const neither = back();
  assert.equal(neither.status, 0, neither.stdout + neither.stderr);
  assert.ok(!fs.existsSync(path.join(work, ".git")));
  // Both: a .git is there already; the saved one is left where it is.
  fs.mkdirSync(path.join(work, ".git"));
  fs.writeFileSync(path.join(work, ".git", "HEAD"), "ref: refs/heads/main\n");
  fs.mkdirSync(path.join(temp, "checkout-git"));
  fs.writeFileSync(path.join(temp, "checkout-git", "HEAD"), "ref: refs/heads/saved\n");
  const both = back();
  assert.equal(both.status, 0, both.stdout + both.stderr);
  assert.deepEqual(fs.readdirSync(path.join(work, ".git")), ["HEAD"]);
  assert.equal(fs.readFileSync(path.join(work, ".git", "HEAD"), "utf8"), "ref: refs/heads/main\n");
  assert.ok(fs.existsSync(path.join(temp, "checkout-git", "HEAD")));
});

// The carry-on loop's rules, on the review's copy (#94): a rule-by-rule
// sweep found only the comparison with triage's copy catching them here.
const capacity = (after = "after 7 s") => ({
  type: "error",
  error: { name: "APIError", data: { message: `Upstream request failed: [ttft_admission_refused] the cell is at capacity; retry shortly (${after})` } },
});
const sess = (events) => events.map((e) => ({ sessionID: "ses_1", ...e }));
const STALL = sess([{ type: "step_start", part: {} }, capacity()]);
const SERVED_THEN_STALL = sess([{ type: "step_start", part: {} }, { type: "step_finish", part: { reason: "tool-calls" } }, { type: "step_start", part: {} }, capacity()]);
const DONE = sess(SUCCESS);

test("pr-review.yml, Run the review on OpenCode: a carried-on step keeps its start, and a run without GITHUB_ENV writes none", (t) => {
  const later = run(t, { runs: [{ events: STALL, exit: 1 }, { events: DONE }], startedAgo: 60 });
  assert.equal(later.status, 0, later.stdout + later.stderr);
  assert.equal(later.githubEnv, "");
  const none = run(t, { runs: [{ events: STALL, exit: 1 }, { events: DONE }], noGithubEnv: true });
  assert.equal(none.status, 0, none.stdout + none.stderr);
  assert.equal(none.githubEnv, "");
});

test("pr-review.yml, Run the review on OpenCode: the waits grow 60, 120, 180 s, a served step starts the row again, and a named wait is longer or an hour at most", (t) => {
  const r = run(t, { runs: [...Array(4).fill({ events: STALL, exit: 1 }), { events: DONE }] });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(r.slept, ["60", "120", "180", "180"]);
  const reset = run(t, { runs: [{ events: STALL, exit: 1 }, { events: SERVED_THEN_STALL, exit: 1 }, { events: DONE }] });
  assert.equal(reset.status, 0, reset.stdout + reset.stderr);
  assert.deepEqual(reset.slept, ["60", "60"]);
  const named = run(t, { runs: [{ events: sess([{ type: "step_start", part: {} }, capacity("after 200 s")]), exit: 1 }, { events: DONE }] });
  assert.deepEqual(named.slept, ["200"]);
  const huge = run(t, { runs: [{ events: sess([{ type: "step_start", part: {} }, capacity("after 99999999999999999999 s")]), exit: 1 }] });
  assert.equal(huge.status, 1, huge.stdout + huge.stderr);
  assert.deepEqual(huge.slept, []);
  assert.match(huge.stdout, /a wait of 3600 s would not fit/);
});

test("pr-review.yml, Run the review on OpenCode: the refusal is the attempt's last error, and the last step is its last step_finish", (t) => {
  // An event after the refusal that is not an error leaves it the last error.
  const trailing = sess([{ type: "step_start", part: {} }, capacity(), { type: "text", part: { type: "text", text: "" } }]);
  const r = run(t, { runs: [{ events: trailing, exit: 1 }, { events: DONE }] });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(r.slept, ["60"]);
  // An event after the last step_finish leaves its reason the last step's.
  const after = run(t, { events: [...SUCCESS, { type: "text", part: { type: "text", text: "" } }] });
  assert.equal(after.status, 0, after.stdout + after.stderr);
  assert.match(after.stdout, /^last step: stop$/m);
});

test("pr-review.yml, Run the review on OpenCode: another error, no session or no steps left end the run", (t) => {
  // A passing error in place of the refusal.
  const PASSED = STALL.map((e) => (e.type === "error" ? { ...e, error: PASSING[0][1] } : e));
  for (const [opts, cause] of [
    [{ runs: [{ events: sess([{ type: "step_start", part: {} }, { type: "error", error: { name: "APIError", data: { message: "Upstream request failed: Invalid credential" } } }]), exit: 1 }] }, "key or credit"],
    [{ runs: [{ events: STALL.map((e) => ({ ...e, sessionID: undefined })), exit: 1 }] }, "capacity refusal"],
    [{ runs: [{ events: PASSED.map((e) => ({ ...e, sessionID: undefined })), exit: 1 }] }, "provider overload or server error"],
    [{ runs: [{ events: STALL, exit: 1 }], maxTurns: "1" }, "capacity refusal"],
    [{ runs: [{ events: PASSED, exit: 1 }], maxTurns: "1" }, "provider overload or server error"],
  ]) {
    const r = run(t, opts);
    assert.equal(r.status, 1, JSON.stringify(opts) + r.stdout);
    assert.equal(r.calls.length, 1, JSON.stringify(opts));
    assert.deepEqual(r.slept, [], JSON.stringify(opts));
    annotated(r.stdout, cause, JSON.stringify(opts));
  }
});

test("pr-review.yml, Run the review on OpenCode: a closed run withholds its errors only when it had some, and a run with no events shows the log", (t) => {
  const withErrors = run(t, { events: sess([{ type: "step_start", part: {} }, { type: "error", error: { name: "APIError", data: { message: "secret-ish detail" } } }]), exit: 1, state: { closed: true } });
  assert.equal(withErrors.status, 1);
  assert.match(withErrors.stdout, /^errors: \(withheld: the run closed on a private repository name\)$/m);
  assert.doesNotMatch(withErrors.stdout, /secret-ish detail/);
  const clean = run(t, { state: { closed: true } });
  assert.equal(clean.status, 1);
  assert.match(clean.stdout, /^errors: $/m);
  const empty = run(t, { events: [], exit: 2 });
  assert.equal(empty.status, 1, empty.stdout + empty.stderr);
  assert.doesNotMatch(empty.stdout, /withheld/);
  assert.ok(empty.stdout.includes(LOG_LINE), empty.stdout);
  assert.match(empty.stdout, /^::error::OpenCode exited with status 2 and no events; cause: other$/m);
  oneError(empty.stdout);
});

// Errors other than Go's capacity refusal (#133).
cliCarryOnTests(test, { file: FILE, step: "Run the review on OpenCode", kind: "REVIEW", run, done: SUCCESS });

// A run that ends cleanly without its report is asked for it once more, in
// the same session (#134). UNREPORTED is the server's state file of a run
// that read the pull request and posted nothing; POSTED the same after a
// report.
const UNREPORTED = { report: false, inline: 0, issues: 0, comment: false, pr_title: "fix: page the listing" };
const POSTED = { ...UNREPORTED, report: true };
const askedAgain = (stdout) => stdout.split("\n").filter((l) => /asked once more|to ask it again|not asked again/.test(l));
// DONE in three steps: a read, the post_report call and the stop.
const DONE3 = sess([{ type: "step_start", part: {} }, { type: "step_finish", part: { reason: "tool-calls" } }, ...SUCCESS]);

// The report check, run with a stub gh after the run step, on the state
// file the run left in temp; comments is what the pull request holds.
const HEAD = "a".repeat(40);
const BASE_SHA = "b".repeat(40);
const PULL = { title: "fix: page the listing", body: "", base: { ref: "main", sha: BASE_SHA }, head: { sha: HEAD } };
function reportCheck(t, temp, comments) {
  const dir = tempDir(t);
  const stub = stubGh(dir, [
    { match: "^api --paginate repos/acme/widgets/issues/7/comments --jq", json: comments },
    { match: "^api --method GET repos/acme/widgets/pulls/7$", stdout: PULL },
  ]);
  const githubEnv = path.join(dir, "github-env");
  fs.writeFileSync(githubEnv, "");
  const script = stepScript(FILE, "Fail when no review report was posted").replaceAll(
    "/opt/agent-kit/mcp-server.mjs",
    '"$KIT_SERVER"',
  );
  return runStep(dir, script, {
    PATH: `${stub.bin}${path.delimiter}${process.env.PATH}`,
    GH_STUB_RULES: stub.rulesFile,
    GH_STUB_LOG: stub.log,
    GH_TOKEN: "job-token",
    REPO: "acme/widgets",
    PR: "7",
    RUNNER_TEMP: temp,
    GITHUB_ENV: githubEnv,
    GITHUB_RUN_ID: "11",
    GITHUB_RUN_ATTEMPT: "1",
    LAST_COMMENT_ID: "0",
    STARTED: "2026-01-01T00:00:00Z",
    KIT_SERVER: path.join(root, ".github/scripts/mcp-server.mjs"),
    EVENT_HEAD: HEAD,
  });
}
const REPORT = {
  id: 1,
  user: { login: "github-actions[bot]" },
  body: [
    "## Review R1: Changes required",
    "",
    "Body.",
    "",
    "Closes reviewed: none",
    `Base reviewed: main at ${BASE_SHA}`,
    `Title reviewed: ${PULL.title}`,
    `Head reviewed: ${HEAD}`,
    "",
    "<!-- pr-review run 11.1 -->",
  ].join("\n"),
};

test("pr-review.yml, Run the review on OpenCode: a run that ends without its report is asked once more in the same session, and posts it", (t) => {
  const r = run(t, { runs: [{ events: DONE }, { events: DONE, state: POSTED }], state: UNREPORTED, effort: "high" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.calls.length, 2);
  const args = r.calls[1].args;
  assert.deepEqual(args.slice(0, 9), ["run", "--standalone", "--print-logs", "--format", "json", "-m", "opencode-go/deepseek-v4.1-flash#high", "--session", "ses_1"]);
  assert.equal(args.length, 10);
  // The steps the run has left, and nothing else of the configuration changed.
  assert.deepEqual(r.calls[1].config.agents, {
    build: { steps: 118 },
    title: { model: "opencode-go/deepseek-v4.1-flash" },
  });
  assert.deepEqual({ ...r.calls[1].config, agents: null }, { ...r.calls[0].config, agents: null });
  const warned = askedAgain(r.stdout);
  assert.equal(warned.length, 1, r.stdout);
  assert.match(warned[0], /^::warning::the reviewer's run ended without posting its report, so it is asked once more in the same session, with 118 steps and 1[45][0-9]{2} s left$/);
  // The ask's own steps, cost and tokens, after the run's.
  assert.match(
    r.stdout,
    /^asked again: steps: 2\nlast step: stop\ncost_usd \(Go prices\): 0\.75\ntokens: input 11, cache read 12, cache write 2, output 5, reasoning 1\nerrors: \nresult: Posted the report\.$/m,
  );
  const check = reportCheck(t, r.temp, [REPORT]);
  assert.equal(check.status, 0, check.stdout + check.stderr);
});

test("pr-review.yml, Run the review on OpenCode: the message asking again is not a request for a hurried report", (t) => {
  const r = run(t, { runs: [{ events: DONE }, { events: DONE, state: POSTED }], state: UNREPORTED });
  const ask = r.calls[1].args.at(-1);
  // Its three branches, in this order: post a complete review; otherwise
  // finish it first; only when the budget does not allow that, a report
  // that names what was not read, with an incomplete review's verdict.
  const branches = [
    "If your review is complete, post the report now",
    "Otherwise, finish the review first",
    "Only if the steps or the time you have left do not allow that",
  ].map((b) => ask.indexOf(b));
  assert.ok(branches.every((at) => at !== -1), ask);
  assert.deepEqual([...branches].sort((a, b) => a - b), branches, ask);
  assert.match(ask, /Do not hurry a report/);
  assert.match(ask, /lists under Limits everything you did not read/);
  // Incomplete coverage cannot reverse the higher-priority escalation rule.
  assert.match(ask, /Give Operator decision needed first for unresolved disputes over blockers, risk acceptance or blockers remaining after three rounds/);
  assert.match(ask, /Otherwise give Changes required for an open or partly fixed blocker, and Operator decision needed for remaining incomplete coverage/);
  assert.match(ask, /Never give a clean verdict for incomplete coverage/);
  assert.doesNotMatch(ask, /no blocking findings/i);
  // The budget it has: the steps it may read in (one fewer than it has
  // left, less one to post and one to end), and the minutes before the run
  // is stopped (30 less the 5 kept in reserve).
  assert.match(
    ask,
    /You have 115 steps to read, then one step to post the report and one to end the run: a run that uses all 118 steps it has left fails on the step limit\. You have about 2[45] minutes before the run is stopped\./,
  );
  // Three steps left, under a minute; four, a minute or more but under two.
  const short = run(t, { runs: [{ events: DONE }, { events: DONE, state: POSTED }], state: UNREPORTED, maxTurns: "5", timeout: "10", startedAgo: 280 });
  assert.match(short.calls[1].args.at(-1), / You have no steps to read, then .* all 3 steps .* You have less than a minute before the run is stopped\./);
  const minute = run(t, { runs: [{ events: DONE }, { events: DONE, state: POSTED }], state: UNREPORTED, maxTurns: "6", timeout: "10", startedAgo: 200 });
  assert.match(minute.calls[1].args.at(-1), / You have one step to read, then .* all 4 steps .* You have about a minute before the run is stopped\./);
});

test("pr-review.yml, Run the review on OpenCode: a run that spends exactly the steps the message gives posts and passes", (t) => {
  // reads steps that read, then the post_report call and the stop.
  const spend = (reads) =>
    sess([...Array(reads).fill([{ type: "step_start", part: {} }, { type: "step_finish", part: { reason: "tool-calls" } }]).flat(), ...SUCCESS]);
  for (const maxTurns of ["5", "6", "8", "40"]) {
    // The message as the first attempt sends it, for the stated budget.
    const probe = run(t, { runs: [{ events: DONE }, { events: DONE, state: POSTED }], state: UNREPORTED, maxTurns });
    const stated = probe.calls[1].args.at(-1).match(/ You have (no|one|[0-9]+) steps? to read,/);
    assert.ok(stated, probe.calls[1].args.at(-1));
    const reads = { no: 0, one: 1 }[stated[1]] ?? Number(stated[1]);
    assert.equal(reads, Number(maxTurns) - 2 - 3, maxTurns);
    const r = run(t, { runs: [{ events: DONE }, { events: spend(reads), state: POSTED }], state: UNREPORTED, maxTurns });
    assert.equal(r.status, 0, maxTurns + r.stdout + r.stderr);
    assert.match(r.stdout, new RegExp(`^asked again: steps: ${reads + 2}$`, "m"), maxTurns);
    assert.equal(reportCheck(t, r.temp, [REPORT]).status, 0, maxTurns);
    // One step more fails on the step limit.
    const over = run(t, { runs: [{ events: DONE }, { events: spend(reads + 1), state: POSTED }], state: UNREPORTED, maxTurns });
    assert.equal(over.status, 1, maxTurns + over.stdout);
    annotated(over.stdout, "turn limit");
  }
});

test("pr-review.yml, Run the review on OpenCode: a run still without its report after the message fails at the report check", (t) => {
  const r = run(t, { runs: [{ events: DONE }, { events: DONE }], state: UNREPORTED });
  // The step leaves it to the report check, and asks only once.
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.calls.length, 2);
  assert.equal(askedAgain(r.stdout).length, 1);
  const check = reportCheck(t, r.temp, []);
  assert.equal(check.status, 1, check.stdout + check.stderr);
  assert.match(check.stdout, /^::error::the reviewer posted no report on pull request 7$/m);
});

test("pr-review.yml, Run the review on OpenCode: a run whose report was refused as stale, or that was closed, is not asked again", (t) => {
  // The server refused the report because the pull request changed: the
  // run ends superseded at the report check.
  const stale = run(t, {
    runs: [{ events: DONE }, { events: DONE, state: POSTED }],
    state: { ...UNREPORTED, stale: "the pull request's head moved to " + "c".repeat(40) },
  });
  assert.equal(stale.status, 0, stale.stdout + stale.stderr);
  assert.equal(stale.calls.length, 1);
  assert.deepEqual(askedAgain(stale.stdout), []);
  const check = reportCheck(t, stale.temp, []);
  assert.equal(check.status, 0, check.stdout + check.stderr);
  assert.match(check.stdout, /^superseded: the server refused the report because the pull request changed during the review/m);
  // Closed on a private repository name: the run fails as a closed run does.
  const closed = run(t, { runs: [{ events: DONE }, { events: DONE, state: POSTED }], state: { ...UNREPORTED, closed: true } });
  assert.equal(closed.status, 1, closed.stdout + closed.stderr);
  assert.equal(closed.calls.length, 1);
  assert.match(closed.stdout, /^::error::A text the run was to post held a private repository name/m);
  oneError(closed.stdout);
});

test("pr-review.yml, Run the review on OpenCode: a posted report, no state file, no session, no steps or no time left ask nothing", (t) => {
  for (const [why, opts] of [
    ["a posted report", { state: POSTED }],
    ["no state file", {}],
    ["no session", { events: SUCCESS, state: UNREPORTED }],
  ]) {
    const r = run(t, { events: DONE, ...opts });
    assert.equal(r.status, 0, why + r.stdout + r.stderr);
    assert.equal(r.calls.length, 1, why);
    assert.deepEqual(askedAgain(r.stdout), [], why);
  }
  // Every step used: the turn limit fails the run before it is asked.
  const turns = run(t, { runs: [{ events: DONE }, { events: DONE, state: POSTED }], state: UNREPORTED, maxTurns: "2" });
  assert.equal(turns.status, 1, turns.stdout + turns.stderr);
  assert.equal(turns.calls.length, 1);
  annotated(turns.stdout, "turn limit");
  // The job's time limit less the reserve is spent: a warning, and the
  // report check fails the run.
  const late = run(t, { runs: [{ events: DONE }, { events: DONE, state: POSTED }], state: UNREPORTED, timeout: "10", startedAgo: 301 });
  assert.equal(late.status, 0, late.stdout + late.stderr);
  assert.equal(late.calls.length, 1);
  assert.deepEqual(askedAgain(late.stdout), [
    "::warning::the reviewer's run ended without posting its report, and KIT_REVIEW_TIMEOUT_MINUTES leaves no time to ask it again",
  ]);
  // With time left, it is asked.
  const inTime = run(t, { runs: [{ events: DONE }, { events: DONE, state: POSTED }], state: UNREPORTED, timeout: "10", startedAgo: 280 });
  assert.equal(inTime.calls.length, 2, inTime.stdout);
  // Posting takes two steps, and a run whose steps reach the limit fails:
  // with one or two left it is not asked, and the report check fails it.
  for (const [maxTurns, left] of [
    ["3", 1],
    ["4", 2],
  ]) {
    const few = run(t, { runs: [{ events: DONE }, { events: DONE, state: POSTED }], state: UNREPORTED, maxTurns });
    assert.equal(few.status, 0, few.stdout + few.stderr);
    assert.equal(few.calls.length, 1, maxTurns);
    assert.deepEqual(askedAgain(few.stdout), [
      `::warning::the reviewer's run ended without posting its report, and with ${left} of KIT_REVIEW_MAX_TURNS=${maxTurns} steps left it cannot post one, so it is not asked again`,
    ]);
  }
  // With three, it is asked, posts and passes.
  const three = run(t, { runs: [{ events: DONE }, { events: DONE, state: POSTED }], state: UNREPORTED, maxTurns: "5" });
  assert.equal(three.status, 0, three.stdout + three.stderr);
  assert.equal(three.calls.length, 2);
  assert.deepEqual(three.calls[1].config.agents, {
    build: { steps: 3 },
    title: { model: "opencode-go/deepseek-v4.1-flash" },
  });
  const check = reportCheck(t, three.temp, [REPORT]);
  assert.equal(check.status, 0, check.stdout + check.stderr);
});

test("pr-review.yml, Run the review on OpenCode: a run carried on after an error is asked in the same session, with the steps left after both attempts", (t) => {
  const passed = sess([{ type: "step_start", part: {} }, { type: "error", error: PASSING[0][1] }]);
  const r = run(t, { runs: [{ events: passed, exit: 1 }, { events: DONE }, { events: DONE, state: POSTED }], state: UNREPORTED });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.calls.length, 3);
  assert.deepEqual(r.slept, ["60"]);
  assert.deepEqual(r.calls[2].args.slice(-3, -1), ["--session", "ses_1"]);
  assert.match(r.calls[2].args.at(-1), /^Your run ended without posting/);
  // 120 less the failed attempt's step and the carried-on run's two.
  assert.deepEqual(r.calls[2].config.agents, {
    build: { steps: 117 },
    title: { model: "opencode-go/deepseek-v4.1-flash" },
  });
});

test("pr-review.yml, Run the review on OpenCode: asked again, a run that fails, is closed or reaches the turn limit fails the step", (t) => {
  // An error: the log, with commands stopped, and the cause.
  const error = sess([
    { type: "step_start", part: {} },
    { type: "error", error: { name: "APIError", data: { message: "Upstream request failed: Invalid credential" } } },
  ]);
  const failed = run(t, { runs: [{ events: DONE }, { events: error, exit: 1 }], state: UNREPORTED });
  assert.equal(failed.status, 1, failed.stdout + failed.stderr);
  assert.equal(failed.calls.length, 2);
  assert.match(failed.stdout, /^errors: Upstream request failed: Invalid credential$/m);
  assert.ok(failed.stdout.includes(LOG_LINE), failed.stdout);
  assert.match(failed.stdout, /^::error::OpenCode's run ended in error when asked again for its report \(exit status 1\); cause: key or credit$/m);
  oneError(failed.stdout);
  // A last step that did not stop on its own.
  const length = sess([{ type: "step_start", part: {} }, { type: "step_finish", part: { reason: "length" } }]);
  const unfinished = run(t, { runs: [{ events: DONE }, { events: length }], state: UNREPORTED });
  assert.equal(unfinished.status, 1, unfinished.stdout);
  assert.match(unfinished.stdout, /^last step: length$/m);
  assert.match(unfinished.stdout, /^::error::OpenCode's run ended in error when asked again for its report \(exit status 0\); cause: other$/m);
  // Closed while asked again: its message and log are withheld.
  const text = DONE.map((e) => (e.type === "text" ? { ...e, part: { ...e.part, text: "secret-ish detail" } } : e));
  const closed = run(t, { runs: [{ events: DONE }, { events: text, state: { ...UNREPORTED, closed: true } }], state: UNREPORTED });
  assert.equal(closed.status, 1, closed.stdout);
  assert.doesNotMatch(closed.stdout, /secret-ish detail/);
  assert.match(closed.stdout, /^result: \(withheld: the run closed on a private repository name\)$/m);
  assert.match(closed.stdout, /^::error::A text the run was to post held a private repository name/m);
  oneError(closed.stdout);
  // Every step left used, even with the report posted: the turn limit, as
  // for any run.
  const turns = run(t, { runs: [{ events: DONE }, { events: DONE3, state: POSTED }], state: UNREPORTED, maxTurns: "5" });
  assert.equal(turns.status, 1, turns.stdout);
  assert.equal(turns.calls.length, 2);
  assert.deepEqual(turns.calls[1].config.agents, {
    build: { steps: 3 },
    title: { model: "opencode-go/deepseek-v4.1-flash" },
  });
  annotated(turns.stdout, "turn limit");
});

test("pr-review.yml, Run the review on OpenCode: the ask runs under timeout for the time left, and only a stop at the limit is the time budget", (t) => {
  // Under timeout -k 10 for the seconds left before the reserve, the CLI
  // and its arguments after them.
  const bounded = run(t, { runs: [{ events: DONE }, { events: DONE, state: POSTED }], state: UNREPORTED, timeoutStub: "run" });
  assert.equal(bounded.status, 0, bounded.stdout + bounded.stderr);
  assert.equal(bounded.calls.length, 2);
  assert.deepEqual(bounded.timeoutArgs.slice(0, 2), ["-k", "10"]);
  assert.match(bounded.timeoutArgs[2], /^1[45][0-9]{2}$/);
  assert.equal(bounded.timeoutArgs[4], "run");
  assert.deepEqual(bounded.timeoutArgs.slice(4), bounded.calls[1].args);
  // The first run is not bounded: timeout ran only the ask.
  assert.notEqual(bounded.timeoutArgs.at(-1), "Read the skill.");
  for (const [mode, status, cause] of [
    // Stopped at the limit.
    ["124", 124, "time budget"],
    // Killed once the time had run out (it did not stop on TERM).
    ["137-late", 137, "time budget"],
    // Killed before the limit, for another reason: the classifier's class.
    ["137", 137, "other"],
  ]) {
    const r = run(t, { runs: [{ events: DONE }, { events: DONE, state: POSTED }], state: UNREPORTED, timeoutStub: mode });
    assert.equal(r.status, 1, mode + r.stdout + r.stderr);
    assert.match(r.stdout, /^OpenCode's log \(its stderr\), the last 50 lines:$/m, mode);
    // timeout's 137 is its SIGKILL, and the line says so.
    const signal = status === 137 ? ", ended by SIGKILL" : "";
    hasLine(r.stdout, `::error::OpenCode's run ended in error when asked again for its report (exit status ${status}${signal}); cause: ${cause}`, mode);
    oneError(r.stdout);
  }
});

test("pr-review.yml, Run the review on OpenCode: the model's text when asked again cannot run workflow commands", (t) => {
  const text = DONE.map((e) => (e.type === "text" ? { ...e, part: { ...e.part, text: "Done.\n::error::steered" } } : e));
  const r = run(t, { runs: [{ events: DONE }, { events: text, state: POSTED }], state: UNREPORTED });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const lines = r.stdout.split("\n");
  const at = lines.findIndex((l) => l.startsWith("asked again: "));
  const begin = lines[at - 1].match(/^::stop-commands::([0-9a-f]{32})$/);
  assert.ok(begin, r.stdout);
  const steered = lines.lastIndexOf("::error::steered");
  assert.ok(at < steered && steered < lines.indexOf(`::${begin[1]}::`), r.stdout);
});

test("pr-review.yml: Claude Code keeps no session, so its run is not asked again", () => {
  const script = stepScript(FILE, "Run the review");
  assert.match(script, /--no-session-persistence/);
  assert.doesNotMatch(script, /--resume|--continue/);
});
