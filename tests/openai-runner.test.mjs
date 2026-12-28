import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { openAIFailure, runOpenAI } from "../.github/scripts/openai-runner.mjs";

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

test("direct runs reject below-minimum turn budgets before starting the model or MCP", async (t) => {
  const { env } = await fixture(t);
  for (const [mode, settings, prefix, min] of [
    ["review", reviewEnv(env), "KIT_REVIEW", 15],
    ["scan", env, "KIT_SECURITY", 4],
    ["verify", env, "KIT_SECURITY", 4],
    ["triage", triageEnv(env), "KIT_TRIAGE", 9],
  ]) {
    const setting = prefix + "_MAX_TURNS";
    await assert.rejects(
      runOpenAI(mode, { ...settings, [setting]: String(min - 1) }, {
        fetchImpl: () => assert.fail("OpenAI must not start"),
        spawnImpl: () => assert.fail("MCP must not start"),
      }),
      (error) => {
        assert.deepEqual(openAIFailure(mode, error), {
          status: 1,
          diagnostic: `Set ${setting} to a whole number from ${min} to 500; cause: other`,
        });
        return true;
      },
    );
    await expectNoResult(env);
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
  await assert.rejects(runOpenAI("triage", triage, {
    fetchImpl() { assert.fail("invalid sweep reached the API"); },
    spawnImpl() { assert.fail("invalid sweep started MCP"); },
  }), { message: "other" });
  await expectNoResult(triage);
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

  for (const invalid of [{ UNKNOWN: "value" }, { DISPATCH_LOG: 1 }, { GITHUB_REF_NAME: "x\0y" }]) {
    server.env = { ...server.env, ...legacy, ...invalid };
    await assert.rejects(
      runOpenAI("triage", { ...triage, MCP_CONFIG: JSON.stringify(config) }, {
        fetchImpl: () => assert.fail("invalid environment reached the API"),
        spawnImpl: () => assert.fail("invalid environment started MCP"),
      }),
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

for (const [mode, configure, setting, names, budget, calls] of [
  ["review", reviewEnv, "KIT_REVIEW_MAX_TURNS", reviewNames, 15, [
    ["Read", ".agents/skills/github-pr-review/SKILL.md"],
    ["show", "base:AGENTS.md"],
    ["show", "base:.agents/skills/review-guidelines/SKILL.md"],
    ["show", "base:.agents/skills/github-pr-review/SKILL.md"],
    ["pr"], ["conversation"], ["inline"], ["reviews"], ["checks"], ["files"], ["diff"],
    ["log"], ["show", "commit"], ["post_report", "Report"],
  ]],
  ["triage", triageEnv, "KIT_TRIAGE_MAX_TURNS", triageNames, 9, [
    ["Read", ".agents/skills/github-issue-triage/SKILL.md"],
    ["view"], ["comments"], ["Read", "AGENTS.md"],
    ["add_label", "feature"], ["add_label", "P2"], ["comment", "Plan"], ["add_label", "triaged"],
  ]],
]) {
  test(`${mode} completes its required tool calls and finishes at the minimum budget`, async (t) => {
    const { env, workspace } = await fixture(t);
    for (const [name, target] of calls) {
      if (name !== "Read") continue;
      const file = path.join(workspace, target);
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, `Fixture guidance for ${target}.\n`);
    }
    const replies = [
      ...calls.map(([name, target], i) =>
        name === "Read" ? output(fn(name, { path: target }, i))
          : output(fn("mcp__agent-kit__" + name, { body: target ?? "", page: null }, i)),
      ),
      answer("Done."),
    ];
    let turn = 0;
    const result = await runOpenAI(mode, { ...configure(env), [setting]: String(budget) }, {
      fetchImpl(_url, { body }) {
        const request = JSON.parse(body);
        const [lastTool, target] = calls[turn++ - 1] ?? [];
        if (lastTool === "Read") {
          assert.equal(toolOutput(request).text, `Fixture guidance for ${target}.\n`);
        }
        if (turn === budget) assert.equal(request.tool_choice, "none");
        return replies.shift();
      },
      spawnImpl: stubMcp(t, names, undefined, { mode }),
    });
    assert.equal(result.num_turns, budget);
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
