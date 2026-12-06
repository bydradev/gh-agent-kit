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
  assert.deepEqual(ids(r), ["R1-01 P2"]);
  assert.deepEqual(r.earlier, []);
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
  assert.equal(total, 2 + 3 + 2 + 1 + 1 + 3);
  // A parser that reads list items only finds 2 + 1 + 1 of them.
  const listOnly = files.reduce(
    (a, f) => a + parseReport(fixture(f)).findings.filter((x) => x.forms.includes("list")).length,
    0,
  );
  assert.equal(listOnly, 4);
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

test("an addendum is recognised as one", () => {
  const r = parseReport("## Review R2 addendum: No blocking findings\n\n- **Reviewer:** OpenCode (m)\n\nNo content change since R2.\n");
  assert.equal(r.round, 2);
  assert.equal(r.addendum, true);
  assert.equal(r.verdict, "No blocking findings");
  assert.deepEqual(r.findings, []);
});

test("a body that is not a report is not parsed as one", () => {
  assert.equal(parseReport("## Triage\n\n- R1-01 P1 x"), null);
  assert.equal(parseReport("Some text\n## Review R1: Changes required"), null);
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

test("statuses: Partly fixed is not read as Fixed, and an unknown word is none", () => {
  assert.equal(entryStatus(" | Partly fixed | x"), "Partly fixed");
  assert.equal(entryStatus(" Fixed** · Verified"), "Fixed");
  assert.equal(entryStatus(" | accepted | link"), "Accepted");
  assert.equal(entryStatus(" | Pending | x"), null);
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
