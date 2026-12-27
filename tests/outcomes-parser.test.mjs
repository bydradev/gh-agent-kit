// The outcome scripts' parsers (scripts/outcomes-report.mjs): a finding is
// counted in each form reviewers write it, once, and only as this report's
// new finding; earlier findings and other reviewers' findings are not.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  closingRefs,
  entryStatus,
  isEarlierTitle,
  isFindingsTitle,
  parseEntry,
  parseReport,
  parseScanRecord,
  triageKind,
} from "../scripts/outcomes-report.mjs";

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "outcomes");
const fixture = (name) => fs.readFileSync(path.join(dir, name), "utf8");
const ids = (r) => r.findings.map((f) => `${f.id} ${f.severity}`).sort();

test("a finding written as a list item counts", () => {
  const r = parseReport(fixture("list-form.md"));
  assert.equal(r.round, 1);
  assert.equal(r.addendum, false);
  assert.equal(r.verdict, "Changes required");
  assert.equal(r.runner, "Claude Code");
  assert.equal(r.headReviewed, "a".repeat(40));
  assert.deepEqual(ids(r), ["R1-01 P1", "R1-02 P2"]);
  assert.deepEqual(r.earlier, []);
});

test("a finding written as a table row counts", () => {
  const r = parseReport(fixture("table-form.md"));
  assert.equal(r.runner, "OpenCode");
  assert.deepEqual(ids(r), ["R1-01 P1", "R1-02 P2", "R1-03 P3"]);
  assert.ok(r.findings.every((f) => f.forms.join() === "table"));
});

test("a finding written as a heading counts", () => {
  const r = parseReport(fixture("heading-form.md"));
  assert.equal(r.verdict, "No blocking findings");
  assert.deepEqual(ids(r), ["R1-01 P3", "R1-02 P2"]);
  assert.ok(r.findings.every((f) => f.forms.join() === "heading"));
});

test("earlier findings are statuses, not new findings", () => {
  const r = parseReport(fixture("earlier-findings.md"));
  assert.equal(r.round, 2);
  assert.deepEqual(ids(r), ["R2-01 P2"]);
  assert.deepEqual(
    r.earlier.map((e) => `${e.id} ${e.severity} ${e.status}`),
    ["R1-01 P1 Fixed", "R1-02 P2 Partly fixed", "R1-03 P3 Withdrawn", "R1-04 P3 Declined"],
  );
});

test("another reviewer's finding is not counted", () => {
  const r = parseReport(fixture("other-reviewer.md"));
  // Codex's R1-06 and R1-07, named in bold after a word on this reviewer's
  // own lines, are references.
  assert.deepEqual(ids(r), ["R1-01 P2", "R1-02 P3", "R1-03 P3"]);
  assert.deepEqual(r.earlier, []);
  // Codex's IDs, and the mentions after this reviewer's entries, are not
  // entries this parser failed to read.
  assert.deepEqual(r.unreadIds, []);
});

test("an ID counts as not read only where an entry would start", () => {
  const r = parseReport(
    "## Review R1: Changes required\n\n### Findings\n\n- **R1-01 P2 A** · same cause as R1-08 and Codex R1-09\n- Codex R1-10 P1 Reliability: restated.\nSee R1-11 for the history.\n**R1-02 P2 Bold paragraph**: not a list item.\n- R1-03 without a severity\n| R1-04 P2 x | y |\n#### R1-05 no severity either\n",
  );
  assert.deepEqual(ids(r), ["R1-01 P2"]);
  assert.deepEqual(r.unreadIds.sort(), ["R1-02", "R1-03", "R1-04", "R1-05"]);
});

test("a second finding on a line follows a semicolon, and a finding's severity is its own entry's", () => {
  const r = parseReport(
    "## Review R1: Changes required\n\n### Findings\n\n- **R1-01 P2 Docs** · see **R1-02 P1** below\n- **R1-02 P3 Tests** · x\n- **R1-03 P2 A** · x; **R1-04 P1 B** · y\n- **R1-04 P3 B** · its own entry\n- **R1-05 P2 C** · x; duplicates Codex **R1-06 P1 D**\n",
  );
  assert.deepEqual(ids(r), ["R1-01 P2", "R1-02 P3", "R1-03 P2", "R1-04 P3", "R1-05 P2"]);
});

test("a report mixing the forms counts each finding once, and only this round's", () => {
  const r = parseReport(fixture("mixed-form.md"));
  assert.equal(r.round, 3);
  // R3-01 and R3-02 are both a table row and a heading; R3-03 a list item.
  // R1-02 restated under Findings is not new in R3; R3-09 sits in a code
  // block; the AC and Limits lines name IDs but are not findings.
  assert.deepEqual(ids(r), ["R3-01 P1", "R3-02 P2", "R3-03 P3"]);
  assert.deepEqual(r.findings.find((f) => f.id === "R3-01").forms.sort(), ["heading", "table"]);
  assert.deepEqual(
    r.earlier.map((e) => `${e.id} ${e.status}`),
    ["R1-02 Open", "R2-01 Superseded"],
  );
});

test("all six fixtures together give the expected total (the list-only parser's undercount)", () => {
  const files = [
    "list-form.md",
    "table-form.md",
    "heading-form.md",
    "earlier-findings.md",
    "other-reviewer.md",
    "mixed-form.md",
  ];
  const total = files.reduce((a, f) => a + parseReport(fixture(f)).findings.length, 0);
  assert.equal(total, 2 + 3 + 2 + 1 + 3 + 3);
  // A parser that reads list items only finds 2 + 1 + 2 + 1 of them.
  const listOnly = files.reduce(
    (a, f) => a + parseReport(fixture(f)).findings.filter((x) => x.forms.includes("list")).length,
    0,
  );
  assert.equal(listOnly, 6);
});

test("a finding written as a level-3 heading stays in its section", () => {
  const r = parseReport(
    "## Review R1: Changes required\n\n### Findings\n\n### R1-01 P1 Security: x\n\nText.\n\n### R1-02 P3 Docs: y\n\n### Coverage\n\n- R1-03 P2 not a finding here\n",
  );
  assert.deepEqual(ids(r), ["R1-01 P1", "R1-02 P3"]);
});

test("entries outside the Findings section are not findings", () => {
  const r = parseReport(
    "## Review R1: Changes required\n\n### Coverage\n\n- R1-01 P1 x\n\n### Limits\n\n| R1-02 | P2 | y |\n",
  );
  assert.deepEqual(r.findings, []);
});

test("a reviewer named on a bare line, without Reviewer:, is read", () => {
  const r = parseReport("## Review R1: No blocking findings\n\nOpenCode (deepseek-v4.1-flash)\nCloses reviewed: none\n");
  assert.equal(r.runner, "OpenCode");
  assert.equal(parseReport("## Review R1: No blocking findings\n\nNo reviewer here.\n").runner, null);
});

test("OpenAI Responses is read from a Reviewer line or a bare line", () => {
  const identity = "OpenAI Responses (gpt-6.2-sol)";
  for (const line of [`- **Reviewer:** ${identity}`, identity]) {
    const report = parseReport(`## Review R1: No blocking findings\n\n${line}\n`);
    assert.equal(report.reviewer, identity);
    assert.equal(report.runner, "OpenAI Responses");
  }
});

test("an addendum is recognised as one", () => {
  const r = parseReport("## Review R2 addendum: No blocking findings\n\n- **Reviewer:** OpenCode (m)\n\nNo content change since R2.\n");
  assert.equal(r.round, 2);
  assert.equal(r.addendum, true);
  assert.equal(r.verdict, "No blocking findings");
  assert.deepEqual(r.findings, []);
});

test("a body that is not a report is not parsed as one", () => {
  assert.equal(parseReport("## Triage\n\n- R1-01 P1 x"), null);
  assert.equal(parseReport("Some text\n## Reviews\n"), null);
  assert.equal(parseReport(""), null);
});

test("entries: emphasis and separators, and what is not an entry", () => {
  assert.equal(parseEntry("- **R1-02 P1 Security** · x").id, "R1-02");
  assert.equal(parseEntry("* R12-3 P0: x").id, "R12-03");
  assert.equal(parseEntry("| **R1-01** | **P2** | x |").severity, "P2");
  assert.equal(parseEntry("### R2-01 P3 Docs: x").form, "heading");
  assert.equal(parseEntry("- R1-Q1: a question"), null);
  assert.equal(parseEntry("- AC1 Met, except R1-01 (P3)"), null);
  assert.equal(parseEntry("| Codex R1-03 | P1 | x |"), null);
  assert.equal(parseEntry("R1-01 P1 at the start of a sentence"), null);
});

const status = (line) => entryStatus(parseEntry(line));

test("statuses are read where the template puts them, not from the title", () => {
  assert.equal(status("| R1-01 | P2 | Partly fixed | x |"), "Partly fixed");
  assert.equal(status("- **R1-01 P1 Fixed** · Verified at `abc1234`."), "Fixed");
  assert.equal(status("| R1-01 | P3 | accepted | link |"), "Accepted");
  assert.equal(status("| R1-01 | P3 | Pending | x |"), null);
  assert.equal(status("#### R1-04 P3 Declined"), "Declined");
  // The title holds a status word; the status follows it.
  assert.equal(status("- **R1-01 P1 Access control: membership check fails open** · Fixed"), "Fixed");
  assert.equal(status("| R1-01 | P1 | Security: open redirect | Fixed |"), "Fixed");
  assert.equal(status("- **R1-01 P1 Open redirect: the target is not re-validated** · Withdrawn: the guard holds"), "Withdrawn");
  // "Not fixed" is Open, never Fixed.
  assert.equal(status("- **R1-01 P1 Reliability** · Not fixed: the trigger remains"), "Open");
  assert.equal(status("| R1-01 | P1 | Not fixed | the trigger remains |"), "Open");
  // After the area, inside the bold, or with a note on where it was fixed.
  assert.equal(status("- **R1-01 P2 Docs Fixed** · `docs/setup.md:12` now names the flag."), "Fixed");
  assert.equal(status("- **R2-01 P3 Docs: Open.** The body still names the old flag."), "Open");
  assert.equal(status("- **R2-01 P3 Tests: Partly fixed, as R4.** One case is still missing."), "Partly fixed");
  assert.equal(status("- **R3-01 P3 Fixed in `abc1234`.** The test now covers it."), "Fixed");
  assert.equal(status("| R1-02 | P2 | Fixed (as R2) | `abc1234` |"), "Fixed");
  assert.equal(status("| R1-01 | P2 | Fixed as R2 | `abc1234` |"), "Fixed");
  assert.equal(status("- **R1-01 P2 Docs** · Fixed at `abc1234`. The page now says so."), "Fixed");
  assert.equal(status("- **R2-01 P1 Fixed for both paths** · `abc1234` adds the check."), "Fixed");
  assert.equal(status("#### R1-05 P2 Docs: Withdrawn"), "Withdrawn");
  // A title that starts or ends with a status word in another sense.
  assert.equal(status("- **R1-01 P1 Security: Open redirect on login** · the guard is missing"), null);
  assert.equal(status("- **R1-01 P1 Reliability: the retry leaves the socket open** · see below"), null);
  // After the area or a separator, a status is capitalised as the template
  // writes it; a lowercase word is the finding's own text.
  assert.equal(status("- **R1-01 P2 Access: open for any user** · the check is missing"), null);
  assert.equal(status("- **R1-01 P2 Access** · open for any user, as before"), null);
  // No status anywhere it belongs.
  assert.equal(status("- **R1-01 P1 Reliability** · the fix is still open upstream"), null);
});

test("a title that opens with a status word yields to the status after it", () => {
  // The status fills a later segment, cell or the heading's last part.
  assert.equal(status("- **R1-03 P2 Open in a new tab leaks the referrer** · Fixed"), "Fixed");
  assert.equal(status("- **R1-03 P2 Security: Open in a new tab leaks the referrer** · Fixed"), "Fixed");
  assert.equal(status("| R1-03 | P2 | Open in a new tab leaks the referrer | Fixed |"), "Fixed");
  assert.equal(status("#### R1-03 P2 Open in a new tab leaks the referrer · Fixed"), "Fixed");
  assert.equal(status("- **R1-04 P1 Accepted as valid without a signature check** · Fixed"), "Fixed");
  // A note word after a lowercase status word is still the title's.
  assert.equal(status("- **R1-05 P2 open at startup drops the queue** · Fixed"), "Fixed");
  assert.equal(status("- **R1-05 P2 open at startup drops the queue**"), null);
  assert.equal(status("- **R1-01 P2 open for any user** · `lib/a.ts:3`"), null);
  // A status word at the end of the title yields to the one after it.
  assert.equal(status("- **R1-06 P3 Docs: Flag Still Marked Open** · Fixed"), "Fixed");
  // The first segment after a separator, opened by a status with a note.
  assert.equal(status("- **R1-07 P2 Open in a new tab** · Fixed in `abc1234` · Open question: none"), "Fixed");
  // Straight after the severity, any case, ended by punctuation.
  assert.equal(status("- **R1-08 P1 fixed:** the check now runs first"), "Fixed");
  // A heading's status at the end of its text, before a separator.
  assert.equal(status("#### R1-09 P2 Docs Fixed · see `abc1234`"), "Fixed");
  // A later segment opened by a status with a note.
  assert.equal(status("- **R1-10 P2 Docs** · `docs/a.md:3` · Fixed in `abc1234`"), "Fixed");
});

test("a status with a note on who decided, or a leading Still, is read", () => {
  assert.equal(status("- **R1-07 P3** Superseded by R2-01"), "Superseded");
  assert.equal(status("- R1-07 P3 Superseded by R2-01"), "Superseded");
  assert.equal(status("- **R1-08 P2 Retry loop** · Accepted by the operator"), "Accepted");
  assert.equal(status("- **R1-09 P2** Declined by the author"), "Declined");
  assert.equal(status("- **R1-10 P3 Stale link** · Still open."), "Open");
  assert.equal(status("| R1-10 | P3 | Stale link | Still open |"), "Open");
  // "by" after a lowercase word is the title's.
  assert.equal(status("- **R1-11 P2 accepted by any caller** · `lib/a.ts:3`"), null);
});

test("a report's heading is its first line starting ## Review R, and a bare addendum counts", () => {
  const above = parseReport("<!-- marker -->\n## Review R1: Changes required\n\n### Findings\n\n- **R1-01 P2 X** · y\n");
  assert.equal(above.round, 1);
  assert.deepEqual(ids(above), ["R1-01 P2"]);
  const bare = parseReport("## Review R3 addendum\n\n- **Reviewer:** OpenCode (m)\n");
  assert.equal(bare.addendum, true);
  assert.equal(bare.round, 3);
  assert.equal(bare.verdict, null);
  // A quoted heading further down does not make a report of a line that
  // only mentions one.
  assert.equal(parseReport("Text about `## Review R1` in code"), null);
});

test("a fence closes only on a fence as long as the one that opened it", () => {
  const r = parseReport(
    "## Review R1: Changes required\n\n### Findings\n\n````markdown\n```\n- **R1-09 P0 Phantom** · inside the fence\n````\n\n- **R1-01 P2 Real** · after the fence\n",
  );
  assert.deepEqual(ids(r), ["R1-01 P2"]);
});

test("a nested list item is not a finding of its own", () => {
  const r = parseReport(
    "## Review R1: Changes required\n\n### Findings\n\n- **R1-01 P2 Real** · y\n  - R1-02 P1 is a sub-bullet of R1-01\n    1. R1-03 P0 deeper still\n",
  );
  assert.deepEqual(ids(r), ["R1-01 P2"]);
});

test("two findings on one line are both counted", () => {
  const r = parseReport("## Review R1: Changes required\n\n### Findings\n\n- **R1-01 P2 A** · x; **R1-02 P3 B** · y\n");
  assert.deepEqual(ids(r), ["R1-01 P2", "R1-02 P3"]);
});

test("a Reviewers line is not the Reviewer line", () => {
  const r = parseReport("## Review R1: No blocking findings\n\nReviewers: Codex and others\n- **Reviewer:** OpenCode (m)\n");
  assert.equal(r.reviewer, "OpenCode (m)");
  assert.equal(parseReport("## Review R1: No blocking findings\n\nReviewers: Codex\n").reviewer, null);
});

test("findings sections: Findings and its blocking forms, not other titles with the word", () => {
  const r = parseReport(
    "## Review R1: Changes required\n\n### Blocking findings\n\n- **R1-01 P1 A** · x\n\n### Non-blocking findings\n\n- **R1-02 P3 B** · y\n\n### Findings filed as issues\n\n- **R1-03 P2 C** · filed\n\n### Other reviewers' findings\n\n| R1-04 | P1 | x |\n",
  );
  assert.deepEqual(ids(r), ["R1-01 P1", "R1-02 P3"]);
});

test("findings titles may end in a colon or a count, or say in this round", () => {
  for (const title of ["Findings:", "Findings (2)", "Findings in this round", "Blocking findings (1):", "findings in this round (3)"]) {
    const r = parseReport(`## Review R2: Changes required\n\n### ${title}\n\n- **R2-01 P2 A** · x\n`);
    assert.deepEqual(ids(r), ["R2-01 P2"], title);
    assert.deepEqual(r.strayIds, [], title);
  }
  for (const title of ["Earlier findings:", "Earlier findings (1)"]) {
    const r = parseReport(`## Review R2: No blocking findings\n\n### ${title}\n\n- **R1-01 P2 A** · Fixed\n`);
    assert.deepEqual(r.earlier, [{ id: "R1-01", severity: "P2", status: "Fixed" }], title);
  }
  assert.equal(isFindingsTitle("Findings (two)"), false);
  assert.equal(isFindingsTitle("Findings in the code"), false);
  assert.equal(isEarlierTitle("Earlier findings filed"), false);
});

test("entries under another title are counted, unless read where they count", () => {
  const r = parseReport(
    "## Review R2: Changes required\n\n- **R2-09 P1 Under the heading** · x\n\n### Summary\n\n| R2-01 | P2 | restated |\n| R2-02 | P3 | only here |\n\n### Findings\n\n- **R2-01 P2 A** · x\n\n### Earlier findings\n\n- **R1-01 P2 B** · Fixed\n\n### Notes\n\n```\n- **R2-08 P0 In a fence** · x\n```\n- R1-01 P2 again · Fixed\n",
  );
  assert.deepEqual(ids(r), ["R2-01 P2"]);
  assert.deepEqual(r.strayIds.sort(), ["R2-02", "R2-09"]);
});

test("the first earlier-findings entry with a status wins over a later one without", () => {
  const r = parseReport(
    "## Review R2: No blocking findings\n\n### Earlier findings\n\n| ID | Severity | Status | Note |\n| --- | --- | --- | --- |\n| R1-01 | P1 | Fixed | verified |\n\n#### R1-01 P1 Access control: membership check\n\nDetail.\n",
  );
  assert.deepEqual(r.earlier, [{ id: "R1-01", severity: "P1", status: "Fixed" }]);
});

test("more table and list forms: severity in a later cell or in the ID's cell, and in parentheses", () => {
  const r = parseReport(
    "## Review R1: Changes required\n\n### Findings\n\n| ID | Area | Severity |\n| --- | --- | --- |\n| R1-01 | Security | P1 |\n| R1-02 P2 | Docs | x |\n\n- **R1-03** (P3) Tests · y\n",
  );
  assert.deepEqual(ids(r), ["R1-01 P1", "R1-02 P2", "R1-03 P3"]);
  assert.deepEqual(r.unreadIds, []);
});

test("finding IDs in a findings section that are not read as entries are counted", () => {
  const r = parseReport(
    "## Review R1: Changes required\n\n### Findings\n\n- **R1-01 P1 A** · x\n\n**R1-02 P2 Bold paragraph**: not a list item.\n\nSee R1-01 again, and R1-Q1.\n\n### Coverage\n\nR1-05 mentioned here is not in a findings section.\n",
  );
  assert.deepEqual(ids(r), ["R1-01 P1"]);
  assert.deepEqual(r.unreadIds, ["R1-02"]);
});

test("scan records: completed, findings, candidates and a run that did not complete", () => {
  const head = "1".repeat(40);
  const base = "2".repeat(40);
  const rec = (outcome, extra = "") =>
    `<!-- security-scan-record -->\n${outcome}\n\nSecurity scan record: scanned head ${head} against main at ${base} on 2026-11-01T00:00:00Z. The security-scan workflow updates this comment after each scan.${extra}`;
  assert.deepEqual(parseScanRecord(rec("### Security scan: completed, no findings")), {
    outcome: "no findings",
    findings: 0,
    candidates: null,
    kept: null,
    scannedHead: head,
  });
  assert.deepEqual(
    parseScanRecord(
      rec(
        "### Security scan: completed, 2 findings",
        "\nThe scan found 5 candidate findings; a separate verification run kept 2.",
      ),
    ),
    { outcome: "findings", findings: 2, candidates: 5, kept: 2, scannedHead: head },
  );
  assert.equal(
    parseScanRecord(rec("### Security scan: completed, 1 finding", "\nThe scan found 1 candidate finding; a separate verification run kept 1.")).findings,
    1,
  );
  const notDone = `<!-- security-scan-record -->\n<!-- scan-not-completed -->\n### Security scan: the latest run did not complete\n\nThe run stopped.\n<!-- /scan-not-completed -->\n${rec("### Security scan: completed, no findings").replace("<!-- security-scan-record -->\n", "")}`;
  const n = parseScanRecord(notDone);
  assert.equal(n.outcome, "not completed");
  assert.equal(n.findings, null);
  assert.equal(n.scannedHead, head);
  assert.equal(parseScanRecord("### Security scan: completed, no findings"), null);
  // The retained record of a completed scan with candidates, under the
  // notice: its candidates are not the latest run's.
  const kept = `<!-- security-scan-record -->\n<!-- scan-not-completed -->\n### Security scan: the latest run did not complete\n\nThe run stopped.\n<!-- /scan-not-completed -->\n${rec(
    "### Security scan: completed, 1 finding",
    "\nThe scan found 5 candidate findings; a separate verification run kept 1.",
  ).replace("<!-- security-scan-record -->\n", "")}`;
  assert.deepEqual(parseScanRecord(kept), { outcome: "not completed", findings: null, candidates: null, kept: null, scannedHead: head });
});

test("a second entry on a line keeps its own text, so its status is read", () => {
  const r = parseReport(
    "## Review R2: No blocking findings\n\n### Earlier findings\n\n- **R1-01 P1 Fixed** · verified; **R1-02 P2 Fixed** · verified\n- **R1-03 P2 Docs** · Open; **R1-04 P3 Tests** · Withdrawn: the case exists\n- **R1-05 P2 Docs** · see notes; **R1-06 P3 Tests** · Fixed\n- **R1-07 P2 A** · Open; **R1-08 P2 B** · see notes; **R1-09 P3 C** · Fixed\n",
  );
  assert.deepEqual(
    r.earlier.map((e) => `${e.id} ${e.status}`),
    ["R1-01 Fixed", "R1-02 Fixed", "R1-03 Open", "R1-04 Withdrawn", "R1-05 null", "R1-06 Fixed", "R1-07 Open", "R1-08 null", "R1-09 Fixed"],
  );
});

test("triage comments by kind", () => {
  assert.equal(triageKind("## Triage\n\n**Summary:** x"), "plan");
  assert.equal(triageKind("## Triage (revised)\n\nx"), "revised");
  assert.equal(triageKind("## Triage: questions\n\nx"), "questions");
  assert.equal(triageKind("## Triaged\n"), null);
  assert.equal(triageKind("Note\n## Triage\n"), null);
});

test("closing references in the forms GitHub links, for this repository only", () => {
  const repo = "acme/widgets";
  assert.deepEqual(closingRefs("Closes #12", repo), [12]);
  assert.deepEqual(closingRefs("fixes: #3 and resolved acme/widgets#4", repo).sort(), [3, 4]);
  assert.deepEqual(closingRefs("Fixed https://github.com/acme/widgets/issues/9.", repo), [9]);
  assert.deepEqual(closingRefs("Closes other/repo#5; part of #6; see #7", repo), []);
  assert.deepEqual(closingRefs("Enclosed #8", repo), []);
});

test("a closing keyword in a comment or fenced code closes nothing, as GitHub links it", () => {
  const repo = "acme/widgets";
  // A template's hint, a fence, a tilde fence, and a comment never closed.
  assert.deepEqual(closingRefs("Fixes a bug.\n<!-- Closes #12 when it closes an issue -->\nCloses #2", repo), [2]);
  assert.deepEqual(closingRefs("Example:\n```sh\nCloses #13\n```\nCloses #3", repo), [3]);
  assert.deepEqual(closingRefs("~~~~\nCloses #14\n~~~\nstill fenced\n~~~~\nCloses #4", repo), [4]);
  assert.deepEqual(closingRefs("Closes #5\n<!-- a hint\nCloses #15\n", repo), [5]);
  // A fence that is never closed hides the rest; one that only looks like
  // a fence (a backtick in its info string) hides nothing.
  assert.deepEqual(closingRefs("Closes #6\n```\nCloses #16\n", repo), [6]);
  assert.deepEqual(closingRefs("```x``` Closes #7", repo), [7]);
  // Up to three spaces of indent still open a fence.
  assert.deepEqual(closingRefs("   ```\nCloses #17\n   ```\nCloses #8", repo), [8]);
});

test("comments and fences are read in one pass: each hides the other's markers", () => {
  const repo = "acme/widgets";
  // A "<!--" in a fence is code: a reference after the fence is read,
  // whether the "<!--" is never closed or closed only after the fence.
  assert.deepEqual(closingRefs("```html\n<!-- start\n```\nCloses #3", repo), [3]);
  assert.deepEqual(closingRefs("```\n<!--\n```\nCloses #4\n-->\nCloses #5", repo), [4, 5]);
  // A fence marker in a comment is comment text: it opens no fence.
  assert.deepEqual(closingRefs("<!--\n```\n-->\nCloses #6\n```\nCloses #7\n", repo), [6]);
  // A comment closes mid-line and the rest of that line is read; two on a
  // line are both left out.
  assert.deepEqual(closingRefs("<!-- a\nb --> Closes #9 <!-- Closes #19 --> and <!-- Closes #29 -->", repo), [9]);
  // Kept text is not scanned again: "<!<!-- x -->--" keeps "<!" and "--",
  // which open no comment, so the next line is read.
  assert.deepEqual(closingRefs("<!<!-- x -->--\nCloses #8", repo), [8]);
});
