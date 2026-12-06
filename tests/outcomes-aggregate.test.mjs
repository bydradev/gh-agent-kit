// The outcome script's collection and aggregation (scripts/outcomes.mjs),
// against a fake GitHub API: what each figure counts, the failure rate's
// denominator, the time-limit and superseded split, final-head coverage,
// an unreadable repository, the GET-only client, and output that names no
// repository unless --per-repo asks for it.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  aggregate,
  classifyJob,
  collect,
  formatReport,
  makeApi,
  parseArgs,
  percentile,
} from "../scripts/outcomes.mjs";

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "outcomes");
const fixture = (name) => fs.readFileSync(path.join(dir, name), "utf8");

const REPO = "acme/widgets";
const GONE = "acme/hidden";
const BOT = { login: "github-actions[bot]" };
const HEAD1 = "a".repeat(40);
const HEAD2 = "d".repeat(40);
const HEAD3 = "9".repeat(40);
const BASE = "1".repeat(40);

const comment = (n, body, at, user = BOT) => ({
  issue_url: `https://api.github.com/repos/${REPO}/issues/${n}`,
  user,
  body,
  created_at: at,
});
const scanRecord = (head, outcome = "### Security scan: completed, no findings", extra = "") =>
  `<!-- security-scan-record -->\n${outcome}\n\nSecurity scan record: scanned head ${head} against main at ${BASE} on 2026-11-02T00:00:00Z. The workflow updates this comment.${extra}`;

const step = (name, conclusion, start, end) => ({
  name,
  conclusion,
  status: "completed",
  started_at: start,
  completed_at: end,
});
const T = (min) => new Date(Date.UTC(2026, 10, 2, 10, min)).toISOString().replace(".000", "");
const job = (id, name, conclusion, steps, runAttempt = 1) => ({
  id,
  name,
  conclusion,
  run_attempt: runAttempt,
  started_at: T(0),
  completed_at: T(30),
  steps,
});
const settings = (id) => job(id, "settings", "success", [step("Read the settings", "success", T(0), T(1))]);

// pr-review: one success on Claude Code (10 min step), one failure on
// OpenCode, one time limit, one superseded, one cancelled by hand, one that
// failed before its model step, and one job of an older layout. Plus a
// skipped run, whose jobs are never fetched.
const reviewRuns = [
  {
    id: 101,
    conclusion: "success",
    jobs: [
      settings(1),
      job(11, "pr-review", "success", [
        step("Run the review", "success", T(1), T(11)),
        step("Run the review on OpenCode", "skipped", null, null),
      ]),
    ],
  },
  {
    id: 102,
    conclusion: "failure",
    jobs: [
      job(12, "pr-review", "failure", [
        step("Run the review", "skipped", null, null),
        step("Run the review on OpenCode", "success", T(1), T(5)),
        step("Fail when no review report was posted", "failure", T(5), T(6)),
      ]),
    ],
  },
  {
    id: 103,
    conclusion: "cancelled",
    jobs: [job(13, "pr-review", "cancelled", [step("Run the review on OpenCode", "cancelled", T(1), T(30))])],
  },
  {
    id: 104,
    conclusion: "cancelled",
    jobs: [
      job(14, "pr-review", "cancelled", [
        step("Run the review", "cancelled", T(1), T(3)),
        step("Run the review on OpenCode", "skipped", null, null),
      ]),
    ],
  },
  {
    id: 105,
    conclusion: "cancelled",
    jobs: [job(15, "pr-review", "cancelled", [step("Run the review", "cancelled", T(1), T(2))])],
  },
  {
    id: 106,
    conclusion: "failure",
    jobs: [
      job(16, "pr-review", "failure", [
        step("Fail when the settings job failed", "failure", T(0), T(1)),
        step("Run the review", "skipped", null, null),
      ]),
    ],
  },
  { id: 107, conclusion: "success", jobs: [job(17, "review", "success", [step("Run Claude Code", "success", T(1), T(2))])] },
  { id: 108, conclusion: "skipped", jobs: [] },
  // Created before the window: listed by a fake that ignores `created`, but
  // not counted.
  { id: 109, conclusion: "failure", created_at: "2026-10-01T00:00:00Z", jobs: [job(19, "pr-review", "failure", [step("Run the review", "failure", T(1), T(2))])] },
];
const annotations = {
  13: ["The job has exceeded the maximum execution time of 30m0s", "The operation was canceled."],
  14: ["Canceling since a higher priority waiting request for pr-review-1 exists", "The operation was canceled."],
  15: ["The operation was canceled."],
};
const triageRuns = [
  {
    id: 201,
    conclusion: "success",
    jobs: [job(21, "triage", "success", [step("Run the triage on OpenCode", "success", T(1), T(3))])],
  },
];

function routes() {
  const r = new Map();
  r.set(`/repos/${REPO}`, { full_name: REPO });
  r.set(`/repos/${REPO}/pulls`, [
    { number: 1, created_at: "2026-11-01T00:00:00Z", merged_at: "2026-11-03T00:00:00Z", head: { sha: HEAD2 }, body: "Closes #5" },
    { number: 2, created_at: "2026-11-01T00:00:00Z", merged_at: "2026-11-03T00:00:00Z", head: { sha: HEAD3 }, body: "Fixes acme/widgets#6. Part of #7." },
    { number: 3, created_at: "2026-11-01T00:00:00Z", merged_at: null, head: { sha: HEAD1 }, body: "Closes #8" },
    { number: 4, created_at: "2026-12-10T00:00:00Z", merged_at: null, head: { sha: HEAD1 }, body: "" },
    { number: 9, created_at: "2026-09-01T00:00:00Z", merged_at: "2026-09-02T00:00:00Z", head: { sha: HEAD1 }, body: "" },
    // Merged after the window: its closing reference is not counted.
    { number: 10, created_at: "2026-09-01T00:00:00Z", merged_at: "2026-12-10T00:00:00Z", head: { sha: HEAD1 }, body: "Closes #8" },
  ]);
  r.set(`/repos/${REPO}/issues`, [
    { number: 5, created_at: "2026-10-30T00:00:00Z" },
    { number: 6, created_at: "2026-10-30T00:00:00Z" },
    { number: 7, created_at: "2026-10-30T00:00:00Z" },
    { number: 8, created_at: "2026-10-30T00:00:00Z" },
    { number: 1, created_at: "2026-11-01T00:00:00Z", pull_request: {} },
  ]);
  r.set(`/repos/${REPO}/issues/comments`, [
    // Pull request 1: R1 with two findings, then R2 that fixes R1-01 and
    // adds R2-01, then an addendum on the merged head.
    comment(1, fixture("list-form.md"), "2026-11-01T01:00:00Z"),
    comment(1, fixture("earlier-findings.md"), "2026-11-02T01:00:00Z"),
    comment(1, `## Review R2 addendum: No blocking findings\n\n- **Reviewer:** Claude Code (m)\nHead reviewed: ${HEAD2}\n`, "2026-11-02T02:00:00Z"),
    comment(1, scanRecord(HEAD2), "2026-11-01T01:00:00Z"),
    // Pull request 2: a report with no findings on an older head; a scan
    // with a kept finding.
    comment(2, `## Review R1: No blocking findings\n\n- **Reviewer:** OpenCode (m)\nHead reviewed: ${HEAD1}\n\n### Coverage\n\nAll.\n`, "2026-11-01T01:00:00Z"),
    comment(2, scanRecord(HEAD3, "### Security scan: completed, 1 finding", "\nThe scan found 3 candidate findings; a separate verification run kept 1."), "2026-11-01T01:00:00Z"),
    // Pull request 3: a scan that did not complete; a look-alike report by
    // a person, which is not a report.
    comment(3, `<!-- security-scan-record -->\n<!-- scan-not-completed -->\n### Security scan: the latest run did not complete\n\nx\n<!-- /scan-not-completed -->\n`, "2026-11-01T01:00:00Z"),
    comment(3, fixture("table-form.md"), "2026-11-01T01:00:00Z", { login: "someone" }),
    // A report dated after the window is left out.
    comment(3, fixture("heading-form.md"), "2026-12-05T01:00:00Z"),
    // Triage: issue 5 plan then revised; issue 6 questions; issue 7 plan
    // then questions; issue 8 untriaged.
    comment(5, "## Triage\n\nplan", "2026-10-30T01:00:00Z"),
    comment(5, "## Triage (revised)\n\nplan", "2026-10-31T01:00:00Z"),
    comment(6, "## Triage: questions\n\nq", "2026-10-30T01:00:00Z"),
    comment(7, "## Triage\n\nplan", "2026-10-30T01:00:00Z"),
    comment(7, "## Triage: questions\n\nq", "2026-10-31T01:00:00Z"),
    comment(8, "## Triage\n\nby a person", "2026-10-30T01:00:00Z", { login: "someone" }),
  ]);
  r.set(`/repos/${REPO}/actions/workflows/pr-review.yml/runs`, {
    total_count: reviewRuns.length,
    workflow_runs: reviewRuns.map((x) => ({ id: x.id, conclusion: x.conclusion, created_at: x.created_at ?? "2026-11-02T10:00:00Z" })),
  });
  r.set(`/repos/${REPO}/actions/workflows/issue-triage.yml/runs`, {
    total_count: triageRuns.length,
    workflow_runs: triageRuns.map((x) => ({ id: x.id, conclusion: x.conclusion, created_at: "2026-11-02T10:00:00Z" })),
  });
  for (const run of [...reviewRuns, ...triageRuns]) r.set(`/repos/${REPO}/actions/runs/${run.id}/jobs`, { jobs: run.jobs });
  for (const [id, msgs] of Object.entries(annotations)) {
    r.set(`/repos/${REPO}/check-runs/${id}/annotations`, msgs.map((message) => ({ message })));
  }
  return r;
}

function fakeFetch(r, seen) {
  return async (url, init) => {
    seen.push({ url, method: init?.method, auth: init?.headers?.authorization });
    const u = new URL(url);
    const body = r.get(u.pathname);
    const status = body === undefined ? 404 : 200;
    return {
      status,
      headers: { get: (n) => ({ "x-ratelimit-remaining": "4000", "x-ratelimit-reset": "0" })[n] ?? null },
      text: async () => JSON.stringify(body ?? { message: "Not Found" }),
    };
  };
}

async function run(extra = {}) {
  const seen = [];
  const api = makeApi({ token: "t0ken", fetch: fakeFetch(routes(), seen), ...extra });
  const collected = await collect({ repos: [REPO, GONE], since: "2026-10-21", until: "2026-12-04", api });
  return { result: aggregate(collected), seen, api };
}

test("review figures: rounds, reports, no-new share by round, findings and final status", async () => {
  const { result } = await run();
  const t = result.total;
  assert.equal(t.repos, 2);
  assert.equal(t.pulls, 3);
  assert.equal(t.reviewedPulls, 2);
  assert.deepEqual(t.rounds.hist, { 1: 1, 2: 1 });
  assert.equal(t.rounds.max, 2);
  assert.deepEqual(t.reports.byRound, { R1: 2, R2: 1 });
  assert.equal(t.reports.full, 3);
  assert.equal(t.reports.addenda, 1);
  // PR 2's R1 had none; PR 1's R1 and R2 each had a new one.
  assert.deepEqual(t.reports.noNewByRound, { R1: 1 });
  assert.equal(t.reports.addendaNoNew, 1);
  assert.deepEqual(t.reviewers, { "Claude Code": 3, OpenCode: 1 });
  assert.equal(t.findings.total, 3);
  assert.deepEqual(t.findings.bySeverity, { P1: 1, P2: 2 });
  assert.deepEqual(t.findings.bySeverityStatus, {
    "P1|Fixed": 1,
    "P2|Partly fixed": 1,
    "P2|no later status": 1,
  });
});

test("scan figures come from each pull request's record", async () => {
  const { result } = await run();
  assert.deepEqual(result.total.scan, {
    records: 3,
    outcomes: { "no findings": 1, findings: 1, "not completed": 1 },
    findings: 1,
    withCandidates: 1,
    candidates: 3,
    kept: 1,
  });
});

test("triage figures: plans, revised plans, questions, re-triage and closing pull requests", async () => {
  const { result } = await run();
  assert.deepEqual(result.total.triage, {
    issues: 4,
    comments: { plan: 2, revised: 1, questions: 2 },
    triaged: 3,
    withPlan: 2,
    lastQuestions: 2,
    moreThanOnce: 2,
    // #5 and #6 are closed by merged pull requests; #7 is "part of", #8's
    // pull request is not merged.
    closedByMergedPr: 2,
  });
});

test("final-head coverage compares the merged head with the reviewed and scanned heads", async () => {
  const { result } = await run();
  // PR 1: addendum and scan on HEAD2. PR 2: review on HEAD1 (stale), scan
  // on its merged HEAD3.
  assert.deepEqual(result.total.merged, { total: 2, reviewedHead: 1, scannedHead: 2, both: 1 });
});

test("model jobs: outcomes, time limit versus superseded, runner, failing step and the failure rate", async () => {
  const { result, seen } = await run();
  const j = result.total.jobs["pr-review"];
  assert.equal(j.started, 5);
  assert.deepEqual(j.byOutcome, {
    success: 1,
    failure: 1,
    "timed out": 1,
    superseded: 1,
    "cancelled (by hand or other)": 1,
  });
  // Failed or timed out over started less superseded: 2 of 4.
  assert.equal(j.failed, 2);
  assert.equal(j.denominator, 4);
  assert.equal(j.failureRate, 0.5);
  assert.deepEqual(j.byRunner, {
    "OpenCode|failure": 1,
    "OpenCode|timed out": 1,
    "Claude Code|superseded": 1,
    "Claude Code|cancelled (by hand or other)": 1,
  });
  assert.equal(j.byStep["failure|Fail when no review report was posted"], 1);
  assert.equal(j.byStep["timed out|Run the review on OpenCode"], 1);
  assert.deepEqual(j.stepDurations["Run the review|succeeded"], { n: 1, median: 600, p90: 600, max: 600 });
  assert.equal(result.total.unrecognised["pr-review"], 1);
  assert.equal(result.total.notStarted["pr-review"], 1);
  assert.equal(result.total.jobs["issue-triage"].byRunner["OpenCode|failure"], undefined);
  assert.equal(result.total.modelJobs.failed, 2);
  assert.equal(result.total.modelJobs.denominator, 5);
  // Model-job minutes: six started jobs of 30 minutes each.
  assert.equal(j.minutes + result.total.jobs["issue-triage"].minutes, 180);
  // A skipped run's jobs are not fetched; only cancelled model jobs'
  // annotations are.
  assert.ok(!seen.some((s) => s.url.includes("/runs/108/")));
  assert.deepEqual(
    seen.filter((s) => s.url.includes("/annotations")).map((s) => new URL(s.url).pathname.split("/")[5]).sort(),
    ["13", "14", "15"],
  );
});

test("a cancelled job whose annotations cannot be read is unclassified", () => {
  const c = classifyJob(job(1, "pr-review", "cancelled", [step("Run the scan", "cancelled", T(1), T(2))]), null);
  assert.equal(c.outcome, "cancelled (unclassified)");
  assert.equal(classifyJob(job(2, "pr-review", "timed_out", [step("Run the scan", "cancelled", T(1), T(2))]), []).outcome, "timed out");
  assert.equal(classifyJob(settings(3), undefined), null);
});

test("verdict check runs are not jobs, step-less jobs did not start, and the old scan action is a model step", () => {
  assert.equal(classifyJob(job(4, "pr-review verdict", "success", []), undefined), null);
  assert.deepEqual(classifyJob(job(5, "security-scan", "skipped", []), undefined), { kind: "not started", conclusion: "skipped" });
  assert.equal(classifyJob(job(6, "pr-review", "cancelled", []), undefined).kind, "not started");
  assert.equal(classifyJob(job(7, "security-scan", "success", [step("Some other step", "success", T(1), T(2))]), undefined).kind, "unrecognised");
  const old = classifyJob(
    job(8, "security-scan", "failure", [step("Run anthropics/claude-code-security-review@0c6a49f1fa56", "failure", T(1), T(4))]),
    undefined,
  );
  assert.equal(old.kind, "model");
  assert.equal(old.runner, "Claude Code");
  assert.equal(old.outcome, "failure");
});

test("the default output names no repository and says how the failure rate is defined", async () => {
  const { result } = await run();
  const out = formatReport(result);
  assert.ok(!out.includes("acme"), out);
  assert.ok(!out.includes("widgets") && !out.includes("hidden"));
  assert.match(out, /Repositories: 2; unreadable with this token: 1\./);
  assert.match(out, /Numerator: model jobs that failed or reached their time limit\. Denominator: model jobs that started, less those superseded by a newer run/);
  assert.match(out, /the API gives both the conclusion "cancelled"/);
  assert.match(out, /Workflow not found \(not installed, or renamed\): security-scan in 1 repository\./);
  assert.match(out, /\| pr-review \| 7 \| 5 \| 1 \| 1 \| 1 \| 1 \| 1 \| 50% \|/);
});

test("--per-repo adds rows naming each repository, the unreadable one too", async () => {
  const { result } = await run();
  const out = formatReport(result, { perRepo: true });
  assert.match(out, /\| acme\/widgets \| yes \| 3 \|/);
  assert.match(out, /\| acme\/hidden \| no: repository \(HTTP 404\) \|/);
  assert.match(out, /security-scan/);
});

test("the client sends GET only, with the token, to the API host only", async () => {
  const { seen, api } = await run();
  assert.ok(seen.length > 10);
  assert.ok(seen.every((s) => s.method === "GET"));
  assert.ok(seen.every((s) => s.auth === "Bearer t0ken"));
  await assert.rejects(api.get("/repos/x/y", { method: "POST" }), /GET requests only/);
  await assert.rejects(api.get("https://example.com/x"), /outside/);
});

test("the cache answers a rerun without a request and holds no token", async () => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "outcomes-cache-"));
  try {
    const first = await run({ cacheDir });
    const second = await run({ cacheDir });
    assert.ok(first.seen.length > 0);
    assert.equal(second.seen.length, 0);
    assert.deepEqual(second.result, first.result);
    for (const f of fs.readdirSync(cacheDir)) {
      assert.ok(!fs.readFileSync(path.join(cacheDir, f), "utf8").includes("t0ken"));
    }
  } finally {
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
});

test("rate limits: a secondary limit waits and retries, and low headroom waits for the reset", async () => {
  const waits = [];
  let n = 0;
  const fetch = async () => {
    n++;
    if (n === 1) {
      return { status: 403, headers: { get: (h) => (h === "retry-after" ? "7" : null) }, text: async () => "secondary rate limit" };
    }
    return {
      status: 200,
      headers: { get: (h) => ({ "x-ratelimit-remaining": "10", "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 60) })[h] ?? null },
      text: async () => "{}",
    };
  };
  const api = makeApi({ token: "x", fetch, reserve: 500, wait: async (ms) => waits.push(ms) });
  const res = await api.get("/rate");
  assert.equal(res.status, 200);
  assert.equal(n, 2);
  assert.equal(waits[0], 7000);
  assert.ok(waits[1] > 50000);
});

test("runs: a range over 1,000 runs is split", async () => {
  const asked = [];
  const fetch = async (url) => {
    const u = new URL(url);
    const created = u.searchParams.get("created");
    if (u.pathname.endsWith("/runs")) asked.push(created);
    let body;
    if (u.pathname === "/repos/o/r") body = {};
    else if (u.pathname.endsWith("/pr-review.yml/runs")) body = { total_count: created === "2026-11-01..2026-11-04" ? 1500 : 3, workflow_runs: [] };
    else if (u.pathname.endsWith("/runs")) body = { total_count: 0, workflow_runs: [] };
    else body = [];
    return { status: 200, headers: { get: () => null }, text: async () => JSON.stringify(body) };
  };
  await collect({ repos: ["o/r"], since: "2026-11-01", until: "2026-11-04", api: makeApi({ fetch }) });
  assert.ok(asked.includes("2026-11-01..2026-11-02"));
  assert.ok(asked.includes("2026-11-03..2026-11-04"));
});

test("arguments: repositories, window and flags", () => {
  const o = parseArgs(["--repos=a/b, c/d", "--since=2026-10-21", "--until=2026-12-04", "--per-repo"]);
  assert.deepEqual(o.repos, ["a/b", "c/d"]);
  assert.equal(o.perRepo, true);
  assert.throws(() => parseArgs(["--repos=a/b", "--since=2026-10-21"]), /--until/);
  assert.throws(() => parseArgs(["--repos=a", "--since=2026-10-21", "--until=2026-12-04"]), /owner\/name/);
  assert.throws(() => parseArgs(["--repos=a/b", "--since=2026-12-21", "--until=2026-12-04"]), /after/);
  assert.equal(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 90), 9);
  assert.equal(percentile([1, 2, 3], 50), 2);
});
