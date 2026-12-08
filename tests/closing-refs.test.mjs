// The issues a pull request body closes, as two parts of the kit read them:
// the server's pr tool (whose closes the report's Closes reviewed line
// carries) and the workflow's refs() (which the report check and the
// body-edit skips compare that line with). One set of cases runs through
// both, and through every copy of refs() in pr-review.yml, and each must
// give the same references (#132).
import assert from "node:assert/strict";
import { test } from "node:test";
import { gitRepo, startServer, tempDir } from "./helpers/server.mjs";
import { runStep, stepScript } from "./helpers/workflow.mjs";

const CASES = [
  ["no body", "", []],
  ["a bare reference", "Fixes #5", ["#5"]],
  ["two keywords, one with a colon", "closes #3\nResolved: #4", ["#3", "#4"]],
  ["this repository by name", "Fixes acme/widgets#7", ["#7"]],
  ["this repository's name in another case", "Fixes ACME/Widgets#8", ["#8"]],
  ["another repository", "fixes other/repo#9", ["other/repo#9"]],
  ["this repository's issue URL", "Closes https://github.com/acme/widgets/issues/10", ["#10"]],
  ["another repository's issue URL", "Closes https://github.com/other/repo/issues/11", ["other/repo#11"]],
  ["a keyword inside a word", "prefixes #12", []],
  ["a keyword after an underscore", "_fixes #13", []],
  ["a tab after the colon", "Fixes:\t#14", ["#14"]],
  ["a keyword at the end of a line", "Fixes\n#15", []],
  ["one issue twice", "Fixes #16, fixes #16", ["#16"]],
  ["CRLF line endings", "This fixes #17\r\nand closes #18\r\n", ["#17", "#18"]],
  ["digits followed by letters", "fixed #19abc", ["#19"]],
  ["a path that is no repository", "Fixes #20 and fixes a/b/c#21", ["#20"]],
  ["several spaces", "Fixes  #25", ["#25"]],
  ["a full stop after it", "fixes #26.", ["#26"]],
  ["a keyword in another case", "RESOLVES #27", ["#27"]],
  ["a number sorted as text", "Closes #9\nCloses #10", ["#10", "#9"]],
  // The URL rewrite is case-insensitive, as the grep before it is, so an
  // upper-case URL becomes a named reference, in both.
  ["an upper-case issue URL", "resolves HTTPS://GITHUB.COM/o/r/issues/22", ["o/r#22"]],
  [
    "an upper-case issue URL of this repository",
    "Closes HTTPS://GITHUB.COM/ACME/Widgets/issues/23",
    ["#23"],
  ],
  // A lone CR between the keyword and the reference, which sed's "."
  // matches when it rewrites the match.
  ["a CR before an issue URL", "Fixes\rhttps://github.com/acme/widgets/issues/8", ["#8"]],
  ["a CR and a space before a named reference", "Fixes:\r acme/other#4", ["acme/other#4"]],
  ["a CR and a space before a bare reference", "fixes\r #9", ["#9"]],
  // Beyond ASCII, as refs() reads in the C locale it pins: a space is one
  // of the six ASCII ones, \b's word characters are ASCII, -i folds ASCII
  // letters only. Under C.UTF-8, before the pin, GNU grep read the first
  // five, the long s, the dotless i and the next four the other way (and
  // any Unicode space but a no-break one: U+1680, U+2000 to U+200A,
  // U+2028, U+2029, U+205F, U+3000).
  ["an ideographic space after the keyword", "Fixes\u3000#5", []],
  ["an em space after the keyword", "Fixes\u2003#5", []],
  ["a thin space after a second keyword", "FIXES #21 and Fixes\u2009#22", ["#21"]],
  ["a line separator after the keyword", "Fixes\u2028#5", []],
  ["an ideographic space after the colon", "fixes:\u3000#19", []],
  ["a long s in the keyword", "clo\u017fes #4", []],
  ["a dotless i in the keyword", "f\u0131xes #4", []],
  ["an accented letter before the keyword", "\u00e9fixes #9", ["#9"]],
  ["a CJK character before the keyword", "\u65e5\u672cfixes #8", ["#8"]],
  ["a sharp s before the keyword", "\u00dffixes #16", ["#16"]],
  ["an Arabic-Indic digit before the keyword", "\u0660fixes #18", ["#18"]],
  ["a superscript digit before the keyword", "\u00b2fixes #10", ["#10"]],
  ["a no-break space after the keyword", "Fixes\u00a0#5", []],
  ["a full-width letter in the keyword", "\uff26ixes #11", []],
  ["a ligature in the keyword", "\ufb01xes #6", []],
  ["Arabic-Indic digits in the number", "fixes #\u0661\u0662", []],
  ["an accented letter after the number", "Fixes #17\u00e9", ["#17"]],
  ["an accented letter in a repository name", "fixes acme/w\u00eddget#4", []],
  ["a zero-width space before the keyword", "x\u200bfixes #20", ["#20"]],
];
// The ambient locales refs() runs under in the test: its output must not
// depend on them.
const LOCALES = [{}, { LANG: "C.UTF-8" }, { LC_ALL: "C.UTF-8" }, { LC_ALL: "en_US.UTF-8" }, { LC_ALL: "C" }];

// The pr tool's closes for each body, from one server.
async function serverRefs(t) {
  const repo = gitRepo(t);
  const base = repo.commit("a.txt", "a\n", "base");
  repo.git("update-ref", "refs/remotes/origin/main", base);
  const pull = (body) => ({
    number: 7,
    title: "t",
    body,
    state: "open",
    draft: false,
    user: { login: "dev" },
    base: { ref: "main", sha: base },
    head: { sha: base },
  });
  const server = await startServer(t, {
    mode: "review",
    env: { PR: "7", HEAD_SHA: base, BASE: "main", GITHUB_WORKSPACE: repo.dir },
    rules: [
      {
        match: "^api --method GET repos/acme/widgets/pulls/7$",
        sequence: CASES.map(([, body]) => pull(body)),
      },
    ],
  });
  const out = [];
  for (const [name] of CASES) {
    const r = await server.call("pr");
    assert.equal(r.isError, false, `${name}: ${r.text}`);
    out.push(JSON.parse(r.text).closes);
  }
  return out;
}

// refs() and the repo_re line that it reads, cut from a step's script.
function refsOf(step) {
  const script = stepScript("pr-review.yml", step);
  const fn = /^refs\(\) \{\n[\s\S]*?\n\}\n/m.exec(script);
  const re = /^ *repo_re=.*$/m.exec(script);
  assert.ok(fn && re, `${step} defines refs() and repo_re`);
  return `${fn[0]}${re[0].trim()}\nrefs "$BODY"\n`;
}
const STEPS = [
  "Fail when no review report was posted",
  "Skip a body edit that changed no closing reference",
  "Skip a body edit that changed no closing reference, before the review job",
];

test("the server's closing references and the workflow's refs() agree on every case", async (t) => {
  const fromServer = await serverRefs(t);
  CASES.forEach(([name, , want], i) => {
    assert.deepEqual(fromServer[i], want, `server: ${name}`);
    // The report check compares the Closes reviewed line with this
    // pattern (a single reference, as `none` or joined with ", "), so a
    // parser's output has to pass it too, not only agree with the other.
    for (const ref of want)
      assert.match(
        ref,
        /^(?:[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)?#[0-9]+$/,
        `well formed: ${name}: ${ref}`,
      );
  });
  for (const step of STEPS) {
    const script = refsOf(step);
    for (const locale of LOCALES)
      for (const [name, body, want] of CASES) {
        const r = runStep(tempDir(t), script, { BODY: body, REPO: "acme/widgets", ...locale });
        const where = `${step}: ${JSON.stringify(locale)}: ${name}`;
        assert.equal(r.status, 0, `${where}: ${r.stderr}`);
        const got = r.stdout.split("\n").filter(Boolean);
        // sort -u orders by the locale; the server by code unit. The line
        // the server writes is compared as a set, so the order is not part
        // of the agreement.
        assert.deepEqual([...got].sort(), [...want].sort(), where);
      }
  }
});
