// rerun-on-runner-shutdown.yml: which completed runs it starts for, and its
// one step run against the stub gh. A failed job whose log has the
// runner's shutdown line, or whose annotations name the cause runner
// shutdown or cancel, gets its run's failed jobs re-run once; a cancelled
// job, another failure, an unreadable response and a second attempt do not.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { ifOf, runs } from "./helpers/expression.mjs";
import { ghCalls, root, stubGh, tempDir } from "./helpers/server.mjs";
import { runStep, stepScript } from "./helpers/workflow.mjs";

const FILE = "rerun-on-runner-shutdown.yml";
const STEP = "Re-run the failed jobs when a runner shut down";
const JOBS = "^api --paginate repos/acme/widgets/actions/runs/77/attempts/1/jobs";
const RERUN = "^api --method POST repos/acme/widgets/actions/runs/77/rerun-failed-jobs";
const SHUTDOWN =
  "2026-12-06T23:57:23.6695594Z ##[error]The runner has received a shutdown signal. This can happen when the runner service is stopped, or a manually started runner is canceled.\n" +
  "2026-12-06T23:57:23.6702678Z ##[error]Process completed with exit code 143.\n";
const CAUSE =
  "the step was stopped by SIGTERM, which the runner sends when it shuts down or the job is cancelled; cause: runner shutdown or cancel";

// The step against a stub gh: the run's jobs, each job's annotations and
// log (by job id), and whether gh knows --allow-escape-sequences.
function step(t, { jobs, notes = {}, logs = {}, escFlag = true, failing = [], event = "pull_request", pr = "12", pull = "open " + "a".repeat(40), attempt = "1 completed" }) {
  const dir = tempDir(t);
  const rules = [
    { match: "^api --help$", stdout: escFlag ? "      --allow-escape-sequences   Allow printing\n" : "FLAGS\n" },
    { match: JOBS, json: { jobs } },
    ...failing.map((match) => ({ match, stderr: "gh: Server Error (HTTP 500)\n", status: 1 })),
    ...Object.entries(notes).map(([id, msgs]) => ({
      match: `^api repos/acme/widgets/check-runs/${id}/annotations`,
      json: msgs.map((message) => ({ message })),
    })),
    { match: "^api repos/acme/widgets/check-runs/\\d+/annotations", json: [] },
    ...Object.entries(logs).map(([id, log]) => ({
      match: `^api (--allow-escape-sequences )?repos/acme/widgets/actions/jobs/${id}/logs$`,
      stdout: log,
    })),
    { match: "^api (--allow-escape-sequences )?repos/acme/widgets/actions/jobs/\\d+/logs$", stdout: "" },
    { match: "^api repos/acme/widgets/pulls/12 ", json: { state: pull.split(" ")[0], head: { sha: pull.split(" ")[1] } } },
    {
      match: "^api repos/acme/widgets/actions/runs/77 ",
      json: { run_attempt: Number(attempt.split(" ")[0]), status: attempt.split(" ")[1], pull_requests: pr ? [{ number: Number(pr) }] : [] },
    },
    { match: RERUN, stdout: "" },
  ];
  const stub = stubGh(dir, rules);
  const r = runStep(dir, stepScript(FILE, STEP), {
    PATH: `${stub.bin}${path.delimiter}${process.env.PATH}`,
    GH_STUB_RULES: stub.rulesFile,
    GH_STUB_LOG: stub.log,
    REPO: "acme/widgets",
    RUN_ID: "77",
    WORKFLOW: "security-scan",
    EVENT: event,
    HEAD_SHA: "a".repeat(40),
  });
  const calls = ghCalls(stub).map((c) => c.args.join(" "));
  return { ...r, calls, reran: calls.some((c) => new RegExp(RERUN).test(c)) };
}

const job = (id, conclusion, name = "security-scan") => ({ id, conclusion, name });

test("the listener starts only for a first attempt that failed", () => {
  const run = (conclusion, run_attempt, head = "acme/widgets") => ({
    github: { repository: "acme/widgets", event: { workflow_run: { conclusion, run_attempt, head_repository: { full_name: head } } } },
  });
  const condition = ifOf(FILE, { job: "rerun" });
  for (const [name, c, want] of [
    ["a failed first attempt", run("failure", 1), true],
    ["a failed re-run", run("failure", 2), false],
    ["a cancelled run", run("cancelled", 1), false],
    ["a successful run", run("success", 1), false],
    ["a timed-out run", run("timed_out", 1), false],
    ["a fork's failed run", run("failure", 1, "someone/widgets"), false],
  ]) {
    assert.equal(runs(condition, c), want, name);
  }
});

test("the listener follows the three model workflows, with actions write, checks read and pull-requests read only", () => {
  const text = fs.readFileSync(path.join(root, ".github/workflows", FILE), "utf8");
  assert.match(text, /\n {2}workflow_run:\n {4}workflows: \[pr-review, security-scan, issue-triage\]\n {4}types: \[completed\]\n/);
  assert.match(text, /\npermissions: \{\}\n/);
  assert.match(text, /\n {4}permissions:\n(?: {6}#.*\n)* {6}actions: write\n(?: {6}#.*\n)* {6}checks: read\n(?: {6}#.*\n)* {6}pull-requests: read\n {4}concurrency:/);
  // Each workflow it follows exists under that name.
  for (const wf of ["pr-review", "security-scan", "issue-triage"]) {
    const other = fs.readFileSync(path.join(root, ".github/workflows", `${wf}.yml`), "utf8");
    assert.match(other, new RegExp(`^name: ${wf}\\n`), wf);
  }
  // The sweep's dispatch job it leaves alone has that name.
  assert.match(fs.readFileSync(path.join(root, ".github/workflows/issue-triage.yml"), "utf8"), /\n {4}name: issue-triage dispatch\n/);
  // install.sh copies it into a target.
  assert.match(fs.readFileSync(path.join(root, "kit-manifest.txt"), "utf8"), new RegExp(`^\\.github/workflows/${FILE}$`, "m"));
});

test("the runner's shutdown line in a failed job's log re-runs the failed jobs once", (t) => {
  for (const escFlag of [true, false]) {
    const r = step(t, { jobs: [job(1, "success"), job(2, "failure")], logs: { 2: SHUTDOWN }, escFlag });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.ok(r.reran, r.stdout);
    assert.equal(r.calls.filter((c) => new RegExp(RERUN).test(c)).length, 1);
    assert.match(r.stdout, /::notice::re-running the failed jobs of security-scan run 77 once: job 2's runner received a shutdown signal/);
    // The log is asked for with the flag only where gh has it.
    const logCall = r.calls.find((c) => c.includes("/actions/jobs/2/logs"));
    assert.equal(logCall.startsWith("api --allow-escape-sequences "), escFlag, logCall);
  }
});

test("a run of another event is re-run without a pull request check", (t) => {
  const r = step(t, { jobs: [job(2, "failure")], logs: { 2: SHUTDOWN }, event: "schedule", pr: "" });
  assert.ok(r.reran, r.stdout + r.stderr);
  assert.ok(!r.calls.some((c) => c.includes("/pulls/")));
});

test("a model step's runner-shutdown annotation re-runs the failed jobs", (t) => {
  const r = step(t, { jobs: [job(3, "failure")], notes: { 3: ["Process completed with exit code 143.", CAUSE] } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(r.reran, r.stdout);
  assert.match(r.stdout, /job 3's model step was stopped by the runner/);
});

test("a cancelled job, another failure, or a script line quoting the shutdown is not re-run", (t) => {
  for (const [name, opts] of [
    ["a cancelled job with the line", { jobs: [job(4, "cancelled")], logs: { 4: SHUTDOWN } }],
    ["a failure for another cause", { jobs: [job(5, "failure")], notes: { 5: ["cause: turn limit"] }, logs: { 5: "2026-12-06T10:00:00Z ##[error]Process completed with exit code 1.\n" } }],
    ["the line quoted in a script", { jobs: [job(6, "failure")], logs: { 6: '2026-12-06T10:00:00Z   echo "The runner has received a shutdown signal"\n' } }],
    ["no jobs", { jobs: [] }],
    // A job stopped at its time limit also has the model step's annotation.
    ["a job at its time limit", { jobs: [job(11, "failure")], notes: { 11: ["The job has exceeded the maximum execution time of 30m0s", CAUSE] } }],
    // A re-run replays the old head: not once the pull request moved on.
    ["a moved head", { jobs: [job(2, "failure")], logs: { 2: SHUTDOWN }, pull: "open " + "b".repeat(40) }],
    ["a closed pull request", { jobs: [job(2, "failure")], logs: { 2: SHUTDOWN }, pull: "closed " + "a".repeat(40) }],
    ["a pull request run with no pull request", { jobs: [job(2, "failure")], logs: { 2: SHUTDOWN }, pr: "" }],
    // Re-run by hand meanwhile.
    ["a run re-run meanwhile", { jobs: [job(2, "failure")], logs: { 2: SHUTDOWN }, attempt: "2 completed" }],
    ["a run being re-run", { jobs: [job(2, "failure")], logs: { 2: SHUTDOWN }, attempt: "1 in_progress" }],
    // A sweep's dispatch job may have started some issues' runs already.
    ["a failed sweep dispatch", { jobs: [job(9, "failure", "triage"), job(10, "failure", "issue-triage dispatch")], logs: { 10: SHUTDOWN } }],
  ]) {
    const r = step(t, opts);
    assert.equal(r.status, 0, `${name}: ${r.stdout}${r.stderr}`);
    assert.ok(!r.reran, `${name} was re-run: ${r.stdout}`);
  }
});

test("an unreadable log or annotation list counts as no shutdown, and the next failed job is still read", (t) => {
  const r = step(t, {
    jobs: [job(7, "failure"), job(8, "failure")],
    failing: ["^api repos/acme/widgets/check-runs/7/", "^api (--allow-escape-sequences )?repos/acme/widgets/actions/jobs/7/logs$"],
    logs: { 8: SHUTDOWN },
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(r.reran, r.stdout);
  assert.match(r.stdout, /job 8's runner received a shutdown signal/);
  const none = step(t, { jobs: [job(7, "failure")], failing: ["^api repos/acme/widgets/check-runs/7/", "^api (--allow-escape-sequences )?repos/acme/widgets/actions/jobs/7/logs$"] });
  assert.equal(none.status, 0, none.stdout + none.stderr);
  assert.ok(!none.reran);
});
