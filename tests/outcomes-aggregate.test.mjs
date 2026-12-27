// The outcome script's collection and aggregation (scripts/outcomes.mjs),
// against a fake GitHub API: what each figure counts, the window's edges,
// the failure rates and their denominators, the time-limit and superseded
// split, jobs that ended before their model step, partial reads,
// final-head coverage, an unreadable repository, the GET-only client and
// its redirects, retries and cache, and output and errors that name no
// repository unless --per-repo asks for it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  aggregate,
  classifyJob,
  collect,
  formatReport,
  main,
  makeApi,
  parseArgs,
  percentile,
  windowOf,
} from "../scripts/outcomes.mjs";

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "outcomes");
const fixture = (name) => fs.readFileSync(path.join(dir, name), "utf8");

const REPO = "acme/widgets";
const GONE = "acme/hidden";
const BOT = { login: "github-actions[bot]" };
const HEAD1 = "a".repeat(40);
const HEAD2 = "d".repeat(40);
const HEAD3 = "9".repeat(40);
const HEAD15 = "f".repeat(40);
const BASE = "1".repeat(40);
const noWait = async () => {};

const comment = (n, body, at, user = BOT) => ({
  issue_url: `https://api.github.com/repos/${REPO}/issues/${n}`,
  user,
  body,
  created_at: at,
});
const scanRecord = (head, outcome = "### Security scan: completed, no findings", extra = "") =>
  `<!-- security-scan-record -->\n${outcome}\n\nSecurity scan record: scanned head ${head} against main at ${BASE} on 2026-11-02T00:00:00Z. The workflow updates this comment.${extra}`;
const report = (round, head, runner = "Claude Code", extra = "") =>
  `## Review R${round}: No blocking findings\n\n- **Reviewer:** ${runner} (m)\nHead reviewed: ${head}\n${extra}\n### Coverage\n\nAll.\n`;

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
const settings = (id) => ({
  ...job(id, "settings", "success", [step("Read the settings", "success", T(0), T(1))]),
  started_at: T(0),
  completed_at: T(1),
  labels: ["ubuntu-slim"],
  runner_name: "GitHub Actions 1",
});
const IN = "2026-11-02T10:00:00Z";

// pr-review runs. `attempts` are the jobs only `filter=all` returns.
const reviewRuns = [
  {
    id: 101,
    created_at: "2026-10-21T00:00:00Z",
    conclusion: "success",
    attempts: [job(10, "pr-review", "failure", [step("Run the review", "failure", T(1), T(2))])],
    jobs: [
      settings(1),
      job(11, "pr-review", "success", [
        step("Run the review", "success", T(1), T(11)),
        step("Run the review on OpenCode", "skipped", null, null),
      ], 2),
      job(30, "pr-review verdict", "success", []),
    ],
  },
  {
    id: 102,
    created_at: "2026-12-04T23:59:59Z",
    conclusion: "failure",
    jobs: [
      job(12, "pr-review", "failure", [
        step("Run the review", "skipped", null, null),
        step("Run the review on OpenCode", "success", T(1), T(5)),
        step("Fail when no review report was posted", "failure", T(5), T(6)),
      ]),
    ],
  },
  { id: 103, conclusion: "cancelled", jobs: [job(13, "pr-review", "cancelled", [step("Run the review on OpenCode", "cancelled", T(1), T(30))])] },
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
  { id: 105, conclusion: "cancelled", jobs: [job(15, "pr-review", "cancelled", [step("Run the review", "cancelled", T(1), T(2))])] },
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
  // Just outside the window at each end: listed by a fake that ignores
  // `created`, but not counted.
  { id: 109, created_at: "2026-10-20T23:59:59Z", conclusion: "failure", jobs: [job(19, "pr-review", "failure", [step("Run the review", "failure", T(1), T(2))])] },
  { id: 114, created_at: "2026-12-05T00:00:00Z", conclusion: "failure", jobs: [job(24, "pr-review", "failure", [step("Run the review", "failure", T(1), T(2))])] },
  {
    id: 110,
    conclusion: "failure",
    jobs: [
      job(20, "pr-review", "failure", [
        step("Install OpenCode", "failure", T(0), T(1)),
        step("Run the review on OpenCode", "skipped", null, null),
      ]),
    ],
  },
  // Annotations unreadable (403).
  { id: 111, conclusion: "cancelled", jobs: [job(21, "pr-review", "cancelled", [step("Run the review", "cancelled", T(1), T(2))])] },
  // Jobs listing fails (500 after retries).
  { id: 112, conclusion: "failure", jobs: [] },
  // Timed out with no failed or cancelled step: the last step that started.
  {
    id: 113,
    conclusion: "cancelled",
    jobs: [
      job(23, "pr-review", "cancelled", [
        step("Run the review", "success", T(1), T(20)),
        { name: "Fail when no review report was posted", conclusion: null, status: "in_progress", started_at: T(20), completed_at: null },
      ]),
    ],
  },
  // Ended before the model step: skipped by design after a step ran,
  // superseded, cancelled while queued, and failed before any step ran.
  {
    id: 115,
    conclusion: "success",
    jobs: [job(25, "pr-review", "success", [step("Skip a draft", "success", T(0), T(1)), step("Run the review", "skipped", null, null)])],
  },
  {
    id: 116,
    conclusion: "cancelled",
    jobs: [job(26, "pr-review", "cancelled", [step("Install OpenCode", "cancelled", T(0), T(1)), step("Run the review", "skipped", null, null)])],
  },
  { id: 117, conclusion: "cancelled", jobs: [job(27, "pr-review", "cancelled", [])] },
  { id: 118, conclusion: "failure", jobs: [job(28, "pr-review", "failure", [])] },
  {
    id: 119,
    conclusion: "success",
    jobs: [job(29, "pr-review", "success", [step("Skip an edit", "success", T(0), T(1)), step("Run the review", "skipped", null, null)])],
  },
];
const annotations = {
  13: ["The job has exceeded the maximum execution time of 30m0s", "The operation was canceled."],
  14: ["Canceling since a higher priority waiting request for pr-review-1 exists", "The operation was canceled."],
  15: ["The operation was canceled."],
  23: ["The job has exceeded the maximum execution time of 30m0s"],
  26: ["Canceling since a higher priority waiting request for pr-review-2 exists", "The operation was canceled."],
};
const triageRuns = [
  { id: 201, conclusion: "success", jobs: [settings(32), job(31, "triage", "success", [step("Run the triage on OpenCode", "success", T(1), T(3))])] },
];

// pr-issue-link runs: one with a settings job and its link job, one with
// the single consolidated job, one whose link job was skipped after its
// settings job, and one whose job was cancelled before it started.
const linkJob = (id, seconds, extra = {}) => ({
  id,
  name: "pr-issue-link",
  runner_name: "GitHub Actions 2",
  conclusion: "success",
  started_at: T(0),
  completed_at: new Date(Date.parse(T(0)) + seconds * 1000).toISOString().replace(".000", ""),
  steps: [step("Look for a closing issue or a No issue line", "success", T(0), T(1))],
  ...extra,
});
const linkRuns = [
  { id: 301, conclusion: "success", jobs: [{ ...settings(3011), name: "pr-issue-link settings" }, linkJob(3012, 10)] },
  { id: 302, conclusion: "success", jobs: [linkJob(3021, 70)] },
  {
    id: 303,
    conclusion: "success",
    jobs: [{ ...settings(3031), name: "pr-issue-link settings" }, linkJob(3032, 0, { conclusion: "skipped", started_at: null, completed_at: null, runner_name: "", steps: [] })],
  },
  // As the jobs API gives a job cancelled while queued: a started_at, no
  // runner and no steps.
  { id: 304, conclusion: "cancelled", jobs: [linkJob(3041, 7, { conclusion: "cancelled", runner_name: "", steps: [] })] },
];

function routes() {
  const r = new Map();
  r.set(`/repos/${REPO}`, { full_name: REPO });
  // The closed pull requests by last update: 16 was created before the
  // window (so the listing by creation never reaches it) and merged in it,
  // closing #20; 17 merged a second before the window opened.
  const closedByUpdate = [
    { number: 1, created_at: "2026-11-01T00:00:00Z", updated_at: "2026-11-03T00:00:00Z", merged_at: "2026-11-03T00:00:00Z", body: "Closes #5" },
    { number: 16, created_at: "2026-09-15T00:00:00Z", updated_at: "2026-11-10T00:00:00Z", merged_at: "2026-11-10T00:00:00Z", body: "Closes #20" },
    { number: 17, created_at: "2026-09-15T00:00:00Z", updated_at: "2026-10-21T00:00:00Z", merged_at: "2026-10-20T23:59:59Z", body: "Closes #21" },
    // Merged in the window; its closing keywords are a template's hint and
    // an example in a fence, which GitHub does not link.
    {
      number: 18,
      created_at: "2026-09-15T00:00:00Z",
      updated_at: "2026-11-12T00:00:00Z",
      merged_at: "2026-11-12T00:00:00Z",
      body: "<!-- Write Closes #21 when it closes an issue -->\nTidies the docs.\n\n```text\nCloses #21\n```\n",
    },
  ];
  const byCreation = [
    { number: 1, created_at: "2026-11-01T00:00:00Z", merged_at: "2026-11-03T00:00:00Z", head: { sha: HEAD2 }, body: "Closes #5" },
    { number: 2, created_at: "2026-11-01T00:00:00Z", merged_at: "2026-11-03T00:00:00Z", head: { sha: HEAD3 }, body: "Fixes acme/widgets#6. Part of #7." },
    { number: 3, created_at: "2026-11-01T00:00:00Z", merged_at: null, head: { sha: HEAD1 }, body: "Closes #8" },
    { number: 11, created_at: "2026-10-21T00:00:00Z", merged_at: null, head: { sha: HEAD1 }, body: "" },
    { number: 12, created_at: "2026-12-04T23:59:59Z", merged_at: null, head: { sha: HEAD1 }, body: "" },
    { number: 13, created_at: "2026-10-20T23:59:59Z", merged_at: null, head: { sha: HEAD1 }, body: "" },
    { number: 14, created_at: "2026-12-05T00:00:00Z", merged_at: null, head: { sha: HEAD1 }, body: "" },
    // Created in the window, merged after it: not in final-head coverage.
    { number: 15, created_at: "2026-11-01T00:00:00Z", merged_at: "2026-12-06T00:00:00Z", head: { sha: HEAD15 }, body: "" },
    { number: 4, created_at: "2026-12-10T00:00:00Z", merged_at: null, head: { sha: HEAD1 }, body: "" },
    { number: 9, created_at: "2026-09-01T00:00:00Z", merged_at: "2026-09-02T00:00:00Z", head: { sha: HEAD1 }, body: "" },
    // Merged after the window: its closing reference is not counted.
    { number: 10, created_at: "2026-09-01T00:00:00Z", merged_at: "2026-12-10T00:00:00Z", head: { sha: HEAD1 }, body: "Closes #8" },
  ];
  r.set(`/repos/${REPO}/pulls`, (u) => ({
    body: u.searchParams.get("state") === "closed" && u.searchParams.get("sort") === "updated" ? closedByUpdate : byCreation,
  }));
  r.set(`/repos/${REPO}/issues`, [
    { number: 5, created_at: "2026-10-30T00:00:00Z" },
    { number: 6, created_at: "2026-10-30T00:00:00Z" },
    { number: 7, created_at: "2026-10-30T00:00:00Z" },
    { number: 8, created_at: "2026-10-30T00:00:00Z" },
    { number: 20, created_at: "2026-10-21T00:00:00Z" },
    { number: 21, created_at: "2026-12-04T23:59:59Z" },
    { number: 22, created_at: "2026-10-20T23:59:59Z" },
    { number: 23, created_at: "2026-12-05T00:00:00Z" },
    { number: 1, created_at: "2026-11-01T00:00:00Z", pull_request: {} },
  ]);
  r.set(`/repos/${REPO}/issues/comments`, [
    // Pull request 1: R1 with two findings, then R2 that fixes R1-01 and
    // adds R2-01, then an addendum on the merged head.
    comment(1, fixture("list-form.md"), "2026-11-01T01:00:00Z"),
    comment(1, fixture("earlier-findings.md"), "2026-11-02T01:00:00Z"),
    comment(1, `## Review R2 addendum: No blocking findings\n\n- **Reviewer:** Claude Code (m)\nHead reviewed: ${HEAD2}\n`, "2026-11-02T02:00:00Z"),
    comment(1, scanRecord(HEAD2), "2026-11-01T01:00:00Z"),
    // Edited after the window's end: counted apart, not read as its state then.
    { ...comment(1, scanRecord(HEAD1, "### Security scan: completed, 2 findings"), "2026-11-01T03:00:00Z"), updated_at: "2026-12-05T00:00:00Z" },
    // Pull request 2: a report with no findings on an older head; a scan
    // with a kept finding.
    comment(2, report(1, HEAD1, "OpenCode"), "2026-11-01T01:00:00Z"),
    comment(2, scanRecord(HEAD3, "### Security scan: completed, 1 finding", "\nThe scan found 3 candidate findings; a separate verification run kept 1."), "2026-11-01T01:00:00Z"),
    // Pull request 3: a scan that did not complete; a look-alike report by
    // a person, which is not a report; a bot comment that quotes a heading
    // and does not parse.
    comment(3, `<!-- security-scan-record -->\n<!-- scan-not-completed -->\n### Security scan: the latest run did not complete\n\nx\n<!-- /scan-not-completed -->\n`, "2026-11-01T01:00:00Z"),
    comment(3, fixture("table-form.md"), "2026-11-01T01:00:00Z", { login: "someone" }),
    comment(3, "A note that quotes `## Review R1` in passing.", "2026-11-01T01:00:00Z"),
    // A report dated after the window is left out.
    comment(3, fixture("heading-form.md"), "2026-12-05T00:00:00Z"),
    // Pull request 12: a report in the window's last second.
    comment(12, report(1, HEAD1), "2026-12-04T23:59:59Z"),
    // Pull request 15: a report on its merged head, which merged after the
    // window, a finding ID written in a form that is not read, and an entry
    // under a title that is not a findings title.
    comment(
      15,
      report(1, HEAD15, "Claude Code", "\n### Findings\n\n**R1-01 P2 Bold paragraph**: not a list item.\n\n### Blockers\n\n- **R1-02 P1 Under another title** · x\n"),
      "2026-11-01T01:00:00Z",
    ),
    // Triage: issue 5 plan then revised; issue 6 questions; issue 7 plan
    // then questions; issue 8 untriaged.
    comment(5, "## Triage\n\nplan", "2026-10-30T01:00:00Z"),
    comment(5, "## Triage (revised)\n\nplan", "2026-10-31T01:00:00Z"),
    comment(6, "## Triage: questions\n\nq", "2026-10-30T01:00:00Z"),
    comment(7, "## Triage\n\nplan", "2026-10-30T01:00:00Z"),
    comment(7, "## Triage: questions\n\nq", "2026-10-31T01:00:00Z"),
    comment(8, "## Triage\n\nby a person", "2026-10-30T01:00:00Z", { login: "someone" }),
  ]);
  const listing = (runs) => ({
    total_count: runs.length,
    workflow_runs: runs.map((x) => ({ id: x.id, conclusion: x.conclusion, created_at: x.created_at ?? IN })),
  });
  r.set(`/repos/${REPO}/actions/workflows/pr-review.yml/runs`, listing(reviewRuns));
  r.set(`/repos/${REPO}/actions/workflows/issue-triage.yml/runs`, listing(triageRuns));
  r.set(`/repos/${REPO}/actions/workflows/pr-issue-link.yml/runs`, listing(linkRuns));
  for (const run of [...reviewRuns, ...triageRuns, ...linkRuns]) {
    r.set(`/repos/${REPO}/actions/runs/${run.id}/jobs`, (u) =>
      run.id === 112
        ? { status: 500, body: { message: "Server Error" } }
        : { body: { jobs: [...(u.searchParams.get("filter") === "all" ? run.attempts ?? [] : []), ...run.jobs] } },
    );
  }
  for (const [id, msgs] of Object.entries(annotations)) {
    r.set(`/repos/${REPO}/check-runs/${id}/annotations`, msgs.map((message) => ({ message })));
  }
  r.set(`/repos/${REPO}/check-runs/21/annotations`, () => ({ status: 403, body: { message: "Resource not accessible by integration" } }));
  return r;
}

// The fake API. Comments come in two pages joined by a Link header.
function fakeFetch(r, seen) {
  return async (url, init) => {
    seen.push({ url, method: init?.method, auth: init?.headers?.authorization, redirect: init?.redirect });
    const u = new URL(url);
    let entry = r.get(u.pathname);
    let link = null;
    if (typeof entry === "function") entry = entry(u);
    else if (entry !== undefined) entry = { body: entry };
    if (entry && u.pathname.endsWith("/issues/comments")) {
      const all = entry.body;
      const half = Math.ceil(all.length / 2);
      if (u.searchParams.get("page") === "2") entry = { body: all.slice(half) };
      else {
        entry = { body: all.slice(0, half) };
        link = `<https://api.github.com${u.pathname}?page=2>; rel="next"`;
      }
    }
    const status = entry ? entry.status ?? 200 : 404;
    const body = entry ? entry.body : { message: "Not Found" };
    return {
      status,
      headers: { get: (n) => ({ "x-ratelimit-remaining": "4000", "x-ratelimit-reset": "0", link })[n] ?? null },
      text: async () => JSON.stringify(body),
    };
  };
}

async function run(extra = {}) {
  const seen = [];
  const api = makeApi({ token: "t0ken", fetch: fakeFetch(routes(), seen), wait: noWait, ...extra });
  const collected = await collect({ repos: [REPO, GONE], since: "2026-10-21", until: "2026-12-04", api });
  return { result: aggregate(collected), seen, api };
}

test("review figures: rounds, reports, no-new share by round, findings and final status", async () => {
  const { result } = await run();
  const t = result.total;
  assert.equal(t.repos, 2);
  // 1, 2, 3, 11, 12 and 15; not 13 or 14 (a second outside each end).
  assert.equal(t.pulls, 6);
  assert.equal(t.reviewedPulls, 4);
  assert.deepEqual(t.rounds.hist, { 1: 3, 2: 1 });
  assert.equal(t.rounds.max, 2);
  assert.deepEqual(t.reports.byRound, { R1: 4, R2: 1 });
  assert.equal(t.reports.full, 5);
  assert.equal(t.reports.addenda, 1);
  assert.deepEqual(t.reports.noNewByRound, { R1: 3 });
  assert.equal(t.reports.addendaNoNew, 1);
  assert.equal(t.reports.unparsed, 1);
  assert.equal(t.reports.unreadIds, 1);
  assert.equal(t.reports.strayIds, 1);
  assert.deepEqual(t.reviewers, { "Claude Code": 5, OpenCode: 1 });
  assert.equal(t.findings.total, 3);
  assert.deepEqual(t.findings.bySeverity, { P1: 1, P2: 2 });
  assert.deepEqual(t.findings.bySeverityStatus, {
    "P1|Fixed": 1,
    "P2|Partly fixed": 1,
    "P2|no later status": 1,
  });
});

test("the share lines: R2 and later leaves R1 out, and all reports count addenda", async () => {
  const { result } = await run();
  const out = formatReport(result);
  assert.match(out, /^- R1: 3 of 4 \(75%\)$/m);
  assert.match(out, /^- R2 and later: 0 of 1 \(0%\)$/m);
  assert.match(out, /^- all full reports: 3 of 5 \(60%\)$/m);
  assert.match(out, /^- all reports, addenda included: 4 of 6 \(67%\)$/m);
  assert.match(out, /^Bot comments containing "## Review R" that did not parse as a report: 1\.$/m);
  assert.match(
    out,
    /^Issues closed by a merged pull request \(a closing keyword in the body of a pull request merged in the window, outside HTML comments and fenced code\): 3\.$/m,
  );
  assert.match(out, /^Finding IDs in a findings section not read as an entry: 1\.$/m);
  assert.match(
    out,
    /^Entries under a title read neither as findings nor as earlier findings, and not read elsewhere in their report \(not counted above\): 1\.$/m,
  );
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
    afterWindow: 1,
  });
  assert.match(formatReport(result), /Scan records edited after the window's end, counted apart and left out: 1\./);
});

test("triage figures: plans, revised plans, questions, re-triage and closing pull requests", async () => {
  const { result } = await run();
  assert.deepEqual(result.total.triage, {
    // 5, 6, 7, 8, 20 and 21; not 22 or 23.
    issues: 6,
    comments: { plan: 2, revised: 1, questions: 2 },
    triaged: 3,
    withPlan: 2,
    lastQuestions: 2,
    moreThanOnce: 2,
    // #5 and #6 are closed by merged pull requests, and #20 by one created
    // before the window and merged in it; #7 is "part of", #8's pull
    // requests are not merged, or merged after the window, and #21's merged
    // before it or name it only in a comment and a fence.
    closedByMergedPr: 3,
  });
});

test("final-head coverage compares the merged head with the reviewed and scanned heads, in the window", async () => {
  const { result } = await run();
  // PR 1: addendum and scan on HEAD2. PR 2: review on HEAD1 (stale), scan
  // on its merged HEAD3. PR 15 merged after the window.
  assert.deepEqual(result.total.merged, { total: 2, reviewedHead: 1, scannedHead: 2, both: 1 });
});

test("model jobs: outcomes, time limit versus superseded, runner, failing step and the failure rates", async () => {
  const { result, seen } = await run();
  const j = result.total.jobs["pr-review"];
  assert.equal(j.started, 8);
  assert.deepEqual(j.byOutcome, {
    success: 1,
    failure: 2,
    "timed out": 2,
    superseded: 1,
    "cancelled (by hand or other)": 1,
    "cancelled (unclassified)": 1,
  });
  // Failed or timed out over started less superseded: 4 of 7.
  assert.equal(j.failed, 4);
  assert.equal(j.denominator, 7);
  assert.deepEqual(j.byRunner, {
    "Claude Code|failure": 1,
    "OpenCode|failure": 1,
    "OpenCode|timed out": 1,
    "Claude Code|superseded": 1,
    "Claude Code|cancelled (by hand or other)": 1,
    "Claude Code|cancelled (unclassified)": 1,
    "Claude Code|timed out": 1,
  });
  assert.deepEqual(j.byStep, {
    "failure|Run the review": 1,
    "failure|Fail when no review report was posted": 1,
    "timed out|Run the review on OpenCode": 1,
    "superseded|Run the review": 1,
    "cancelled (by hand or other)|Run the review": 1,
    "cancelled (unclassified)|Run the review": 1,
    "timed out|Fail when no review report was posted": 1,
  });
  // Jobs that ended before their model step keep how and where.
  assert.deepEqual(j.notStarted, { failure: 3, "skipped by design": 2, superseded: 1, "cancelled while queued": 1 });
  assert.deepEqual(j.preByStep, {
    "failure|Fail when the settings job failed": 1,
    "failure|Install OpenCode": 1,
    "failure|(no step ran)": 1,
  });
  // Wider: the model jobs' 4 of 7, plus the three failures before the model
  // step (one before any step ran) in both parts; the by-design skip, the
  // superseded job and the one cancelled while queued in neither.
  assert.equal(j.widerFailed, 7);
  assert.equal(j.widerDenominator, 10);
  // Durations split by how the job ended.
  assert.deepEqual(j.stepDurations["Run the review|succeeded"], { n: 1, median: 600, p90: 600, max: 600 });
  assert.equal(j.stepDurations["Run the review|superseded or cancelled"].n, 3);
  assert.equal(j.stepDurations["Run the review|failed or timed out"].n, 2);
  assert.equal(j.stepDurations["Run the review on OpenCode|failed or timed out"].n, 2);
  assert.equal(result.total.unrecognised["pr-review"], 1);
  assert.equal(result.total.runsListed["pr-review"], 16);
  assert.deepEqual(result.total.modelJobs, { failed: 4, denominator: 8, failureRate: 0.5, widerFailed: 7, widerDenominator: 11, unclassified: 1, stepsWithoutEnd: 0 });
  // Model-job minutes: nine started model jobs of 30 minutes each.
  assert.equal(j.minutes + result.total.jobs["issue-triage"].minutes, 270);
  // A skipped run's jobs are not fetched; only cancelled model jobs'
  // annotations are.
  assert.ok(!seen.some((s) => s.url.includes("/runs/108/")));
  assert.deepEqual(
    [...new Set(seen.filter((s) => s.url.includes("/annotations")).map((s) => new URL(s.url).pathname.split("/")[5]))].sort(),
    ["13", "14", "15", "21", "23", "26"],
  );
});

test("OpenAI Responses jobs, verification steps and reports count under their runner", () => {
  const result = aggregate({
    window: windowOf("2026-10-21", "2026-12-04"),
    repos: [{
      repo: REPO,
      pulls: [{ number: 1, created_at: T(0) }],
      closedPulls: [],
      issues: [],
      comments: [comment(1, report(1, HEAD1, "OpenAI Responses"), T(10))],
      runs: {
        "pr-review": [{
          created_at: T(0),
          jobs: [job(1, "pr-review", "failure", [
            step("Run the review on OpenCode", "skipped", null, null),
            step("Run the review on OpenAI", "failure", T(1), T(2)),
          ])],
        }],
        "security-scan": [{
          created_at: T(0),
          jobs: [job(2, "security-scan", "failure", [
            step("Run the scan on OpenAI", "success", T(1), T(2)),
            step("Verify the candidate findings on OpenAI", "failure", T(2), T(3)),
          ])],
        }],
        "issue-triage": [{
          created_at: T(0),
          jobs: [job(3, "triage", "success", [
            step("Run the triage on OpenAI", "success", T(1), T(2)),
          ])],
        }],
      },
    }],
  });
  const { jobs, modelJobs, reviewers, unrecognised } = result.total;
  assert.deepEqual(reviewers, { "OpenAI Responses": 1 });
  assert.deepEqual(unrecognised, {});
  assert.equal(modelJobs.failed, 2);
  assert.equal(modelJobs.denominator, 3);
  assert.deepEqual(jobs["pr-review"].byRunner, { "OpenAI Responses|failure": 1 });
  assert.deepEqual(jobs["security-scan"].byRunner, { "OpenAI Responses|failure": 1 });
  assert.deepEqual(jobs["security-scan"].byStep, { "failure|Verify the candidate findings on OpenAI": 1 });
  assert.equal(jobs["security-scan"].stepDurations["Run the scan on OpenAI|failed or timed out"].n, 1);
  assert.equal(jobs["security-scan"].stepDurations["Verify the candidate findings on OpenAI|failed or timed out"].n, 1);
  assert.equal(jobs["issue-triage"].stepDurations["Run the triage on OpenAI|succeeded"].n, 1);
  const output = formatReport(result);
  assert.match(output, /^\| security-scan \| OpenAI Responses \| 1 \| 0 \| 0 \| 0 \|$/m);
  assert.match(output, /Reports by runner .*OpenAI Responses 1\./);
});

test("settings jobs are counted by workflow, runner and rounded minutes", async () => {
  const { result } = await run();
  const one = {
    count: 1,
    runs: 1,
    minutes: 1,
    rounded: 1,
    byOutcome: { success: 1 },
    byRunner: { "ubuntu-slim": 1 },
  };
  assert.deepEqual(result.total.settings["pr-review"], one);
  assert.deepEqual(result.total.settings["issue-triage"], one);
});

test("a model-free workflow's jobs are counted by the runners they took, its settings jobs among them", async () => {
  const { result } = await run();
  // Runs 301 (two jobs), 302 (one) and 303 (its settings job only); 304
  // took no runner. 60 s + 10 s + 70 s + 60 s, each rounded up.
  assert.deepEqual(result.total.runnerJobs["pr-issue-link"], {
    runs: 3,
    jobs: 4,
    perRun: 4 / 3,
    minutes: 200 / 60,
    rounded: 1 + 1 + 2 + 1,
  });
  assert.deepEqual(result.total.settings["pr-issue-link"], {
    count: 2,
    runs: 2,
    minutes: 2,
    rounded: 2,
    byOutcome: { success: 2 },
    byRunner: { "ubuntu-slim": 2 },
  });
  // Not counted as model jobs.
  assert.equal(result.total.jobs["pr-issue-link"], undefined);
  const out = formatReport(result);
  assert.match(out, /^\| pr-issue-link \| 3 \| 4 \| 1\.33 \| 3 \| 5 \|$/m);
  assert.match(out, /^\| pr-issue-link \| 2 \| 2 \| 2 \| 2 \| ubuntu-slim 2 \|$/m);
});

test("partial reads are counted and the unclassified jobs are named as such", async () => {
  const { result } = await run();
  assert.deepEqual(result.total.partial, { runs: 1, annotations: 1, repos: 0 });
  const out = formatReport(result);
  assert.match(out, /^Partial reads: 1 runs whose jobs could not be read \(their jobs are missing from every figure below\), 1 cancelled jobs whose annotations could not be read\.$/m);
  assert.match(out, /For 1 cancelled jobs the annotations could not be read, so the API could not tell a time limit from a superseded or manual cancel/);
});

test("a repository read in part is reported as partial, and its data still counts", () => {
  const result = aggregate({
    window: windowOf("2026-10-21", "2026-12-04"),
    repos: [
      { repo: "acme/widgets", partial: "issues (HTTP 500)", absent: [], pulls: [{ number: 4, created_at: T(5), updated_at: T(5) }], closedPulls: [], issues: [], comments: [], runs: {} },
    ],
  });
  assert.equal(result.total.partial.repos, 1);
  assert.equal(result.total.unreadable, 0);
  assert.equal(result.total.pulls, 1);
  const out = formatReport(result);
  assert.match(out, /Repositories: 1; unreadable with this token: 0; read in part: 1\./);
  assert.match(formatReport(result, { perRepo: true }), /\| acme\/widgets \| yes \(in part: issues \(HTTP 500\)\) \|/);
});

test("collect keeps a repository's pulls when its issues listing fails, and marks it partial", async () => {
  const fetch = async (url) => {
    const p = new URL(url).pathname;
    if (p === "/repos/acme/widgets") return response(200, { full_name: "acme/widgets" });
    if (p === "/repos/acme/widgets/pulls") return response(200, [{ number: 7, created_at: T(5), updated_at: T(5), state: "open" }]);
    if (p === "/repos/acme/widgets/issues") return response(500, { message: "boom" });
    return response(200, []);
  };
  const api = makeApi({ token: "t", fetch, wait: noWait });
  const { repos } = await collect({ repos: ["acme/widgets"], since: "2026-10-21", until: "2026-12-04", api });
  assert.equal(repos[0].partial, "issues (HTTP 500)");
  assert.equal(repos[0].unreadable, undefined);
  assert.equal(repos[0].pulls.length, 1);
  const result = aggregate({ window: windowOf("2026-10-21", "2026-12-04"), repos });
  assert.equal(result.total.partial.repos, 1);
  assert.equal(result.total.unreadable, 0);
  assert.equal(result.total.pulls, 1);
});

test("a model step with no completion time is counted and said", () => {
  const result = aggregate({
    window: windowOf("2026-10-21", "2026-12-04"),
    repos: [
      {
        repo: "acme/widgets",
        absent: [],
        pulls: [],
        closedPulls: [],
        issues: [],
        comments: [],
        runs: {
          "pr-review": [
            {
              id: 1,
              created_at: "2026-11-02T00:00:00Z",
              conclusion: "cancelled",
              annotations: {},
              jobs: [
                {
                  id: 9,
                  name: "pr-review",
                  conclusion: "cancelled",
                  started_at: "2026-11-02T10:00:00Z",
                  completed_at: "2026-11-02T10:30:00Z",
                  steps: [
                    {
                      name: "Run the review",
                      conclusion: "cancelled",
                      status: "in_progress",
                      started_at: "2026-11-02T10:01:00Z",
                      completed_at: null,
                    },
                  ],
                },
              ],
            },
          ],
        },
      },
    ],
  });
  assert.equal(result.total.modelJobs.stepsWithoutEnd, 1);
  assert.match(formatReport(result), /1 model steps have no completion time and are left out of the step durations\./);
});

test("jobs that ended before the model step: by how they ended, and step-less jobs", () => {
  const pre = classifyJob(job(1, "pr-review", "failure", [step("Install OpenCode", "failure", T(0), T(1)), step("Run the review on OpenCode", "skipped", null, null)]), undefined);
  assert.deepEqual(pre, { kind: "not started", end: "failure", failingStep: "Install OpenCode", ranSteps: true });
  const skip = classifyJob(job(2, "security-scan", "success", [step("Skip an edit", "success", T(0), T(1)), step("Run the scan", "skipped", null, null)]), undefined);
  assert.equal(skip.end, "skipped by design");
  assert.deepEqual(classifyJob(job(3, "security-scan", "skipped", []), undefined), { kind: "not started", end: "skipped by design", failingStep: null, ranSteps: false });
  assert.equal(classifyJob(job(4, "pr-review", "cancelled", []), undefined).end, "cancelled while queued");
  const timedOut = classifyJob(job(5, "pr-review", "cancelled", [step("Install OpenCode", "cancelled", T(0), T(30)), step("Run the review", "skipped", null, null)]), ["The job has exceeded the maximum execution time of 30m0s"]);
  assert.equal(timedOut.end, "timed out");
  assert.equal(timedOut.failingStep, "Install OpenCode");
});

test("a cancelled job whose annotations cannot be read is unclassified", () => {
  const c = classifyJob(job(1, "pr-review", "cancelled", [step("Run the scan", "cancelled", T(1), T(2))]), null);
  assert.equal(c.outcome, "cancelled (unclassified)");
  assert.equal(classifyJob(job(2, "pr-review", "timed_out", [step("Run the scan", "cancelled", T(1), T(2))]), []).outcome, "timed out");
  assert.deepEqual(classifyJob(settings(3), undefined), {
    kind: "settings",
    outcome: "success",
    runner: "ubuntu-slim",
    seconds: 60,
  });
});

test("verdict check runs are not jobs, and the old scan action is a model step", () => {
  assert.equal(classifyJob(job(4, "pr-review verdict", "success", []), undefined), null);
  assert.equal(classifyJob(job(7, "security-scan", "success", [step("Some other step", "success", T(1), T(2))]), undefined).kind, "unrecognised");
  const old = classifyJob(
    job(8, "security-scan", "failure", [step("Run anthropics/claude-code-security-review@0c6a49f1fa56", "failure", T(1), T(4))]),
    undefined,
  );
  assert.equal(old.kind, "model");
  assert.equal(old.runner, "Claude Code");
  assert.equal(old.outcome, "failure");
});

test("the default output names no repository and says how the failure rates are defined", async () => {
  const { result } = await run();
  const out = formatReport(result);
  assert.ok(!out.includes("acme"), out);
  assert.ok(!out.includes("widgets") && !out.includes("hidden"));
  assert.match(out, /Repositories: 2; unreadable with this token: 1; read in part: 0\./);
  assert.match(out, /Numerator: model jobs that failed or reached their time limit\. Denominator: model jobs whose model step started, less those superseded by a newer run/);
  assert.match(
    out,
    /^Wider failure rate: 7 of 11 \(64%\)\. Numerator: main jobs that failed or reached their time limit, in their model step, before it, or before any step ran\. Denominator: main jobs, less those skipped by design, superseded or cancelled while queued\.$/m,
  );
  assert.match(out, /the API gives both the conclusion "cancelled"/);
  assert.match(out, /Workflow not found \(not installed, or renamed\): security-scan in 1 repository\./);
  assert.match(out, /\| pr-review \| 16 \| 8 \| 1 \| 2 \| 2 \| 1 \| 2 \| 57% \|/);
  assert.match(out, /^\| pr-review \| 1 \| 1 \| 1 \| 1 \| ubuntu-slim 1 \|$/m);
  assert.match(out, /^\| pr-review \| 2 \| 3 \| 0 \| 1 \| 0 \| 0 \| 1 \|$/m);
  assert.match(out, /^\| pr-review \| failure \| Install OpenCode \| 1 \|$/m);
  assert.match(out, /outside the model-job failure rate, inside the wider one/);
  assert.match(out, /median and p90 are nearest-rank/);
});

test("--per-repo adds rows naming each repository, the unreadable one too", async () => {
  const { result } = await run();
  const out = formatReport(result, { perRepo: true });
  assert.match(out, /\| acme\/widgets \| yes \| 6 \|/);
  assert.match(out, /\| acme\/hidden \| no: repository \(HTTP 404\) \|/);
});

test("the client sends GET only, with the token, to the API host only, and follows Link pages", async () => {
  const { seen, api, result } = await run();
  assert.ok(seen.length > 10);
  assert.ok(seen.every((s) => s.method === "GET" && s.redirect === "manual"));
  assert.ok(seen.every((s) => s.auth === "Bearer t0ken"));
  assert.ok(seen.some((s) => s.url.endsWith("/issues/comments?page=2")));
  assert.equal(result.total.triage.comments.questions, 2);
  await assert.rejects(api.get("/repos/x/y", { method: "POST" }), /GET requests only/);
  await assert.rejects(api.get("https://example.com/x"), /outside/);
});

const response = (status, body, headers = {}) => ({
  status,
  headers: { get: (n) => headers[n] ?? null },
  text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
});

test("redirects: within the API host they are followed, to another host refused", async () => {
  const seen = [];
  const fetch = async (url) => {
    seen.push(url);
    if (url.endsWith("/repos/old/name")) return response(301, {}, { location: "/repos/new/name" });
    if (url.endsWith("/repos/new/name")) return response(200, { ok: true });
    if (url.endsWith("/repos/evil/x")) return response(302, {}, { location: "https://evil.example.com/steal" });
    return response(404, {});
  };
  const api = makeApi({ token: "t", fetch, wait: noWait });
  const ok = await api.get("/repos/old/name");
  assert.equal(ok.status, 200);
  assert.deepEqual(seen, ["https://api.github.com/repos/old/name", "https://api.github.com/repos/new/name"]);
  await assert.rejects(api.get("/repos/evil/x"), /refusing a redirect outside/);
  assert.ok(!seen.some((u) => new URL(u).hostname === "evil.example.com"));
});

test("redirects: a loop stops after five", async () => {
  let n = 0;
  const fetch = async (url) => {
    n++;
    return response(301, {}, { location: url.endsWith("/a") ? "/repos/loop/b" : "/repos/loop/a" });
  };
  const api = makeApi({ token: "t", fetch, wait: noWait });
  await assert.rejects(api.get("/repos/loop/a"), /too many redirects/);
  // The first request and five redirects.
  assert.equal(n, 6);
});

test("a 5xx is retried, and only successful responses are cached", async () => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "outcomes-cache-"));
  try {
    let n = 0;
    const fetch = async (url) => {
      n++;
      if (url.endsWith("/flaky") && n === 1) return response(502, "bad gateway");
      if (url.endsWith("/flaky")) return response(200, { ok: 1 });
      if (url.endsWith("/forbidden")) return response(403, { message: "Forbidden" });
      return response(404, { message: "Not Found" });
    };
    const api = makeApi({ fetch, cacheDir, wait: noWait });
    assert.equal((await api.get("/flaky")).status, 200);
    assert.equal(n, 2);
    await api.get("/forbidden");
    await api.get("/missing");
    const before = n;
    const again = makeApi({ fetch, cacheDir, wait: noWait });
    assert.equal((await again.get("/flaky")).status, 200);
    assert.equal(n, before);
    await again.get("/forbidden");
    await again.get("/missing");
    assert.equal(n, before + 2);
    assert.equal(fs.readdirSync(cacheDir).length, 1);
    for (const f of fs.readdirSync(cacheDir)) assert.equal(fs.statSync(path.join(cacheDir, f)).mode & 0o777, 0o600);
  } finally {
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
});

test("the cache answers a rerun's successful reads without a request and holds no token", async () => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "outcomes-cache-"));
  try {
    const first = await run({ cacheDir });
    const second = await run({ cacheDir });
    assert.ok(first.seen.length > 0);
    // Only what failed the first time is asked again.
    const failed = (s) => /\/repos\/acme\/hidden$|\/security-scan\.yml\/|\/runs\/112\/|\/check-runs\/21\//.test(new URL(s.url).pathname);
    assert.ok(second.seen.length > 0 && second.seen.every(failed), JSON.stringify(second.seen.map((s) => s.url)));
    assert.deepEqual(second.result, first.result);
    for (const f of fs.readdirSync(cacheDir)) {
      assert.ok(!fs.readFileSync(path.join(cacheDir, f), "utf8").includes("t0ken"));
    }
  } finally {
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
});

test("the cache directory is the user's alone, and a truncated entry is fetched again", async () => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "outcomes-cache-"));
  fs.chmodSync(cacheDir, 0o755);
  const argv = [`--repos=${REPO}`, "--since=2026-10-21", "--until=2026-12-04", `--cache=${cacheDir}`];
  const errors = [];
  const io = { fetch: fakeFetch(routes(), []), stdout: () => {}, stderr: (s) => errors.push(s), env: {}, token: () => "t0ken", wait: noWait };
  try {
    assert.equal(await main(argv, io), 0, errors.join(""));
    // A directory an earlier run made with the default mode is narrowed too.
    assert.equal(fs.statSync(cacheDir).mode & 0o777, 0o700);
    const files = fs.readdirSync(cacheDir);
    assert.ok(files.length > 0);
    for (const f of files) assert.equal(fs.statSync(path.join(cacheDir, f)).mode & 0o777, 0o600);
    // A run killed mid-write leaves a truncated file: it is ignored, not a
    // parse error, and fetched again.
    fs.writeFileSync(path.join(cacheDir, files[0]), "{");
    assert.equal(await main(argv, io), 0, errors.join(""));
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(cacheDir, files[0]), "utf8")).body !== undefined, true);
  } finally {
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
});

test("rate limits: a secondary limit waits and retries, and low headroom waits for the reset", async () => {
  const waits = [];
  let n = 0;
  const fetch = async () => {
    n++;
    if (n === 1) return response(403, "secondary rate limit", { "retry-after": "7" });
    return response(200, {}, { "x-ratelimit-remaining": "10", "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 60) });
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
    return response(200, body);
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
  assert.throws(() => parseArgs(["--repos=a", "--since=2026-10-21", "--until=2026-12-04"]), /repository 1 in the list is not owner\/name/);
  assert.throws(() => parseArgs(["--repos=a/b", "--since=2026-12-21", "--until=2026-12-04"]), /after/);
  // A date that does not round-trip is refused, not read as no window.
  assert.throws(() => parseArgs(["--repos=a/b", "--since=2026-10-21", "--until=2026-13-01"]), /real date/);
  assert.throws(() => parseArgs(["--repos=a/b", "--since=2026-02-30", "--until=2026-03-01"]), /real date/);
  // The numeric flags are whole numbers: at least one worker, a reserve of
  // zero or more.
  const w = ["--repos=a/b", "--since=2026-10-21", "--until=2026-12-04"];
  assert.equal(parseArgs([...w, "--concurrency=1"]).concurrency, 1);
  assert.equal(parseArgs([...w, "--reserve=0"]).reserve, 0);
  for (const bad of ["0", "abc", "-2", "1.5", ""]) {
    assert.throws(() => parseArgs([...w, `--concurrency=${bad}`]), /--concurrency must be a whole number of at least 1/, bad);
  }
  for (const bad of ["abc", "-1", "2.5", "3.", "1e1"]) {
    assert.throws(() => parseArgs([...w, `--reserve=${bad}`]), /--reserve must be a whole number of at least 0/, bad);
  }
  assert.equal(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 90), 9);
  assert.equal(percentile([1, 2, 3], 50), 2);
});

test("a repository file: one a line, with comments", () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "outcomes-list-"));
  try {
    const f = path.join(d, "list.txt");
    fs.writeFileSync(f, "# the installed repositories, one a line\nacme/widgets  # the main one\n\n  acme/gadgets\n");
    assert.deepEqual(parseArgs([`--repos-file=${f}`, "--since=2026-10-21", "--until=2026-12-04"]).repos, ["acme/widgets", "acme/gadgets"]);
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test("a cache inside a git work tree is refused", () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "outcomes-tree-"));
  try {
    fs.mkdirSync(path.join(d, ".git"));
    assert.throws(
      () => parseArgs(["--repos=a/b", "--since=2026-10-21", "--until=2026-12-04", `--cache=${path.join(d, "sub", "cache")}`]),
      /outside any git work tree/,
    );
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "outcomes-free-"));
    try {
      assert.equal(parseArgs(["--repos=a/b", "--since=2026-10-21", "--until=2026-12-04", `--cache=${outside}`]).cache, outside);
      // A symbolic link outside that leads below the work tree's root, and
      // "..", are followed where they lead.
      fs.mkdirSync(path.join(d, "sub", "deeper"), { recursive: true });
      fs.symlinkSync(path.join(d, "sub", "deeper"), path.join(outside, "link"));
      // (Joined by hand: path.join would drop "link/..".)
      const sep = path.sep;
      for (const cache of [`${outside}${sep}link`, `${outside}${sep}link${sep}cache`, `${outside}${sep}link${sep}..${sep}cache`]) {
        assert.throws(() => parseArgs(["--repos=a/b", "--since=2026-10-21", "--until=2026-12-04", `--cache=${cache}`]), /outside any git work tree/, cache);
      }
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test("errors and logs on the default path name no repository", async () => {
  const cases = [
    // Rate limited on every attempt.
    async () => response(403, "secondary rate limit", { "retry-after": "1" }),
    // The network fails on every attempt.
    async () => {
      throw new TypeError(`fetch failed for https://api.github.com/repos/${REPO}`);
    },
    // A redirect off the host.
    async () => response(302, {}, { location: `https://evil.example.com/${REPO}` }),
  ];
  for (const fetch of cases) {
    let out = "";
    let err = "";
    const code = await main([`--repos=${REPO}`, "--since=2026-10-21", "--until=2026-12-04"], {
      fetch,
      wait: noWait,
      env: { GITHUB_TOKEN: "t" },
      stdout: (s) => (out += s),
      stderr: (s) => (err += s),
    });
    assert.equal(code, 1);
    for (const name of ["acme", "widgets"]) assert.ok(!out.includes(name) && !err.includes(name), err);
    assert.match(err, /^outcomes\.mjs: /m);
  }
  // A malformed entry is named by its place in the list.
  let err = "";
  await main(["--repos=acme/widgets,acme", "--since=2026-10-21", "--until=2026-12-04"], { stderr: (s) => (err += s), stdout: () => {} });
  assert.match(err, /repository 2 in the list/);
  assert.ok(!err.includes("widgets"));
  // An unknown argument is named by its flag, or not at all.
  for (const [extra, said] of [
    ["acme/widgets", /unknown argument \(a value that is not a known --flag=value; not shown\)/],
    ["--Repos=acme/widgets", /unknown argument: --Repos$/m],
    ["-racme/widgets", /not shown/],
  ]) {
    let e = "";
    const c = await main(["--repos=a/b", "--since=2026-10-21", "--until=2026-12-04", extra], { stderr: (s) => (e += s), stdout: () => {} });
    assert.equal(c, 1);
    assert.match(e, said);
    assert.ok(!e.includes("acme") && !e.includes("widgets"), e);
  }
  // A full run's log names none either.
  let log = "";
  let text = "";
  const code = await main([`--repos=${REPO},${GONE}`, "--since=2026-10-21", "--until=2026-12-04"], {
    fetch: fakeFetch(routes(), []),
    wait: noWait,
    env: { GITHUB_TOKEN: "t" },
    stdout: (s) => (text += s),
    stderr: (s) => (log += s),
  });
  assert.equal(code, 0);
  assert.ok(!log.includes("acme") && !text.includes("acme"), log);
});

test("run through a symbolic link, the script runs and exits with main's code", () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "outcomes-link-"));
  try {
    const script = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts", "outcomes.mjs");
    fs.symlinkSync(script, path.join(d, "outcomes.mjs"));
    // Every request answers 404, so the run needs no network.
    fs.writeFileSync(
      path.join(d, "offline.mjs"),
      'globalThis.fetch = async () => ({ status: 404, headers: { get: () => null }, text: async () => "{}" });\n',
    );
    const runIt = (...args) =>
      spawnSync(process.execPath, ["--import", pathToFileURL(path.join(d, "offline.mjs")).href, path.join(d, "outcomes.mjs"), ...args], {
        encoding: "utf8",
        env: { ...process.env, GITHUB_TOKEN: "t" },
      });
    const ok = runIt("--repos=o/r", "--since=2026-10-21", "--until=2026-10-21");
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /^# Kit outcomes, 2026-10-21 to 2026-10-21$/m);
    assert.match(ok.stdout, /Repositories: 1; unreadable with this token: 1; read in part: 0\./);
    const bad = runIt("--nope");
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /^outcomes\.mjs: unknown argument: --nope$/m);
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test("the token from gh is the one for github.com", async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "outcomes-gh-"));
  const oldPath = process.env.PATH;
  try {
    // A stand-in gh that prints the arguments it was given as the token.
    fs.writeFileSync(path.join(d, "gh"), '#!/bin/sh\necho "$*" | tr " " "_"\n', { mode: 0o755 });
    process.env.PATH = `${d}${path.delimiter}${oldPath}`;
    const seen = [];
    await main(["--repos=o/r", "--since=2026-10-21", "--until=2026-10-21"], {
      fetch: async (url, init) => {
        seen.push(init.headers.authorization);
        return response(404, {});
      },
      wait: noWait,
      env: {},
      stdout: () => {},
      stderr: () => {},
    });
    assert.deepEqual(seen, ["Bearer auth_token_--hostname_github.com"]);
  } finally {
    process.env.PATH = oldPath;
    fs.rmSync(d, { recursive: true, force: true });
  }
});
