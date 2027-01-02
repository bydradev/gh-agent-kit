// The model steps when the runner signals them (#146). The runner ends a
// step it cancels, or one whose runner is shutting down, by signalling the
// step's shell alone: SIGINT, then SIGTERM 7.5 s later, then a kill. Each
// of the eight model steps, read from its workflow and run with bash
// against a stub CLI that runs until it
// is stopped, is sent one signal to its shell's pid, as the runner sends
// it: the step stops the CLI and everything it started within the 7.5 s,
// prints one annotation that names the signal and its class, and exits
// with 128 plus the signal's number. The classifier's helpers are tested
// on their own first.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { MODELS } from "./helpers/opencode.mjs";
import { tempDir } from "./helpers/server.mjs";
import {
  modelErrorGuard,
  progressReporter,
  publicContentGuard,
  runStep,
  spawnStep,
  stepScript,
} from "./helpers/workflow.mjs";

// bash with the classifier sourced, running `script`.
function guard(t, script) {
  const temp = path.join(tempDir(t), "runner-temp");
  modelErrorGuard(temp);
  return spawnSync(
    "bash",
    [
      "--noprofile",
      "--norc",
      "-eo",
      "pipefail",
      "-c",
      `. "$RUNNER_TEMP/model-error-guard.sh"\n${script}`,
    ],
    {
      encoding: "utf8",
      env: { PATH: process.env.PATH, RUNNER_TEMP: temp },
      timeout: 20000,
    },
  );
}

test("model_signal names the signal of a status 128 plus its number, and nothing else", (t) => {
  const r = guard(
    t,
    'for s in 143 137 130 129 0 1 124 128 193 255 "" x 14x; do printf "%s=%s\\n" "$s" "$(model_signal "$s")"; done',
  );
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(
    r.stdout,
    [
      "143=, ended by SIGTERM",
      "137=, ended by SIGKILL",
      "130=, ended by SIGINT",
      "129=, ended by SIGHUP",
      "0=",
      "1=",
      "124=",
      "128=",
      "193=",
      "255=",
      "=",
      "x=",
      "14x=",
    ].join("\n") + "\n",
  );
});

test("model_wait gives its command's status, and a command that ends its own process group leaves the step running", (t) => {
  const r = guard(
    t,
    [
      "s=0; model_wait sh -c 'exit 7' || s=$?; echo \"status $s\"",
      // A CLI that signals its whole group, as the issue first supposed
      // OpenCode did: the step's shell is not in that group.
      's=0; model_wait sh -c \'kill -TERM 0; sleep 5\' || s=$?; echo "status $s$(model_signal "$s")"',
      // A shell function runs its last command through $model_exec.
      'f() { ${model_exec:-} sh -c \'echo "$$" > "$RUNNER_TEMP/pid"; exit 3\'; }',
      's=0; model_wait f > "$RUNNER_TEMP/out" || s=$?; echo "function $s $model_exec."',
      'echo "pid=$model_pid."',
    ].join("\n"),
  );
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.stdout, "status 7\nstatus 143, ended by SIGTERM\nfunction 3 .\npid=.\n");
});

// Review R1-04: a signal while workflow commands are stopped resumes them
// first, so the annotation is one. R1-05: a signal between a command's
// start and model_pid finds the command in $!.
test("model_traps resumes workflow commands before its annotation, and model_stop finds a command just started", (t) => {
  const r = guard(
    t,
    [
      "model_traps",
      'stop=abc123; echo "::stop-commands::$stop"',
      "(sleep 0.5; kill -TERM $$) &",
      "model_wait sleep 30",
    ].join("\n"),
  );
  assert.equal(r.status, 143, r.stdout + r.stderr);
  assert.equal(r.stdout, "::stop-commands::abc123\n::abc123::\n" + stopped("SIGTERM") + "\n");
  const started = guard(
    t,
    [
      // As model_wait has it once the command has started and before
      // model_pid: model_last is the background command before it.
      "model_last=${!:-}",
      "set -m; sleep 30 & set +m",
      'pid=$!; model_stop; sleep 0.2; kill -0 "$pid" 2>/dev/null && echo alive || echo gone',
      // With no command starting, $! (the one before) is left alone.
      "unset model_last; set -m; sleep 30 & set +m",
      'pid=$!; model_stop; kill -0 "$pid" 2>/dev/null && echo alive || echo gone; kill "$pid"',
    ].join("\n"),
  );
  assert.equal(started.status, 0, started.stdout + started.stderr);
  assert.equal(started.stdout, "gone\nalive\n");
});

// Review R2-01: the CLI and the model-list server share one 3 s deadline, so
// two that ignore SIGTERM are both killed inside the runner's 7.5 s.
// R1-03: a descendant in a group of its own below a child in a group of
// its own is killed too, once its ancestor is.
test("model_stop ends model_wait's command and model_also under one deadline, and their descendants' groups", (t) => {
  const dir = tempDir(t);
  const pids = path.join(dir, "pids");
  // A process that ignores SIGTERM, with a child in a group of its own
  // whose own child leads another: their pids in pids.
  const tree = path.join(dir, "tree.js");
  fs.writeFileSync(
    tree,
    `const { spawn } = require("node:child_process");
const fs = require("node:fs");
process.on("SIGTERM", () => {});
const [, , file, depth] = process.argv;
if (Number(depth) > 0) {
  const child = spawn(process.execPath, [__filename, file, String(Number(depth) - 1)], { detached: true, stdio: "ignore" });
  child.unref();
}
fs.appendFileSync(file, process.pid + "\\n");
setInterval(() => {}, 1000);
`,
  );
  const started = Date.now();
  const r = guard(
    t,
    [
      "model_traps",
      `set -m; node ${JSON.stringify(tree)} ${JSON.stringify(pids)} 2 & set +m; model_also=$!`,
      `(while [ "$(wc -l < ${JSON.stringify(pids)} 2>/dev/null || echo 0)" -lt 4 ]; do sleep 0.1; done; kill -TERM $$) &`,
      `model_wait node ${JSON.stringify(tree)} ${JSON.stringify(pids)} 0`,
    ].join("\n"),
  );
  const ms = Date.now() - started;
  assert.equal(r.status, 143, r.stdout + r.stderr);
  assert.ok(ms < 7500, `took ${ms} ms`);
  const all = fs.readFileSync(pids, "utf8").trim().split("\n").map(Number);
  assert.equal(all.length, 4, all.join(" "));
  for (let i = 0; i < 20 && all.some((p) => !gone(p)); i++) spawnSync("sleep", ["0.1"]);
  assert.deepEqual(
    all.filter((p) => !gone(p)),
    [],
  );
});

// Review R3-01: a process in the step's own group (the model-list server)
// that exits on SIGTERM and leaves its child running: the child, in the
// step's group too, is killed by its pid.
test("model_stop kills a child model_also leaves behind in the step's own group", (t) => {
  const dir = tempDir(t);
  const pid = path.join(dir, "child");
  const r = guard(
    t,
    [
      "model_traps",
      `bash -c '/bin/sleep 60 & echo $! > ${JSON.stringify(pid)}; wait' & model_also=$!`,
      `(while [ ! -s ${JSON.stringify(pid)} ]; do sleep 0.1; done; kill -TERM $$) &`,
      "model_wait sleep 30",
    ].join("\n"),
  );
  assert.equal(r.status, 143, r.stdout + r.stderr);
  const child = Number(fs.readFileSync(pid, "utf8"));
  for (let i = 0; i < 20 && !gone(child); i++) spawnSync("sleep", ["0.1"]);
  assert.ok(gone(child), `child ${child} outlived the step`);
});

// The runner's SIGTERM 7.5 s after its SIGINT, or any second signal,
// does not cut the cleanup or the annotation short.
test("a second signal while the step stops its model is ignored", (t) => {
  const r = guard(
    t,
    [
      "model_traps",
      "(sleep 0.5; kill -INT $$; sleep 1; kill -TERM $$) &",
      "model_wait bash -c \"trap '' TERM; sleep 30\"",
    ].join("\n"),
  );
  assert.equal(r.status, 130, r.stdout + r.stderr);
  assert.equal(r.stdout, stopped("SIGINT") + "\n");
});

// --- The steps -------------------------------------------------------

// Review R1-07: a result the CLI was killed while writing is no result,
// and the line names the signal.
test("a Claude Code result cut off by a kill is no result, and the line names the signal", (t) => {
  for (const step of CLAUDE) {
    const s = claudeStep(t, step, "stop");
    fs.writeFileSync(s.cli.stub, `#!/bin/bash\nprintf '{"type":"res'\nexit 137\n`);
    const r = runStep(s.dir, s.script, s.env);
    assert.equal(r.status, 1, step[1] + r.stdout + r.stderr);
    const errors = r.stdout.split("\n").filter((l) => l.startsWith("::error::"));
    assert.deepEqual(
      errors,
      ["::error::Claude Code exited with status 137, ended by SIGKILL and no result; cause: other"],
      step[1],
    );
  }
});

const SIGNALS = { SIGINT: 2, SIGTERM: 15 };
const stopped = (signal) =>
  `::error::the step was stopped by ${signal}, which the runner sends when it shuts down or the job is cancelled; cause: runner shutdown or cancel`;
const gone = (pid) => {
  try {
    process.kill(pid, 0);
    return false;
  } catch {
    return true;
  }
};
const sleepFor = (ms) => new Promise((r) => setTimeout(r, ms));

function readReadyPids(file) {
  let record;
  try {
    record = fs.readFileSync(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  if (!/^[1-9][0-9]* [1-9][0-9]*\n$/.test(record)) return null;
  const pids = record.trimEnd().split(" ").map(Number);
  // process.kill takes a signed 32-bit PID. Zero or a negative PID names a group.
  return pids.every((pid) => pid <= 0x7fffffff) ? pids : null;
}

test("PID readiness requires a published record with two valid PIDs", (t) => {
  const pids = path.join(tempDir(t), "pids");
  const staged = pids + ".new";
  assert.equal(readReadyPids(pids), null, "absent");

  fs.writeFileSync(staged, "123 456\n");
  assert.equal(readReadyPids(pids), null, "staged");
  fs.renameSync(staged, pids);
  assert.deepEqual(readReadyPids(pids), [123, 456], "published");

  for (const record of [
    "",
    "123 ",
    "123 4",
    "123 NaN\n",
    "123 456 789\n",
    "123 0\n",
    "123 -1\n",
    "123 2147483648\n",
  ]) {
    fs.writeFileSync(pids, record);
    assert.equal(readReadyPids(pids), null, JSON.stringify(record));
  }
});

// A stub CLI (Claude Code, or OpenCode's run) that answers v2's model list
// on `serve`, or starts a child and waits, writing its own pid and the
// child's to `pids`. On SIGTERM it stops (mode stop), stops a second later
// (late), or ignores it, its child too (ignore), so only a SIGKILL ends
// them. `before`, when given, is a run that comes first: it prints those
// events and exits 0, copying `state` to the state file. With `at`
// "models", it is the model list that runs until it is stopped.
function cliStub(dir, mode, { before, stateFile, at } = {}) {
  const stub = path.join(dir, "cli");
  const pids = path.join(dir, "pids");
  fs.writeFileSync(path.join(dir, "models.txt"), MODELS);
  fs.writeFileSync(
    path.join(dir, "serve.cjs"),
    `const fs = require("node:fs");
const http = require("node:http");
const body = fs.readFileSync(${JSON.stringify(path.join(dir, "models.txt"))}, "utf8");
const server = http.createServer((req, res) => {
  if (req.method === "GET" && req.url === "/api/model") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(body);
    return;
  }
  res.writeHead(404, { "content-type": "application/json" });
  res.end("{}");
});
server.listen(0, "127.0.0.1", () => console.log("server listening on http://127.0.0.1:" + server.address().port));
`,
  );
  const onTerm = { stop: "", late: "trap '/bin/sleep 1; exit 0' TERM", ignore: "trap '' TERM" }[
    mode
  ];
  const hold = `${onTerm}
/bin/sleep 60 &
echo "$$ $!" > "${pids}.new" && mv "${pids}.new" "${pids}"
wait
wait`;
  let first = "";
  if (before) {
    fs.writeFileSync(
      path.join(dir, "before.jsonl"),
      before.events.map((e) => JSON.stringify(e)).join("\n") + "\n",
    );
    fs.writeFileSync(path.join(dir, "before-state.json"), JSON.stringify(before.state));
    first = `if [ ! -e "${dir}/ran" ]; then
  : > "${dir}/ran"
  cp "${dir}/before-state.json" "${stateFile}"
  cat "${dir}/before.jsonl"
  exit 0
fi`;
  }
  fs.writeFileSync(
    stub,
    `#!/bin/bash
if [ "$1" = serve ]; then
  if [ ${JSON.stringify(at ?? "")} = "models" ]; then
${hold}
  fi
  exec ${JSON.stringify(process.execPath)} "${path.join(dir, "serve.cjs")}"
fi
${first}
${hold}
`,
    { mode: 0o755 },
  );
  return {
    stub,
    pids: () => readReadyPids(pids),
  };
}

// The step started in its own process group, sent `signal` to its shell's
// pid alone once `ready()` gives the pids that must not outlive it.
async function interrupt(s, signal, ready) {
  const child = spawnStep(s.dir, s.script, s.env);
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (d) => (stdout += d));
  child.stderr.on("data", (d) => (stderr += d));
  const closed = new Promise((resolve) =>
    child.on("close", (code, sig) => resolve([code, sig, Date.now()])),
  );
  try {
    let pids = null;
    for (let i = 0; i < 300 && !(pids = ready()); i++) await sleepFor(100);
    assert.ok(pids, `the step never started its model\n${stdout}\n${stderr}`);
    const sent = Date.now();
    process.kill(child.pid, signal);
    const [status, sig, at] = await Promise.race([
      closed,
      sleepFor(20000).then(() => [null, "hung", Date.now()]),
    ]);
    let left = pids.filter((p) => !gone(p));
    for (let i = 0; i < 20 && left.length; i++) {
      await sleepFor(100);
      left = left.filter((p) => !gone(p));
    }
    return { status, sig, ms: at - sent, stdout, stderr, left };
  } finally {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      // Already gone.
    }
  }
}

function checkStopped(r, signal, label) {
  const all = `${label}\n${r.stdout}\n${r.stderr}`;
  assert.equal(r.sig, null, all);
  assert.equal(r.status, 128 + SIGNALS[signal], all);
  // Before the runner's SIGTERM, 7.5 s after its SIGINT.
  assert.ok(r.ms < 7500, `${label}: took ${r.ms} ms`);
  const errors = r.stdout.split("\n").filter((l) => l.startsWith("::error::"));
  assert.deepEqual(errors, [stopped(signal)], all);
  assert.deepEqual(r.left, [], `${label}: still running: ${r.left.join(" ")}`);
}

// RUNNER_TEMP with the classifier (and for the scan the public-content
// guard and the progress reporter) and the stub CLI.
function base(t, file, mode, options = {}) {
  const dir = tempDir(t);
  const temp = path.join(dir, "runner-temp");
  const input = path.join(temp, "scan-input");
  fs.mkdirSync(input, { recursive: true });
  modelErrorGuard(temp, file);
  if (file === "security-scan.yml") {
    publicContentGuard(t, temp);
    progressReporter(temp);
    for (const f of ["scan-schema.json", "verify-schema.json", "claude-settings.json"])
      fs.writeFileSync(path.join(temp, f), "{}");
    fs.writeFileSync(
      path.join(input, "candidates.json"),
      JSON.stringify({ findings: [{ id: "F1" }] }),
    );
  }
  const cli = cliStub(dir, mode, {
    ...options,
    stateFile: path.join(temp, "agent-kit-state.json"),
  });
  return { dir, temp, input, cli };
}

const MCP = JSON.stringify({
  mcpServers: {
    "agent-kit": { command: "node", args: ["/opt/agent-kit/mcp-server.mjs"], env: {} },
  },
});

const CLAUDE = [
  ["issue-triage.yml", "Run the triage", "TRIAGE"],
  ["pr-review.yml", "Run the review", "REVIEW"],
  ["security-scan.yml", "Run the scan", "SECURITY"],
  ["security-scan.yml", "Verify the candidate findings", "SECURITY"],
];

function claudeStep(t, [file, step, kind], mode) {
  const b = base(t, file, mode);
  return {
    ...b,
    script: stepScript(file, step).replaceAll("/opt/agent-kit/claude", b.cli.stub),
    env: {
      RUNNER_TEMP: b.temp,
      SCAN_INPUT: b.input,
      RESULT: path.join(b.temp, "result.json"),
      HELD: path.join(b.temp, "run-log"),
      CANDIDATES: "1",
      [`KIT_${kind}_PROVIDER`]: "anthropic",
      [`KIT_${kind}_MODEL`]: "the-model",
      [`KIT_${kind}_EFFORT`]: "",
      [`KIT_${kind}_MAX_TURNS`]: "40",
      ANTHROPIC_API_KEY: "ak",
      MCP_CONFIG: MCP,
      PROMPT: "Read the skill.",
    },
  };
}

const sess = (events) => events.map((e) => ({ sessionID: "ses_1", ...e }));
const DONE = sess([
  { type: "step_start", part: { type: "step-start" } },
  { type: "text", part: { type: "text", text: "Done." } },
  {
    type: "step_finish",
    part: {
      reason: "stop",
      cost: 0,
      tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
    },
  },
]);

const OPENCODE_CLI = [
  [
    "issue-triage.yml",
    "Run the triage on OpenCode",
    "TRIAGE",
    "ALLOWED",
    "Read,mcp__agent-kit__comment",
  ],
  [
    "pr-review.yml",
    "Run the review on OpenCode",
    "REVIEW",
    "REVIEW_ALLOWED",
    "Read,mcp__agent-kit__post_report",
  ],
];

function opencodeStep(t, [file, step, kind, allowedName, allowed], mode, options) {
  const b = base(t, file, mode, options);
  return {
    ...b,
    script: stepScript(file, step).replaceAll("/opt/agent-kit/opencode", b.cli.stub),
    env: {
      RUNNER_TEMP: b.temp,
      RESULT: path.join(b.temp, "opencode-events.jsonl"),
      GITHUB_WORKSPACE: b.dir,
      AGENT_KIT_OPENCODE_API_KEY: "ok",
      [allowedName]: allowed,
      MCP_CONFIG: MCP,
      [`KIT_${kind}_MODEL`]: "glm-5.3-flash",
      [`KIT_${kind}_EFFORT`]: "",
      [`KIT_${kind}_MAX_TURNS`]: "40",
      [`KIT_${kind}_TIMEOUT_MINUTES`]: "30",
      PROMPT: "Read the skill.",
    },
  };
}

// The scan's stub CLI: `serve` answers v2's model list at /api/model, and
// `run` holds as a model still running, writing its pid and that of a child
// it starts in a group of its own, as OpenCode starts its tools' processes,
// which it does not stop. On SIGTERM it stops, stops a second later or
// ignores it, as for the CLI. With `at` "models" the model list's server
// never answers; otherwise the run holds until it is stopped.
function scanStep(t, step, mode, at = "run") {
  const b = base(t, "security-scan.yml", mode);
  const stub = path.join(b.dir, "opencode");
  const pids = path.join(b.dir, "server-pids");
  const onTerm = {
    stop: "process.exit(143)",
    late: "setTimeout(() => process.exit(0), 1000)",
    ignore: "",
  }[mode];
  fs.writeFileSync(
    stub,
    `#!/usr/bin/env node
const fs = require("node:fs");
const http = require("node:http");
const { spawn } = require("node:child_process");
const [command, ...rest] = process.argv.slice(2);
const at = ${JSON.stringify(at)};
const hold = () => {
  process.on("SIGTERM", () => { ${onTerm} });
  const child = spawn("/bin/sleep", ["60"], { detached: true, stdio: "ignore" });
  child.unref();
  const pids = ${JSON.stringify(pids)};
  fs.writeFileSync(pids + ".new", process.pid + " " + child.pid + "\\n");
  fs.renameSync(pids + ".new", pids);
};
if (command === "serve") {
  if (at === "models") {
    hold();
    setInterval(() => {}, 1000);
  } else {
    const server = http.createServer((req, res) => {
      if (req.method === "GET" && req.url === "/api/model") {
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(fs.readFileSync(${JSON.stringify(path.join(b.dir, "models.txt"))}, "utf8"));
      }
      res.writeHead(404);
      res.end("{}");
    });
    server.listen(0, "127.0.0.1", () => {
      console.log("server listening on http://127.0.0.1:" + server.address().port);
    });
  }
} else if (command === "run") {
  hold();
  setInterval(() => {}, 1000);
}
`,
    { mode: 0o755 },
  );
  return {
    ...b,
    script: stepScript("security-scan.yml", step).replaceAll("/opt/agent-kit/opencode", stub),
    env: {
      RUNNER_TEMP: b.temp,
      SCAN_INPUT: b.input,
      HELD: path.join(b.temp, "run-log"),
      SCHEMA: path.join(b.temp, step.startsWith("Run") ? "scan-schema.json" : "verify-schema.json"),
      RESULT: path.join(b.temp, "result.json"),
      PROGRESS_PHASE: step.startsWith("Run") ? "scan" : "verification",
      CANDIDATES: "1",
      REPO: "acme/widgets",
      PR: "7",
      AGENT_KIT_OPENCODE_API_KEY: "ok",
      KIT_SECURITY_MODEL: "deepseek-v4.1-flash",
      KIT_SECURITY_EFFORT: "",
      KIT_SECURITY_MAX_TURNS: "40",
      KIT_SECURITY_TIMEOUT_MINUTES: "30",
    },
    ready: () => readReadyPids(pids),
  };
}

// Each step, under each signal, with a CLI that stops at once, one that
// stops a second late and one that only a SIGKILL ends (3 s of grace).
const CASES = [
  ["SIGINT", "stop"],
  ["SIGTERM", "late"],
  ["SIGTERM", "ignore"],
];

describe(
  "a model step the runner signals stops its model and says so",
  { concurrency: true },
  () => {
    for (const step of CLAUDE)
      for (const [signal, mode] of CASES)
        test(`${step[0]}, ${step[1]}: ${signal}, a CLI that ${mode}s`, async (t) => {
          const s = claudeStep(t, step, mode);
          checkStopped(await interrupt(s, signal, s.cli.pids), signal, step[1]);
        });

    for (const step of OPENCODE_CLI)
      for (const [signal, mode] of CASES)
        test(`${step[0]}, ${step[1]}: ${signal}, a CLI that ${mode}s`, async (t) => {
          const s = opencodeStep(t, step, mode);
          checkStopped(await interrupt(s, signal, s.cli.pids), signal, step[1]);
        });

    // The review's second ask for its report runs under timeout, which
    // starts a process group of its own: it is stopped with the CLI.
    for (const [signal, mode] of CASES)
      test(`pr-review.yml, Run the review on OpenCode: ${signal} while it is asked again under timeout, a CLI that ${mode}s`, async (t) => {
        const s = opencodeStep(t, OPENCODE_CLI[1], mode, {
          before: { events: DONE, state: { report: false, inline: 0, issues: 0, comment: false } },
        });
        checkStopped(await interrupt(s, signal, s.cli.pids), signal, "asked again");
        // The first run ended cleanly: the CLI that was stopped was the ask.
        assert.ok(fs.existsSync(path.join(s.dir, "ran")));
      });

    for (const step of ["Run the scan on OpenCode", "Verify the candidate findings on OpenCode"])
      for (const [signal, mode] of CASES)
        test(`security-scan.yml, ${step}: ${signal}, a server that ${mode}s`, async (t) => {
          const s = scanStep(t, step, mode);
          const r = await interrupt(s, signal, s.ready);
          checkStopped(r, signal, step);
        });

    // Review R1-01: before the model's run, while OpenCode lists its models.
    for (const step of OPENCODE_CLI)
      test(`${step[0]}, ${step[1]}: SIGTERM while the models are listed`, async (t) => {
        const s = opencodeStep(t, step, "ignore", { at: "models" });
        checkStopped(await interrupt(s, "SIGTERM", s.cli.pids), "SIGTERM", step[1]);
      });
    for (const step of ["Run the scan on OpenCode", "Verify the candidate findings on OpenCode"])
      test(`security-scan.yml, ${step}: SIGINT at its models`, async (t) => {
        const s = scanStep(t, step, "late", "models");
        checkStopped(await interrupt(s, "SIGINT", s.ready), "SIGINT", `${step} at models`);
      });
  },
);
