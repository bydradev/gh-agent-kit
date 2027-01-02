// The kit-update-check workflow's two scripts, read from the workflow file
// and run with bash as the job runs them: the comparison against a scratch
// kit served as a bare repository, and the notice against the stub gh.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { root, stubGh, tempDir } from "./helpers/server.mjs";
import { runStep, stepScript } from "./helpers/workflow.mjs";

const compareScript = stepScript("kit-update-check.yml", "Compare the lock with the kit");
const noticeScript = stepScript("kit-update-check.yml", "Open, update or close the notice");

const SOURCE = "github.com/acme/kit";
const LAUNCHER = ".github/scripts/review-local.mjs";
const LAUNCHER_TEXT = fs.readFileSync(path.join(root, LAUNCHER), "utf8").replaceAll("\r\n", "\n");
const WORKFLOW = ".github/workflows/example+workflow.yml";
const SKILL = ".agents/skills/example/SKILL.md";
const LINK = ".claude/skills/example";
const LINK_TARGET = "../../.agents/skills/example";
const SHA = "a".repeat(40);
const ACTION = "actions/example";
const PIN_LINE = "uses: " + ACTION + "@" + SHA + " # v1.0.0";
const WORKFLOW_TEXT = [
  "on: push",
  "jobs:",
  "  example:",
  "    runs-on: ubuntu-latest",
  "    steps:",
  "      - " + PIN_LINE,
  "      - \"uses\": actions/another@" + SHA + " # v3.0.0-rc.1+first",
  "      - run: |",
  "          cat <<'EOF'",
  "          " + PIN_LINE,
  "          EOF",
  "",
].join("\n");
const releaseReport = (...lines) => ["Release changes and Work tracking", ...lines, "", ""].join("\n");
const localReport = (...lines) => ["Local differences from the locked ref", ...lines, "", ""].join("\n");
const linksReport = (...lines) => ["Claude Code skill links", ...lines, "", ""].join("\n");

function preserveFixtureBytes(repo) {
  const attributes = path.join(repo, ".git/info/attributes");
  fs.mkdirSync(path.dirname(attributes), { recursive: true });
  fs.appendFileSync(attributes, `\n/${LAUNCHER} -text -eol\n/keep.txt -text -eol\n`);
}

// A kit with two commits (three with moves or forms), each a release
// (v0.1.0, v0.2.0, v0.3.0), served at https://github.com/acme/kit.git
// through a url.insteadOf in a global git config of the test's own. after()
// runs git in the served repository, for a later tag or an unreleased
// commit. With forms, the manifest lists issue forms too: v0.2.0 changes
// one, adds one and drops one, and v0.3.0 changes only a form.
// With block, v0.2.0 adds docs/agents-md-block.md with the Work tracking
// block between its markers (v0.1.0 has none).
function kitFixture(t, { moves = false, forms = false, block = false, blockDoc = BLOCK_DOC, many = false, workflow = WORKFLOW_TEXT, aliases = false, emptyLatest = false, trackedExtras = false, launcher } = {}) {
  const dir = tempDir(t);
  const work = path.join(dir, "kit");
  fs.mkdirSync(work);
  const gitRaw = (...args) =>
    execFileSync("git", args, {
      cwd: work,
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_AUTHOR_NAME: "Test",
        GIT_AUTHOR_EMAIL: "test@example.com",
        GIT_COMMITTER_NAME: "Test",
        GIT_COMMITTER_EMAIL: "test@example.com",
      },
    });
  const git = (...args) => gitRaw(...args).trim();
  const write = (file, content, mode = 0o644) => {
    if (aliases && file === "kit-manifest.txt") {
      content = content
        .replace(WORKFLOW, "./.github//workflows/./example+workflow.yml")
        .replace(SKILL, "./.agents//skills/./example/SKILL.md")
        .replaceAll(FORMS, "./.github//ISSUE_TEMPLATE/.")
        .replace("seed s1.md", "seed ././s1.md");
    }
    fs.mkdirSync(path.dirname(path.join(work, file)), { recursive: true });
    fs.writeFileSync(path.join(work, file), content);
    fs.chmodSync(path.join(work, file), mode);
  };
  write(WORKFLOW, workflow);
  write(SKILL, "# Example skill\n");
  if (launcher !== undefined) write(LAUNCHER, launcher);
  if (trackedExtras) {
    write("docs/agents-md-block.md", "Baseline for a dirty-only managed file\n");
    write(".github/workflows/extra.yml", WORKFLOW_TEXT);
    write("extra-mode.sh", "#!/bin/sh\n", 0o755);
  }
  git("init", "-q", "--template=", "-b", "main");
  git("config", "commit.gpgsign", "false");
  git("config", "core.autocrlf", "false");
  preserveFixtureBytes(work);
  const common = WORKFLOW + "\n" + SKILL + "\n" + (launcher === undefined ? "" : LAUNCHER + "\n");
  write(
    "kit-manifest.txt",
    common + "# the kit's files\na.txt\nrun.sh\ngone.txt\nkeep.txt\nseed s1.md\nseed s2.md\n" +
      (forms ? `${FORMS}/bug.yml\n${FORMS}/old.yml\n` : ""),
  );
  if (forms) {
    write(`${FORMS}/bug.yml`, "bug\n");
    write(`${FORMS}/old.yml`, "old\n");
  }
  write("a.txt", "a\n");
  write("run.sh", "#!/bin/sh\n", 0o755);
  write("gone.txt", "gone\n");
  write("keep.txt", "keep\n");
  write("s1.md", "seed one\n");
  write("s2.md", "seed two\n");
  git("add", "-A");
  git("commit", "-q", "-m", "first");
  const first = git("rev-parse", "HEAD");
  git("tag", "v0.1.0");
  // A changed file, a lost executable bit, a new file, a new seed, a changed
  // seed (not reported), a dropped file and a dropped seed (not reported).
  const longPath = ("界".repeat(24) + "/").repeat(6);
  const newPaths = many ? Array.from({ length: 65 }, (_, i) => longPath + "new-" + i + ".txt") : [];
  for (const file of newPaths) write(file, "new\n");
  write(
    "kit-manifest.txt",
    common + newPaths.map((file) => file + "\n").join("") + "a.txt\nrun.sh\nkeep.txt\nnew.txt\nseed s1.md\nseed s3.md\n" +
      (forms ? `${FORMS}/bug.yml\n${FORMS}/task.yml\n` : ""),
  );
  if (forms) {
    write(`${FORMS}/bug.yml`, "bug, changed\n");
    write(`${FORMS}/task.yml`, "task\n");
    git("rm", "-q", `${FORMS}/old.yml`);
  }
  write("a.txt", "a changed\n");
  write("run.sh", "#!/bin/sh\n", 0o644);
  write("new.txt", "new\n");
  write("s1.md", "seed one, changed\n");
  write("s3.md", "seed three\n");
  if (block) write("docs/agents-md-block.md", blockDoc);
  git("rm", "-q", "gone.txt", "s2.md");
  if (emptyLatest) write("kit-manifest.txt", "");
  git("add", "-A");
  git("commit", "-q", "-m", "second");
  const second = git("rev-parse", "HEAD");
  if (launcher !== undefined) {
    assert.equal(gitRaw("cat-file", "blob", second + ":" + LAUNCHER), launcher);
  }
  git("tag", "-a", "-m", "v0.2.0", "v0.2.0");
  let third;
  if (moves) {
    // A managed file becomes a seed and a seed becomes managed, contents
    // unchanged.
    write("kit-manifest.txt", common + "a.txt\nrun.sh\nseed keep.txt\nnew.txt\ns1.md\nseed s3.md\n");
    git("add", "-A");
    git("commit", "-q", "-m", "third");
    third = git("rev-parse", "HEAD");
    git("tag", "v0.3.0");
  } else if (forms) {
    write(`${FORMS}/bug.yml`, "bug, changed again\n");
    git("commit", "-q", "-am", "third");
    third = git("rev-parse", "HEAD");
    git("tag", "v0.3.0");
  }
  const bare = path.join(dir, "kit.git");
  git("clone", "-q", "--bare", work, bare);
  const config = path.join(dir, "gitconfig");
  fs.writeFileSync(config, `[url "file://${bare}"]\n\tinsteadOf = https://${SOURCE}.git\n`);
  // A commit on main that no release carries yet: a.txt changes again.
  const unreleased = () => {
    write("a.txt", "a, unreleased\n");
    git("commit", "-q", "-am", "unreleased");
    git("push", "-q", bare, "main");
    return git("rev-parse", "HEAD");
  };
  const after = (...args) => git("--git-dir", bare, ...args);
  return { first, second, third, config, unreleased, after, bare };
}

// Populate the target from the locked commit, then commit its own changes.
function compare(t, kit, lock, agents, { linkLock = false, edit, dirty, install } = {}) {
  const dir = tempDir(t);
  const target = path.join(dir, "target");
  fs.mkdirSync(target);
  const gitRaw = (...args) =>
    execFileSync("git", args, {
      cwd: target,
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_AUTHOR_NAME: "Test",
        GIT_AUTHOR_EMAIL: "test@example.com",
        GIT_COMMITTER_NAME: "Test",
        GIT_COMMITTER_EMAIL: "test@example.com",
      },
    });
  const git = (...args) => gitRaw(...args).trim();
  const put = (file, bytes) => {
    const full = path.join(target, file);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, bytes);
  };
  git("init", "-q", "--template=", "-b", "main");
  git("config", "commit.gpgsign", "false");
  git("config", "core.autocrlf", "false");
  preserveFixtureBytes(target);
  if (lock?.paths?.length) {
    git("fetch", "--quiet", "--no-tags", kit.bare, lock.ref);
    git("checkout", "--quiet", "--detach", "FETCH_HEAD");
  }
  if (agents !== undefined) put("AGENTS.md", agents);
  if (install) {
    install(target);
  } else if (lock !== null) {
    if (lock.paths?.includes(SKILL)) {
      fs.mkdirSync(path.join(target, ".claude/skills"), { recursive: true });
      fs.symlinkSync(LINK_TARGET, path.join(target, LINK));
    }
    const file = ".github/gh-agent-kit.lock";
    const body = typeof lock === "string" ? lock : JSON.stringify(lock);
    put(linkLock ? file + ".real" : file, body);
    if (linkLock) fs.symlinkSync("gh-agent-kit.lock.real", path.join(target, file));
  }
  edit?.(target);
  git("add", "-A");
  git("commit", "-q", "--allow-empty", "-m", "target");
  dirty?.(target);
  const before = git("status", "--short");
  const head = git("rev-parse", "HEAD");
  const output = path.join(dir, "github-output");
  fs.writeFileSync(output, "");
  const temp = path.join(dir, "runner-temp");
  fs.mkdirSync(temp);
  const r = runStep(dir, compareScript, {
    GIT_CONFIG_GLOBAL: kit.config,
    GIT_CONFIG_NOSYSTEM: "1",
    GITHUB_OUTPUT: output,
    RUNNER_TEMP: temp,
  });
  const outputs = Object.fromEntries(
    fs
      .readFileSync(output, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => l.split(/=(.*)/s).slice(0, 2)),
  );
  assert.equal(git("status", "--short"), before, "target status stays the same");
  assert.equal(git("rev-parse", "HEAD"), head, "target HEAD stays the same");
  const reportFile = path.join(temp, "check.out");
  const report = fs.existsSync(reportFile) ? fs.readFileSync(reportFile, "utf8") : "";
  const hasReleaseChanges = fs.existsSync(path.join(temp, "kit-release.out")) &&
    fs.statSync(path.join(temp, "kit-release.out")).size > 0;
  const committedBlob = (file) => gitRaw("cat-file", "blob", head + ":" + file);
  return { ...r, outputs, report, hasReleaseChanges, committedBlob };
}

const FORMS = ".github/ISSUE_TEMPLATE";

const START = "<!-- gh-agent-kit:work-tracking:start -->";
const END = "<!-- gh-agent-kit:work-tracking:end -->";
const BLOCK = `${START}\n\n### Work tracking\n\n- A rule.\n\n${END}\n`;
// As in the kit: the block inside a fenced example, between prose.
const BLOCK_DOC = `# The AGENTS.md block\n\nProse.\n\n\`\`\`markdown\n${BLOCK}\`\`\`\n`;
const agentsWith = (block) =>
  `# Working in this repo\n\n## Project specifics\n\n### Ours\n\nA rule.\n\n${block}`;

const LOCK_AT = (ref, latest = false) => ({
  source: SOURCE,
  ref,
  dirty: false,
  seeds: ["s1.md", latest ? "s3.md" : "s2.md"],
  paths: [WORKFLOW, SKILL, "a.txt", "run.sh", latest ? "new.txt" : "gone.txt", "keep.txt", "s1.md", latest ? "s3.md" : "s2.md"],
});

test("the compare step reports each changed, added and removed file", (t) => {
  const kit = kitFixture(t);
  const r = compare(t, kit, LOCK_AT(kit.first));
  assert.equal(r.status, 0, r.stderr);
  assert.equal(
    r.stdout,
    [
      "updated    a.txt",
      "updated    run.sh",
      "added      new.txt",
      "added      s3.md",
      "removed    gone.txt",
      "",
    ].join("\n"),
  );
  assert.deepEqual(r.outputs, {
    state: "behind",
    ref: kit.second,
    tag: "v0.2.0",
    locked_ref: kit.first,
    upgrade: "yes",
    source: SOURCE,
  });
});

test("the compare step reports a file moving between seed and managed", (t) => {
  const kit = kitFixture(t, { moves: true });
  const r = compare(t, kit, {
    source: SOURCE,
    ref: kit.second,
    dirty: false,
    seeds: ["s1.md", "s3.md"],
    paths: [WORKFLOW, SKILL, "a.txt", "run.sh", "keep.txt", "new.txt", "s1.md", "s3.md"],
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "updated    keep.txt\nupdated    s1.md\n");
  assert.deepEqual(r.outputs, {
    state: "behind",
    ref: kit.third,
    tag: "v0.3.0",
    locked_ref: kit.second,
    upgrade: "yes",
    source: SOURCE,
  });
});

test("the compare step leaves out the kit's issue forms when the lock keeps its own", (t) => {
  const kit = kitFixture(t, { forms: true });
  // With the kit's forms, a changed, added and dropped form each count.
  const withKit = compare(t, kit, {
    ...LOCK_AT(kit.first),
    paths: [...LOCK_AT(kit.first).paths, `${FORMS}/bug.yml`, `${FORMS}/old.yml`],
  });
  assert.equal(withKit.status, 0, withKit.stderr);
  assert.equal(
    withKit.stdout,
    [
      "updated    a.txt",
      "updated    run.sh",
      "added      new.txt",
      "added      s3.md",
      `updated    ${FORMS}/bug.yml`,
      `added      ${FORMS}/task.yml`,
      "removed    gone.txt",
      `removed    ${FORMS}/old.yml`,
      "",
    ].join("\n"),
  );
  // With its own, as install.sh --issue-forms=own records it, none does.
  const own = compare(t, kit, { ...LOCK_AT(kit.first), issue_forms: "own" });
  assert.equal(own.status, 0, own.stderr);
  assert.equal(
    own.stdout,
    [
      "updated    a.txt",
      "updated    run.sh",
      "added      new.txt",
      "added      s3.md",
      "removed    gone.txt",
      "",
    ].join("\n"),
  );
  assert.equal(own.outputs.state, "behind");
  // A form an own lock lists, by hand, is not reported when dropped either.
  const listed = compare(t, kit, {
    ...LOCK_AT(kit.first),
    issue_forms: "own",
    paths: [...LOCK_AT(kit.first).paths, `${FORMS}/old.yml`],
  });
  assert.equal(listed.status, 0, listed.stderr);
  assert.equal(listed.stdout, own.stdout);
  // A release that changed only a form leaves such a lock current.
  const current = {
    source: SOURCE,
    ref: kit.second,
    dirty: false,
    seeds: ["s1.md", "s3.md"],
    paths: [WORKFLOW, SKILL, "a.txt", "run.sh", "keep.txt", "new.txt", "s1.md", "s3.md"],
  };
  const formsOnly = compare(t, kit, { ...current, issue_forms: "own" });
  assert.equal(formsOnly.status, 0, formsOnly.stderr);
  assert.equal(formsOnly.stdout, "");
  assert.deepEqual(formsOnly.outputs, {
    state: "current",
    ref: kit.third,
    tag: "v0.3.0",
    locked_ref: kit.second,
    upgrade: "yes",
    source: SOURCE,
  });
  const formsDrift = compare(t, kit, { ...current, issue_forms: "own" }, undefined, {
    edit(target) {
      fs.appendFileSync(path.join(target, "a.txt"), "local edit\n");
    },
  });
  assert.equal(formsDrift.status, 0, formsDrift.stderr);
  assert.equal(formsDrift.report, localReport("changed    a.txt"));
  assert.equal(formsDrift.outputs.upgrade, "yes");
  const posted = notice(t, {
    state: formsDrift.outputs.state, updates: formsDrift.hasReleaseChanges, issues: [],
    upgrade: formsDrift.outputs.upgrade, lockedRef: formsDrift.outputs.locked_ref, report: formsDrift.report,
  });
  assert.equal(posted.status, 0, posted.stderr);
  assert.ok(posted.writes[0].includes("title=Review gh-agent-kit installation"));
  const kitForms = compare(t, kit, {
    ...current,
    issue_forms: "kit",
    paths: [...current.paths, `${FORMS}/bug.yml`, `${FORMS}/task.yml`],
  });
  assert.equal(kitForms.status, 0, kitForms.stderr);
  assert.equal(kitForms.stdout, `updated    ${FORMS}/bug.yml\n`);
  assert.equal(kitForms.outputs.state, "behind");
});

test("the compare step reports a missing or differing Work tracking block", (t) => {
  const kit = kitFixture(t, { block: true });
  const atRelease = {
    source: SOURCE,
    ref: kit.second,
    dirty: false,
    seeds: ["s1.md", "s3.md"],
    paths: [WORKFLOW, SKILL, "a.txt", "run.sh", "keep.txt", "new.txt", "s1.md", "s3.md"],
  };
  // The release's block, as install.sh writes it: current.
  const same = compare(t, kit, atRelease, agentsWith(BLOCK));
  assert.equal(same.status, 0, same.stderr);
  assert.equal(same.stdout, "");
  assert.equal(same.outputs.state, "current");
  // An edit inside the markers, no AGENTS.md, an AGENTS.md without the
  // block, or the block only inside fenced code each count.
  const cases = [
    [agentsWith(BLOCK.replace("A rule.", "A rule, edited.")), "updated"],
    [undefined, "missing"],
    [agentsWith(""), "missing"],
    [agentsWith("```markdown\n" + BLOCK + "```\n"), "missing"],
  ];
  for (const [agents, verb] of cases) {
    const r = compare(t, kit, atRelease, agents);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, `${verb.padEnd(11)}AGENTS.md (Work tracking block)\n`);
    assert.equal(r.outputs.state, "behind");
  }
  // Behind a release that adds the block, it is listed after the files.
  const behind = compare(t, kit, LOCK_AT(kit.first), agentsWith(""));
  assert.equal(behind.status, 0, behind.stderr);
  assert.match(behind.stdout, /^removed {4}gone\.txt\nmissing {4}AGENTS\.md \(Work tracking block\)\n$/m);
  // Two blocks, markers out of order, or a block inside a fence that an
  // inner fence of fewer backticks does not close are no block install.sh
  // would accept, so they count too.
  for (const [agents, verb] of [
    [agentsWith(BLOCK + "\n" + BLOCK), "updated"],
    [agentsWith(`${END}\n${START}\n`), "updated"],
    [agentsWith("````md\n```\n" + BLOCK + "````\n"), "missing"],
    // A block inside a tilde fence, or inside a fence that a line of the
    // other character, or one with text after its backticks, does not
    // close; a tilde fence whose info string has a backtick.
    [agentsWith("~~~\n" + BLOCK + "~~~\n"), "missing"],
    [agentsWith("```md\n~~~\n" + BLOCK + "```\n"), "missing"],
    [agentsWith("```md\n``` x\n" + BLOCK + "```\n"), "missing"],
    [agentsWith("~~~ a`b\n" + BLOCK + "~~~\n"), "missing"],
    // A second end or a second start after the block, or a start or an
    // end alone.
    [agentsWith(BLOCK + END + "\n"), "updated"],
    [agentsWith(BLOCK + START + "\n"), "updated"],
    [agentsWith(START + "\n"), "updated"],
    [agentsWith(END + "\n"), "updated"],
  ]) {
    const r = compare(t, kit, atRelease, agents);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, `${verb.padEnd(11)}AGENTS.md (Work tracking block)\n`);
  }
  // Backticks with a backtick after them open no fence, so a block after
  // them is found.
  const notFence = compare(t, kit, atRelease, agentsWith("``` not`a fence\n\n" + BLOCK));
  assert.equal(notFence.status, 0, notFence.stderr);
  assert.equal(notFence.stdout, "");
  // A lock or an AGENTS.md that is a symlink is not read: no lock is
  // nothing to check, and no AGENTS.md is a missing block.
  const linkedLock = compare(t, kit, atRelease, undefined, { linkLock: true });
  assert.equal(linkedLock.status, 0, linkedLock.stderr);
  assert.match(linkedLock.stdout, /::notice::no \.github\/gh-agent-kit\.lock in this repository/);
  assert.deepEqual(linkedLock.outputs, {});
  // A lock past the release is current, its block included: going back
  // is not an update.
  const unreleased = kit.unreleased();
  const past = compare(
    t,
    kit,
    { ...atRelease, ref: unreleased },
    agentsWith(BLOCK.replace("A rule.", "A rule, edited.")),
  );
  assert.equal(past.status, 0, past.stderr);
  assert.equal(past.stdout, "");
  assert.equal(past.outputs.state, "current");
});

test("the compare step reads no AGENTS.md through a symlink", (t) => {
  const kit = kitFixture(t, { block: true });
  const linked = compare(t, kit, LOCK_AT(kit.second, true), undefined, {
    edit(target) {
      fs.writeFileSync(path.join(target, "elsewhere.md"), agentsWith(BLOCK));
      fs.symlinkSync("elsewhere.md", path.join(target, "AGENTS.md"));
    },
  });
  assert.equal(linked.status, 0, linked.stderr);
  assert.equal(linked.stdout, "missing    AGENTS.md (Work tracking block)\n");
});

// A fence inside the block is the block's: its lines are compared too.
test("the compare step keeps a fence inside the block", (t) => {
  const block = `${START}\n\n### Work tracking\n\n\`\`\`sh\nnpm test\n\`\`\`\n\n${END}\n`;
  const kit = kitFixture(t, { block: true, blockDoc: `# The block\n\n\`\`\`\`markdown\n${block}\`\`\`\`\n` });
  const lock = { ...LOCK_AT(kit.second, true), seeds: ["s1.md", "s3.md"], paths: [WORKFLOW, SKILL, "a.txt", "run.sh", "keep.txt", "new.txt", "s1.md", "s3.md"] };
  const same = compare(t, kit, lock, agentsWith(block));
  assert.equal(same.status, 0, same.stderr);
  assert.equal(same.stdout, "");
  const edited = compare(t, kit, lock, agentsWith(block.replace("npm test", "npm run x")));
  assert.equal(edited.stdout, "updated    AGENTS.md (Work tracking block)\n");
});

// What install.sh writes is what the compare step accepts: the kit's real
// block, installed into AGENTS.md files with and without a final newline
// and with a closed fence before the block's place, compares as current.
test("the compare step finds the block install.sh writes current", (t) => {
  const kit = kitFixture(t, { block: true, blockDoc: fs.readFileSync(path.join(root, "docs/agents-md-block.md"), "utf8") });
  for (const agents of [
    "# Working in this repo\n\n## Project specifics\n\n### Ours\n\nA rule.\n",
    "# Working in this repo\n\n## Project specifics\n\nA rule.",
    "# W\n\n## Project specifics\n\n~~~sh\n## not a heading\n~~~\n\n## Later\n\nText.\n",
  ]) {
    const target = tempDir(t);
    execFileSync("git", ["init", "-q", target], { env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" } });
    fs.writeFileSync(path.join(target, "AGENTS.md"), agents);
    const out = execFileSync("bash", [path.join(root, "install.sh"), target], {
      encoding: "utf8",
      env: { ...process.env, KIT_ALLOW_DIRTY: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
    });
    assert.match(out, /^added {6}AGENTS\.md \(Work tracking block\)$/m);
    const installed = fs.readFileSync(path.join(target, "AGENTS.md"), "utf8");
    const r = compare(
      t,
      kit,
      {
        source: SOURCE,
        ref: kit.second,
        dirty: false,
        seeds: ["s1.md", "s3.md"],
        paths: [WORKFLOW, SKILL, "a.txt", "run.sh", "keep.txt", "new.txt", "s1.md", "s3.md"],
      },
      installed,
    );
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, "", installed);
    assert.equal(r.outputs.state, "current");
  }
});

test("the compare step checks no block for a release without one", (t) => {
  const kit = kitFixture(t);
  const r = compare(t, kit, LOCK_AT(kit.second, true), agentsWith(""));
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "");
  assert.equal(r.outputs.state, "current");
});

test("the compare step finds a lock at the latest release current", (t) => {
  const kit = kitFixture(t);
  const r = compare(t, kit, LOCK_AT(kit.second, true));
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "");
  assert.deepEqual(r.outputs, {
    state: "current",
    ref: kit.second,
    tag: "v0.2.0",
    locked_ref: kit.second,
    upgrade: "no",
    source: SOURCE,
  });
});

test("the compare step ignores what the default branch has past the latest release", (t) => {
  const kit = kitFixture(t);
  const unreleased = kit.unreleased();
  // At the release, the unreleased change to a.txt is not reported.
  const atRelease = compare(t, kit, LOCK_AT(kit.second, true));
  assert.equal(atRelease.status, 0, atRelease.stderr);
  assert.equal(atRelease.stdout, "");
  assert.equal(atRelease.outputs.state, "current");
  // Behind the release, the files are compared with the release, not main.
  const behind = compare(t, kit, LOCK_AT(kit.first));
  assert.equal(behind.status, 0, behind.stderr);
  assert.match(behind.stdout, /^updated {4}a\.txt$/m);
  assert.deepEqual(
    { ref: behind.outputs.ref, tag: behind.outputs.tag },
    { ref: kit.second, tag: "v0.2.0" },
  );
  // Past the release (installed from main), going back is not an update.
  const past = compare(t, kit, LOCK_AT(unreleased, true));
  assert.equal(past.status, 0, past.stderr);
  assert.equal(past.stdout, "");
  assert.deepEqual(past.outputs, {
    state: "current",
    ref: kit.second,
    tag: "v0.2.0",
    locked_ref: unreleased,
    upgrade: "no",
    source: SOURCE,
  });
});

test("local edits are reported at, before and past the latest release", (t) => {
  const kit = kitFixture(t);
  const past = kit.unreleased();
  for (const ref of [kit.first, kit.second, past]) {
    const latest = ref !== kit.first;
    let workingFile;
    const r = compare(t, kit, LOCK_AT(ref, latest), undefined, {
      edit(target) {
        fs.appendFileSync(path.join(target, "a.txt"), "local edit\n");
        fs.unlinkSync(path.join(target, "keep.txt"));
        fs.chmodSync(path.join(target, "run.sh"), latest ? 0o755 : 0o644);
      },
      dirty(target) {
        // An uncommitted repair and new edit must not affect the report.
        fs.writeFileSync(path.join(target, "keep.txt"), "keep\n");
        workingFile = path.join(target, latest ? "new.txt" : "gone.txt");
        fs.writeFileSync(workingFile, "working tree edit\n");
      },
    });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(fs.readFileSync(workingFile, "utf8"), "working tree edit\n");
    assert.equal(r.outputs.state, "behind");
    assert.ok(r.report.endsWith(localReport("changed    a.txt", "changed    run.sh", "missing    keep.txt")), r.report);
    assert.equal(r.report.startsWith("Release changes and Work tracking"), !latest);
    if (ref === past) {
      const posted = notice(t, {
        state: r.outputs.state, updates: false, upgrade: r.outputs.upgrade,
        lockedRef: r.outputs.locked_ref, issues: [], report: r.report,
      });
      assert.equal(posted.status, 0, posted.stderr);
      const body = posted.writes[0].find((arg) => arg.startsWith("body="));
      assert.ok(body.includes("at the locked ref `" + past + "`"));
      assert.doesNotMatch(body, /To update|v1\.2\.3/);
    }
  }
});

test("only uniform line endings are interchangeable for the stable launcher", (t) => {
  const kit = kitFixture(t, { launcher: LAUNCHER_TEXT });
  const lock = LOCK_AT(kit.second, true);
  lock.paths.push(LAUNCHER);
  const crlf = LAUNCHER_TEXT.replaceAll("\n", "\r\n");
  const changed = localReport("changed    " + LAUNCHER);
  for (const [name, text, mode, report] of [
    ["LF", LAUNCHER_TEXT, 0o644, ""],
    ["uniform CRLF", crlf, 0o644, ""],
    ["mixed endings", crlf.replace("\r\n", "\n"), 0o644, changed],
    ["edited content", crlf + "// Edit\r\n", 0o644, changed],
    ["embedded CR", "\r" + crlf, 0o644, changed],
    ["missing final newline", crlf.slice(0, -2), 0o644, changed],
    ["different mode with LF", LAUNCHER_TEXT, 0o755, changed],
    ["different mode with CRLF", crlf, 0o755, changed],
  ]) {
    const r = compare(t, kit, lock, undefined, {
      edit(target) {
        const file = path.join(target, LAUNCHER);
        fs.writeFileSync(file, text);
        fs.chmodSync(file, mode);
      },
    });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.committedBlob(LAUNCHER), text, name);
    assert.equal(r.report, report, name);
    assert.equal(r.outputs.state, report ? "behind" : "current", name);
  }
  const nonLauncher = compare(t, kit, lock, undefined, {
    edit(target) {
      fs.writeFileSync(path.join(target, "keep.txt"), "keep\r\n");
    },
  });
  assert.equal(nonLauncher.status, 0, nonLauncher.stderr);
  assert.equal(nonLauncher.committedBlob("keep.txt"), "keep\r\n");
  assert.equal(nonLauncher.report, localReport("changed    keep.txt"));
  const crlfKit = kitFixture(t, { launcher: crlf });
  const crlfLock = LOCK_AT(crlfKit.second, true);
  crlfLock.paths.push(LAUNCHER);
  const lfTarget = compare(t, crlfKit, crlfLock, undefined, {
    edit(target) {
      fs.writeFileSync(path.join(target, LAUNCHER), LAUNCHER_TEXT);
    },
  });
  assert.equal(lfTarget.status, 0, lfTarget.stderr);
  assert.equal(lfTarget.committedBlob(LAUNCHER), LAUNCHER_TEXT);
  assert.equal(lfTarget.report, "");
});

test("launcher drift uses committed bytes when the checkout differs", (t) => {
  const kit = kitFixture(t, { launcher: "first\r\nlast\r\n" });
  const lock = LOCK_AT(kit.second, true);
  lock.paths.push(LAUNCHER);
  const committed = "first\r\nlast\n";
  const r = compare(t, kit, lock, undefined, {
    edit(target) {
      fs.writeFileSync(path.join(target, LAUNCHER), committed);
    },
    dirty(target) {
      fs.writeFileSync(path.join(target, LAUNCHER), "first\nlast\n");
    },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.committedBlob(LAUNCHER), committed);
  assert.equal(r.report, localReport("changed    " + LAUNCHER));
  assert.equal(r.outputs.state, "behind");
});

test("launcher comparison preserves the final newline state of both blobs", (t) => {
  for (const [before, alternate, addedEnding] of [
    ["first\nlast", "first\r\nlast", "\r\n"],
    ["first\r\nlast", "first\nlast", "\n"],
  ]) {
    const kit = kitFixture(t, { launcher: before });
    const lock = LOCK_AT(kit.second, true);
    lock.paths.push(LAUNCHER);
    for (const [text, expected] of [
      [before, ""],
      [alternate, ""],
      [alternate + addedEnding, localReport("changed    " + LAUNCHER)],
    ]) {
      const r = compare(t, kit, lock, undefined, {
        edit(target) {
          fs.writeFileSync(path.join(target, LAUNCHER), text);
        },
      });
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.report, expected, JSON.stringify({ before, text }));
    }
  }
});

test("launcher comparison rejects ambiguous CRCRLF conversion and preserves embedded CR", (t) => {
  for (const [before, alternate, expected] of [
    ["first\r\r\nlast\r\n", "first\r\nlast\n", localReport("changed    " + LAUNCHER)],
    ["first\r\nlast\n", "first\r\r\nlast\r\n", localReport("changed    " + LAUNCHER)],
    ["first\r\nlast\n", "first\nlast\r\n", localReport("changed    " + LAUNCHER)],
    ["fi\rrst\r\nlast\r\n", "fi\rrst\nlast\n", ""],
  ]) {
    const kit = kitFixture(t, { launcher: before });
    const lock = LOCK_AT(kit.second, true);
    lock.paths.push(LAUNCHER);
    for (const [text, report] of [[before, ""], [alternate, expected]]) {
      const r = compare(t, kit, lock, undefined, {
        edit(target) {
          fs.writeFileSync(path.join(target, LAUNCHER), text);
        },
      });
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.report, report, JSON.stringify({ before, text }));
    }
  }
});

test("only real workflow SHA pins and their version annotations are ignored", (t) => {
  const kit = kitFixture(t);
  const lock = LOCK_AT(kit.second, true);
  const bumped = WORKFLOW_TEXT.replace(PIN_LINE, PIN_LINE.replace(SHA, "b".repeat(40)).replace("v1.0.0", "v2.0.0"));
  const changed = localReport("changed    " + WORKFLOW);
  for (const [text, mode, report] of [
    [bumped, 0o644, ""],
    [WORKFLOW_TEXT.replace("actions/another@" + SHA + " # v3.0.0-rc.1+first", "actions/another@" + "c".repeat(40) + " # v4.0.0-beta.4+second"), 0o644, ""],
    [WORKFLOW_TEXT.replace("v1.0.0", "v2.0.0"), 0o644, changed],
    [bumped.replace("v3.0.0", "v4.0.0"), 0o644, changed],
    [bumped, 0o755, changed],
    [bumped.replace("runs-on: ubuntu-latest", "runs-on: ubuntu-slim"), 0o644, changed],
    [bumped.replace(ACTION, "actions/another"), 0o644, changed],
    [bumped.replace("# v2.0.0", "# v2.0.0 changed comment"), 0o644, changed],
    [bumped.replace("          " + PIN_LINE, "          " + PIN_LINE.replace(SHA, "c".repeat(40))), 0o644, changed],
    [WORKFLOW_TEXT.replace(PIN_LINE, "uses: " + ACTION + "@<SHA> # <VERSION>"), 0o644, changed],
    [bumped.trimEnd(), 0o644, changed],
  ]) {
    const r = compare(t, kit, lock, undefined, {
      edit(target) {
        const file = path.join(target, WORKFLOW);
        fs.writeFileSync(file, text);
        fs.chmodSync(file, mode);
      },
    });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.report, report, text);
    assert.equal(r.outputs.state, report ? "behind" : "current");
  }
});

test("a bump to the second action on a YAML flow line is ignored", (t) => {
  const first = "actions/first@" + SHA;
  const second = "actions/second@" + SHA;
  const workflow = "jobs:\n  example:\n    runs-on: ubuntu-latest\n    steps: [{uses: " + first + "}, {uses: " + second + "}]\n";
  const kit = kitFixture(t, { workflow });
  const bumped = workflow.replace(second, "actions/second@" + "b".repeat(40));
  for (const [text, expected] of [
    [bumped, ""],
    [bumped.replace("actions/second", "actions/replacement"), localReport("changed    " + WORKFLOW)],
  ]) {
    const r = compare(t, kit, LOCK_AT(kit.second, true), undefined, {
      edit(target) {
        fs.writeFileSync(path.join(target, WORKFLOW), text);
      },
    });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.report, expected);
  }
});

test("a pin bump before an implicit flow sequence closes is ignored", (t) => {
  const workflow = "jobs:\n  example:\n    runs-on: ubuntu-latest\n    steps: [uses: actions/example@" + SHA + "]\n";
  const kit = kitFixture(t, { workflow });
  const r = compare(t, kit, LOCK_AT(kit.second, true), undefined, {
    edit(target) {
      fs.writeFileSync(path.join(target, WORKFLOW), workflow.replace(SHA, "c".repeat(40)));
    },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.report, "");
});

test("release changes are separate from incorrect clean lock membership", (t) => {
  const kit = kitFixture(t);
  const lock = LOCK_AT(kit.first);
  lock.paths = lock.paths.filter((p) => !["gone.txt", "keep.txt", "s1.md"].includes(p));
  lock.paths.push("repository.txt");
  const r = compare(t, kit, lock);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.report, releaseReport(
    "updated    a.txt",
    "updated    run.sh",
    "added      new.txt",
    "added      s3.md",
    "removed    gone.txt (old lock lacks the manifest spelling; repair inventory or remove by hand before updating)",
  ) + localReport(
    "unlisted   gone.txt (missing from the lock)",
    "unlisted   keep.txt (missing from the lock)",
    "unlisted   s1.md (missing from the lock)",
    "unexpected repository.txt (listed in the lock but absent from the locked kit)",
  ));
});

test("the locked manifest exempts seed content and own forms from local drift", (t) => {
  const kit = kitFixture(t, { forms: true });
  const lock = LOCK_AT(kit.third, true);
  delete lock.seeds; // Older installer locks did not have this field.
  lock.issue_forms = "own";
  lock.paths.push(FORMS + "/bug.yml", FORMS + "/task.yml");
  const local = compare(t, kit, lock, undefined, {
    edit(target) {
      fs.appendFileSync(path.join(target, "s1.md"), "repository instructions\n");
      fs.unlinkSync(path.join(target, "s3.md"));
      fs.appendFileSync(path.join(target, FORMS, "bug.yml"), "repository form\n");
      fs.unlinkSync(path.join(target, FORMS, "task.yml"));
    },
  });
  assert.equal(local.status, 0, local.stderr);
  assert.equal(local.report, localReport("missing    s3.md"));
});

test("clean lock inventories and seed destinations are checked", (t) => {
  const kit = kitFixture(t, { forms: true });
  const lock = LOCK_AT(kit.third, true);
  lock.issue_forms = "own";
  lock.paths = lock.paths.filter((p) => p !== SKILL);
  const r = compare(t, kit, lock, undefined, {
    edit(target) {
      fs.unlinkSync(path.join(target, "s1.md"));
      fs.symlinkSync("s3.md", path.join(target, "s1.md"));
      fs.unlinkSync(path.join(target, "s3.md"));
      fs.mkdirSync(path.join(target, "s3.md"));
      fs.writeFileSync(path.join(target, "s3.md", "entry"), "obstruction\n");
    },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.report, localReport(
    "unlisted   " + SKILL + " (missing from the lock)",
    "changed    s1.md (seed must be a regular file)",
    "changed    s3.md (seed must be a regular file)",
  ) + linksReport("missing    " + LINK + " (check installer preview)"));
});

test("dot and repeated separator aliases work across locks and manifests", (t) => {
  const kit = kitFixture(t, { aliases: true, forms: true });
  const lock = LOCK_AT(kit.first);
  lock.issue_forms = "own";
  lock.paths = lock.paths.map((p) => p === SKILL ? "./.agents//skills/./example/SKILL.md" : "././" + p);
  lock.paths.push(".github//ISSUE_TEMPLATE/./bug.yml");
  const r = compare(t, kit, lock, undefined, {
    edit(target) {
      fs.appendFileSync(path.join(target, WORKFLOW), "# local edit\n");
      fs.appendFileSync(path.join(target, "s1.md"), "# repository seed content\n");
      fs.appendFileSync(path.join(target, FORMS, "bug.yml"), "# repository form\n");
    },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.report, releaseReport(
    "updated    a.txt",
    "updated    run.sh",
    "added      new.txt",
    "added      s3.md",
    "removed    gone.txt (old lock lacks the manifest spelling; repair inventory or remove by hand before updating)",
  ) + localReport("changed    " + WORKFLOW));
});

test("a differently spelled clean lock entry cannot hide a missing skill link", (t) => {
  const kit = kitFixture(t);
  const lock = LOCK_AT(kit.second, true);
  lock.paths = lock.paths.map((p) => p === SKILL ? "./" + p : p);
  const r = compare(t, kit, lock);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.report, linksReport("missing    " + LINK + " (check installer preview)"));
});

test("dirty lock extras report missing paths and skill links without a baseline", (t) => {
  const kit = kitFixture(t, { forms: true });
  const lock = LOCK_AT(kit.third, true);
  lock.dirty = true;
  lock.issue_forms = "own";
  lock.paths = lock.paths.filter((p) => p !== "keep.txt");
  lock.paths.push("./extras/missing.txt", "extras/present.txt", ".agents/skills/extra/SKILL.md", ".agents//skills/./alias/SKILL.md", FORMS + "/extra.yml");
  const r = compare(t, kit, lock, undefined, {
    edit(target) {
      fs.unlinkSync(path.join(target, "keep.txt"));
      fs.appendFileSync(path.join(target, "a.txt"), "local edit\n");
      fs.mkdirSync(path.join(target, "extras"));
      fs.writeFileSync(path.join(target, "extras", "present.txt"), "local file\n");
    },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.report, localReport(
    "changed    a.txt",
    "missing    extras/missing.txt (absent from the locked kit)",
    "unchecked  extras/present.txt (absent from the locked kit)",
    "missing    .agents/skills/extra/SKILL.md (absent from the locked kit)",
    "missing    .agents/skills/alias/SKILL.md (absent from the locked kit)",
  ) + linksReport("missing    .claude/skills/extra (check installer preview)"));
});

test("dirty-only managed files use their available Git contents and modes", (t) => {
  const kit = kitFixture(t, { trackedExtras: true });
  const lock = LOCK_AT(kit.second, true);
  lock.dirty = true;
  lock.paths.push("docs/agents-md-block.md", ".github/workflows/extra.yml", "extra-mode.sh");
  const r = compare(t, kit, lock, undefined, {
    edit(target) {
      fs.appendFileSync(path.join(target, "docs/agents-md-block.md"), "local edit\n");
      fs.chmodSync(path.join(target, "extra-mode.sh"), 0o644);
      fs.writeFileSync(path.join(target, ".github/workflows/extra.yml"), WORKFLOW_TEXT.replace(SHA, "b".repeat(40)));
    },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.report, localReport("changed    docs/agents-md-block.md", "changed    extra-mode.sh"));
});

test("dirty seed markers control local checks without changing release ownership", (t) => {
  const kit = kitFixture(t);
  const lock = LOCK_AT(kit.first);
  lock.dirty = true;
  lock.seeds = ["./a.txt", "extras/present.md", "extras/missing.md", "extras/obstructed.md"];
  lock.paths.push(...lock.seeds.slice(1));
  const r = compare(t, kit, lock, undefined, {
    edit(target) {
      fs.appendFileSync(path.join(target, "a.txt"), "new seed content\n");
      fs.appendFileSync(path.join(target, "s1.md"), "edited managed content\n");
      fs.mkdirSync(path.join(target, "extras"));
      fs.writeFileSync(path.join(target, "extras/present.md"), "local seed\n", { mode: 0o755 });
      fs.symlinkSync("present.md", path.join(target, "extras/obstructed.md"));
    },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.report, releaseReport(
    "updated    a.txt",
    "updated    run.sh",
    "added      new.txt",
    "added      s3.md",
    "removed    gone.txt",
  ) + localReport(
    "changed    s1.md",
    "missing    extras/missing.md (seed; absent from the locked kit)",
    "changed    extras/obstructed.md (seed must be a regular file)",
  ));
});

test("an explicit empty dirty seed list differs from a legacy lock without seeds", (t) => {
  const kit = kitFixture(t);
  const lock = LOCK_AT(kit.second, true);
  lock.dirty = true;
  lock.seeds = [];
  const options = {
    edit(target) {
      fs.appendFileSync(path.join(target, "s1.md"), "local edit\n");
    },
  };
  const empty = compare(t, kit, lock, undefined, options);
  assert.equal(empty.status, 0, empty.stderr);
  assert.equal(empty.report, localReport("changed    s1.md"));

  delete lock.seeds;
  const legacy = compare(t, kit, lock, undefined, options);
  assert.equal(legacy.status, 0, legacy.stderr);
  assert.equal(legacy.report, "");
});

test("a dirty install without a committed manifest still checks its recorded paths and links", (t) => {
  const kit = kitFixture(t);
  const tree = kit.after("hash-object", "-t", "tree", "-w", "/dev/null");
  const ref = kit.after("commit-tree", tree, "-m", "no tracked kit files");
  kit.after("update-ref", "refs/heads/no-manifest", ref);
  const lock = { source: SOURCE, ref, dirty: true, paths: ["missing.txt", SKILL] };
  const r = compare(t, kit, lock, undefined, {
    edit(target) {
      fs.unlinkSync(path.join(target, LINK));
    },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.report, localReport(
    "No committed kit manifest was available at the locked ref. Release changes could not be checked.",
    "missing    missing.txt (absent from the locked kit)",
    "missing    " + SKILL + " (absent from the locked kit)",
  ) + linksReport("missing    " + LINK + " (check installer preview)"));
});

test("an empty release manifest produces only actual managed removals", (t) => {
  const kit = kitFixture(t, { emptyLatest: true });
  const r = compare(t, kit, LOCK_AT(kit.first));
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.report, releaseReport(
    "removed    " + WORKFLOW,
    "removed    " + SKILL,
    "removed    a.txt",
    "removed    run.sh",
    "removed    gone.txt",
    "removed    keep.txt",
  ));
});

test("a diverged release notice distinguishes restore from migration", (t) => {
  const kit = kitFixture(t);
  const other = kit.after("commit-tree", kit.first + "^{tree}", "-m", "different release lineage");
  kit.after("tag", "v0.3.0", other);
  const r = compare(t, kit, LOCK_AT(kit.second, true));
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.outputs.upgrade, "diverged");
  const posted = notice(t, {
    state: r.outputs.state, upgrade: r.outputs.upgrade, lockedRef: r.outputs.locked_ref,
    issues: [], report: r.report,
  });
  assert.equal(posted.status, 0, posted.stderr);
  const body = posted.writes[0].find((arg) => arg.startsWith("body="));
  assert.match(body, /have diverged. Restoring local files leaves the release differences/);
  assert.match(body, /review and remove dropped kit files by hand/);
  assert.match(body, /Remove their obsolete kit-owned skill links and preserve custom links\./);
  assert.doesNotMatch(body, /To update/);
});

test("missing skill links and links needing manual repair have their own section", (t) => {
  const kit = kitFixture(t);
  for (const [replacement, expected] of [
    [null, "missing    " + LINK + " (check installer preview)"],
    ["another-link", "changed    " + LINK + " (repair by hand)"],
    [LINK_TARGET + "\n", "changed    " + LINK + " (repair by hand)"],
    ["directory", "blocked    " + LINK + " (repair parent by hand)"],
  ]) {
    const r = compare(t, kit, LOCK_AT(kit.second, true), undefined, {
      edit(target) {
        const file = path.join(target, LINK);
        fs.unlinkSync(file);
        if (replacement === "directory") {
          fs.rmdirSync(path.dirname(file));
          fs.mkdirSync(path.join(target, "elsewhere"));
          fs.symlinkSync(LINK_TARGET, path.join(target, "elsewhere", "example"));
          fs.symlinkSync("../elsewhere", path.dirname(file));
        } else if (replacement !== null) {
          fs.symlinkSync(replacement, file);
        }
      },
    });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.report, linksReport(expected));
    assert.equal(r.outputs.state, "behind");
  }
});

test("the notice includes every section when the release changes fill its list", (t) => {
  const kit = kitFixture(t, { many: true });
  const r = compare(t, kit, LOCK_AT(kit.first), undefined, {
    edit(target) {
      fs.unlinkSync(path.join(target, "a.txt"));
      fs.unlinkSync(path.join(target, LINK));
    },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /new-64\.txt/);
  assert.doesNotMatch(r.report, /new-64\.txt/);
  assert.match(r.report, /…\nSee the run log for the remaining entries/);
  assert.doesNotMatch(r.report, /\uFFFD/);
  assert.ok(Buffer.byteLength(r.report) < 17_000);
  assert.ok(r.report.endsWith(localReport("missing    a.txt") + linksReport("missing    " + LINK + " (check installer preview)")));
  const updated = notice(t, {
    state: r.outputs.state,
    report: r.report,
    issues: [{ number: 12, pull_request: null, user: bot, body: MARKER }],
  });
  assert.equal(updated.status, 0, updated.stderr);
  assert.equal(updated.writes.length, 1);
  assert.ok(updated.writes[0].some((arg) => arg.includes(r.report.trimEnd())));
  const body = updated.writes[0].find((arg) => arg.startsWith("body="));
  assert.ok(Buffer.byteLength(body) < 65_536);
});

test("a local-only notice uses a local-differences title", (t) => {
  const report = localReport("changed    a.txt") + linksReport("changed    " + LINK + " (repair by hand)");
  const r = notice(t, { state: "behind", updates: false, issues: [], report });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.writes.length, 1);
  assert.ok(r.writes[0].includes("title=Review gh-agent-kit installation"));
  assert.ok(r.writes[0].some((arg) => arg.includes(report.trimEnd())));
  assert.ok(r.writes[0].some((arg) => arg.includes("Correct executable-bit differences that persist after installation by hand.")));
});

test("real installs stay current with action pin bumps or a uniform CRLF launcher", (t) => {
  const dir = tempDir(t);
  const clone = path.join(dir, "kit");
  const config = path.join(dir, "gitconfig");
  const git = (...args) => execFileSync("git", args, {
    encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" },
  });
  git("clone", "--quiet", "--", root, clone);
  git("-C", clone, "tag", "v999.0.0");
  fs.writeFileSync(config, '[url "file://' + clone + '"]\n\tinsteadOf = https://github.com/bydradev/gh-agent-kit.git\n');
  const install = (target, allowDirty = false) => {
    execFileSync("bash", [path.join(clone, "install.sh"), target], {
      env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", KIT_ALLOW_DIRTY: allowDirty ? "1" : "0" },
    });
  };
  for (const edit of [undefined, (target) => {
    const file = path.join(target, ".github/workflows/kit-update-check.yml");
    const actual = fs.readFileSync(file, "utf8");
    const bumped = actual.replace(/(uses: actions\/checkout@)[0-9a-f]{40} # v[0-9.]+/, "$1" + "b".repeat(40) + " # v99.0.0");
    assert.notEqual(bumped, actual);
    fs.writeFileSync(file, bumped);
  }, (target) => {
    const file = path.join(target, LAUNCHER);
    const crlf = fs.readFileSync(file, "utf8").replaceAll(/\r?\n/g, "\r\n");
    fs.writeFileSync(file, crlf);
    install(target);
    assert.equal(fs.readFileSync(file, "utf8"), crlf);
  }]) {
    const r = compare(t, { config }, null, agentsWith(""), { install, edit });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.report, "");
    assert.equal(r.outputs.state, "current");
  }

  // A fresh install neither links this alias nor reads the final line.
  const manifest = path.join(clone, "kit-manifest.txt");
  const skill = ".agents/skills/github-pr-review/SKILL.md";
  const aliasedManifest = fs.readFileSync(manifest, "utf8").trimEnd()
    .replace(skill, "./.agents//skills/./github-pr-review/SKILL.md");
  fs.writeFileSync(manifest, aliasedManifest + "\nREADME.md");
  git("-C", clone, "-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false",
    "commit", "-qam", "installer manifest edge cases");
  git("-C", clone, "tag", "v999.0.1");
  const fresh = compare(t, { config }, null, agentsWith(""), {
    install(target) {
      install(target);
      assert.ok(fs.existsSync(path.join(target, skill)));
      assert.ok(!fs.existsSync(path.join(target, ".claude/skills/github-pr-review")));
      assert.ok(!fs.existsSync(path.join(target, "README.md")));
    },
  });
  assert.equal(fresh.status, 0, fresh.stderr);
  assert.equal(fresh.report, "");
  assert.equal(fresh.outputs.state, "current");

  // Swap real seed markers without changing the committed baseline.
  const promoted = ".github/security-review-instructions.md";
  const seeded = ".github/scripts/sync-labels.sh";
  const beforeDirty = fs.readFileSync(manifest, "utf8");
  fs.writeFileSync(manifest, beforeDirty.replace("seed " + promoted, promoted).replace("\n" + seeded, "\nseed " + seeded));
  const dirty = compare(t, { config }, null, agentsWith(""), {
    install(target) {
      fs.mkdirSync(path.join(target, ".github/scripts"), { recursive: true });
      fs.writeFileSync(path.join(target, seeded), "# repository seed\n");
      install(target, true);
      assert.equal(fs.readFileSync(path.join(target, seeded), "utf8"), "# repository seed\n");
      fs.appendFileSync(path.join(target, promoted), "\nCommitted local edit.\n");
    },
  });
  assert.equal(dirty.status, 0, dirty.stderr);
  assert.equal(dirty.report, localReport("changed    " + promoted));

});

test("the compare step takes the highest vX.Y.Z tag as the latest release", (t) => {
  const kit = kitFixture(t);
  const unreleased = kit.unreleased();
  // Neither a pre-release, a tag of another form nor one that sorts
  // first as text is the latest release.
  kit.after("tag", "v0.10.0-rc.1", unreleased);
  kit.after("tag", "release-9", unreleased);
  kit.after("tag", "v0.9.9", kit.first);
  const old = compare(t, kit, LOCK_AT(kit.second, true));
  assert.equal(old.status, 0, old.stderr);
  assert.equal(old.outputs.tag, "v0.9.9");
  assert.equal(old.outputs.ref, kit.first);
  // The lock is past v0.9.9's commit, so it is current.
  assert.equal(old.outputs.state, "current");
  kit.after("tag", "v0.10.0", unreleased);
  const r = compare(t, kit, {
    ...LOCK_AT(kit.second, true),
    seeds: ["s1.md", "s3.md"],
    paths: [WORKFLOW, SKILL, "a.txt", "run.sh", "keep.txt", "new.txt", "s1.md", "s3.md"],
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "updated    a.txt\n");
  assert.deepEqual(r.outputs, {
    state: "behind",
    ref: unreleased,
    tag: "v0.10.0",
    locked_ref: kit.second,
    upgrade: "yes",
    source: SOURCE,
  });
});

test("the compare step warns and stops when the kit has no release", (t) => {
  const kit = kitFixture(t);
  for (const tag of ["v0.1.0", "v0.2.0"]) kit.after("tag", "-d", tag);
  kit.after("tag", "v0.3.0-rc.1", kit.second);
  const r = compare(t, kit, LOCK_AT(kit.first));
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /::warning::https:\/\/github\.com\/acme\/kit has no release/);
  assert.deepEqual(r.outputs, {});
});

test("the compare step says so when the lock's ref is not in the kit's history", (t) => {
  const kit = kitFixture(t);
  const r = compare(t, kit, { ...LOCK_AT("0123456789abcdef0123456789abcdef01234567"), paths: [] });
  assert.equal(r.status, 0, r.stderr);
  assert.match(
    r.stdout,
    /The lock's ref 0123456789abcdef0123456789abcdef01234567 is not in the kit's history, so local differences could not be checked/,
  );
  assert.equal(r.outputs.state, "behind");
});

test("the compare step checks the lock before it fetches anything", (t) => {
  const kit = kitFixture(t);
  const none = compare(t, kit, null);
  assert.equal(none.status, 0, none.stderr);
  assert.match(none.stdout, /::notice::no \.github\/gh-agent-kit\.lock in this repository/);
  assert.deepEqual(none.outputs, {});
  for (const [lock, message] of [
    [
      { ...LOCK_AT(kit.first), source: "https://evil.example/kit" },
      /the lock's source .* is not github\.com\/<owner>\/<repo>/,
    ],
    [{ ...LOCK_AT(kit.first.slice(0, 12)), paths: [] }, /the lock's ref .* is not a full commit id/],
  ]) {
    const r = compare(t, kit, lock);
    assert.equal(r.status, 1);
    assert.match(r.stdout, message);
    assert.deepEqual(r.outputs, {});
  }
});

test("the compare step warns and stops when it cannot fetch the kit", (t) => {
  const kit = kitFixture(t);
  const missing = path.join(tempDir(t), "missing.git");
  fs.writeFileSync(kit.config, `[url "file://${missing}"]\n\tinsteadOf = https://${SOURCE}.git\n`);
  const r = compare(t, kit, LOCK_AT(kit.first));
  assert.equal(r.status, 0, r.stderr);
  assert.match(
    r.stdout,
    /::warning::could not fetch https:\/\/github\.com\/acme\/kit; the update check reads only a public repository/,
  );
  assert.doesNotMatch(r.stdout, /KIT_READ_TOKEN|add-mask/);
  // It stops there: nothing is read from a kit it did not fetch.
  assert.doesNotMatch(r.stdout, /has no release/);
  assert.deepEqual(r.outputs, {});
});

// The notice step against the stub gh.
const ISSUES = "^api --method GET repos/acme/widgets/issues -f state=open";
const MARKER = "<!-- kit-update-check -->";
const bot = { login: "github-actions[bot]" };
const lookAlike = {
  number: 5,
  pull_request: null,
  user: { login: "someone" },
  body: `${MARKER}\nnot ours`,
};

function notice(t, {
  state,
  issues,
  updates = true,
  upgrade = updates ? "yes" : "no",
  lockedRef = "e".repeat(40),
  report = releaseReport("updated    a.txt", "added      new.txt"),
  remainingLabels = [{ name: "needs-operator" }],
}) {
  const dir = tempDir(t);
  const temp = path.join(dir, "runner-temp");
  fs.mkdirSync(temp);
  fs.writeFileSync(path.join(temp, "check.out"), report);
  if (updates) fs.writeFileSync(path.join(temp, "kit-release.out"), "updated    a.txt\n");
  const stub = stubGh(dir, [
    { match: ISSUES, json: issues },
    { match: "^api --method DELETE .*?/labels/in-progress", json: remainingLabels },
    { match: "^api --method (POST|PATCH) ", stdout: "" },
  ]);
  const r = runStep(dir, noticeScript, {
    PATH: `${stub.bin}${path.delimiter}${process.env.PATH}`,
    GH_STUB_RULES: stub.rulesFile,
    GH_STUB_LOG: stub.log,
    REPO: "acme/widgets",
    STATE: state,
    KIT_REF: "f".repeat(40),
    LOCKED_REF: lockedRef,
    UPGRADE: upgrade,
    KIT_TAG: "v1.2.3",
    KIT_SOURCE: SOURCE,
    RUN_URL: "https://github.com/acme/widgets/actions/runs/1",
    RUNNER_TEMP: temp,
  });
  const calls = fs
    .readFileSync(stub.log, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l).args);
  return { ...r, writes: calls.filter((a) => /^(POST|PATCH|DELETE)$/.test(a[2])) };
}

test("the notice step opens one issue when behind and none is open", (t) => {
  // A look-alike by someone else and a pull request are not the notice.
  const r = notice(t, {
    state: "behind",
    issues: [lookAlike, { number: 6, pull_request: {}, user: bot, body: MARKER }],
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.writes.length, 1);
  const [args] = r.writes;
  assert.deepEqual(args.slice(0, 4), ["api", "--method", "POST", "repos/acme/widgets/issues"]);
  assert.ok(args.includes("labels[]=needs-operator"));
  assert.ok(args.includes("title=Update gh-agent-kit to v1.2.3"));
  const body = args.find((a) => a.startsWith(`body=${MARKER}\n`));
  assert.ok(body, "the body starts with the marker");
  assert.match(body, /Review the installer preview and remove obsolete kit files it leaves behind by hand/);
  assert.match(body, /Save copies of any custom seeds and local edits before applying previewed replacements or removals/);
  assert.match(body, /selected kit may manage a path previously installed as a seed/);
  assert.match(body, /An install would replace ordinary edits to managed files/);
  assert.match(body, /refuses an edited `\.github\/scripts\/review-local\.mjs` or an obstructing symlink or directory/);
  assert.match(body, /Work tracking block the installer cannot place/);
  assert.match(body, /Checked github\.com\/acme\/kit at the locked ref `e{40}`/);
  assert.match(body, /~~~text\nRelease changes and Work tracking\nupdated {4}a\.txt\nadded {6}new\.txt\n~~~/);
  assert.match(body, /To update, check out v1\.2\.3/);
});

test("the notice step updates the open notice instead of opening another", (t) => {
  const r = notice(t, {
    state: "behind",
    issues: [lookAlike, { number: 12, pull_request: null, user: bot, body: `${MARKER}\nold` }],
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.writes.length, 1);
  assert.deepEqual(r.writes[0].slice(0, 4), [
    "api",
    "--method",
    "PATCH",
    "repos/acme/widgets/issues/12",
  ]);
});

test("the notice step closes the open notice once current", (t) => {
  const r = notice(t, {
    state: "current",
    issues: [{ number: 12, pull_request: null, user: bot, body: `${MARKER}\nold` }],
  });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(
    r.writes.map((a) => a.slice(0, 4).join(" ")),
    [
      "api --method POST repos/acme/widgets/issues/12/comments",
      "api --method PATCH repos/acme/widgets/issues/12",
    ],
  );
  assert.ok(r.writes[0].some((a) => a.includes("no differences requiring a notice for github.com/acme/kit")));
  assert.ok(r.writes[1].includes("state=closed"));
  assert.ok(r.writes[1].includes("state_reason=completed"));
});

test("the notice closes a claimed issue only after removing its in-progress label", (t) => {
  const issues = [{ number: 12, user: bot, body: MARKER, labels: [{ name: "needs-operator" }, { name: "in-progress" }] }];
  const r = notice(t, { state: "current", issues });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(
    r.writes.map((a) => a.slice(0, 4).join(" ")),
    [
      "api --method DELETE repos/acme/widgets/issues/12/labels/in-progress",
      "api --method POST repos/acme/widgets/issues/12/comments",
      "api --method PATCH repos/acme/widgets/issues/12",
    ],
  );
  const stale = notice(t, { state: "current", issues, remainingLabels: [{ name: "in-progress" }] });
  assert.equal(stale.status, 1);
  assert.equal(stale.writes.length, 1);
  assert.match(stale.stdout, /the notice still has its in-progress label/);
});

test("the notice step leaves a look-alike alone and writes nothing when current", (t) => {
  const r = notice(t, { state: "current", issues: [lookAlike] });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.writes, []);
});

test("the notice step takes only a bot issue that starts with the marker, one without a body included", (t) => {
  const r = notice(t, {
    state: "behind",
    issues: [
      { number: 3, pull_request: null, user: bot, body: null },
      { number: 4, pull_request: null, user: bot, body: "Another of the bot's issues" },
      { number: 8, pull_request: null, user: bot, body: `Not first: ${MARKER}` },
    ],
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.writes.length, 1);
  assert.deepEqual(r.writes[0].slice(0, 4), ["api", "--method", "POST", "repos/acme/widgets/issues"]);
});
