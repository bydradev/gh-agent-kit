import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { openAIFailure, runOpenAI } from "../.github/scripts/openai-runner.mjs";
import { ghCalls, gitRepo, root, stubGh } from "./helpers/server.mjs";
import { modelErrorGuard, progressReporter, runStep, stepScript } from "./helpers/workflow.mjs";

const reviewNames =
  "inline_comment pr conversation inline reviews checks issue issue_comments comment_body files diff show log range_diff file_issue post_report".split(
    " ",
  );
const scanResult = { files_reviewed: 1, findings: [] };

function object(properties) {
  return {
    type: "object",
    properties,
    additionalProperties: false,
    required: Object.keys(properties),
  };
}

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "kit-openai-test-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const workspace = path.join(root, "checkout");
  const temp = path.join(root, "runner");
  const scan = path.join(temp, "scan-input");
  const skill = path.join(workspace, ".agents/skills/github-security-scan");
  await Promise.all([fs.mkdir(skill, { recursive: true }), fs.mkdir(scan, { recursive: true })]);
  await Promise.all([
    fs.writeFile(path.join(skill, "SKILL.md"), "Trusted scan skill."),
    fs.writeFile(path.join(workspace, "sample.txt"), "first\ncontext FINDME\nlast\n"),
    fs.writeFile(path.join(scan, "files.txt"), "1\t0\tsample.txt\n-\t-\tbinary.dat\n"),
    fs.writeFile(path.join(scan, "diff.patch"), "diff contents\n"),
    fs.writeFile(path.join(scan, "candidates.json"), '{"findings":[{"id":"F1"},{"id":"F2"}]}'),
    fs.writeFile(path.join(scan, "hidden.txt"), "artifact outside scan list"),
    fs.writeFile(path.join(temp, "secret.txt"), "ambient secret"),
    fs.writeFile(
      path.join(temp, "scan-schema.json"),
      JSON.stringify(
        object({
          files_reviewed: { type: "integer", minimum: 0 },
          findings: {
            type: "array",
            items: object({ severity: { type: "string", enum: ["HIGH", "MEDIUM", "LOW"] } }),
          },
        }),
      ),
    ),
    fs.writeFile(
      path.join(temp, "verify-schema.json"),
      JSON.stringify(
        object({
          verdicts: {
            type: "array",
            items: object({
              id: { type: "string" },
              keep: { type: "boolean" },
              confidence: { type: "integer", minimum: 1, maximum: 10 },
            }),
          },
        }),
      ),
    ),
  ]);
  return {
    workspace,
    temp,
    scan,
    env: {
      GITHUB_WORKSPACE: workspace,
      RUNNER_TEMP: temp,
      SCAN_INPUT: scan,
      SCAN_ALLOWED: "Read,Grep,Glob",
      OPENAI_API_KEY: "fixture-key",
      PROMPT: "Review the synthetic inputs.",
      RESULT: path.join(temp, "result.json"),
    },
  };
}

function output(...items) {
  return Response.json({ status: "completed", output: items });
}

function answer(contents = scanResult) {
  return output({
    type: "message",
    role: "assistant",
    status: "completed",
    phase: "final_answer",
    content: [
      {
        type: "output_text",
        text: typeof contents === "string" ? contents : JSON.stringify(contents),
      },
    ],
  });
}

function fn(name, args, id) {
  return {
    type: "function_call",
    name,
    arguments: JSON.stringify(args),
    call_id: "call_" + id,
    status: "completed",
  };
}

function toolOutput(request) {
  assert.equal(request.input.at(-1).type, "function_call_output");
  return JSON.parse(request.input.at(-1).output);
}

function scanReads(scan, mode = "scan") {
  return [...(mode === "verify" ? ["candidates.json"] : []), "files.txt", "diff.patch"].map(
    (file, index) => output(fn("Read", { path: path.join(scan, file) }, "input" + index)),
  );
}

async function expectNoResult(env) {
  await assert.rejects(fs.stat(env.RESULT), { code: "ENOENT" });
}

async function expectSettingsRejection(mode, settings, expectedError) {
  let fetchAttempts = 0;
  let spawnAttempts = 0;
  await assert.rejects(runOpenAI(mode, settings, {
    fetchImpl() {
      fetchAttempts++;
      throw new Error("OpenAI must not start");
    },
    spawnImpl() {
      spawnAttempts++;
      throw new Error("MCP must not start");
    },
  }), expectedError);
  assert.equal(fetchAttempts, 0, "OpenAI must not start");
  assert.equal(spawnAttempts, 0, "MCP must not start");
  await expectNoResult(settings);
}

test("direct runs reject below-minimum turn budgets before starting the model or MCP", async (t) => {
  const { env } = await fixture(t);
  for (const [mode, settings, prefix, min] of [
    ["review", reviewEnv(env), "KIT_REVIEW", 17],
    ["scan", env, "KIT_SECURITY", 4],
    ["verify", env, "KIT_SECURITY", 4],
    ["triage", triageEnv(env), "KIT_TRIAGE", 10],
  ]) {
    const setting = prefix + "_MAX_TURNS";
    await expectSettingsRejection(
      mode, { ...settings, [setting]: String(min - 1) },
      (error) => {
        assert.deepEqual(openAIFailure(mode, error), {
          status: 1,
          diagnostic: `Set ${setting} to a whole number from ${min} to 500; cause: other`,
        });
        return true;
      },
    );
  }
});

test("requests only the direct endpoint, retains stateless reasoning and confines scan reads", async (t) => {
  const { env, workspace, scan, temp } = await fixture(t);
  await fs.mkdir(path.join(workspace, ".git"));
  await fs.writeFile(path.join(workspace, ".git/config"), "git secret");
  await fs.symlink(path.join(temp, "secret.txt"), path.join(workspace, "link"));
  await fs.symlink(temp, path.join(workspace, "linked-dir"));
  const reason = {
    type: "reasoning",
    id: "rs",
    summary: [],
    encrypted_content: "fixture-encrypted-item",
  };
  const calls = [
    fn("Read", { path: ".git/config" }, 0),
    fn("Read", { path: "link" }, 1),
    fn("Read", { path: "linked-dir/secret.txt" }, 2),
    fn("Read", { path: "../runner/secret.txt" }, 3),
    fn("Read", { path: path.join(scan, "hidden.txt") }, 4),
    fn("Read", { path: path.join(scan, "candidates.json") }, 5),
    fn("Grep", { query: "FINDME" }, 6),
    fn("Glob", { pattern: "**/*.txt" }, 7),
    fn("Glob", { path: scan, pattern: "*" }, 8),
  ];
  const replies = [
    ...calls.map((call, i) => (i === 0 ? output(reason, call) : output(call))),
    ...scanReads(scan),
    answer(),
  ];
  const recorded = [];
  const turns = [];
  const result = await runOpenAI(
    "scan",
    {
      ...env,
      OPENAI_BASE_URL: "https://example.com/",
      KIT_SECURITY_MAX_TURNS: String(replies.length),
    },
    {
      fetchImpl(url, options) {
        assert.equal(url, "https://api.openai.com/v1/responses");
        assert.equal(options.redirect, "manual");
        assert.equal(options.headers.authorization, "Bearer fixture-key");
        const body = JSON.parse(options.body);
        assert.equal(body.store, false);
        assert.equal(body.parallel_tool_calls, false);
        assert.equal(body.model, "gpt-6.2-sol");
        assert.equal(body.reasoning.effort, "xhigh");
        assert.match(body.instructions, /Trusted scan skill/);
        assert.deepEqual(body.include, ["reasoning.encrypted_content"]);
        assert.deepEqual(
          body.tools.map(({ type, name, strict }) => [type, name, strict]),
          [
            ["function", "Read", true],
            ["function", "Grep", true],
            ["function", "Glob", true],
          ],
        );
        assert.equal(body.text.format.strict, true);
        recorded.push(body);
        return replies.shift();
      },
      spawnImpl: () => assert.fail("scan must not start MCP"),
      onScanTurn: (turn) => turns.push(turn),
    },
  );
  assert.deepEqual(recorded[1].input.slice(1, 3), [reason, calls[0]]);
  for (const request of recorded.slice(1, 7))
    assert.match(toolOutput(request).error, /unavailable/);
  assert.deepEqual(toolOutput(recorded[7]).matches, [
    { path: "sample.txt", line: 2, text: "context FINDME" },
  ]);
  assert.deepEqual(toolOutput(recorded[8]).matches, ["sample.txt"]);
  assert.deepEqual(toolOutput(recorded[9]).matches, ["files.txt", "diff.patch"]);
  assert.equal(recorded.at(-1).tool_choice, "none");
  assert.deepEqual(result.structured_output, scanResult);
  assert.deepEqual(turns, recorded.map((_, index) => index + 1));
  assert.deepEqual(JSON.parse(await fs.readFile(env.RESULT, "utf8")), result);
  assert.equal((await fs.stat(env.RESULT)).mode & 0o777, 0o600);
});

test("scan requires complete input coverage, exact counts and schema", async (t) => {
  const { env, scan } = await fixture(t);
  const files = () => scanReads(scan)[0];
  const diff = () => scanReads(scan)[1];
  const cases = [
    { replies: [answer()] },
    {
      replies: [
        files(),
        output(fn("Read", { path: path.join(scan, "diff.patch"), offset: 1 }, 2)),
        answer(),
      ],
    },
    {
      replies: [
        files(),
        output(fn("Read", { path: path.join(scan, "diff.patch"), limit: 1 }, 2)),
        answer(),
      ],
    },
    { replies: [files(), diff(), answer({ ...scanResult, files_reviewed: 0 })] },
    { replies: [files(), diff(), answer({ ...scanResult, findings: [{ severity: "EXTREME" }] })] },
    { replies: [files(), diff(), answer({ ...scanResult, undisclosed: 1 })] },
  ];
  for (const { replies } of cases) {
    await assert.rejects(runOpenAI("scan", env, { fetchImpl: () => replies.shift() }), {
      message: "other",
    });
    await expectNoResult(env);
  }
  const incomplete = [
    files(),
    output(fn("Read", { path: "sample.txt" }, "incomplete-1")),
    output(fn("Grep", { query: "FINDME" }, "incomplete-2")),
  ];
  await assert.rejects(
    runOpenAI(
      "scan",
      { ...env, KIT_SECURITY_MAX_TURNS: "4" },
      {
        fetchImpl: () => {
          assert.ok(incomplete.length, "a forced blind completion should not be sent");
          return incomplete.shift();
        },
      },
    ),
    (error) => error.message === "turn limit" && openAIFailure("scan", error).status === 13,
  );
  assert.equal(incomplete.length, 0);
  const patch = path.join(scan, "diff.patch");
  const paged = [
    files(),
    output(fn("Read", { path: patch, limit: 4 }, 3)),
    output(fn("Read", { path: patch, offset: 4, limit: 4 }, 4)),
    output(fn("Read", { path: patch, offset: 8 }, 5)),
    answer(),
  ];
  assert.deepEqual(
    (await runOpenAI("scan", env, { fetchImpl: () => paged.shift() })).structured_output,
    scanResult,
  );
});

test("verification verifies the complete known candidate set", async (t) => {
  const { env, scan } = await fixture(t);
  const first = { id: "F1", keep: true, confidence: 9 };
  const second = { id: "F2", keep: false, confidence: 1 };
  for (const verdicts of [[first], [first, first], [first, { ...second, id: "F3" }]]) {
    const replies = [...scanReads(scan, "verify"), answer({ verdicts })];
    await assert.rejects(runOpenAI("verify", env, { fetchImpl: () => replies.shift() }), {
      message: "other",
    });
    await expectNoResult(env);
  }
  const verdicts = [second, first];
  const replies = [...scanReads(scan, "verify"), answer({ verdicts })];
  const result = await runOpenAI("verify", { ...env, KIT_SECURITY_MAX_TURNS: "4" }, {
    fetchImpl: () => replies.shift(),
  });
  assert.equal(result.num_turns, 4);
  assert.deepEqual(result.structured_output, { verdicts });
});

test("rejects redirects, refusals, incomplete responses and unauthorized calls", async (t) => {
  const { env } = await fixture(t);
  const cases = [
    [Response.redirect("https://example.com"), "other"],
    [
      Response.json({ status: "incomplete", incomplete_details: { reason: "max_output_tokens" } }),
      "other",
    ],
    [
      Response.json({ error: { message: "fixture private data" } }, { status: 401 }),
      "key or credit",
    ],
    [
      output({
        type: "message",
        role: "assistant",
        status: "completed",
        content: [{ type: "refusal", refusal: "fixture private data" }],
      }),
      "other",
    ],
    [output(fn("Bash", { command: "echo forbidden" }, 1)), "other"],
    [output(fn("Read", { path: "sample.txt", limit: "1" }, 2)), "other"],
    [output(fn("Read", { path: "sample.txt", extra: true }, 3)), "other"],
    [output(fn("Read", { path: "sample.txt" }, 4), fn("Read", { path: "sample.txt" }, 5)), "other"],
    [output({ type: "web_search_call", status: "completed" }), "other"],
  ];
  for (const [response, cause] of cases) {
    let count = 0;
    await assert.rejects(
      runOpenAI("scan", env, {
        fetchImpl: () => {
          count++;
          return response;
        },
      }),
      { message: cause },
    );
    assert.equal(count, 1);
    await expectNoResult(env);
  }
});

function reviewEnv(env) {
  return {
    ...env,
    KIT_REVIEW_MODEL: "gpt-6.2-sol-test",
    KIT_REVIEW_EFFORT: "max",
    REVIEW_ALLOWED: [
      "Read",
      "Grep",
      "Glob",
      ...reviewNames.map((name) => "mcp__agent-kit__" + name),
    ].join(","),
    MCP_CONFIG: JSON.stringify({
      mcpServers: {
        "agent-kit": {
          command: "node",
          args: ["/opt/agent-kit/mcp-server.mjs", "review"],
          env: {
            GH_TOKEN_FILE: path.join(env.RUNNER_TEMP, "gh-token"),
            STATE_FILE: path.join(env.RUNNER_TEMP, "agent-kit-state.json"),
            GITHUB_WORKSPACE: env.GITHUB_WORKSPACE,
          },
        },
      },
    }),
  };
}

function stubMcp(t, names, onSpawn, { closed = false, hang = false, mode = "review" } = {}) {
  return (executable, args, options) => {
    assert.deepEqual(args, ["/opt/agent-kit/mcp-server.mjs", mode]);
    assert.equal(options.env.OPENAI_API_KEY, undefined);
    assert.equal(options.env.GH_TOKEN, undefined);
    assert.equal(options.env.GITHUB_TOKEN, undefined);
    const script = `
      const readline = require("node:readline");
      const fs = require("node:fs");
      const input = readline.createInterface({ input: process.stdin });
      let calls = 0;
      input.on("line", (line) => {
        const { id, method, params } = JSON.parse(line);
        if (id === undefined) return;
        let result;
        if (method === "initialize") result = {
          protocolVersion: params.protocolVersion, serverInfo: { name: "agent-kit" }, capabilities: { tools: {} },
        };
        if (method === "tools/list") result = { tools: ${JSON.stringify(names)}.map((name) => ({
          name, description: name, inputSchema: { type: "object", additionalProperties: false, properties: {
            body: { type: "string" }, page: { type: "integer" },
          }, required: ["body"] },
        })) };
        if (method === "tools/call") {
          if (${hang}) return;
          fs.writeFileSync(process.env.STATE_FILE, JSON.stringify({ closed: ${closed} }));
          result = { content: [{ type: "text", text: JSON.stringify({ ...params, calls: ++calls }) }] };
        }
        process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
      });
    `;
    const child = spawn(executable, ["-e", script], options);
    const exit = new Promise((resolve) => child.once("exit", resolve));
    t.after(async () => {
      if (child.exitCode === null && child.signalCode === null) {
        await Promise.race([
          exit,
          new Promise((_, reject) => {
            setTimeout(() => reject(new Error("MCP child still running")), 1000).unref();
          }),
        ]);
      }
    });
    onSpawn?.(child);
    return child;
  };
}

const triageNames = [
  "view", "comments", "comment_body", "search", "read_issue",
  "open_prs", "info", "add_label", "remove_label", "comment",
];

function triageEnv(env) {
  return {
    ...env,
    RESULT: path.join(env.RUNNER_TEMP, "triage-result.json"),
    TRIAGE_ALLOWED: [
      "Read",
      "Grep",
      "Glob",
      ...triageNames.map((name) => "mcp__agent-kit__" + name),
    ].join(","),
    MCP_CONFIG: JSON.stringify({
      mcpServers: {
        "agent-kit": {
          command: "node",
          args: ["/opt/agent-kit/mcp-server.mjs", "triage"],
          env: {
            GH_TOKEN_FILE: path.join(env.RUNNER_TEMP, "gh-token"),
            STATE_FILE: path.join(env.RUNNER_TEMP, "agent-kit-state.json"),
            TRIAGE_ISSUE: "8",
            TRIAGE_EVENT: "dispatch",
          },
        },
      },
    }),
  };
}

test("review and single-issue triage requests use their phase defaults when settings are omitted", async (t) => {
  const { env } = await fixture(t);
  const review = reviewEnv(env);
  delete review.KIT_REVIEW_MODEL;
  delete review.KIT_REVIEW_EFFORT;

  for (const [mode, settings, names, effort] of [
    ["review", review, reviewNames, "high"],
    ["triage", triageEnv(env), triageNames, "medium"],
  ]) {
    const result = await runOpenAI(mode, settings, {
      fetchImpl(_url, { body }) {
        const request = JSON.parse(body);
        assert.equal(request.model, "gpt-6.2-sol");
        assert.equal(request.reasoning.effort, effort);
        return answer("Done.");
      },
      spawnImpl: stubMcp(t, names, undefined, { mode }),
    });
    assert.equal(result.num_turns, 1);
  }
});

test("the OpenAI runner refuses retired sweep configuration before starting the MCP server or any API call", async (t) => {
  const { env } = await fixture(t);
  const triage = triageEnv(env);
  const config = JSON.parse(triage.MCP_CONFIG);
  config.mcpServers["agent-kit"].args[1] = "sweep";
  triage.MCP_CONFIG = JSON.stringify(config);
  triage.TRIAGE_ALLOWED = "mcp__agent-kit__list_eligible,mcp__agent-kit__dispatch";
  await expectSettingsRejection("triage", triage, (error) => {
    assert.deepEqual(openAIFailure("triage", error), {
      status: 1,
      diagnostic: "OpenAI sweep mode was retired. Start a new sweep on a ref with the updated issue-triage workflow; cause: other",
    });
    return true;
  });
  config.mcpServers["agent-kit"].args[1] = "unexpected";
  triage.MCP_CONFIG = JSON.stringify(config);
  await expectSettingsRejection("triage", triage, (error) => {
    assert.deepEqual(openAIFailure("triage", error), {
      status: 1,
      diagnostic: "OpenAI Responses did not complete; cause: other",
    });
    return true;
  });
});

test("individual triage accepts legacy workflow variables without passing them to MCP", async (t) => {
  const { env } = await fixture(t);
  const triage = triageEnv(env);
  const config = JSON.parse(triage.MCP_CONFIG);
  const server = config.mcpServers["agent-kit"];
  const legacy = {
    ELIGIBLE_ISSUES: path.join(env.RUNNER_TEMP, "eligible-issues"),
    DISPATCH_LOG: path.join(env.RUNNER_TEMP, "dispatch-log"),
    DISPATCH_QUEUE: path.join(env.RUNNER_TEMP, "dispatch-queue"),
    GITHUB_REF_NAME: "main",
  };
  Object.assign(server.env, legacy);
  const spawn = stubMcp(t, triageNames, undefined, { mode: "triage" });
  const result = await runOpenAI("triage", { ...triage, MCP_CONFIG: JSON.stringify(config) }, {
    fetchImpl: () => answer("Done."),
    spawnImpl(executable, args, options) {
      assert.equal(options.env.TRIAGE_ISSUE, "8");
      for (const name of Object.keys(legacy)) assert.equal(options.env[name], undefined, name);
      return spawn(executable, args, options);
    },
  });
  assert.equal(result.num_turns, 1);
  await fs.unlink(triage.RESULT);

  for (const invalid of [{ UNKNOWN: "value" }, { DISPATCH_LOG: 1 }, { GITHUB_REF_NAME: "x\0y" }]) {
    server.env = { ...server.env, ...legacy, ...invalid };
    await expectSettingsRejection(
      "triage", { ...triage, MCP_CONFIG: JSON.stringify(config) },
      { message: "other" },
    );
    for (const name of Object.keys(invalid)) delete server.env[name];
  }
});

test("retries a transient request without replaying a GitHub tool or logging final prose", async (t) => {
  const { env } = await fixture(t);
  const post = fn("mcp__agent-kit__post_report", { body: "report", page: null }, 1);
  const reports = [];
  const waits = [];
  const replies = [
    output(post),
    Response.json({ error: { code: "server_error" } }, { status: 503 }),
    answer("fixture private final text"),
  ];
  const result = await runOpenAI("review", reviewEnv(env), {
    fetchImpl(_url, { body }) {
      reports.push(body);
      return replies.shift();
    },
    spawnImpl: stubMcp(t, [...reviewNames, "dispatch"]),
    wait: async (ms) => {
      waits.push(ms);
    },
  });
  assert.equal(reports.length, 3);
  assert.equal(reports[1], reports[2]);
  assert.deepEqual(waits, [5000]);
  const first = JSON.parse(reports[0]);
  assert.match(first.instructions, /OpenAI Responses \(gpt-6.2-sol-test\)/);
  assert.equal(first.reasoning.effort, "max");
  assert.equal(
    first.tools.some(({ name }) => name.includes("dispatch")),
    false,
  );
  const postTool = first.tools.find(({ name }) => name === post.name);
  assert.deepEqual(postTool.parameters.properties.page.type, ["integer", "null"]);
  const posted = JSON.parse(toolOutput(JSON.parse(reports[2])).content[0].text);
  assert.deepEqual(posted, { name: "post_report", arguments: { body: "report" }, calls: 1 });
  assert.equal(result.num_turns, 2);
  assert.doesNotMatch(await fs.readFile(env.RESULT, "utf8"), /fixture private/);
});

const boundaryRepo = "acme/widgets";
const readGuidance = (file) => ["Read", { path: file, offset: null, limit: null }];
const guidance = (file) => `Fixture guidance for ${file}.\n`;

async function runBudgetFixture(mode, settings, budget, calls, gh, extraMcpEnv = {}) {
  const config = JSON.parse(settings.MCP_CONFIG);
  const serverEnv = config.mcpServers["agent-kit"].env;
  Object.assign(serverEnv, extraMcpEnv, {
    GITHUB_REPOSITORY: boundaryRepo,
    GITHUB_RUN_ID: "1001",
    GITHUB_RUN_ATTEMPT: "1",
  });
  await fs.writeFile(serverEnv.GH_TOKEN_FILE, "fixture-token", { mode: 0o600 });
  let turn = 0;
  const result = await runOpenAI(mode, {
    ...settings,
    MCP_CONFIG: JSON.stringify(config),
    [mode === "review" ? "KIT_REVIEW_MAX_TURNS" : "KIT_TRIAGE_MAX_TURNS"]: String(budget),
  }, {
    signal: AbortSignal.timeout(30_000),
    spawnImpl(executable, args, options) {
      assert.deepEqual(args, ["/opt/agent-kit/mcp-server.mjs", mode]);
      return spawn(executable, [path.join(root, ".github/scripts/mcp-server.mjs"), mode], {
        ...options,
        env: {
          ...options.env,
          PATH: [gh.bin, process.env.PATH].join(path.delimiter),
          GH_STUB_RULES: gh.rulesFile,
          GH_STUB_LOG: gh.log,
        },
      });
    },
    fetchImpl(_url, { body }) {
      const request = JSON.parse(body);
      if (turn > 0) {
        const [lastTool, lastArgs, checkText] = calls[turn - 1];
        const reply = toolOutput(request);
        if (lastTool === "Read") {
          assert.equal(reply.text, guidance(lastArgs.path));
        } else {
          assert.ok(!reply.isError, `${lastTool}: ${JSON.stringify(reply)}`);
          assert.ok(reply.content[0].text, lastTool);
          checkText?.(reply.content[0].text);
        }
      }
      if (turn === calls.length) {
        assert.equal(request.tool_choice, turn + 1 === budget ? "none" : "auto");
        return answer("Done.");
      }
      const [tool, args] = calls[turn++];
      const name = tool === "Read" ? tool : "mcp__agent-kit__" + tool;
      const definition = request.tools.find((entry) => entry.name === name);
      assert.equal(definition.strict, true);
      assert.deepEqual(Object.keys(args).sort(), definition.parameters.required.toSorted(), name);
      return output(fn(name, args, turn));
    },
  });
  assert.equal(turn, calls.length);
  assert.equal(result.num_turns, calls.length + 1);
}

for (const linked of [false, true]) {
  test(`review completes with a 17-turn budget ${linked ? "with" : "without"} a linked issue`, async (t) => {
    const { env, temp } = await fixture(t);
    const { dir, git, commit } = gitRepo(t);
    const skill = ".agents/skills/github-pr-review/SKILL.md";
    const baseFiles = ["AGENTS.md", ".agents/skills/review-guidelines/SKILL.md", skill];
    for (const file of baseFiles) commit(file, guidance(file), `Add ${file}`);
    const base = git("rev-parse", "HEAD");
    git("update-ref", "refs/remotes/origin/main", base);
    const head = commit("sample.txt", "A change to review.\n", "Update sample");
    const pr = { number: 7, title: "Fixture PR", body: linked ? "Closes #12" : "A change to review.", state: "open",
      user: { login: "maintainer" }, draft: false, base: { ref: "main", sha: base }, head: { sha: head } };
    const issue = { number: 12, title: "Fixture issue", body: "Update the sample.", state: "open",
      user: { login: "maintainer" } };
    const comment = { id: 25, body: "## Triage\n\nCover the sample change.", user: { login: "github-actions[bot]", type: "Bot" } };
    const gh = stubGh(temp, [
      { match: "^api --method GET repos/acme/widgets/pulls/7$", stdout: pr },
      { match: "^api --method GET repos/acme/widgets/(issues/7/comments|pulls/7/(comments|reviews))[?]", stdout: [] },
      { match: "^api --paginate --slurp repos/acme/widgets/commits/.*/check-runs[?]", stdout: [{ check_runs: [] }] },
      { match: "^api -X POST repos/acme/widgets/issues/7/comments ", stdout: "https://example.com/report" },
      ...(linked ? [
        { match: "^api --method GET repos/acme/widgets/issues/12$", stdout: issue },
        { match: "^api --method GET repos/acme/widgets/issues/12/comments[?]", stdout: [comment] },
        { match: "^api --method GET repos/acme/widgets/collaborators/maintainer/permission$", stdout: { permission: "write" } },
      ] : []),
    ]);
    const report = "## Review R1: No blocking findings\n\nReviewed the fixture.";
    const calls = [
      readGuidance(skill),
      ...baseFiles.map((file) => ["show", { ref: "origin/main", path: file, page: null }]),
      ["pr", { page: null }, (text) => assert.deepEqual(JSON.parse(text).closes, linked ? ["#12"] : [])],
      ...["conversation", "inline", "reviews"].map((tool) => [tool, { start: null }]),
      ["checks", { page: null }],
      ...(linked ? [
        ["issue", { number: issue.number, page: null }, (text) => {
          const { number, title, body } = JSON.parse(text);
          assert.deepEqual({ number, title, body }, { number: issue.number, title: issue.title, body: issue.body });
        }],
        ["issue_comments", { number: issue.number, start: null }, (text) => {
          const { items, next_start } = JSON.parse(text);
          assert.equal(next_start, null);
          assert.deepEqual(items.map(({ id, body }) => ({ id, body })), [{ id: comment.id, body: comment.body }]);
        }],
      ] : []),
      ["files", { page: null }],
      ["diff", { path: "sample.txt", page: null }],
      ["log", { range: "origin/main..HEAD", page: null }],
      ["show", { ref: head, path: null, page: null }],
      ["post_report", { body: report }],
    ];
    await runBudgetFixture("review", reviewEnv({ ...env, GITHUB_WORKSPACE: dir }), 17, calls, gh,
      { PR: "7", BASE: "main", HEAD_SHA: head });
    const writes = ghCalls(gh).filter(({ args }) => args.includes("POST"));
    assert.equal(writes.length, 1);
    assert.ok(writes[0].stdin.startsWith(report + "\n\n"));
    assert.ok(writes[0].stdin.includes(`Head reviewed: ${head}`));
    assert.ok(writes[0].stdin.includes(`Closes reviewed: ${linked ? "#12" : "none"}\n`));
  });
}

for (const initialLabels of [[], ["needs-triage"]]) {
  test(`triage completes with a ten-turn budget and initial labels ${JSON.stringify(initialLabels)}`, async (t) => {
    const { env, workspace, temp } = await fixture(t);
    const skill = ".agents/skills/github-issue-triage/SKILL.md";
    for (const file of [skill, "AGENTS.md"]) {
      const target = path.join(workspace, file);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, guidance(file));
    }
    const issue = { number: 8, title: "Fixture issue", body: "A change to plan.", state: "open",
      user: { login: "maintainer", type: "User" }, labels: initialLabels.map((name) => ({ name })) };
    const gh = stubGh(temp, [
      { match: "^api --method GET repos/acme/widgets/issues/8$", stdout: issue },
      { match: "^api --method GET repos/acme/widgets/issues/8/comments[?]", stdout: [] },
      { match: "^issue edit 8 --repo acme/widgets --(add|remove)-label " },
      { match: "^api -X POST repos/acme/widgets/issues/8/comments ", stdout: "https://example.com/plan" },
    ]);
    const plan = "## Triage\n\nPlan the fixture change.";
    const calls = [
      readGuidance(skill), ["view", { page: null }], ["comments", { start: null }], readGuidance("AGENTS.md"),
      ["add_label", { label: "feature" }], ["add_label", { label: "P2" }], ["comment", { body: plan }],
      ["add_label", { label: "triaged" }],
      ...initialLabels.map((label) => ["remove_label", { label }]),
    ];
    await runBudgetFixture("triage", triageEnv(env), 10, calls, gh);
    const writes = ghCalls(gh).filter(({ args }) => args[0] === "issue" || args.includes("POST"));
    assert.deepEqual(writes.map(({ args }) => args[0] === "issue" ? args.slice(-2) : "comment"), [
      ["--add-label", "feature"], ["--add-label", "P2"], "comment", ["--add-label", "triaged"],
      ...initialLabels.map((label) => ["--remove-label", label]),
    ]);
    assert.ok(writes[2].stdin.startsWith(plan + "\n\n"));
  });
}

test("rejects duplicate calls, untrusted MCP configuration and closed state", async (t) => {
  const { env } = await fixture(t);
  const review = reviewEnv(env);
  const post = fn("mcp__agent-kit__post_report", { body: "report" }, 1);

  const invalid = JSON.parse(review.MCP_CONFIG);
  invalid.mcpServers["agent-kit"].env.OPENAI_API_KEY = "must not be forwarded";
  await assert.rejects(
    runOpenAI(
      "review",
      { ...review, MCP_CONFIG: JSON.stringify(invalid) },
      {
        spawnImpl: () => assert.fail("MCP must not start with a non-allowlisted environment"),
      },
    ),
    { message: "other" },
  );

  await assert.rejects(
    runOpenAI("review", review, {
      fetchImpl: () => output(post),
      spawnImpl: stubMcp(t, reviewNames),
    }),
    { message: "other" },
  );

  let calls = 0;
  await assert.rejects(
    runOpenAI("review", review, {
      fetchImpl: () => {
        calls++;
        return output(post);
      },
      spawnImpl: stubMcp(t, reviewNames, undefined, { closed: true }),
    }),
    (error) => {
      assert.equal(error.message, "closed");
      assert.deepEqual(openAIFailure("review", error), { status: 1 });
      return true;
    },
  );
  assert.equal(calls, 1);
  await expectNoResult(env);
});

test("stops the MCP process when the run is interrupted", async (t) => {
  const { env } = await fixture(t);
  const controller = new AbortController();
  let child;
  let requested = false;
  await assert.rejects(
    runOpenAI("review", reviewEnv(env), {
      signal: controller.signal,
      fetchImpl: () => {
        requested = true;
        setImmediate(() => controller.abort());
        return output(fn("mcp__agent-kit__post_report", { body: "report" }, 1));
      },
      spawnImpl: stubMcp(
        t,
        reviewNames,
        (value) => {
          child = value;
        },
        { hang: true },
      ),
    }),
    (error) =>
      error.message === "runner shutdown or cancel" && openAIFailure("review", error).status === 15,
  );
  assert.ok(requested);
  if (child.signalCode === null) await new Promise((resolve) => child.once("exit", resolve));
  assert.equal(child.signalCode, "SIGKILL");
  await expectNoResult(env);
});

test("model access and feature guidance is actionable, redacted and never retried", async (t) => {
  const { env } = await fixture(t);
  const privateText = "fixture-sensitive-data\n::warning::untrusted annotation";
  const cases = [
    {
      status: 404,
      code: "model_not_found",
      match: /KIT_SECURITY_MODEL.*available.*OPENAI_API_KEY/,
    },
    {
      status: 400,
      code: "unsupported_value",
      param: "reasoning.effort",
      match: /KIT_SECURITY_EFFORT.*KIT_SECURITY_MODEL/,
    },
    {
      status: 400,
      code: null,
      param: "reasoning.effort",
      match: /KIT_SECURITY_EFFORT.*KIT_SECURITY_MODEL/,
    },
    {
      status: 400,
      code: "unsupported_parameter",
      param: "tools[0].type",
      match: /KIT_SECURITY_MODEL.*function calling and strict structured outputs/,
    },
    {
      status: 400,
      code: "unsupported_value",
      param: "text.format.type",
      match: /KIT_SECURITY_MODEL.*strict structured outputs/,
    },
    {
      status: 400,
      code: "invalid_json_schema",
      param: "text.format.schema",
      match: /rejected a kit schema.*KIT_SECURITY_MODEL/,
    },
    { status: 400, code: "unsupported_value", match: /KIT_SECURITY_MODEL and KIT_SECURITY_EFFORT/ },
    {
      status: 400,
      code: "arbitrary_provider_code",
      param: privateText,
      match: /OpenAI Responses did not complete/,
    },
  ];
  for (const { status, code, param, match } of cases) {
    let requests = 0;
    await assert.rejects(
      runOpenAI(
        "scan",
        { ...env, KIT_SECURITY_MODEL: "fixture-private-model" },
        {
          fetchImpl: () => {
            requests++;
            return Response.json(
              { error: { code, param, type: "invalid_request_error", message: privateText } },
              {
                status,
                headers: { "retry-after": "1" },
              },
            );
          },
          wait: () => assert.fail("non-transient model rejection must not be retried"),
        },
      ),
      (error) => {
        const diagnostic = openAIFailure("scan", error);
        assert.equal(diagnostic.status, 1);
        assert.match(diagnostic.diagnostic, match);
        assert.match(diagnostic.diagnostic, /; cause: other$/);
        assert.doesNotMatch(diagnostic.diagnostic, /fixture-|\n|::/);
        return true;
      },
    );
    assert.equal(requests, 1);
    await expectNoResult(env);
  }
});

test("rejects ultra before making a request and identifies the hosted effort setting", async (t) => {
  const { env } = await fixture(t);
  await assert.rejects(
    runOpenAI(
      "triage",
      { ...env, KIT_TRIAGE_EFFORT: "ultra" },
      {
        fetchImpl: () => assert.fail("unsupported effort must not reach OpenAI"),
        spawnImpl: () => assert.fail("unsupported effort must not start MCP"),
      },
    ),
    (error) => {
      assert.deepEqual(openAIFailure("triage", error), {
        status: 1,
        diagnostic: "Set KIT_TRIAGE_EFFORT to low, medium, high, xhigh or max; cause: other",
      });
      return true;
    },
  );
});

test("the CLI sends plain, actionable diagnostics to stderr", async (t) => {
  const { env } = await fixture(t);
  const runner = new URL("../.github/scripts/openai-runner.mjs", import.meta.url);
  const completed = spawnSync(process.execPath, [fileURLToPath(runner), "triage"], {
    encoding: "utf8",
    env: { ...env, KIT_TRIAGE_EFFORT: "ultra" },
  });
  assert.equal(completed.status, 1, completed.stderr);
  assert.equal(completed.stdout, "");
  assert.equal(
    completed.stderr,
    "Set KIT_TRIAGE_EFFORT to low, medium, high, xhigh or max; cause: other\n",
  );
});

test("hard quota codes on HTTP 429 report key or credit without retrying", async (t) => {
  const { env } = await fixture(t);
  for (const error of [
    { code: "insufficient_quota" },
    { type: "billing_hard_limit_reached" },
    { code: "billing_not_active" },
    { code: "credit_balance_exhausted" },
    { code: "api_key_spend_limit_exceeded" },
    { code: "project_spend_limit_exceeded" },
    { code: "organization_spend_limit_exceeded" },
    { code: "organization_usage_limit_exceeded" },
  ]) {
    let requests = 0;
    await assert.rejects(
      runOpenAI("scan", env, {
        fetchImpl: () => {
          requests++;
          return Response.json({ error }, { status: 429, headers: { "retry-after": "1" } });
        },
        wait: () => assert.fail("hard quota failures must not be retried"),
      }),
      (failure) => openAIFailure("scan", failure).status === 10,
      JSON.stringify(error),
    );
    assert.equal(requests, 1);
    await expectNoResult(env);
  }
});

test("unknown quota codes and temporary HTTP errors respect the no-retry header and retry bound", async (t) => {
  const { env } = await fixture(t);
  for (const [httpStatus, code, status] of [
    [429, "token_quota_exceeded", 11],
    [429, "project_spend_limit_exceeded_fixture", 11],
    [503, "server_error", 12],
  ]) {
    for (const skipRetry of [true, false]) {
      const requests = [];
      const delays = [];
      await assert.rejects(
        runOpenAI("scan", env, {
          fetchImpl: (url, { body }) => {
            requests.push(body);
            const headers = { "retry-after": "1" };
            if (skipRetry) headers["x-should-retry"] = "false";
            return Response.json({ error: { code } }, { status: httpStatus, headers });
          },
          wait: async (delay) => delays.push(delay),
        }),
        (error) => openAIFailure("scan", error).status === status,
      );
      assert.deepEqual(delays, skipRetry ? [] : [1_000]);
      assert.deepEqual(requests, skipRetry ? [requests[0]] : [requests[0], requests[0]]);
    }
  }
  await expectNoResult(env);
});

test("maps public workflow failure statuses and suppresses native child exceptions", async (t) => {
  const { env } = await fixture(t);
  for (const [status, expected, cause] of [
    [401, 10, "key or credit"],
    [429, 11, "rate limit"],
    [503, 12, "provider overload or server error"],
  ]) {
    await assert.rejects(
      runOpenAI("scan", env, {
        fetchImpl: () =>
          Response.json(
            { error: { message: "sensitive" } },
            {
              status,
              headers: { "retry-after": "3600" },
            },
          ),
        wait: () => assert.fail("wait beyond the retry bound"),
      }),
      (error) => {
        assert.deepEqual(openAIFailure("scan", error), {
          status: expected,
          diagnostic: "OpenAI Responses did not complete; cause: " + cause,
        });
        return true;
      },
    );
  }
  const deadline = new AbortController();
  const budget = t.mock.method(AbortSignal, "timeout", () => deadline.signal);
  try {
    await assert.rejects(
      runOpenAI("scan", env, {
        fetchImpl: () => {
          deadline.abort(new Error("sensitive timeout data"));
          throw deadline.signal.reason;
        },
      }),
      (error) => {
        assert.deepEqual(openAIFailure("scan", error), {
          status: 14,
          diagnostic: "OpenAI Responses did not complete; cause: time budget",
        });
        return true;
      },
    );
  } finally {
    budget.mock.restore();
  }

  const initialFailure = new Error("private child error at repository path");
  await assert.rejects(
    runOpenAI("review", reviewEnv(env), {
      spawnImpl: () => {
        throw initialFailure;
      },
      fetchImpl: () => assert.fail("OpenAI must not be called with a broken MCP child"),
    }),
    (error) => {
      assert.deepEqual(openAIFailure("review", error), {
        status: 1,
        diagnostic: "OpenAI Responses did not complete; cause: other",
      });
      return true;
    },
  );
});

for (const aliasOf of ["neither", "runner temp", "checkout"]) {
  for (const existing of [false, true]) {
    const files = existing ? "existing progress files" : "fresh progress files";
    test(`scan progress rejects overlapping runner temp (${aliasOf} aliased, ${files})`, async (t) => {
      const { env, workspace, temp } = await fixture(t);
      const nested = path.join(workspace, "nested");
      await fs.rename(temp, nested);
      const alias = path.join(path.dirname(workspace), "alias");
      let checkout = workspace;
      let runnerTemp = nested;
      if (aliasOf === "runner temp") {
        await fs.symlink(workspace, alias, "dir");
        runnerTemp = path.join(alias, "nested");
      } else if (aliasOf === "checkout") {
        await fs.symlink(path.dirname(workspace), alias, "dir");
        checkout = path.join(alias, path.basename(workspace));
      }
      const progress = [
        [path.join(nested, "openai-completed-turns"), "preserved counter\n"],
        [path.join(nested, "openai-completed-turns.backoff"), "preserved backoff\n"],
      ];
      if (existing) {
        for (const [file, contents] of progress) await fs.writeFile(file, contents);
      }
      const before = (await fs.readdir(nested)).sort();
      let requests = 0;
      await assert.rejects(
        runOpenAI("scan", {
          ...env,
          GITHUB_WORKSPACE: checkout,
          RUNNER_TEMP: runnerTemp,
          SCAN_INPUT: path.join(runnerTemp, "scan-input"),
          RESULT: path.join(runnerTemp, "result.json"),
        }, {
          reportScanProgress: true,
          fetchImpl: () => {
            requests++;
            return answer();
          },
        }),
        { message: "other" },
      );
      assert.equal(requests, 0);
      for (const [file, contents] of progress) {
        if (existing) assert.equal(await fs.readFile(file, "utf8"), contents);
        else await assert.rejects(fs.stat(file), { code: "ENOENT" });
      }
      assert.deepEqual((await fs.readdir(nested)).sort(), before);
    });
  }
}

test("a pending OpenAI retry counts once after its response body completes", { timeout: 5000 }, async (t) => {
  const { env, scan } = await fixture(t);
  const [first, second, ...rest] = [...scanReads(scan), answer()];
  const readingBody = Promise.withResolvers();
  const releaseFirstChunk = Promise.withResolvers();
  const readingRemainder = Promise.withResolvers();
  const releaseBody = Promise.withResolvers();
  const payload = new Uint8Array(await second.arrayBuffer());
  const midpoint = Math.floor(payload.length / 2);
  const turns = [];
  const backoffs = [];
  let calls = 0;
  const run = runOpenAI("scan", env, {
    onScanTurn: (turn) => turns.push(turn),
    onScanBackoff: (ms, completedTurns) => backoffs.push([ms, completedTurns]),
    wait: async () => assert.deepEqual(turns, [1]),
    fetchImpl: () => {
      calls++;
      if (calls === 1) return first;
      if (calls === 2) return Response.json({}, { status: 503, headers: { "retry-after": "1" } });
      if (calls === 3) {
        let firstChunk = true;
        return new Response(new ReadableStream({
          async pull(controller) {
            if (firstChunk) {
              firstChunk = false;
              readingBody.resolve();
              await releaseFirstChunk.promise;
              controller.enqueue(payload.slice(0, midpoint));
              return;
            }
            readingRemainder.resolve();
            await releaseBody.promise;
            controller.enqueue(payload.slice(midpoint));
            controller.close();
          },
        }, { highWaterMark: 0 }), { status: second.status, headers: second.headers });
      }
      return rest.shift();
    },
  });
  try {
    await Promise.race([readingBody.promise, run]);
    assert.equal(calls, 3);
    assert.deepEqual(backoffs, [[1000, 1]]);
    assert.deepEqual(turns, [1]);
    releaseFirstChunk.resolve();
    await Promise.race([readingRemainder.promise, run]);
    assert.deepEqual(turns, [1]);
  } finally {
    releaseFirstChunk.resolve();
    releaseBody.resolve();
  }
  assert.deepEqual((await run).structured_output, scanResult);
  assert.deepEqual(turns, [1, 2, 3]);
});

test("the real scan progress publisher writes turns and bounded backoff for the watcher", async (t) => {
  const { env, scan, temp } = await fixture(t);
  const [first, second, final] = [...scanReads(scan), answer()];
  const counter = path.join(temp, "openai-completed-turns");
  const backoff = counter + ".backoff";
  const readCounter = () => fs.readFile(counter, "utf8");
  let calls = 0;
  let validatedWaits = 0;
  const before = Math.floor(Date.now() / 1000);
  const result = await runOpenAI("scan", env, {
    reportScanProgress: true,
    wait: async (ms) => {
      assert.equal(calls, 2);
      assert.equal(ms, 60_000);
      assert.equal(await readCounter(), "1\n");
      const value = await fs.readFile(backoff, "utf8");
      assert.match(value, /^1 \d+ \d+\n$/);
      const [, from, until] = value.trim().split(" ").map(Number);
      assert.ok(from >= before && from <= Math.floor(Date.now() / 1000));
      assert.equal(until - from, 60);
      validatedWaits++;
    },
    fetchImpl: async () => {
      calls++;
      assert.equal(await readCounter(), ["0\n", "1\n", "1\n", "2\n"][calls - 1]);
      if (calls === 1) return first;
      if (calls === 2) return Response.json({}, { status: 503, headers: { "retry-after": "60" } });
      if (calls === 3) {
        assert.equal(validatedWaits, 1);
        return second;
      }
      return final;
    },
  });
  assert.equal(calls, 4);
  assert.equal(validatedWaits, 1);
  assert.equal(await readCounter(), "3\n");
  assert.deepEqual(result.structured_output, scanResult);
});

for (const mode of ["scan", "verify"]) {
  test("the hosted OpenAI " + mode + " step enables the real turn counter", async (t) => {
    const { env, temp: fixtureTemp } = await fixture(t);
    const temp = await fs.realpath(fixtureTemp);
    const scan = path.join(temp, "scan-input");
    const resultPath = path.join(temp, "result.json");
    const file = "security-scan.yml";
    const name = mode === "scan" ? "Run the scan on OpenAI" : "Verify the candidate findings on OpenAI";
    const result = mode === "scan" ? scanResult : {
      verdicts: [
        { id: "F1", keep: true, confidence: 9 },
        { id: "F2", keep: false, confidence: 8 },
      ],
    };
    const replies = await Promise.all([...scanReads(scan, mode), answer(result)].map((r) => r.text()));
    const counter = path.join(temp, "openai-completed-turns");
    const transport = path.join(temp, "responses-stub.mjs");
    const held = path.join(temp, "held");
    const source = new URL("../.github/scripts/openai-runner.mjs", import.meta.url);
    await fs.copyFile(source, path.join(temp, "openai-runner.mjs"));
    await fs.writeFile(transport, `
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import https from "node:https";
import { Readable } from "node:stream";
const replies = ${JSON.stringify(replies)};
let turn = 0;
https.request = (url, options, respond) => {
  assert.equal(String(url), "https://api.openai.com/v1/responses");
  assert.equal(options.method, "POST");
  assert.equal(fs.readFileSync(${JSON.stringify(counter)}, "utf8").trim(), String(turn));
  const request = new EventEmitter();
  request.end = (body) => {
    assert.equal(JSON.parse(body).text.format.name, ${JSON.stringify(mode)});
    const reply = replies[turn++];
    assert.ok(reply, "unexpected Responses request");
    const response = Readable.from([Buffer.from(reply)]);
    response.statusCode = 200;
    response.headers = { "content-type": "application/json" };
    respond(response);
  };
  return request;
};
`);
    modelErrorGuard(temp, file);
    progressReporter(temp);
    const completed = runStep(path.dirname(temp), stepScript(file, name), {
      ...env,
      RUNNER_TEMP: temp,
      SCAN_INPUT: scan,
      RESULT: resultPath,
      HELD: held,
      CANDIDATES: mode === "verify" ? "2" : "",
      PROGRESS_PHASE: mode === "verify" ? "verification" : "scan",
      NODE_OPTIONS: "--import=" + pathToFileURL(transport).href,
    });
    assert.equal(completed.status, 0, completed.stdout + completed.stderr + (await fs.readFile(held, "utf8").catch(() => "")));
    assert.equal((await fs.readFile(counter, "utf8")).trim(), String(replies.length));
    assert.deepEqual(JSON.parse(await fs.readFile(resultPath, "utf8")).structured_output, result);
  });
}
