// Parsers for the text the kit's workflows post, used by outcomes.mjs to
// measure review, scan and triage outcomes. Pure functions: no I/O.
//
// Review reports follow review-guidelines' *Report template*: a heading
// `## Review R<n>: <verdict>` (or `## Review R<n> addendum: <verdict>`),
// new findings under `### Findings` and the status of earlier ones under
// `### Earlier findings`. Reviewers write a finding in three forms, often
// two at once (a summary table and a heading per finding):
//
//   - **R2-01 P1 Reliability** · `lib/sync.ts:88` · ...      (list item)
//   | R2-01 | P1 | Reliability | `lib/sync.ts:88` | ... |      (table row)
//   #### R2-01 P1 Reliability: ...                            (heading)
//
// A finding is keyed by its ID, so one written in two forms counts once.
// Only a finding whose ID opens the entry counts: "Codex R1-03" names
// another reviewer's finding (review-guidelines, *Finding IDs*) and is not
// this reviewer's. Nothing under *Earlier findings* is a new finding.

export const SEVERITIES = ["P0", "P1", "P2", "P3"];
export const STATUSES = [
  "Open",
  "Partly fixed",
  "Fixed",
  "Withdrawn",
  "Superseded",
  "Declined",
  "Accepted",
];

const ID = String.raw`R(\d+)-(\d+)`;
const SEV = String.raw`(P[0-3])`;
// Emphasis a reviewer may wrap the ID or the severity in.
const EM = String.raw`(?:\*\*|__|\*|_|\x60)?`;
const LIST_ENTRY = new RegExp(String.raw`^\s*(?:[-*+]|\d+[.)])\s+${EM}${ID}${EM}[\s:·,–—-]+${EM}${SEV}\b(.*)$`);
const TABLE_ENTRY = new RegExp(String.raw`^\s*\|\s*${EM}${ID}${EM}\s*\|\s*${EM}${SEV}${EM}\s*\|(.*)$`);
const HEADING_ENTRY = new RegExp(String.raw`^\s*#{3,6}\s+${EM}${ID}${EM}[\s:·,–—-]+${EM}${SEV}\b(.*)$`);

const STATUS_RE = new RegExp(
  String.raw`(?:^|[\s|*_:·(])(${STATUSES.map((s) => s.replace(" ", String.raw`\s+`)).join("|")})(?=$|[\s|*_:·.,;)])`,
  "i",
);

// One entry of either section: the finding's ID, its round, its severity
// and the rest of the line, or null.
export function parseEntry(line) {
  for (const [form, re] of [
    ["list", LIST_ENTRY],
    ["table", TABLE_ENTRY],
    ["heading", HEADING_ENTRY],
  ]) {
    const m = re.exec(line);
    if (m) {
      return {
        form,
        id: `R${Number(m[1])}-${m[2].padStart(2, "0")}`,
        round: Number(m[1]),
        severity: m[3].toUpperCase(),
        rest: m[4],
      };
    }
  }
  return null;
}

// The status an *Earlier findings* entry gives, from the text after its
// severity; "Partly fixed" is matched before "Fixed".
export function entryStatus(rest) {
  const m = STATUS_RE.exec(rest);
  if (!m) return null;
  const word = m[1].replace(/\s+/g, " ").toLowerCase();
  return STATUSES.find((s) => s.toLowerCase() === word) ?? null;
}

// Split a Markdown body into sections by its level-2 and level-3 headings
// (level 4 and deeper stay inside their section, as the per-finding
// headings do). Fenced code is kept with its section but not split on.
export function sections(body) {
  const out = [{ title: "", lines: [] }];
  let fence = null;
  for (const line of String(body ?? "").replace(/\r\n?/g, "\n").split("\n")) {
    const f = /^\s*(```+|~~~+)/.exec(line);
    if (f) {
      if (!fence) fence = f[1][0];
      else if (f[1][0] === fence) fence = null;
      out[out.length - 1].lines.push({ line, fenced: true });
      continue;
    }
    if (!fence) {
      const h = /^\s{0,3}#{2,3}\s+(.*?)\s*#*\s*$/.exec(line);
      // A finding written as a level-3 heading stays in its section.
      if (h && !parseEntry(line)) {
        out.push({ title: h[1].replace(/[*_`]/g, "").trim(), lines: [] });
        continue;
      }
    }
    out[out.length - 1].lines.push({ line, fenced: Boolean(fence) });
  }
  return out;
}

const HEAD_RE = /^\s*##\s+Review\s+R(\d+)(\s+addendum)?\s*:\s*(.+?)\s*$/i;

// A review report, or null when the body is not one. Only the first line
// that is not blank is read for the heading, as the workflow does.
export function parseReport(body) {
  const text = String(body ?? "").replace(/\r\n?/g, "\n");
  const first = text.split("\n").find((l) => l.trim() !== "") ?? "";
  const head = HEAD_RE.exec(first);
  if (!head) return null;
  const round = Number(head[1]);
  const addendum = Boolean(head[2]);
  const verdict = head[3].replace(/[*_`]/g, "").trim();
  const reviewerLine = /^\s*(?:[-*]\s+)?(?:\*\*)?Reviewer:?(?:\*\*)?:?\s*(.+)$/im.exec(text);
  // Some reports name the reviewer on a bare line, without "Reviewer:".
  const bareLine = /^\s*((?:OpenCode|Claude Code) \(.+\))\s*$/m.exec(text);
  const reviewer = reviewerLine ? reviewerLine[1].trim() : bareLine ? bareLine[1] : null;
  const runner = !reviewer
    ? null
    : /^OpenCode\b/i.test(reviewer)
      ? "OpenCode"
      : /^Claude Code\b/i.test(reviewer)
        ? "Claude Code"
        : "other";
  const headLine = /^Head reviewed:\s*([0-9a-f]{40})\s*$/im.exec(text);

  const findings = new Map();
  const earlier = new Map();
  const secs = sections(text);
  const isEarlier = (t) => /earlier findings/i.test(t);
  const isFindings = (t) => /^(new\s+)?findings\b/i.test(t) && !isEarlier(t);
  for (const sec of secs) {
    const kind = isEarlier(sec.title) ? "earlier" : isFindings(sec.title) ? "findings" : null;
    if (!kind) continue;
    for (const { line, fenced } of sec.lines) {
      if (fenced) continue;
      const e = parseEntry(line);
      if (!e) continue;
      if (kind === "findings") {
        // An entry from an earlier round restated under *Findings* is not
        // new in this round.
        if (e.round !== round) continue;
        const had = findings.get(e.id);
        if (!had) findings.set(e.id, { id: e.id, severity: e.severity, forms: [e.form] });
        else if (!had.forms.includes(e.form)) had.forms.push(e.form);
      } else {
        const status = entryStatus(e.rest);
        if (!earlier.has(e.id) || (status && !earlier.get(e.id).status)) {
          earlier.set(e.id, { id: e.id, severity: e.severity, status });
        }
      }
    }
  }
  return {
    round,
    addendum,
    verdict,
    reviewer,
    runner,
    headReviewed: headLine ? headLine[1].toLowerCase() : null,
    findings: [...findings.values()],
    earlier: [...earlier.values()],
  };
}

// The security-scan record comment, or null. `outcome` is the latest run's:
// "no findings", "findings" or "not completed". `scannedHead` is the head of
// the last completed scan the record still carries (a notice that the latest
// run did not complete sits above it).
export function parseScanRecord(body) {
  const text = String(body ?? "").replace(/\r\n?/g, "\n");
  if (!text.startsWith("<!-- security-scan-record -->")) return null;
  const notCompleted = /<!-- scan-not-completed -->/.test(text);
  const completed = /^### Security scan: completed, (no findings|(\d+) findings?)\s*$/m.exec(text);
  const scanned = /^Security scan record: scanned head ([0-9a-f]{40}) /m.exec(text);
  const candidates = /The scan found (\d+) candidate findings?; a separate verification run kept (\d+)\./.exec(text);
  let outcome = "unknown";
  if (notCompleted) outcome = "not completed";
  else if (completed) outcome = completed[2] ? "findings" : "no findings";
  return {
    outcome,
    findings: !notCompleted && completed ? Number(completed[2] ?? 0) : null,
    candidates: candidates ? Number(candidates[1]) : null,
    kept: candidates ? Number(candidates[2]) : null,
    scannedHead: scanned ? scanned[1] : null,
  };
}

// The kind of a triage comment: "plan", "revised" or "questions", or null.
export function triageKind(body) {
  const first = String(body ?? "").replace(/\r\n?/g, "\n").split("\n").find((l) => l.trim() !== "") ?? "";
  if (/^##\s+Triage\s*$/.test(first)) return "plan";
  if (/^##\s+Triage \(revised\)\s*$/.test(first)) return "revised";
  if (/^##\s+Triage: questions\s*$/.test(first)) return "questions";
  return null;
}

// Issue numbers in this repository that a pull request body closes, in the
// forms GitHub links: `#12`, `owner/repo#12` and the issue URL, after one of
// GitHub's closing keywords.
export function closingRefs(body, repo) {
  const esc = repo.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
  const re = new RegExp(
    String.raw`\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\b:?\s+(?:(${esc})?#|https://github\.com/${esc}/issues/)(\d+)\b`,
    "gi",
  );
  const out = new Set();
  for (const m of String(body ?? "").matchAll(re)) out.add(Number(m[2]));
  return [...out];
}
