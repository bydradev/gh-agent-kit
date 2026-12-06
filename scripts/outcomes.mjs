#!/usr/bin/env node
// Measure the kit's review, scan and triage outcomes for a list of
// repositories and a date window, from GitHub's REST API.
//
//   node scripts/outcomes.mjs --repos=owner/a,owner/b --since=2026-10-21 --until=2026-12-04
//   node scripts/outcomes.mjs --repos-file=list.txt --since=... --until=... [--per-repo] [--json]
//       [--cache=DIR] [--reserve=500] [--concurrency=3]
//
// READ-ONLY: every request this script makes is a GET (`api.get` refuses any
// other method); it posts, edits and deletes nothing. It needs Node 18 or
// later for the built-in `fetch` and has no other dependency. The token is
// GITHUB_TOKEN or GH_TOKEN, else the one `gh auth token` prints; it is held
// in memory, sent only to api.github.com and never written to disk or logs.
// --cache=DIR keeps each raw response in DIR so a rerun does not fetch it
// again; the token is not part of what is kept.
//
// By default the output is aggregated over all repositories and names none,
// so it can be quoted in a public repository. --per-repo adds one row per
// repository, naming it: keep that output local when a repository is
// private. A repository the token cannot read is counted as unreadable (and
// named with --per-repo), never dropped silently.
//
// The window: pull requests and issues created from --since to --until
// (whole UTC days); reports, triage comments and merges dated after --until
// are left out; Actions runs created in the window. A pull request's scan
// record is one comment the workflow edits after each scan, so it gives the
// latest scan's outcome, not every scan.
//
// How the API reports a job that reached its time limit, and one cancelled
// because a newer run superseded it (checked 2026-12-07):
// - GitHub cancels a job that reaches timeout-minutes: "The maximum number
//   of minutes to let a job run before GitHub automatically cancels it"
//   (docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax,
//   jobs.<job_id>.timeout-minutes, read 2026-12-07).
// - In the jobs API (GET /repos/{o}/{r}/actions/runs/{id}/jobs) and the
//   check-runs API both cases have conclusion "cancelled", not "timed_out":
//   seen on this repository's issue-triage run 45617303957 (2026-11-25, a
//   job stopped at its 15-minute limit) and its security-scan run
//   44185227519 and pr-review run 44185651844 (2026-11-17, both superseded
//   by a newer push), read 2026-12-07.
// - They differ in the job's check-run annotations
//   (GET /repos/{o}/{r}/check-runs/{job id}/annotations): "The job has
//   exceeded the maximum execution time of 15m0s" for the time limit, and
//   "Canceling since a higher priority waiting request for <group> exists"
//   for a superseded job; both also carry "The operation was canceled.".
//   This script reads the annotations of every cancelled model job and
//   classifies it by them; a cancelled job with neither annotation is
//   counted as "cancelled (by hand or other)", and one whose annotations
//   could not be read as "cancelled (unclassified)". A "timed_out"
//   conclusion, should the API give one, counts as timed out.

import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { closingRefs, parseReport, parseScanRecord, SEVERITIES, STATUSES, triageKind } from "./outcomes-report.mjs";

export const BOT = "github-actions[bot]";
export const WORKFLOWS = ["pr-review", "security-scan", "issue-triage"];
// The steps that run a model, by workflow; "on OpenCode" names OpenCode's
// runner, the others Claude Code. The last form is the scan of kit
// releases before 2026-10-23, which ran Anthropic's security-review action.
export const MODEL_STEP =
  /^((Run the review|Run the scan|Verify the candidate findings|Run the triage)( on OpenCode)?|Run anthropics\/claude-code-security-review@[0-9a-f]+)$/;
const API = "https://api.github.com";

// ---------------------------------------------------------------- API client

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function makeApi({ token, fetch: fetchImpl = globalThis.fetch, cacheDir, reserve = 500, log = () => {}, wait = sleep }) {
  let calls = 0;
  let cached = 0;
  const keyFile = (url) => cacheDir && path.join(cacheDir, crypto.createHash("sha256").update(url).digest("hex") + ".json");

  async function get(url, { method = "GET" } = {}) {
    if (method !== "GET") throw new Error("outcomes.mjs makes GET requests only");
    const full = url.startsWith("http") ? url : API + url;
    if (!full.startsWith(API + "/")) throw new Error(`refusing a request outside ${API}`);
    const file = keyFile(full);
    if (file && fs.existsSync(file)) {
      cached++;
      return JSON.parse(fs.readFileSync(file, "utf8"));
    }
    for (let attempt = 0; ; attempt++) {
      let res;
      try {
        res = await fetchImpl(full, {
          method: "GET",
          headers: {
            accept: "application/vnd.github+json",
            "x-github-api-version": "2022-11-28",
            "user-agent": "gh-agent-kit-outcomes",
            ...(token ? { authorization: `Bearer ${token}` } : {}),
          },
        });
      } catch (err) {
        if (attempt >= 5) throw err;
        await wait(2 ** attempt * 1000);
        continue;
      }
      calls++;
      const h = (n) => (res.headers && res.headers.get ? res.headers.get(n) : null);
      const remaining = h("x-ratelimit-remaining");
      const reset = Number(h("x-ratelimit-reset"));
      const text = await res.text();
      const secondary = (res.status === 403 || res.status === 429) && (h("retry-after") || /rate limit/i.test(text));
      if (secondary) {
        if (attempt >= 8) throw new Error(`rate limited on ${full}`);
        const after = Number(h("retry-after"));
        const until = remaining === "0" && reset ? reset * 1000 - Date.now() + 5000 : 0;
        const ms = Math.max(after ? after * 1000 : 60000 * 2 ** Math.min(attempt, 3), until);
        log(`rate limited; waiting ${Math.round(ms / 1000)} s`);
        await wait(ms);
        continue;
      }
      if (res.status >= 500 && attempt < 5) {
        await wait(2 ** attempt * 2000);
        continue;
      }
      // Leave headroom for whoever else shares the token.
      if (remaining !== null && Number(remaining) < reserve && reset) {
        const ms = reset * 1000 - Date.now() + 5000;
        if (ms > 0) {
          log(`${remaining} requests left; waiting ${Math.round(ms / 1000)} s for the limit to reset`);
          await wait(ms);
        }
      }
      let body = null;
      try {
        body = text ? JSON.parse(text) : null;
      } catch {
        body = null;
      }
      const out = { status: res.status, link: h("link"), body };
      if (file && (res.status === 200 || res.status === 404)) fs.writeFileSync(file, JSON.stringify(out));
      return out;
    }
  }

  // Every page of a listing, following Link rel="next"; `stop(page)` ends it
  // early. `pick` takes the array out of an object page.
  async function paginate(url, { pick = (b) => b, stop = () => false } = {}) {
    const items = [];
    let next = url;
    while (next) {
      const res = await get(next);
      if (res.status !== 200) return { status: res.status, items };
      const page = pick(res.body) ?? [];
      items.push(...page);
      if (stop(page, res.body)) break;
      const m = /<([^>]+)>;\s*rel="next"/.exec(res.link ?? "");
      next = m ? m[1] : null;
    }
    return { status: 200, items };
  }

  return { get, paginate, stats: () => ({ calls, cached }) };
}

// ---------------------------------------------------------------- collection

const day = (d) => new Date(`${d}T00:00:00Z`);
export const windowOf = (since, until) => ({
  since,
  until,
  start: day(since).getTime(),
  end: day(until).getTime() + 86400000 - 1,
});
const inWindow = (iso, w) => {
  const t = Date.parse(iso);
  return t >= w.start && t <= w.end;
};
const upTo = (iso, w) => Date.parse(iso) <= w.end;

const addDays = (d, n) => new Date(day(d).getTime() + n * 86400000).toISOString().slice(0, 10);

// Runs of one workflow created in [from, to]; the runs API returns at most
// 1,000 runs a query, so a range that holds more is split.
async function listRuns(api, repo, wf, from, to, log) {
  const base = `/repos/${repo}/actions/workflows/${wf}.yml/runs?per_page=100&created=${from}..${to}`;
  const first = await api.get(base);
  if (first.status !== 200) return { status: first.status, runs: [] };
  const total = first.body.total_count ?? 0;
  if (total > 1000 && from !== to) {
    const days = (day(to) - day(from)) / 86400000;
    const mid = addDays(from, Math.floor(days / 2));
    const a = await listRuns(api, repo, wf, from, mid, log);
    const b = await listRuns(api, repo, wf, addDays(mid, 1), to, log);
    return { status: 200, runs: [...a.runs, ...b.runs] };
  }
  if (total > 1000) log(`more than 1,000 runs of a workflow on one day; only the first 1,000 are read`);
  const rest = await api.paginate(base, { pick: (b) => b.workflow_runs });
  return { status: rest.status, runs: rest.items };
}

async function pool(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) {
        const k = i++;
        out[k] = await fn(items[k], k);
      }
    }),
  );
  return out;
}

// Everything one repository contributes, raw: its pull requests and issues
// created in the window, the bot's comments on them, and the runs of the
// kit's three model workflows with their jobs.
export async function collectRepo(api, repo, w, { concurrency = 3, log = () => {} } = {}) {
  const meta = await api.get(`/repos/${repo}`);
  if (meta.status !== 200) return { repo, unreadable: `repository (HTTP ${meta.status})` };
  const sinceIso = new Date(w.start).toISOString().replace(".000", "");
  const before = (items) => items.length > 0 && Date.parse(items[items.length - 1].created_at) < w.start;

  const pulls = await api.paginate(`/repos/${repo}/pulls?state=all&sort=created&direction=desc&per_page=100`, {
    stop: before,
  });
  const issues = await api.paginate(
    `/repos/${repo}/issues?state=all&sort=created&direction=desc&since=${sinceIso}&per_page=100`,
    { stop: before },
  );
  const comments = await api.paginate(
    `/repos/${repo}/issues/comments?sort=created&direction=asc&since=${sinceIso}&per_page=100`,
  );
  const unreadable = [];
  if (pulls.status !== 200) unreadable.push(`pull requests (HTTP ${pulls.status})`);
  if (issues.status !== 200) unreadable.push(`issues (HTTP ${issues.status})`);
  if (comments.status !== 200) unreadable.push(`comments (HTTP ${comments.status})`);

  const runs = {};
  const absent = [];
  for (const wf of WORKFLOWS) {
    const listed = await listRuns(api, repo, wf, w.since, w.until, log);
    if (listed.status === 404) {
      absent.push(wf);
      runs[wf] = [];
      continue;
    }
    if (listed.status !== 200) {
      unreadable.push(`${wf} runs (HTTP ${listed.status})`);
      runs[wf] = [];
      continue;
    }
    // A run whose jobs were all skipped (an event the workflow ignores)
    // started no model.
    const live = listed.runs.filter((r) => r.conclusion !== "skipped");
    log(`${wf}: ${listed.runs.length} runs, ${live.length} not skipped`);
    runs[wf] = await pool(live, concurrency, async (run) => {
      const jobs = await api.paginate(`/repos/${repo}/actions/runs/${run.id}/jobs?filter=all&per_page=100`, {
        pick: (b) => b.jobs,
      });
      const annotations = {};
      for (const job of jobs.items) {
        if (job.conclusion === "cancelled" && (job.steps ?? []).some((s) => MODEL_STEP.test(s.name))) {
          const a = await api.get(`/repos/${repo}/check-runs/${job.id}/annotations?per_page=100`);
          annotations[job.id] = a.status === 200 ? (a.body ?? []).map((x) => x.message ?? "") : null;
        }
      }
      return {
        id: run.id,
        created_at: run.created_at,
        conclusion: run.conclusion,
        jobsStatus: jobs.status,
        jobs: jobs.items,
        annotations,
      };
    });
  }
  return {
    repo,
    unreadable: unreadable.length ? unreadable.join(", ") : null,
    absent,
    pulls: pulls.items,
    issues: issues.items,
    comments: comments.items,
    runs,
  };
}

export async function collect({ repos, since, until, api, concurrency, log = () => {} }) {
  const w = windowOf(since, until);
  const out = [];
  for (const repo of repos) {
    log(`reading repository ${out.length + 1} of ${repos.length}`);
    out.push(await collectRepo(api, repo, w, { concurrency, log }));
  }
  return { window: w, repos: out };
}

// ---------------------------------------------------------------- aggregation

const dur = (a, b) => (a && b ? Math.max(0, (Date.parse(b) - Date.parse(a)) / 1000) : null);
const issueNumber = (c) => Number(/\/issues\/(\d+)$/.exec(c.issue_url ?? "")?.[1]);

// Nearest-rank percentile of a sorted array.
export function percentile(sorted, p) {
  if (!sorted.length) return null;
  const k = Math.max(0, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[k];
}
const dist = (vals) => {
  const s = [...vals].sort((a, b) => a - b);
  return { n: s.length, median: percentile(s, 50), p90: percentile(s, 90), max: s.length ? s[s.length - 1] : null };
};

// What became of one job of a model workflow: null when it is not a model
// job (the settings and dispatch jobs).
export function classifyJob(job, annotations) {
  const steps = job.steps ?? [];
  const named = steps.filter((s) => MODEL_STEP.test(s.name));
  if (!named.length) {
    // The settings and dispatch jobs, and the "pr-review verdict" check run
    // the review records, which the jobs API lists with the run's jobs.
    if (/settings|dispatch|verdict/i.test(job.name ?? "")) return null;
    // A job skipped, or cancelled while still queued, ran no step.
    if (job.conclusion === "skipped" || !steps.length) return { kind: "not started", conclusion: job.conclusion };
    return { kind: "unrecognised" };
  }
  const ran = named.filter((s) => s.started_at && s.conclusion !== "skipped");
  if (!ran.length) return { kind: "not started", conclusion: job.conclusion };
  const runner = ran.some((s) => / on OpenCode$/.test(s.name)) ? "OpenCode" : "Claude Code";
  let outcome;
  if (job.conclusion === "success") outcome = "success";
  else if (job.conclusion === "failure") outcome = "failure";
  else if (job.conclusion === "timed_out") outcome = "timed out";
  else if (job.conclusion === "cancelled") {
    if (annotations == null) outcome = "cancelled (unclassified)";
    else if (annotations.some((m) => /exceeded the maximum execution time/i.test(m))) outcome = "timed out";
    else if (annotations.some((m) => /higher priority waiting request/i.test(m))) outcome = "superseded";
    else outcome = "cancelled (by hand or other)";
  } else outcome = job.conclusion ?? "in progress";
  let failingStep = null;
  if (outcome !== "success") {
    const failed = steps.find((s) => s.conclusion === "failure");
    const stopped = steps.find((s) => s.conclusion === "cancelled");
    failingStep = (outcome === "failure" ? failed ?? stopped : stopped ?? failed)?.name ?? null;
  }
  return {
    kind: "model",
    runner,
    outcome,
    failingStep,
    seconds: dur(job.started_at, job.completed_at),
    steps: ran.map((s) => ({ name: s.name, seconds: dur(s.started_at, s.completed_at) })),
  };
}

function emptyTotals() {
  return {
    repos: 0,
    unreadable: 0,
    pulls: 0,
    reviewedPulls: 0,
    rounds: [],
    reports: { full: 0, addenda: 0, byRound: {}, noNewByRound: {}, addendaNoNew: 0 },
    reviewers: {},
    findings: { total: 0, bySeverity: {}, byStatus: {}, bySeverityStatus: {} },
    scan: { records: 0, outcomes: {}, findings: 0, withCandidates: 0, candidates: 0, kept: 0 },
    triage: {
      issues: 0,
      comments: { plan: 0, revised: 0, questions: 0 },
      triaged: 0,
      withPlan: 0,
      lastQuestions: 0,
      moreThanOnce: 0,
      closedByMergedPr: 0,
    },
    merged: { total: 0, reviewedHead: 0, scannedHead: 0, both: 0 },
    jobs: {},
    unrecognised: {},
    notStarted: {},
    runsListed: {},
    absent: {},
  };
}

const inc = (o, k, n = 1) => {
  o[k] = (o[k] ?? 0) + n;
};

// Fold one repository's raw data into `t`.
export function addRepo(t, data, w) {
  t.repos++;
  if (data.unreadable && !data.pulls) {
    t.unreadable++;
    return;
  }
  if (data.unreadable) t.unreadable++;

  const pulls = data.pulls.filter((p) => inWindow(p.created_at, w));
  const prNums = new Set(pulls.map((p) => p.number));
  const issues = data.issues.filter((i) => !i.pull_request && inWindow(i.created_at, w));
  const issueNums = new Set(issues.map((i) => i.number));
  const bot = data.comments.filter((c) => c.user?.login === BOT);

  // Reviews.
  t.pulls += pulls.length;
  const reportsByPr = new Map();
  for (const c of bot) {
    const n = issueNumber(c);
    if (!prNums.has(n) || !upTo(c.created_at, w)) continue;
    const r = parseReport(c.body);
    if (!r) continue;
    if (!reportsByPr.has(n)) reportsByPr.set(n, []);
    reportsByPr.get(n).push({ ...r, at: c.created_at });
  }
  for (const [, reports] of reportsByPr) {
    reports.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    t.reviewedPulls++;
    t.rounds.push(Math.max(...reports.map((r) => r.round)));
    const found = new Map();
    for (const r of reports) {
      inc(t.reviewers, r.runner ?? "no Reviewer line");
      const roundKey = r.round >= 4 ? "R4+" : `R${r.round}`;
      const fresh = r.findings.filter((f) => !found.has(f.id));
      if (r.addendum) {
        t.reports.addenda++;
        if (!fresh.length) t.reports.addendaNoNew++;
      } else {
        t.reports.full++;
        inc(t.reports.byRound, roundKey);
        if (!fresh.length) inc(t.reports.noNewByRound, roundKey);
      }
      for (const f of fresh) found.set(f.id, { severity: f.severity, status: null });
      for (const e of r.earlier) {
        if (found.has(e.id) && e.status) found.get(e.id).status = e.status;
      }
    }
    for (const [, f] of found) {
      const status = f.status ?? "no later status";
      t.findings.total++;
      inc(t.findings.bySeverity, f.severity);
      inc(t.findings.byStatus, status);
      inc(t.findings.bySeverityStatus, `${f.severity}|${status}`);
    }
  }

  // Scans.
  const scans = new Map();
  for (const c of bot) {
    const n = issueNumber(c);
    if (!prNums.has(n)) continue;
    const s = parseScanRecord(c.body);
    if (s) scans.set(n, s);
  }
  for (const [, s] of scans) {
    t.scan.records++;
    inc(t.scan.outcomes, s.outcome);
    if (s.findings) t.scan.findings += s.findings;
    if (s.candidates !== null) {
      t.scan.withCandidates++;
      t.scan.candidates += s.candidates;
      t.scan.kept += s.kept;
    }
  }

  // Final-head coverage.
  for (const p of pulls) {
    if (!p.merged_at || !upTo(p.merged_at, w)) continue;
    const head = p.head?.sha;
    const reviewed = (reportsByPr.get(p.number) ?? []).some((r) => r.headReviewed === head);
    const scanned = scans.get(p.number)?.scannedHead === head;
    t.merged.total++;
    if (reviewed) t.merged.reviewedHead++;
    if (scanned) t.merged.scannedHead++;
    if (reviewed && scanned) t.merged.both++;
  }

  // Triage.
  t.triage.issues += issues.length;
  const triage = new Map();
  for (const c of bot) {
    const n = issueNumber(c);
    if (!issueNums.has(n) || !upTo(c.created_at, w)) continue;
    const kind = triageKind(c.body);
    if (!kind) continue;
    t.triage.comments[kind]++;
    if (!triage.has(n)) triage.set(n, []);
    triage.get(n).push({ kind, at: c.created_at });
  }
  for (const [, list] of triage) {
    list.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    t.triage.triaged++;
    if (list.length > 1) t.triage.moreThanOnce++;
    if (list.some((x) => x.kind !== "questions")) t.triage.withPlan++;
    if (list[list.length - 1].kind === "questions") t.triage.lastQuestions++;
  }
  const closed = new Set();
  for (const p of data.pulls) {
    if (!p.merged_at || !upTo(p.merged_at, w)) continue;
    for (const n of closingRefs(p.body, data.repo)) if (issueNums.has(n)) closed.add(n);
  }
  t.triage.closedByMergedPr += closed.size;

  // Actions.
  for (const wf of data.absent ?? []) inc(t.absent, wf);
  for (const wf of WORKFLOWS) {
    const runs = (data.runs?.[wf] ?? []).filter((run) => inWindow(run.created_at, w));
    inc(t.runsListed, wf, runs.length);
    for (const run of runs) {
      for (const job of run.jobs) {
        const c = classifyJob(job, run.annotations?.[job.id]);
        if (!c) continue;
        if (c.kind === "unrecognised") {
          inc(t.unrecognised, wf);
          continue;
        }
        if (c.kind === "not started") {
          inc(t.notStarted, wf);
          continue;
        }
        (t.jobs[wf] ??= []).push(c);
      }
    }
  }
}

// The figures, from the repositories' raw data.
export function aggregate(collected) {
  const w = collected.window;
  const total = emptyTotals();
  const perRepo = [];
  for (const data of collected.repos) {
    addRepo(total, data, w);
    const one = emptyTotals();
    addRepo(one, data, w);
    perRepo.push({ repo: data.repo, unreadable: data.unreadable ?? null, absent: data.absent ?? [], t: summarise(one) });
  }
  return { window: { since: w.since, until: w.until }, total: summarise(total), perRepo };
}

const FAILED = new Set(["failure", "timed out"]);

function summarise(t) {
  const jobs = {};
  for (const [wf, list] of Object.entries(t.jobs)) {
    const byOutcome = {};
    const byRunner = {};
    const byStep = {};
    const steps = {};
    let seconds = 0;
    for (const j of list) {
      inc(byOutcome, j.outcome);
      seconds += j.seconds ?? 0;
      if (j.outcome !== "success") {
        inc(byRunner, `${j.runner}|${j.outcome}`);
        inc(byStep, `${j.outcome}|${j.failingStep ?? "(no step)"}`);
      }
      for (const s of j.steps) {
        if (s.seconds === null) continue;
        const key = `${s.name}|${j.outcome === "success" ? "succeeded" : "did not succeed"}`;
        (steps[key] ??= []).push(s.seconds);
      }
    }
    const started = list.length;
    const superseded = byOutcome.superseded ?? 0;
    const failed = list.filter((j) => FAILED.has(j.outcome)).length;
    const denominator = started - superseded;
    jobs[wf] = {
      started,
      byOutcome,
      byRunner,
      byStep,
      minutes: seconds / 60,
      failed,
      denominator,
      failureRate: denominator ? failed / denominator : null,
      stepDurations: Object.fromEntries(Object.entries(steps).map(([k, v]) => [k, dist(v)])),
    };
  }
  const all = Object.values(jobs);
  const failed = all.reduce((a, j) => a + j.failed, 0);
  const denominator = all.reduce((a, j) => a + j.denominator, 0);
  const rounds = dist(t.rounds);
  const roundHist = {};
  for (const r of t.rounds) inc(roundHist, r >= 4 ? "4+" : String(r));
  return {
    repos: t.repos,
    unreadable: t.unreadable,
    pulls: t.pulls,
    reviewedPulls: t.reviewedPulls,
    rounds: { ...rounds, mean: t.rounds.length ? t.rounds.reduce((a, b) => a + b, 0) / t.rounds.length : null, hist: roundHist },
    reports: t.reports,
    reviewers: t.reviewers,
    findings: t.findings,
    scan: t.scan,
    triage: t.triage,
    merged: t.merged,
    jobs,
    modelJobs: { failed, denominator, failureRate: denominator ? failed / denominator : null },
    unrecognised: t.unrecognised,
    notStarted: t.notStarted,
    runsListed: t.runsListed,
    absent: t.absent,
  };
}

// ---------------------------------------------------------------- output

const pct = (a, b) => (b ? `${((100 * a) / b).toFixed(0)}%` : "n/a");
const num = (n) => (n === null || n === undefined ? "n/a" : Number(n).toLocaleString("en-US"));
const mmss = (s) => (s === null ? "n/a" : `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`);

export function formatReport(result, { perRepo = false } = {}) {
  const t = result.total;
  const L = [];
  L.push(`# Kit outcomes, ${result.window.since} to ${result.window.until}`);
  L.push("");
  L.push(`Repositories: ${t.repos}; unreadable with this token: ${t.unreadable}.`);
  L.push("");
  L.push("## Review");
  L.push(`Pull requests created in the window: ${num(t.pulls)}; with at least one review report: ${num(t.reviewedPulls)}.`);
  const h = t.rounds.hist;
  L.push(
    `Review rounds per reviewed pull request: mean ${t.rounds.mean === null ? "n/a" : t.rounds.mean.toFixed(2)}, median ${num(t.rounds.median)}, p90 ${num(t.rounds.p90)}, max ${num(t.rounds.max)}; ` +
      `1 round ${num(h["1"] ?? 0)}, 2 rounds ${num(h["2"] ?? 0)}, 3 rounds ${num(h["3"] ?? 0)}, 4 or more ${num(h["4+"] ?? 0)}.`,
  );
  const r = t.reports;
  const noNewFull = Object.values(r.noNewByRound).reduce((a, b) => a + b, 0);
  const later = ["R2", "R3", "R4+"];
  const laterN = later.reduce((a, k) => a + (r.byRound[k] ?? 0), 0);
  const laterNoNew = later.reduce((a, k) => a + (r.noNewByRound[k] ?? 0), 0);
  L.push(`Reports: ${num(r.full + r.addenda)} (${num(r.full)} full reports, ${num(r.addenda)} addenda).`);
  L.push("Share of reports with no new finding (a finding is new the first time its ID appears under *Findings* on that pull request):");
  for (const k of ["R1", "R2", "R3", "R4+"]) {
    L.push(`- ${k}: ${num(r.noNewByRound[k] ?? 0)} of ${num(r.byRound[k] ?? 0)} (${pct(r.noNewByRound[k] ?? 0, r.byRound[k] ?? 0)})`);
  }
  L.push(`- R2 and later: ${num(laterNoNew)} of ${num(laterN)} (${pct(laterNoNew, laterN)})`);
  L.push(`- all full reports: ${num(noNewFull)} of ${num(r.full)} (${pct(noNewFull, r.full)})`);
  L.push(`- all reports, addenda included: ${num(noNewFull + r.addendaNoNew)} of ${num(r.full + r.addenda)} (${pct(noNewFull + r.addendaNoNew, r.full + r.addenda)})`);
  L.push(`Reports by runner (from the *Reviewer* line): ${Object.entries(t.reviewers).map(([k, v]) => `${k} ${num(v)}`).join(", ") || "none"}.`);
  const f = t.findings;
  L.push(
    `Findings (unique by pull request and ID): ${num(f.total)}; ${SEVERITIES.map((s) => `${s} ${num(f.bySeverity[s] ?? 0)}`).join(", ")}.`,
  );
  L.push(
    "Final status (the latest status a later report of the same reviewer gave under *Earlier findings*; \"no later status\" when no later report restated it):",
  );
  const statuses = [...STATUSES, "no later status"];
  L.push(`| Severity | ${statuses.join(" | ")} |`);
  L.push(`| --- | ${statuses.map(() => "---").join(" | ")} |`);
  for (const s of SEVERITIES) {
    L.push(`| ${s} | ${statuses.map((st) => num(f.bySeverityStatus[`${s}|${st}`] ?? 0)).join(" | ")} |`);
  }
  L.push("");
  L.push("## Security scan");
  const s = t.scan;
  L.push(
    `Pull requests with a scan record: ${num(s.records)}. Latest scan: completed with no findings ${num(s.outcomes["no findings"] ?? 0)}, completed with findings ${num(s.outcomes.findings ?? 0)} (${num(s.findings)} findings), did not complete ${num(s.outcomes["not completed"] ?? 0)}, unrecognised ${num(s.outcomes.unknown ?? 0)}.`,
  );
  L.push(
    `Candidates: ${num(s.withCandidates)} latest scans had candidate findings, ${num(s.candidates)} candidates in all, of which the verification kept ${num(s.kept)}.`,
  );
  L.push("The record is one comment the workflow edits after each scan, so these are each pull request's latest scan, not every scan.");
  L.push("");
  L.push("## Triage");
  const tr = t.triage;
  L.push(`Issues created in the window: ${num(tr.issues)}; triaged (at least one triage comment): ${num(tr.triaged)} (${pct(tr.triaged, tr.issues)}).`);
  L.push(
    `Triage comments: ${num(tr.comments.plan)} plans, ${num(tr.comments.revised)} revised plans, ${num(tr.comments.questions)} questions. Issues with a plan: ${num(tr.withPlan)}; whose latest triage comment asks questions: ${num(tr.lastQuestions)}; triaged more than once: ${num(tr.moreThanOnce)}.`,
  );
  L.push(`Issues closed by a merged pull request (a closing keyword in the body of a pull request merged in the window): ${num(tr.closedByMergedPr)}.`);
  L.push("");
  L.push("## Final-head coverage");
  const m = t.merged;
  L.push(
    `Pull requests created and merged in the window: ${num(m.total)}. Merged head had a completed review: ${num(m.reviewedHead)} (${pct(m.reviewedHead, m.total)}); a completed scan: ${num(m.scannedHead)} (${pct(m.scannedHead, m.total)}); both: ${num(m.both)} (${pct(m.both, m.total)}).`,
  );
  L.push("A completed review is a report whose *Head reviewed* line names the merged head; a completed scan is a record whose last completed scan names it.");
  L.push("");
  L.push("## Model jobs");
  L.push(
    "A model job is a job of pr-review, security-scan or issue-triage in which a model step started (Run the review, Run the scan, Verify the candidate findings, Run the triage, or its OpenCode form, and the security-review action the scan ran before 2026-10-23); one per run attempt. The runner is read from the step that ran. \"Not started\" counts main jobs that were skipped, cancelled while queued, or ended before their model step; \"unrecognised\" counts main jobs with none of those steps.",
  );
  const mj = t.modelJobs;
  L.push(
    `Failure rate: ${num(mj.failed)} of ${num(mj.denominator)} (${pct(mj.failed, mj.denominator)}). Numerator: model jobs that failed or reached their time limit. Denominator: model jobs that started, less those superseded by a newer run; jobs cancelled by hand stay in the denominator; skipped jobs and jobs that ended before their model step are in neither.`,
  );
  L.push(
    "Time limit and superseded are told apart by the job's annotations (the API gives both the conclusion \"cancelled\"); a cancelled job with neither annotation is \"cancelled (by hand or other)\".",
  );
  L.push("");
  L.push("| Workflow | Runs listed (not skipped) | Model jobs | Success | Failure | Timed out | Superseded | Cancelled, other | Failure rate | Model-job minutes | Unrecognised jobs | Not started |");
  L.push("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
  for (const wf of WORKFLOWS) {
    const j = t.jobs[wf] ?? { started: 0, byOutcome: {}, minutes: 0, failed: 0, denominator: 0 };
    const other = (j.byOutcome["cancelled (by hand or other)"] ?? 0) + (j.byOutcome["cancelled (unclassified)"] ?? 0);
    L.push(
      `| ${wf} | ${num(t.runsListed[wf] ?? 0)} | ${num(j.started)} | ${num(j.byOutcome.success ?? 0)} | ${num(j.byOutcome.failure ?? 0)} | ${num(j.byOutcome["timed out"] ?? 0)} | ${num(j.byOutcome.superseded ?? 0)} | ${num(other)} | ${pct(j.failed, j.denominator)} | ${num(Math.round(j.minutes))} | ${num(t.unrecognised[wf] ?? 0)} | ${num(t.notStarted[wf] ?? 0)} |`,
    );
  }
  const absent = Object.entries(t.absent);
  if (absent.length) {
    L.push("");
    L.push(`Workflow not found (not installed, or renamed): ${absent.map(([wf, n]) => `${wf} in ${num(n)} ${n === 1 ? "repository" : "repositories"}`).join(", ")}.`);
  }
  L.push("");
  L.push("Failed, timed-out and superseded model jobs by runner:");
  L.push("| Workflow | Runner | Failure | Timed out | Superseded | Cancelled, other |");
  L.push("| --- | --- | --- | --- | --- | --- |");
  for (const wf of WORKFLOWS) {
    const j = t.jobs[wf];
    if (!j) continue;
    for (const runner of ["Claude Code", "OpenCode"]) {
      const g = (o) => j.byRunner[`${runner}|${o}`] ?? 0;
      const row = [g("failure"), g("timed out"), g("superseded"), g("cancelled (by hand or other)") + g("cancelled (unclassified)")];
      if (row.some(Boolean)) L.push(`| ${wf} | ${runner} | ${row.map(num).join(" | ")} |`);
    }
  }
  L.push("");
  L.push("By the step that failed (or, for a cancelled job, the step that was running):");
  L.push("| Workflow | Outcome | Step | Jobs |");
  L.push("| --- | --- | --- | --- |");
  for (const wf of WORKFLOWS) {
    const j = t.jobs[wf];
    if (!j) continue;
    for (const [k, v] of Object.entries(j.byStep).sort((a, b) => b[1] - a[1])) {
      const [outcome, step] = k.split("|");
      L.push(`| ${wf} | ${outcome} | ${step} | ${num(v)} |`);
    }
  }
  L.push("");
  L.push("Duration of each model step (minutes:seconds), by whether its job succeeded:");
  L.push("| Workflow | Step | Job | Steps | Median | p90 | Max |");
  L.push("| --- | --- | --- | --- | --- | --- | --- |");
  for (const wf of WORKFLOWS) {
    const j = t.jobs[wf];
    if (!j) continue;
    for (const [k, d] of Object.entries(j.stepDurations).sort()) {
      const [step, ok] = k.split("|");
      L.push(`| ${wf} | ${step} | ${ok} | ${num(d.n)} | ${mmss(d.median)} | ${mmss(d.p90)} | ${mmss(d.max)} |`);
    }
  }
  if (perRepo) {
    L.push("");
    L.push("## Per repository (names repositories: keep this output local)");
    L.push("| Repository | Readable | Pull requests | Reports | No new finding | Findings | Scan records | Issues | Triaged | Model jobs | Failure rate | Workflows absent |");
    L.push("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
    for (const p of result.perRepo) {
      const q = p.t;
      const noNew = Object.values(q.reports.noNewByRound).reduce((a, b) => a + b, 0) + q.reports.addendaNoNew;
      const reports = q.reports.full + q.reports.addenda;
      L.push(
        `| ${p.repo} | ${p.unreadable ? `no: ${p.unreadable}` : "yes"} | ${num(q.pulls)} | ${num(reports)} | ${pct(noNew, reports)} | ${num(q.findings.total)} | ${num(q.scan.records)} | ${num(q.triage.issues)} | ${num(q.triage.triaged)} | ${num(Object.values(q.jobs).reduce((a, j) => a + j.started, 0))} | ${pct(q.modelJobs.failed, q.modelJobs.denominator)} | ${p.absent.join(", ") || "none"} |`,
      );
    }
  }
  return L.join("\n") + "\n";
}

// ---------------------------------------------------------------- CLI

export function parseArgs(argv) {
  const o = { perRepo: false, json: false, reserve: 500, concurrency: 3 };
  for (const a of argv) {
    const m = /^--([a-z-]+)(?:=(.*))?$/.exec(a);
    if (!m) throw new Error(`unknown argument: ${a}`);
    const [, k, v] = m;
    if (k === "repos") o.repos = v.split(",").map((s) => s.trim()).filter(Boolean);
    else if (k === "repos-file") o.repos = fs.readFileSync(v, "utf8").split(/\s+/).filter((s) => s && !s.startsWith("#"));
    else if (k === "since" || k === "until") o[k] = v;
    else if (k === "per-repo") o.perRepo = true;
    else if (k === "json") o.json = true;
    else if (k === "cache") o.cache = v;
    else if (k === "reserve") o.reserve = Number(v);
    else if (k === "concurrency") o.concurrency = Number(v);
    else throw new Error(`unknown argument: --${k}`);
  }
  if (!o.repos?.length) throw new Error("--repos or --repos-file is required");
  for (const r of o.repos) if (!/^[\w.-]+\/[\w.-]+$/.test(r)) throw new Error("a repository is owner/name");
  for (const k of ["since", "until"]) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(o[k] ?? "")) throw new Error(`--${k}=YYYY-MM-DD is required`);
  }
  if (o.since > o.until) throw new Error("--since is after --until");
  return o;
}

function token() {
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN;
  if (process.env.GH_TOKEN) return process.env.GH_TOKEN;
  try {
    return execFileSync("gh", ["auth", "token"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  const log = (m) => process.stderr.write(`${m}\n`);
  if (o.cache) fs.mkdirSync(o.cache, { recursive: true });
  const api = makeApi({ token: token(), cacheDir: o.cache, reserve: o.reserve, log });
  const collected = await collect({ repos: o.repos, since: o.since, until: o.until, api, concurrency: o.concurrency, log });
  const result = aggregate(collected);
  if (!o.perRepo) result.perRepo = undefined;
  const st = api.stats();
  log(`${st.calls} requests made, ${st.cached} read from the cache`);
  process.stdout.write(o.json ? JSON.stringify(result, null, 2) + "\n" : formatReport(result, { perRepo: o.perRepo }));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    process.stderr.write(`outcomes.mjs: ${err.message}\n`);
    process.exit(1);
  });
}
