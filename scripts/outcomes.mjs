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
// GITHUB_TOKEN or GH_TOKEN, else the one `gh auth token --hostname
// github.com` prints; it is held in memory and never written to disk or
// logs. It is sent only to api.github.com: redirects are followed by hand,
// and a redirect to any other host is refused.
//
// --cache=DIR keeps each successful raw response in DIR so a rerun does not
// fetch it again. The cache holds the repositories' pull request and issue
// bodies and comments, so DIR must be outside any git work tree (the script
// refuses one inside, also through a symbolic link) and deleted when done. Failed responses are not
// cached, so a rerun after the token gains access reads again.
//
// By default the output is aggregated over all repositories and names none,
// so it can be quoted in a public repository; error messages name no
// repository either (they give its place in the list). --per-repo adds one
// row per repository, naming it: keep that output local when a repository
// is private. A repository the token cannot read is counted as unreadable
// (and named with --per-repo), never dropped silently; runs whose jobs, and
// cancelled jobs whose annotations, could not be read are counted too.
//
// The window: pull requests and issues created from --since to --until
// (whole UTC days); reports, triage comments and merges dated after --until
// are left out; Actions runs created in the window. A pull request's scan
// record is one comment the workflow edits after each scan, so it gives the
// latest scan's outcome, not every scan. A scan record edited after --until,
// or a repository whose listing failed part-way, is counted apart and named.
// Percentiles are nearest-rank.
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
//   could not be read as "cancelled (unclassified)": for those the API
//   could not tell the two apart, and the output says how many there are.
//   A "timed_out" conclusion, should the API give one, counts as timed out.

import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { closingRefs, MODEL_RUNNERS, parseReport, parseScanRecord, SEVERITIES, STATUSES, triageKind } from "./outcomes-report.mjs";

export const BOT = "github-actions[bot]";
export const WORKFLOWS = ["pr-review", "security-scan", "issue-triage"];
// Model-free workflows, measured only for the runners their jobs take: a
// settings job folded into the main job shows as one job a run, not two.
export const RUNNER_WORKFLOWS = ["pr-issue-link"];
// The model steps name OpenCode or OpenAI when those runners are used.
// The other forms run Claude Code. The last form is the scan of kit
// releases before 2026-10-23, which ran Anthropic's security-review action.
export const MODEL_STEP =
  /^((Run the review|Run the scan|Verify the candidate findings|Run the triage)( on (OpenCode|OpenAI))?|Run anthropics\/claude-code-security-review@[0-9a-f]+)$/;
const API = "https://api.github.com";
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

// ---------------------------------------------------------------- API client

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function makeApi({ token, fetch: fetchImpl = globalThis.fetch, cacheDir, reserve = 500, log = () => {}, wait = sleep }) {
  let calls = 0;
  let cached = 0;
  const keyFile = (url) => cacheDir && path.join(cacheDir, crypto.createHash("sha256").update(url).digest("hex") + ".json");
  const onApi = (url) => {
    if (!url.startsWith(API + "/")) throw new Error(`refusing a request outside ${API}`);
  };

  async function get(url, { method = "GET" } = {}) {
    if (method !== "GET") throw new Error("outcomes.mjs makes GET requests only");
    const full = url.startsWith("http") ? url : API + url;
    onApi(full);
    const file = keyFile(full);
    if (file && fs.existsSync(file)) {
      try {
        const hit = JSON.parse(fs.readFileSync(file, "utf8"));
        cached++;
        return hit;
      } catch {
        // A run killed mid-write leaves a truncated file: fetch it again.
        fs.rmSync(file, { force: true });
      }
    }
    let target = full;
    let redirects = 0;
    for (let attempt = 0; ; attempt++) {
      let res;
      try {
        res = await fetchImpl(target, {
          method: "GET",
          redirect: "manual",
          headers: {
            accept: "application/vnd.github+json",
            "x-github-api-version": "2022-11-28",
            "user-agent": "gh-agent-kit-outcomes",
            ...(token ? { authorization: `Bearer ${token}` } : {}),
          },
        });
      } catch (err) {
        // main() takes repository names out of the message.
        if (attempt >= 5) throw err;
        await wait(2 ** attempt * 1000);
        continue;
      }
      calls++;
      const h = (n) => (res.headers && res.headers.get ? res.headers.get(n) : null);
      // A renamed repository redirects within the API host; anything else
      // is refused, so the token never leaves it.
      if (REDIRECTS.has(res.status) && h("location")) {
        if (++redirects > 5) throw new Error("too many redirects");
        target = new URL(h("location"), target).href;
        try {
          onApi(target);
        } catch {
          throw new Error(`refusing a redirect outside ${API}`);
        }
        attempt = -1;
        continue;
      }
      const remaining = h("x-ratelimit-remaining");
      const reset = Number(h("x-ratelimit-reset"));
      const text = await res.text();
      const secondary = (res.status === 403 || res.status === 429) && (h("retry-after") || /rate limit/i.test(text));
      if (secondary) {
        if (attempt >= 8) throw new Error(`still rate limited after ${attempt + 1} attempts`);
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
      if (file && res.status === 200) {
        // The cache holds repository text: readable by the user alone, and
        // written whole, so a killed run cannot leave a truncated file.
        const temp = `${file}.${crypto.randomBytes(6).toString("hex")}.tmp`;
        try {
          fs.writeFileSync(temp, JSON.stringify(out), { mode: 0o600, flag: "wx" });
          fs.chmodSync(temp, 0o600);
          fs.renameSync(temp, file);
        } finally {
          fs.rmSync(temp, { force: true });
        }
      }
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
    return { status: a.status !== 200 ? a.status : b.status, runs: [...a.runs, ...b.runs] };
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
// kit's three model workflows and its model-free ones with their jobs.
export async function collectRepo(api, repo, w, { concurrency = 3, log = () => {} } = {}) {
  const meta = await api.get(`/repos/${repo}`);
  if (meta.status !== 200) return { repo, unreadable: `repository (HTTP ${meta.status})` };
  const sinceIso = new Date(w.start).toISOString().replace(".000", "");
  const before = (items) => items.length > 0 && Date.parse(items[items.length - 1].created_at) < w.start;

  const pulls = await api.paginate(`/repos/${repo}/pulls?state=all&sort=created&direction=desc&per_page=100`, {
    stop: before,
  });
  // Pull requests closed since the window opened, whenever created: one
  // created before the window and merged in it can close an issue created
  // in it. A merge updates the pull request, so the listing stops at the
  // first page that reaches back before the window.
  const closedPulls = await api.paginate(`/repos/${repo}/pulls?state=closed&sort=updated&direction=desc&per_page=100`, {
    stop: (items) => items.length > 0 && Date.parse(items[items.length - 1].updated_at) < w.start,
  });
  const issues = await api.paginate(
    `/repos/${repo}/issues?state=all&sort=created&direction=desc&since=${sinceIso}&per_page=100`,
    { stop: before },
  );
  const comments = await api.paginate(
    `/repos/${repo}/issues/comments?sort=created&direction=asc&since=${sinceIso}&per_page=100`,
  );
  const partial = [];
  if (pulls.status !== 200) partial.push(`pull requests (HTTP ${pulls.status})`);
  if (closedPulls.status !== 200) partial.push(`closed pull requests (HTTP ${closedPulls.status})`);
  if (issues.status !== 200) partial.push(`issues (HTTP ${issues.status})`);
  if (comments.status !== 200) partial.push(`comments (HTTP ${comments.status})`);

  const runs = {};
  const absent = [];
  for (const wf of [...WORKFLOWS, ...RUNNER_WORKFLOWS]) {
    const listed = await listRuns(api, repo, wf, w.since, w.until, log);
    if (listed.status === 404 && !listed.runs.length) {
      absent.push(wf);
      runs[wf] = [];
      continue;
    }
    if (listed.status !== 200) partial.push(`${wf} runs (HTTP ${listed.status})`);
    // A run whose jobs were all skipped (an event the workflow ignores)
    // started no model.
    const live = listed.runs.filter((r) => r.conclusion !== "skipped");
    log(`${wf}: ${listed.runs.length} runs, ${live.length} not skipped`);
    runs[wf] = await pool(live, concurrency, async (run) => {
      // filter=all: every attempt's jobs, so a failed attempt a re-run
      // replaced still counts.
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
    partial: partial.length ? partial.join(", ") : null,
    absent,
    pulls: pulls.items,
    closedPulls: closedPulls.items,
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

// How a job ended, with a cancelled job split by its annotations.
function endOf(job, annotations) {
  if (job.conclusion === "success") return "success";
  if (job.conclusion === "failure") return "failure";
  if (job.conclusion === "timed_out") return "timed out";
  if (job.conclusion === "skipped") return "skipped";
  if (job.conclusion === "cancelled") {
    if (!(job.steps ?? []).length) return "cancelled while queued";
    if (annotations == null) return "cancelled (unclassified)";
    if (annotations.some((m) => /exceeded the maximum execution time/i.test(m))) return "timed out";
    if (annotations.some((m) => /higher priority waiting request/i.test(m))) return "superseded";
    return "cancelled (by hand or other)";
  }
  return job.conclusion ?? "in progress";
}

// The step a job that did not succeed stopped at: the first that failed
// (for a failure) or was cancelled (for a cancelled job), else the other,
// else the last step that started.
function stoppedAt(steps, end) {
  const failed = steps.find((s) => s.conclusion === "failure");
  const stopped = steps.find((s) => s.conclusion === "cancelled");
  const last = [...steps].reverse().find((s) => s.started_at && s.conclusion !== "skipped");
  return ((end === "failure" ? failed ?? stopped : stopped ?? failed) ?? last)?.name ?? null;
}

// What became of one job of a model workflow: null when it is neither the
// main job nor a settings job (the dispatch job, and the verdict check run).
export function classifyJob(job, annotations) {
  const steps = job.steps ?? [];
  const named = steps.filter((s) => MODEL_STEP.test(s.name));
  const ranSteps = steps.some((s) => s.started_at && s.conclusion !== "skipped");
  if (!named.length) {
    // The dispatch job, and the "pr-review verdict" check run the review
    // records, which the jobs API lists with the run's jobs.
    if (/dispatch|verdict/i.test(job.name ?? "")) return null;
    // A settings job gets its own counts: consolidating it into the main job
    // is the saving this measures.
    if (/settings/i.test(job.name ?? "")) {
      return {
        kind: "settings",
        outcome: endOf(job, annotations),
        runner: job.labels?.join(", ") || job.runner_name || "not named",
        seconds: dur(job.started_at, job.completed_at),
      };
    }
    // A job skipped, or ended before any step, ran no step.
    if (!steps.length) {
      const end = endOf(job, annotations);
      return { kind: "not started", end: end === "skipped" ? "skipped by design" : end, failingStep: null, ranSteps };
    }
    return { kind: "unrecognised" };
  }
  const ran = named.filter((s) => s.started_at && s.conclusion !== "skipped");
  const end = endOf(job, annotations);
  if (!ran.length) {
    // Ended before its model step: by design (a skip step, success) or
    // because an earlier step failed, timed out or was cancelled.
    const byDesign = end === "success" || end === "skipped";
    return {
      kind: "not started",
      end: byDesign ? "skipped by design" : end,
      failingStep: byDesign ? null : stoppedAt(steps, end),
      ranSteps,
    };
  }
  const runner = ran.some((s) => s.name.endsWith(" on OpenAI"))
    ? "OpenAI Responses"
    : ran.some((s) => s.name.endsWith(" on OpenCode"))
      ? "OpenCode"
      : "Claude Code";
  return {
    kind: "model",
    runner,
    outcome: end,
    failingStep: end === "success" ? null : stoppedAt(steps, end),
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
    reports: { full: 0, addenda: 0, byRound: {}, noNewByRound: {}, addendaNoNew: 0, unparsed: 0, unreadIds: 0, strayIds: 0 },
    reviewers: {},
    findings: { total: 0, bySeverity: {}, byStatus: {}, bySeverityStatus: {} },
    scan: { records: 0, outcomes: {}, findings: 0, withCandidates: 0, candidates: 0, kept: 0, afterWindow: 0 },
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
    settings: {},
    settingsRuns: {},
    runnerJobs: {},
    jobs: {},
    unrecognised: {},
    notStarted: {},
    partial: { runs: 0, annotations: 0, repos: 0 },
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
  if (data.unreadable) {
    t.unreadable++;
    return;
  }
  if (data.partial) t.partial.repos++;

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
    if (!r) {
      if (/## Review R/.test(c.body ?? "")) t.reports.unparsed++;
      continue;
    }
    t.reports.unreadIds += r.unreadIds.length;
    t.reports.strayIds += r.strayIds.length;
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
    if (!s) continue;
    // The record is one comment edited in place: one edited after the
    // window's end holds a state the window cannot recover.
    if (!upTo(c.updated_at ?? c.created_at, w)) {
      t.scan.afterWindow++;
      continue;
    }
    scans.set(n, s);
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
  // Pull requests merged in the window, from either listing.
  for (const p of [...data.pulls, ...(data.closedPulls ?? [])]) {
    if (!p.merged_at || !inWindow(p.merged_at, w)) continue;
    for (const n of closingRefs(p.body, data.repo)) if (issueNums.has(n)) closed.add(n);
  }
  t.triage.closedByMergedPr += closed.size;

  // Actions.
  for (const wf of data.absent ?? []) inc(t.absent, wf);
  for (const wf of WORKFLOWS) {
    const runs = (data.runs?.[wf] ?? []).filter((run) => inWindow(run.created_at, w));
    inc(t.runsListed, wf, runs.length);
    for (const run of runs) {
      if (run.jobsStatus !== undefined && run.jobsStatus !== 200) t.partial.runs++;
      let hasSettings = false;
      for (const job of run.jobs) {
        const c = classifyJob(job, run.annotations?.[job.id]);
        if (!c) continue;
        if (job.conclusion === "cancelled" && run.annotations && job.id in run.annotations && run.annotations[job.id] === null) {
          t.partial.annotations++;
        }
        if (c.kind === "settings") {
          (t.settings[wf] ??= []).push(c);
          hasSettings ||= c.outcome !== "skipped";
          continue;
        }
        if (c.kind === "unrecognised") {
          inc(t.unrecognised, wf);
          continue;
        }
        if (c.kind === "not started") {
          (t.notStarted[wf] ??= []).push(c);
          continue;
        }
        (t.jobs[wf] ??= []).push(c);
      }
      // A settings job that could be folded into its run's main job.
      if (hasSettings) inc(t.settingsRuns, wf);
    }
  }
  // The model-free workflows: every job that took a runner, and the settings
  // jobs among them, counted as for the model workflows.
  for (const wf of RUNNER_WORKFLOWS) {
    const runs = (data.runs?.[wf] ?? []).filter((run) => inWindow(run.created_at, w));
    inc(t.runsListed, wf, runs.length);
    const r = (t.runnerJobs[wf] ??= { runs: 0, jobs: 0, seconds: 0, rounded: 0 });
    for (const run of runs) {
      if (run.jobsStatus !== undefined && run.jobsStatus !== 200) t.partial.runs++;
      let hasSettings = false;
      let ran = 0;
      for (const job of run.jobs) {
        const c = classifyJob(job, run.annotations?.[job.id]);
        if (c?.kind === "settings") {
          (t.settings[wf] ??= []).push(c);
          hasSettings ||= c.outcome !== "skipped";
        }
        // A job took a runner when one is named or a step started: the
        // jobs API gives a job cancelled while queued a started_at too.
        if (!job.runner_name && !(job.steps ?? []).some((s) => s.started_at)) continue;
        const seconds = dur(job.started_at, job.completed_at) ?? 0;
        ran++;
        r.seconds += seconds;
        r.rounded += Math.ceil(seconds / 60);
      }
      if (hasSettings) inc(t.settingsRuns, wf);
      if (ran) {
        r.runs++;
        r.jobs += ran;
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
    perRepo.push({ repo: data.repo, unreadable: data.unreadable ?? null, partial: data.partial ?? null, absent: data.absent ?? [], t: summarise(one) });
  }
  return { window: { since: w.since, until: w.until }, total: summarise(total), perRepo };
}

const FAILED = new Set(["failure", "timed out"]);
// Main jobs that ended before their model step and stay out of the wider
// failure rate's denominator.
const OUTSIDE_WIDER = new Set(["skipped by design", "superseded", "cancelled while queued"]);
const durationGroup = (outcome) =>
  outcome === "success" ? "succeeded" : FAILED.has(outcome) ? "failed or timed out" : "superseded or cancelled";

function summarise(t) {
  const jobs = {};
  for (const wf of WORKFLOWS) {
    const list = t.jobs[wf] ?? [];
    const pre = t.notStarted[wf] ?? [];
    if (!list.length && !pre.length) continue;
    const byOutcome = {};
    const byRunner = {};
    const byStep = {};
    const steps = {};
    let seconds = 0;
    let stepsWithoutEnd = 0;
    for (const j of list) {
      inc(byOutcome, j.outcome);
      seconds += j.seconds ?? 0;
      if (j.outcome !== "success") {
        inc(byRunner, `${j.runner}|${j.outcome}`);
        inc(byStep, `${j.outcome}|${j.failingStep ?? "(no step)"}`);
      }
      for (const s of j.steps) {
        if (s.seconds === null) { stepsWithoutEnd++; continue; }
        (steps[`${s.name}|${durationGroup(j.outcome)}`] ??= []).push(s.seconds);
      }
    }
    const notStarted = {};
    const preByStep = {};
    for (const j of pre) {
      inc(notStarted, j.end);
      if (FAILED.has(j.end)) inc(preByStep, `${j.end}|${j.failingStep ?? "(no step ran)"}`);
    }
    const started = list.length;
    const superseded = byOutcome.superseded ?? 0;
    const failed = list.filter((j) => FAILED.has(j.outcome)).length;
    const denominator = started - superseded;
    // The wider reading adds the main jobs that ended before their model
    // step: a failure or time limit counts, including one before any step
    // ran; a job skipped by design, superseded or cancelled while queued is
    // left out, as a superseded model job is.
    const widerFailed = failed + pre.filter((j) => FAILED.has(j.end)).length;
    const widerDenominator = denominator + pre.filter((j) => !OUTSIDE_WIDER.has(j.end)).length;
    jobs[wf] = {
      started,
      byOutcome,
      byRunner,
      byStep,
      notStarted,
      preByStep,
      minutes: seconds / 60,
      failed,
      denominator,
      failureRate: denominator ? failed / denominator : null,
      widerFailed,
      widerDenominator,
      stepDurations: Object.fromEntries(Object.entries(steps).map(([k, v]) => [k, dist(v)])),
      stepsWithoutEnd,
    };
  }
  const settings = {};
  for (const wf of [...WORKFLOWS, ...RUNNER_WORKFLOWS]) {
    const list = t.settings[wf] ?? [];
    if (!list.length) continue;
    const byOutcome = {};
    const byRunner = {};
    let ran = 0;
    let seconds = 0;
    let rounded = 0;
    for (const j of list) {
      inc(byOutcome, j.outcome);
      inc(byRunner, j.runner);
      // A skipped job took no runner, so it is no saving.
      if (j.outcome === "skipped") continue;
      ran++;
      seconds += j.seconds ?? 0;
      rounded += Math.ceil((j.seconds ?? 0) / 60);
    }
    settings[wf] = {
      count: ran,
      runs: t.settingsRuns[wf] ?? 0,
      minutes: seconds / 60,
      rounded,
      byOutcome,
      byRunner,
    };
  }
  const all = Object.values(jobs);
  const sum = (k) => all.reduce((a, j) => a + j[k], 0);
  const rounds = dist(t.rounds);
  const roundHist = {};
  for (const r of t.rounds) inc(roundHist, r >= 4 ? "4+" : String(r));
  const unclassified = all.reduce((a, j) => a + (j.byOutcome["cancelled (unclassified)"] ?? 0) + (j.notStarted["cancelled (unclassified)"] ?? 0), 0);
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
    modelJobs: {
      failed: sum("failed"),
      denominator: sum("denominator"),
      failureRate: sum("denominator") ? sum("failed") / sum("denominator") : null,
      widerFailed: sum("widerFailed"),
      widerDenominator: sum("widerDenominator"),
      unclassified,
      stepsWithoutEnd: sum("stepsWithoutEnd"),
    },
    settings,
    runnerJobs: Object.fromEntries(
      Object.entries(t.runnerJobs).map(([wf, r]) => [
        wf,
        { runs: r.runs, jobs: r.jobs, perRun: r.runs ? r.jobs / r.runs : null, minutes: r.seconds / 60, rounded: r.rounded },
      ]),
    ),
    partial: t.partial,
    unrecognised: t.unrecognised,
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
  L.push(`Repositories: ${t.repos}; unreadable with this token: ${t.unreadable}; read in part: ${t.partial.repos}.`);
  L.push(
    `Partial reads: ${num(t.partial.runs)} runs whose jobs could not be read (their jobs are missing from every figure below), ${num(t.partial.annotations)} cancelled jobs whose annotations could not be read.`,
  );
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
  L.push(`Bot comments containing "## Review R" that did not parse as a report: ${num(r.unparsed)}.`);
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
  L.push(`Finding IDs in a findings section not read as an entry: ${num(r.unreadIds)}.`);
  L.push(
    `Entries under a title read neither as findings nor as earlier findings, and not read elsewhere in their report (not counted above): ${num(r.strayIds)}.`,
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
  if (s.afterWindow)
    L.push(`Scan records edited after the window's end, counted apart and left out: ${num(s.afterWindow)}.`);
  L.push("");
  L.push("## Triage");
  const tr = t.triage;
  L.push(`Issues created in the window: ${num(tr.issues)}; triaged (at least one triage comment): ${num(tr.triaged)} (${pct(tr.triaged, tr.issues)}).`);
  L.push(
    `Triage comments: ${num(tr.comments.plan)} plans, ${num(tr.comments.revised)} revised plans, ${num(tr.comments.questions)} questions. Issues with a plan: ${num(tr.withPlan)}; whose latest triage comment asks questions: ${num(tr.lastQuestions)}; triaged more than once: ${num(tr.moreThanOnce)}.`,
  );
  L.push(
    `Issues closed by a merged pull request (a closing keyword in the body of a pull request merged in the window, outside HTML comments and fenced code): ${num(tr.closedByMergedPr)}.`,
  );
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
    "A model job is a job of pr-review, security-scan or issue-triage in which a model step started (Run the review, Run the scan, Verify the candidate findings, Run the triage, or their OpenCode or OpenAI forms, and the security-review action the scan ran before 2026-10-23); one per run attempt. The runner is read from the step that ran. \"Not started\" counts main jobs that ended before their model step: skipped by design, or failed, timed out or cancelled first; \"unrecognised\" counts main jobs with none of those steps.",
  );
  const mj = t.modelJobs;
  L.push(
    `Failure rate of model jobs: ${num(mj.failed)} of ${num(mj.denominator)} (${pct(mj.failed, mj.denominator)}). Numerator: model jobs that failed or reached their time limit. Denominator: model jobs whose model step started, less those superseded by a newer run; jobs cancelled by hand stay in the denominator; skipped jobs and jobs that ended before their model step are in neither.`,
  );
  L.push(
    `Wider failure rate: ${num(mj.widerFailed)} of ${num(mj.widerDenominator)} (${pct(mj.widerFailed, mj.widerDenominator)}). Numerator: main jobs that failed or reached their time limit, in their model step, before it, or before any step ran. Denominator: main jobs, less those skipped by design, superseded or cancelled while queued.`,
  );
  L.push(
    "Time limit and superseded are told apart by the job's annotations (the API gives both the conclusion \"cancelled\"); a cancelled job with neither annotation is \"cancelled (by hand or other)\".",
  );
  if (mj.unclassified) {
    L.push(
      `For ${num(mj.unclassified)} cancelled jobs the annotations could not be read, so the API could not tell a time limit from a superseded or manual cancel: they are counted as "cancelled (unclassified)", in "Cancelled, other" and in the denominator.`,
    );
  }
  if (mj.stepsWithoutEnd)
    L.push(`${num(mj.stepsWithoutEnd)} model steps have no completion time and are left out of the step durations.`);
  L.push("");
  L.push("| Workflow | Runs listed (not skipped) | Model jobs | Success | Failure | Timed out | Superseded | Cancelled, other | Failure rate | Model-job minutes | Unrecognised jobs |");
  L.push("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
  const blank = { started: 0, byOutcome: {}, minutes: 0, failed: 0, denominator: 0, notStarted: {}, preByStep: {}, byRunner: {}, byStep: {}, stepDurations: {} };
  for (const wf of WORKFLOWS) {
    const j = t.jobs[wf] ?? blank;
    const other = (j.byOutcome["cancelled (by hand or other)"] ?? 0) + (j.byOutcome["cancelled (unclassified)"] ?? 0);
    L.push(
      `| ${wf} | ${num(t.runsListed[wf] ?? 0)} | ${num(j.started)} | ${num(j.byOutcome.success ?? 0)} | ${num(j.byOutcome.failure ?? 0)} | ${num(j.byOutcome["timed out"] ?? 0)} | ${num(j.byOutcome.superseded ?? 0)} | ${num(other)} | ${pct(j.failed, j.denominator)} | ${num(Math.round(j.minutes))} | ${num(t.unrecognised[wf] ?? 0)} |`,
    );
  }
  const absent = Object.entries(t.absent);
  if (absent.length) {
    L.push("");
    L.push(`Workflow not found (not installed, or renamed): ${absent.map(([wf, n]) => `${wf} in ${num(n)} ${n === 1 ? "repository" : "repositories"}`).join(", ")}.`);
  }
  L.push("");
  L.push("Main jobs that ended before their model step, by how they ended:");
  const ends = ["skipped by design", "failure", "timed out", "superseded", "cancelled (by hand or other)", "cancelled (unclassified)", "cancelled while queued"];
  L.push(`| Workflow | ${ends.join(" | ")} |`);
  L.push(`| --- | ${ends.map(() => "---").join(" | ")} |`);
  for (const wf of WORKFLOWS) {
    const j = t.jobs[wf] ?? blank;
    L.push(`| ${wf} | ${ends.map((e) => num(j.notStarted[e] ?? 0)).join(" | ")} |`);
  }
  L.push("");
  L.push("Failures and time limits before the model step, by the step they stopped at (outside the model-job failure rate, inside the wider one):");
  L.push("| Workflow | Outcome | Step | Jobs |");
  L.push("| --- | --- | --- | --- |");
  for (const wf of WORKFLOWS) {
    const j = t.jobs[wf] ?? blank;
    for (const [k, v] of Object.entries(j.preByStep).sort((a, b) => b[1] - a[1])) {
      const [outcome, step] = k.split("|");
      L.push(`| ${wf} | ${outcome} | ${step} | ${num(v)} |`);
    }
  }
  L.push("");
  L.push("Failed, timed-out and superseded model jobs by runner:");
  L.push("| Workflow | Runner | Failure | Timed out | Superseded | Cancelled, other |");
  L.push("| --- | --- | --- | --- | --- | --- |");
  for (const wf of WORKFLOWS) {
    const j = t.jobs[wf] ?? blank;
    for (const runner of MODEL_RUNNERS) {
      const g = (o) => j.byRunner[`${runner}|${o}`] ?? 0;
      const row = [g("failure"), g("timed out"), g("superseded"), g("cancelled (by hand or other)") + g("cancelled (unclassified)")];
      if (row.some(Boolean)) L.push(`| ${wf} | ${runner} | ${row.map(num).join(" | ")} |`);
    }
  }
  L.push("");
  L.push("Model jobs by the step that failed (or, for a cancelled job, the step that was running; else the last step that started):");
  L.push("| Workflow | Outcome | Step | Jobs |");
  L.push("| --- | --- | --- | --- |");
  for (const wf of WORKFLOWS) {
    const j = t.jobs[wf] ?? blank;
    for (const [k, v] of Object.entries(j.byStep).sort((a, b) => b[1] - a[1])) {
      const [outcome, step] = k.split("|");
      L.push(`| ${wf} | ${outcome} | ${step} | ${num(v)} |`);
    }
  }
  L.push("");
  L.push("Duration of each model step (minutes:seconds; median and p90 are nearest-rank), by how its job ended:");
  L.push("| Workflow | Step | Job | Steps | Median | p90 | Max |");
  L.push("| --- | --- | --- | --- | --- | --- | --- |");
  for (const wf of WORKFLOWS) {
    const j = t.jobs[wf] ?? blank;
    for (const [k, d] of Object.entries(j.stepDurations).sort()) {
      const [step, ok] = k.split("|");
      L.push(`| ${wf} | ${step} | ${ok} | ${num(d.n)} | ${mmss(d.median)} | ${mmss(d.p90)} | ${mmss(d.max)} |`);
    }
  }
  L.push("");
  L.push("## Settings jobs");
  L.push(
    "A settings job reads a workflow's settings before its main job; folding it into the main job (where the job timeout is a repository variable) saves its runner. Each job's rounded minutes round its duration up to a whole minute, as billing does.",
  );
  if (!Object.keys(t.settings).length) {
    L.push("No settings jobs in the window.");
  } else {
    L.push("| Workflow | Settings jobs | Runs with one | Minutes | Rounded minutes | By runner |");
    L.push("| --- | --- | --- | --- | --- | --- |");
    for (const wf of [...WORKFLOWS, ...RUNNER_WORKFLOWS]) {
      const s = t.settings[wf];
      if (!s) continue;
      const runners = Object.entries(s.byRunner).map(([k, v]) => `${k} ${num(v)}`).join(", ");
      L.push(
        `| ${wf} | ${num(s.count)} | ${num(s.runs)} | ${num(Math.round(s.minutes))} | ${num(s.rounded)} | ${runners} |`,
      );
    }
  }
  L.push("");
  L.push("## Model-free workflows");
  L.push(
    "Every job of a model-free workflow's runs that took a runner, in runs where at least one did: a settings job folded into the main job leaves one job a run instead of two. Rounded minutes as above.",
  );
  const free = RUNNER_WORKFLOWS.filter((wf) => t.runnerJobs[wf]?.runs);
  if (!free.length) {
    L.push("No model-free workflow runs took a runner in the window.");
  } else {
    L.push("| Workflow | Runs | Jobs | Jobs per run | Minutes | Rounded minutes |");
    L.push("| --- | --- | --- | --- | --- | --- |");
    for (const wf of free) {
      const r = t.runnerJobs[wf];
      L.push(`| ${wf} | ${num(r.runs)} | ${num(r.jobs)} | ${r.perRun.toFixed(2)} | ${num(Math.round(r.minutes))} | ${num(r.rounded)} |`);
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
        `| ${p.repo} | ${p.unreadable ? `no: ${p.unreadable}` : `yes${p.partial ? ` (in part: ${p.partial})` : ""}`} | ${num(q.pulls)} | ${num(reports)} | ${pct(noNew, reports)} | ${num(q.findings.total)} | ${num(q.scan.records)} | ${num(q.triage.issues)} | ${num(q.triage.triaged)} | ${num(Object.values(q.jobs).reduce((a, j) => a + j.started, 0))} | ${pct(q.modelJobs.failed, q.modelJobs.denominator)} | ${p.absent.join(", ") || "none"} |`,
      );
    }
  }
  return L.join("\n") + "\n";
}

// ---------------------------------------------------------------- CLI

const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d ?? "") && !Number.isNaN(day(d).getTime()) && day(d).toISOString().slice(0, 10) === d;

// The nearest directory at or above `dir` that holds a .git entry, or null.
// Read from the real path of the nearest part that exists, so a symbolic
// link (or "..") into a work tree is followed where it leads.
export function gitWorkTree(dir) {
  // Not path.resolve: it would drop "link/.." by its spelling.
  let d = path.isAbsolute(dir) ? dir : `${process.cwd()}${path.sep}${dir}`;
  const below = [];
  while (!fs.existsSync(d) && path.dirname(d) !== d) {
    below.unshift(path.basename(d));
    d = path.dirname(d);
  }
  // The native call: fs.realpathSync would also drop "link/.." first.
  d = path.join(fs.realpathSync.native(d), ...below);
  for (;;) {
    if (fs.existsSync(path.join(d, ".git"))) return d;
    const up = path.dirname(d);
    if (up === d) return null;
    d = up;
  }
}

// A whole number of at least `min` (written in digits), or a usage error.
function integer(flag, v, min) {
  if (!/^\d+$/.test(v ?? "") || Number(v) < min || !Number.isSafeInteger(Number(v))) {
    throw new Error(`--${flag} must be a whole number of at least ${min}`);
  }
  return Number(v);
}

export function parseArgs(argv) {
  const o = { perRepo: false, json: false, reserve: 500, concurrency: 3 };
  for (const a of argv) {
    const m = /^--([a-z-]+)(?:=(.*))?$/.exec(a);
    // Name the flag only, never its value (it may be a repository).
    if (!m) {
      const flag = /^--?[A-Za-z]+(?:-[A-Za-z]+)*(?==|$)/.exec(a)?.[0];
      throw new Error(flag ? `unknown argument: ${flag}` : "unknown argument (a value that is not a known --flag=value; not shown)");
    }
    const [, k, v] = m;
    if (k === "repos") o.repos = v.split(",").map((s) => s.trim()).filter(Boolean);
    else if (k === "repos-file") {
      // One repository a line; "#" starts a comment.
      o.repos = fs
        .readFileSync(v, "utf8")
        .split(/\r?\n/)
        .map((l) => l.replace(/#.*$/, "").trim())
        .filter(Boolean);
    } else if (k === "since" || k === "until") o[k] = v;
    else if (k === "per-repo") o.perRepo = true;
    else if (k === "json") o.json = true;
    else if (k === "cache") o.cache = v;
    else if (k === "reserve") o.reserve = integer(k, v, 0);
    else if (k === "concurrency") o.concurrency = integer(k, v, 1);
    else throw new Error(`unknown argument: --${k}`);
  }
  if (!o.repos?.length) throw new Error("--repos or --repos-file is required");
  o.repos.forEach((r, i) => {
    if (!/^[\w.-]+\/[\w.-]+$/.test(r)) throw new Error(`repository ${i + 1} in the list is not owner/name`);
  });
  for (const k of ["since", "until"]) {
    if (!isDate(o[k])) throw new Error(`--${k}=YYYY-MM-DD, a real date, is required`);
  }
  if (o.since > o.until) throw new Error("--since is after --until");
  if (o.cache && gitWorkTree(o.cache)) throw new Error("--cache must be outside any git work tree: it holds the repositories' private text");
  return o;
}

function ghToken() {
  try {
    return execFileSync("gh", ["auth", "token", "--hostname", "github.com"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
}

// Replace each repository's name in a message with its place in the list.
const scrub = (msg, repos) =>
  repos.reduce((m, r, i) => m.split(r).join(`repository ${i + 1}`), String(msg)).replace(/https:\/\/api\.github\.com\/\S+/g, "<request>");

export async function main(argv, io = {}) {
  const out = io.stdout ?? ((s) => process.stdout.write(s));
  const err = io.stderr ?? ((s) => process.stderr.write(s));
  const env = io.env ?? process.env;
  let repos = [];
  try {
    const o = parseArgs(argv);
    repos = o.repos;
    const log = (m) => err(`${o.perRepo ? m : scrub(m, repos)}\n`);
    if (o.cache) {
      // The cache holds repository text: a directory of the user's alone,
      // including one an earlier run made with the default mode.
      fs.mkdirSync(o.cache, { recursive: true, mode: 0o700 });
      if ((fs.statSync(o.cache).mode & 0o077) !== 0) fs.chmodSync(o.cache, 0o700);
    }
    const token = env.GITHUB_TOKEN || env.GH_TOKEN || (io.token ?? ghToken)();
    const api = makeApi({ token, fetch: io.fetch, cacheDir: o.cache, reserve: o.reserve, log, wait: io.wait });
    const collected = await collect({ repos: o.repos, since: o.since, until: o.until, api, concurrency: o.concurrency, log });
    const result = aggregate(collected);
    if (!o.perRepo) result.perRepo = undefined;
    const st = api.stats();
    log(`${st.calls} requests made, ${st.cached} read from the cache`);
    out(o.json ? JSON.stringify(result, null, 2) + "\n" : formatReport(result, { perRepo: o.perRepo }));
    return 0;
  } catch (e) {
    err(`outcomes.mjs: ${scrub(e.message, repos)}\n`);
    return 1;
  }
}

const self = fileURLToPath(import.meta.url);
const invoked = process.argv[1] && fs.existsSync(process.argv[1]) ? fs.realpathSync(process.argv[1]) : null;
if (invoked && invoked === fs.realpathSync(self)) {
  main(process.argv.slice(2)).then((code) => process.exit(code));
}
