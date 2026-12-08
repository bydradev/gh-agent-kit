// pr-review's guard steps, read from the workflow and run with bash against
// the stub gh: the dispatch's fork refusal, the diff limits, the report
// check (a report, well-formed reviewed lines, lines that match the pull
// request) and the verdict check's conclusion. Each test plants the case
// its rule refuses beside one it lets through. The steps pr-review shares
// with the scan are in workflow-guards.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ghCalls, gitRepo, root, startServer, stubGh, tempDir } from "./helpers/server.mjs";
import { oneError, runStep, stepScript } from "./helpers/workflow.mjs";

const FILE = "pr-review.yml";
const HEAD = "a".repeat(40);
const BASE_SHA = "b".repeat(40);

// Runs a step in dir (a temporary directory unless given) with the stub
// gh; returns its result and the gh calls it made.
function step(t, name, { env = {}, rules = [], dir, script } = {}) {
  dir ??= tempDir(t);
  const stub = stubGh(tempDir(t), rules);
  const output = path.join(stub.bin, "..", "github-output");
  fs.writeFileSync(output, "");
  const r = runStep(dir, script ?? stepScript(FILE, name), {
    PATH: `${stub.bin}${path.delimiter}${process.env.PATH}`,
    GH_STUB_RULES: stub.rulesFile,
    GH_STUB_LOG: stub.log,
    GITHUB_OUTPUT: output,
    GITHUB_ENV: output,
    RUNNER_TEMP: dir,
    REPO: "acme/widgets",
    PR: "7",
    ...env,
  });
  const calls = fs
    .readFileSync(stub.log, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
  return {
    ...r,
    calls,
    args: calls.map((c) => c.args.join(" ")),
    written: fs.readFileSync(output, "utf8"),
  };
}

test("pr-review.yml: a dispatch checks out a pull request of this repository, and refuses a fork's before fetching it", (t) => {
  const NAME = "Check out the pull request head (dispatch only)";
  // A checkout of main whose origin serves the pull request's head.
  const origin = gitRepo(t);
  const base = origin.commit("README.md", "base\n", "base");
  const head = origin.commit("feature.txt", "x\n", "feature");
  origin.git("update-ref", "refs/pull/7/head", head);
  origin.git("reset", "-q", "--hard", base);
  const checkout = () => {
    const repo = gitRepo(t);
    repo.git("remote", "add", "origin", origin.dir);
    repo.git("fetch", "-q", "origin", "main");
    repo.git("checkout", "-q", "--detach", "FETCH_HEAD");
    return repo;
  };
  const view = (fork) => [
    { match: "^pr view 7 --json isCrossRepository --jq", json: { isCrossRepository: fork } },
    { match: "^pr view 7 --json baseRefName --jq", json: { baseRefName: "main" } },
  ];
  const ours = checkout();
  const ok = step(t, NAME, { dir: ours.dir, rules: view(false) });
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.equal(ours.git("rev-parse", "HEAD"), head);
  assert.equal(ok.written, `BASE=main\nHEAD_SHA=${head}\n`);
  const fork = checkout();
  const refused = step(t, NAME, { dir: fork.dir, rules: view(true) });
  assert.equal(refused.status, 1, refused.stdout + refused.stderr);
  assert.match(refused.stdout, /::error::PR 7 comes from a fork; not reviewed with secrets/);
  assert.deepEqual(refused.args, ["pr view 7 --json isCrossRepository --jq .isCrossRepository"]);
  assert.equal(fork.git("rev-parse", "HEAD"), base);
  assert.throws(() => fork.git("cat-file", "-e", `${head}^{commit}`));
  assert.equal(refused.written, "");
  const bad = step(t, NAME, { env: { PR: "7; true" } });
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /::error::pr must be a pull request number, got '7; true'/);
  assert.deepEqual(bad.args, []);
});

// A checkout whose head changes `files` files against origin/main.
function checkout(t, files) {
  const repo = gitRepo(t);
  repo.commit("README.md", "base\n", "base");
  repo.git("update-ref", "refs/remotes/origin/main", "HEAD");
  for (let i = 0; i < files; i++) repo.commit(`f${i}.txt`, `${i}\n`, `f${i}`);
  return repo;
}
const prSize = (changedFiles, additions, deletions) => ({
  match: "^pr view 7 --json changedFiles,additions,deletions --jq",
  json: { changedFiles, additions, deletions },
});

test("pr-review.yml: a pull request beyond the diff limits, or with files the checkout lacks, is refused", (t) => {
  const NAME = "Refuse pull requests beyond GitHub's diff limits";
  const limits = { BASE: "main", KIT_REVIEW_MAX_FILES: "3", KIT_REVIEW_MAX_LINES: "100" };
  const repo = checkout(t, 3);
  const ok = step(t, NAME, { dir: repo.dir, env: limits, rules: [prSize(3, 60, 40)] });
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  // Four files, all in the checkout: only the file limit refuses it.
  const four = checkout(t, 4);
  const files = step(t, NAME, { dir: four.dir, env: limits, rules: [prSize(4, 10, 0)] });
  assert.equal(files.status, 1);
  assert.match(
    files.stdout,
    /::error::4 files and 10 changed lines exceed what this repository reviews \(3 files, 100 lines;/,
  );
  const lines = step(t, NAME, { dir: repo.dir, env: limits, rules: [prSize(3, 60, 41)] });
  assert.equal(lines.status, 1);
  assert.match(lines.stdout, /::error::3 files and 101 changed lines exceed/);
  oneError(lines.stdout);
  // GitHub reports three files; the checkout shows two of them.
  const short = checkout(t, 2);
  const missing = step(t, NAME, { dir: short.dir, env: limits, rules: [prSize(3, 3, 0)] });
  assert.equal(missing.status, 1);
  assert.match(
    missing.stdout,
    /::error::the checkout shows\s+2 changed files but the pull request reports 3; the review would be incomplete/,
  );
});

// ---------- the report check ----------

const MARKER = "<!-- pr-review run 1001.1 -->";
const reviewed = (over = {}) => {
  const lines = {
    closes: "Closes reviewed: #12",
    base: `Base reviewed: main at ${BASE_SHA}`,
    title: "Title reviewed: fix: page the listing",
    head: `Head reviewed: ${HEAD}`,
    ...over,
  };
  return Object.values(lines).filter((l) => l !== null);
};
const report = (lines, marker = MARKER) =>
  ["## Review R1: No blocking findings", "", "Body.", "", ...lines, "", marker].join("\n");
const bot = (id, body) => ({ id, user: { login: "github-actions[bot]" }, body });
// Anyone who can comment can paste this run's marker.
const human = (id, body) => ({ id, user: { login: "mallory" }, body });
const PULL = {
  title: "fix: page the listing",
  body: "Closes #12",
  base: { ref: "main", sha: BASE_SHA },
  head: { sha: HEAD },
};

// The report check, run with the stub gh. state is the server's state file
// as the run left it (none: a server that keeps none, or a run that never
// reached one); script defaults to the workflow's step.
function reportCheck(t, comments, pull = PULL, rules = [], { state, script, env = {} } = {}) {
  // The installed server writes the run marker, so a report without this
  // run's marker is no report.
  script = (script ?? stepScript(FILE, "Fail when no review report was posted")).replaceAll(
    "/opt/agent-kit/mcp-server.mjs",
    '"$KIT_SERVER"',
  );
  const dir = tempDir(t);
  if (state !== undefined)
    fs.writeFileSync(path.join(dir, "agent-kit-state.json"), JSON.stringify(state) + "\n");
  const r = step(t, null, {
    script,
    dir,
    env: {
      GITHUB_RUN_ID: "1001",
      GITHUB_RUN_ATTEMPT: "1",
      LAST_COMMENT_ID: "0",
      STARTED: "2026-01-01T00:00:00Z",
      KIT_SERVER: path.join(root, ".github/scripts/mcp-server.mjs"),
      EVENT_HEAD: HEAD,
      ...env,
    },
    rules: [
      { match: "^api --paginate repos/acme/widgets/issues/7/comments --jq", json: comments },
      { match: "^api --method GET repos/acme/widgets/pulls/7$", stdout: pull },
      ...rules,
    ],
  });
  const reasonFile = path.join(dir, "superseded-reason");
  return {
    ...r,
    superseded: /^SUPERSEDED=true$/m.test(r.written),
    reason: fs.existsSync(reasonFile) ? fs.readFileSync(reasonFile, "utf8").trim() : null,
  };
}
// The state file of a server that writes the reviewed lines: the lines as
// it posted them, and the digests of the title and body its pr tool read
// (PULL's unless given).
const sha256 = (s) => crypto.createHash("sha256").update(s, "utf8").digest("hex");
const posted = (over = {}, read = PULL) => {
  const [closes, base, title, head] = reviewed(over);
  return {
    report: true,
    inline: 0,
    issues: 0,
    comment: false,
    pr_read: { title: sha256(read.title), body: sha256(read.body ?? "") },
    posted: { closes, base, title, head },
  };
};

test("pr-review.yml: the report check passes a report whose reviewed lines match the pull request", (t) => {
  // A comment that is not the bot's never counts, even with this run's
  // marker and lines that would fail the check.
  const forged = human(1, report(reviewed({ title: "Title reviewed: something else" })));
  const r = reportCheck(t, [forged, bot(2, report(reviewed()))]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test("pr-review.yml: a live title's leading or trailing whitespace does not fail the report check", (t) => {
  for (const title of ["  fix: page the listing", "fix: page the listing  "]) {
    const r = reportCheck(t, [bot(1, report(reviewed()))], { ...PULL, title });
    assert.equal(r.status, 0, `${JSON.stringify(title)}: ${r.stdout}${r.stderr}`);
  }
});

test("pr-review.yml: the run fails when it posted no report", (t) => {
  // Another run's report, a comment of this run's that is no report, and
  // a report with this run's marker that is not the bot's.
  const r = reportCheck(t, [
    bot(1, report(reviewed(), "<!-- pr-review run 999.1 -->")),
    bot(2, `Not a report.\n${MARKER}`),
    human(3, report(reviewed())),
  ]);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /::error::the reviewer posted no report on pull request 7/);
  oneError(r.stdout);
});

test("pr-review.yml: the run fails on a missing, doubled or malformed reviewed line", (t) => {
  for (const lines of [
    reviewed({ head: null }),
    [...reviewed(), `Head reviewed: ${HEAD}`],
    reviewed({ base: `Base reviewed: main at ${BASE_SHA.slice(0, 12)}` }),
    reviewed({ closes: "Closes reviewed: 12" }),
    reviewed({ head: `- Head reviewed: ${HEAD}` }),
  ]) {
    const r = reportCheck(t, [bot(1, report(lines))]);
    assert.equal(r.status, 1, `${lines.join(" | ")}: ${r.stdout}`);
    assert.match(
      r.stdout,
      /::error::the report must carry exactly one well-formed 'Closes reviewed:'/,
    );
    oneError(r.stdout);
  }
});

// A server from before #132 leaves the model's lines and no record of them
// in its state file: lines that do not describe the pull request fail the
// run, as they always did, since they may be the model's mistake.
test("pr-review.yml: the run fails when the model's reviewed lines do not describe the pull request", (t) => {
  for (const [over, what, pull = PULL] of [
    [
      { title: "Title reviewed: fix: something else" },
      /title \[fix: something else\] vs \[fix: page the listing\]/,
    ],
    // The head the run reviewed, but the pull request's head moved since.
    [{}, /head \[a{40}\] vs \[c{40}\]/, { ...PULL, head: { sha: "c".repeat(40) } }],
    [{ closes: "Closes reviewed: none" }, /closes \[\] vs \[#12 \]/],
    [{ closes: "Closes reviewed: #12, #13" }, /closes \[#12 #13 \] vs \[#12 \]/],
    [
      { base: `Base reviewed: develop at ${BASE_SHA}` },
      /base \[develop at b{40}\] vs \[main at b{40}\]/,
    ],
  ]) {
    const r = reportCheck(t, [bot(1, report(reviewed(over)))], pull);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /::error::the report's reviewed lines do not describe the pull request/);
    assert.match(r.stdout, what);
    assert.equal(r.superseded, false);
  }
  // This repository's own name on a closing reference is the same issue.
  const named = reportCheck(t, [
    bot(1, report(reviewed({ closes: "Closes reviewed: acme/widgets#12" }))),
  ]);
  assert.equal(named.status, 0, named.stdout + named.stderr);
});

test("pr-review.yml: a base commit that moved is accepted only when the merge base did not", (t) => {
  // The report names the commit the review diffed against; the base branch
  // has since moved to BASE_SHA. Only a move that leaves the merge base
  // with the head where it was keeps the reviewed diff the pull request's.
  const reviewedBase = "d".repeat(40);
  const compare = (mbReviewed, mbNow) => [
    {
      match: `^api --method GET repos/acme/widgets/compare/${reviewedBase}\\.\\.\\.${HEAD} `,
      stdout: `${mbReviewed}\n`,
    },
    {
      match: `^api --method GET repos/acme/widgets/compare/${BASE_SHA}\\.\\.\\.${HEAD} `,
      stdout: `${mbNow}\n`,
    },
  ];
  const lines = reviewed({ base: `Base reviewed: main at ${reviewedBase}` });
  const kept = reportCheck(t, [bot(1, report(lines))], PULL, compare("e".repeat(40), "e".repeat(40)));
  assert.equal(kept.status, 0, kept.stdout + kept.stderr);
  const moved = reportCheck(t, [bot(1, report(lines))], PULL, compare("e".repeat(40), "f".repeat(40)));
  assert.equal(moved.status, 1, moved.stdout + moved.stderr);
  assert.match(moved.stdout, /base \[main at d{40}\] vs \[main at b{40}\]/);
  // Lines the server wrote: the same rule decides, and a moved merge base
  // supersedes the run instead of failing it.
  const keptServer = reportCheck(t, [bot(1, report(lines))], PULL, compare("e".repeat(40), "e".repeat(40)), {
    state: posted({ base: `Base reviewed: main at ${reviewedBase}` }),
  });
  assert.equal(keptServer.status, 0, keptServer.stdout + keptServer.stderr);
  assert.equal(keptServer.superseded, false);
  const movedServer = reportCheck(t, [bot(1, report(lines))], PULL, compare("e".repeat(40), "f".repeat(40)), {
    state: posted({ base: `Base reviewed: main at ${reviewedBase}` }),
  });
  assert.equal(movedServer.status, 0, movedServer.stdout + movedServer.stderr);
  assert.equal(movedServer.reason, "the pull request's base changed after the report was posted");
});

test("pr-review.yml: a merge base that cannot be looked up fails the run, and never supersedes it", (t) => {
  const reviewedBase = "d".repeat(40);
  const lines = reviewed({ base: `Base reviewed: main at ${reviewedBase}` });
  const lookup = (reviewedAnswer, nowAnswer) => [
    { match: `^api --method GET repos/acme/widgets/compare/${reviewedBase}\\.\\.\\.${HEAD} `, ...reviewedAnswer },
    { match: `^api --method GET repos/acme/widgets/compare/${BASE_SHA}\\.\\.\\.${HEAD} `, ...nowAnswer },
  ];
  const ok = { stdout: `${"e".repeat(40)}\n` };
  const failed = { status: 1, stderr: "HTTP 404: Not Found\n" };
  for (const [name, rules] of [
    ["the reviewed base's lookup failed", lookup(failed, ok)],
    ["the pull request's base's lookup failed", lookup(ok, failed)],
    ["both failed", lookup(failed, failed)],
    ["one answered no commit", lookup({ stdout: "null\n" }, ok)],
  ])
    for (const state of [posted({ base: `Base reviewed: main at ${reviewedBase}` }), undefined]) {
      const r = reportCheck(t, [bot(1, report(lines))], PULL, rules, { state });
      const where = `${name}, ${state ? "server lines" : "legacy"}`;
      assert.equal(r.status, 1, `${where}: ${r.stdout}${r.stderr}`);
      assert.match(
        r.stdout,
        /::error::the merge base of a{40} with the reviewed base d{40} or with the pull request's base b{40} could not be looked up/,
        where,
      );
      oneError(r.stdout);
      assert.equal(r.superseded, false, where);
    }
});

// The server's digests of the title and body its lines came from: when the
// pull request's are still those, a line that differs from this check's
// reading is the two parsers disagreeing, not a change, and fails the run.
test("pr-review.yml: lines that differ from a title and body the server read unchanged fail as a parser disagreement", (t) => {
  // Bodies whose bytes a shell would change on the way to a digest: a
  // trailing newline, CRLF, characters beyond ASCII.
  const bodies = ["Closes #12", "Closes #12\n\n", "Closes #12\r\nna\u00efve \u2013 ok\u3000\n"];
  for (const body of bodies) {
    const pull = { ...PULL, body };
    for (const [what, over] of [
      ["closes", { closes: "Closes reviewed: #12, #99" }],
      ["title", { title: "Title reviewed: fix: page the listing again" }],
    ]) {
      const r = reportCheck(t, [bot(1, report(reviewed(over)))], pull, [], { state: posted(over, pull) });
      const where = `${what}: ${JSON.stringify(body)}`;
      assert.equal(r.status, 1, `${where}: ${r.stdout}${r.stderr}`);
      assert.match(r.stdout, /::error::parser disagreement: the pull request's title and body are the ones the server read/, where);
      oneError(r.stdout);
      assert.equal(r.superseded, false, where);
      // The same lines, after the body or the title changed since the
      // server read them: a change it can show, so the run is superseded.
      for (const read of [{ ...pull, body: `${body} edited` }, { ...pull, title: "fix: an older title" }]) {
        const changed = reportCheck(t, [bot(1, report(reviewed(over)))], pull, [], { state: posted(over, read) });
        assert.equal(changed.status, 0, `${where}: ${changed.stdout}${changed.stderr}`);
        assert.ok(changed.superseded, where);
      }
    }
  }
});

// ---------- the server-written lines and a superseded run (#132) ----------

test("pr-review.yml: the head line must be the head this run reviewed, whoever wrote it", (t) => {
  const other = `Head reviewed: ${"c".repeat(40)}`;
  for (const state of [undefined, posted({ head: other })]) {
    const r = reportCheck(t, [bot(1, report(reviewed({ head: other })))], { ...PULL, head: { sha: "c".repeat(40) } }, [], { state });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /::error::the report's Head reviewed line names c{40}, but this run reviewed a{40}/);
    oneError(r.stdout);
  }
  // A dispatch's head is the one its checkout step wrote to HEAD_SHA.
  const dispatched = reportCheck(t, [bot(1, report(reviewed()))], PULL, [], {
    env: { EVENT_HEAD: "", HEAD_SHA: HEAD },
  });
  assert.equal(dispatched.status, 0, dispatched.stdout + dispatched.stderr);
});

test("pr-review.yml: a report the server wrote must carry exactly the lines it wrote", (t) => {
  const ok = reportCheck(t, [bot(1, report(reviewed()))], PULL, [], { state: posted() });
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.equal(ok.superseded, false);
  assert.equal(ok.written, "");
  for (const [name, state, lines] of [
    ["another title than the server's", posted({ title: "Title reviewed: fix: page it" }), reviewed()],
    ["a second, malformed head line", posted(), [...reviewed(), "Head reviewed: abc"]],
  ]) {
    const r = reportCheck(t, [bot(1, report(lines))], PULL, [], { state });
    assert.equal(r.status, 1, `${name}: ${r.stdout}`);
    assert.match(r.stdout, /::error::the report's '(Title|Head) reviewed:' line is not the one the server wrote/, name);
    oneError(r.stdout);
    assert.equal(r.superseded, false, name);
  }
});

test("pr-review.yml: a title, closing reference, base or head that changed after the server's report supersedes the run", (t) => {
  const moved = "c".repeat(40);
  for (const [what, pull, rules = []] of [
    ["title", { ...PULL, title: "fix: page the listing faster" }],
    ["closing references", { ...PULL, body: "Closes #12\n\nFixes #13" }],
    ["base", { ...PULL, base: { ref: "develop", sha: BASE_SHA } }],
    ["head", { ...PULL, head: { sha: moved } }, [
      { match: `^api --method GET repos/acme/widgets/compare/`, stdout: "x\n" },
    ]],
  ]) {
    const r = reportCheck(t, [bot(1, report(reviewed()))], pull, rules, { state: posted() });
    assert.equal(r.status, 0, `${what}: ${r.stdout}${r.stderr}`);
    assert.doesNotMatch(r.stdout, /::error::/, what);
    assert.ok(r.superseded, `${what}: ${r.written}`);
    assert.equal(r.reason, `the pull request's ${what} changed after the report was posted`);
    // The live pull request is still what the lines are compared with: the
    // same report from a server that wrote no record fails the run.
    const legacy = reportCheck(t, [bot(1, report(reviewed()))], pull, rules);
    assert.equal(legacy.status, 1, `${what}: ${legacy.stdout}`);
    assert.equal(legacy.superseded, false, what);
  }
});

test("pr-review.yml: a run whose report the server refused as stale ends superseded; one that posted none otherwise fails", (t) => {
  const stale = `the pull request's head moved to ${"c".repeat(40)} after this run checked out ${HEAD}; nothing posted, the new head needs its own run`;
  const none = [bot(1, report(reviewed(), "<!-- pr-review run 999.1 -->"))];
  const r = reportCheck(t, none, PULL, [], { state: { report: false, inline: 0, issues: 0, comment: false, stale } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(r.superseded, r.written);
  assert.equal(r.reason, `the server refused the report because the pull request changed during the review: ${stale}`);
  for (const [name, state] of [
    ["no state file", undefined],
    ["a state file with no refusal", { report: false, inline: 2, issues: 0, comment: false }],
    ["an empty refusal", { report: false, stale: "" }],
  ]) {
    const failed = reportCheck(t, none, PULL, [], { state });
    assert.equal(failed.status, 1, `${name}: ${failed.stdout}`);
    assert.match(failed.stdout, /::error::the reviewer posted no report on pull request 7/, name);
    assert.equal(failed.superseded, false, name);
  }
});

// ---------- the verdict check ----------

// Each comment is a body the bot posted, or { login, body } for one by
// someone else; the step's own filter picks the bot's reports.
function verdict(t, comments, { superseded } = {}) {
  const dir = tempDir(t);
  if (superseded !== undefined) fs.writeFileSync(path.join(dir, "superseded-reason"), `${superseded}\n`);
  const r = step(t, "Record the verdict as a check run", {
    dir,
    env: {
      GITHUB_RUN_ID: "1001",
      GITHUB_RUN_ATTEMPT: "1",
      GITHUB_SERVER_URL: "https://github.com",
      VERDICT_CHECK_ID: "55",
      EVENT_HEAD: HEAD,
      ...(superseded !== undefined ? { SUPERSEDED: "true" } : {}),
    },
    rules: [
      {
        match: "^api --paginate repos/acme/widgets/issues/7/comments --jq",
        json: comments.map((c, i) => ({
          id: i + 1,
          html_url: `https://github.com/acme/widgets/pull/7#c${i + 1}`,
          user: { login: typeof c === "string" ? "github-actions[bot]" : c.login },
          body: typeof c === "string" ? c : c.body,
        })),
      },
      { match: "^api -X PATCH repos/acme/widgets/check-runs/55 ", stdout: "recorded\n" },
    ],
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const patch = r.calls.find((c) => c.args.includes("PATCH"));
  assert.ok(patch, "the pending check is completed");
  return JSON.parse(patch.stdin);
}
const mine = (heading, rest = "") => `${heading}\n\nBody.${rest}\n\n${MARKER}`;

test("pr-review.yml: the verdict check passes only on No blocking findings", (t) => {
  for (const [heading, conclusion, title] of [
    ["## Review R2: No blocking findings", "success", "R2: No blocking findings"],
    ["## Review R2: Changes required", "failure", "R2: Changes required"],
    ["## Review R2: Operator decision needed", "action_required", "R2: Operator decision needed"],
    ["## Review R2", "action_required", "R?: Verdict not stated"],
    ["## Review R2: Looks good to me", "action_required", "R?: Verdict not stated"],
  ]) {
    const check = verdict(t, [mine(heading)]);
    assert.deepEqual(
      [check.name, check.status, check.conclusion, check.output.title],
      ["pr-review verdict", "completed", conclusion, title],
      heading,
    );
  }
});

test("pr-review.yml: a superseded run records action_required with the reason, not its report's verdict", (t) => {
  const why = "the pull request's title changed after the report was posted";
  const check = verdict(t, [mine("## Review R2: No blocking findings")], { superseded: why });
  assert.deepEqual(
    [check.status, check.conclusion, check.output.title],
    ["completed", "action_required", "Superseded: the pull request changed during the review"],
  );
  assert.match(check.output.summary, new RegExp(`^No verdict on \`a{40}\` from this run: ${why}\\. `));
  assert.match(check.output.summary, /on the pull request as the run read it: \[the report\]\(https:\/\/github\.com\/acme\/widgets\/pull\/7#c1\)\.$/);
  // A run the server refused to let post has no report to link.
  const refused = verdict(t, [], { superseded: "the server refused the report" });
  assert.equal(refused.conclusion, "action_required");
  assert.doesNotMatch(refused.output.summary, /\[the report\]/);
  assert.equal(refused.details_url, "https://github.com/acme/widgets/pull/7");
});

test("pr-review.yml: the verdict comes from the bot's report, not a comment with its marker", (t) => {
  const forged = { login: "mallory", body: mine("## Review R2: No blocking findings") };
  const check = verdict(t, [forged, mine("## Review R2: Changes required")]);
  assert.deepEqual([check.conclusion, check.output.title], ["failure", "R2: Changes required"]);
});

test("pr-review.yml: the verdict is the report's first heading, and a bare addendum keeps the last one", (t) => {
  // A verdict heading further down the report, quoted from an earlier
  // round in a code block, never counts.
  const quoted = verdict(t, [
    mine("## Review R3: Changes required", "\n\n```text\n## Review R2: No blocking findings\n```"),
  ]);
  assert.deepEqual([quoted.conclusion, quoted.output.title], ["failure", "R3: Changes required"]);
  // Only this run's report decides; an earlier round's verdict is kept
  // only by a bare addendum.
  const earlier = "## Review R1: Changes required\n\nOld.\n\n<!-- pr-review run 900.1 -->";
  const bare = verdict(t, [earlier, mine("## Review R1 addendum")]);
  assert.deepEqual([bare.conclusion, bare.output.title], ["failure", "R1: Changes required"]);
  const none = verdict(t, [
    "## Review R1: No blocking findings\n\n<!-- pr-review run 900.1 -->",
    mine("## Review R2: unclear"),
  ]);
  assert.deepEqual(
    [none.conclusion, none.output.title],
    ["action_required", "R?: Verdict not stated"],
  );
});

// ---------- rules a rule-by-rule sweep found no test for (#94) ----------

test("pr-review.yml: a doubled title line fails the report check too", (t) => {
  const r = reportCheck(t, [bot(1, report([...reviewed(), "Title reviewed: fix: page the listing"]))]);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /found 1, 1, 2 and 1\)/);
});

test("pr-review.yml: an unmoved base is compared without asking for merge bases", (t) => {
  const r = reportCheck(t, [bot(1, report(reviewed()))]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(!r.args.some((a) => a.includes("/compare/")), r.args.join("\n"));
});

// The report check with the base branch's server one that predates the run
// marker (none) or writes only the run id (id).
function legacyCheck(t, server, comments) {
  const dir = tempDir(t);
  const kit = path.join(dir, "mcp-server.mjs");
  fs.writeFileSync(
    kit,
    server === "id" ? "// marks a report <!-- pr-review run ID -->\n" : "// no marker\n",
  );
  const script = stepScript(FILE, "Fail when no review report was posted").replaceAll(
    "/opt/agent-kit/mcp-server.mjs",
    '"$KIT_SERVER"',
  );
  return step(t, null, {
    script,
    env: {
      GITHUB_RUN_ID: "1001",
      GITHUB_RUN_ATTEMPT: "1",
      LAST_COMMENT_ID: "50",
      STARTED: "2026-01-01T00:00:00Z",
      KIT_SERVER: kit,
      EVENT_HEAD: HEAD,
    },
    rules: [
      { match: "^api --paginate repos/acme/widgets/issues/7/comments --jq", json: comments },
      { match: "^api --method GET repos/acme/widgets/pulls/7$", stdout: PULL },
    ],
  });
}
const at = (c, id, created_at = "2026-01-01T00:00:05Z") => ({ ...c, id, created_at });
const WARNED = /::warning::the base branch's server predates the run marker/;

test("pr-review.yml: with a base server that writes no marker, the report is the bot's first one after the start", (t) => {
  const ok = legacyCheck(t, "none", [at(bot(0, report(reviewed(), "")), 51)]);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, WARNED);
  for (const [name, c] of [
    ["a comment from before the review", at(bot(0, report(reviewed(), "")), 50)],
    ["one in the review's first second but older", at(bot(0, report(reviewed(), "")), 51, "2025-12-31T23:59:59Z")],
    ["a person's", at(human(0, report(reviewed(), "")), 51)],
    ["a bot comment that is no report", at(bot(0, "Not a report."), 51)],
  ]) {
    const r = legacyCheck(t, "none", [c]);
    assert.equal(r.status, 1, `${name}: ${r.stdout}`);
    assert.match(r.stdout, /::error::the reviewer posted no report on pull request 7/, name);
    oneError(r.stdout);
    assert.doesNotMatch(r.stdout, WARNED, name);
  }
});

test("pr-review.yml: with a base server that writes the run id alone, the report must carry it", (t) => {
  const ok = legacyCheck(t, "id", [at(bot(0, report(reviewed(), "<!-- pr-review run 1001 -->")), 51)]);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  const other = legacyCheck(t, "id", [at(bot(0, report(reviewed(), "<!-- pr-review run 1000 -->")), 51)]);
  assert.equal(other.status, 1, other.stdout);
});

test("pr-review.yml: a report with this run's marker counts whatever the server, and the current server allows no fallback", (t) => {
  // The marker decides, even for a comment older than the start boundary.
  const marked = legacyCheck(t, "none", [at(bot(0, report(reviewed())), 3)]);
  assert.equal(marked.status, 0, marked.stdout + marked.stderr);
  assert.doesNotMatch(marked.stdout, WARNED);
  // The current server writes the full marker: an id-only one is not this run's report.
  const r = reportCheck(t, [at(bot(0, report(reviewed(), "<!-- pr-review run 1001 -->")), 60)]);
  assert.equal(r.status, 1, r.stdout);
});

test("pr-review.yml: the verdict is this run's report, not a later one or a bot comment that is no report", (t) => {
  const later = "## Review R3: No blocking findings\n\n<!-- pr-review run 1002.1 -->";
  const check = verdict(t, [mine("## Review R2: Changes required"), later]);
  assert.deepEqual([check.conclusion, check.output.title], ["failure", "R2: Changes required"]);
  assert.match(check.output.summary, /See \[the report\]\(https:\/\/github\.com\/acme\/widgets\/pull\/7#c1\)\./);
  const record = verdict(t, [`Security scan record.\n\n${MARKER}`, mine("## Review R2: Changes required")]);
  assert.deepEqual([record.conclusion, record.output.title], ["failure", "R2: Changes required"]);
});

test("pr-review.yml: a bare addendum keeps only a stated verdict, through earlier bare addenda", (t) => {
  const old = (heading, n) => `${heading}\n\nOld.\n\n<!-- pr-review run 90${n}.1 -->`;
  const through = verdict(t, [
    old("## Review R1: Changes required", 1),
    old("## Review R1 addendum", 2),
    mine("## Review R1 addendum"),
  ]);
  assert.deepEqual([through.conclusion, through.output.title], ["failure", "R1: Changes required"]);
  const unstated = verdict(t, [old("## Review R1: unclear", 1), mine("## Review R1 addendum")]);
  assert.deepEqual([unstated.conclusion, unstated.output.title], ["action_required", "R?: Verdict not stated"]);
  const reset = verdict(t, [
    old("## Review R1: No blocking findings", 1),
    old("## Review R2: unclear", 2),
    mine("## Review R2 addendum"),
  ]);
  assert.deepEqual([reset.conclusion, reset.output.title], ["action_required", "R?: Verdict not stated"]);
});

test("pr-review.yml: a verdict with no report of this run links no report", (t) => {
  const check = verdict(t, ["## Review R1: No blocking findings\n\nNo marker."]);
  assert.equal(check.conclusion, "success");
  assert.doesNotMatch(check.output.summary, /See \[the report\]/);
  assert.equal(check.details_url, "https://github.com/acme/widgets/pull/7");
});

// ---------- a target mid-update runs a mixed pair (#132) ----------

const BEFORE_132 = () => fs.readFileSync(path.join(root, "tests/fixtures/report-check-before-132.sh"), "utf8");

// The current server, posting a report for a pull request whose base and
// head are real commits; returns what it posted and its state file.
async function serverReport(t) {
  const repo = gitRepo(t);
  const base = repo.commit("a.txt", "a\n", "base");
  repo.git("checkout", "-q", "-b", "feature");
  const head = repo.commit("b.txt", "b\n", "feature");
  repo.git("update-ref", "refs/remotes/origin/main", base);
  const pull = {
    ...PULL,
    // A mention, which the server quiets in the line it writes and both
    // checks compare without the space.
    title: "fix: page the listing for @dra",
    number: 7,
    state: "open",
    draft: false,
    user: { login: "dev" },
    base: { ref: "main", sha: base },
    head: { sha: head },
  };
  const state = path.join(tempDir(t), "agent-kit-state.json");
  const server = await startServer(t, {
    mode: "review",
    env: { PR: "7", HEAD_SHA: head, BASE: "main", GITHUB_WORKSPACE: repo.dir, STATE_FILE: state },
    rules: [
      { match: "^api --method GET repos/acme/widgets/pulls/7$", stdout: pull },
      { match: "^api -X POST ", stdout: "https://github.com/acme/widgets/pull/7#c1" },
    ],
  });
  assert.equal((await server.call("pr")).isError, false);
  const r = await server.call("post_report", { body: "## Review R1: No blocking findings\n\nBody." });
  assert.equal(r.isError, false, r.text);
  const body = ghCalls(server).find((c) => c.args.includes("POST")).stdin;
  return { pull, head, body, state: JSON.parse(fs.readFileSync(state, "utf8")) };
}

test("pr-review.yml: the current server's report passes the current check and the one from before #132", async (t) => {
  const { pull, head, body, state } = await serverReport(t);
  const comments = [bot(1, body)];
  const env = { EVENT_HEAD: head };
  const current = reportCheck(t, comments, pull, [], { state, env });
  assert.equal(current.status, 0, current.stdout + current.stderr);
  assert.equal(current.superseded, false);
  const before = reportCheck(t, comments, pull, [], { state, env, script: BEFORE_132() });
  assert.equal(before.status, 0, before.stdout + before.stderr);
  // The check from before #132 compares the lines with the live pull
  // request too, so a change after the post fails it there, as it did.
  const changed = { ...pull, title: "fix: another title" };
  const old = reportCheck(t, comments, changed, [], { state, env, script: BEFORE_132() });
  assert.equal(old.status, 1, old.stdout);
  const now = reportCheck(t, comments, changed, [], { state, env });
  assert.equal(now.status, 0, now.stdout + now.stderr);
  assert.ok(now.superseded);
});

test("pr-review.yml: a report from a base-branch server from before #132 passes the current check", (t) => {
  // That server posts the model's own four lines and the run marker, and
  // keeps no record of the lines in its state file.
  const state = { report: true, inline: 0, issues: 0, comment: false };
  const r = reportCheck(t, [bot(1, report(reviewed()))], PULL, [], { state });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.superseded, false);
});
