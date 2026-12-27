// The model provider switch in pr-review, security-scan and issue-triage:
// the settings steps' KIT_REVIEW_PROVIDER, KIT_SECURITY_PROVIDER and
// KIT_TRIAGE_PROVIDER, and the environment
// each Claude Code run step gives the CLI, read from the workflow files and
// run with bash against a stub CLI that records its environment.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { MARK, annotated, hasLine } from "./helpers/model-errors.mjs";
import { sleepStub } from "./helpers/opencode.mjs";
import { root, tempDir } from "./helpers/server.mjs";
import { oneError, progressReporter, publicContentGuard, runStep, stepScript, modelErrorGuard } from "./helpers/workflow.mjs";

const JOBS = [
  {
    file: "pr-review.yml",
    settings: "Read the review settings",
    runs: ["Run the review"],
    opencodeRuns: ["Run the review on OpenCode"],
    provider: "KIT_REVIEW_PROVIDER",
    model: "KIT_REVIEW_MODEL",
    effort: "KIT_REVIEW_EFFORT",
    claudeDefault: "claude-opus-5-5",
    goDefault: "deepseek-v4.1-flash",
    claudeEffort: "medium",
    openaiEffort: "xhigh",
  },
  {
    file: "security-scan.yml",
    settings: "Read the scan settings",
    runs: ["Run the scan", "Verify the candidate findings"],
    opencodeRuns: ["Run the scan on OpenCode", "Verify the candidate findings on OpenCode"],
    provider: "KIT_SECURITY_PROVIDER",
    model: "KIT_SECURITY_MODEL",
    effort: "KIT_SECURITY_EFFORT",
    claudeDefault: "claude-opus-5-5",
    goDefault: "deepseek-v4.1-flash",
    // The scan defaults to xhigh on Anthropic and OpenAI. On Go no level
    // had a reliable effect on the default model, so there it passes none.
    claudeEffort: "xhigh",
    openaiEffort: "xhigh",
  },
  {
    file: "issue-triage.yml",
    settings: "Read the triage settings",
    runs: ["Run the triage"],
    opencodeRuns: ["Run the triage on OpenCode"],
    provider: "KIT_TRIAGE_PROVIDER",
    model: "KIT_TRIAGE_MODEL",
    effort: "KIT_TRIAGE_EFFORT",
    claudeDefault: "claude-sonnet-5-5",
    // The one Go model backtested for triage (2026-10-25).
    goDefault: "deepseek-v4.1-flash",
    claudeEffort: "medium",
    openaiEffort: "low",
  },
];

function settings(t, job, env) {
  const dir = tempDir(t);
  const envFile = path.join(dir, "github-env");
  fs.writeFileSync(envFile, "");
  const r = runStep(dir, stepScript(job.file, job.settings), { GITHUB_ENV: envFile, ...env });
  const written = Object.fromEntries(
    fs
      .readFileSync(envFile, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => l.split(/=(.*)/s).slice(0, 2)),
  );
  return { ...r, env: written };
}

for (const job of JOBS) {
  test(`${job.file}: the provider sets which model names the settings step takes`, (t) => {
    const unset = settings(t, job, {});
    assert.equal(unset.status, 0, unset.stdout);
    assert.equal(unset.env[job.provider], "anthropic");
    assert.equal(unset.env[job.model], job.claudeDefault);
    assert.equal(unset.env[job.effort], job.claudeEffort);

    const go = settings(t, job, { PROVIDER: "opencode-go" });
    assert.equal(go.status, 0, go.stdout);
    assert.equal(go.env[job.provider], "opencode-go");
    assert.equal(go.env[job.model], job.goDefault);
    assert.equal(go.env[job.effort], "");

    const chosen = settings(t, job, { PROVIDER: "opencode-go", MODEL: "qwen3.8-flash" });
    assert.equal(chosen.env[job.model], "qwen3.8-flash");

    // A level the repository sets wins on either provider.
    for (const provider of ["anthropic", "opencode-go"]) {
      const set = settings(t, job, { PROVIDER: provider, EFFORT: "low" });
      assert.equal(set.status, 0, set.stdout);
      assert.equal(set.env[job.effort], "low", provider);
    }

    for (const [env, message] of [
      [{ PROVIDER: "unknown" }, new RegExp(`${job.provider} must be anthropic, opencode-go, openai or unset`)],
      [{ PROVIDER: "anthropic", MODEL: "minimax-m3" }, new RegExp(`${job.model} must be a Claude model name`)],
      [{ PROVIDER: "opencode-go", MODEL: "Bad Model" }, new RegExp(`${job.model} must be an OpenCode Go model id`)],
      [{ PROVIDER: "opencode-go", MODEL: "muse-spark-1.3-contributor" }, /Contributor model, which trains on prompts/],
      [{ PROVIDER: "anthropic", EFFORT: "extreme" }, new RegExp(`the setting ${job.effort} must be low, medium, high, xhigh or max, not 'extreme'`)],
    ]) {
      const bad = settings(t, job, env);
      assert.equal(bad.status, 1, JSON.stringify(env));
      assert.match(bad.stdout, message);
    }
  });

  test(`${job.file}: OpenAI has its own runner, model and effort settings`, (t) => {
    const runner = job.provider.replace("_PROVIDER", "_RUNNER");
    const openai = settings(t, job, { PROVIDER: "openai" });
    assert.equal(openai.status, 0, openai.stdout);
    assert.equal(openai.env[job.provider], "openai");
    assert.equal(openai.env[runner], "codex");
    assert.equal(openai.env[job.model], "gpt-6.2-sol");
    assert.equal(openai.env[job.effort], job.openaiEffort);

    for (const effort of ["low", "medium", "high", "xhigh", "max"]) {
      const model = "gpt-6.2_sol-2026-12-27";
      const explicit = settings(t, job, { PROVIDER: "openai", RUNNER: "codex", MODEL: model, EFFORT: effort });
      assert.equal(explicit.status, 0, explicit.stdout);
      assert.equal(explicit.env[runner], "codex");
      assert.equal(explicit.env[job.model], model);
      assert.equal(explicit.env[job.effort], effort);
    }
    const maxLength = settings(t, job, { PROVIDER: "openai", MODEL: "a".repeat(100) });
    assert.equal(maxLength.status, 0, maxLength.stdout);

    for (const [env, message] of [
      [{ RUNNER: "codex" }, /is codex, which needs .*_PROVIDER set to openai, not 'unset'/],
      [{ PROVIDER: "anthropic", RUNNER: "codex" }, /which needs .*_PROVIDER set to openai, not 'anthropic'/],
      [{ PROVIDER: "opencode-go", RUNNER: "codex" }, /which needs .*_PROVIDER set to openai, not 'opencode-go'/],
      [{ PROVIDER: "openai", RUNNER: "claude-code" }, /is claude-code, which cannot use .*_PROVIDER=openai/],
      [{ PROVIDER: "openai", RUNNER: "opencode" }, /is opencode, which needs .*_PROVIDER set to opencode-go/],
      [{ PROVIDER: "openai", EFFORT: "extreme" }, /must be low, medium, high, xhigh or max/],
      [{ PROVIDER: "anthropic", EFFORT: "ultra" }, /must be low, medium, high, xhigh or max/],
      [{ PROVIDER: "openai", EFFORT: "ultra" }, /must be low, medium, high, xhigh or max/],
      ...["gpt/a", "openai:gpt", "-gpt", "gpt-", "gpt..a", "gpt-_a", "GPT", "a".repeat(101)].map(
        (MODEL) => [{ PROVIDER: "openai", MODEL }, /must be an OpenAI model id/],
      ),
    ]) {
      const bad = settings(t, job, env);
      assert.equal(bad.status, 1, JSON.stringify(env));
      assert.match(bad.stdout, message);
      oneError(bad.stdout);
    }
  });

  // Each run step's env: maps both keys from the repository's secrets; the
  // tests below set them directly, so this is what checks the mapping.
  test(`${job.file}: every run step maps both keys from the secrets`, () => {
    const lines = fs.readFileSync(path.join(root, ".github/workflows", job.file), "utf8").split("\n");
    for (const name of job.runs) {
      const start = lines.findIndex((l) => l.trim() === `- name: ${name}` || l.trim() === `name: ${name}`);
      assert.notEqual(start, -1, name);
      const run = lines.findIndex((l, i) => i > start && /^\s+run: \|$/.test(l));
      const block = lines.slice(start, run).map((l) => l.trim());
      for (const key of ["ANTHROPIC_API_KEY", "OPENCODE_API_KEY"]) {
        assert.ok(block.includes(`${key}: \${{ secrets.${key} }}`), `${name} maps ${key}`);
      }
    }
  });

  test(`${job.file}: every OpenCode step maps the Go key under the kit's own name`, () => {
    const lines = fs.readFileSync(path.join(root, ".github/workflows", job.file), "utf8").split("\n");
    for (const name of job.opencodeRuns) {
      const start = lines.findIndex((l) => l.trim() === `- name: ${name}` || l.trim() === `name: ${name}`);
      assert.notEqual(start, -1, name);
      const run = lines.findIndex((l, i) => i > start && /^\s+run: \|$/.test(l));
      const block = lines.slice(start, run).map((l) => l.trim());
      assert.ok(block.includes("AGENT_KIT_OPENCODE_API_KEY: ${{ secrets.OPENCODE_API_KEY }}"), name);
      assert.ok(!block.some((l) => l.startsWith("OPENCODE_API_KEY:")), name);
    }
  });

  for (const name of job.runs) {
    // The run step with the CLI replaced by a stub that writes the
    // variables it was started with and answers like a successful run,
    // whose last message is text.
    // replies: a list of { reply, exit }, one for each call in turn (the
    // last again once they run out), in place of reply and exit.
    const run = (t, provider, keys, text = "done", state, { reply, exit = 0, raw, replies } = {}) => {
      const dir = tempDir(t);
      const temp = path.join(dir, "runner-temp");
      fs.mkdirSync(path.join(temp, "scan-input"), { recursive: true });
      if (job.file === "security-scan.yml") publicContentGuard(t, temp);
      modelErrorGuard(temp, job.file);
      if (job.file === "security-scan.yml") progressReporter(temp);
      // state: the server's state file, a string as it is.
      if (state) fs.writeFileSync(path.join(temp, "agent-kit-state.json"), typeof state === "string" ? state : JSON.stringify(state));
      for (const f of ["scan-schema.json", "verify-schema.json", "claude-settings.json"]) {
        fs.writeFileSync(path.join(temp, f), "{}");
      }
      const stub = path.join(dir, "claude");
      const seen = path.join(dir, "seen-env");
      const argv = path.join(dir, "seen-args");
      const answer = path.join(dir, "answer.json");
      const success = {
        type: "result",
        subtype: "success",
        is_error: false,
        num_turns: 2,
        total_cost_usd: 0.5,
        usage: { input_tokens: 11, cache_read_input_tokens: 22, cache_creation_input_tokens: 33, output_tokens: 44 },
        result: text,
      };
      // reply: fields over the successful answer, or null for no output.
      // raw: the CLI's whole output, given as is.
      const all = replies ?? [{ reply, exit, raw }];
      all.forEach((one, i) =>
        fs.writeFileSync(`${answer}.${i}`, one.raw ?? (one.reply === null ? "" : JSON.stringify({ ...success, ...one.reply }))),
      );
      const count = path.join(dir, "calls");
      fs.writeFileSync(
        stub,
        `#!/bin/bash
env > "${seen}"
printf '%s\\n' "$@" > "${argv}"
n=$(cat "${count}" 2>/dev/null || echo 0)
echo $((n + 1)) > "${count}"
i=$(( n < ${all.length - 1} ? n : ${all.length - 1} ))
exits=(${all.map((one) => one.exit ?? 0).join(" ")})
cat "${answer}.$i"
exit \${exits[$i]}
`,
        { mode: 0o755 },
      );
      const sleep = sleepStub(dir);
      const script = stepScript(job.file, name).replaceAll("/opt/agent-kit/claude", stub);
      const r = runStep(dir, script, {
        RUNNER_TEMP: temp,
        SCAN_INPUT: path.join(temp, "scan-input"),
        RESULT: path.join(temp, "result.json"),
        HELD: path.join(temp, "run-log"),
        CANDIDATES: "1",
        [job.provider]: provider,
        [job.model]: "the-model",
        [job.effort]: "",
        PATH: sleep.path,
        ...keys,
      });
      const env = fs.existsSync(seen)
        ? Object.fromEntries(
            fs
              .readFileSync(seen, "utf8")
              .split("\n")
              .filter(Boolean)
              .map((l) => l.split(/=(.*)/s).slice(0, 2)),
          )
        : null;
      const args = fs.existsSync(argv) ? fs.readFileSync(argv, "utf8").split("\n") : null;
      const calls = fs.existsSync(count) ? Number(fs.readFileSync(count, "utf8")) : 0;
      return { ...r, env, args, calls, slept: sleep.rawSlept() };
    };

    test(`${job.file}, ${name}: the effort level reaches the CLI, and none when unset`, (t) => {
      const set = run(t, "anthropic", { ANTHROPIC_API_KEY: "ak", [job.effort]: "xhigh" });
      assert.equal(set.status, 0, set.stdout + set.stderr);
      const at = set.args.indexOf("--effort");
      assert.notEqual(at, -1);
      assert.equal(set.args[at + 1], "xhigh");
      const unset = run(t, "anthropic", { ANTHROPIC_API_KEY: "ak" });
      assert.equal(unset.status, 0, unset.stdout + unset.stderr);
      assert.ok(!unset.args.includes("--effort"));
    });

    // A run the MCP server closed on a private repository name: the model
    // knows a text held one, so its last message stays out of the log.
    if (job.file !== "security-scan.yml")
      test(`${job.file}, ${name}: a run closed on a private name withholds its last message and fails`, (t) => {
        const keys = { ANTHROPIC_API_KEY: "ak" };
        const closed = run(t, "anthropic", keys, "It was skunkworks.", { report: false, closed: true });
        assert.equal(closed.status, 1);
        assert.doesNotMatch(closed.stdout, /skunkworks/);
        assert.match(closed.stdout, /^result: \(withheld: the run closed on a private repository name\)$/m);
        assert.match(closed.stdout, /::error::A text the run was to post held a private repository name/);
        const open = run(t, "anthropic", keys, "It was fine.", { report: true });
        assert.equal(open.status, 0, open.stdout + open.stderr);
        assert.match(open.stdout, /^result: It was fine\.$/m);
      });

    // A run that ends in error, or that writes no result, fails the step
    // rather than passing as if the model had finished its work.
    test(`${job.file}, ${name}: a run that ends in error, or with no result, fails`, (t) => {
      const keys = { ANTHROPIC_API_KEY: "ak" };
      for (const [why, options, message] of [
        ["a non-zero exit", { exit: 1 }, /::error::Claude Code's run ended in error \(exit status 1\)/],
        ["is_error", { reply: { is_error: true } }, /::error::Claude Code's run ended in error \(exit status 0\)/],
        ["a turn limit", { reply: { subtype: "error_max_turns" } }, /::error::Claude Code's run ended in error/],
        ["no result", { reply: null, exit: 1 }, /::error::Claude Code exited with status 1 and no result/],
      ]) {
        const r = run(t, "anthropic", keys, "done", { report: true }, options);
        assert.equal(r.status, 1, `${why}: ${r.stdout}${r.stderr}`);
        assert.match(r.stdout, message, why);
        oneError(r.stdout);
      }
    });

    // A run that ended in error within its first turn, with nothing posted,
    // on an error a wait can fix runs once more; any other does not (#133).
    // Claude Code's result has no status field, so its text decides
    // (code.claude.com/docs/en/errors, read 2026-12-07).
    const firstTurn = (text) => ({ reply: { is_error: true, num_turns: 1, total_cost_usd: 0, result: `${text} ${MARK}` }, exit: 1 });
    const PASSING_CLAUDE = [
      ["an overload", "API Error: 529 Overloaded", "provider overload or server error"],
      ["a server error", "API Error: 500 Internal server error", "provider overload or server error"],
      ["a rate limit", "API Error: Request rejected (429)", "rate limit"],
      ["a dropped connection", "API Error: Unable to connect to API (ECONNRESET)", "provider overload or server error"],
      ["Go's capacity refusal", "API Error: Upstream request failed: [ttft_admission_refused] the cell is at capacity", "capacity refusal"],
    ];
    test(`${job.file}, ${name}: a first-turn failure a wait can fix, with nothing posted, runs once more`, (t) => {
      const keys = { ANTHROPIC_API_KEY: "ak" };
      for (const [why, text, cause] of PASSING_CLAUDE) {
        const r = run(t, "anthropic", keys, "done", undefined, { replies: [firstTurn(text), { reply: {} }] });
        assert.equal(r.status, 0, why + r.stdout + r.stderr);
        assert.equal(r.calls, 2, why);
        assert.deepEqual(r.slept, ["60"], why);
        hasLine(r.stdout, `::warning::Claude Code's run ended in error in its first turn with nothing posted (${cause}), so it runs once more in 60 s`, why);
        // A second failure is final.
        const twice = run(t, "anthropic", keys, "done", undefined, { replies: [firstTurn(text)] });
        assert.equal(twice.status, 1, why + twice.stdout);
        assert.equal(twice.calls, 2, why);
        annotated(twice.stdout, cause, why);
      }
      // A state file that shows nothing posted is no post.
      const empty = run(t, "anthropic", keys, "done", { report: false, inline: 0, issues: 0, comment: false }, { replies: [firstTurn("API Error: 529 Overloaded"), { reply: {} }] });
      assert.equal(empty.calls, 2, empty.stdout);
    });

    test(`${job.file}, ${name}: any other failed run is not run again, and its class is named`, (t) => {
      const keys = { ANTHROPIC_API_KEY: "ak" };
      const overload = firstTurn("API Error: 529 Overloaded");
      const cases = [
        ["a later turn", { ...overload, reply: { ...overload.reply, num_turns: 2 } }, undefined, "provider overload or server error"],
        ["a refused key", firstTurn("Invalid API key · Please run /login"), undefined, "key or credit"],
        ["no credit", firstTurn("Credit balance is too low"), undefined, "key or credit"],
        ["an unknown model", firstTurn("API Error: 404 model: the-model not found"), undefined, "other"],
        ["an unknown error", firstTurn("Something odd"), undefined, "other"],
        ["the turn limit", { reply: { subtype: "error_max_turns", is_error: true, num_turns: 1 }, exit: 1 }, undefined, "turn limit"],
      ];
      if (job.file !== "security-scan.yml")
        for (const posted of [{ report: true }, { comment: true }, { inline: 1 }, { issues: 1 }])
          cases.push([`a post (${JSON.stringify(posted)})`, overload, posted, "provider overload or server error"]);
      for (const [why, first, state, cause] of cases) {
        const r = run(t, "anthropic", keys, "done", state, { replies: [first, { reply: {} }] });
        assert.equal(r.status, 1, why + r.stdout + r.stderr);
        assert.equal(r.calls, 1, why);
        assert.deepEqual(r.slept, [], why);
        annotated(r.stdout, cause, why);
      }
      // A state file that cannot be read is the closed case: the step
      // withholds the text and log instead of naming a class.
      if (job.file !== "security-scan.yml") {
        const cut = run(t, "anthropic", keys, "done", "not json", { replies: [overload, { reply: {} }] });
        assert.equal(cut.status, 1);
        assert.equal(cut.calls, 1);
        assert.match(cut.stdout, /withheld/);
        assert.match(cut.stderr, /could not be read; treating the run as closed/);
      }
      annotated(run(t, "anthropic", keys, "done", undefined, { reply: null, exit: 1 }).stdout, "other", "no result");
    });

    // An output that is a stream (an array of messages) is read by its
    // last result, whatever follows it.
    if (job.file === "issue-triage.yml")
      test(`${job.file}, ${name}: a stream's last result decides the run`, (t) => {
        const result = (subtype, text) => ({ type: "result", subtype, is_error: subtype !== "success", num_turns: 1, result: text, usage: {} });
        const stream = (...last) => JSON.stringify([{ type: "system" }, ...last, { type: "assistant", message: {} }]);
        const ok = run(t, "anthropic", { ANTHROPIC_API_KEY: "ak" }, "done", { report: true }, {
          raw: stream(result("error_during_execution", "first"), result("success", "last")),
        });
        assert.equal(ok.status, 0, ok.stdout + ok.stderr);
        assert.match(ok.stdout, /^result: last$/m);
        const failed = run(t, "anthropic", { ANTHROPIC_API_KEY: "ak" }, "done", { report: true }, {
          raw: stream(result("success", "first"), result("error_max_turns", "last")),
        });
        assert.equal(failed.status, 1, failed.stdout + failed.stderr);
        assert.match(failed.stdout, /^subtype: error_max_turns$/m);
      });

    // The run summary carries the model's last message, which the pull
    // request or issue may have steered, so it is printed with workflow
    // commands stopped.
    test(`${job.file}, ${name}: the model's text cannot run workflow commands`, (t) => {
      const r = run(t, "anthropic", { ANTHROPIC_API_KEY: "ak" }, "Done.\n::error::steered\n::add-mask::x");
      assert.equal(r.status, 0, r.stdout + r.stderr);
      const lines = r.stdout.split("\n");
      const begin = lines.findIndex((l) => /^::stop-commands::[0-9a-f]{32}$/.test(l));
      assert.notEqual(begin, -1, r.stdout);
      const token = lines[begin].slice("::stop-commands::".length);
      const end = lines.indexOf(`::${token}::`);
      for (const steered of ["::error::steered", "::add-mask::x"]) {
        const at = lines.indexOf(steered);
        assert.ok(begin < at && at < end, `${steered}: ${r.stdout}`);
      }
    });

    test(`${job.file}, ${name}: the Anthropic provider passes the Anthropic key only`, (t) => {
      const r = run(t, "anthropic", { ANTHROPIC_API_KEY: "ak", OPENCODE_API_KEY: "ok" });
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.equal(r.env.ANTHROPIC_API_KEY, "ak");
      for (const name of ["OPENCODE_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL"]) {
        assert.equal(r.env[name], undefined, name);
      }
      assert.match(r.stdout, /^cost_usd: 0\.5$/m);
      assert.match(r.stdout, /^tokens: input 11, cache read 22, cache write 33, output 44$/m);
    });

    test(`${job.file}, ${name}: OpenCode Go gets its key as a bearer token, and nothing else`, (t) => {
      const r = run(t, "opencode-go", { ANTHROPIC_API_KEY: "ak", OPENCODE_API_KEY: "ok" });
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.equal(r.env.ANTHROPIC_BASE_URL, "https://opencode.ai/inference/go/anthropic");
      assert.equal(r.env.ANTHROPIC_AUTH_TOKEN, "ok");
      assert.equal(r.env.ANTHROPIC_API_KEY, undefined);
      assert.equal(r.env.OPENCODE_API_KEY, undefined);
      for (const alias of ["OPUS", "SONNET", "HAIKU"]) {
        assert.equal(r.env[`ANTHROPIC_DEFAULT_${alias}_MODEL`], "the-model");
      }
      assert.equal(r.env.CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS, "1");
      assert.equal(r.env.ENABLE_TOOL_SEARCH, "false");
      assert.match(r.stdout, /^cost_usd \(Claude prices, not Go's\): 0\.5$/m);
    });

    test(`${job.file}, ${name}: OpenCode Go without its key fails before the CLI starts`, (t) => {
      const r = run(t, "opencode-go", { ANTHROPIC_API_KEY: "ak", OPENCODE_API_KEY: "" });
      assert.equal(r.status, 1);
      assert.match(r.stdout, new RegExp(`${job.provider} is opencode-go but the OPENCODE_API_KEY secret is not set`));
      assert.equal(r.env, null);
    });

    // An unset secret reaches the step as an empty value; the Go key does
    // not stand in for it, and the error points to it only when it is set.
    test(`${job.file}, ${name}: the Anthropic provider without its key fails before the CLI starts`, (t) => {
      const missing = `${job.provider} is anthropic \\(the default\\) but the ANTHROPIC_API_KEY secret is not set; add that secret`;
      const withGo = run(t, "anthropic", { ANTHROPIC_API_KEY: "", OPENCODE_API_KEY: "ok" });
      assert.equal(withGo.status, 1);
      assert.match(
        withGo.stdout,
        new RegExp(`${missing}, or set ${job.provider} to opencode-go to use the OPENCODE_API_KEY secret instead$`, "m"),
      );
      assert.equal(withGo.env, null);
      const neither = run(t, "anthropic", {});
      assert.equal(neither.status, 1);
      assert.match(neither.stdout, new RegExp(`${missing}$`, "m"));
      assert.equal(neither.env, null);
    });
  }
}
