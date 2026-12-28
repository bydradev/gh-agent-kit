// issue-triage's sweep dispatches: the triage job only queues
// them, "Pass the sweep's dispatches on" hands the queue to the dispatch
// job, and that job, the only one holding actions: write, starts one run
// per queued issue. The steps are read from the workflow and run against
// the stub gh.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { root, stubGh, tempDir } from "./helpers/server.mjs";
import { oneError, runStep, stepScript } from "./helpers/workflow.mjs";
import { ifOf, jobOutputs, runs, value } from "./helpers/expression.mjs";

const FILE = "issue-triage.yml";
const passOn = stepScript(FILE, "Pass the sweep's dispatches on");
const start = stepScript(FILE, "Start a triage run for each issue the sweep queued");

const outputs = (file) =>
  Object.fromEntries(
    fs
      .readFileSync(file, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => l.split(/=(.*)/s).slice(0, 2)),
  );

// queue: the queue file's text; null names a queue file that was never
// written; undefined sets no queue at all.
function pass(t, queue, eligible = "8\n12\n") {
  const dir = tempDir(t);
  const output = path.join(dir, "github-output");
  fs.writeFileSync(output, "");
  const env = { GITHUB_OUTPUT: output, ELIGIBLE_ISSUES: path.join(dir, "eligible-issues") };
  fs.writeFileSync(env.ELIGIBLE_ISSUES, eligible);
  if (queue !== undefined) {
    env.DISPATCH_QUEUE = path.join(dir, "dispatch-queue");
    if (queue !== null) fs.writeFileSync(env.DISPATCH_QUEUE, queue);
  }
  const r = runStep(dir, passOn, env);
  return { ...r, outputs: outputs(output) };
}

test("issue-triage.yml: a sweep that stopped before its queue passes nothing on", (t) => {
  for (const queue of [undefined, null]) {
    const r = pass(t, queue);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual(r.outputs, {});
  }
});

// The triage job's dispatch output, as GitHub evaluates it, is what the
// pass-on step wrote, and it starts the dispatch job.
test("issue-triage.yml: the triage job hands the passed-on queue to the dispatch job", (t) => {
  const r = pass(t, "12\n8\n");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const dispatch = value(jobOutputs(FILE, "triage").dispatch ?? "", { steps: { queue: { outputs: r.outputs } } });
  assert.equal(dispatch, "8 12 ");
  assert.equal(runs(ifOf(FILE, { job: "dispatch" }), { needs: { triage: { outputs: { dispatch } } } }), true);
});

test("issue-triage.yml: a failed sweep hands off its validated queue unless cancelled", (t) => {
  const handoffIf = ifOf(FILE, { step: "Pass the sweep's dispatches on" });
  const dispatchIf = ifOf(FILE, { job: "dispatch" });
  const dispatchOutput = jobOutputs(FILE, "triage").dispatch;
  const env = { TRIAGE_ISSUE: "", KIT_ISSUE_TRIAGE: "on" };
  // The queue fixtures represent the entries validated before the
  // listing step failed or the run was cancelled.
  for (const [status, queue, shouldHandoff, expected] of [
    ["failure", "8\n", true, "8 "],
    ["failure", "", true, ""],
    ["cancelled", "8\n", false, ""],
  ]) {
    const doHandoff = runs(handoffIf, { env, status });
    assert.equal(doHandoff, shouldHandoff, status);
    const result = doHandoff ? pass(t, queue) : { status: 0, outputs: {} };
    assert.equal(result.status, 0, result.stdout + result.stderr);
    const issued = value(dispatchOutput, { steps: { queue: { outputs: result.outputs } } });
    assert.equal(issued ?? "", expected, status);
    const dispatchRuns = runs(dispatchIf, { status, needs: { triage: { outputs: { dispatch: issued } } } });
    assert.equal(dispatchRuns, expected !== "", status);
    if (dispatchRuns) {
      const r = dispatch(t, issued, [issue(8), { match: "^workflow run ", stdout: "" }]);
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.deepEqual(calls(r), [read(8), run(8)]);
    }
  }
});

test("issue-triage.yml: the sweep's queue is passed on as issue numbers, once each", (t) => {
  const r = pass(t, "12\n8\n12\n");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.outputs.issues, "8 12 ");
  assert.match(r.stdout, /queued: 8 12/);

  const none = pass(t, "");
  assert.equal(none.status, 0, none.stdout + none.stderr);
  assert.equal(none.outputs.issues, "");
  // A sweep that stopped before it listed anything has no queue.
  const missing = pass(t, undefined);
  assert.equal(missing.status, 0, missing.stdout + missing.stderr);
  assert.deepEqual(missing.outputs, {});

  const bad = pass(t, "8\n9; rm -rf /\n");
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /::error::the dispatch queue holds something other than issue numbers/);
  oneError(bad.stdout);
  assert.deepEqual(bad.outputs, {});

  // A number the sweep did not list never reaches the dispatch job, nor
  // one that only shares digits with a listed number.
  for (const queue of ["8\n99\n", "1\n", "812\n"]) {
    const unlisted = pass(t, queue);
    assert.equal(unlisted.status, 1, queue);
    assert.match(
      unlisted.stdout,
      /::error::the dispatch queue holds #\d+, which the sweep did not list/,
    );
    assert.deepEqual(unlisted.outputs, {});
  }
});

function dispatch(t, queue, rules) {
  const dir = tempDir(t);
  const stub = stubGh(dir, rules);
  const r = runStep(dir, start, {
    PATH: `${stub.bin}${path.delimiter}${process.env.PATH}`,
    GH_STUB_RULES: stub.rulesFile,
    GH_STUB_LOG: stub.log,
    GH_TOKEN: "job-token",
    REPO: "acme/widgets",
    GITHUB_REF_NAME: "main",
    QUEUE: queue,
  });
  const calls = fs
    .readFileSync(stub.log, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l).args.join(" "));
  return { ...r, calls };
}

const run = (n) => `workflow run issue-triage.yml --repo acme/widgets --ref main -f issue=${n}`;
const read = (n) => `api repos/acme/widgets/issues/${n} --jq`;
const DAY = 86400000;
const issue = (
  n,
  labels = ["needs-triage"],
  { state = "open", updated = Date.now(), type = "User", pr = false } = {},
) => ({
  match: `^api repos/acme/widgets/issues/${n} `,
  json: {
    number: n,
    state,
    user: { type },
    ...(pr ? { pull_request: { url: "x" } } : {}),
    labels: labels.map((name) => ({ name })),
    updated_at: new Date(updated).toISOString().replace(/\.\d+Z$/, "Z"),
  },
});
const calls = (r) => r.calls.map((c) => (c.startsWith("api ") ? c.split(" --jq")[0] + " --jq" : c));

test("issue-triage.yml: the dispatch job starts one run per queued issue", (t) => {
  const r = dispatch(t, "8 12 ", [
    issue(8),
    issue(12, []),
    { match: "^workflow run ", stdout: "" },
  ]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(calls(r), [read(8), run(8), read(12), run(12)]);
  assert.match(r.stdout, /dispatched issue-triage.yml for #8 on main/);
  assert.match(r.stdout, /dispatched issue-triage.yml for #12 on main/);
});

test("issue-triage.yml: the dispatch job leaves an issue that changed since it was queued", (t) => {
  const r = dispatch(t, "8 12 15 21 25 26 30", [
    issue(8, ["triaged", "bug"]),
    issue(12, [], { state: "closed" }),
    issue(15, ["in-progress"]),
    issue(21, ["needs-operator"]),
    issue(25, ["needs-triage"], { type: "Bot" }),
    issue(26, ["needs-triage"], { pr: true }),
    issue(30, ["in-progress"], { updated: Date.now() - 8 * DAY }),
    { match: "^workflow run ", stdout: "" },
  ]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(calls(r), [read(8), read(12), read(15), read(21), read(25), read(26), read(30), run(30)]);
  assert.match(r.stdout, /not dispatched: #8 now carries triaged, since the sweep queued it/);
  assert.match(r.stdout, /not dispatched: #12 is closed, since the sweep queued it/);
  assert.match(r.stdout, /not dispatched: #15 now carries in-progress, since/);
  assert.match(r.stdout, /not dispatched: #21 now carries needs-operator, since/);
  assert.match(r.stdout, /not dispatched: #25 was authored by a bot, since/);
  assert.match(r.stdout, /not dispatched: #26 is a pull request, since/);
  assert.match(r.stdout, /dispatched issue-triage.yml for #30 on main/);
});

test("issue-triage.yml: the dispatch job tries every issue, then fails naming those it could not start", (t) => {
  const r = dispatch(t, "8 12 15 17", [
    { match: "issue=12$", stderr: "HTTP 502\n", status: 1 },
    { match: "^api repos/acme/widgets/issues/17 ", stderr: "HTTP 502\n", status: 1 },
    issue(8),
    issue(12),
    issue(15),
    { match: "^workflow run ", stdout: "" },
  ]);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.deepEqual(calls(r), [read(8), run(8), read(12), run(12), read(15), run(15), read(17)]);
  assert.match(
    r.stdout,
    /::error::could not dispatch triage for #12 #17; leave them to the next sweep, or start each that still needs triage with 'gh workflow run issue-triage.yml --repo acme\/widgets --ref main -f issue=<n>', since re-running this job starts every queued issue again$/m,
  );
});

test("issue-triage.yml: the dispatch job refuses anything but issue numbers", (t) => {
  const r = dispatch(t, "8 -f", [issue(8), { match: "^workflow run ", stdout: "" }]);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /::error::'-f' is not an issue number/);
  assert.deepEqual(calls(r), [read(8), run(8)]);
});

// The job layout, read from the file: the workflow's own permissions, which
// the settings and triage jobs run with (the settings job narrows them),
// hold no actions: write, and the dispatch job, which runs no model, is the
// one job that does.
test("issue-triage.yml: only the dispatch job can start workflow runs", () => {
  const lines = fs.readFileSync(path.join(root, ".github/workflows", FILE), "utf8").split("\n");
  const block = (start) => {
    const indent = lines[start].match(/^\s*/)[0].length;
    const end = lines.findIndex(
      (l, i) =>
        i > start &&
        l.trim() !== "" &&
        !l.trim().startsWith("#") &&
        l.match(/^\s*/)[0].length <= indent,
    );
    return lines.slice(start, end === -1 ? lines.length : end);
  };
  const top = block(lines.indexOf("permissions:"));
  assert.deepEqual(
    top
      .slice(1)
      .map((l) => l.trim())
      .filter(Boolean),
    ["contents: read", "issues: write", "pull-requests: read"],
  );
  const writers = lines
    .map((l, i) => [l.trim(), i])
    .filter(([l]) => /^actions:\s*write\b/.test(l))
    .map(([, i]) => i);
  assert.equal(writers.length, 1, "one actions: write");
  const job = block(lines.indexOf("  dispatch:"));
  assert.ok(job.includes(lines[writers[0]]), "the actions: write is the dispatch job's");
  assert.ok(job.some((l) => l.trim() === "needs: triage"));
  assert.ok(!job.some((l) => /claude|opencode|openai|mcp-server|actions\/checkout/.test(l.replace(/#.*/, ""))));
  // The triage job has no permissions of its own, so it runs with the
  // workflow's.
  const triage = block(lines.indexOf("  triage:"));
  assert.ok(!triage.some((l) => /^    permissions:/.test(l)));
  // The queue reaches the dispatch job: the step writes issues=, the
  // triage job's output reads it under the step's id, and the dispatch
  // job runs on that output and hands it to its step. A broken link would
  // skip the job with every check green.
  const step = triage.findIndex((l) => l.trim() === "- name: Pass the sweep's dispatches on");
  assert.equal(triage[step + 1].trim(), "id: queue");
  assert.ok(passOn.includes('echo "issues=$queue" >> "$GITHUB_OUTPUT"'), passOn);
  assert.ok(triage.includes("      dispatch: ${{ steps.queue.outputs.issues }}"));
  assert.ok(
    job.includes("    if: ${{ !cancelled() && needs.triage.outputs.dispatch != '' }}"),
    job.join("\n"),
  );
  assert.ok(job.includes("          QUEUE: ${{ needs.triage.outputs.dispatch }}"));
});
