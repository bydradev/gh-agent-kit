import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { runOpenAI } from "../.github/scripts/openai-runner.mjs";
import { ghCalls, gitRepo, root, stubGh, tempDir } from "./helpers/server.mjs";
import { runStep, stepScript } from "./helpers/workflow.mjs";

const server = path.join(root, ".github/scripts/mcp-server.mjs");
const repoName = "acme/widgets";
const fakeToken = "fixture-github-token";
const fakeKey = "fixture-openai-key";
const model = "gpt-6.2-sol";
const settingsStep = "Write the model's settings and the MCP server's configuration";

function stepEnv(file) {
  return Object.fromEntries(
    fs
      .readFileSync(file, "utf8")
      .trimEnd()
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const separator = line.indexOf("=");
        return [line.slice(0, separator), line.slice(separator + 1)];
      }),
  );
}

function fixture(t, scope) {
  const review = scope === "review";
  const { dir, git, commit } = gitRepo(t);
  const base = commit("widget.txt", "base\n", "base");
  git("update-ref", "refs/remotes/origin/main", base);
  const head = commit("widget.txt", "fixture\n", "update");
  const temp = tempDir(t);
  const settingsFile = path.join(temp, "github-env");
  fs.writeFileSync(settingsFile, "");
  const gh = stubGh(temp, [
    {
      match: "^api --method GET repos/acme/widgets/pulls/7$",
      stdout: {
        number: 7,
        title: "Fixture pull request",
        body: "Review this fixture.",
        base: { ref: "main", sha: base },
        head: { sha: head },
        user: { login: "maintainer" },
        state: "open",
        draft: false,
      },
    },
    {
      match: "^api --method GET repos/acme/widgets/issues/8$",
      stdout: {
        number: 8,
        title: "Fixture issue",
        body: "Triage this fixture.",
        user: { login: "maintainer", type: "User" },
        state: "open",
      },
    },
  ]);
  const common = {
    RUNNER_TEMP: temp,
    GITHUB_WORKSPACE: dir,
    GITHUB_ENV: settingsFile,
    GITHUB_RUN_ID: "1001",
    GITHUB_RUN_ATTEMPT: "1",
    GITHUB_REF_NAME: "main",
    REPO: repoName,
    GH_TOKEN: fakeToken,
  };
  const file = review ? "pr-review.yml" : "issue-triage.yml";
  if (!review) {
    // Skip the root-owned install. The bridge below launches the trusted
    // server from this checkout in place of its hosted /opt copy.
    fs.writeFileSync(path.join(gh.bin, "sudo"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const scopeStep = runStep(dir, stepScript(file, "Scope the bot's tools to this run"), {
      ...common,
      PATH: gh.bin + path.delimiter + process.env.PATH,
      ISSUE: scope === "triage" ? "8" : "",
    });
    assert.equal(scopeStep.status, 0, scopeStep.stdout + scopeStep.stderr);
  }
  const configured = runStep(dir, stepScript(file, settingsStep), {
    ...common,
    ...stepEnv(settingsFile),
    HEAD_SHA: head,
    BASE: "main",
    PR: "7",
    TRIAGE_ISSUE: scope === "triage" ? "8" : "",
    TRIAGE_EVENT: "dispatch",
  });
  assert.equal(configured.status, 0, configured.stdout + configured.stderr);
  const settings = stepEnv(settingsFile);
  if (scope === "sweep") fs.writeFileSync(settings.ELIGIBLE_ISSUES, "8\n13\n");

  // Run the actual workflow step to collect the prompt and tool settings
  // it hands to model_wait, without running a provider from bash.
  fs.writeFileSync(
    path.join(temp, "model-error-guard.sh"),
    `
model_traps() { :; }
state_closed() { echo false; }
model_wait() {
  printf '%s' "$PROMPT" > "$RUNNER_TEMP/prompt"
  printf '%s' "$TRIAGE_ALLOWED" > "$RUNNER_TEMP/triage-allowed"
  printf '%s\\n' '{"type":"result","subtype":"success","is_error":false}' > "$RESULT"
}
`,
  );
  const resultPath = path.join(temp, "openai-result.json");
  const modelStep = runStep(
    dir,
    stepScript(file, `Run the ${review ? "review" : "triage"} on OpenAI`),
    {
      ...common,
      ...settings,
      OPENAI_API_KEY: fakeKey,
      KIT_REVIEW_MODEL: model,
      PROMPT: review ? `Review ${repoName} pull request 7.` : `Triage ${repoName} issue 8.`,
      RESULT: resultPath,
    },
  );
  assert.equal(modelStep.status, 0, modelStep.stdout + modelStep.stderr);
  fs.unlinkSync(resultPath);
  return {
    head,
    gh,
    env: {
      ...settings,
      RUNNER_TEMP: temp,
      GITHUB_WORKSPACE: dir,
      OPENAI_API_KEY: fakeKey,
      KIT_REVIEW_MODEL: model,
      TRIAGE_ALLOWED: fs.readFileSync(path.join(temp, "triage-allowed"), "utf8"),
      PROMPT: fs.readFileSync(path.join(temp, "prompt"), "utf8"),
      RESULT: resultPath,
    },
  };
}

for (const [scope, tool, apiPath] of [
  ["review", "pr", "pulls/7"],
  ["triage", "view", "issues/8"],
  ["sweep", "list_eligible", null],
]) {
  test(`OpenAI ${scope} runs a read through the hosted MCP configuration and real server`, async (t) => {
    const { env, gh, head } = fixture(t, scope);
    const mode = scope === "review" ? "review" : "triage";
    const name = `mcp__agent-kit__${tool}`;
    const call = {
      type: "function_call",
      status: "completed",
      name,
      call_id: "call_read",
      arguments: apiPath ? '{"page":null}' : "{}",
    };
    const final = {
      type: "message",
      role: "assistant",
      status: "completed",
      content: [{ type: "output_text", text: "Fixture run finished." }],
    };
    if (scope === "review")
      assert.match(env.PROMPT, /pull request 7.*OpenAI Responses \(gpt-6\.2-sol\)/);
    if (scope === "triage") assert.match(env.PROMPT, /issue 8/);
    if (scope === "sweep") assert.match(env.PROMPT, /list_eligible.*dispatch.*Post nothing/);
    let requests = 0;
    const result = await runOpenAI(mode, env, {
      signal: AbortSignal.timeout(10_000),
      spawnImpl(executable, args, options) {
        assert.deepEqual(args, ["/opt/agent-kit/mcp-server.mjs", scope]);
        assert.equal(options.env.OPENAI_API_KEY, undefined);
        assert.equal(options.env.GH_TOKEN, undefined);
        return spawn(executable, [server, scope], {
          ...options,
          env: {
            ...options.env,
            PATH: gh.bin + path.delimiter + options.env.PATH,
            GH_STUB_LOG: gh.log,
            GH_STUB_RULES: gh.rulesFile,
          },
        });
      },
      async fetchImpl(url, options) {
        assert.equal(url, "https://api.openai.com/v1/responses");
        assert.equal(options.headers.authorization, `Bearer ${fakeKey}`);
        assert.ok(!options.body.includes(fakeToken));
        const request = JSON.parse(options.body);
        assert.deepEqual(request.input[0], { role: "user", content: env.PROMPT });
        assert.equal(request.model, model);
        const allowed = scope === "review" ? env.REVIEW_ALLOWED : env.TRIAGE_ALLOWED;
        assert.deepEqual(
          request.tools.map((entry) => entry.name).sort(),
          allowed.split(",").sort(),
        );
        const definition = request.tools.find((entry) => entry.name === name);
        assert.equal(definition.strict, true);
        assert.equal(definition.parameters.additionalProperties, false);
        assert.deepEqual(definition.parameters.required, apiPath ? ["page"] : []);
        if (apiPath)
          assert.deepEqual(definition.parameters.properties.page.type, ["integer", "null"]);
        if (++requests === 1) {
          assert.equal(request.input.length, 1);
          return Response.json({ status: "completed", output: [call] });
        }
        assert.equal(requests, 2);
        assert.deepEqual(request.input[1], call);
        const reply = request.input[2];
        assert.equal(reply.type, "function_call_output");
        assert.equal(reply.call_id, call.call_id);
        const toolResult = JSON.parse(reply.output);
        assert.ok(!toolResult.isError, reply.output);
        const data = JSON.parse(toolResult.content[0].text);
        if (scope === "review") {
          assert.equal(data.title, "Fixture pull request");
          assert.equal(data.head, head);
        } else if (scope === "triage") {
          assert.equal(data.title, "Fixture issue");
          assert.equal(data.number, 8);
        } else {
          assert.deepEqual(data, ["8", "13"]);
        }
        return Response.json({ status: "completed", output: [final] });
      },
    });
    assert.equal(requests, 2);
    assert.deepEqual(result, { type: "result", subtype: "success", is_error: false, num_turns: 2 });
    assert.deepEqual(JSON.parse(fs.readFileSync(env.RESULT, "utf8")), result);
    assert.deepEqual(
      ghCalls(gh).map((entry) => entry.args),
      apiPath ? [["api", "--method", "GET", `repos/${repoName}/${apiPath}`]] : [],
    );
    if (scope === "sweep") assert.equal(fs.existsSync(env.DISPATCH_QUEUE), false);
  });
}
