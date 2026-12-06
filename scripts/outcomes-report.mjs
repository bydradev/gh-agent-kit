// Parsers for the text the kit's workflows post, used by outcomes.mjs to
// measure review, scan and triage outcomes. Pure functions: no I/O.
//
// Review reports follow review-guidelines' *Report template*: a heading
// `## Review R<n>: <verdict>` (or `## Review R<n> addendum: <verdict>`, or a
// bare `## Review R<n> addendum` from an older skill), new findings under
// `### Findings` and the status of earlier ones under `### Earlier findings`.
// Reviewers write a finding in three forms, often two at once (a summary
// table and a heading per finding):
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
// review-guidelines, *Status of earlier findings*.
export const STATUSES = ["Open", "Partly fixed", "Fixed", "Withdrawn", "Superseded", "Declined", "Accepted"];

const ID = String.raw`R(\d+)-(\d+)`;
const SEV = String.raw`(P[0-3])`;
// Emphasis a reviewer may wrap the ID or the severity in.
const EM = String.raw`(?:\*\*|__|\*|_|\x60)?`;
// Between the ID and the severity: spaces, a separator, or an opening
// parenthesis, as in "R1-01 (P1)".
const GAP = String.raw`[\s:·,–—(-]+`;
// A list item at the top level (a nested one is not a finding of its own).
const LIST_ENTRY = new RegExp(String.raw`^ ?(?:[-*+]|\d+[.)])\s+${EM}${ID}${EM}${GAP}${EM}${SEV}\)?\b(.*)$`);
const HEADING_ENTRY = new RegExp(String.raw`^\s{0,3}#{3,6}\s+${EM}${ID}${EM}${GAP}${EM}${SEV}\)?\b(.*)$`);
const TABLE_ID = new RegExp(String.raw`^${EM}${ID}${EM}(?:${GAP}${EM}${SEV}${EM}\)?)?$`);
const SEV_CELL = new RegExp(String.raw`^${EM}${SEV}${EM}$`);
// A further finding on the same line: "...; **R1-02 P3 ...", the bold ID
// straight after a semicolon. A bold ID after any word ("duplicates Codex
// **R1-02 P1**", "see **R1-02 P1** below") is a reference, not a finding.
const MORE = new RegExp(String.raw`;\s*\*\*${ID}${GAP}${SEV}\b`, "g");
// An ID of a finding (not a question) where an entry would start: the
// line's text, after a list marker, heading marks or a table's first pipe,
// and emphasis. An ID after a word ("Codex R1-04", "see R1-02") is a
// mention or another reviewer's, so it is not counted as an entry not read.
const ENTRY_START_ID = new RegExp(String.raw`^\s*(?:(?:[-*+]|\d+[.)]|#{1,6}|\|)\s*)?${EM}R(\d+)-(\d+)(?![\w-])`);

const cells = (line) => {
  const t = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return t.split("|").map((c) => c.trim());
};

const key = (round, n) => `R${Number(round)}-${String(n).padStart(2, "0")}`;

// One entry of either section: the finding's ID, its round, its severity,
// its form, and what follows the severity (the rest of the line, or for a
// table row the cells after the severity cell), or null.
export function parseEntry(line) {
  let m = LIST_ENTRY.exec(line);
  if (m) return { form: "list", id: key(m[1], m[2]), round: Number(m[1]), severity: m[3], rest: m[4] };
  m = HEADING_ENTRY.exec(line);
  if (m) return { form: "heading", id: key(m[1], m[2]), round: Number(m[1]), severity: m[3], rest: m[4] };
  if (/^\s*\|/.test(line)) {
    const c = cells(line);
    const id = TABLE_ID.exec(c[0] ?? "");
    if (!id) return null;
    // The severity is in the ID's cell or the first cell that is only one.
    let sev = id[3] ?? null;
    let after = 1;
    if (!sev) {
      const i = c.findIndex((x, k) => k > 0 && SEV_CELL.test(x));
      if (i < 0) return null;
      sev = SEV_CELL.exec(c[i])[1];
      after = i + 1;
    }
    return { form: "table", id: key(id[1], id[2]), round: Number(id[1]), severity: sev, rest: c.slice(after).join(" | ") };
  }
  return null;
}

// Every entry on a line: the first as parseEntry reads it, and any further
// finding opened in bold on the same line. Each keeps its own text, up to
// the next entry, so its status is read from it.
export function parseEntries(line) {
  const first = parseEntry(line);
  if (!first || first.form === "table") return first ? [first] : [];
  const more = [...first.rest.matchAll(MORE)];
  const out = [{ ...first, rest: more.length ? first.rest.slice(0, more[0].index) : first.rest }];
  more.forEach((m, i) => {
    const rest = first.rest.slice(m.index + m[0].length, more[i + 1]?.index);
    out.push({ form: first.form, id: key(m[1], m[2]), round: Number(m[1]), severity: m[3], rest, second: true });
  });
  return out;
}

const WORDS = String.raw`Not\s+fixed|Partly\s+fixed|${STATUSES.join("|")}`;
// A leading "Still" ("Still open") is no part of the status.
const clean = (s) => s.replace(/^[\s*_\x60:·,;.—–-]+/, "").replace(/^still\s+/i, "");
const statusOf = (word) => {
  const w = word.replace(/\s+/g, " ").toLowerCase();
  if (w === "not fixed") return "Open";
  return STATUSES.find((s) => s.toLowerCase() === w) ?? null;
};

// A status that fills its place: the whole bold, a heading's text, a table
// cell or a segment between separators ("Fixed", "fixed.", "Still open.").
const FILLS = new RegExp(String.raw`^(${WORDS})[\s.!*_\x60]*$`, "i");
const fills = (s) => {
  const m = FILLS.exec(clean(s ?? ""));
  return m ? statusOf(m[1]) : null;
};
// A status that opens a phrase, ended by the line, punctuation, the bold or
// a separator; never by more words of a title ("Open redirect").
const OPENS = new RegExp(String.raw`^(${WORDS})(?=\s*($|[*_\x60·:.,;|)—–(]|\s[·—–-]\s))`, "i");
// Or capitalised, as the template writes a status, and followed by a note
// on the fix or the decision: "Fixed in `abc1234`", "Fixed at `abc1234`",
// "Fixed for both paths", "Fixed as R2", "Superseded by R2-01". Lower case
// ("open at startup") is a title.
const NOTED = new RegExp(String.raw`^(${WORDS})\s+(?:in|at|as|for|by)\b`);
const startsWithStatus = (s, { anyCase = false } = {}) => {
  const t = clean(s);
  const m = (anyCase ? OPENS : new RegExp(OPENS.source)).exec(t) ?? NOTED.exec(t);
  return m ? statusOf(m[1]) : null;
};
const STATUS_AT_END = new RegExp(String.raw`\s(${WORDS})\.?\s*$`);
const SEPARATOR = /\s[·|—–]\s|\s-\s/;

// The status an *Earlier findings* entry gives, read where the template
// puts it, never from the finding's title. In this order:
// 1. a status that fills the bold, a heading's text, a cell or a segment
//    (`**R1-01 P1 Fixed**`, `... · Fixed`, `| Fixed |`, `· Still open.`);
// 2. a status that opens the first segment after a separator
//    (`... · Fixed in abc1234`);
// 3. straight after the severity (`**R1-01 P1 Fixed:** ...`,
//    `**R1-01 P1** Superseded by R2-01`);
// 4. after the area (`**R1-01 P1 Docs: Fixed.**`) or at the end of the bold
//    (`**R1-01 P2 Docs Fixed**`);
// 5. a status that opens any later segment.
// So a title that opens with a status word ("Open in a new tab ...",
// "Accepted as valid ...") yields to the status after it. "Not fixed" reads
// as Open.
export function entryStatus(entry) {
  // A table row's rest is its cells after the severity, joined by " | ",
  // so a status cell is a segment like any other.
  const rest = entry.rest ?? "";
  // The bold span that opens a list entry, or a heading's text up to its
  // first separator.
  const segs = rest.split(SEPARATOR);
  const bold = /^([^*]*)\*\*/.exec(rest)?.[1] ?? (entry.form === "heading" ? segs[0] : null);
  for (const part of [bold, ...segs]) {
    const s = part === null ? null : fills(part);
    if (s) return s;
  }
  if (segs.length > 1) {
    const s = startsWithStatus(segs[1]);
    if (s) return s;
  }
  const direct = startsWithStatus(rest, { anyCase: true });
  if (direct) return direct;
  if (bold !== null) {
    const colon = bold.indexOf(": ");
    if (colon >= 0 && colon < 40) {
      const after = startsWithStatus(bold.slice(colon + 2));
      if (after) return after;
    }
    const end = STATUS_AT_END.exec(bold);
    if (end) return statusOf(end[1]);
  }
  for (const seg of segs.slice(2)) {
    const s = startsWithStatus(seg);
    if (s) return s;
  }
  return null;
}

// Split a Markdown body into sections by its level-2 and level-3 headings
// (level 4 and deeper stay inside their section, as the per-finding
// headings do, and so does a level-3 heading that is itself a finding).
// Fenced code is kept with its section, marked, and never split on; a fence
// closes only on the same character, at least as long as the one it opened
// with (CommonMark).
export function sections(body) {
  const out = [{ title: "", lines: [] }];
  let fence = null;
  for (const line of String(body ?? "").replace(/\r\n?/g, "\n").split("\n")) {
    const f = /^\s{0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (f) {
      if (!fence) fence = f[1];
      else if (f[1][0] === fence[0] && f[1].length >= fence.length && f[2].trim() === "") fence = null;
      out[out.length - 1].lines.push({ line, fenced: true });
      continue;
    }
    if (!fence) {
      const h = /^\s{0,3}#{2,3}\s+(.*?)\s*#*\s*$/.exec(line);
      if (h && !parseEntry(line)) {
        out.push({ title: h[1].replace(/[*_`]/g, "").trim(), lines: [] });
        continue;
      }
    }
    out[out.length - 1].lines.push({ line, fenced: Boolean(fence) });
  }
  return out;
}

// A report's heading is its first line that starts "## Review R<n>", as
// pr-review.yml's "Record the verdict as a check run" reads it; a bare
// addendum heading has no verdict.
const HEAD_RE = /^##\s+Review\s+R(\d+)(\s+addendum)?(?:\s*:\s*(.*?))?\s*$/i;
// A section title may end in a colon or a count: "Findings:", "Findings (2)".
const TITLE_END = String.raw`\s*(?:\(\d+\))?\s*:?`;
export const isFindingsTitle = (t) =>
  new RegExp(String.raw`^(?:(?:new|blocking|non-blocking)\s+)?findings(?:\s+in\s+this\s+round)?${TITLE_END}$`, "i").test(t.trim());
export const isEarlierTitle = (t) => new RegExp(String.raw`^earlier\s+findings${TITLE_END}$`, "i").test(t.trim());

// A review report, or null when the body is not one.
export function parseReport(body) {
  const text = String(body ?? "").replace(/\r\n?/g, "\n");
  const first = text.split("\n").find((l) => /^## Review R\d+/.test(l)) ?? "";
  const head = HEAD_RE.exec(first);
  if (!head) return null;
  const round = Number(head[1]);
  const addendum = Boolean(head[2]);
  const verdict = head[3] ? head[3].replace(/[*_`]/g, "").trim() : null;
  const reviewerLine = /^\s*(?:[-*]\s+)?(?:\*\*)?Reviewer(?:\*\*)?:(?:\*\*)?\s*(.+)$/im.exec(text);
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
  const unread = new Set();
  const stray = new Set();
  for (const sec of sections(text)) {
    const kind = isEarlierTitle(sec.title) ? "earlier" : isFindingsTitle(sec.title) ? "findings" : null;
    if (!kind) {
      // Entries under any other title: not read, but counted, so a findings
      // section under a title this parser does not know shows.
      for (const { line, fenced } of sec.lines) {
        if (!fenced) for (const e of parseEntries(line)) stray.add(e.id);
      }
      continue;
    }
    const seen = new Set();
    for (const { line, fenced } of sec.lines) {
      if (fenced) continue;
      const entries = parseEntries(line);
      for (const e of entries) {
        seen.add(e.id);
        if (kind === "findings") {
          // An entry from an earlier round restated under *Findings* is not
          // new in this round.
          if (e.round !== round) continue;
          const had = findings.get(e.id);
          if (!had) findings.set(e.id, { id: e.id, severity: e.severity, forms: [e.form], second: Boolean(e.second) });
          else {
            if (!had.forms.includes(e.form)) had.forms.push(e.form);
            // The severity is the finding's own entry's, not a mention's
            // further along an earlier line.
            if (had.second && !e.second) Object.assign(had, { severity: e.severity, second: false });
          }
        } else {
          const status = entryStatus(e);
          // The first entry that gives a status wins (a summary row before
          // the finding's own heading).
          if (!earlier.has(e.id) || (status && !earlier.get(e.id).status)) {
            earlier.set(e.id, { id: e.id, severity: e.severity, status });
          }
        }
      }
      if (kind === "findings") {
        // An ID of this round where an entry would start. On an entry's
        // line that is the entry's own ID, dropped as seen below; any other
        // ID on it is a mention.
        const m = ENTRY_START_ID.exec(line);
        if (m && Number(m[1]) === round) unread.add(key(m[1], m[2]));
      }
    }
    for (const id of seen) unread.delete(id);
  }
  for (const id of findings.keys()) unread.delete(id);
  // An entry restated elsewhere (a summary table) was read where it counts.
  for (const id of [...findings.keys(), ...earlier.keys()]) stray.delete(id);
  return {
    round,
    addendum,
    verdict,
    reviewer,
    runner,
    headReviewed: headLine ? headLine[1].toLowerCase() : null,
    findings: [...findings.values()].map(({ second, ...f }) => f),
    earlier: [...earlier.values()],
    unreadIds: [...unread],
    strayIds: [...stray],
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
  // Under a not-completed notice the workflow keeps the last completed
  // scan's record, candidates included; they are not the latest run's.
  const candidates = notCompleted ? null : /The scan found (\d+) candidate findings?; a separate verification run kept (\d+)\./.exec(text);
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
  for (const m of linkedText(body).matchAll(re)) out.add(Number(m[2]));
  return [...out];
}

// The text of a body where GitHub links a closing keyword: outside HTML
// comments (a template's hint that shows the syntax) and fenced code. One
// pass over the lines keeps its state, as GitHub renders the body:
// - In fenced code nothing is read, a "<!--" included: the fence closes on
//   a line of the same character, at least as long, with nothing after it
//   (up to three spaces before it; a backtick fence's info string has no
//   backtick).
// - In a comment nothing is read, a fence marker included, until "-->";
//   reading resumes after it. A comment never closed hides the rest of the
//   body.
// - The text kept is never scanned again, so "<!<!-- x -->--" keeps "<!"
//   and "--", and what follows is read.
// pr-issue-link.yml differs in two cases (#142 tracks the workflow's
// side). It removes only closed comments, so after a "<!--" that never
// closes a closing keyword still counts there, not here. And it removes
// comments from the whole body before fences, so where the two overlap a
// "<!--" inside a fence hides text after the fence there, not here, and a
// fence marker inside a comment is not seen here.
export function linkedText(body) {
  const kept = [];
  let fence = null;
  let comment = false;
  for (const line of String(body ?? "").replace(/\r/g, "").split("\n")) {
    let rest = line;
    if (comment) {
      const end = rest.indexOf("-->");
      if (end < 0) continue;
      comment = false;
      rest = rest.slice(end + 3);
    } else {
      const l = line.replace(/^ {0,3}/, "");
      const f = /^(`{3,}|~{3,})(.*)$/.exec(l);
      if (fence) {
        if (f && f[1][0] === fence[0] && f[1].length >= fence.length && /^[ \t]*$/.test(f[2])) fence = null;
        continue;
      }
      if (f && !(f[1][0] === "`" && f[2].includes("`"))) {
        fence = f[1];
        continue;
      }
    }
    // Comments that open on this line (or the rest of it after one ended).
    let out = "";
    for (;;) {
      const open = rest.indexOf("<!--");
      if (open < 0) {
        out += rest;
        break;
      }
      out += rest.slice(0, open);
      const end = rest.indexOf("-->", open + 4);
      if (end < 0) {
        comment = true;
        break;
      }
      rest = rest.slice(end + 3);
    }
    kept.push(out);
  }
  return kept.join("\n");
}
