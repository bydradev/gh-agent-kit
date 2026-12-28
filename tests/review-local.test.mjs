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
  setTimeout(() => process.exit(98), 15000);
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
  const gh = `
import { appendFileSync } from "node:fs";
const args = process.argv.slice(1);
const discovery = args.includes("graphql");
appendFileSync(${JSON.stringify(log)}, JSON.stringify({
  args, cwd: process.cwd(), env: Object.keys(process.env), pid: process.pid,
}) + "\\n");
const scenario = ${JSON.stringify(scenario)};
if (scenario.stall === (discovery ? "discovery" : "download")) {
  process.on("SIGTERM", () => {});
  // Even a broken launcher must not leave a test worker running.
  setTimeout(() => process.exit(98), 15000);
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
  return { run, options, calls, assertClean, cwd, scanLog, checkoutBin, alias, bin, work };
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
    "const HOSTED_API_TIMEOUT_MS = 1000;",
  );
  assert.notEqual(shortTimeout, source);
  for (const [phase, count] of [
    ["discovery", 1],
    ["download", 2],
  ]) {
    await t.test(phase, (t) => {
      const { work, run, calls, assertClean, scanLog } = fixture(t, { stall: phase });
      const localWrapper = join(dirname(work), "review-local.mjs");
      const localEngine = join(dirname(work), "codex-review-local.mjs");
      writeFileSync(localWrapper, readFileSync(wrapper));
      writeFileSync(localEngine, shortTimeout);
      const result = run(hostArgs, { SCAN_LOG: scanLog }, localWrapper);
      const invoked = calls();
      assert.equal(invoked.length, count);
      const { pid } = invoked.at(-1);
      assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
      assert.equal(result.status, 3, result.stderr);
      assert.match(result.stderr, /request timed out/);
      assert.equal(existsSync(scanLog), false);
      assertClean();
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
    assertClean();
  },
);
