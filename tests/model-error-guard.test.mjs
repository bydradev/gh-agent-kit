// The workflows' model-error classifier (#133): "Write the model-error
// classifier", the same step in pr-review.yml, security-scan.yml and
// issue-triage.yml, run with bash as the job runs it, and its functions
// called on the errors OpenCode and Claude Code give.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { ALLOWANCE_TEXTS, FATAL, LEGACY, MARK, PASSING, RATE_LIMIT_TEXTS, TYPE_ONLY, V2_SHAPES } from "./helpers/model-errors.mjs";
import { root, tempDir } from "./helpers/server.mjs";
import { modelErrorGuard, stepScript } from "./helpers/workflow.mjs";

const FILES = ["pr-review.yml", "security-scan.yml", "issue-triage.yml"];
const STEP = "Write the model-error classifier";

// bash with the classifier sourced, running `script`, with `input` on stdin.
function call(t, script, input = "", files = {}) {
  const temp = path.join(tempDir(t), "runner-temp");
  modelErrorGuard(temp);
  for (const [f, content] of Object.entries(files)) fs.writeFileSync(path.join(temp, f), content);
  const r = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", `. "$RUNNER_TEMP/model-error-guard.sh"\n${script}`], {
    encoding: "utf8",
    input,
    env: { PATH: process.env.PATH, RUNNER_TEMP: temp },
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  return r.stdout;
}
const classOf = (t, error) => call(t, "model_error_class", typeof error === "string" ? error : JSON.stringify(error)).trim();

test("the three workflows write the same classifier, where each run step reads it", () => {
  const scripts = FILES.map((f) => stepScript(f, STEP));
  assert.equal(scripts[1], scripts[0]);
  assert.equal(scripts[2], scripts[0]);
  // Written from the workflow itself, never read from the checkout: the
  // step's script is the heredoc and nothing else.
  assert.match(scripts[0], /^cat > "\$RUNNER_TEMP\/model-error-guard\.sh" <<'GUARD'\n/);
  assert.match(scripts[0], /\nGUARD\n$/);
  // Every run step sources it from RUNNER_TEMP, after the step that writes it.
  for (const [file, steps] of [
    ["pr-review.yml", ["Run the review", "Run the review on OpenCode"]],
    ["security-scan.yml", ["Run the scan", "Run the scan on OpenCode", "Verify the candidate findings", "Verify the candidate findings on OpenCode"]],
    ["issue-triage.yml", ["Run the triage", "Run the triage on OpenCode"]],
  ]) {
    const text = fs.readFileSync(path.join(root, ".github/workflows", file), "utf8");
    for (const step of steps) {
      const script = stepScript(file, step);
      assert.match(script, /^\s*\. "\$RUNNER_TEMP\/model-error-guard\.sh"$/m, `${file}, ${step}`);
      // Before the model runs: the first CLI run or message.
      const runs = ["/opt/agent-kit/claude -p", "run --standalone --print-logs", 'send_through "'].map((s) => script.indexOf(s)).filter((i) => i >= 0);
      assert.ok(runs.length >= 1, `${file}, ${step}`);
      assert.ok(script.indexOf('. "$RUNNER_TEMP/model-error-guard.sh"') < Math.min(...runs), `${file}, ${step}`);
      assert.ok(text.indexOf(`name: ${STEP}\n`) < text.indexOf(`name: ${step}\n`), `${file}, ${step}`);
    }
  }
});

test("the classifier names OpenCode's errors by their status code, type and text", (t) => {
  for (const [why, error, cause] of [...PASSING, ...FATAL, ...LEGACY, ...TYPE_ONLY, ...V2_SHAPES])
    assert.equal(classOf(t, error), cause, why);
  // Go's capacity refusal, in both shapes, whatever status code it comes with.
  for (const status of [undefined, 429, 503])
    assert.equal(
      classOf(t, {
        type: "provider.internal",
        message: "Upstream request failed: [ttft_admission_refused] the cell is at capacity",
        ...(status === undefined ? {} : { status }),
      }),
      "capacity refusal",
    );
  for (const statusCode of [undefined, 429, 503])
    assert.equal(classOf(t, { name: "APIError", data: { message: "Upstream request failed: [ttft_admission_refused] the cell is at capacity", statusCode } }), "capacity refusal");
  // v2's type decides when there is no status code, and its response body is text.
  assert.equal(classOf(t, { type: "provider.internal", message: "?" }), "provider overload or server error");
  assert.equal(classOf(t, { type: "provider.rate-limit", message: "?" }), "rate limit");
  assert.equal(classOf(t, { type: "provider.auth", message: "?" }), "key or credit");
  assert.equal(classOf(t, { type: "provider.go-limit", message: "?" }), "key or credit");
  assert.equal(classOf(t, { type: "provider.rate-limit", message: "Usage limit reached" }), "key or credit");
  assert.equal(classOf(t, { type: "provider.unknown", message: "Upstream request failed", response: { body: "Service Unavailable" } }), "provider overload or server error");
  // Explicit API Error 4xx text still decides before allowance wording.
  assert.equal(classOf(t, { type: "result", subtype: "success", is_error: true, num_turns: 1, result: "API Error: 404 usage limit" }), "other");
  assert.equal(classOf(t, { type: "result", subtype: "success", is_error: true, num_turns: 1, result: "API Error: 408 usage limit" }), "provider overload or server error");
  // A status code decides over the text.
  assert.equal(classOf(t, { name: "APIError", data: { message: "overloaded", statusCode: 401 } }), "key or credit");
  assert.equal(classOf(t, { name: "APIError", data: { message: "Invalid API key", statusCode: 503 } }), "provider overload or server error");
  assert.equal(classOf(t, { name: "APIError", data: { message: "rate limit", statusCode: 400 } }), "other");
  // Without one, the text, in the order rate limit, key or credit, overload.
  assert.equal(classOf(t, { name: "UnknownError", data: { message: "Too many requests" } }), "rate limit");
  assert.equal(classOf(t, { name: "APIError", data: { message: "Upstream request failed: Invalid credential" } }), "key or credit");
  assert.equal(classOf(t, { name: "UnknownError", data: { message: "fetch failed" } }), "provider overload or server error");
  assert.equal(classOf(t, { name: "APIError", data: { message: "?", isRetryable: false } }), "other");
});

// Review round 1, R1-01: what the classifier does not know is never a
// passing error.
test("the classifier: Go's \"Upstream request failed\" prefix says nothing about the error", (t) => {
  assert.equal(classOf(t, { name: "APIError", data: { message: "Upstream request failed: model deepseek-x does not exist" } }), "other");
  assert.equal(classOf(t, { name: "APIError", data: { message: "Upstream request failed" } }), "other");
  assert.equal(classOf(t, { name: "APIError", data: { message: "Upstream request failed", isRetryable: false } }), "other");
  // Go's overload text is still one.
  assert.equal(classOf(t, { name: "APIError", data: { message: "Upstream request failed: The inference service is overloaded." } }), "provider overload or server error");
});

test("the classifier: an error OpenCode marks not retryable is never a passing error", (t) => {
  for (const message of ["The inference service is overloaded", "connection reset", "Too many requests", "rate limit reached"])
    assert.equal(classOf(t, { name: "APIError", data: { message, isRetryable: false } }), "other", message);
  // It still gets its key or credit class, by status code or text.
  assert.equal(classOf(t, { name: "APIError", data: { message: "Invalid credential", isRetryable: false } }), "key or credit");
  assert.equal(classOf(t, { name: "APIError", data: { message: "x", statusCode: 402, isRetryable: false } }), "key or credit");
});

test("the classifier: isRetryable alone is not a passing error, OpenCode's own transport errors are", (t) => {
  // parseStreamError (packages/opencode/src/provider/error.ts, v1.19.3)
  // marks every in-stream error it does not know retryable.
  assert.equal(classOf(t, { name: "APIError", data: { message: "?", isRetryable: true } }), "other");
  assert.equal(classOf(t, { name: "APIError", data: { message: "Something odd", isRetryable: true, responseBody: "{}" } }), "other");
  assert.equal(classOf(t, { name: "APIError", data: { message: "?", isRetryable: true, metadata: { url: "https://example.com" } } }), "other");
  // fromError's transport errors (message-v2.ts, v1.19.3), by metadata.code.
  for (const code of ["ECONNRESET", "ZlibError", "ProviderHeaderTimeoutError", "ProviderResponseStreamError"])
    assert.equal(classOf(t, { name: "APIError", data: { message: "?", isRetryable: true, metadata: { code } } }), "provider overload or server error", code);
  assert.equal(classOf(t, { name: "APIError", data: { message: "?", isRetryable: true, metadata: { code: "SomethingElse" } } }), "other");
});

// #158: without a status code, an error marked not retryable is never a
// passing error, a transport error's included; isRetryable missing or true
// leaves it one.
test("the classifier: a transport error marked not retryable is not a passing error", (t) => {
  for (const code of ["ECONNRESET", "ZlibError", "ProviderHeaderTimeoutError", "ProviderResponseStreamError"]) {
    assert.equal(classOf(t, { name: "APIError", data: { message: "?", isRetryable: false, metadata: { code } } }), "other", code);
    // Its text does not make it one either.
    assert.equal(classOf(t, { name: "APIError", data: { message: "Connection reset by server", isRetryable: false, metadata: { code } } }), "other", code);
    assert.equal(classOf(t, { name: "APIError", data: { message: "?", metadata: { code } } }), "provider overload or server error", code);
    assert.equal(classOf(t, { name: "APIError", data: { message: "?", isRetryable: true, metadata: { code } } }), "provider overload or server error", code);
  }
  // A key or credit text keeps its class.
  assert.equal(classOf(t, { name: "APIError", data: { message: "Invalid API key", isRetryable: false, metadata: { code: "ECONNRESET" } } }), "key or credit");
  // A status code still decides before isRetryable.
  assert.equal(classOf(t, { name: "APIError", data: { message: "?", statusCode: 503, isRetryable: false, metadata: { code: "ECONNRESET" } } }), "provider overload or server error");
  assert.equal(call(t, `model_error_carries "$(model_error_class)" || echo no`, JSON.stringify({ name: "APIError", data: { message: "?", isRetryable: false, metadata: { code: "ZlibError" } } })), "no\n");
});

// #158: a message that says a balance or usage allowance is used up is key
// or credit, with a status 429 or without a status code, and fails at once;
// any other 429 is still a rate limit, a quota's words, a retry count and
// the words "limit" and "usage limit" included, and without a status code
// such a text classes as it did before #158.
const SHAPES = {
  "status 429": (message, responseBody, isRetryable = true) => ({ name: "APIError", data: { message, responseBody, statusCode: 429, isRetryable } }),
  "no status code": (message, responseBody) => ({ name: "APIError", data: { message, responseBody } }),
  "Go's upstream prefix": (message, responseBody) => ({ name: "UnknownError", data: { message: `Upstream request failed: 429 ${message}${responseBody ? ` ${responseBody}` : ""}`, isRetryable: true } }),
  "Claude Code's text": (message, responseBody) => ({ type: "result", subtype: "success", is_error: true, num_turns: 1, result: `API Error: 429 ${message}${responseBody ? ` ${responseBody}` : ""}` }),
};

test("the classifier: a 429 that says the allowance is used up is key or credit, any other 429 a rate limit", (t) => {
  for (const [message, body] of ALLOWANCE_TEXTS) {
    for (const [shape, make] of Object.entries(SHAPES)) assert.equal(classOf(t, make(message, body)), "key or credit", `${shape}: ${message} ${body ?? ""}`);
    for (const isRetryable of [false, undefined]) assert.equal(classOf(t, SHAPES["status 429"](message, body, isRetryable)), "key or credit", `${message} ${isRetryable}`);
  }
  for (const [message, body, statusless] of RATE_LIMIT_TEXTS) {
    for (const [shape, make] of Object.entries(SHAPES))
      assert.equal(classOf(t, make(message, body)), shape === "no status code" ? statusless : "rate limit", `${shape}: ${message} ${body ?? ""}`);
    assert.equal(classOf(t, SHAPES["status 429"](message, body, false)), "rate limit", message);
  }
  // Claude Code's throttle, as its error reference words it, runs once more.
  const throttle = JSON.stringify({ type: "result", subtype: "success", is_error: true, num_turns: 1, result: "API Error: Server is temporarily limiting requests (not your usage limit)" });
  assert.equal(call(t, `claude_retry_class "$RUNNER_TEMP/answer.json" 1`, "", { "answer.json": throttle }), "rate limit\n");
  // Without a status code, allowance wording decides over overload wording.
  assert.equal(classOf(t, { type: "result", subtype: "success", is_error: true, num_turns: 1, result: "API Error: 500 usage limit" }), "key or credit");
  assert.equal(classOf(t, SHAPES["no status code"]("Usage limit reached; the server is overloaded")), "key or credit");
  // Without a status code, a retry count changes nothing.
  assert.equal(classOf(t, SHAPES["no status code"]("Invalid API key. Please retry in 3s")), "key or credit");
  assert.equal(classOf(t, SHAPES["no status code"]("Service unavailable, retry after 10 seconds")), "provider overload or server error");
  assert.equal(classOf(t, { type: "result", subtype: "success", is_error: true, num_turns: 1, result: "Disk quota used up: a test write beside this command's output file" }), "key or credit");
  // In the message's other fields too.
  assert.equal(classOf(t, { name: "APIError", data: { message: "Too Many Requests", responseBody: '{"error":{"code":"insufficient_quota"}}', statusCode: 429 } }), "key or credit");
  // Another status code still decides over the text, and Go's capacity
  // refusal is still its own.
  assert.equal(classOf(t, { name: "APIError", data: { message: "Quota exceeded", statusCode: 503 } }), "provider overload or server error");
  assert.equal(classOf(t, { name: "APIError", data: { message: "Usage limit reached", statusCode: 400 } }), "other");
  assert.equal(classOf(t, { name: "APIError", data: { message: "[ttft_admission_refused] at capacity; quota", statusCode: 429 } }), "capacity refusal");
  // Not carried on, and not run again on Claude Code.
  const used = { name: "APIError", data: { message: "Usage limit reached", statusCode: 429, isRetryable: true } };
  assert.equal(call(t, `model_error_carries "$(model_error_class)" || echo no`, JSON.stringify(used)), "no\n");
  const answer = JSON.stringify({ type: "result", subtype: "success", is_error: true, num_turns: 1, result: "API Error: 429 Usage limit reached" });
  assert.equal(call(t, `claude_retry_class "$RUNNER_TEMP/answer.json" 1`, "", { "answer.json": answer }), "");
  // An ordinary 429 is still carried on and run again.
  assert.equal(call(t, `model_error_carries "$(model_error_class)" && echo yes`, JSON.stringify({ name: "APIError", data: { message: "Rate limit exceeded", statusCode: 429 } })), "yes\n");
  const ordinary = JSON.stringify({ type: "result", subtype: "success", is_error: true, num_turns: 1, result: "API Error: 429 Rate limit exceeded" });
  assert.equal(call(t, `claude_retry_class "$RUNNER_TEMP/answer.json" 1`, "", { "answer.json": ordinary }), "rate limit\n");
});

// #158: both rules at once. A transport error whose text says the allowance
// is used up is key or credit, however it is marked (PR #169, R1-01).
test("the classifier: a transport error whose text says the allowance is used up is key or credit, however it is marked", (t) => {
  for (const code of ["ECONNRESET", "ZlibError", "ProviderHeaderTimeoutError", "ProviderResponseStreamError"])
    for (const isRetryable of [true, undefined, false]) {
      const error = { name: "APIError", data: { message: "Usage limit reached", isRetryable, metadata: { code } } };
      assert.equal(classOf(t, error), "key or credit", `${code} ${isRetryable}`);
      assert.equal(call(t, `model_error_carries "$(model_error_class)" || echo no`, JSON.stringify(error)), "no\n", `${code} ${isRetryable}`);
    }
  assert.equal(classOf(t, { name: "APIError", data: { message: "?", isRetryable: true, metadata: { code: "ECONNRESET" }, responseBody: '{"type":"GoUsageLimitError"}' } }), "key or credit");
  assert.equal(classOf(t, { name: "APIError", data: { message: "Rate limit exceeded", isRetryable: false, metadata: { code: "ProviderResponseStreamError" } } }), "other");
  assert.equal(classOf(t, { name: "APIError", data: { message: "Rate limit exceeded", isRetryable: true, metadata: { code: "ProviderResponseStreamError" } } }), "provider overload or server error");
});

test("the classifier: an explicit 4xx API error other than 429 is never a passing error, whatever numbers it holds", (t) => {
  const result = (text) => ({ type: "result", subtype: "success", is_error: true, num_turns: 1, result: text });
  assert.equal(classOf(t, result("API Error: 400 max_tokens: 512 is more than the model allows")), "other");
  assert.equal(classOf(t, result("API Error: 400 request timeout field invalid")), "other");
  assert.equal(classOf(t, result("API Error: 404 model not found (503 tries)")), "other");
  assert.equal(classOf(t, result("API Error: 401 server error 500")), "key or credit");
  assert.equal(classOf(t, result("API Error: 403 overloaded")), "key or credit");
  assert.equal(classOf(t, result("API Error: 429 rate limited")), "rate limit");
  assert.equal(classOf(t, result("API Error: 529 Overloaded")), "provider overload or server error");
});

// Review round 2: a provider's own request time-out (408) is a provider
// error, on both runners; the 4xx codes around it are not.
test("the classifier: a 408 is the provider's own time-out, a passing error, and the 4xx around it are not", (t) => {
  const result = (text) => ({ type: "result", subtype: "success", is_error: true, num_turns: 1, result: text });
  assert.equal(classOf(t, { name: "APIError", data: { message: "?", statusCode: 408, isRetryable: false } }), "provider overload or server error");
  assert.equal(classOf(t, result("API Error: 408 Request Timeout")), "provider overload or server error");
  for (let code = 400; code <= 428; code++) {
    if (code === 408) continue;
    const want = [401, 402, 403].includes(code) ? "key or credit" : "other";
    assert.equal(classOf(t, { name: "APIError", data: { message: "?", statusCode: code } }), want, `statusCode ${code}`);
    assert.equal(classOf(t, result(`API Error: ${code} timeout 503`)), want, `API Error: ${code}`);
  }
  // A status code decides before isRetryable.
  assert.equal(classOf(t, { name: "APIError", data: { message: "?", statusCode: 503, isRetryable: false } }), "provider overload or server error");
  assert.equal(classOf(t, { name: "APIError", data: { message: "?", statusCode: 429, isRetryable: false } }), "rate limit");
});

test("the classifier names Claude Code's results by their subtype, and their error text", (t) => {
  const result = (over) => ({ type: "result", subtype: "success", is_error: true, num_turns: 1, ...over });
  assert.equal(classOf(t, result({ subtype: "error_max_turns", result: "API Error: 529" })), "turn limit");
  for (const [text, cause] of [
    ["API Error: 529 Overloaded", "provider overload or server error"],
    ["API Error: Repeated 529 Overloaded errors", "provider overload or server error"],
    ["API Error: 500 Internal server error", "provider overload or server error"],
    ["Request timed out", "provider overload or server error"],
    ["Unable to connect to API (ECONNREFUSED)", "provider overload or server error"],
    ["API Error: Server is temporarily limiting requests (not your usage limit)", "rate limit"],
    ["API Error: Request rejected (429)", "rate limit"],
    ["Invalid API key · Please run /login", "key or credit"],
    ["API Error: 401 Invalid authentication credentials", "key or credit"],
    ["Credit balance is too low", "key or credit"],
    ["Model the-model not found", "other"],
  ])
    assert.equal(classOf(t, result({ result: text })), cause, text);
  assert.equal(classOf(t, result({ subtype: "error_during_execution", result: undefined, errors: ["API Error: 529 Overloaded"] })), "provider overload or server error");
  // A result that is not an error: its text is the model's, never read.
  assert.equal(classOf(t, result({ is_error: false, subtype: "error_during_execution", result: "API Error: 529" })), "other");
});

test("the classifier prints only its names, whatever it is given", (t) => {
  for (const input of ["", "not json", "[]", "42", '"::error::steered"', JSON.stringify({ name: `::error::${MARK}`, data: { message: MARK } })]) {
    const out = call(t, "model_error_class", input);
    assert.equal(out, "other\n", input);
  }
  // Even a jq that answered with the error's text: only a name gets out.
  const bin = path.join(tempDir(t), "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "jq"), `#!/bin/bash\necho "::error::${MARK}"\n`, { mode: 0o755 });
  assert.equal(call(t, `PATH="${bin}:$PATH" model_error_class`, "{}"), "other\n");
  assert.equal(call(t, 'model_error_carries "provider overload or server error" && model_error_carries "rate limit" && echo yes'), "yes\n");
  for (const cause of ["capacity refusal", "key or credit", "turn limit", "time budget", "other", ""])
    assert.equal(call(t, `model_error_carries "${cause}" || echo no`), "no\n", cause);
});

test("claude_retry_class: a first-turn error a wait can fix, with nothing posted, and nothing else", (t) => {
  const result = (over) => JSON.stringify({ type: "result", subtype: "success", is_error: true, num_turns: 1, result: "API Error: 529 Overloaded", ...over });
  const retry = (answer, status = 1, files = {}) => call(t, `claude_retry_class "$RUNNER_TEMP/answer.json" ${status}`, "", { "answer.json": answer, ...files }).trim();
  assert.equal(retry(result()), "provider overload or server error");
  assert.equal(retry(result({ result: "API Error: Request rejected (429)" })), "rate limit");
  assert.equal(retry(result({ result: "[ttft_admission_refused] the cell is at capacity" })), "capacity refusal");
  assert.equal(retry(result({ num_turns: 0 })), "provider overload or server error");
  // A stream: its last result decides.
  assert.equal(retry(JSON.stringify([{ type: "system" }, JSON.parse(result()), { type: "assistant" }])), "provider overload or server error");
  // An empty state file's counts are nothing posted.
  assert.equal(retry(result(), 1, { "agent-kit-state.json": JSON.stringify({ report: false, inline: 0, issues: 0, comment: false }) }), "provider overload or server error");
  for (const [why, answer, status, files] of [
    ["a later turn", result({ num_turns: 2 }), 1],
    ["no turn count", result({ num_turns: null }), 1],
    ["a run that did not fail", result({ is_error: false, subtype: "success" }), 0],
    ["a refused key", result({ result: "Invalid API key" }), 1],
    ["an unknown error", result({ result: "Something odd" }), 1],
    ["the turn limit", result({ subtype: "error_max_turns" }), 1],
    ["no answer", "", 1],
    ["an answer that is not JSON", "<html>", 1],
    ["a report", result(), 1, { "agent-kit-state.json": '{"report":true}' }],
    ["a comment", result(), 1, { "agent-kit-state.json": '{"comment":true}' }],
    ["an inline comment", result(), 1, { "agent-kit-state.json": '{"inline":1}' }],
    ["an issue", result(), 1, { "agent-kit-state.json": '{"issues":1}' }],
    ["a closed run", result(), 1, { "agent-kit-state.json": '{"closed":true}' }],
    ["a state file that is not JSON", result(), 1, { "agent-kit-state.json": "{" }],
  ])
    assert.equal(retry(answer, status, files), "", why);
});

test("state_closed: absent is false, a parseable object is its closed, a cut file is closed", (t) => {
  const closed = (content) =>
    call(t, `state_closed "$RUNNER_TEMP/state.json"`, "", content === undefined ? {} : { "state.json": content }).trim();
  assert.equal(closed(undefined), "false");
  assert.equal(closed("{}"), "false");
  assert.equal(closed('{"closed":true}'), "true");
  assert.equal(closed('{"closed":false,"report":true}'), "false");
  for (const cut of ["{", "", "[]", "null"]) assert.equal(closed(cut), "true", JSON.stringify(cut));
});

test("a non-object data or metadata is classed by the other fields", (t) => {
  assert.equal(classOf(t, { name: "ProviderAuthError", data: "x" }), "key or credit");
  assert.equal(classOf(t, { subtype: "error_max_turns", data: [1] }), "turn limit");
  assert.equal(classOf(t, { name: "APIError", data: { message: "Service Unavailable", statusCode: 503, isRetryable: true, metadata: "x" } }), "provider overload or server error");
  assert.equal(classOf(t, { name: "UnknownError", data: "x", message: "The inference service is overloaded." }), "provider overload or server error");
});
