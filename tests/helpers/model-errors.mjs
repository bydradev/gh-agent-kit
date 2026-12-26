// Errors a provider reports, for the run steps' carry-on and their failure
// annotations (docs/setup.md, "When a model run fails"), in the shape
// OpenCode v2 gives them (Session.StructuredError: {type, message, status?,
// response?: {body}, retryAfterMs?}; packages/schema/src/session-error.ts
// at v2.5.1), with legacy v1 shapes too, and the class the workflow's
// classifier names for each. Each message carries a marker that must never
// reach an annotation.
import assert from "node:assert/strict";

export const MARK = "provider-said-this";

// Errors a wait can fix: each is carried on.
export const PASSING = [
  ["a provider internal error (500)", { type: "provider.internal", message: `Internal ${MARK}`, status: 500 }, "provider overload or server error"],
  ["a provider error (503)", { type: "provider.internal", message: `Service Unavailable ${MARK}`, status: 503 }, "provider overload or server error"],
  ["a rate limit (429)", { type: "provider.rate-limit", message: `Slow down ${MARK}`, status: 429 }, "rate limit"],
  ["a rate limit without a status", { type: "provider.rate-limit", message: `Slow down, rate limit ${MARK}` }, "rate limit"],
  ["a transport error", { type: "provider.transport", message: `Connection reset by server ${MARK}` }, "provider overload or server error"],
  ["a provider timeout", { type: "provider.timeout", message: `Timed out ${MARK}` }, "provider overload or server error"],
  // Go's message in the sampled logs, with no status code: its text decides.
  ["Go's overload text", { type: "provider.unknown", message: `The inference service is overloaded. Please try again later. ${MARK}` }, "provider overload or server error"],
];

// Errors a wait cannot fix: each fails at once.
export const FATAL = [
  ["a refused key (401)", { type: "provider.auth", message: `Invalid API key ${MARK}`, status: 401 }, "key or credit"],
  ["no credit (402)", { type: "provider.quota", message: `Payment required ${MARK}`, status: 402 }, "key or credit"],
  ["OpenCode's auth error", { type: "provider.auth", message: `No API key ${MARK}` }, "key or credit"],
  // No wait the job can afford refills a used-up allowance, whatever its
  // status (#158).
  ["a used-up allowance (429)", { type: "provider.go-limit", message: `Usage limit reached ${MARK}`, status: 429 }, "key or credit"],
  ["an exhausted Go allowance", { type: "provider.go-limit", message: `Go usage limit reached ${MARK}` }, "key or credit"],
  ["a workspace budget limit", { type: "provider.budget-limit", message: `Workspace usage limit reached ${MARK}` }, "key or credit"],
  ["a free usage limit", { type: "provider.free-limit", message: `Free usage limit reached ${MARK}`, status: 429 }, "key or credit"],
  // A status code decides over a transport type too.
  ["a non-retryable transport error (400)", { type: "provider.transport", message: `Connection reset by server ${MARK}`, status: 400 }, "other"],
  ["an unknown model (404)", { type: "provider.no-route", message: `Model not found ${MARK}`, status: 404 }, "other"],
  ["an error the classifier does not know", { type: "unknown", message: `Something odd ${MARK}` }, "other"],
  // v2 has already retried UnknownProvider internally; the kit keeps it fatal.
  ["an unknown provider error", { type: "provider.unknown", message: `Something odd ${MARK}` }, "other"],
];

// v2 Session.StructuredError type values, with neutral text and no status or
// response body so only the type mapping can classify them.
export const TYPE_ONLY = [
  ["provider.auth", "key or credit"],
  ["provider.go-limit", "key or credit"],
  ["provider.budget-limit", "key or credit"],
  ["provider.model-budget-limit", "key or credit"],
  ["provider.free-limit", "key or credit"],
  ["provider.quota", "key or credit"],
  ["provider.chatgpt-limit", "key or credit"],
  ["provider.chatgpt-workspace-limit", "key or credit"],
  ["provider.go-access", "key or credit"],
  ["provider.rate-limit", "rate limit"],
  ["provider.internal", "provider overload or server error"],
  ["provider.transport", "provider overload or server error"],
  ["provider.timeout", "provider overload or server error"],
  ["provider.unknown", "other"],
].map(([type, cause]) => [type, { type, message: `? ${MARK}` }, cause]);

// The type-only cases that are carried on, for OpenCode carry-on tests.
export const TYPE_PASSING = TYPE_ONLY.filter(
  ([, , cause]) => cause === "provider overload or server error" || cause === "rate limit",
);

// v2 error shapes whose response body and capacity text matter.
export const V2_SHAPES = [
  [
    "an allowance in response.body",
    { type: "provider.unknown", message: "?", response: { body: "Usage limit reached" } },
    "key or credit",
  ],
  [
    "a v2 capacity refusal",
    {
      type: "provider.internal",
      message: "Upstream request failed: [ttft_admission_refused] the cell is at capacity; retry shortly (after 7 s)",
      status: 503,
      response: { body: "{}" },
    },
    "capacity refusal",
  ],
];

// The v1 error shape, which the classifier still reads for older stored runs
// and Claude Code's synthetic errors.
export const LEGACY = [
  ["an overload (503)", { name: "APIError", data: { message: `Service Unavailable ${MARK}`, statusCode: 503, isRetryable: true } }, "provider overload or server error"],
  ["a rate limit (429)", { name: "APIError", data: { message: `Slow down ${MARK}`, statusCode: 429, isRetryable: true } }, "rate limit"],
  ["a dropped connection", { name: "APIError", data: { message: `Connection reset by server ${MARK}`, isRetryable: true, metadata: { code: "ECONNRESET" } } }, "provider overload or server error"],
  ["OpenCode's auth error", { name: "ProviderAuthError", data: { providerID: "opencode-go", message: `No key ${MARK}` } }, "key or credit"],
  ["a dropped connection marked not retryable", { name: "APIError", data: { message: `Connection reset by server ${MARK}`, isRetryable: false, metadata: { code: "ECONNRESET" } } }, "other"],
];

// #158: messages, each with the response body it may come with, that say
// unambiguously that a balance or usage allowance is used up: key or
// credit, with status 429 or none, which fails at once. Sources, read
// 2026-12-08: Claude Code's error reference (code.claude.com/docs/en/errors)
// for its own texts; OpenCode's tests on its dev branch at e1ab2c8,
// packages/ai/test/provider-error.test.ts lines 466-536, for Go's and Z.ai's
// (and its retry.ts at v1.19.3, lines 99-144, for the GoUsageLimitError and
// FreeUsageLimitError types). The Anthropic API and OpenAI texts are
// unverified examples; the rest are close variants.
export const ALLOWANCE_TEXTS = [
  ["Go usage limit exceeded", '{"type":"error","error":{"type":"GoUsageLimitError","message":"Go usage limit exceeded"}}'],
  ["?", '{"type":"GoUsageLimitError","message":"Go usage limit exceeded"}'],
  ['{"type":"GoUsageLimitError","message":"Go usage limit exceeded"}'],
  ["Go usage limit exceeded. Retry after 18000 seconds"],
  ["Rate limit exceeded. Please try again later.", '{"type":"error","error":{"type":"FreeUsageLimitError","message":"Rate limit exceeded. Please try again later."}}'],
  ["Usage limit reached for 5 hours. Your limit will reset at 2026-10-01 00:00:00"],
  ["Usage limit reached. Please try again in 5s"],
  ["Insufficient balance or no resource package. Please recharge."],
  ["Claude AI usage limit reached|1765000000"],
  ["You've hit your individual usage limit"],
  ["You've hit your monthly spend limit"],
  ["You've hit your individual spend limit · ask your admin for a higher limit"],
  // Its link is replaced: this repository's text carries no claude.ai links.
  ["You've hit your org's monthly spend limit · visit https://example.com/admin-settings/usage to raise it"],
  ["You've hit your channel's monthly spend limit · an org owner or channel manager can raise it in the channel's Claude settings"],
  ["spend limit reached · resets Dec 1"],
  ["You have reached your specified API usage limits. You will regain access on 2027-01-01 at 00:00 UTC."],
  ["Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits."],
  ["Credit balance is too low"],
  ["Credit balance too low · Add funds: https://platform.claude.com/settings/billing"],
  ["Insufficient Balance"],
  ["Insufficient credits"],
  ["insufficient_quota"],
  ["Too Many Requests", '{"error":{"code":"insufficient_quota"}}'],
  ["You are out of credits"],
  ["credits exhausted"],
  ["usage_limit_exceeded"],
  ["Rate limit: out of credits"],
  ["Too many requests: allowance exhausted"],
  ["Credits have been used up"],
];

// #158: messages that stay a rate limit on a 429, as on the base, and the
// class each has without a status code, as on the base. A quota's words
// alone do not say an allowance is used up: providers use them for
// per-minute limits too. Sources, read 2026-12-08: Claude Code's error
// reference for its throttle; OpenCode's tests on its dev branch at
// e1ab2c8, packages/core/test/plugin/provider-google-ai-plan.test.ts lines
// 289-301 (Google's per-minute quota) and packages/ai/test/provider-error.test.ts
// lines 571-626 (Z.ai's and Cerebras's throttles). The Gemini, Google Cloud,
// Azure OpenAI and OpenAI texts are unverified examples; the rest are close
// variants.
export const RATE_LIMIT_TEXTS = [
  ["API Error: Server is temporarily limiting requests (not your usage limit)", undefined, "rate limit"],
  ["spend limit unavailable", undefined, "other"],
  ["Quota exceeded for requests per minute.", undefined, "key or credit"],
  [
    "Quota exceeded for quota metric 'Generate Content API requests per minute' and limit 'GenerateContent request limit per minute for a region' of service 'generativelanguage.googleapis.com' for consumer 'project_number:123'.",
    undefined,
    "key or credit",
  ],
  ["Resource has been exhausted (e.g. check quota).", undefined, "key or credit"],
  ["You exceeded your current quota, please check your plan and billing details", undefined, "key or credit"],
  ["You exceeded your current quota, please check your plan and billing details. Please retry in 41.6s.", undefined, "key or credit"],
  [
    "Tokens per minute limit exceeded - too many tokens processed.",
    '{"message":"Tokens per minute limit exceeded - too many tokens processed.","type":"too_many_tokens_error","param":"quota","code":"token_quota_exceeded"}',
    "key or credit",
  ],
  ["?", '{"type":"too_many_tokens_error","param":"quota","code":"token_quota_exceeded"}', "key or credit"],
  [
    "Requests to the ChatCompletions_Create Operation under Azure OpenAI API version 2024-02-01 have exceeded token rate limit of your current OpenAI S0 pricing tier. Please retry after 6 seconds. Please go here: https://aka.ms/oai/quotaincrease if you would like to further increase the default rate limit.",
    undefined,
    "rate limit",
  ],
  ["Monthly quota exhausted", undefined, "key or credit"],
  ["Daily quota exceeded", undefined, "key or credit"],
  ["Rate limit reached for requests", undefined, "rate limit"],
  ["User 10s request rate limit exhausted (3 of 3).", undefined, "rate limit"],
  ["Rate limit exceeded", undefined, "rate limit"],
  ["Too many requests", undefined, "rate limit"],
  ["Request limit per minute reached", undefined, "other"],
  ["Concurrency limit reached, try again later", undefined, "other"],
];

// `line` is one whole line of stdout, compared as text: no regular
// expression is built from a variable.
export function hasLine(stdout, line, label = "") {
  assert.ok(stdout.split("\n").includes(line), `${label}: no line ${JSON.stringify(line)} in:\n${stdout}`);
}

// The step's one ::error:: line: it names `cause` and carries none of the
// provider's text.
export function annotated(stdout, cause, label = "") {
  const errors = stdout.split("\n").filter((l) => l.startsWith("::error::"));
  assert.equal(errors.length, 1, `${label}: ${errors.join(" | ")}`);
  assert.ok(errors[0].endsWith(`; cause: ${cause}`), `${label}: ${errors[0]}`);
  assert.ok(!errors[0].includes(MARK), `${label}: ${errors[0]}`);
  for (const l of stdout.split("\n").filter((l) => l.startsWith("::warning::"))) assert.ok(!l.includes(MARK), `${label}: ${l}`);
}

// The tests of an OpenCode CLI run step's carry-on (the review's and
// triage's): `run(t, options)` runs the step with the stub CLI, `done` is a
// successful run's events, `kind` the settings' infix (REVIEW, TRIAGE).
export function cliCarryOnTests(test, { file, step, kind, run, done }) {
  const sess = (events) => events.map((e) => ({ sessionID: "ses_1", ...e }));
  const failing = (error) => sess([{ type: "step_start", part: {} }, { type: "error", error }]);
  const DONE = sess(done);
  const passing = [...PASSING, ...TYPE_PASSING];
  const CARRY_ON =
    "OpenCode Go's last request failed with an error that passes, so your work stopped there. Carry on with the same task from where it stopped: the work you have done is in this session, so do not start again.";

  test(`${file}, ${step}: an error a wait can fix carries the run on in the same session`, (t) => {
    for (const [why, error, cause] of passing) {
      const r = run(t, { runs: [{ events: failing(error), exit: 1 }, { events: DONE }] });
      assert.equal(r.status, 0, why + r.stdout + r.stderr);
      assert.equal(r.calls.length, 2, why);
      assert.deepEqual(r.calls[1].args.slice(-3), ["--session", "ses_1", CARRY_ON], why);
      assert.deepEqual(r.slept, ["60"], why);
      hasLine(r.stdout, `::warning::OpenCode Go's request failed (${cause}), so the run carries on in the same session in 60 s (carry-on 1 of 3)`, why);
      assert.ok(!r.stdout.split("\n").some((l) => l.startsWith("::warning::") && l.includes(MARK)), why);
    }
  });

  test(`${file}, ${step}: the carry-on stops after three, and a wait that does not fit stops it on the time budget`, (t) => {
    for (const [why, error, cause] of passing) {
      const r = run(t, { runs: [{ events: failing(error), exit: 1 }] });
      assert.equal(r.status, 1, why + r.stdout + r.stderr);
      assert.equal(r.calls.length, 4, why);
      assert.deepEqual(r.slept, ["60", "120", "180"], why);
      annotated(r.stdout, cause, why);
      assert.match(r.stdout, /^::error::OpenCode's run ended in error \(exit status 1\); cause: /m, why);
    }
    // A step served between failures starts the row of waits again, not
    // the count of three.
    const served = sess([{ type: "step_start", part: {} }, { type: "step_finish", part: { reason: "tool-calls" } }, { type: "step_start", part: {} }, { type: "error", error: PASSING[0][1] }]);
    const reset = run(t, { runs: [{ events: served, exit: 1 }] });
    assert.equal(reset.status, 1, reset.stdout + reset.stderr);
    assert.deepEqual(reset.slept, ["60", "60", "60"]);
    // 15 minutes less the 300 s reserve leaves 600 s from the start; 450 s
    // gone leaves 150, enough for 60 and 120 s but not 180.
    const late = run(t, { runs: [{ events: failing(PASSING[0][1]), exit: 1 }], timeout: "15", startedAgo: 450 });
    assert.equal(late.status, 1, late.stdout + late.stderr);
    assert.deepEqual(late.slept, ["60", "120"]);
    hasLine(late.stdout, `::warning::OpenCode Go's request failed (provider overload or server error), and a wait of 180 s would not fit in what KIT_${kind}_TIMEOUT_MINUTES leaves, so the run stops on the error`);
    annotated(late.stdout, "time budget");
  });

  // A run the MCP server closed on a private repository name is not carried
  // on after any error, a capacity refusal included: it fails as a closed
  // run does, with its text and log withheld.
  test(`${file}, ${step}: a run the server closed is not carried on after any error`, (t) => {
    const withheld = "(withheld: the run closed on a private repository name)";
    const capacity = { name: "APIError", data: { message: `Upstream request failed: [ttft_admission_refused] the cell is at capacity; retry shortly (after 7 s) ${MARK}` } };
    for (const [why, error] of [
      ["a passing error", PASSING[0][1]],
      ["a capacity refusal", capacity],
    ]) {
      const r = run(t, { runs: [{ events: failing(error), exit: 1 }, { events: DONE }], state: { report: false, closed: true } });
      assert.equal(r.status, 1, why + r.stdout + r.stderr);
      assert.equal(r.calls.length, 1, why);
      assert.deepEqual(r.slept, [], why);
      assert.deepEqual(
        r.stdout.split("\n").filter((l) => l.startsWith("::error::") || l.startsWith("::warning::")),
        ["::error::A text the run was to post held a private repository name, so it posted nothing more, and its last message and log are withheld"],
        why,
      );
      hasLine(r.stdout, `errors: ${withheld}`, why);
      hasLine(r.stdout, `result: ${withheld}`, why);
      assert.ok(!r.stdout.includes(MARK), why + r.stdout);
      assert.ok(!r.stdout.includes("OpenCode's log"), why + r.stdout);
      // Not closed, the same run carries on (and posts its report there,
      // so the review does not ask for it again).
      const open = run(t, {
        runs: [{ events: failing(error), exit: 1 }, { events: DONE, state: { report: true, closed: false } }],
        state: { report: false, closed: false },
      });
      assert.equal(open.status, 0, why + open.stdout + open.stderr);
      assert.equal(open.calls.length, 2, why);
      assert.deepEqual(open.slept, ["60"], why);
    }
  });

  test(`${file}, ${step}: an error a wait cannot fix fails at once, naming its class`, (t) => {
    for (const [why, error, cause] of FATAL) {
      const r = run(t, { runs: [{ events: failing(error), exit: 1 }, { events: DONE }] });
      assert.equal(r.status, 1, why + r.stdout + r.stderr);
      assert.equal(r.calls.length, 1, why);
      assert.deepEqual(r.slept, [], why);
      annotated(r.stdout, cause, why);
    }
    // Go's capacity refusal keeps its own carry-on; once its wait no longer
    // fits, the run stops on the time budget.
    const capacity = { name: "APIError", data: { message: "Upstream request failed: [ttft_admission_refused] the cell is at capacity; retry shortly (after 7 s)" } };
    const refused = run(t, { runs: [{ events: failing(capacity), exit: 1 }], timeout: "5" });
    assert.equal(refused.calls.length, 1);
    annotated(refused.stdout, "time budget");
    const turns = run(t, {
      events: [{ type: "step_start", part: {} }, { type: "step_finish", part: { reason: "tool-calls" } }, { type: "step_start", part: {} }, { type: "step_finish", part: { reason: "stop" } }],
      maxTurns: "2",
    });
    annotated(turns.stdout, "turn limit");
    const none = run(t, { events: ["not json"], exit: 2 });
    annotated(none.stdout, "other");
  });
}
