import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { defaultProvider, modelDefaults } from "../scripts/model-defaults.mjs";

const script = fileURLToPath(new URL("../.github/scripts/codex-review-local.mjs", import.meta.url));
const neutralScript = fileURLToPath(new URL("../.github/scripts/review-local.mjs", import.meta.url));

const reviewWorkflow = readFileSync(
  new URL("../.github/workflows/pr-review.yml", import.meta.url),
  "utf8",
);
function hostedReviewPin(name) {
  const block = reviewWorkflow.split(new RegExp(`^      - name: Install ${name}$`, "m"));
  assert.equal(block.length, 2, `expected one hosted ${name} install step`);
  const pin = /^          VERSION: (\d+\.\d+\.\d+)$/m.exec(block[1].split(/^      - /m)[0]);
  assert.ok(pin, `expected a version in the hosted ${name} install step`);
  return pin[1];
}

const runnerFixtures = {
  codex: { binary: "codex", key: "CODEX_API_KEY" },
  "claude-code": { binary: "claude", key: "ANTHROPIC_API_KEY", overrideModel: "claude-sonnet-5" },
  opencode: { binary: "opencode", key: "OPENCODE_API_KEY", overrideModel: "kimi-k2.5" },
};
const nativeProviders = ["anthropic", "opencode-go"];

function assertSelection(result, { args, binary }, { runner, model, effort }) {
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.runner, runner === "codex" ? undefined : runner);
  assert.equal(report.model, model);
  assert.equal(report.effort, effort);
  assert.equal(binary, runnerFixtures[runner].binary);
  const modelArgument = runner === "opencode"
    ? `opencode-go/${model}${effort === null ? "" : `#${effort}`}`
    : model;
  assert.equal(args[args.indexOf("--model") + 1], modelArgument);
  if (runner !== "opencode" && effort !== null) {
    assert.equal(args[args.indexOf("--effort") + 1], effort);
  } else {
    assert.equal(args.includes("--effort"), false);
  }
}

const versionReplies = {
  claude: `${hostedReviewPin("Claude Code")} (Claude Code)`,
  opencode: `opencode v${hostedReviewPin("OpenCode")}`,
};

function fixture(t, { scanRuleDirectory = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), "kit-codex-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  const bin = join(root, "bin");
  const codexHome = join(root, "codex-home");
  mkdirSync(repo);
  mkdirSync(bin);
  mkdirSync(codexHome);
  const git = (...args) =>
    execFileSync("git", args, {
      cwd: repo,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  git("init");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  git("config", "commit.gpgsign", "false");
  git("config", "core.hooksPath", join(root, "no-hooks"));
  mkdirSync(join(repo, ".github"));
  mkdirSync(join(repo, ".agents/skills/review-guidelines"), { recursive: true });
  mkdirSync(join(repo, ".agents/skills/github-security-scan"), { recursive: true });
  writeFileSync(
    join(repo, ".agents/skills/github-security-scan/SKILL.md"),
    "Leave out, even when true:\n\n- BASE_SCAN_EXCLUSION\n\nFor each finding: provide evidence.\n",
  );
  const scanRules = join(repo, ".github/security-review-instructions.md");
  if (scanRuleDirectory) {
    mkdirSync(scanRules);
    writeFileSync(join(scanRules, "not-guidance.txt"), "NOT_A_GUIDANCE_FILE\n");
  } else {
    writeFileSync(scanRules, "BASE_SCAN_RULE\n");
  }
  writeFileSync(join(repo, ".agents/skills/review-guidelines/SKILL.md"), "BASE_REVIEW_RULE\n");
  mkdirSync(join(repo, ".agents/skills/local-review"), { recursive: true });
  writeFileSync(join(repo, ".agents/skills/local-review/SKILL.md"), "BASE_CUSTOM_RULE\n");
  writeFileSync(
    join(repo, "AGENTS.md"),
    "## Project specifics\n\n### Publication rules\n\nBASE_PUBLICATION_RULE\n\n### Code review rules\n\nApply the Publication rules.\n",
  );
  writeFileSync(join(repo, ".github/gh-agent-kit.yml"), "KIT_REVIEW_SKILLS: local-review\n");
  writeFileSync(
    join(repo, "caller.js"),
    "export const marker = 'COMMITTED_CALLER $private-skill';\n",
  );
  writeFileSync(join(repo, "sample.js"), "export const value = 1;\n");
  git("add", ".");
  git("commit", "-m", "base");
  const base = git("rev-parse", "HEAD");
  const commit = (value, message = "update") => {
    writeFileSync(join(repo, "sample.js"), `export const value = ${value};\n`);
    git("add", "sample.js");
    git("commit", "-m", message);
    return git("rev-parse", "HEAD");
  };
  const head = commit(2);

  const cliFixture = `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
const read = (name) => fs.readFileSync(path.join(__dirname, name), "utf8");
const scenario = JSON.parse(read("scenario.json"));
const binary = path.basename(process.argv[1]);
const versions = ${JSON.stringify(versionReplies)};
if (args[0] === "--version") {
  fs.writeFileSync(path.join(__dirname, "version-env.json"), JSON.stringify(Object.keys(process.env)));
  console.log(scenario.version ?? versions[binary]);
  process.exit(0);
}
const input = fs.readFileSync(0, "utf8");
const invocation = JSON.stringify({
  args, input, binary, cwd: process.cwd(), tokenPresent: "GH_TOKEN" in process.env,
  codexHome: process.env.CODEX_HOME, apiKeyPresent: Boolean(process.env.CODEX_API_KEY),
  env: process.env,
});
fs.writeFileSync(path.join(__dirname, "invocation.json"), invocation);
fs.appendFileSync(path.join(__dirname, "invocations.jsonl"), invocation + "\\n");
const emit = (event) => console.log(JSON.stringify(event));
const evidence = JSON.parse(input.split("\\n\\n").at(-1));
const verification = Array.isArray(evidence.candidates);
const diagnostic = verification ? scenario.verifyDiagnostic : scenario.diagnostic;
if (verification) Object.assign(scenario, scenario.verifyFaults);
if (diagnostic?.source === "stderr" || scenario.failure) {
  console.error(diagnostic?.message ?? "RAW_CLI_DIAGNOSTIC");
  process.exit(17);
}
let response;
if (verification) {
  const verdicts = scenario.verifyAll
    ? evidence.candidates.map((candidate, index) => ({ index, verdict: "keep" }))
    : scenario.verify ?? [];
  response = { verdicts: verdicts.map(({ index, ...verdict }) => ({
    id: evidence.candidates[index]?.id,
    reason: "Fixture verification evidence.",
    confidence: 9,
    ...verdict,
  })) };
} else {
  response = scenario.response;
  response.reviewedPaths ??= evidence.changedPaths;
  if (scenario.disposition) {
    response.dispositions = evidence.previousFindings.map(({ id }) => ({
      id, status: "fixed", reason: "Fixture disposition",
    }));
  }
  response.reviewedCommits ??= evidence.commitMessages.map(({ oid }) => oid);
  response.findings = response.findings.map((finding) => ({ commit: null, ...finding }));
}
const text = scenario.malformed ? "not JSON" : JSON.stringify(response);
if (binary === "claude") {
  emit({
    type: "result",
    subtype: "success",
    is_error: Boolean(diagnostic),
    num_turns: scenario.repeatStep ? 2 : 1,
    permission_denials: scenario.tool ? [{ tool_name: "Read" }] : [],
    stop_reason: scenario.truncate ? "max_tokens" : "end_turn",
    result: diagnostic?.message ?? text,
  });
} else if (binary === "opencode") {
  const part = (type, fields) => ({
    id: type, sessionID: "fixture", messageID: "step", type, ...fields,
  });
  const stepEvent = (type, fields) => emit({
    type: type.replace("-", "_"), timestamp: 4, sessionID: "fixture", part: part(type, fields),
  });
  const retries = (position) => {
    for (const { position: at, fields } of scenario.retries ?? []) {
      if (at !== position) continue;
      emit({
        type: "retry", timestamp: 3, sessionID: "fixture", messageID: "step",
        attempt: 1, nextRetryAt: 2003,
        error: { type: "provider.transport", message: "RAW_RETRY_DIAGNOSTIC" },
        ...fields,
      });
    }
  };
  retries("before");
  stepEvent("step-start");
  retries("started");
  if (scenario.tool) stepEvent("tool-use");
  if (diagnostic) emit({ type: "error", sessionID: "fixture", error: { message: diagnostic.message } });
  if (scenario.repeatStep) stepEvent("step-start");
  if (!scenario.reasoningOnly) {
    stepEvent("text", { id: "result", text: scenario.restart ? "RAW_ABANDONED_ANSWER" : text });
  }
  if (scenario.repeatText) stepEvent("text", { id: "another-result", text });
  retries("text");
  if (scenario.restart) {
    for (const event of scenario.restart) {
      if (event.type === "text" && event.part.text === undefined) event.part.text = text;
      emit(event);
    }
  } else if (!scenario.omitFinish) {
    stepEvent("step-finish", { reason: scenario.truncate ? "length" : "stop" });
  }
  retries("finished");
} else {
  emit({ type: "thread.started", thread_id: "fixture" });
  emit({ type: "turn.started" });
  emit({ type: "item.completed", item: { id: "progress", type: "agent_message", phase: "commentary", text: "Reviewing changes" } });
  if (scenario.tool) emit({ type: "item.started", item: { id: "tool", type: "tool_call", tool: "exec" } });
  if (diagnostic?.source === "jsonl") {
    emit({ type: "turn.failed", error: { message: diagnostic.message } });
    process.exit(diagnostic.exit ?? 17);
  }
  emit({ type: "item.completed", item: { id: "result", type: "agent_message", phase: "final_answer", text } });
  emit({ type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } });
}
`;
  for (const binary of ["codex", "claude", "opencode"]) {
    writeFileSync(join(bin, binary), cliFixture, { mode: 0o755 });
  }

  function run(mode, options = {}) {
    const {
      failure,
      disposition,
      tool,
      malformed,
      diagnostic,
      verify,
      verifyDiagnostic,
      verifyFaults,
      verifyAll,
      previous,
      launcher = script,
      nodeFlags = [],
      revision = head,
      response,
      baseRef = base,
      context = [],
      baseSkills = [],
      pathPrefix = "",
      apiKey = "",
      extraArgs = [],
      env = {},
      version,
      repeatStep,
      repeatText,
      truncate,
      omitFinish,
      retries,
      restart,
      reasoningOnly,
    } = options;
    for (const filename of ["invocation.json", "invocations.jsonl", "version-env.json"]) {
      rmSync(join(bin, filename), { force: true });
    }
    writeFileSync(
      join(bin, "scenario.json"),
      JSON.stringify({
        failure,
        disposition,
        tool,
        malformed,
        diagnostic,
        verify,
        verifyDiagnostic,
        verifyFaults,
        verifyAll,
        version,
        repeatStep,
        repeatText,
        truncate,
        omitFinish,
        retries,
        restart,
        reasoningOnly,
        response: response ?? {
          reviewedPaths: ["sample.js"],
          findings: [],
          dispositions: [],
          limits: [],
        },
      }),
    );
    return spawnSync(
      process.execPath,
      [
        ...nodeFlags,
        launcher,
        mode,
        "--base",
        baseRef,
        "--head",
        revision,
        ...context.flatMap((filename) => ["--context", filename]),
        ...baseSkills.flatMap((filename) => ["--base-skill", filename]),
        ...(previous ? ["--previous", previous] : []),
        ...extraArgs,
      ],
      {
        cwd: repo,
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${pathPrefix}${bin}:${process.env.PATH}`,
          GH_TOKEN: "fixture-token",
          CODEX_HOME: codexHome,
          CODEX_API_KEY: apiKey,
          ANTHROPIC_API_KEY: "",
          OPENCODE_API_KEY: "",
          ...env,
        },
      },
    );
  }

  return {
    git,
    repo,
    root,
    codexHome,
    base,
    head,
    commit,
    run,
    invocation: () => JSON.parse(readFileSync(join(bin, "invocation.json"), "utf8")),
    invoked: () => existsSync(join(bin, "invocation.json")),
    versionEnv: () => JSON.parse(readFileSync(join(bin, "version-env.json"), "utf8")),
    invocations: () =>
      readFileSync(join(bin, "invocations.jsonl"), "utf8")
        .trimEnd()
        .split("\n")
        .map((line) => JSON.parse(line)),
  };
}

test("review and scan use committed changes and separate base guidance", (t) => {
  const { repo, base, head, run, invocation } = fixture(t);
  writeFileSync(join(repo, "sample.js"), "UNCOMMITTED_FIXTURE\n");
  for (const [mode, rule] of [
    ["review", "BASE_REVIEW_RULE"],
    ["scan", "BASE_SCAN_RULE"],
  ]) {
    const result = run(mode);
    assert.equal(result.status, 0, result.stderr);
    const report = JSON.parse(result.stdout);
    assert.equal(report.mode, mode);
    assert.equal(report.base, base);
    assert.equal(report.head, head);
    assert.equal(report.mergeBase, base);
    assert.equal(report.verdict, "clean");
    const call = invocation();
    assertSelection(result, call, { ...modelDefaults[mode].openai, runner: "codex" });
    assert.deepEqual(report.coverage.changedPaths, ["sample.js"]);
    assert.match(call.input, new RegExp(rule));
    assert.match(call.input, /BASE_PUBLICATION_RULE/);
    if (mode === "review") assert.match(call.input, /BASE_CUSTOM_RULE/);
    else assert.doesNotMatch(call.input, /BASE_CUSTOM_RULE/);
    assert.match(call.input, /\+export const value = 2;/);
    assert.doesNotMatch(call.input, /UNCOMMITTED_FIXTURE/);
    assert.notEqual(call.cwd, repo);
    assert.equal(call.tokenPresent, false);
    assert.ok(call.args.includes("skills.include_instructions=false"));
    for (const flag of ["--ephemeral", "--ignore-user-config", "--ignore-rules", "--json"]) {
      assert.ok(call.args.includes(flag), flag);
    }
    for (const [flag, value] of [
      ["--sandbox", "read-only"],
      ["--web-search", "disabled"],
    ]) {
      assert.equal(call.args[call.args.indexOf(flag) + 1], value, flag);
    }
  }
});

test("help documents the model, effort and follow-up requirements", () => {
  const result = spawnSync(process.execPath, [script, "--help"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /--model <id>.*--effort <level>/);
  assert.match(result.stdout, /--runner <codex\|claude-code\|opencode>/);
  const { openai, anthropic, "opencode-go": go } = modelDefaults.review;
  assert.ok(result.stdout.includes(`${openai.model} and ${openai.effort}`));
  assert.ok(result.stdout.includes(`${anthropic.model} with ${anthropic.effort} effort`));
  assert.ok(result.stdout.includes(`${go.model} with ${go.effort ?? "the model's default"} effort`));
  assert.match(result.stdout, /Default runners: codex for review and codex for scan/);
  assert.match(result.stdout, /On OpenCode, --effort default uses the model's own effort/);
  assert.match(result.stdout, /previous report must match the selected runner, model and effort/);
});

test("the neutral launcher uses shared defaults and never falls back to credentials for another runner", (t) => {
  const { run, invocation, invoked, repo, git, commit, root } = fixture(t);
  writeFileSync(join(repo, ".github/gh-agent-kit.yml"), [
    "KIT_REVIEW_SKILLS: local-review",
    "KIT_REVIEW_PROVIDER: openai",
    "KIT_SECURITY_PROVIDER: opencode-go",
    "",
  ].join("\n"));
  git("add", ".github/gh-agent-kit.yml");
  git("commit", "-m", "Set hosted provider overrides");
  const baseRef = git("rev-parse", "HEAD");
  const revision = commit(3);
  const help = spawnSync(process.execPath, [neutralScript, "--help"], { encoding: "utf8" });
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /Usage: node review-local\.mjs.*<review\|scan>/);
  const reviewRunner = modelDefaults.review[defaultProvider].runner;
  const scanRunner = modelDefaults.scan[defaultProvider].runner;
  assert.ok(help.stdout.includes(`Default runners: ${reviewRunner} for review and ${scanRunner} for scan`));
  for (const mode of ["review", "scan"]) {
    const defaults = modelDefaults[mode][defaultProvider];
    const { key } = runnerFixtures[defaults.runner];
    const env = Object.fromEntries(
      Object.values(runnerFixtures)
        .filter((runner) => runner.key !== key)
        .map(({ key }) => [key, "alternate-fixture"]),
    );
    if (defaults.runner === "codex") env.CODEX_HOME = join(root, "missing-codex-home");
    const options = {
      launcher: neutralScript,
      baseRef,
      revision,
      env,
      response: { findings: [], dispositions: [], limits: [] },
    };
    const missing = run(mode, options);
    assert.equal(missing.status, 3, missing.stderr);
    assert.ok(missing.stderr.includes(key), missing.stderr);
    assert.equal(missing.stdout, "");
    assert.equal(invoked(), false);
    const result = run(mode, {
      ...options,
      env: { ...env, [key]: "selected-fixture" },
    });
    assert.equal(result.status, 0, result.stderr);
    assertSelection(result, invocation(), modelDefaults[mode][defaultProvider]);
  }
});

test("custom Claude review models on the neutral launcher use native effort unless overridden", (t) => {
  const { run, invocation, invoked, root } = fixture(t);
  const env = { ANTHROPIC_API_KEY: "fixture" };
  const customModel = "claude-sonnet-5";
  const previous = join(root, "review.json");
  const review = modelDefaults.review.anthropic;
  for (const [launcher, mode, model, effortFlag, effort] of [
    [neutralScript, "review", customModel, [], null],
    [neutralScript, "review", review.model, [], review.effort],
    [neutralScript, "review", customModel, ["--effort", "high"], "high"],
    [neutralScript, "scan", customModel, [], modelDefaults.scan.anthropic.effort],
    [script, "review", customModel, [], review.effort],
  ]) {
    const result = run(mode, {
      launcher,
      env,
      extraArgs: ["--runner", "claude-code", "--model", model, ...effortFlag],
    });
    assertSelection(result, invocation(), { runner: "claude-code", model, effort });
    if (launcher === neutralScript && mode === "review" && model === customModel && !effortFlag.length) {
      writeFileSync(previous, result.stdout);
    }
  }
  const mismatch = run("review", {
    env,
    extraArgs: ["--runner", "claude-code", "--model", customModel],
    previous,
  });
  assert.equal(mismatch.status, 3, mismatch.stderr);
  assert.match(mismatch.stderr, /previous report used a different model or effort/);
  assert.equal(invoked(), false);
});

test("the legacy script works alone under a different name and exchanges reports with the neutral launcher", (t) => {
  const { run, root, invocation, invoked } = fixture(t);
  const legacy = join(root, "copied-legacy.mjs");
  writeFileSync(legacy, readFileSync(script));
  const neutralDir = join(root, "neutral");
  mkdirSync(neutralDir);
  const neutral = join(neutralDir, "review-local.mjs");
  writeFileSync(neutral, readFileSync(neutralScript));
  writeFileSync(join(neutralDir, "codex-review-local.mjs"), readFileSync(script));
  const legacyLink = join(root, "linked-legacy.mjs");
  symlinkSync(legacy, legacyLink);
  const first = run("scan", { launcher: legacyLink, nodeFlags: ["--preserve-symlinks-main"] });
  assert.equal(first.status, 0, first.stderr);
  assert.equal(invocation().binary, "codex");
  assert.equal(Object.hasOwn(JSON.parse(first.stdout), "runner"), false);
  const previous = join(root, "previous.json");
  writeFileSync(previous, first.stdout);
  const differentRunner = modelDefaults.scan[defaultProvider].runner === "codex"
    ? ["--runner", "claude-code"]
    : [];
  const defaultRunner = run("scan", { launcher: neutral, previous, extraArgs: differentRunner });
  assert.equal(defaultRunner.status, 3, defaultRunner.stderr);
  assert.match(defaultRunner.stderr, /previous report used a different runner/);
  assert.equal(invoked(), false);
  const second = run("scan", { launcher: neutral, previous, extraArgs: ["--runner", "codex"] });
  assert.equal(second.status, 0, second.stderr);
  assertSelection(second, invocation(), { ...modelDefaults.scan.openai, runner: "codex" });
  assert.equal(JSON.parse(second.stdout).round, 2);
  writeFileSync(previous, second.stdout);
  const third = run("scan", { launcher: legacy, previous });
  assert.equal(third.status, 0, third.stderr);
  assert.equal(JSON.parse(third.stdout).round, 3);
});

test("custom OpenCode models use native effort unless overridden on either launcher", (t) => {
  const { run, invocation } = fixture(t);
  const runner = "opencode";
  const { key, overrideModel: model } = runnerFixtures[runner];
  for (const launcher of [script, neutralScript]) {
    for (const mode of ["review", "scan"]) {
      const result = run(mode, {
        launcher,
        env: { [key]: "fixture" },
        extraArgs: ["--runner", runner, "--model", model],
      });
      assertSelection(result, invocation(), { runner, model, effort: null });
    }
  }
});

test("older OpenCode reports with null effort cannot silently switch to the new variants", (t) => {
  const { run, invocation, invoked, root } = fixture(t);
  const previous = join(root, "previous.json");
  const options = {
    launcher: neutralScript,
    env: { OPENCODE_API_KEY: "fixture" },
    extraArgs: ["--runner", "opencode"],
  };
  for (const mode of ["review", "scan"]) {
    const first = run(mode, options);
    assertSelection(first, invocation(), modelDefaults[mode]["opencode-go"]);
    const legacyReport = { ...JSON.parse(first.stdout), effort: null };
    writeFileSync(previous, JSON.stringify(legacyReport));
    const mismatch = run(mode, { ...options, previous });
    assert.equal(mismatch.status, 3, mismatch.stderr);
    assert.match(mismatch.stderr, /previous report used a different model or effort/);
    assert.equal(invoked(), false);
    for (const launcher of [script, neutralScript]) {
      const resumed = run(mode, {
        ...options,
        launcher,
        previous,
        extraArgs: [...options.extraArgs, "--effort", "default"],
      });
      assertSelection(resumed, invocation(), { ...modelDefaults[mode]["opencode-go"], effort: null });
      assert.equal(JSON.parse(resumed.stdout).round, 2);
    }
  }
});

test("default effort is only accepted for OpenCode", (t) => {
  const { run, invoked } = fixture(t);
  for (const runner of ["claude-code", "codex"]) {
    const refused = run("review", { extraArgs: ["--runner", runner, "--effort", "default"] });
    assert.equal(refused.status, 3, refused.stderr);
    assert.match(refused.stderr, /invalid --effort level/);
    assert.equal(invoked(), false);
  }
});

test("legacy Codex review reports with xhigh effort can continue using that effort explicitly", (t) => {
  const { run, invocation, invoked, root } = fixture(t);
  const previous = join(root, "review.json");
  const defaults = modelDefaults.review.openai;
  const earlier = run("review", { extraArgs: ["--effort", "xhigh"] });
  assertSelection(earlier, invocation(), { ...defaults, effort: "xhigh" });
  writeFileSync(previous, earlier.stdout);

  const mismatch = run("review", { previous });
  assert.equal(mismatch.status, 3, mismatch.stderr);
  assert.match(mismatch.stderr, /previous report used a different model or effort/);
  assert.equal(invoked(), false);

  const resumed = run("review", {
    launcher: neutralScript,
    previous,
    extraArgs: ["--runner", "codex", "--effort", "xhigh"],
  });
  assertSelection(resumed, invocation(), { ...defaults, effort: "xhigh" });
  assert.equal(JSON.parse(resumed.stdout).round, 2);
});

for (const provider of nativeProviders) {
  const { runner } = modelDefaults.review[provider];
  const { key, overrideModel } = runnerFixtures[runner];
  test(`${runner} reviews committed inputs with a private environment and scopes credentials`, (t) => {
    const { repo, run, invocation, versionEnv } = fixture(t);
    writeFileSync(join(repo, "sample.js"), "UNCOMMITTED_FIXTURE\n");
    const env = {
      ANTHROPIC_API_KEY: "anthropic-fixture",
      OPENCODE_API_KEY: "opencode-fixture",
      ANTHROPIC_AUTH_TOKEN: "ignored",
      ANTHROPIC_BASE_URL: "https://example.com",
      CLAUDE_CONFIG_DIR: "ignored",
      OPENCODE_CONFIG_CONTENT: "ignored",
      OPENCODE_SERVER: "ignored",
      OPENAI_API_KEY: "ignored",
      NODE_OPTIONS: "",
    };
    const options = { apiKey: "codex-fixture", env, extraArgs: ["--runner", runner] };
    for (const launcher of [neutralScript, script]) {
      const result = run("review", { ...options, launcher });
      assert.equal(result.status, 0, result.stderr);
      const call = invocation();
      assertSelection(result, call, modelDefaults.review[provider]);
      const { input, cwd, args, env: child } = call;
      assert.match(input, /BASE_REVIEW_RULE/);
      assert.match(input, /BASE_CUSTOM_RULE/);
      assert.match(input, /\+export const value = 2;/);
      assert.match(input, /Return only one JSON object matching this schema/);
      assert.doesNotMatch(input, /UNCOMMITTED_FIXTURE/);
      assert.notEqual(cwd, repo);
      assert.ok(cwd.startsWith(child.HOME + "/"));
      assert.equal(existsSync(cwd), false, "private scratch is removed after success");
      assert.equal(child.NODE_OPTIONS, undefined);
      assert.equal(child.CODEX_API_KEY, undefined);
      assert.equal(child.OPENAI_API_KEY, undefined);
      assert.equal(child.GH_TOKEN, undefined);
      assert.equal(child.ANTHROPIC_AUTH_TOKEN, undefined);
      assert.equal(child.ANTHROPIC_BASE_URL, undefined);
      assert.equal(child.OPENCODE_API_KEY, undefined);
      assert.equal(child.OPENCODE_SERVER, undefined);
      for (const name of ["ANTHROPIC_API_KEY", "OPENCODE_API_KEY", "AGENT_KIT_OPENCODE_API_KEY"]) {
        assert.ok(!versionEnv().includes(name));
      }
      assert.ok(args.every((arg) => !arg.includes("export const")));
      if (runner === "claude-code") {
        assert.equal(child.ANTHROPIC_API_KEY, env[key]);
        assert.ok(child.CLAUDE_CONFIG_DIR.startsWith(child.HOME + "/"));
        assert.equal(child.AGENT_KIT_OPENCODE_API_KEY, undefined);
        assert.equal(child.OPENCODE_CONFIG_CONTENT, undefined);
        for (const flag of [
          "--bare",
          "--restricted",
          "--strict-mcp-config",
          "--no-session-persistence",
        ]) {
          assert.ok(args.includes(flag));
        }
        assert.equal(args[args.indexOf("--tools") + 1], "");
        assert.equal(args[args.indexOf("--disallowedTools") + 1], "*");
        assert.equal(args[args.indexOf("--mcp-config") + 1], '{"mcpServers":{}}');
      } else {
        assert.equal(child.AGENT_KIT_OPENCODE_API_KEY, env[key]);
        assert.equal(child.ANTHROPIC_API_KEY, undefined);
        assert.equal(child.CLAUDE_CONFIG_DIR, undefined);
        assert.equal(child.OPENCODE_DISABLE_PROJECT_CONFIG, "1");
        assert.equal(child.OPENCODE_DISABLE_CLAUDE_CODE, "1");
        assert.ok(child.XDG_DATA_HOME.startsWith(child.HOME + "/"));
        assert.ok(args.includes("--standalone"));
        const config = JSON.parse(child.OPENCODE_CONFIG_CONTENT);
        assert.deepEqual(config.enabled_providers, ["opencode-go"]);
        assert.deepEqual(config.plugins, []);
        assert.deepEqual(config.permissions, [{ action: "*", resource: "*", effect: "deny" }]);
        assert.equal(
          config.providers["opencode-go"].settings.apiKey,
          "{env:AGENT_KIT_OPENCODE_API_KEY}",
        );
      }
    }

    const override = run("review", {
      ...options,
      extraArgs: [...options.extraArgs, "--model", overrideModel, "--effort", "high"],
    });
    assert.equal(override.status, 0, override.stderr);
    assert.equal(JSON.parse(override.stdout).model, overrideModel);
    assert.equal(JSON.parse(override.stdout).effort, "high");
    const newArgs = invocation().args;
    assert.equal(
      newArgs[newArgs.indexOf("--model") + 1],
      runner === "claude-code" ? overrideModel : `opencode-go/${overrideModel}#high`,
    );
    if (runner === "claude-code") assert.equal(newArgs[newArgs.indexOf("--effort") + 1], "high");
  });

  test(`${runner} reports findings and binds follow-ups to the same selection`, (t) => {
    const { root, head, commit, run, invoked } = fixture(t);
    const options = { env: { [key]: "fixture" }, extraArgs: ["--runner", runner] };
    const finding = {
      previousId: null,
      path: "sample.js",
      line: 1,
      severity: "high",
      title: "Fixture finding",
      description: "Fixture evidence.",
    };
    const first = run("review", {
      ...options,
      response: { findings: [finding], dispositions: [], limits: [] },
    });
    assert.equal(first.status, 2, first.stderr);
    const original = JSON.parse(first.stdout);
    const id = original.findings[0].id;
    const previous = join(root, "previous.json");
    writeFileSync(previous, first.stdout);
    const revision = commit(3);
    const next = run("review", { ...options, previous, revision, disposition: true });
    assert.equal(next.status, 0, next.stderr);
    const report = JSON.parse(next.stdout);
    assert.equal(report.head, revision);
    assert.equal(report.previousHead, head);
    assert.equal(report.round, 2);
    assert.equal(report.dispositions[0].id, id);
    const mismatched = run("review", { previous, revision });
    assert.equal(mismatched.status, 3, mismatched.stderr);
    assert.match(mismatched.stderr, /previous report used a different runner/);
    assert.equal(invoked(), false);
    for (const extra of [
      ["--model", overrideModel],
      ["--effort", "max"],
    ]) {
      const changed = run("review", {
        ...options,
        previous,
        revision,
        extraArgs: [...options.extraArgs, ...extra],
      });
      assert.equal(changed.status, 3, changed.stderr);
      assert.match(changed.stderr, /previous report used a different model or effort/);
      assert.equal(invoked(), false);
    }
  });

  test(`${runner} refuses missing credentials, version mismatches, invalid options and tool use`, (t) => {
    const { run, invoked, invocation } = fixture(t);
    const extraArgs = ["--runner", runner];
    const env = { [key]: "fixture" };
    const missing = run("review", { extraArgs, apiKey: "codex-fixture" });
    assert.equal(missing.status, 3, missing.stderr);
    assert.match(missing.stderr, new RegExp(`supply ${key}`));
    assert.equal(invoked(), false);
    const mismatch = run("review", { extraArgs, env, version: "0.0.0 RAW_VERSION_DIAGNOSTIC" });
    assert.equal(mismatch.status, 3, mismatch.stderr);
    assert.match(mismatch.stderr, /use the pinned/);
    assert.doesNotMatch(mismatch.stderr, /RAW_VERSION_DIAGNOSTIC/);
    assert.equal(invoked(), false);
    for (const invalid of [
      ["--model", runner === "claude-code" ? "non-anthropic-fixture" : "test-contributor"],
      ["--effort", "ultra"],
    ]) {
      const rejected = run("review", { extraArgs: [...extraArgs, ...invalid], env });
      assert.equal(rejected.status, 3, rejected.stderr);
      assert.equal(rejected.stdout, "");
      assert.equal(invoked(), false);
    }
    for (const scenario of [
      { tool: true },
      { malformed: true },
      { repeatStep: true },
      { truncate: true },
      ...(runner === "opencode" ? [{ repeatText: true }, { omitFinish: true }] : []),
      { response: { findings: [], dispositions: [], limits: [], surplus: true } },
      { diagnostic: { source: "jsonl", message: "Unauthorized RAW_MODEL_DIAGNOSTIC" } },
      { failure: true },
    ]) {
      const failed = run("review", { extraArgs, env, ...scenario });
      assert.equal(failed.status, 3, JSON.stringify(scenario));
      assert.equal(failed.stdout, "");
      assert.doesNotMatch(failed.stderr, /RAW_MODEL_DIAGNOSTIC|RAW_CLI_DIAGNOSTIC/);
      if (scenario.diagnostic) assert.match(failed.stderr, /authentication failed/);
      assert.equal(existsSync(invocation().cwd), false, "private scratch is removed after failure");
    }
    if (runner === "opencode") {
      const unavailable = run("review", {
        extraArgs: [...extraArgs, "--effort", "max"],
        env,
        diagnostic: { source: "jsonl", message: "Variant unavailable for RAW_MODEL_DIAGNOSTIC" },
      });
      assert.equal(unavailable.status, 3, unavailable.stderr);
      assert.match(unavailable.stderr, /rejected the effort variant/);
      assert.doesNotMatch(unavailable.stderr, /RAW_MODEL_DIAGNOSTIC/);
    }
  });
}

test("OpenCode accepts recovered retries in the same review step without reporting their diagnostics", (t) => {
  const { run } = fixture(t);
  const options = { extraArgs: ["--runner", "opencode"], env: { OPENCODE_API_KEY: "fixture" } };
  for (const retries of [
    [{ position: "before" }],
    [{ position: "started" }],
    [{ position: "before" }, { position: "started", fields: { attempt: 2 } }],
  ]) {
    const result = run("review", { ...options, retries });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).verdict, "clean");
    assert.doesNotMatch(result.stdout + result.stderr, /RAW_RETRY_DIAGNOSTIC/);
  }

  for (const failure of [
    { retries: [{ position: "started", fields: { messageID: "other" } }] },
    { retries: [{ position: "started", fields: { sessionID: "other" } }] },
    { retries: [{ position: "started", fields: { error: "RAW_RETRY_DIAGNOSTIC" } }] },
    { retries: [{ position: "started", fields: { attempt: 0 } }] },
    { retries: [{ position: "started", fields: { nextRetryAt: null } }] },
    { retries: [{ position: "text" }] },
    { retries: [{ position: "finished" }] },
    { retries: [{ position: "started" }], omitFinish: true },
    {
      retries: [{ position: "started" }],
      diagnostic: { source: "jsonl", message: "RAW_FINAL_ERROR" },
    },
  ]) {
    const result = run("review", { ...options, ...failure });
    assert.equal(result.status, 3, JSON.stringify(failure));
    assert.equal(result.stdout, "");
    assert.doesNotMatch(result.stderr, /RAW_RETRY_DIAGNOSTIC|RAW_FINAL_ERROR/);
  }
});

test("OpenCode accepts a fresh assistant only immediately after a valid retry", (t) => {
  const { run } = fixture(t);
  const options = {
    extraArgs: ["--runner", "opencode"],
    env: { OPENCODE_API_KEY: "fixture" },
    retries: [{ position: "text" }],
  };
  const event = (type, fields) => ({
    type: type.replace("-", "_"),
    timestamp: 2004,
    sessionID: "fixture",
    part: { id: "fresh-" + type, sessionID: "fixture", messageID: "fresh", type, ...fields },
  });
  const start = event("step-start");
  const answer = event("text");
  const finish = event("step-finish", { reason: "stop" });
  const retryFresh = {
    type: "retry",
    timestamp: 2004,
    sessionID: "fixture",
    messageID: "fresh",
    attempt: 2,
    nextRetryAt: 4004,
    error: { type: "provider.transport", message: "RAW_RETRY_DIAGNOSTIC" },
  };
  const complete = [start, answer, finish];

  // The CLI hides reasoning, though reasoning alone makes a retry use a new assistant.
  const recovered = run("review", {
    ...options,
    reasoningOnly: true,
    retries: [{ position: "started" }],
    restart: complete,
  });
  assert.equal(recovered.status, 0, recovered.stderr);
  assert.equal(JSON.parse(recovered.stdout).verdict, "clean");
  for (const restart of [
    complete,
    [retryFresh, ...complete],
    [
      start,
      event("text", { text: "a second partial answer" }),
      retryFresh,
      event("step-start", { id: "third-start", messageID: "third" }),
      event("text", { id: "third-text", messageID: "third" }),
      event("step-finish", { id: "third-finish", messageID: "third", reason: "stop" }),
    ],
  ]) {
    const review = run("review", { ...options, restart });
    assert.equal(review.status, 0, review.stderr);
    assert.equal(JSON.parse(review.stdout).verdict, "clean");
    assert.doesNotMatch(review.stdout + review.stderr, /RAW_RETRY_DIAGNOSTIC|RAW_ABANDONED_ANSWER/);
  }

  for (const failure of [
    { retries: [], restart: complete },
    { retries: [{ position: "started" }], restart: complete },
    { reasoningOnly: true, retries: [], restart: complete },
    { tool: true, restart: complete },
    { restart: [] },
    { restart: [answer, finish] },
    { restart: [event("step-start", { messageID: "step" }), ...complete] },
    { restart: [start, event("text", { messageID: "step" }), answer, finish] },
    { restart: [start, event("text", { id: "result" }), finish] },
    { restart: [start, event("text", { sessionID: "other" }), finish] },
    { restart: [start, { ...answer, sessionID: "other" }, finish] },
    { restart: [start, { ...answer, timestamp: null }, finish] },
    { restart: [start, answer, event("text", { id: "" }), finish] },
    { restart: [start, answer, event("step-start", { messageID: "third" }), finish] },
    { restart: [start, answer] },
    { restart: [...complete, finish] },
    { restart: [...complete, retryFresh] },
    {
      restart: [
        start,
        { type: "error", sessionID: "fixture", error: { message: "RAW_FINAL_ERROR" } },
        answer,
        finish,
      ],
    },
    { restart: [{ ...retryFresh, attempt: 1 }, ...complete] },
  ]) {
    const review = run("review", { ...options, ...failure });
    assert.equal(review.status, 3, JSON.stringify(failure));
    assert.equal(review.stdout, "");
    assert.doesNotMatch(review.stderr, /RAW_RETRY_DIAGNOSTIC|RAW_ABANDONED_ANSWER|RAW_FINAL_ERROR/);
  }
});

test("explicit Codex selection accepts runnerless reports and preserves their format", (t) => {
  const { root, run, invocation } = fixture(t);
  const initial = run("review");
  assert.equal(initial.status, 0, initial.stderr);
  assert.equal(Object.hasOwn(JSON.parse(initial.stdout), "runner"), false);
  const previous = join(root, "previous.json");
  writeFileSync(previous, initial.stdout);
  const next = run("review", { launcher: neutralScript, previous, extraArgs: ["--runner", "codex"] });
  assert.equal(next.status, 0, next.stderr);
  assertSelection(next, invocation(), { ...modelDefaults.review.openai, runner: "codex" });
  assert.equal(Object.hasOwn(JSON.parse(next.stdout), "runner"), false);
  assert.equal(JSON.parse(next.stdout).round, 2);
});

test("a review can override either setting independently or both together", (t) => {
  const { run, invocation } = fixture(t);
  for (const [extraArgs, model, effort] of [
    [["--model", "a".repeat(100)], "a".repeat(100), modelDefaults.review.openai.effort],
    [["--effort", "low"], modelDefaults.review.openai.model, "low"],
    [["--model", "gpt-6.2_fixture", "--effort", "max"], "gpt-6.2_fixture", "max"],
  ]) {
    const result = run("review", { extraArgs });
    assert.equal(result.status, 0, result.stderr);
    const report = JSON.parse(result.stdout);
    assert.equal(report.model, model);
    assert.equal(report.effort, effort);
    const { args } = invocation();
    assert.equal(args[args.indexOf("--model") + 1], model);
    assert.equal(args[args.indexOf("--effort") + 1], effort);
  }
});

test("invalid model and effort arguments fail before calling Codex", (t) => {
  const { run, invocations } = fixture(t);
  for (const mode of ["review", "scan"]) {
    for (const extraArgs of [
      ["--model"],
      ["--model", ""],
      ["--model", "--help"],
      ["--model", "UPPERCASE"],
      ["--model", "prefix..suffix"],
      ["--model", "trailing-"],
      ["--model", "other/provider"],
      ["--model", "line\nbreak"],
      ["--model", "a".repeat(101)],
      ["--model", "one", "--model", "two"],
      ["--effort"],
      ["--effort", "unsupported"],
      ["--effort", "high", "--effort", "max"],
    ]) {
      const result = run(mode, { extraArgs });
      assert.equal(result.status, 3, result.stderr);
      assert.equal(result.stdout, "");
      assert.throws(invocations, { code: "ENOENT" });
    }
  }
});

test("follow-ups require the original model and effort for each mode", (t) => {
  const { root, run, invocations } = fixture(t);
  const extraArgs = ["--model", "fixture-model", "--effort", "medium"];
  const previous = join(root, "previous.json");
  for (const mode of ["review", "scan"]) {
    const first = run(mode, { extraArgs });
    assert.equal(first.status, 0, first.stderr);
    writeFileSync(previous, first.stdout);
    const matched = run(mode, { previous, extraArgs });
    assert.equal(matched.status, 0, matched.stderr);
    assert.equal(JSON.parse(matched.stdout).round, 2);
    for (const mismatched of [
      [],
      ["--model", "fixture-other", "--effort", "medium"],
      ["--model", "fixture-model", "--effort", "max"],
    ]) {
      const rejected = run(mode, { previous, extraArgs: mismatched });
      assert.equal(rejected.status, 3, rejected.stderr);
      assert.equal(rejected.stdout, "");
      assert.match(rejected.stderr, /previous report used a different model or effort/);
      assert.throws(invocations, { code: "ENOENT" });
    }
  }
});

test("shallow history fails before review even when the merge base is available", (t) => {
  const { repo, git, base, head, run, invocation } = fixture(t);
  git("switch", "--detach", base);
  writeFileSync(join(repo, "side.js"), "export const side = 1;\n");
  git("add", "side.js");
  git("commit", "-m", "Add side branch code");
  const omittedCommit = git("rev-parse", "HEAD");
  git("commit", "--allow-empty", "-m", "Advance side branch");
  const sideTip = git("rev-parse", "HEAD");
  git("switch", "--detach", head);
  git("merge", "--no-edit", sideTip);
  const revision = git("rev-parse", "HEAD");
  const range = `${head}..${revision}`;
  assert.ok(git("rev-list", range).split("\n").includes(omittedCommit));

  git("fetch", "--depth=2", ".", "HEAD");
  assert.equal(git("rev-parse", "--is-shallow-repository"), "true");
  assert.equal(git("merge-base", "--all", head, revision), head);
  assert.ok(!git("rev-list", range).split("\n").includes(omittedCommit));

  const result = run("review", { baseRef: head, revision, response: autoCoverage });
  assert.equal(result.status, 3, result.stderr);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /shallow repository.*fetch the full history or use a full checkout/i);
  assert.throws(invocation, { code: "ENOENT" });
});

test("findings use a separate exit and follow-up records the fixed ID", (t) => {
  const { repo, commit, run } = fixture(t);
  const first = run("review", {
    response: {
      reviewedPaths: ["sample.js"],
      findings: [
        {
          path: "sample.js",
          line: 1,
          severity: "high",
          title: "Fixture finding",
          description: "Fixture description",
          previousId: null,
        },
      ],
      dispositions: [],
      limits: [],
    },
  });
  assert.equal(first.status, 2, first.stderr);
  const report = JSON.parse(first.stdout);
  assert.equal(report.round, 1);
  assert.equal(report.verdict, "findings");
  const [{ id }] = report.findings;
  const previous = join(repo, "previous.json");
  writeFileSync(previous, first.stdout);
  const revision = commit(3);
  const second = run("review", {
    previous,
    revision,
    response: {
      reviewedPaths: ["sample.js"],
      findings: [],
      dispositions: [{ id, status: "fixed", reason: "Fixture disposition" }],
      limits: [],
    },
  });
  assert.equal(second.status, 0, second.stderr);
  const followUp = JSON.parse(second.stdout);
  assert.equal(followUp.round, 2);
  assert.equal(followUp.head, revision);
  assert.equal(followUp.previousHead, report.head);
  const movedBase = run("review", { previous, revision, baseRef: report.head });
  assert.equal(movedBase.status, 3);
  assert.match(movedBase.stderr, /different base or merge base/);
  assert.equal(followUp.dispositions[0].id, id);
});

test("Claude Code sandbox diagnostics name the trusted helper locations without raw output", (t) => {
  const { run } = fixture(t);
  const result = run("review", {
    launcher: neutralScript,
    extraArgs: ["--runner", "claude-code"],
    env: { ANTHROPIC_API_KEY: "fixture" },
    diagnostic: { source: "stderr", message: "bwrap is missing. RAW_SANDBOX_DIAGNOSTIC" },
  });
  assert.equal(result.status, 3, result.stderr);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /bubblewrap \(bwrap\) and socat/);
  assert.match(result.stderr, /the resolved Node directory, \/usr\/bin, \/bin, \/usr\/sbin or \/sbin/);
  assert.doesNotMatch(result.stderr, /RAW_SANDBOX_DIAGNOSTIC/);
});

test("incomplete results never emit a clean report or raw CLI diagnostics", (t) => {
  const { run } = fixture(t);
  for (const options of [
    { failure: true },
    { malformed: true },
    { tool: true },
    { baseRef: "--help" },
    { response: { reviewedPaths: [], findings: [], dispositions: [], limits: [] } },
    {
      response: {
        reviewedPaths: ["sample.js"],
        findings: [],
        dispositions: [],
        limits: [{ reason: "other", path: null }],
      },
    },
  ]) {
    const result = run("scan", options);
    assert.equal(result.status, 3, result.stderr);
    assert.equal(result.stdout, "");
    assert.doesNotMatch(result.stderr, /RAW_CLI_DIAGNOSTIC/);
  }
});

test("Git errors identify the failing operation without echoing its arguments", (t) => {
  const { run } = fixture(t);
  const unknown = "fixture-unknown-ref";
  const result = run("review", { baseRef: unknown });
  assert.equal(result.status, 3);
  assert.match(result.stderr, /git rev-parse did not complete/);
  assert.doesNotMatch(result.stderr, new RegExp(unknown));
});

test("additional review context comes only from explicitly named committed regular files", (t) => {
  const { repo, run, invocation } = fixture(t);
  writeFileSync(join(repo, "caller.js"), "UNCOMMITTED_CALLER\n");
  const result = run("review", { context: ["caller.js"] });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).coverage.contextPaths, ["caller.js"]);
  const { input } = invocation();
  assert.doesNotMatch(input, /\$private-skill/);
  const evidence = JSON.parse(input.split("\n\n").at(-1));
  assert.match(evidence.context[0].content, /COMMITTED_CALLER \$private-skill/);
  assert.doesNotMatch(invocation().input, /UNCOMMITTED_CALLER/);
  for (const context of [["../caller.js"], ["missing.js"], [".github"]]) {
    assert.equal(run("review", { context }).status, 3);
  }
});

test("checkout-owned executable paths and symlinks cannot select the tools", (t) => {
  const { root, repo, run } = fixture(t);
  const inside = join(repo, "bin");
  const outside = join(root, "links");
  mkdirSync(inside);
  mkdirSync(outside);
  for (const name of ["git", "codex"]) {
    writeFileSync(join(inside, name), "#!/bin/sh\nexit 77\n", { mode: 0o755 });
    symlinkSync(join(inside, name), join(outside, name));
  }
  const caseAlias = join(root, "REPO", "bin");
  const result = run("review", { pathPrefix: `bin:${caseAlias}:${inside}:${outside}:` });
  assert.equal(result.status, 0, result.stderr);
});

test("global instructions are refused and API-key mode uses an empty Codex home", (t) => {
  const { codexHome, run, invocation } = fixture(t);
  writeFileSync(join(codexHome, "AGENTS.override.md"), "UNRELATED_INSTRUCTIONS\n");
  const result = run("scan");
  assert.equal(result.status, 3);
  assert.match(result.stderr, /global instructions/);
  const keyMode = run("scan", { apiKey: "fixture-key" });
  assert.equal(keyMode.status, 0, keyMode.stderr);
  assert.notEqual(invocation().codexHome, codexHome);
  assert.equal(invocation().apiKeyPresent, true);
  assert.doesNotMatch(invocation().input, /UNRELATED_INSTRUCTIONS/);
});

test("an exact base guidance path cannot load a directory's contents", (t) => {
  const { run } = fixture(t, { scanRuleDirectory: true });
  const result = run("scan");
  assert.equal(result.status, 3);
  assert.match(result.stderr, /base guidance is not a regular file/);
  assert.equal(result.stdout, "");
});

test("review covers message-only changes and can report a finding on a commit", (t) => {
  const { head, commit, run, invocation } = fixture(t);
  const revision = commit(3, "Temporary addition");
  const reverted = commit(2, "Restore sample\n\nFixture-Trailer: COMMITTED_MESSAGE");
  const response = {
    reviewedPaths: [],
    findings: [
      {
        commit: reverted,
        path: null,
        line: null,
        severity: "low",
        title: "Fixture message finding",
        description: "Fixture evidence.",
        previousId: null,
      },
    ],
    dispositions: [],
    limits: [],
  };
  const result = run("review", { baseRef: head, revision: reverted, response });
  assert.equal(result.status, 2, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.deepEqual(report.coverage.reviewedCommits, [reverted, revision]);
  assert.equal(report.findings[0].commit, reverted);
  assert.match(invocation().input, /Fixture-Trailer: COMMITTED_MESSAGE/);
  const incomplete = run("review", {
    baseRef: head,
    revision: reverted,
    response: { ...response, reviewedCommits: [] },
  });
  assert.equal(incomplete.status, 3);
  assert.match(incomplete.stderr, /every commit message/);
});

test("missing context diagnostics are bounded and shown as plain text", (t) => {
  const { run } = fixture(t);
  const response = {
    reviewedPaths: [],
    findings: [],
    dispositions: [],
    limits: [{ reason: "caller", path: "caller.js" }],
  };
  let result = run("review", { response });
  assert.equal(result.status, 3);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /caller\.js/);
  response.limits = [{ reason: "configuration", path: "not-present.yml" }];
  result = run("review", { response });
  assert.equal(result.status, 3);
  assert.match(result.stderr, /Missing configuration/);
  assert.doesNotMatch(result.stderr, /not-present/);
  response.limits = [{ reason: "caller", path: "Unsafe \u001b[2J" }];
  result = run("review", { response });
  assert.equal(result.status, 3);
  assert.doesNotMatch(result.stderr, /Unsafe|\u001b/);
});

const autoCoverage = { findings: [], dispositions: [], limits: [] };

function evidence(input) {
  return JSON.parse(input.split("\n\n").at(-1));
}

test("review and scan excerpt oversized committed context without changing the diff", (t) => {
  const { repo, root, git, commit, run, invocation, invocations } = fixture(t);
  const filename = "support:fixture.js";
  const padding = `// ${"x".repeat(97)}\n`.repeat(2_400);
  const content = "// COMMITTED_FIRST\n// COMMITTED_SECOND\n";
  writeFileSync(
    join(repo, filename),
    padding + "// OMITTED_BEFORE\n" + content + "// OMITTED_AFTER\n",
  );
  git("add", "--", filename);
  git("commit", "-m", "Add oversized supporting file");
  const baseRef = git("rev-parse", "HEAD");
  const revision = commit(3);
  writeFileSync(join(repo, filename), "// UNCOMMITTED_CONTEXT\n");

  const options = { baseRef, revision, launcher: neutralScript, extraArgs: ["--runner", "codex"] };
  const fullContext = run("scan", { ...options, context: [filename] });
  assert.equal(fullContext.status, 3);
  assert.match(fullContext.stderr, /committed context exceed.*prompt limit/);
  const baseline = run("review", options);
  assert.equal(baseline.status, 0, baseline.stderr);
  const patch = evidence(invocation().input).patch;
  const previous = join(root, "previous.json");
  const legacy = JSON.parse(baseline.stdout);
  assert.equal(Object.hasOwn(legacy.coverage, "contextRanges"), false);
  writeFileSync(previous, JSON.stringify(legacy));

  const range = { path: filename, start: 2_402, end: 2_403, totalLines: 2_404 };
  const withContext = {
    ...options,
    context: ["caller.js"],
    extraArgs: [...options.extraArgs, "--context-lines", `${filename}:${range.start}-${range.end}`],
  };
  for (const mode of ["review", "scan"]) {
    const result = run(mode, mode === "review" ? { ...withContext, previous } : withContext);
    assert.equal(result.status, 0, result.stderr);
    const { coverage, round } = JSON.parse(result.stdout);
    assert.equal(round, mode === "review" ? 2 : 1);
    assert.deepEqual(coverage.contextPaths, ["caller.js", filename]);
    assert.deepEqual(coverage.contextRanges, [range]);
    const { input } = invocation();
    assert.doesNotMatch(input, /OMITTED_BEFORE|OMITTED_AFTER|UNCOMMITTED_CONTEXT/);
    const supplied = evidence(input);
    assert.equal(supplied.patch, patch);
    assert.equal(supplied.context.length, 2);
    assert.match(
      supplied.context.find(({ path }) => path === "caller.js").content,
      /COMMITTED_CALLER/,
    );
    assert.deepEqual(
      supplied.context.find(({ path }) => path === filename),
      { ...range, content },
    );
    if (mode === "scan") writeFileSync(previous, result.stdout);
  }
  const repeated = run("scan", { ...withContext, previous });
  assert.equal(repeated.status, 0, repeated.stderr);
  const report = JSON.parse(repeated.stdout);
  assert.equal(report.round, 2);
  assert.deepEqual(report.coverage.contextRanges, [range]);

  report.coverage.contextRanges[0].totalLines = range.end - 1;
  writeFileSync(previous, JSON.stringify(report));
  const rejected = run("scan", { ...withContext, previous });
  assert.equal(rejected.status, 3);
  assert.equal(rejected.stdout, "");
  assert.match(rejected.stderr, /previous report/);

  const incomplete = run("review", {
    ...withContext,
    response: { ...autoCoverage, limits: [{ reason: "caller", path: filename }] },
  });
  assert.equal(incomplete.status, 3);
  assert.equal(incomplete.stdout, "");
  assert.match(incomplete.stderr, /incomplete coverage.*support:fixture\.js/);

  const failedScan = run("scan", {
    ...withContext,
    response: candidateResponse(),
    verify: [
      { index: 0, verdict: "incomplete", reason: "The excerpt omits required caller code." },
    ],
  });
  assert.equal(failedScan.status, 3);
  assert.equal(failedScan.stdout, "");
  assert.match(failedScan.stderr, /scan verification lacked evidence/);
  const calls = invocations();
  assert.equal(calls.length, 2);
  const [scan, verifier] = calls.map(({ input }) => evidence(input));
  assert.deepEqual(verifier.context, scan.context);
  assert.deepEqual(
    verifier.context.find(({ path }) => path === filename),
    { ...range, content },
  );
  assert.equal(verifier.candidates[0].title, candidate.title);
  assert.match(
    calls[1].input,
    /inclusive, one-based lines\. Omitted lines are outside those bounds/,
  );
  assert.match(calls[1].input, /Use incomplete when omitted context/);
  assert.doesNotMatch(calls[1].input, /OMITTED_BEFORE|OMITTED_AFTER|UNCOMMITTED_CONTEXT/);
});

test("line-range context budgets selected text and rejects invalid selections", (t) => {
  const { repo, git, commit, run, invocation, invoked } = fixture(t);
  git("config", "core.autocrlf", "false");
  const invalidLineEndings = {
    "bare-cr.txt": "\r",
    "line-separator.txt": "\u2028",
    "paragraph-separator.txt": "\u2029",
  };
  for (const [filename, separator] of Object.entries(invalidLineEndings)) {
    writeFileSync(join(repo, filename), `valid line\nomitted line${separator}unexpected line\n`);
  }
  const largeLine = "x".repeat(145 * 1024) + "\n";
  const selected = ["second.txt", "first.txt"].map((path) => ({
    path,
    start: 2,
    end: 2,
    totalLines: 2,
    content: `small second line from ${path}\n`,
  }));
  for (const { path, content } of selected) {
    writeFileSync(join(repo, path), largeLine + content);
  }
  writeFileSync(join(repo, "huge.txt"), largeLine.repeat(2));
  writeFileSync(join(repo, "binary.txt"), Buffer.from("text line\n\0binary line\n"));
  symlinkSync("caller.js", join(repo, "link.txt"));
  git(
    "add",
    "--",
    "first.txt",
    "second.txt",
    "huge.txt",
    "binary.txt",
    "link.txt",
    ...Object.keys(invalidLineEndings),
  );
  git("commit", "-m", "Add context fixtures");
  const baseRef = git("rev-parse", "HEAD");
  const revision = commit(3);

  const blobBytes = selected.reduce(
    (sum, { path }) => sum + readFileSync(join(repo, path)).length,
    0,
  );
  assert.ok(blobBytes > 256 * 1024);
  const budgeted = run("review", {
    baseRef,
    revision,
    extraArgs: selected.flatMap(({ path }) => ["--context-lines", `${path}:2-2`]),
  });
  assert.equal(budgeted.status, 0, budgeted.stderr);
  assert.deepEqual(evidence(invocation().input).context, selected);
  assert.deepEqual(
    JSON.parse(budgeted.stdout).coverage.contextPaths,
    selected.map(({ path }) => path),
  );

  const cases = [
    { ranges: ["caller.js"], diagnostic: /requires <path>:<start>-<end>/ },
    { ranges: ["caller.js:0-1"], diagnostic: /requires <path>:<start>-<end>/ },
    { ranges: ["caller.js:01-1"], diagnostic: /requires <path>:<start>-<end>/ },
    { ranges: ["caller.js:2-1"], diagnostic: /ordered range of positive line numbers/ },
    // A trailing newline does not add another line.
    { ranges: ["caller.js:1-2"], diagnostic: /range exceeds the file's line count/ },
    { ranges: ["caller.js:1-9007199254740992"], diagnostic: /positive line numbers/ },
    { ranges: ["./caller.js:1-1"], diagnostic: /repository-relative file path/ },
    { ranges: ["first.txt:1-1", "first.txt:2-2"], diagnostic: /duplicate context/ },
    { ranges: ["caller.js:1-1"], context: ["caller.js"], diagnostic: /duplicate context/ },
    { ranges: ["link.txt:1-1"], diagnostic: /regular file/ },
    // Reject nontext even when it falls outside the range.
    { ranges: ["binary.txt:1-1"], diagnostic: /plain text/ },
    ...Object.keys(invalidLineEndings).map((filename) => ({
      ranges: [`${filename}:1-1`],
      diagnostic: /requires LF or CRLF line endings/,
    })),
    { ranges: ["huge.txt:2-2"], diagnostic: /git cat-file.*local limits/ },
    { ranges: ["first.txt:1-1", "second.txt:1-1"], diagnostic: /context exceeds the input limit/ },
    {
      ranges: Array.from({ length: 32 }, (_, i) => `file-${i}:1-1`),
      context: ["caller.js"],
      diagnostic: /too many/i,
    },
  ];
  for (const { ranges, context, diagnostic } of cases) {
    const result = run("review", {
      baseRef,
      revision,
      context,
      extraArgs: ranges.flatMap((range) => ["--context-lines", range]),
    });
    const description = JSON.stringify({ ranges, context });
    assert.equal(result.status, 3, description);
    assert.equal(result.stdout, "", description);
    assert.match(result.stderr, diagnostic, description);
    assert.equal(invoked(), false, description);
  }
});

test("large committed changes partition by complete file patch and require supplemental review", (t) => {
  const { repo, git, run, invocations } = fixture(t);
  const names = ["first.js", "second.js", "third.js"];
  for (const name of names) writeFileSync(join(repo, name), ("// " + name + "\n").repeat(12_000));
  git("add", ".");
  git("commit", "-m", "Add three reviewable files");
  const revision = git("rev-parse", "HEAD");

  const result = run("review", { revision, response: autoCoverage });
  assert.equal(result.status, 4, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.head, revision);
  assert.equal(report.verdict, "partial");
  assert.equal(report.coverage.crossPartitionReviewRequired, true);
  assert.deepEqual(report.coverage.unreviewedPaths, []);
  assert.deepEqual(report.coverage.reviewedPaths, report.coverage.changedPaths);
  const calls = invocations();
  assert.ok(calls.length > 1);
  assert.deepEqual(
    calls.flatMap(({ input }) => evidence(input).changedPaths),
    report.coverage.changedPaths,
  );
  for (const { input } of calls) {
    assert.ok(Buffer.byteLength(input) <= 256 * 1024);
    for (const name of evidence(input).changedPaths.filter((name) => names.includes(name))) {
      assert.equal(
        evidence(input)
          .patch.split("\n")
          .filter((line) => line === "+// " + name).length,
        12_000,
      );
    }
  }
  const previous = join(repo, "previous.json");
  writeFileSync(previous, result.stdout);
  const repeated = run("review", { revision, previous, response: autoCoverage });
  assert.equal(repeated.status, 4, repeated.stderr);
  assert.equal(JSON.parse(repeated.stdout).round, 2);
  assert.equal(JSON.parse(repeated.stdout).coverage.crossPartitionReviewRequired, true);
});

test("unsupported files report exact reasons while supported files and commits still get reviewed", (t) => {
  const { repo, git, head, run, invocations } = fixture(t);
  writeFileSync(join(repo, "artifact.bin"), Buffer.from([0, 1, 2]));
  writeFileSync(join(repo, "huge.js"), ("// " + "a".repeat(50) + "\n").repeat(8_000));
  writeFileSync(join(repo, "nontext.js"), "// control \u001b content\n");
  git("add", ".");
  git("update-index", "--add", "--cacheinfo", "160000," + head + ",vendor");
  git("commit", "-m", "Add files the runner cannot review");
  const revision = git("rev-parse", "HEAD");

  const result = run("review", { revision, response: autoCoverage });
  assert.equal(result.status, 4, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.head, revision);
  assert.equal(report.verdict, "partial");
  assert.deepEqual(report.coverage.reviewedPaths, ["sample.js"]);
  assert.deepEqual(report.coverage.reviewedCommits, [revision, head]);
  assert.deepEqual(report.coverage.unreviewedPaths, [
    { path: "artifact.bin", reason: "binary" },
    { path: "huge.js", reason: "oversized" },
    { path: "nontext.js", reason: "unsupported_text" },
    { path: "vendor", reason: "submodule" },
  ]);
  assert.deepEqual(
    invocations().flatMap(({ input }) => evidence(input).changedPaths),
    ["sample.js"],
  );
});

test("follow-up accepts whitespace-only paths in committed coverage", (t) => {
  const { repo, git, run } = fixture(t);
  const textPath = " ";
  const binaryPath = "  ";
  writeFileSync(join(repo, textPath), "reviewable text\n");
  writeFileSync(join(repo, binaryPath), Buffer.from([0, 1, 2]));
  git("add", "--", textPath, binaryPath);
  git("commit", "-m", "Add whitespace-only filenames");

  const options = {
    revision: git("rev-parse", "HEAD"),
    context: [textPath],
    response: autoCoverage,
  };
  const first = run("review", options);
  assert.equal(first.status, 4, first.stderr);
  const report = JSON.parse(first.stdout);
  assert.deepEqual(report.coverage.changedPaths, [textPath, binaryPath, "sample.js"]);
  assert.deepEqual(report.coverage.reviewedPaths, [textPath, "sample.js"]);
  assert.deepEqual(report.coverage.contextPaths, [textPath]);
  assert.deepEqual(report.coverage.unreviewedPaths, [{ path: binaryPath, reason: "binary" }]);

  const previous = join(repo, "previous.json");
  writeFileSync(previous, first.stdout);
  const followUp = run("review", { ...options, previous });
  assert.equal(followUp.status, 4, followUp.stderr);
  const followUpReport = JSON.parse(followUp.stdout);
  assert.equal(followUpReport.round, 2);
  assert.deepEqual(followUpReport.coverage, report.coverage);
});

test("previous coverage rejects a traversal path even when its lists agree", (t) => {
  const { repo, run } = fixture(t);
  const first = run("review");
  assert.equal(first.status, 0, first.stderr);
  const forged = JSON.parse(first.stdout);
  const traversal = "dir/../sample.js";
  forged.coverage.changedPaths = [traversal];
  forged.coverage.reviewedPaths = [traversal];
  forged.coverage.partitions[0].paths = [traversal];
  const previous = join(repo, "previous.json");
  writeFileSync(previous, JSON.stringify(forged));

  const rejected = run("review", { previous });
  assert.equal(rejected.status, 3);
  assert.equal(rejected.stdout, "");
  assert.match(rejected.stderr, /previous report is not a completed report for this mode/);
});

test("partitioned follow-up keeps the previous ID on its changed path", (t) => {
  const { repo, git, run, invocations } = fixture(t);
  const first = run("review", {
    response: {
      reviewedPaths: ["sample.js"],
      dispositions: [],
      limits: [],
      findings: [
        {
          path: "sample.js",
          line: 1,
          severity: "medium",
          title: "Fixture finding",
          description: "Fixture evidence",
          previousId: null,
        },
      ],
    },
  });
  assert.equal(first.status, 2, first.stderr);
  const [{ id }] = JSON.parse(first.stdout).findings;
  const previous = join(repo, "previous.json");
  writeFileSync(previous, first.stdout);
  for (const name of ["a.txt", "b.txt"]) {
    writeFileSync(join(repo, name), (name + "\n").repeat(22_000));
  }
  git("add", "a.txt", "b.txt");
  git("commit", "-m", "Add separate large changes");
  const result = run("review", {
    revision: git("rev-parse", "HEAD"),
    previous,
    response: autoCoverage,
    disposition: true,
  });
  assert.equal(result.status, 4, result.stderr);
  const calls = invocations().map(({ input }) => evidence(input));
  assert.deepEqual(
    calls.flatMap(({ previousFindings }) => previousFindings.map(({ id }) => id)),
    [id],
  );
  assert.ok(
    calls
      .find(({ previousFindings }) => previousFindings.length)
      .changedPaths.includes("sample.js"),
  );
  assert.deepEqual(JSON.parse(result.stdout).dispositions, [
    { id, status: "fixed", reason: "Fixture disposition" },
  ]);
});

test("base Project specifics skill links and explicit skills load committed references", (t) => {
  const { repo, git, run, invocation } = fixture(t);
  mkdirSync(join(repo, "src"));
  mkdirSync(join(repo, ".agents/skills/publication-check/references"), { recursive: true });
  writeFileSync(
    join(repo, "src/AGENTS.md"),
    "## Project specifics\n\nRead [publication](../.agents/skills/publication-check/SKILL.md#review).\n",
  );
  writeFileSync(
    join(repo, ".agents/skills/publication-check/SKILL.md"),
    "BASE_PUBLICATION_SKILL\n",
  );
  writeFileSync(
    join(repo, ".agents/skills/publication-check/references/policy.md"),
    "BASE_PUBLICATION_REFERENCE\n",
  );
  const emptyReferences = [".gitkeep", "placeholder.md", "AGENTS.md", "SKILL.md"].map(
    (name) => ".agents/skills/publication-check/references/" + name,
  );
  for (const filename of emptyReferences) {
    writeFileSync(join(repo, filename), filename.endsWith(".gitkeep") ? "" : " \t\n");
  }
  writeFileSync(join(repo, "src/index.js"), "export const value = 1;\n");
  git("add", ".");
  git("commit", "-m", "Base with scoped guidance");
  const baseRef = git("rev-parse", "HEAD");
  writeFileSync(join(repo, "src/index.js"), "export const value = 2;\n");
  writeFileSync(
    join(repo, ".agents/skills/publication-check/SKILL.md"),
    "HEAD_PUBLICATION_SKILL\n",
  );
  git("add", ".");
  git("commit", "-m", "Change scoped code and review skill");
  const revision = git("rev-parse", "HEAD");
  const result = run("review", { baseRef, revision, response: autoCoverage });
  assert.equal(result.status, 0, result.stderr);
  const rules = evidence(invocation().input)
    .baseGuidance.map(({ text }) => text)
    .join("\n");
  assert.match(rules, /BASE_PUBLICATION_SKILL/);
  assert.match(rules, /BASE_PUBLICATION_REFERENCE/);
  assert.doesNotMatch(rules, /HEAD_PUBLICATION_SKILL/);
  assert.ok(
    evidence(invocation().input).baseGuidance.every(
      ({ filename }) => !emptyReferences.includes(filename),
    ),
  );

  const explicit = run("scan", {
    baseRef,
    revision,
    response: autoCoverage,
    baseSkills: [".agents/skills/local-review/SKILL.md"],
  });
  assert.equal(explicit.status, 0, explicit.stderr);
  assert.match(invocation().input, /BASE_CUSTOM_RULE/);
});

test("base skills load from the inline link forms used in repository guidance", (t) => {
  const { repo, git, run, invocation } = fixture(t);
  const names = ["policy", "publication", "scoped-policy"];
  for (const name of names) {
    mkdirSync(join(repo, ".agents/skills", name));
    writeFileSync(join(repo, ".agents/skills", name, "SKILL.md"), "Rules for " + name + "\n");
  }
  writeFileSync(
    join(repo, "AGENTS.md"),
    [
      "## Project specifics",
      "",
      "Follow [policy](.agents/skills/policy/SKILL.md).",
      "Read [publication](.agents/skills/publication/SKILL.md#review) first.",
      "",
    ].join("\n"),
  );
  mkdirSync(join(repo, "src"));
  writeFileSync(
    join(repo, "src/AGENTS.md"),
    "## Project specifics\n\nFollow [scoped policy](../.agents/skills/scoped-policy/SKILL.md).\n",
  );
  git("add", ".");
  git("commit", "-m", "Base with repository guidance link forms");
  const baseRef = git("rev-parse", "HEAD");
  writeFileSync(join(repo, "src/index.js"), "export const value = 1;\n");
  git("add", ".");
  git("commit", "-m", "Add scoped code");
  const result = run("review", {
    baseRef,
    revision: git("rev-parse", "HEAD"),
    response: autoCoverage,
  });
  assert.equal(result.status, 0, result.stderr);
  const files = evidence(invocation().input).baseGuidance.map(({ filename }) => filename);
  for (const name of names) assert.ok(files.includes(".agents/skills/" + name + "/SKILL.md"), name);
});

test("a required linked skill missing from the base makes coverage incomplete", (t) => {
  const { repo, git, run } = fixture(t);
  mkdirSync(join(repo, "src"));
  writeFileSync(
    join(repo, "src/AGENTS.md"),
    "## Project specifics\n\nFollow [publication](../.agents/skills/missing/SKILL.md).\n",
  );
  git("add", ".");
  git("commit", "-m", "Base with a missing rule");
  const baseRef = git("rev-parse", "HEAD");
  writeFileSync(join(repo, "src/index.js"), "export const value = 1;\n");
  git("add", ".");
  git("commit", "-m", "Add scoped code");
  const result = run("review", {
    baseRef,
    revision: git("rev-parse", "HEAD"),
    response: autoCoverage,
  });
  assert.equal(result.status, 3, result.stderr);
  assert.match(result.stderr, /required review skill is missing from the base/);
  assert.equal(result.stdout, "");
});

test("titled and reference-style base skill links load while Markdown code examples are ignored", (t) => {
  const { repo, git, run, invocation } = fixture(t);
  const names = [
    "inline-rules",
    "full-reference",
    "collapsed",
    "shortcut",
    "publication",
    "privacy",
    "plain-policy",
    "decorated-policy",
  ];
  for (const name of names) {
    mkdirSync(join(repo, ".agents/skills", name));
    writeFileSync(join(repo, ".agents/skills", name, "SKILL.md"), "Rules for " + name + "\n");
  }
  writeFileSync(
    join(repo, "AGENTS.md"),
    [
      "[`publication`]: .agents/skills/publication/SKILL.md",
      "",
      "## Project specifics",
      "",
      '[Inline](<.agents/skills/inline-rules/SKILL.md#rules> "Link title")',
      "[Full reference][Review   rules]",
      "[collapsed][]",
      "[shortcut]",
      "[`publication`][]",
      "[`privacy`][]",
      "[Plain policy][Policy]",
      "[Decorated policy][Policy `checks`]",
      "",
      "`[ignored](.agents/skills/ignored-inline/SKILL.md)`",
      "`[ignored reference][]`",
      "~~~md",
      "[ignored](.agents/skills/ignored-fence/SKILL.md)",
      "[shortcut]: .agents/skills/ignored-definition/SKILL.md",
      "~~~~",
      "",
      "## Other section",
      "",
      "[review rules]: .agents/skills/full-reference/SKILL.md 'Reference title'",
      "[collapsed]: <.agents/skills/collapsed/SKILL.md>",
      "[shortcut]: .agents/skills/shortcut/SKILL.md",
      "[`privacy`]: .agents/skills/privacy/SKILL.md",
      "[Policy]: .agents/skills/plain-policy/SKILL.md",
      "[Policy `checks`]: .agents/skills/decorated-policy/SKILL.md",
      "[ignored reference]: .agents/skills/ignored-reference/SKILL.md",
      "",
    ].join("\n"),
  );
  git("add", ".");
  git("commit", "-m", "Base with several skill link forms");
  const baseRef = git("rev-parse", "HEAD");
  const result = run("review", {
    baseRef,
    revision: git("commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", "Review commit message"),
    response: autoCoverage,
  });
  assert.equal(result.status, 0, result.stderr);
  const files = evidence(invocation().input).baseGuidance.map(({ filename }) => filename);
  for (const name of names) assert.ok(files.includes(".agents/skills/" + name + "/SKILL.md"), name);
  assert.ok(files.every((filename) => !filename.includes("/ignored-")));
});

test("soft-wrapped base skill links load only within a paragraph", (t) => {
  const { repo, git, run, invocation } = fixture(t);
  for (const name of ["wrapped", "numbered-continuation", "quoted-continuation", "space-single", "tab-single", "fragment-paragraph", "fragment-list", "blank-list-wrap", "tab-wrap", "hanging-wrap", "quoted-reference", "nested-reference", "after-open-bracket", "after-undefined-reference"]) {
    mkdirSync(join(repo, ".agents/skills", name));
    writeFileSync(join(repo, ".agents/skills", name, "SKILL.md"), "Rules for " + name + "\n");
  }
  writeFileSync(
    join(repo, "AGENTS.md"),
    [
      "## Project specifics",
      "",
      "Read [the rules for",
      "`local-review`",
      "changes](.agents/skills/wrapped/SKILL.md).",
      "",
      "[Across",
      "  ",
      "paragraphs](.agents/skills/missing/SKILL.md)",
      "",
      "[Across",
      "### Another heading",
      "sections](.agents/skills/missing-heading/SKILL.md)",
      "",
      "[Across",
      "- Another item](.agents/skills/missing-list/SKILL.md)",
      "",
      "[Across",
      "1. Another item](.agents/skills/missing-ordered-item/SKILL.md)",
      "",
      "1. [A label across",
      "2. sibling items](.agents/skills/missing-ordered-sibling/SKILL.md)",
      "",
      "1. Intro",
      "   preceding prose",
      "    [A continuation label across",
      "2. sibling items](.agents/skills/missing-ordered-continuation/SKILL.md)",
      "",
      "1. Intro for a lazy continuation",
      "[An example label crosses",
      "2. sibling items](.agents/skills/missing-ordered-lazy/SKILL.md)",
      "",
      "- Outer item",
      "  1. Inner item",
      "  [A lazy label crosses",
      "  2. sibling items](.agents/skills/missing-nested-ordered-lazy/SKILL.md)",
      "",
      "A paragraph outside the list.",
      "",
      "    [An indented code example",
      "    spans lines](.agents/skills/missing-indented-code/SKILL.md)",
      "",
      "-     [An indented code example within a list",
      "      spans lines](.agents/skills/missing-list-indented-code/SKILL.md)",
      "",
      "### [A heading with an unclosed label",
      "across prose](.agents/skills/missing-heading-opener/SKILL.md)",
      "",
      "- List item with single-line skill links",
      "  [Space indentation](.agents/skills/space-single/SKILL.md)",
      "",
      "  > Quoted prose inside the item.",
      "",
      "  [A link after the blank",
      "  line keeps its enclosing list](.agents/skills/blank-list-wrap/SKILL.md)",
      "\t[Tab indentation](.agents/skills/tab-single/SKILL.md)",
      "  [Fragment in a continuation](.agents/skills/fragment-list/SKILL.md#heading)",
      "  [A wrapped link",
      "\twith a tabbed continuation](.agents/skills/tab-wrap/SKILL.md)",
      "  [A wrapped label with deeper",
      "\t\thanging indentation](.agents/skills/hanging-wrap/SKILL.md)",
      "",
      "  First paragraph of a list item.",
      "",
      "\t\t[An indented example after a blank line",
      "\t\tcontinues in code](.agents/skills/missing-tab-code/SKILL.md)",
      "",
      "[Fragment in a paragraph](.agents/skills/fragment-paragraph/SKILL.md#heading)",
      "",
      "An unmatched [",
      "",
      "][A new link](.agents/skills/after-open-bracket/SKILL.md)",
      "",
      "Read [the bracketed",
      "prose][Actual rules](.agents/skills/after-undefined-reference/SKILL.md)",
      "",
      "> Read [the quoted",
      "> reference][]",
      "",
      "- > Read [the nested",
      "  > reference]",
      "",
      "[the quoted reference]: .agents/skills/quoted-reference/SKILL.md",
      "[the nested reference]: .agents/skills/nested-reference/SKILL.md",
      "",
      "[Across",
      "<!-- A standalone comment -->",
      "blocks](.agents/skills/missing-comment-break/SKILL.md)",
      "",
      "[Rules for",
      "2. prose cases](.agents/skills/numbered-continuation/SKILL.md)",
      "",
      "A paragraph before a new quote",
      "> 10. [Across",
      "> 11. sibling items](.agents/skills/missing-quoted-ordered-items/SKILL.md)",
      "",
      "[Across",
      "<div>",
      "an HTML block](.agents/skills/missing-html-break/SKILL.md)",
      "</div>",
      "",
      "- Outer item",
      "  - [A nested label crosses",
      "    <div>",
      "    a block](.agents/skills/missing-nested-html/SKILL.md)",
      "    </div>",
      "",
      "> Read [the rules",
      "> in this quote](.agents/skills/quoted-continuation/SKILL.md).",
      "",
      "[A destination across",
      "a paragraph](\n\n.agents/skills/missing-destination-break/SKILL.md)",
      "",
    ].join("\r\n"),
  );
  git("add", ".");
  git("commit", "-m", "Base with a soft-wrapped skill link");
  const baseRef = git("rev-parse", "HEAD");
  const result = run("review", {
    baseRef,
    revision: git("commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", "Review commit message"),
    response: autoCoverage,
  });
  assert.equal(result.status, 0, result.stderr);
  const files = evidence(invocation().input).baseGuidance.map(({ filename }) => filename);
  assert.ok(files.includes(".agents/skills/wrapped/SKILL.md"));
  assert.ok(files.includes(".agents/skills/numbered-continuation/SKILL.md"));
  assert.ok(files.includes(".agents/skills/quoted-continuation/SKILL.md"));
  assert.ok(files.includes(".agents/skills/space-single/SKILL.md"));
  assert.ok(files.includes(".agents/skills/tab-single/SKILL.md"));
  assert.ok(files.includes(".agents/skills/fragment-list/SKILL.md"));
  assert.ok(files.includes(".agents/skills/blank-list-wrap/SKILL.md"));
  assert.ok(files.includes(".agents/skills/fragment-paragraph/SKILL.md"));
  assert.ok(files.includes(".agents/skills/tab-wrap/SKILL.md"));
  assert.ok(files.includes(".agents/skills/hanging-wrap/SKILL.md"));
  assert.ok(files.includes(".agents/skills/quoted-reference/SKILL.md"));
  assert.ok(files.includes(".agents/skills/nested-reference/SKILL.md"));
  assert.ok(files.includes(".agents/skills/after-open-bracket/SKILL.md"));
  assert.ok(files.includes(".agents/skills/after-undefined-reference/SKILL.md"));
});

test("level-one and level-two headings end Project specifics", (t) => {
  const { repo, git, run, invocation } = fixture(t);
  const skill = ".agents/skills/current/SKILL.md";
  mkdirSync(join(repo, ".agents/skills/current"));
  writeFileSync(join(repo, skill), "Current rules\n");
  for (const boundary of [
    " # An ATX section\n",
    "  ## An ATX subsection\n",
    "A Setext section\nwith a continued title\n===\n",
    "`Code-only Setext heading`\n---\n",
    "[A link inside\nthe Setext title](.agents/skills/missing-title/SKILL.md)\n---\n",
  ]) {
    writeFileSync(
      join(repo, "AGENTS.md"),
      [
        "## Project specifics",
        "",
        "### Skill links",
        "",
        "[Current",
        "rules](" + skill + ")",
        "",
        boundary,
        "[Outside",
        "Project specifics](.agents/skills/missing-later/SKILL.md)",
        "",
      ].join("\n"),
    );
    git("add", ".");
    git("commit", "-m", "Base with a section boundary");
    const result = run("review", {
      baseRef: git("rev-parse", "HEAD"),
      revision: git("commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", "Review commit message"),
      response: autoCoverage,
    });
    assert.equal(result.status, 0, boundary + result.stderr);
    assert.ok(evidence(invocation().input).baseGuidance.some(({ filename }) => filename === skill));
  }
});

test("reference definitions and list headings preserve the rest of Project specifics", (t) => {
  const { repo, git, run, invocation } = fixture(t);
  const names = [
    "reference-rules",
    "list-rules",
    "after-html",
    "following-prose",
    "after-quoted-html",
    "outside-quote",
  ];
  for (const name of names) {
    mkdirSync(join(repo, ".agents/skills", name));
    writeFileSync(join(repo, ".agents/skills", name, "SKILL.md"), "Rules for " + name + "\n");
  }
  writeFileSync(
    join(repo, "AGENTS.md"),
    [
      "<div>",
      "- A literal list marker before the heading-like text",
      "## Project specifics",
      "</div>",
      "",
      "## Project specifics",
      "",
      "[Policy]: .agents/skills/reference-rules/SKILL.md",
      "---",
      "[Read the policy][Policy]",
      "",
      "- Item",
      "  ## Local heading",
      "  [Read the rules](.agents/skills/list-rules/SKILL.md)",
      "",
      "<div>",
      "- A literal list marker inside the HTML block",
      "## Heading-like text in HTML",
      "</div>",
      "",
      "[Rules after the HTML](.agents/skills/after-html/SKILL.md)",
      "",
      "The runner also accepts a one-line definition directly after prose.",
      "[After prose]: .agents/skills/following-prose/SKILL.md",
      "[Read the adjacent definition][After prose]",
      "",
      "[Do not join this",
      "[Boundary]: .agents/skills/following-prose/SKILL.md",
      "across the definition](.agents/skills/missing-across-definition/SKILL.md)",
      "",
      "> <div>",
      "> - A literal list marker",
      "> ~~~",
      "> </div>",
      ">",
      "> [Rules after the",
      "> quoted HTML](.agents/skills/after-quoted-html/SKILL.md)",
      "",
      "> <div>",
      "> ~~~",
      "> </div>",
      "[Rules after the quote](.agents/skills/outside-quote/SKILL.md)",
      "",
    ].join("\n"),
  );
  git("add", ".");
  git("commit", "-m", "Base with a separator and nested heading");
  const result = run("review", {
    baseRef: git("rev-parse", "HEAD"),
    revision: git("commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", "Review commit message"),
    response: autoCoverage,
  });
  assert.equal(result.status, 0, result.stderr);
  const files = evidence(invocation().input).baseGuidance.map(({ filename }) => filename);
  for (const name of names) assert.ok(files.includes(".agents/skills/" + name + "/SKILL.md"), name);
});

test("base skill discovery ignores comments and preserves surrounding Markdown", (t) => {
  const { repo, git, run, invocation } = fixture(t);
  for (const name of [
    "active",
    "policy",
    "ordered",
    "after-quote",
    "after-list",
    "after-attribute",
    "after-raw",
    "after-lazy",
    "after-nested-lazy",
    "after-quoted-fence",
    "after-list-fence",
    "after-indented-delimiter",
    "after-prose-backticks",
    "after-quoted-prose-backticks",
    "after-literal-tilde",
    "after-backtick-raw",
    "after-backtick-comment",
    "escaped-tag",
    "escaped-raw-tag",
    "after-literal-title",
    "after-escaped-label",
    "after-literal-definition",
    "after-code-label",
    "after-comment-label",
    "after-escaped-close",
    "even-wrapped-close",
    "after-opaque-comment",
    "after-short-comment",
    "after-short-dash-comment",
    "after-short-inline-comment",
    "after-short-dash-inline-comment",
    "after-literal-comment-end",
    "after-even-comment-escape",
    "after-code-run-width",
    "after-fence-run-width",
    "after-raw-close",
    "after-adjacent-fences",
    "after-quoted-adjacent-fences",
    "visible-definition",
    "after-fenced-comment",
    "after-opaque-raw",
    "after-quoted-opaque-raw",
    "after-quoted-opaque-fence",
    "after-thematic-break",
    "after-escaped-backtick",
    "after-escaped-tick-run",
    "after-empty-list",
  ]) {
    mkdirSync(join(repo, ".agents/skills", name));
    writeFileSync(join(repo, ".agents/skills", name, "SKILL.md"), "Rules for " + name + "\n");
  }
  writeFileSync(
    join(repo, "AGENTS.md"),
    [
      "<!--",
      "[policy]: .agents/skills/ignored-definition/SKILL.md",
      "-->",
      "## Project specifics",
      "",
      "Prose <!-- [Retired](.agents/skills/ignored-inline/SKILL.md) --> [Read the policy][policy]",
      "   <!-- [Indented](.agents/skills/ignored-indented/SKILL.md) -->",
      "",
      "[Invalid target](.agents/skills/ignored-comment-in-target/SKILL.md <!-- Invalid -->)",
      "",
      "<!--",
      "## Other section",
      "~~~",
      "[Retired again](.agents/skills/ignored-multiline/SKILL.md)",
      "-->",
      "",
      "The marker `<!--` is an example.",
      "",
      "~~~",
      "<!--",
      "[Fenced](.agents/skills/ignored-fence/SKILL.md)",
      "~~~",
      "",
      "[Current rules](.agents/skills/active/SKILL.md)",
      "",
      "1. Ordinary item text",
      "   preceding prose",
      "    An unmatched inline opener <!-- stays in this item",
      "2. [Current ordered rules](.agents/skills/ordered/SKILL.md)",
      "3. <!-- Another comment closes here -->",
      "",
      "> <!-- A quoted block comment",
      ">",
      "> [Retired](.agents/skills/ignored-quoted/SKILL.md)",
      "> -->",
      "",
      "> <!-- A quoted block comment with no closing marker in this quote",
      "> [Retired again](.agents/skills/ignored-unclosed-quote/SKILL.md)",
      "[Rules after the quote](.agents/skills/after-quote/SKILL.md)",
      "",
      "1. <!-- A list item block comment",
      "   ",
      "   [Retired in this list](.agents/skills/ignored-list-comment/SKILL.md)",
      "2. [Rules after the first item](.agents/skills/after-list/SKILL.md)",
      "",
      "- > <!-- A quote nested in a list item",
      "  >",
      "  > [Retired](.agents/skills/ignored-quoted-list/SKILL.md)",
      "  > -->",
      "",
      "<!-- A standalone comment",
      "--> [Invalid label opener",
      "continues here](.agents/skills/ignored-after-closer/SKILL.md)",
      "",
      '<span title="<!-- literal marker">text</span> [Active](.agents/skills/after-attribute/SKILL.md) <!-- Real comment -->',
      "",
      "> `An inline code example",
      "[Retired](.agents/skills/ignored-lazy-quote-code/SKILL.md)`",
      "",
      "- `A list code example",
      "[Retired](.agents/skills/ignored-lazy-list-code/SKILL.md)`",
      "",
      "1. Ordinary list item",
      "A lazy inline opener <!-- that cannot cross the sibling",
      "2. [Rules after the lazy opener](.agents/skills/after-lazy/SKILL.md)",
      "3. <!-- A separate comment -->",
      "",
      "- Outer item",
      "  1. Inner item",
      "  A lazy inline opener <!-- that cannot cross the nested sibling",
      "  2. [Rules after the nested opener](.agents/skills/after-nested-lazy/SKILL.md)",
      "  3. <!-- A separate nested comment -->",
      "",
      '<textarea naïve="example">',
      "<!-- A literal marker with no terminator",
      "[Retired](.agents/skills/ignored-raw-text/SKILL.md)",
      "</textarea>",
      "",
      "[Rules after raw text](.agents/skills/after-raw/SKILL.md)",
      "",
      "> ~~~markdown",
      "> <!-- An example comment opener",
      "> [Retired](.agents/skills/ignored-quoted-fence/SKILL.md)",
      "> ~~~",
      "> [Rules after the fence](.agents/skills/after-quoted-fence/SKILL.md)",
      "",
      "- ~~~markdown",
      "  <!-- Another example comment opener",
      "  [Retired](.agents/skills/ignored-list-fence/SKILL.md)",
      "  ~~~",
      "  [Rules after the list fence](.agents/skills/after-list-fence/SKILL.md)",
      "",
      "- An inline comment starts here <!--",
      "[Retired on a lazy line](.agents/skills/ignored-lazy-inline-comment/SKILL.md) -->",
      "",
      "~~~",
      "- An example that looks like a list",
      "    ~~~",
      "[Retired](.agents/skills/ignored-indented-closer/SKILL.md)",
      "~~~",
      "[Rules after the real closer](.agents/skills/after-indented-delimiter/SKILL.md)",
      "",
      "A prose ``` opener",
      "~~~",
      "```",
      "[Retired](.agents/skills/ignored-fence-after-prose/SKILL.md)",
      "~~~",
      "[Rules after the fence](.agents/skills/after-prose-backticks/SKILL.md)",
      "",
      "> A quoted prose ``` opener",
      "> ~~~",
      "> ```",
      "> [Retired](.agents/skills/ignored-quoted-fence-after-prose/SKILL.md)",
      "> ~~~",
      "> [Rules after the fence](.agents/skills/after-quoted-prose-backticks/SKILL.md)",
      "",
      "Literal " + "~".repeat(4096) + " [Rules](.agents/skills/after-literal-tilde/SKILL.md)",
      "",
      "An unmatched ` opener",
      "<!-- A comment with a literal `",
      "[Retired](.agents/skills/ignored-backtick-before-comment/SKILL.md)",
      "-->",
      "[Rules after the comment](.agents/skills/after-backtick-comment/SKILL.md)",
      "",
      "An unmatched ` opener",
      "<textarea>",
      "A literal `",
      "<!-- A literal comment opener",
      "</textarea>",
      "",
      "[Rules after the raw block](.agents/skills/after-backtick-raw/SKILL.md)",
      "",
      String.raw`\<span title="[Rules](.agents/skills/escaped-tag/SKILL.md)">`,
      String.raw`\<textarea title="[Rules](.agents/skills/escaped-raw-tag/SKILL.md)">`,
      String.raw`\\<span title="[Attribute](.agents/skills/ignored-even-backslashes/SKILL.md)">`,
      "",
      'Literal ](url "<!--") [Retired](.agents/skills/ignored-literal-title/SKILL.md) --> [Rules](.agents/skills/after-literal-title/SKILL.md)',
      String.raw`\[example](url "<!--") [Retired](.agents/skills/ignored-escaped-label/SKILL.md) --> [Rules](.agents/skills/after-escaped-label/SKILL.md)`,
      'Literal ]: url "<!--"',
      "[Retired](.agents/skills/ignored-literal-definition/SKILL.md)",
      "--> [Rules](.agents/skills/after-literal-definition/SKILL.md)",
      "",
      'Fake `[label` ](url "<!--") [Retired](.agents/skills/ignored-code-label/SKILL.md) --> [Rules](.agents/skills/after-code-label/SKILL.md)',
      'Before <!-- [label --> ](url "<!--") [Retired](.agents/skills/ignored-comment-label/SKILL.md) --> [Rules](.agents/skills/after-comment-label/SKILL.md)',
      String.raw`[label\](url "<!--") [Retired](.agents/skills/ignored-escaped-close/SKILL.md) --> [Rules](.agents/skills/after-escaped-close/SKILL.md)`,
      "",
      "<!--",
      "- A list marker inside a comment",
      "-->",
      "[Rules immediately",
      "after the comment](.agents/skills/after-opaque-comment/SKILL.md)",
      "",
      "<!-->",
      "[Rules after a short block](.agents/skills/after-short-comment/SKILL.md)",
      "",
      "<!--->",
      "[Rules after a short block](.agents/skills/after-short-dash-comment/SKILL.md)",
      "",
      "Text <!--> [Rules after a short inline comment](.agents/skills/after-short-inline-comment/SKILL.md) <!-- An actual comment -->",
      "",
      "Text <!---> [Rules after a short inline comment](.agents/skills/after-short-dash-inline-comment/SKILL.md) <!-- An actual comment -->",
      "",
      "<!--",
      "--!>",
      "[Retired](.agents/skills/ignored-nonliteral-comment-end/SKILL.md)",
      "-->",
      "[Rules after the literal end](.agents/skills/after-literal-comment-end/SKILL.md)",
      "",
      "Text \\\\<!-- [Retired](.agents/skills/ignored-even-comment-escape/SKILL.md) --> [Rules](.agents/skills/after-even-comment-escape/SKILL.md)",
      "",
      "An example `with two literal ticks `` [Retired](.agents/skills/ignored-code-run-width/SKILL.md)` [Rules](.agents/skills/after-code-run-width/SKILL.md)",
      "",
      "~~~~",
      "~~~",
      "[Retired](.agents/skills/ignored-fence-run-width/SKILL.md)",
      "~~~~~",
      "[Rules after the longer closer](.agents/skills/after-fence-run-width/SKILL.md)",
      "",
      "<TeXtArEa>",
      "</textareax>",
      "[Retired](.agents/skills/ignored-raw-close/SKILL.md)",
      "</tExTaReA >",
      "[Rules after raw text](.agents/skills/after-raw-close/SKILL.md)",
      "",
      "10.",
      "    ~~~",
      "    [A wrapped fenced",
      "    example](.agents/skills/ignored-empty-list-fence/SKILL.md)",
      "    ~~~",
      "",
      "[Rules after the list](.agents/skills/after-empty-list/SKILL.md)",
      "",
      "<textarea>",
      "- A list marker inside raw text",
      "</textarea>",
      "[Rules immediately",
      "after the raw block](.agents/skills/after-opaque-raw/SKILL.md)",
      "",
      "> <textarea>",
      "> - A list marker inside quoted raw text",
      "> </textarea>",
      "> [Rules immediately",
      "> after the quoted raw block](.agents/skills/after-quoted-opaque-raw/SKILL.md)",
      "",
      "> ~~~",
      "> - A list marker inside quoted code",
      "> ~~~",
      "> [Rules immediately",
      "> after the quoted fence](.agents/skills/after-quoted-opaque-fence/SKILL.md)",
      "",
      "<div>",
      "<!-- An opaque comment does not end the HTML block -->",
      "[A wrapped HTML",
      "example](.agents/skills/ignored-ordinary-html/SKILL.md)",
      "</div>",
      "",
      "> <div>",
      "> <!--",
      "> A multiline comment inside quoted HTML",
      "> -->",
      "> [A wrapped quoted HTML",
      "> example](.agents/skills/ignored-quoted-ordinary-html/SKILL.md)",
      "> </div>",
      "",
      "[An apparent wrapped label",
      "with an escaped close\\](.agents/skills/ignored-escaped-wrapped-label/SKILL.md)",
      "",
      "[A valid wrapped label",
      "with a literal slash\\\\](.agents/skills/even-wrapped-close/SKILL.md)",
      "",
      "Prose before a thematic break",
      "* * *",
      "[Rules directly",
      "after the break](.agents/skills/after-thematic-break/SKILL.md)",
      "",
      "Escaped \\` <!-- literal ` [Retired](.agents/skills/ignored-escaped-backtick/SKILL.md) --> [Rules](.agents/skills/after-escaped-backtick/SKILL.md)",
      "Escaped first tick \\```[Code](.agents/skills/ignored-escaped-tick-run/SKILL.md)`` [Rules](.agents/skills/after-escaped-tick-run/SKILL.md)",
      "",
      "~~~",
      "- A literal list marker",
      "  ~~~",
      "  <!-- A standalone comment after the fence",
      "[Retired](.agents/skills/ignored-comment-after-fence/SKILL.md)",
      "-->",
      "[Rules after the comment](.agents/skills/after-fenced-comment/SKILL.md)",
      "",
      "~~~",
      "<div>",
      "~~~",
      "~~~",
      "[Retired](.agents/skills/ignored-adjacent-fence/SKILL.md)",
      "~~~",
      "[Rules after the fences](.agents/skills/after-adjacent-fences/SKILL.md)",
      "",
      "<!--",
      "~~~",
      "-->",
      "~~~",
      "[Retired](.agents/skills/ignored-fence-after-literal-marker/SKILL.md)",
      "~~~",
      "",
      "> ~~~",
      "> <div>",
      "> ~~~",
      "> ~~~",
      "> [Retired](.agents/skills/ignored-quoted-adjacent-fence/SKILL.md)",
      "> ~~~",
      "> [Rules after the quoted fences](.agents/skills/after-quoted-adjacent-fences/SKILL.md)",
      "",
      "<div>",
      "[Real policy]: .agents/skills/ignored-html-definition/SKILL.md",
      "</div>",
      "",
      "[Read the wrapped",
      "policy][Real policy]",
      "",
      "<div>",
      "~~~",
      "[Retired](.agents/skills/ignored-fence-in-html/SKILL.md)",
      "~~~",
      "</div>",
      "",
      "[Real policy]: .agents/skills/visible-definition/SKILL.md",
      "",
      "## Other section",
      "",
      "<b>[policy]: .agents/skills/ignored-tag-prefix/SKILL.md",
      "[policy]: .agents/skills/ignored-trailing-comment/SKILL.md <!-- Invalid definition -->",
      "",
      "[policy]: .agents/skills/policy/SKILL.md",
      "",
    ].join("\n"),
  );
  git("add", ".");
  git("commit", "-m", "Base with inactive skill links in comments");
  const baseRef = git("rev-parse", "HEAD");
  const result = run("review", {
    baseRef,
    revision: git("commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", "Review commit message"),
    response: autoCoverage,
  });
  assert.equal(result.status, 0, result.stderr);
  const files = evidence(invocation().input).baseGuidance.map(({ filename }) => filename);
  assert.ok(files.includes(".agents/skills/active/SKILL.md"));
  assert.ok(files.includes(".agents/skills/policy/SKILL.md"));
  assert.ok(files.includes(".agents/skills/ordered/SKILL.md"));
  assert.ok(files.includes(".agents/skills/after-quote/SKILL.md"));
  assert.ok(files.includes(".agents/skills/after-list/SKILL.md"));
  assert.ok(files.includes(".agents/skills/after-attribute/SKILL.md"));
  assert.ok(files.includes(".agents/skills/after-raw/SKILL.md"));
  assert.ok(files.includes(".agents/skills/after-lazy/SKILL.md"));
  assert.ok(files.includes(".agents/skills/after-nested-lazy/SKILL.md"));
  assert.ok(files.includes(".agents/skills/after-quoted-fence/SKILL.md"));
  assert.ok(files.includes(".agents/skills/after-list-fence/SKILL.md"));
  assert.ok(files.includes(".agents/skills/after-indented-delimiter/SKILL.md"));
  assert.ok(files.includes(".agents/skills/after-prose-backticks/SKILL.md"));
  assert.ok(files.includes(".agents/skills/after-quoted-prose-backticks/SKILL.md"));
  assert.ok(files.includes(".agents/skills/after-literal-tilde/SKILL.md"));
  assert.ok(files.includes(".agents/skills/after-backtick-comment/SKILL.md"));
  assert.ok(files.includes(".agents/skills/after-backtick-raw/SKILL.md"));
  assert.ok(files.includes(".agents/skills/escaped-tag/SKILL.md"));
  assert.ok(files.includes(".agents/skills/escaped-raw-tag/SKILL.md"));
  assert.ok(files.includes(".agents/skills/after-literal-title/SKILL.md"));
  assert.ok(files.includes(".agents/skills/after-escaped-label/SKILL.md"));
  assert.ok(files.includes(".agents/skills/after-literal-definition/SKILL.md"));
  assert.ok(files.includes(".agents/skills/after-code-label/SKILL.md"));
  assert.ok(files.includes(".agents/skills/after-comment-label/SKILL.md"));
  assert.ok(files.includes(".agents/skills/after-escaped-close/SKILL.md"));
  assert.ok(files.includes(".agents/skills/even-wrapped-close/SKILL.md"));
  assert.ok(files.includes(".agents/skills/after-opaque-comment/SKILL.md"));
  assert.ok(files.includes(".agents/skills/after-short-comment/SKILL.md"));
  assert.ok(files.includes(".agents/skills/after-short-dash-comment/SKILL.md"));
  assert.ok(files.includes(".agents/skills/after-short-inline-comment/SKILL.md"));
  assert.ok(files.includes(".agents/skills/after-short-dash-inline-comment/SKILL.md"));
  assert.ok(files.includes(".agents/skills/after-literal-comment-end/SKILL.md"));
  assert.ok(files.includes(".agents/skills/after-even-comment-escape/SKILL.md"));
  assert.ok(files.includes(".agents/skills/after-code-run-width/SKILL.md"));
  assert.ok(files.includes(".agents/skills/after-fence-run-width/SKILL.md"));
  assert.ok(files.includes(".agents/skills/after-raw-close/SKILL.md"));
  assert.ok(files.includes(".agents/skills/after-adjacent-fences/SKILL.md"));
  assert.ok(files.includes(".agents/skills/after-quoted-adjacent-fences/SKILL.md"));
  assert.ok(files.includes(".agents/skills/visible-definition/SKILL.md"));
  assert.ok(files.includes(".agents/skills/after-fenced-comment/SKILL.md"));
  assert.ok(files.includes(".agents/skills/after-opaque-raw/SKILL.md"));
  assert.ok(files.includes(".agents/skills/after-quoted-opaque-raw/SKILL.md"));
  assert.ok(files.includes(".agents/skills/after-quoted-opaque-fence/SKILL.md"));
  assert.ok(files.includes(".agents/skills/after-thematic-break/SKILL.md"));
  assert.ok(files.includes(".agents/skills/after-escaped-backtick/SKILL.md"));
  assert.ok(files.includes(".agents/skills/after-escaped-tick-run/SKILL.md"));
  assert.ok(files.includes(".agents/skills/after-empty-list/SKILL.md"));
  assert.ok(files.every((filename) => !filename.includes("/ignored-")));
});

test("literal comment markers leave later base skill links visible", (t) => {
  const { repo, git, run, invocation } = fixture(t);
  for (const name of ["active", "inline-title", "reference-title", "next"]) {
    mkdirSync(join(repo, ".agents/skills", name));
    writeFileSync(join(repo, ".agents/skills", name, "SKILL.md"), "Rules for " + name + "\n");
  }
  for (const literal of [
    String.raw`The text \<!-- introduces an escaped marker.`,
    "This unclosed inline opener <!-- is prose.",
    '[Inline](.agents/skills/inline-title/SKILL.md "A literal <!-- marker")',
    '[Read `[help]`](.agents/skills/inline-title/SKILL.md "A literal <!-- marker") [Next](.agents/skills/next/SKILL.md) <!-- A real comment -->',
    '[Inline with a\nwrapped label](.agents/skills/inline-title/SKILL.md "A literal <!-- marker")',
    String.raw`[Inline](.agents/skills/inline-title/SKILL.md "An escaped \" quote and <!-- marker")`,
    '[Definition]: .agents/skills/reference-title/SKILL.md "A literal <!-- marker"\n\n[Definition]',
  ]) {
    writeFileSync(
      join(repo, "AGENTS.md"),
      "## Project specifics\n\n" +
        literal +
        "\n\n[Active](.agents/skills/active/SKILL.md)\n\n<!-- A real comment -->\n",
    );
    git("add", ".");
    git("commit", "-m", "Base with a literal comment marker");
    const baseRef = git("rev-parse", "HEAD");
    const result = run("review", {
      baseRef,
      revision: git("commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", "Review commit message"),
      response: autoCoverage,
    });
    assert.equal(result.status, 0, result.stderr);
    const files = evidence(invocation().input).baseGuidance.map(({ filename }) => filename);
    assert.ok(files.includes(".agents/skills/active/SKILL.md"), literal);
    for (const name of ["inline-title", "reference-title", "next"]) {
      if (literal.includes(name)) assert.ok(files.includes(".agents/skills/" + name + "/SKILL.md"), literal);
    }
  }
});

test("an empty scoped AGENTS.md makes coverage incomplete after ancillary traversal", (t) => {
  const { repo, git, run } = fixture(t);
  const references = ".agents/skills/local-review/references";
  mkdirSync(join(repo, references));
  writeFileSync(join(repo, references, "AGENTS.md"), " \t\n");
  git("add", ".");
  git("commit", "-m", "Base with an empty scoped rule");
  const baseRef = git("rev-parse", "HEAD");
  writeFileSync(join(repo, references, "reference.md"), "Supporting material\n");
  git("add", ".");
  git("commit", "-m", "Add supporting material under the empty rule");
  const result = run("review", {
    baseRef,
    revision: git("rev-parse", "HEAD"),
    response: autoCoverage,
  });
  assert.equal(result.status, 3, result.stderr);
  assert.match(result.stderr, /base review rule is empty or malformed/);
  assert.equal(result.stdout, "");
});

test("an empty required base skill makes coverage incomplete", (t) => {
  const { repo, git, run } = fixture(t);
  writeFileSync(join(repo, ".agents/skills/local-review/SKILL.md"), " \t\n");
  git("add", ".");
  git("commit", "-m", "Base with an empty selected skill");
  const baseRef = git("rev-parse", "HEAD");
  writeFileSync(join(repo, "sample.js"), "export const value = 3;\n");
  git("add", ".");
  git("commit", "-m", "Change sample");
  const result = run("review", {
    baseRef,
    revision: git("rev-parse", "HEAD"),
    response: autoCoverage,
  });
  assert.equal(result.status, 3, result.stderr);
  assert.match(result.stderr, /base review rule is empty or malformed/);
  assert.equal(result.stdout, "");
});

const candidate = {
  path: "sample.js",
  line: 1,
  severity: "high",
  title: "Fixture candidate",
  description: "Fixture candidate evidence with $candidate-data.",
  previousId: null,
};

function candidateResponse(findings = [candidate], dispositions = []) {
  return { reviewedPaths: ["sample.js"], findings, dispositions, limits: [] };
}

test("scan verifies candidates in a fresh session and records excluded evidence", (t) => {
  const { run, invocation, invocations } = fixture(t);
  assert.equal(run("scan").status, 0);
  assert.equal(invocations().length, 1);
  assert.equal(run("review", { response: candidateResponse() }).status, 2);
  assert.equal(invocations().length, 1);

  const second = { ...candidate, title: "Second fixture candidate" };
  const result = run("scan", {
    extraArgs: ["--model", "fixture-model", "--effort", "ultra"],
    response: candidateResponse([candidate, second]),
    verify: [
      { index: 1, verdict: "exclude", reason: "Fixture mitigation evidence." },
      { index: 0, verdict: "keep" },
    ],
  });
  assert.equal(result.status, 2, result.stderr);
  const report = JSON.parse(result.stdout);
  const call = invocation();
  const calls = invocations();
  assert.equal(calls.length, 2);
  assert.equal(report.model, "fixture-model");
  assert.equal(report.effort, "ultra");
  for (const { args } of calls) {
    assert.equal(args[args.indexOf("--model") + 1], report.model);
    assert.equal(args[args.indexOf("--effort") + 1], report.effort);
  }
  assert.ok(call.args.includes("--ephemeral"));
  assert.ok(!call.args.includes("resume"));
  assert.match(call.input, /BASE_SCAN_RULE/);
  assert.doesNotMatch(call.input, /\$candidate-data/);
  const evidence = JSON.parse(call.input.split("\n\n").at(-1));
  assert.equal(evidence.candidates[0].description, candidate.description);
  assert.deepEqual(report.findings, [evidence.candidates[0]]);
  assert.deepEqual(report.excludedFindings, [
    { finding: evidence.candidates[1], reason: "Fixture mitigation evidence." },
  ]);
});

test("a verified exclusion refutes a remaining finding and the report can be reused", (t) => {
  const { root, run } = fixture(t);
  const first = run("scan", {
    response: candidateResponse(),
    verify: [{ index: 0, verdict: "keep" }],
  });
  assert.equal(first.status, 2, first.stderr);
  const id = JSON.parse(first.stdout).findings[0].id;
  const previous = join(root, "previous-scan.json");
  writeFileSync(previous, first.stdout);
  const second = run("scan", {
    previous,
    response: candidateResponse(
      [{ ...candidate, previousId: id }],
      [{ id, status: "remaining", reason: "Fixture scan evidence." }],
    ),
    verify: [{ index: 0, verdict: "exclude", reason: "Fixture mitigation evidence." }],
  });
  assert.equal(second.status, 0, second.stderr);
  const report = JSON.parse(second.stdout);
  assert.equal(report.verdict, "clean");
  assert.deepEqual(report.findings, []);
  assert.equal(report.excludedFindings[0].finding.id, id);
  assert.deepEqual(report.dispositions, [
    { id, status: "refuted", reason: "Fixture mitigation evidence." },
  ]);
  writeFileSync(previous, second.stdout);
  const third = run("scan", { previous });
  assert.equal(third.status, 0, third.stderr);
  assert.equal(JSON.parse(third.stdout).round, 3);
});

test("missing, ambiguous and unconfident scan verification never emits a completed report", (t) => {
  const { run } = fixture(t);
  const verdict = { index: 0, verdict: "exclude" };
  for (const verify of [
    [],
    [verdict, verdict],
    [{ ...verdict, id: "0".repeat(64) }],
    [{ ...verdict, confidence: 7 }],
    [{ ...verdict, verdict: "incomplete", reason: "RAW_VERIFICATION_DETAIL" }],
    [{ ...verdict, reason: "" }],
  ]) {
    const result = run("scan", { response: candidateResponse(), verify });
    assert.equal(result.status, 3, result.stderr);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /scan verification/);
    assert.doesNotMatch(result.stderr, /RAW_VERIFICATION_DETAIL/);
  }
  const failed = run("scan", {
    response: candidateResponse(),
    verifyDiagnostic: { source: "jsonl", message: "RAW_VERIFICATION_DETAIL" },
  });
  assert.equal(failed.status, 3, failed.stderr);
  assert.equal(failed.stdout, "");
  assert.match(failed.stderr, /scan verification could not complete/);
  assert.doesNotMatch(failed.stderr, /RAW_VERIFICATION_DETAIL/);
});

for (const provider of nativeProviders) {
  const defaults = modelDefaults.scan[provider];
  const { runner } = defaults;
  const { key, overrideModel } = runnerFixtures[runner];
  test(`${runner} scans and verifies committed candidates in separate private sessions`, (t) => {
    const { repo, run, invocations, root, commit } = fixture(t);
    writeFileSync(join(repo, "sample.js"), "UNCOMMITTED_FIXTURE\n");
    const options = {
      launcher: neutralScript,
      env: { [key]: "fixture" },
      extraArgs: ["--runner", runner],
      context: ["caller.js"],
    };
    for (const launcher of [script, neutralScript]) {
      const clean = run("scan", { ...options, launcher });
      assert.equal(clean.status, 0, clean.stderr);
      const firstCalls = invocations();
      assert.equal(firstCalls.length, 1);
      assertSelection(clean, firstCalls[0], defaults);
    }

    const selection = [...options.extraArgs, "--model", overrideModel, "--effort", "high"];
    const outcome = run("scan", {
      ...options,
      extraArgs: selection,
      response: candidateResponse([candidate, { ...candidate, title: "Excluded candidate" }]),
      verify: [{ index: 0, verdict: "keep" }, { index: 1, verdict: "exclude" }],
    });
    assert.equal(outcome.status, 2, outcome.stderr);
    const calls = invocations();
    assert.equal(calls.length, 2);
    assert.notEqual(calls[0].env.HOME, calls[1].env.HOME);
    assert.notEqual(calls[0].env.XDG_DATA_HOME, calls[1].env.XDG_DATA_HOME);
    assert.deepEqual(calls[0].args, calls[1].args);
    assert.equal(
      calls[1].args[calls[1].args.indexOf("--model") + 1],
      runner === "claude-code" ? overrideModel : `opencode-go/${overrideModel}#high`,
    );
    if (runner === "claude-code") {
      assert.ok(calls[1].args.includes("--no-session-persistence"));
      assert.equal(calls[1].args[calls[1].args.indexOf("--effort") + 1], "high");
    }
    for (const { input, cwd, env } of calls) {
      assert.equal(existsSync(cwd), false);
      assert.equal(existsSync(env.HOME), false);
      assert.match(input, /BASE_SCAN_RULE/);
      assert.match(input, /BASE_SCAN_EXCLUSION/);
      assert.match(input, /COMMITTED_CALLER/);
      assert.doesNotMatch(input, /UNCOMMITTED_FIXTURE|\$candidate-data/);
      assert.equal(env.GH_TOKEN, undefined);
      assert.equal(env.ANTHROPIC_API_KEY, runner === "claude-code" ? "fixture" : undefined);
      assert.equal(env.AGENT_KIT_OPENCODE_API_KEY, runner === "opencode" ? "fixture" : undefined);
    }
    const scanEvidence = JSON.parse(calls[0].input.split("\n\n").at(-1));
    const { candidates, ...verificationEvidence } = JSON.parse(calls[1].input.split("\n\n").at(-1));
    assert.deepEqual(verificationEvidence, scanEvidence);
    const instruction = calls[1].input.split("\n\n").at(-2);
    const schema = JSON.parse(instruction.split("without code fences: ")[1]);
    assert.deepEqual(schema.required, ["verdicts"]);
    assert.deepEqual(schema.properties.verdicts.items.required, ["id", "verdict", "confidence", "reason"]);
    const report = JSON.parse(outcome.stdout);
    assert.deepEqual(report.findings, [candidates[0]]);
    assert.deepEqual(report.excludedFindings.map(({ finding }) => finding), [candidates[1]]);
    assert.equal(report.model, overrideModel);
    assert.equal(report.effort, "high");

    const previous = join(root, "scan.json");
    writeFileSync(previous, outcome.stdout);
    const revision = commit(3);
    const id = report.findings[0].id;
    const next = run("scan", {
      ...options,
      launcher: script,
      extraArgs: selection,
      previous,
      revision,
      response: candidateResponse(
        [{ ...candidate, previousId: id }],
        [{ id, status: "remaining", reason: "Prior fixture finding still appears." }],
      ),
      verify: [{ index: 0, verdict: "exclude", reason: "Fixture mitigation evidence." }],
    });
    assert.equal(next.status, 0, next.stderr);
    const followUp = JSON.parse(next.stdout);
    assert.equal(followUp.previousHead, report.head);
    assert.equal(followUp.head, revision);
    assert.equal(followUp.round, 2);
    assert.deepEqual(followUp.findings, []);
    assert.equal(followUp.excludedFindings[0].finding.id, id);
    assert.deepEqual(followUp.dispositions, [
      { id, status: "refuted", reason: "Fixture mitigation evidence." },
    ]);
  });

  test(`${runner} withholds the scan report if candidate verification fails`, (t) => {
    const { run, invocations } = fixture(t);
    const options = {
      launcher: neutralScript,
      env: { [key]: "fixture" },
      extraArgs: ["--runner", runner],
      response: candidateResponse(),
    };
    for (const failure of [
      { verify: [] },
      { verify: [{ index: 0, verdict: "keep" }, { index: 0, verdict: "exclude" }] },
      { verify: [{ index: 0, verdict: "keep", confidence: 7 }] },
      { verify: [{ index: 0, verdict: "incomplete", reason: "RAW_VERIFICATION_DETAIL" }] },
      { verifyFaults: { tool: true }, verifyAll: true },
      { verifyFaults: { truncate: true }, verifyAll: true },
      { verifyFaults: { malformed: true }, verifyAll: true },
      { verifyDiagnostic: { source: "jsonl", message: "Unauthorized RAW_VERIFICATION_DETAIL" } },
    ]) {
      const result = run("scan", { ...options, ...failure });
      assert.equal(result.status, 3, result.stderr);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /scan verification/);
      assert.doesNotMatch(result.stderr, /RAW_VERIFICATION_DETAIL/);
      const calls = invocations();
      assert.equal(calls.length, 2);
      assert.ok(calls.every(({ env }) => !existsSync(env.HOME)));
    }
  });

  test(`${runner} budgets verifier schema and splits candidates on a partial scan`, (t) => {
    const { repo, git, run, invocations } = fixture(t);
    writeFileSync(join(repo, "sample.js"), "F".repeat(196 * 1024) + "\n");
    writeFileSync(join(repo, "binary.dat"), Buffer.from([0, 1, 2]));
    git("add", "sample.js", "binary.dat");
    git("commit", "-m", "Expand patch and add unsupported binary");
    const findings = Array.from({ length: 18 }, (_, index) => ({
      ...candidate,
      title: `Candidate fixture ${index}`,
      description: "$".repeat(2000),
    }));
    const result = run("scan", {
      launcher: neutralScript,
      env: { [key]: "fixture" },
      extraArgs: ["--runner", runner],
      revision: git("rev-parse", "HEAD"),
      response: candidateResponse(findings),
      verifyAll: true,
    });
    assert.equal(result.status, 4, result.stderr);
    const report = JSON.parse(result.stdout);
    assert.equal(report.verdict, "partial");
    assert.deepEqual(report.coverage.unreviewedPaths, [{ path: "binary.dat", reason: "binary" }]);
    assert.equal(report.findings.length, findings.length);
    const [scan, ...checks] = invocations();
    assert.ok(checks.length > 1, "candidate batches must fit independently");
    assert.ok([scan, ...checks].every(({ input }) => Buffer.byteLength(input) <= 256 * 1024));
    assert.equal(new Set([scan, ...checks].map(({ env }) => env.HOME)).size, checks.length + 1);
    assert.deepEqual(
      checks.flatMap(({ input }) => JSON.parse(input.split("\n\n").at(-1)).candidates),
      report.findings,
    );
  });
}

test("Codex CLI failures provide actionable categories without raw stderr or JSONL", (t) => {
  const { run } = fixture(t);
  for (const [diagnostic, expected] of [
    [{ source: "stderr", message: "unexpected argument '--ephemeral'" }, /compatible Codex CLI/],
    [{ source: "stderr", message: "unexpected status 401 Unauthorized" }, /saved sign-in/],
    [{ source: "jsonl", message: "invalid_api_key", exit: 0 }, /saved sign-in/],
    [{ source: "jsonl", message: "unexpected status 429 Too Many Requests" }, /check model access/],
    [{ source: "stderr", message: "failed without a recognized cause" }, /exited unsuccessfully/],
  ]) {
    const result = run("review", {
      diagnostic: { ...diagnostic, message: `${diagnostic.message} RAW_CLI_DIAGNOSTIC` },
    });
    assert.equal(result.status, 3, result.stderr);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, expected);
    assert.doesNotMatch(
      result.stderr,
      /RAW_CLI_DIAGNOSTIC|--ephemeral|invalid_api_key|Too Many Requests/,
    );
  }
});

test("partial coverage records limits naming omitted changed paths only", (t) => {
  const { repo, git, run, invocation } = fixture(t);
  writeFileSync(join(repo, "large.js"), "// " + "a".repeat(280_000) + "\n");
  git("add", "large.js");
  git("commit", "-m", "Add an oversized dependency");
  const revision = git("rev-parse", "HEAD");
  const limit = { reason: "caller", path: "large.js" };
  const response = { ...autoCoverage, limits: [limit] };
  const partial = run("review", { revision, response });
  assert.equal(partial.status, 4, partial.stderr);
  assert.deepEqual(JSON.parse(partial.stdout).limits, [{ ...limit, partition: 1 }]);
  assert.deepEqual(evidence(invocation().input).omittedChangedPaths, ["large.js"]);

  const previous = join(repo, "previous.json");
  writeFileSync(previous, partial.stdout);
  const followUp = run("review", { revision, previous, response });
  assert.equal(followUp.status, 4, followUp.stderr);
  assert.equal(JSON.parse(followUp.stdout).round, 2);

  for (const path of ["caller.js", "sample.js", null]) {
    const failure = run("review", {
      revision,
      response: { ...response, limits: [{ ...limit, path }] },
    });
    assert.equal(failure.status, 3);
    assert.equal(failure.stdout, "");
  }
  const malformed = run("review", { revision, response: { ...response, reviewedPaths: [] } });
  assert.equal(malformed.status, 3);
  assert.equal(malformed.stdout, "");
});

test("partial review and scan retain findings when an omitted changed path is excerpted", (t) => {
  const { repo, root, git, commit, run, invocation, invocations } = fixture(t);
  git("config", "core.autocrlf", "false");
  const filename = "large.js";
  const baseExcerpt = "// STALE_BASE_LINE\r\n// STALE_BASE_EOF";
  const content = "// REVIEWED_HEAD_LINE\r\n// REVIEWED_HEAD_EOF";
  writeFileSync(join(repo, filename), "// " + "a".repeat(140_000) + "\n" + baseExcerpt);
  git("add", "--", filename);
  git("commit", "-m", "Add supporting file in base");
  const baseRef = git("rev-parse", "HEAD");
  writeFileSync(join(repo, filename), "// " + "b".repeat(140_000) + "\n" + content);
  git("add", "--", filename);
  git("commit", "-m", "Replace a large line in the supporting file");
  const revision = commit(3);

  const limit = { reason: "caller", path: filename };
  const response = { ...autoCoverage, limits: [limit], findings: [candidate] };
  const options = { baseRef, revision, response };
  const excerpt = { ...options, extraArgs: ["--context-lines", `${filename}:2-3`] };
  const first = run("review", excerpt);
  assert.equal(first.status, 4, first.stderr);
  const report = JSON.parse(first.stdout);
  const range = { path: filename, start: 2, end: 3, totalLines: 3 };
  const limits = [{ ...limit, partition: 1 }];
  assert.deepEqual(report.coverage.contextRanges, [range]);
  assert.deepEqual(report.limits, limits);
  assert.equal(report.findings.length, 1);
  assert.equal(report.findings[0].title, candidate.title);
  const { input } = invocation();
  assert.doesNotMatch(input, /STALE_BASE_LINE|STALE_BASE_EOF/);
  const supplied = evidence(input);
  assert.deepEqual(supplied.omittedChangedPaths, [filename]);
  assert.deepEqual(supplied.context, [{ ...range, content }]);

  const previous = join(root, "previous.json");
  writeFileSync(previous, first.stdout);
  const id = report.findings[0].id;
  const followUp = run("review", {
    ...excerpt,
    previous,
    response: {
      ...response,
      findings: [{ ...candidate, previousId: id }],
      dispositions: [{ id, status: "remaining", reason: "The fixture finding still applies." }],
    },
  });
  assert.equal(followUp.status, 4, followUp.stderr);
  const nextReport = JSON.parse(followUp.stdout);
  assert.equal(nextReport.round, 2);
  assert.deepEqual(nextReport.limits, limits);
  assert.deepEqual(nextReport.findings, report.findings);

  const scan = run("scan", { ...excerpt, verify: [{ index: 0, verdict: "keep" }] });
  assert.equal(scan.status, 4, scan.stderr);
  const scanReport = JSON.parse(scan.stdout);
  assert.equal(scanReport.verdict, "partial");
  assert.deepEqual(scanReport.limits, limits);
  assert.deepEqual(scanReport.coverage.contextRanges, [range]);
  assert.equal(scanReport.findings[0]?.title, candidate.title);
  const scanCalls = invocations();
  assert.equal(scanCalls.length, 2);
  assert.deepEqual(scanReport.findings, evidence(scanCalls[1].input).candidates);

  for (const contextOptions of [
    { context: [filename] },
    { extraArgs: ["--context-lines", `${filename}:1-3`] },
  ]) {
    const completeContext = run("review", { ...options, ...contextOptions });
    assert.equal(completeContext.status, 3);
    assert.equal(completeContext.stdout, "");
    assert.match(completeContext.stderr, /incomplete coverage.*large\.js/);
  }
});

test("scoped base guidance applies when a prior finding path drops out of the diff", (t) => {
  const { repo, git, run, invocation } = fixture(t);
  mkdirSync(join(repo, "src"));
  writeFileSync(join(repo, "src/AGENTS.md"), "SCOPED_PRIOR_FINDING_GUIDANCE\n");
  git("add", ".");
  git("commit", "-m", "Add trusted scoped guidance");
  const baseRef = git("rev-parse", "HEAD");
  writeFileSync(join(repo, "src/extra.js"), "export const value = 1;\n");
  git("add", ".");
  git("commit", "-m", "Add changed file");
  const first = run("review", {
    baseRef,
    revision: git("rev-parse", "HEAD"),
    response: {
      ...autoCoverage,
      findings: [
        {
          path: "src/extra.js",
          line: 1,
          severity: "low",
          title: "Fixture finding",
          description: "Fixture evidence",
          previousId: null,
        },
      ],
    },
  });
  assert.equal(first.status, 2, first.stderr);
  const previous = join(repo, "previous.json");
  writeFileSync(previous, first.stdout);
  git("rm", "src/extra.js");
  git("commit", "-m", "Remove changed file");
  const revision = git("rev-parse", "HEAD");
  const followUp = run("review", {
    baseRef,
    revision,
    previous,
    response: autoCoverage,
    disposition: true,
  });
  assert.equal(followUp.status, 0, followUp.stderr);
  assert.match(invocation().input, /SCOPED_PRIOR_FINDING_GUIDANCE/);
  assert.deepEqual(evidence(invocation().input).priorPathsNoLongerChanged, ["src/extra.js"]);
  const forged = JSON.parse(first.stdout);
  const invalidPath = "/absolute/extra.js";
  forged.findings[0].path = invalidPath;
  forged.coverage.changedPaths = [invalidPath];
  forged.coverage.reviewedPaths = [invalidPath];
  forged.coverage.partitions[0].paths = [invalidPath];
  writeFileSync(previous, JSON.stringify(forged));
  const rejected = run("review", { baseRef, revision, previous, response: autoCoverage });
  assert.equal(rejected.status, 3);
  assert.match(rejected.stderr, /previous report/);
});

test("Git patch sections and hunk ranges use LF boundaries", (t) => {
  const { repo, git, run } = fixture(t);
  writeFileSync(join(repo, "sample.js"), "// inline\rdiff --git fixture\u2028@@ -99 +99 @@\n");
  git("add", ".");
  git("commit", "-m", "Add text resembling diff headers");
  const revision = git("rev-parse", "HEAD");
  const valid = run("review", { revision, response: autoCoverage });
  assert.equal(valid.status, 0, valid.stderr);
  const forged = run("review", {
    revision,
    response: {
      ...autoCoverage,
      findings: [
        {
          path: "sample.js",
          line: 99,
          severity: "low",
          title: "Outside the patch",
          description: "Fixture evidence",
          previousId: null,
        },
      ],
    },
  });
  assert.equal(forged.status, 3);
  assert.match(forged.stderr, /outside the reviewed changes/);
});

test("reports and previous reports can exceed the per-prompt byte limit", (t) => {
  const { repo, run } = fixture(t);
  const first = run("review", {
    response: {
      ...autoCoverage,
      findings: Array.from({ length: 50 }, (_, index) => ({
        path: "sample.js",
        line: 1,
        severity: "low",
        title: "Fixture finding " + index,
        description: "評".repeat(1_900),
        previousId: null,
      })),
    },
  });
  assert.equal(first.status, 2, first.stderr);
  assert.ok(Buffer.byteLength(first.stdout) > 256 * 1024);
  const previous = join(repo, "previous.json");
  writeFileSync(previous, first.stdout);
  const followUp = run("review", { previous, response: autoCoverage, disposition: true });
  assert.equal(followUp.status, 4, followUp.stderr);
  const report = JSON.parse(followUp.stdout);
  assert.equal(report.round, 2);
  assert.equal(report.coverage.unreviewedPriorFindings.length, 50);
});
