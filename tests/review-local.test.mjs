import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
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
const defaultMetadata = {
  data: { repository: { defaultBranchRef: { name: branch, target: { oid: tip } } } },
};
const scanScript = `
import { statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
const script = fileURLToPath(import.meta.url);
const args = process.argv.slice(2);
writeFileSync(process.env.SCAN_LOG, JSON.stringify({
  script, cwd: process.cwd(), args, path: process.env.PATH, nodePath: process.env.NODE_PATH,
  hasKey: process.env.OPENAI_API_KEY === "synthetic-provider-key",
  mode: statSync(script).mode & 0o777,
  dirMode: statSync(dirname(script)).mode & 0o777,
}));
if (process.env.SCAN_STATUS === "wait") {
  process.on("SIGTERM", () => process.exit(3));
  setInterval(() => {}, 1000);
} else if (process.env.SCAN_STATUS === "signal") {
  process.kill(process.pid, "SIGTERM");
} else {
  process.exitCode = Number(process.env.SCAN_STATUS ?? 0);
}
console.log("synthetic scanner stdout");
console.error("synthetic scanner stderr");
`;
const scanBytes = Buffer.from(scanScript);
const validFile = {
  type: "file",
  encoding: "base64",
  size: scanBytes.length,
  content: scanBytes.toString("base64").replace(/.{60}/g, "$&\n"),
};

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
  const log = join(root, "gh.jsonl");
  const scanLog = join(root, "scan.json");
  const unsafeLog = join(root, "unexpected");
  const unsafe = `#!${process.execPath}
require("node:fs").writeFileSync(${JSON.stringify(unsafeLog)}, "unexpected execution");
process.exit(41);
`;
  writeFileSync(join(cwd, scannerPath), unsafe);
  writeFileSync(join(checkoutBin, "gh"), unsafe, { mode: 0o700 });
  writeFileSync(join(bin, "git"), unsafe, { mode: 0o700 });
  symlinkSync(join(checkoutBin, "gh"), join(alias, "gh"));
  const gh = `#!${process.execPath}
const { appendFileSync } = require("node:fs");
const args = process.argv.slice(2);
const discovery = args.includes("graphql");
appendFileSync(${JSON.stringify(log)}, JSON.stringify({
  args, cwd: process.cwd(), env: Object.keys(process.env),
}) + "\\n");
const scenario = ${JSON.stringify(scenario)};
if (discovery ? scenario.discoveryFailure : scenario.downloadFailure) {
  console.log(JSON.stringify(${JSON.stringify(validFile)}));
  process.exitCode = 9;
} else {
  const response = discovery
    ? scenario.metadata ?? ${JSON.stringify(defaultMetadata)}
    : scenario.file ?? ${JSON.stringify(validFile)};
  console.log(scenario.invalidJson ? "invalid json" : JSON.stringify(response));
}
`;
  writeFileSync(join(bin, "gh"), gh, { mode: 0o700 });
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
  const [discovery, download] = calls();
  assert.equal(calls().length, 2);
  assert.deepEqual(discovery.args.slice(0, 4), ["api", "--hostname", "github.com", "graphql"]);
  assert.match(discovery.args[5], /defaultBranchRef \{ name target \{ oid \} \}/);
  assert.deepEqual(discovery.args.slice(6), ["-f", "owner=Example-Team", "-f", "name=Target.repo"]);
  assert.deepEqual(download.args, [
    "api",
    "--hostname",
    "github.com",
    "--method",
    "GET",
    `repos/${repo}/contents/${scannerPath}`,
    "-f",
    `ref=${tip}`,
  ]);
  for (const call of [discovery, download]) {
    assert.equal(dirname(call.cwd), work);
    assert.ok(call.env.includes("GH_TOKEN"));
    assert.equal(
      call.env.some((name) => name.endsWith("_KEY")),
      false,
    );
  }
  const scanner = JSON.parse(readFileSync(scanLog, "utf8"));
  assert.equal(scanner.script, join(download.cwd, "security-scan-local.mjs"));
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

test("hosted discovery and downloads fail closed and remove their temporary files", async (t) => {
  const cases = [
    ["discovery failure", { discoveryFailure: true }, 1],
    ["broken JSON", { invalidJson: true }, 1],
    ["no default branch", { metadata: {} }, 1],
    ["GraphQL errors", { metadata: { ...defaultMetadata, errors: [{ message: "unknown" }] } }, 1],
    [
      "malformed commit",
      {
        metadata: {
          data: {
            repository: {
              defaultBranchRef: { name: branch, target: { oid: "other-branch" } },
            },
          },
        },
      },
      1,
    ],
    ["download failure", { downloadFailure: true }, 2],
    ["wrong type", { file: { ...validFile, type: "dir" } }, 2],
    ["wrong encoding", { file: { ...validFile, encoding: "none" } }, 2],
    ["invalid base64", { file: { ...validFile, content: validFile.content + "!" } }, 2],
    ["empty file", { file: { ...validFile, content: "", size: 0 } }, 2],
    ["blank file", { file: { ...validFile, content: "IAo=", size: 2 } }, 2],
    ["truncated file", { file: { ...validFile, content: "YWJj" } }, 2],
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
