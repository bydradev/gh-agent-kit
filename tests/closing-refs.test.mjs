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
  // grep matches the URL in any case but the sed after it rewrites a
  // lower-case one only, so an upper-case URL stays as matched, in both.
  [
    "an upper-case issue URL",
    "resolves HTTPS://GITHUB.COM/o/r/issues/22",
    ["resolves HTTPS://GITHUB.COM/o/r/issues/22"],
  ],
];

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
  });
  for (const step of STEPS) {
    const script = refsOf(step);
    for (const [name, body, want] of CASES) {
      const r = runStep(tempDir(t), script, { BODY: body, REPO: "acme/widgets" });
      assert.equal(r.status, 0, `${step}: ${name}: ${r.stderr}`);
      const got = r.stdout.split("\n").filter(Boolean);
      // sort -u orders by the locale; the server by code unit. The line
      // the server writes is compared as a set, so the order is not part
      // of the agreement.
      assert.deepEqual([...got].sort(), [...want].sort(), `${step}: ${name}`);
    }
  }
});
