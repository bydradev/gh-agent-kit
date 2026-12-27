import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../.github/scripts/codex-review-local.mjs", import.meta.url));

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

  writeFileSync(
    join(bin, "codex"),
    `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
const read = (name) => fs.readFileSync(path.join(__dirname, name), "utf8");
const scenario = JSON.parse(read("scenario.json"));
const input = fs.readFileSync(0, "utf8");
fs.writeFileSync(path.join(__dirname, "invocation.json"), JSON.stringify({
  args, input, cwd: process.cwd(), tokenPresent: "GH_TOKEN" in process.env,
  codexHome: process.env.CODEX_HOME, apiKeyPresent: Boolean(process.env.CODEX_API_KEY),
}));
if (scenario.failure) {
  console.error("RAW_CLI_DIAGNOSTIC");
  process.exit(17);
}
const emit = (event) => console.log(JSON.stringify(event));
emit({ type: "thread.started", thread_id: "fixture" });
emit({ type: "turn.started" });
emit({ type: "item.completed", item: { id: "progress", type: "agent_message", phase: "commentary", text: "Reviewing changes" } });
if (scenario.tool) emit({ type: "item.started", item: { id: "tool", type: "tool_call", tool: "exec" } });
const evidence = JSON.parse(input.split("\\n\\n").at(-1));
const response = scenario.response;
response.reviewedCommits ??= evidence.commitMessages.map(({ oid }) => oid);
response.findings = response.findings.map((finding) => ({ commit: null, ...finding }));
const text = scenario.malformed ? "not JSON" : JSON.stringify(response);
emit({ type: "item.completed", item: { id: "result", type: "agent_message", phase: "final_answer", text } });
emit({ type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } });
`,
    { mode: 0o755 },
  );

  function run(mode, options = {}) {
    const {
      failure,
      tool,
      malformed,
      previous,
      revision = head,
      response,
      baseRef = base,
      context = [],
      pathPrefix = "",
      apiKey = "",
    } = options;
    writeFileSync(
      join(bin, "scenario.json"),
      JSON.stringify({
        failure,
        tool,
        malformed,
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
        script,
        mode,
        "--base",
        baseRef,
        "--head",
        revision,
        ...context.flatMap((filename) => ["--context", filename]),
        ...(previous ? ["--previous", previous] : []),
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
        },
      },
    );
  }

  return {
    repo,
    root,
    codexHome,
    base,
    head,
    commit,
    run,
    invocation: () => JSON.parse(readFileSync(join(bin, "invocation.json"), "utf8")),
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
    assert.deepEqual(report.coverage.changedPaths, ["sample.js"]);
    const call = invocation();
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
      ["--model", "gpt-6.2-sol"],
      ["--effort", "xhigh"],
      ["--sandbox", "read-only"],
      ["--web-search", "disabled"],
    ]) {
      assert.equal(call.args[call.args.indexOf(flag) + 1], value, flag);
    }
  }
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
