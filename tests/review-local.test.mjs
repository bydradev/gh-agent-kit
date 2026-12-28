import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const wrapper = fileURLToPath(new URL("../.github/scripts/review-local.mjs", import.meta.url));
const engine = fileURLToPath(new URL("../.github/scripts/codex-review-local.mjs", import.meta.url));
const repo = "Example-Team/Target.repo";
const tip = "ab".repeat(20);
const branch = "stable/release#1%";
const scannerPath = ".github/scripts/security-scan-local.mjs";
const hostArgs = ["scan", "--hosted", "--repo", repo];
const scanScript = `
// Preserve Unicode byte for byte: \u2603 \u202e \u009f
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
const script = fileURLToPath(import.meta.url);
const args = process.argv.slice(2);
writeFileSync(process.env.SCAN_LOG, JSON.stringify({
  script, cwd: process.cwd(), args, path: process.env.PATH, nodePath: process.env.NODE_PATH,
  hasKey: process.env.OPENAI_API_KEY === "synthetic-provider-key",
  source: readFileSync(script, "base64"),
  mode: statSync(script).mode & 0o777,
  dirMode: statSync(dirname(script)).mode & 0o777,
}));
if (process.env.SCAN_STATUS === "wait") {
  process.on("SIGTERM", () => process.exit(3));
  // Even a broken launcher must not leave a test worker running.
  setTimeout(() => {
    writeFileSync(process.env.SCAN_LOG + ".expired", "");
    process.exit(98);
  }, 15000);
} else if (process.env.SCAN_STATUS === "signal") {
  process.kill(process.pid, "SIGTERM");
} else {
  process.exitCode = Number(process.env.SCAN_STATUS ?? 0);
}
console.log("synthetic scanner stdout");
console.error("synthetic scanner stderr");
`;
const scanBytes = Buffer.from(scanScript);
const blobId = (algorithm) =>
  createHash(algorithm).update(`blob ${scanBytes.length}\0`).update(scanBytes).digest("hex");
const blobOid = blobId("sha1");
const validBlob = { oid: blobOid, byteSize: scanBytes.length };
const validDownload = {
  sha: blobOid,
  size: validBlob.byteSize,
  encoding: "base64",
  content: scanBytes.toString("base64").replace(/.{60}/g, "$&\n"),
};
const validFile = {
  name: "security-scan-local.mjs",
  type: "blob",
  mode: 0o100644,
  object: validBlob,
};
const metadata = (file = validFile, oid = tip) => ({
  data: { repository: { defaultBranchRef: { name: branch, target: { oid, file } } } },
});

function nodeStub(node, source) {
  const quote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";
  return `#!/bin/sh
exec ${quote(node)} --input-type=module -e ${quote(source)} -- "$@"
`;
}

function fixture(t, scenario = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "kit-hosted-test-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, "checkout");
  const bin = join(root, "trusted");
  const work = join(root, "tmp");
  const checkoutBin = join(cwd, "bin");
  const alias = join(root, "alias");
  for (const path of [
    bin,
    work,
    alias,
    join(cwd, ".git"),
    join(cwd, dirname(scannerPath)),
    checkoutBin,
  ])
    mkdirSync(path, { recursive: true });
  const node = join(root, "node with spaces");
  symlinkSync(process.execPath, node);
  const log = join(root, "gh.jsonl");
  const stalledPid = join(root, "stalled.pid");
  const helperPid = join(root, "helper.pid");
  const scanLog = join(root, "scan.json");
  const unsafeLog = join(root, "unexpected");
  const unsafe = `
import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(unsafeLog)}, "unexpected execution");
process.exit(41);
`;
  writeFileSync(join(cwd, scannerPath), unsafe);
  writeFileSync(join(checkoutBin, "gh"), nodeStub(node, unsafe), { mode: 0o700 });
  writeFileSync(join(bin, "git"), nodeStub(node, unsafe), { mode: 0o700 });
  symlinkSync(join(checkoutBin, "gh"), join(alias, "gh"));
  const helper = `
import { renameSync, writeFileSync } from "node:fs";
const marker = ${JSON.stringify(helperPid)};
writeFileSync(marker + ".tmp", String(process.pid));
renameSync(marker + ".tmp", marker);
setTimeout(() => {
  writeFileSync(marker + ".expired", "");
  process.exit(98);
}, 15000);
`;
  const gh = `
import { appendFileSync, renameSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
const args = process.argv.slice(1);
const discovery = args.includes("graphql");
appendFileSync(${JSON.stringify(log)}, JSON.stringify({
  args, cwd: process.cwd(), env: Object.keys(process.env), pid: process.pid,
}) + "\\n");
const scenario = ${JSON.stringify(scenario)};
if (scenario.stall === (discovery ? "discovery" : "download")) {
  process.on("SIGTERM", () => {});
  // A helper retains stdout independently of the GitHub CLI process.
  if (process.platform !== "win32")
    spawn(process.execPath, ["--input-type=module", "-e", ${JSON.stringify(helper)}], {
      stdio: ["ignore", "inherit", "ignore"],
    });
  const marker = ${JSON.stringify(stalledPid)};
  writeFileSync(marker + ".tmp", String(process.pid));
  renameSync(marker + ".tmp", marker);
  // Even a broken launcher must not leave a test worker running.
  setTimeout(() => {
    writeFileSync(marker + ".expired", "");
    process.exit(98);
  }, 15000);
} else {
  const response = discovery
    ? scenario.metadata ?? ${JSON.stringify(metadata(scenario.file))}
    : scenario.download ?? ${JSON.stringify(validDownload)};
  console.log(scenario.invalidJson ? "invalid json" : JSON.stringify(response));
  process.exitCode = scenario.failure === (discovery ? "discovery" : "download") ? 9 : 0;
}
`;
  writeFileSync(join(bin, "gh"), nodeStub(node, gh), { mode: 0o700 });
  const options = {
    cwd,
    env: {
      TMPDIR: work,
      PATH: ["bin", checkoutBin, alias, bin].join(delimiter),
      GH_TOKEN: "synthetic-github-token",
      OPENAI_API_KEY: "synthetic-provider-key",
      ANTHROPIC_API_KEY: "synthetic-provider-key",
      OPENCODE_API_KEY: "synthetic-provider-key",
      CUSTOM_SCAN_KEY: "synthetic-provider-key",
      NODE_PATH: checkoutBin,
    },
    encoding: "utf8",
    timeout: 5000,
    killSignal: "SIGKILL",
  };
  const run = (args = hostArgs, env = {}, script = wrapper) =>
    spawnSync(process.execPath, [script, ...args], {
      ...options,
      env: { ...options.env, ...env },
    });
  const calls = () =>
    existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map(JSON.parse) : [];
  const assertClean = () => {
    assert.deepEqual(readdirSync(work), []);
    assert.equal(existsSync(unsafeLog), false);
  };
  return {
    run,
    options,
    calls,
    assertClean,
    cwd,
    scanLog,
    checkoutBin,
    alias,
    bin,
    work,
    stalledPid,
    helperPid,
  };
}

test("hosted mode fetches from the named base repository and runs only the staged scanner", (t) => {
  const { run, calls, assertClean, cwd, scanLog, checkoutBin, alias, bin, work } = fixture(t);
  const flags = [
    "--pr=42",
    "--base",
    "explicit-base",
    "--head",
    "explicit-head",
    "--provider",
    "openai",
    "--runner=codex",
    "--model",
    "example-model",
    "--effort",
    "high",
    "--max-turns",
    "3",
    "--out",
    "path with spaces.json",
    "--claude",
    "/trusted tools/claude",
    "--opencode",
    "/trusted tools/opencode",
    "--no-fetch",
    "--allow-unpinned",
  ];
  const result = run([...hostArgs, ...flags], { SCAN_LOG: scanLog });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "synthetic scanner stdout\n");
  assert.equal(result.stderr, "synthetic scanner stderr\n");
  const [request, download] = calls();
  assert.equal(calls().length, 2);
  assert.deepEqual(request.args.slice(0, 4), ["api", "--hostname", "github.com", "graphql"]);
  assert.match(request.args[5], /defaultBranchRef \{ name target \{ oid \.\.\. on Commit/);
  assert.ok(request.args[5].includes(`file(path: "${scannerPath}")`));
  assert.deepEqual(request.args.slice(6), ["-f", "owner=Example-Team", "-f", "name=Target.repo"]);
  assert.deepEqual(download.args, [
    "api",
    "--hostname",
    "github.com",
    "--method",
    "GET",
    `repos/${repo}/git/blobs/${blobOid}`,
  ]);
  for (const call of [request, download]) {
    assert.equal(dirname(call.cwd), work);
    assert.ok(call.env.includes("GH_TOKEN"));
    assert.equal(
      call.env.some((name) => name.endsWith("_KEY")),
      false,
    );
  }
  const scanner = JSON.parse(readFileSync(scanLog, "utf8"));
  assert.equal(scanner.script, join(request.cwd, "security-scan-local.mjs"));
  assert.equal(scanner.source, Buffer.from(scanScript).toString("base64"));
  assert.equal(scanner.cwd, cwd);
  assert.deepEqual(scanner.args, ["scan", "--repo", repo, ...flags]);
  assert.equal(scanner.mode, 0o600);
  assert.equal(scanner.dirMode, 0o700);
  assert.equal(scanner.hasKey, true);
  assert.equal(scanner.nodePath, undefined);
  assert.ok(scanner.path.split(delimiter).includes(bin));
  assert.equal(scanner.path.split(delimiter).includes(checkoutBin), false);
  assert.equal(scanner.path.split(delimiter).includes("bin"), false);
  assert.ok(scanner.path.split(delimiter).includes(alias));
  assertClean();
});

test("hosted mode verifies SHA-256 Git blob IDs", (t) => {
  const oid = blobId("sha256");
  const { run, assertClean, scanLog } = fixture(t, {
    file: { ...validFile, object: { ...validBlob, oid } },
    download: { ...validDownload, sha: oid },
  });
  const result = run(hostArgs, { SCAN_LOG: scanLog });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(readFileSync(scanLog, "utf8")).source, scanBytes.toString("base64"));
  assertClean();
});

test("hosted mode requires an explicit repository and the neutral scan prefix", (t) => {
  const { run, calls, assertClean } = fixture(t);
  for (const args of [
    ["scan", "--hosted"],
    ["scan", "--hosted", "--repo", "repo-only"],
    ["scan", "--hosted", "--repo", "Example-Team/.."],
    ["scan", "--hosted", "--repo", "Example-Team/%2e"],
    ["scan", "--hosted", "--repo", "https://github.com/Example-Team/repo"],
    ["scan", "--hosted", "--repo", "Example-Team/repo?ref=other"],
    [...hostArgs, "--repo=Other/Repository"],
    [...hostArgs, "--repo", "Other/Repository"],
    [...hostArgs, "--hosted"],
    ["scan", "--repo", repo],
    ["review", "--hosted", "--repo", repo],
    ["post", "--hosted", "--repo", repo],
  ]) {
    const result = run(args);
    assert.equal(result.status, 3, JSON.stringify(args));
  }
  assert.equal(run(hostArgs, {}, engine).status, 3);
  assert.match(run(["--help"]).stdout, /scan --hosted --repo OWNER\/REPO/);
  assert.doesNotMatch(run(["--help"], {}, engine).stdout, /--hosted/);
  assert.deepEqual(calls(), []);
  assertClean();
});

test("hosted mode refuses a checkout launcher, checkout temporary directory, and checkout gh", (t) => {
  const { run, calls, assertClean, cwd, work, alias, checkoutBin } = fixture(t);
  const localWrapper = join(cwd, "review-local.mjs");
  writeFileSync(localWrapper, readFileSync(wrapper));
  writeFileSync(join(cwd, "codex-review-local.mjs"), readFileSync(engine));
  assert.match(run(hostArgs, {}, localWrapper).stderr, /trusted launcher and engine outside/);
  assert.match(run(hostArgs, { TMPDIR: cwd }).stderr, /temporary directory must be outside/);
  const tempAlias = join(work, "tmp-alias");
  symlinkSync(cwd, tempAlias);
  assert.match(run(hostArgs, { TMPDIR: tempAlias }).stderr, /temporary directory must be outside/);
  rmSync(tempAlias);
  assert.match(
    run(hostArgs, { PATH: ["bin", checkoutBin, alias].join(delimiter) }).stderr,
    /no executable gh found outside/,
  );
  assert.deepEqual(calls(), []);
  assertClean();
});

test("hosted mode rejects invalid GitHub responses and removes temporary files", async (t) => {
  const cases = [
    ["discovery failure", { failure: "discovery" }, 1],
    ["broken JSON", { invalidJson: true }, 1],
    ["no default branch", { metadata: {} }, 1],
    ["GraphQL errors", { metadata: { ...metadata(), errors: [{ message: "unknown" }] } }, 1],
    ["malformed commit", { metadata: metadata(validFile, "other-branch") }, 1],
    ["wrong path", { file: { ...validFile, name: "other.mjs" } }, 1],
    ["wrong type", { file: { ...validFile, type: "tree" } }, 1],
    ["symlink", { file: { ...validFile, mode: 0o120000 } }, 1],
    ["invalid blob ID", { file: { ...validFile, object: { ...validBlob, oid: "main" } } }, 1],
    ["empty file", { file: { ...validFile, object: { ...validBlob, byteSize: 0 } } }, 1],
    ["download failure", { failure: "download" }, 2],
    ["wrong blob ID", { download: { ...validDownload, sha: tip } }, 2],
    [
      "same-size content with the wrong hash",
      {
        download: {
          ...validDownload,
          content: Buffer.from(scanScript.replace("stdout", "stderr")).toString("base64"),
        },
      },
      2,
    ],
    ["wrong size", { download: { ...validDownload, size: 10 } }, 2],
    [
      "malformed base64",
      { download: { ...validDownload, content: validDownload.content + "!" } },
      2,
    ],
    ["truncated file", { download: { ...validDownload, content: "YWJj" } }, 2],
    [
      "blank file",
      {
        file: { ...validFile, object: { ...validBlob, byteSize: 1 } },
        download: { ...validDownload, size: 1, content: "IA==" },
      },
      2,
    ],
  ];
  for (const [name, scenario, count] of cases) {
    await t.test(name, (t) => {
      const { run, calls, assertClean, scanLog } = fixture(t, scenario);
      const result = run(hostArgs, { SCAN_LOG: scanLog });
      assert.equal(result.status, 3, result.stderr);
      assert.match(result.stderr, /Local review: (?:could not|GitHub)/);
      assert.equal(existsSync(scanLog), false);
      assert.equal(calls().length, count);
      assertClean();
    });
  }
});

test("hosted mode times out and removes a stalled GitHub API process", async (t) => {
  const source = readFileSync(engine, "utf8");
  const shortTimeout = source.replace(
    "const HOSTED_API_TIMEOUT_MS = 30_000;",
    "const HOSTED_API_TIMEOUT_MS = 2000;",
  );
  assert.notEqual(shortTimeout, source);
  for (const [phase, count] of [
    ["discovery", 1],
    ["download", 2],
  ]) {
    await t.test(phase, (t) => {
      const { work, run, calls, assertClean, scanLog, stalledPid, helperPid } = fixture(t, {
        stall: phase,
      });
      const localWrapper = join(dirname(work), "review-local.mjs");
      const localEngine = join(dirname(work), "codex-review-local.mjs");
      writeFileSync(localWrapper, readFileSync(wrapper));
      writeFileSync(localEngine, shortTimeout);
      try {
        const result = run(hostArgs, { SCAN_LOG: scanLog }, localWrapper);
        const invoked = calls();
        assert.equal(invoked.length, count);
        const { pid } = invoked.at(-1);
        assert.equal(signalProcess(pid, 0), false);
        assert.equal(result.status, 3, result.stderr);
        assert.match(result.stderr, /request timed out/);
        assert.equal(existsSync(stalledPid + ".expired"), false);
        assertStoppedHelper(helperPid);
        assert.equal(existsSync(scanLog), false);
        assertClean();
      } finally {
        stopMarkedProcesses(stalledPid, helperPid);
      }
    });
  }
});

test("hosted mode preserves scanner statuses and routes all arguments through scan", (t) => {
  const { run, calls, assertClean, scanLog } = fixture(t);
  for (const [status, code] of [
    ["2", 2],
    ["3", 3],
    ["19", 19],
    ["signal", 143],
  ]) {
    const result = run(["scan", "--hosted", `--repo=${repo}`, "post"], {
      SCAN_LOG: scanLog,
      SCAN_STATUS: status,
    });
    assert.equal(result.status, code, result.stderr);
    assert.deepEqual(JSON.parse(readFileSync(scanLog, "utf8")).args, [
      "scan",
      "--repo",
      repo,
      "post",
    ]);
    assertClean();
  }
  assert.equal(calls().length, 8);
});

test(
  "hosted mode forwards an interrupt to the scanner and cleans up",
  { timeout: 5000 },
  async (t) => {
    const { options, assertClean, scanLog } = fixture(t);
    const child = spawn(process.execPath, [wrapper, ...hostArgs], {
      ...options,
      env: { ...options.env, SCAN_LOG: scanLog, SCAN_STATUS: "wait" },
      stdio: ["ignore", "pipe", "ignore"],
    });
    t.after(() => child.kill("SIGTERM"));
    const closed = once(child, "close");
    const ready = await Promise.race([once(child.stdout, "data"), closed]);
    assert.match(String(ready[0]), /synthetic scanner stdout/);
    child.kill("SIGTERM");
    assert.deepEqual(await closed, [3, null]);
    assert.equal(existsSync(scanLog + ".expired"), false);
    assertClean();
  },
);

for (const [phase, count, signal, status] of [
  ["discovery", 1, "SIGINT", 130],
  ["download", 2, "SIGTERM", 143],
]) {
  test(
    `hosted mode interrupts ${phase} before starting the scanner`,
    { timeout: 30000 },
    async (t) => {
      const { options, assertClean, calls, stalledPid, helperPid, scanLog } = fixture(t, {
        stall: phase,
      });
      const ready = () =>
        existsSync(stalledPid) && (process.platform === "win32" || existsSync(helperPid));
      const child = spawn(process.execPath, [wrapper, ...hostArgs], {
        cwd: options.cwd,
        env: { ...options.env, SCAN_LOG: scanLog },
        stdio: "ignore",
      });
      const closed = once(child, "close");
      try {
        for (let attempts = 0; attempts < 650 && child.exitCode === null && !ready(); attempts++)
          await new Promise((resolve) => setTimeout(resolve, 20));
        assert.ok(ready());
        const pid = Number(readFileSync(stalledPid, "utf8"));
        assert.ok(signalProcess(pid, 0));
        if (process.platform !== "win32")
          assert.ok(runningProcess(Number(readFileSync(helperPid, "utf8"))));
        child.kill(signal);
        assert.deepEqual(await closePromptly(closed), [status, null]);
        assert.equal(signalProcess(pid, 0), false);
        assert.equal(existsSync(stalledPid + ".expired"), false);
        assertStoppedHelper(helperPid);
        assert.equal(existsSync(scanLog), false);
        assert.equal(calls().length, count);
        assertClean();
      } finally {
        await cleanUpLauncher(child, closed, () => stopMarkedProcesses(stalledPid, helperPid));
      }
    },
  );
}

function networkFixture(t, request, { timeout = false, sshError, prBase } = {}) {
  const f = fixture(t);
  const dir = dirname(f.work);
  const started = join(dir, "request.json");
  const out = join(dir, "result.json");
  const source = join(dir, "real-scanner.mjs");
  const checkedIn = readFileSync(
    fileURLToPath(new URL(`../${scannerPath}`, import.meta.url)),
    "utf8",
  );
  const deadline = request === "git" ? "GIT_FETCH_TIMEOUT_MS" : "GH_REQUEST_TIMEOUT_MS";
  const scanner = timeout
    ? checkedIn.replace(new RegExp(`const ${deadline} = [0-9_]+;`), `const ${deadline} = 5000;`)
    : checkedIn;
  if (timeout) assert.notEqual(scanner, checkedIn);
  const bytes = Buffer.from(scanner);
  const oid = createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
  writeFileSync(source, bytes);

  // The GitHub fixture serves the real scanner blob. Once that scanner
  // starts, it either stalls on its repository API read or reaches Git.
  const [owner, name] = repo.split("/");
  const pullRequest = {
    number: 7,
    state: "OPEN",
    baseRefName: prBase,
    baseRefOid: tip,
    headRefOid: "cd".repeat(20),
    headRefName: "example-work",
    isDraft: false,
    headRepositoryOwner: { login: owner },
    headRepository: { name },
    author: { login: owner, is_bot: false },
  };
  const stalled = `
process.on("SIGTERM", () => {});
const marker = ${JSON.stringify(started)};
writeFileSync(marker + ".tmp", JSON.stringify({
  pid: process.pid, parent: process.ppid,
}));
renameSync(marker + ".tmp", marker);
// The fixture ends even if a regression prevents cancellation.
setTimeout(() => {
  writeFileSync(marker + ".expired", "");
  process.exit(98);
}, 15000);
`;
  writeFileSync(
    join(f.bin, "gh"),
    nodeStub(
      process.execPath,
      `
import { readFileSync, renameSync, writeFileSync } from "node:fs";
const args = process.argv.slice(1);
if (args.includes("--hostname") && args.includes("graphql")) {
  console.log(JSON.stringify(${JSON.stringify(
    metadata({
      ...validFile,
      object: { oid, byteSize: bytes.length },
    }),
  )}));
} else if (args.includes("repos/${repo}/git/blobs/${oid}")) {
  const bytes = readFileSync(${JSON.stringify(source)});
  console.log(JSON.stringify({
    sha: ${JSON.stringify(oid)}, size: bytes.length, encoding: "base64",
    content: bytes.toString("base64"),
  }));
} else if (args[0] === "pr" && args[1] === "view" && args[2] === "7") {
  console.log(JSON.stringify(${JSON.stringify(pullRequest)}));
} else if (args.includes("repos/${repo}/collaborators/${owner}/permission")) {
  console.log("write");
} else if (args.includes("repos/${repo}")) {
  ${request === "github" ? stalled : 'console.log(JSON.stringify({ owner: { type: "User" }, default_branch: "main" }));'}
} else {
  process.exitCode = 9;
}
`,
    ),
    { mode: 0o700 },
  );

  // Use Git itself for the fetch, with a simulated SSH transport. No
  // network, host credentials or user Git config are needed.
  const git = spawnSync("which", ["git"], { encoding: "utf8" });
  assert.equal(git.status, 0, git.stderr);
  const gitCommand = join(f.bin, "git");
  const realGit = realpathSync(git.stdout.trim());
  const gitInput = join(f.bin, "git-fetch.stdin");
  rmSync(gitCommand);
  if (sshError) {
    mkdirSync(join(f.bin, "git-backend"));
    symlinkSync(realGit, join(f.bin, "git-backend", "git"));
    // Record descriptor 0 at Git's entry point, before Git creates pipes for SSH.
    writeFileSync(
      gitCommand,
      `#!/bin/sh
bin=\${0%/*}
case " $* " in
  *" fetch "*) /bin/cat > "$bin/git-fetch.stdin" || exit $? ;;
esac
exec "$bin/git-backend/git" "$@"
`,
      { mode: 0o700 },
    );
  } else {
    symlinkSync(realGit, gitCommand);
  }
  const ssh = join(f.bin, "ssh");
  writeFileSync(
    ssh,
    nodeStub(
      process.execPath,
      `
import { renameSync, writeFileSync } from "node:fs";
${
  sshError
    ? `writeFileSync(${JSON.stringify(started)}, JSON.stringify({ prompts: process.env.GIT_TERMINAL_PROMPT, stdinIsTTY: Boolean(process.stdin.isTTY) }));
  console.error(${JSON.stringify(sshError)});
  process.exit(128);`
    : stalled
}
`,
    ),
    {
      mode: 0o700,
    },
  );
  Object.assign(f.options.env, {
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_SSH: ssh,
    GIT_SSH_VARIANT: "ssh",
    HOME: dir,
  });
  for (const args of [
    ["init", "-q", "-b", "main"],
    ["remote", "add", "origin", `git@github.com:${repo}.git`],
  ]) {
    const result = spawnSync(git.stdout.trim(), args, f.options);
    assert.equal(result.status, 0, result.stderr);
  }

  return { ...f, out, started, gitInput };
}

function signalProcess(pid, signal) {
  assert.ok(Number.isSafeInteger(pid) && pid > 0, "the fixture must report a positive PID");
  try {
    return process.kill(pid, signal);
  } catch (error) {
    if (error.code === "ESRCH") return false;
    throw error;
  }
}

function runningProcess(pid) {
  if (!signalProcess(pid, 0)) return false;
  // A dead transport may still be waiting for the system to reap it.
  const ps = spawnSync("ps", ["-p", String(pid), "-o", "stat="], { encoding: "utf8" });
  const state = ps.status === 0 ? ps.stdout.trim() : "";
  if (state) return !state.startsWith("Z");
  return signalProcess(pid, 0);
}

function assertStoppedHelper(marker) {
  if (process.platform === "win32") return;
  assert.ok(existsSync(marker), "the stdout-holding helper was started");
  assert.equal(runningProcess(Number(readFileSync(marker, "utf8"))), false);
  assert.equal(existsSync(marker + ".expired"), false);
}

function stopMarkedProcesses(...markers) {
  for (const marker of markers) {
    if (existsSync(marker)) {
      const pid = Number(readFileSync(marker, "utf8"));
      if (runningProcess(pid)) signalProcess(pid, "SIGKILL");
    }
  }
}

async function closePromptly(closed) {
  let deadline;
  try {
    return await Promise.race([
      closed,
      new Promise((_, reject) => {
        deadline = setTimeout(
          () => reject(new Error("the launcher did not close within 10 seconds")),
          10000,
        );
      }),
    ]);
  } finally {
    clearTimeout(deadline);
  }
}

async function cleanUpLauncher(child, closed, stopRequest) {
  child.kill("SIGTERM");
  const force = setTimeout(() => {
    child.kill("SIGKILL");
    child.stdout?.destroy();
    child.stderr?.destroy();
  }, 2000);
  try {
    stopRequest();
  } finally {
    try {
      await closed;
    } finally {
      clearTimeout(force);
    }
  }
}

for (const [request, signal] of [
  ["github", "SIGINT"],
  ["git", "SIGTERM"],
  ["github", null],
  ["git", null],
]) {
  test(
    `the real hosted scanner cleans up a stalled ${request} request after ${signal ?? "its timeout"}`,
    { timeout: 30000 },
    async (t) => {
      const f = networkFixture(t, request, { timeout: !signal });
      const child = spawn(process.execPath, [wrapper, ...hostArgs, "--out", f.out], {
        cwd: f.options.cwd,
        env: f.options.env,
        stdio: ["ignore", "pipe", "pipe"],
      });
      let output = "";
      child.stdout.on("data", (chunk) => (output += chunk));
      child.stderr.on("data", (chunk) => (output += chunk));
      const closed = once(child, "close");
      try {
        for (
          let attempts = 0;
          attempts < 650 && child.exitCode === null && !existsSync(f.started);
          attempts++
        )
          await new Promise((resolve) => setTimeout(resolve, 20));
        assert.ok(existsSync(f.started), output);
        const { pid, parent } = JSON.parse(readFileSync(f.started, "utf8"));
        assert.ok(runningProcess(pid), output);
        assert.ok(runningProcess(parent), output);
        assert.ok(readdirSync(f.work).some((entry) => entry.startsWith("security-scan-local-")));
        if (signal) child.kill(signal);
        assert.deepEqual(await closePromptly(closed), [3, null], output);
        assert.match(output, /The scan did not complete\./);
        assert.equal(runningProcess(pid), false, `the ${request} transport survived: pid ${pid}`);
        assert.equal(runningProcess(parent), false, `its parent survived: pid ${parent}`);
        assert.equal(existsSync(f.started + ".expired"), false);
        const result = JSON.parse(readFileSync(f.out, "utf8"));
        assert.equal(result.completed, false);
        assert.equal(result.eligible, false);
        if (signal) assert.equal(result.error, `interrupted by ${signal}`);
        else if (request === "git")
          assert.equal(
            result.error,
            "git fetch of the default branch from origin failed: request timed out",
          );
        else assert.equal(result.error, "gh request timed out");
        f.assertClean();
      } finally {
        await cleanUpLauncher(child, closed, () => {
          if (existsSync(f.started)) {
            const { pid } = JSON.parse(readFileSync(f.started, "utf8"));
            if (runningProcess(pid)) signalProcess(pid, "SIGKILL");
          }
        });
      }
    },
  );
}

test("the real hosted scan fetch disables terminal prompts and diagnoses SSH host verification failure", (t) => {
  const dummyUrl = "https://fixture:placeholder@example.com/repo";
  const prBase = "maintenance/fixture-base";
  const f = networkFixture(t, "git", {
    prBase,
    sshError: `Host key verification failed. Transport details: ${dummyUrl}`,
  });
  const result = spawnSync(process.execPath, [wrapper, ...hostArgs, "--pr", "7", "--out", f.out], {
    ...f.options,
    timeout: 30000,
    input: "identifiable caller stdin\n",
    env: { ...f.options.env, GIT_TERMINAL_PROMPT: "1" },
  });
  assert.equal(result.status, 3, result.stderr);
  assert.ok(existsSync(f.gitInput), result.stderr);
  assert.equal(readFileSync(f.gitInput, "utf8"), "");
  assert.deepEqual(JSON.parse(readFileSync(f.started, "utf8")), {
    prompts: "0",
    stdinIsTTY: false,
  });
  assert.match(
    result.stderr,
    /git fetch of the pull request base from origin failed: Host key verification failed/,
  );
  assert.equal(result.stderr.includes(prBase), false);
  assert.match(result.stderr, /SSH agent or Git credential helper and verify the SSH host key/);
  assert.doesNotMatch(result.stdout + result.stderr, /placeholder|Transport details/);
  const saved = readFileSync(f.out, "utf8");
  assert.doesNotMatch(saved, /placeholder|Transport details/);
  const scan = JSON.parse(saved);
  assert.equal(scan.completed, false);
  assert.match(
    scan.error,
    /^git fetch of the pull request base from origin failed: Host key verification failed/,
  );
  assert.equal(scan.error.includes(prBase), false);
  assert.match(scan.error, /fetch runs without terminal prompts/);
  f.assertClean();
});
