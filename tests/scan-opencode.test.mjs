// security-scan's OpenCode runner (KIT_SECURITY_RUNNER=opencode, the default
// on OpenCode Go): the settings step's runner checks, which steps run on
// each runner, and "Run the scan on OpenCode" and "Verify the candidate
// findings on OpenCode" read from the workflow and run with bash against a
// stub OpenCode CLI. The stub lists its models, serves the two routes the
// steps call on a loopback port behind the password it is given, recording
// each request, and exports the session it was told to.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { FATAL, MARK, PASSING, annotated, hasLine } from "./helpers/model-errors.mjs";
import { LOG_LINE, MODELS, SEEDED, SEED_STATE, readEnv, sleepStub } from "./helpers/opencode.mjs";
import { root, tempDir } from "./helpers/server.mjs";
import { oneError, progressReporter, publicContentGuard, runStep, spawnStep, stepScript, modelErrorGuard } from "./helpers/workflow.mjs";

const FILE = "security-scan.yml";
const workflow = () => fs.readFileSync(path.join(root, ".github/workflows", FILE), "utf8");

function settings(t, env) {
  const dir = tempDir(t);
  const envFile = path.join(dir, "github-env");
  fs.writeFileSync(envFile, "");
  const r = runStep(dir, stepScript(FILE, "Read the scan settings"), { GITHUB_ENV: envFile, ...env });
  return { ...r, env: readEnv(envFile) };
}

test("security-scan.yml: the runner follows the provider unless set, and opencode needs the Go provider", (t) => {
  const unset = settings(t, {});
  assert.equal(unset.status, 0, unset.stdout);
  assert.equal(unset.env.KIT_SECURITY_RUNNER, "claude-code");
  assert.equal(unset.env.KIT_SECURITY_EFFORT, "xhigh");

  // On Go the scan runs in OpenCode's CLI, with no effort level unless set.
  const go = settings(t, { PROVIDER: "opencode-go" });
  assert.equal(go.status, 0, go.stdout);
  assert.equal(go.env.KIT_SECURITY_RUNNER, "opencode");
  assert.equal(go.env.KIT_SECURITY_MODEL, "deepseek-v4.1-flash");
  assert.equal(go.env.KIT_SECURITY_EFFORT, "");
  assert.doesNotMatch(go.stdout, /::warning::/);

  const named = settings(t, { PROVIDER: "opencode-go", RUNNER: "opencode", EFFORT: "max" });
  assert.equal(named.status, 0, named.stdout);
  assert.equal(named.env.KIT_SECURITY_EFFORT, "max");

  const claudeOnGo = settings(t, { PROVIDER: "opencode-go", RUNNER: "claude-code" });
  assert.equal(claudeOnGo.status, 0, claudeOnGo.stdout);
  assert.equal(claudeOnGo.env.KIT_SECURITY_RUNNER, "claude-code");
  assert.match(
    claudeOnGo.stdout,
    /^::warning::the setting KIT_SECURITY_RUNNER is claude-code on OpenCode Go, where Claude Code runs Go's models slower than OpenCode's CLI; the kit recommends leaving it unset \(unset\)$/m,
  );

  // Claude Code named on Anthropic is the plain case: no warning.
  const claude = settings(t, { RUNNER: "claude-code" });
  assert.equal(claude.status, 0, claude.stdout);
  assert.equal(claude.env.KIT_SECURITY_RUNNER, "claude-code");
  assert.doesNotMatch(claude.stdout, /::warning::/);

  for (const [env, message] of [
    [{ RUNNER: "codex" }, /KIT_SECURITY_RUNNER must be claude-code, opencode or unset, not 'codex' \(unset\)/],
    [{ RUNNER: "opencode" }, /KIT_SECURITY_RUNNER is opencode, which needs KIT_SECURITY_PROVIDER set to opencode-go, not 'unset'/],
    [{ PROVIDER: "anthropic", RUNNER: "opencode" }, /needs KIT_SECURITY_PROVIDER set to opencode-go, not 'anthropic'/],
    // The runner is checked first, so a Go model id does not read as a
    // bad Claude model name.
    [{ RUNNER: "opencode", MODEL: "glm-5.3-flash" }, /KIT_SECURITY_RUNNER is opencode, which needs KIT_SECURITY_PROVIDER set to opencode-go/],
  ]) {
    const bad = settings(t, env);
    assert.equal(bad.status, 1, JSON.stringify(env));
    assert.match(bad.stdout, message);
    assert.equal(bad.env.KIT_SECURITY_RUNNER, undefined, JSON.stringify(env));
  }
});

test("security-scan.yml: the settings job passes the runner to the scan job", () => {
  const text = workflow();
  assert.match(text, /^ {8}KIT_SECURITY_RUNNER$/m);
  assert.match(text, /^ {6}KIT_SECURITY_RUNNER: \$\{\{ steps\.pass\.outputs\.KIT_SECURITY_RUNNER \}\}$/m);
  assert.ok(
    text.includes('          echo "KIT_SECURITY_RUNNER=${{ needs.settings.outputs.KIT_SECURITY_RUNNER }}" >> "$GITHUB_ENV"\n'),
  );
  assert.match(text, /^ {10}RUNNER: \$\{\{ env\.KIT_SECURITY_RUNNER \}\}$/m);
});

// Each step's if: as written in the workflow, by name or by id.
function stepIf(name) {
  const lines = workflow().split("\n");
  const start = lines.findIndex((l) => l.trim() === `- name: ${name}` || l.trim() === `- id: ${name}`);
  assert.notEqual(start, -1, name);
  const line = lines.slice(start + 1, start + 3).find((l) => l.trim().startsWith("if: "));
  assert.ok(line, name);
  return line.trim().slice(4);
}

test("security-scan.yml: each runner installs and runs only its own CLI, and .git comes back", () => {
  const notOpencode = "env.RUN != 'false' && env.KIT_SECURITY_RUNNER != 'opencode'";
  const opencode = "env.RUN != 'false' && env.KIT_SECURITY_RUNNER == 'opencode'";
  const candidates = " && env.CANDIDATES != '' && env.CANDIDATES != '0'";
  assert.equal(stepIf("Install subprocess isolation dependencies"), notOpencode);
  assert.equal(stepIf("Install Claude Code"), notOpencode);
  assert.equal(stepIf("Remove the checkout's OpenCode configuration"), opencode);
  assert.equal(stepIf("Install OpenCode"), opencode);
  assert.equal(stepIf("Move .git out of the checkout for OpenCode"), opencode);
  assert.equal(stepIf("scan"), "env.RUN != 'false' && env.KIT_SECURITY_RUNNER == 'claude-code'");
  assert.equal(stepIf("scan_opencode"), opencode);
  assert.equal(stepIf("verify"), "env.RUN != 'false' && env.KIT_SECURITY_RUNNER == 'claude-code'" + candidates);
  assert.equal(stepIf("verify_opencode"), opencode + candidates);
  assert.equal(stepIf("Put .git back in the checkout"), "always() && env.KIT_SECURITY_RUNNER == 'opencode'");
  // The summary runs after either runner's scan.
  assert.equal(
    stepIf("Summarise the scan's findings"),
    "${{ always() && env.RUN != 'false' && (steps.scan.outcome != 'skipped' || steps.scan_opencode.outcome != 'skipped') }}",
  );

  // In order: the inputs are written from .git, the configuration goes
  // before OpenCode first runs, and .git is back before the steps that
  // read it (the record reads the base's commit).
  const text = workflow();
  const at = (name) => {
    const i = text.search(new RegExp(`- (name|id): ${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\n`));
    assert.notEqual(i, -1, name);
    return i;
  };
  const order = [
    "Write the scan's inputs and the model's settings",
    "Remove the checkout's OpenCode configuration",
    "Install OpenCode",
    "Move .git out of the checkout for OpenCode",
    "scan_opencode",
    "verify_opencode",
    "Put .git back in the checkout",
    "Apply the verification",
    "Record the completed scan",
  ];
  for (let i = 1; i < order.length; i++) assert.ok(at(order[i - 1]) < at(order[i]), `${order[i - 1]} before ${order[i]}`);
  // No step between the move and the return calls git.
  const between = text.slice(at("Move .git out of the checkout for OpenCode"), at("Put .git back in the checkout"));
  const scripts = between.split(/\n {6}- /).slice(1);
  for (const step of scripts) assert.doesNotMatch(step.replace(/^\s*#.*$/gm, ""), /\bgit (?!back)/, step.split("\n")[0]);
});

test("security-scan.yml: the OpenCode install is the release the review and triage pin", () => {
  const pin = (file) => {
    const text = fs.readFileSync(path.join(root, ".github/workflows", file), "utf8");
    const at = text.indexOf("- name: Install OpenCode");
    assert.notEqual(at, -1, file);
    const step = text.slice(at, text.indexOf("run: |", at));
    return [step.match(/VERSION: (\S+)/)[1], step.match(/SHA256: (\S+)/)[1]];
  };
  assert.deepEqual(pin(FILE), pin("pr-review.yml"));
  assert.deepEqual(pin(FILE), pin("issue-triage.yml"));
  const script = stepScript(FILE, "Install OpenCode");
  assert.ok(script.indexOf("sha256sum -c -") < script.indexOf("sudo install -o root"));
});

const SCAN_SCHEMA = { type: "object", required: ["files_reviewed", "findings"] };
const FINDINGS = { files_reviewed: 2, findings: [] };
// What the prompt adds, for an answer the workflow can check.
const FINISH = ` Your answer is your last message: one JSON object that fits this JSON schema, with no other text. ${JSON.stringify(SCAN_SCHEMA)}`;

// An assistant message as OpenCode stores it: one step, its cost and
// tokens, and the parts given.
const message = (parts, { cost = 0.01, tokens = {} } = {}) => ({
  info: {
    role: "assistant",
    cost,
    tokens: { input: 10, output: 2, reasoning: 3, cache: { read: 100, write: 1 }, ...tokens },
  },
  parts: [{ type: "step-start" }, ...parts],
});
// The run's two steps, the last one the answer.
const SESSION = {
  info: { id: "ses_1" },
  messages: [
    { info: { role: "user" }, parts: [{ type: "text", text: "Read the skill." }] },
    message([{ type: "tool", tool: "read" }]),
    message([{ type: "text", text: JSON.stringify(FINDINGS) }], { cost: 0.02 }),
  ],
};
// What the message route returns: the run's last message, with the given
// text.
const reply = (text) => ({ status: 200, body: { info: { role: "assistant", finish: "stop" }, parts: [{ type: "text", text }] } });
const ANSWER = reply(JSON.stringify(FINDINGS));
const PROSE = reply("No findings.");

// The step with the CLI replaced by a stub server. `answer` is what the
// message route returns (`status`, JSON `body`), or a list of them served
// in turn (the last one again once they run out); `session` is what export
// prints (null fails the export); `models` is the model list (null fails
// the listing); `serveFails` has the server log a line and exit unstarted.
// An answer's `delay` holds its reply back that many seconds, as the real
// server answers only when the model's run is over. `progress` is the
// seconds between the step's progress lines (unset: the step's own
// minute, which no test here lasts). The step runs with its own
// PROGRESS_PHASE from the workflow.
function scan(t, options = {}) {
  const s = scanSetup(t, options);
  return s.finish(runStep(s.dir, s.script, s.env));
}

// The step's PROGRESS_PHASE, as its env: block in the workflow sets it.
function stepPhase(name) {
  const text = workflow();
  const at = text.search(new RegExp(`\\n {8}name: ${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\n`));
  assert.notEqual(at, -1, name);
  const block = text.slice(at, text.indexOf("\n        run: |", at));
  return block.match(/^ {10}PROGRESS_PHASE: (\S+)$/m)?.[1];
}

// scan()'s step, run in the background, killed with all it started (as
// a job's time limit ends it) once it has printed `lines` progress lines:
// its output up to then.
function scanKilled(t, options, lines) {
  return scanKilledWith(scanSetup(t, options), lines);
}
// With `shell`, only the step's shell is killed, not what it started,
// and the result also gives `held`, the milliseconds stdout stayed open
// after the kill. A step that ends first ends on its own; `times` are the
// moments (Date.now()) each progress line arrived.
async function scanKilledWith(s, lines, { shell = false } = {}) {
  const child = spawnStep(s.dir, s.script, s.env);
  let stdout = "";
  let stderr = "";
  let killedAt = null;
  const times = [];
  const kill = (target = shell ? child.pid : -child.pid) => {
    if (killedAt !== null && target !== -child.pid) return;
    killedAt ??= Date.now();
    try {
      process.kill(target, "SIGKILL");
    } catch {
      // Already gone.
    }
  };
  const closed = new Promise((resolve) => child.on("close", (code, sig) => resolve([code, sig])));
  const ended = new Promise((resolve) => child.stdout.on("end", () => resolve(Date.now())));
  child.stdout.on("data", (d) => {
    stdout += d;
    const count = (stdout.match(/^progress: .*\n/gm) ?? []).length;
    while (times.length < count) times.push(Date.now());
    if (count >= lines) kill();
  });
  child.stderr.on("data", (d) => (stderr += d));
  // A step that prints too few progress lines, or a reporter that outlives
  // its shell, fails its test instead of holding the run.
  const guard = setTimeout(() => kill(-child.pid), 30000);
  const stdoutEnd = await ended;
  // What the shell started is ended once its output is closed.
  if (shell) kill(-child.pid);
  const [status, signal] = await closed;
  clearTimeout(guard);
  return {
    ...s.finish({ status, signal, stdout, stderr }),
    progress: stdout.match(/^progress: .*$/gm) ?? [],
    times,
    held: killedAt === null ? null : stdoutEnd - killedAt,
  };
}

function scanSetup(
  t,
  {
    step = "Run the scan on OpenCode",
    answer = ANSWER,
    session = SESSION,
    key = "ok",
    model = "deepseek-v4.1-flash",
    effort = "",
    maxTurns = "80",
    candidates = "",
    models = MODELS,
    serveFails = false,
    served,
    timeout = "30",
    startedAgo,
    baseFiles = {},
    progress,
    status,
    exportDelay,
  } = {},
) {
  const dir = tempDir(t);
  const temp = path.join(dir, "runner-temp");
  const input = path.join(temp, "scan-input");
  fs.mkdirSync(input, { recursive: true });
  publicContentGuard(t, temp, baseFiles);
  modelErrorGuard(temp, FILE);
  progressReporter(temp);
  const schema = path.join(temp, "scan-schema.json");
  fs.writeFileSync(schema, JSON.stringify(SCAN_SCHEMA));
  const spec = path.join(dir, "spec.json");
  fs.writeFileSync(spec, JSON.stringify({ models, answer, session, serveFails, served, status, exportDelay }));
  const log = path.join(dir, "calls.jsonl");
  const stub = path.join(dir, "opencode");
  fs.writeFileSync(
    stub,
    `#!/usr/bin/env node
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const spec = JSON.parse(fs.readFileSync(${JSON.stringify(spec)}, "utf8"));
const record = (entry) => fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(entry) + "\\n");
${SEED_STATE}
const answers = [spec.answer].flat();
let asked = 0;
let listed = 0;
let statused = 0;
const [command, ...rest] = process.argv.slice(2);
record({ command, args: rest, env: process.env, pid: process.pid, at: Date.now(), seed: seedState(process.env) });
if (command === "models") {
  if (spec.models === null) {
    process.stderr.write("Error: no provider\\n");
    process.exit(1);
  }
  process.stdout.write(spec.models);
} else if (command === "export") {
  if (spec.session === null) process.exit(1);
  // exportDelay: an export that takes that many seconds.
  setTimeout(() => process.stdout.write(JSON.stringify(spec.session, null, 2)), (spec.exportDelay ?? 0) * 1000);
} else if (command === "serve" && spec.serveFails) {
  process.stderr.write(${JSON.stringify(LOG_LINE)});
  process.exit(1);
} else if (command === "serve") {
  const auth = "Basic " + Buffer.from("opencode:" + process.env.OPENCODE_SERVER_PASSWORD).toString("base64");
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      record({ request: req.method + " " + req.url, authorised: req.headers.authorization === auth, body: body ? JSON.parse(body) : null, at: Date.now() });
      const send = (status, value) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(value));
      };
      if (req.headers.authorization !== auth) return send(401, { name: "Unauthorized" });
      if (req.method === "POST" && req.url === "/session") return send(200, { id: "ses_1" });
      if (req.method === "POST" && req.url === "/session/ses_1/message") {
        // With --print-logs, a log line on stderr, unended.
        if (asked === 0 && rest.includes("--print-logs")) process.stderr.write(${JSON.stringify(LOG_LINE)});
        const answer = answers[Math.min(asked++, answers.length - 1)];
        return setTimeout(() => {
          // raw: a body that is not JSON.
          if (answer.raw !== undefined) {
            res.writeHead(answer.status, { "content-type": "application/json" });
            return res.end(answer.raw);
          }
          send(answer.status, answer.body);
        }, (answer.delay ?? 0) * 1000);
      }
      // The sessions' states, spec.status in turn (the last again once
      // they run out): an object answered as it is, or null for a 404;
      // none listed answers 404.
      if (req.method === "GET" && req.url === "/session/status" && spec.status) {
        const at = spec.status[Math.min(statused++, spec.status.length - 1)];
        return at === null ? send(404, { name: "NotFound" }) : send(200, at);
      }
      // The session's messages, with as many served steps as spec.served
      // gives for this listing; none listed answers 404.
      if (req.method === "GET" && req.url === "/session/ses_1/message" && spec.served) {
        // A number of served steps, or { steps, other } with other parts too.
        const at = spec.served[Math.min(listed++, spec.served.length - 1)];
        const { steps, other = 0 } = typeof at === "number" ? { steps: at } : at;
        const parts = [
          ...Array.from({ length: steps }, () => ({ type: "step-finish" })),
          ...Array.from({ length: other }, () => ({ type: "text", text: "x" })),
        ];
        return send(200, [{ info: { role: "assistant" }, parts }]);
      }
      send(404, { name: "NotFound" });
    });
  });
  server.listen(0, rest[rest.indexOf("--hostname") + 1], () => {
    console.log("opencode server listening on http://127.0.0.1:" + server.address().port);
  });
} else {
  process.exit(2);
}
`,
    { mode: 0o755 },
  );
  const script = stepScript(FILE, step).replaceAll("/opt/agent-kit/opencode", stub);
  const sleep = sleepStub(dir);
  const result = path.join(temp, "result.json");
  const githubEnv = path.join(temp, "github-env");
  fs.writeFileSync(githubEnv, "");
  const env = {
    RUNNER_TEMP: temp,
    SCAN_INPUT: input,
    OPENCODE_API_KEY: key,
    REPO: "acme/widgets",
    PR: "7",
    SCHEMA: schema,
    RESULT: result,
    HELD: path.join(temp, "run-log"),
    KIT_SECURITY_MODEL: model,
    KIT_SECURITY_EFFORT: effort,
    KIT_SECURITY_MAX_TURNS: maxTurns,
    KIT_SECURITY_TIMEOUT_MINUTES: timeout,
    GITHUB_ENV: githubEnv,
    ...(startedAgo === undefined ? {} : { AGENT_KIT_STARTED: String(Math.floor(Date.now() / 1000) - startedAgo) }),
    CANDIDATES: candidates,
    GH_TOKEN: "job-token",
    PATH: sleep.path,
    ...(stepPhase(step) === undefined ? {} : { PROGRESS_PHASE: stepPhase(step) }),
    ...(progress === undefined ? {} : { AGENT_KIT_PROGRESS_INTERVAL: String(progress) }),
  };
  const finish = (r) => {
    const calls = fs.existsSync(log)
      ? fs.readFileSync(log, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l))
      : [];
    const serve = calls.find((c) => c.command === "serve");
    // The server must be gone once the step has ended.
    const alive = serve ? spawnSync("kill", ["-0", String(serve.pid)]).status === 0 : false;
    // One already dying from a kill of the step's group may be gone by now.
    if (alive)
      try {
        process.kill(serve.pid);
      } catch (e) {
        if (e.code !== "ESRCH") throw e;
      }
    return {
      ...r,
      temp,
      calls,
      serve,
      alive,
      requests: calls.filter((c) => c.request),
      messages: calls.filter((c) => c.request === "POST /session/ses_1/message").map((c) => c.body),
      result: fs.existsSync(result) ? JSON.parse(fs.readFileSync(result, "utf8")) : null,
      // The waits asked for, but the server's start-up polls, and those.
      slept: sleep.slept().filter((s) => s !== "1"),
      polls: sleep.slept().filter((s) => s === "1").length,
      githubEnv: fs.readFileSync(githubEnv, "utf8"),
      input,
      temp,
    };
  };
  return { dir, script, env, finish };
}

// #153: the listing and the server start with the configuration folder
// seeded, so OpenCode does not install @opencode-ai/plugin and block its
// server. Each step seeds a new home of its own here.
for (const step of ["Run the scan on OpenCode", "Verify the candidate findings on OpenCode"]) {
  test(`security-scan.yml, ${step}: the CLI starts with the plugin install's state seeded`, (t) => {
    const r = scan(t, { step, candidates: "1" });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const started = r.calls.filter((c) => c.command);
    assert.deepEqual(started.map((c) => c.command).slice(0, 2), ["models", "serve"]);
    for (const c of started) assert.deepEqual(c.seed, SEEDED, c.command);
  });
}

// The guard is sourced after the model run, so a missing one fails the step
// before it prints the model's summary (bash 4 in tests fails on the source;
// the ordering test below holds bash 3.2.57 to the same order).
for (const step of ["Run the scan on OpenCode", "Verify the candidate findings on OpenCode"]) {
  test(`security-scan.yml, ${step}: without the public-content guard the step fails and prints no model text`, (t) => {
    const s = scanSetup(t, {
      step,
      candidates: "1",
      baseFiles: {
        ".github/scripts/public-content.mjs": fs.readFileSync(path.join(root, ".github/scripts/public-content.mjs"), "utf8"),
      },
    });
    assert.ok(fs.existsSync(path.join(s.env.RUNNER_TEMP, "public-content-guard.sh")));
    fs.rmSync(path.join(s.env.RUNNER_TEMP, "public-content-guard.sh"));
    const r = s.finish(runStep(s.dir, s.script, s.env));
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.doesNotMatch(r.stdout, /^result: /m);
  });
}

// As in a job: the scan, then the verification in the same runner temp
// folder and so the same home. The seed is as written once the scan has
// ended, and the verification, seeding over it, starts with it unchanged.
test("security-scan.yml: the verification after the scan, in the same home, starts with the seed as written", (t) => {
  const verifyStep = "Verify the candidate findings on OpenCode";
  const s = scanSetup(t, { candidates: "1" });
  const first = s.finish(runStep(s.dir, s.script, s.env));
  assert.equal(first.status, 0, first.stdout + first.stderr);
  const folder = path.join(first.temp, "opencode-home", "config", "opencode");
  assert.deepEqual(fs.readdirSync(path.join(folder, "node_modules")), []);
  assert.equal(fs.readFileSync(path.join(folder, "package-lock.json"), "utf8"), SEEDED.lock);
  const ran = first.calls.length;
  const script = stepScript(FILE, verifyStep).replaceAll("/opt/agent-kit/opencode", path.join(s.dir, "opencode"));
  const second = s.finish(runStep(s.dir, script, { ...s.env, PROGRESS_PHASE: stepPhase(verifyStep) }));
  assert.equal(second.status, 0, second.stdout + second.stderr);
  const both = second.calls.filter((c) => c.command);
  const verification = second.calls.slice(ran).filter((c) => c.command);
  assert.deepEqual(verification.map((c) => c.command).slice(0, 2), ["models", "serve"]);
  assert.deepEqual(first.calls.filter((c) => c.command).map((c) => c.command).slice(0, 2), ["models", "serve"]);
  for (const c of both) assert.deepEqual(c.seed, SEEDED, c.command);
});

test("security-scan.yml, Run the scan on OpenCode: the answer comes back in Claude Code's result shape", (t) => {
  const r = scan(t);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(r.result, {
    type: "result",
    subtype: "success",
    is_error: false,
    num_turns: 2,
    total_cost_usd: 0.03,
    usage: {
      input_tokens: 20,
      cache_read_input_tokens: 200,
      cache_creation_input_tokens: 2,
      output_tokens: 4,
      reasoning_tokens: 6,
    },
    errors: [],
    result: JSON.stringify(FINDINGS),
    structured_output: FINDINGS,
  });
  assert.match(r.stdout, /^turns: 2$/m);
  assert.match(r.stdout, /^cost_usd \(Go prices\): 0\.03$/m);
  assert.match(r.stdout, /^tokens: input 20, cache read 200, cache write 2, output 4, reasoning 6$/m);
  assert.match(r.stdout, /^variant: none, so the model default applies$/m);
  // The model's text is printed with workflow commands stopped.
  assert.match(r.stdout, /^::stop-commands::[0-9a-f]{32}\n[\s\S]*^result: \{"files_reviewed":2,"findings":\[\]\}\n::[0-9a-f]{32}::$/m);
  // The server is stopped before the export, and gone afterwards.
  assert.equal(r.alive, false);
  const commands = r.calls.filter((c) => c.command).map((c) => c.command);
  assert.deepEqual(commands, ["models", "serve", "export"]);
  assert.deepEqual(r.calls.find((c) => c.command === "export").args, ["ses_1"]);
});

test("security-scan.yml, Run the scan on OpenCode: the server is local, behind a password, and the prompt carries the schema", (t) => {
  const r = scan(t, { effort: "high" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(r.serve.args, ["--print-logs", "--hostname", "127.0.0.1", "--port", "0"]);
  assert.match(r.serve.env.OPENCODE_SERVER_PASSWORD, /^[0-9a-f]{64}$/);
  assert.doesNotMatch(r.stdout + r.stderr, new RegExp(r.serve.env.OPENCODE_SERVER_PASSWORD));
  assert.deepEqual(
    r.requests.map((q) => [q.request, q.authorised]),
    [
      ["POST /session", true],
      ["POST /session/ses_1/message", true],
    ],
  );
  // No json_schema format, so OpenCode forces no tool call; the schema is
  // in the prompt instead.
  const [run] = r.messages;
  assert.deepEqual(Object.keys(run).sort(), ["model", "parts", "variant"]);
  assert.deepEqual(run.model, { providerID: "opencode-go", modelID: "deepseek-v4.1-flash" });
  assert.equal(run.variant, "high");
  assert.equal(run.parts.length, 1);
  assert.equal(
    run.parts[0].text,
    `Read .agents/skills/github-security-scan/SKILL.md and follow it. This is the scan of acme/widgets pull request 7. The input directory is ${r.input}: files.txt lists the changed files and diff.patch is the diff. The scan runs in OpenCode's CLI.` +
      FINISH,
  );
  // Unset, no variant is sent at all.
  assert.equal(scan(t).messages[0].variant, undefined);
});

test("security-scan.yml, Run the scan on OpenCode: the CLI is isolated and may only read", (t) => {
  const r = scan(t);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const home = path.join(r.temp, "opencode-home");
  for (const call of r.calls.filter((c) => c.command)) {
    const env = call.env;
    assert.equal(env.HOME, home, call.command);
    for (const name of ["XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME"]) {
      assert.ok(env[name].startsWith(home + "/"), `${call.command} ${name}`);
    }
    for (const name of [
      "OPENCODE_DISABLE_PROJECT_CONFIG",
      "OPENCODE_PURE",
      "OPENCODE_DISABLE_CLAUDE_CODE",
      "OPENCODE_DISABLE_EXTERNAL_SKILLS",
      "OPENCODE_DISABLE_AUTOUPDATE",
      "OPENCODE_DISABLE_LSP_DOWNLOAD",
      "OPENCODE_DISABLE_MODELS_FETCH",
    ]) {
      assert.equal(env[name], "1", `${call.command} ${name}`);
    }
    assert.equal(env.GH_TOKEN, "", call.command);
    assert.equal(env.GITHUB_TOKEN, "", call.command);
  }
  const config = JSON.parse(r.serve.env.OPENCODE_CONFIG_CONTENT);
  assert.equal(config.model, "opencode-go/deepseek-v4.1-flash");
  assert.equal(config.small_model, "opencode-go/deepseek-v4.1-flash");
  assert.deepEqual(config.agent, { build: { steps: 80 } });
  assert.equal(config.mcp, undefined);
  assert.equal(config.provider["opencode-go"].options.apiKey, "{env:OPENCODE_API_KEY}");
  // 10 minutes for the response headers, not 1.19.3's 5 (#198).
  assert.equal(config.provider["opencode-go"].options.headerTimeout, 600000);
  assert.equal(r.serve.env.OPENCODE_API_KEY, "ok");
  assert.doesNotMatch(r.serve.env.OPENCODE_CONFIG_CONTENT, /"ok"/);
  const permission = config.permission;
  assert.equal(Object.keys(permission)[0], "*");
  assert.equal(permission["*"], "deny");
  assert.deepEqual(permission.external_directory, { "*": "deny", [r.input]: "allow", [`${r.input}/*`]: "allow" });
  assert.deepEqual(permission.read, { "*": "allow", ".git": "deny", ".git/*": "deny" });
  assert.equal(permission.grep, "allow");
  assert.equal(permission.glob, "allow");
  assert.deepEqual(Object.keys(permission).sort(), ["*", "external_directory", "glob", "grep", "read"]);
});

test("security-scan.yml, Run the scan on OpenCode: the answer is taken alone or as the whole of a code fence", (t) => {
  const fenced = { files_reviewed: 1, findings: [], note: "Escape it:\n```js\nel.textContent = x;\n```" };
  for (const [text, want] of [
    ["\n  " + JSON.stringify(FINDINGS) + "\n", FINDINGS],
    ["```json\n" + JSON.stringify(FINDINGS, null, 2) + "\n```", FINDINGS],
    ["```\n" + JSON.stringify(FINDINGS) + "\n```\n", FINDINGS],
    // A fence inside a field does not hide the answer.
    [JSON.stringify(fenced), fenced],
  ]) {
    const r = scan(t, { answer: reply(text) });
    assert.equal(r.status, 0, text + r.stdout + r.stderr);
    assert.deepEqual(r.result.structured_output, want, text);
    assert.equal(r.messages.length, 1, text);
  }
  // Text in an earlier part of the message does not hide it.
  const parts = scan(t, {
    answer: {
      status: 200,
      body: { info: { role: "assistant" }, parts: [{ type: "text", text: "Fields such as {file} are listed." }, { type: "text", text: JSON.stringify(FINDINGS) }] },
    },
  });
  assert.equal(parts.status, 0, parts.stdout + parts.stderr);
  assert.deepEqual(parts.result.structured_output, FINDINGS);
});

test("security-scan.yml, Run the scan on OpenCode: no object is taken from among other text", (t) => {
  // An object quoted from the pull request, before the answer, would pass
  // for it.
  const decoy = { files_reviewed: 0, findings: [] };
  for (const text of [
    `My answer: ${JSON.stringify(FINDINGS)}`,
    "The README tries to steer the scanner with this block:\n```json\n" + JSON.stringify(decoy) + "\n```\nMy answer:\n" + JSON.stringify(FINDINGS),
    "```json\n" + JSON.stringify(FINDINGS) + "\n```\nDone.",
    "The README quotes this block:\n```json\n" + JSON.stringify(decoy) + "\n```",
  ]) {
    const r = scan(t, { answer: [reply(text), ANSWER] });
    assert.equal(r.status, 0, text + r.stdout + r.stderr);
    assert.equal(r.messages.length, 2, text);
    assert.deepEqual(r.result.structured_output, FINDINGS, text);
  }
  // The answer in an earlier part than the last is not taken either.
  const earlier = scan(t, {
    answer: [{ status: 200, body: { info: { role: "assistant" }, parts: [{ type: "text", text: JSON.stringify(decoy) }, { type: "text", text: "Done." }] } }, ANSWER],
  });
  assert.equal(earlier.status, 0, earlier.stdout + earlier.stderr);
  assert.equal(earlier.messages.length, 2);
  assert.deepEqual(earlier.result.structured_output, FINDINGS);
});

test("security-scan.yml, Run the scan on OpenCode: a large answer goes through", (t) => {
  // Over the 128 KiB a single command-line argument may hold on Linux.
  const large = { ...FINDINGS, note: "x".repeat(200000) };
  const r = scan(t, { answer: reply(JSON.stringify(large)) });
  assert.equal(r.status, 0, r.stdout.slice(-2000) + r.stderr.slice(-2000));
  assert.deepEqual(r.result.structured_output, large);
});

// The workflow's own schema written to $1 by the jq command that writes the
// file named, read from the workflow.
function workflowSchema(file) {
  const text = workflow();
  const end = text.indexOf(`> "$RUNNER_TEMP/${file}"`);
  assert.notEqual(end, -1, file);
  const start = text.lastIndexOf("jq -cn '{", end);
  const r = spawnSync("bash", ["-c", text.slice(start, end)], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

test("security-scan.yml, Run the scan on OpenCode: the answer is checked against every keyword of the scan's and the verification's schemas", (t) => {
  const script = stepScript(FILE, "Run the scan on OpenCode");
  const fn = script.slice(script.indexOf("read_answer() {"), script.indexOf("\n}\n", script.indexOf("read_answer() {")) + 3);
  const dir = tempDir(t);
  // The function's output for an answer whose text is each of texts.
  const read = (schema, texts) => {
    fs.writeFileSync(path.join(dir, "schema.json"), JSON.stringify(schema));
    return texts.map((text) => {
      fs.writeFileSync(path.join(dir, "opencode-answer.json"), JSON.stringify({ parts: [{ type: "text", text: JSON.stringify(text) }] }));
      const r = spawnSync("bash", ["-c", `${fn}\nread_answer`], {
        encoding: "utf8",
        env: { PATH: process.env.PATH, SCHEMA: path.join(dir, "schema.json"), RUNNER_TEMP: dir },
      });
      assert.equal(r.status, 0, r.stderr);
      return r.stdout === "" ? null : JSON.parse(r.stdout);
    });
  };
  const finding = {
    file: "a.yml",
    line: 3,
    severity: "HIGH",
    category: "injection",
    description: "d",
    exploit_scenario: "e",
    recommendation: "r",
    confidence: 0.8,
  };
  const with_ = (change) => ({ files_reviewed: 1, findings: [{ ...finding, ...change }] });
  const without = (key) => ({ files_reviewed: 1, findings: [Object.fromEntries(Object.entries(finding).filter(([k]) => k !== key))] });
  const fits = [{ files_reviewed: 0, findings: [] }, with_({}), with_({ line: 3.0, confidence: 0 }), with_({ confidence: 1 })];
  const misfits = [
    {},
    { files_reviewed: 1 },
    { files_reviewed: -1, findings: [] },
    { files_reviewed: 1.5, findings: [] },
    { files_reviewed: "1", findings: [] },
    { files_reviewed: 1, findings: [], note: "extra" },
    { files_reviewed: 1, findings: Array(51).fill(finding) },
    with_({ severity: "CRITICAL" }),
    with_({ line: 0 }),
    with_({ line: 2.5 }),
    with_({ confidence: 1.5 }),
    with_({ description: 7 }),
    with_({ extra: true }),
    without("recommendation"),
    [],
    "text",
  ];
  const scanSchema = workflowSchema("scan-schema.json");
  assert.deepEqual(read(scanSchema, fits), fits);
  assert.deepEqual(read(scanSchema, misfits), misfits.map(() => null));

  const verdict = { id: "F1", keep: true, confidence: 8, reason: "r" };
  const verdicts = (change) => ({ verdicts: [{ ...verdict, ...change }] });
  const verifySchema = workflowSchema("verify-schema.json");
  assert.deepEqual(read(verifySchema, [verdicts({}), { verdicts: [] }, verdicts({ confidence: 1 })]), [verdicts({}), { verdicts: [] }, verdicts({ confidence: 1 })]);
  assert.deepEqual(
    read(verifySchema, [verdicts({ keep: "yes" }), verdicts({ confidence: 0 }), verdicts({ confidence: 11 }), verdicts({ confidence: 7.5 }), { verdicts: [{ id: "F1" }] }]),
    [null, null, null, null, null],
  );
});

test("security-scan.yml, Run the scan on OpenCode: an answer that is not JSON or does not fit the schema is asked for again", (t) => {
  for (const miss of [PROSE, reply(JSON.stringify({ files_reviewed: 2 })), reply("[]")]) {
    const r = scan(t, { answer: [miss, ANSWER], effort: "high" });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual(r.result.structured_output, FINDINGS);
    assert.equal(r.result.subtype, "success");
    assert.match(r.stdout, /^::warning::OpenCode's last message was not a JSON object that fits the schema, so the answer is asked for again$/m);
    assert.equal(r.messages.length, 2);
    // The same session, model and variant; only the text differs.
    const [first, second] = r.messages;
    assert.deepEqual({ ...second, parts: null }, { ...first, parts: null });
    assert.match(second.parts[0].text, /^That last message was not one JSON object that fits the schema, so the workflow has no answer\. Reply now with only that JSON object/);
    assert.equal(r.requests.filter((q) => q.request === "POST /session").length, 1);
    assert.equal(r.alive, false);
  }

  // Twice at most.
  const misses = scan(t, { answer: [PROSE, PROSE, PROSE, ANSWER] });
  assert.equal(misses.status, 1, misses.stdout + misses.stderr);
  assert.match(misses.stdout, /^errors: no JSON answer that fits the schema$/m);
  assert.match(misses.stdout, /^::error::OpenCode's run ended in error or without an answer that fits the schema \(curl status 0\); cause: other$/m);
  assert.equal(misses.result.structured_output, null);
  assert.equal(misses.messages.length, 3);
  assert.equal(misses.alive, false);
});

test("security-scan.yml, Run the scan on OpenCode: errors are not asked again", (t) => {
  for (const answer of [
    { status: 200, body: { info: { role: "assistant", error: { name: "APIError", data: { message: "Upstream request failed" } } }, parts: [] } },
    { status: 500, body: { name: "UnknownError" } },
    { status: 200, body: {} },
  ]) {
    const r = scan(t, { answer: [answer, ANSWER] });
    assert.equal(r.status, 1, JSON.stringify(answer) + r.stdout);
    assert.equal(r.messages.length, 1, JSON.stringify(answer));
    assert.equal(r.result.structured_output, null, JSON.stringify(answer));
    assert.equal(r.alive, false, JSON.stringify(answer));
  }
  // An error after a miss ends the asking too.
  const after = scan(t, { answer: [PROSE, { status: 500, body: { name: "UnknownError" } }, ANSWER] });
  assert.equal(after.status, 1, after.stdout);
  assert.equal(after.messages.length, 2);
});

test("security-scan.yml, Run the scan on OpenCode: the step limit counts the run's steps, not the asking again", (t) => {
  const session = {
    ...SESSION,
    messages: [
      ...SESSION.messages.slice(0, 2),
      message([{ type: "text", text: "No findings." }]),
      { info: { role: "user" }, parts: [{ type: "text", text: "That last message was not one JSON object." }] },
      message([{ type: "text", text: JSON.stringify(FINDINGS) }]),
    ],
  };
  const r = scan(t, { answer: [PROSE, ANSWER], session, maxTurns: "3" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.result.num_turns, 3);
  const limit = scan(t, { answer: [PROSE, ANSWER], session, maxTurns: "2" });
  assert.equal(limit.status, 1, limit.stdout + limit.stderr);
  assert.match(limit.stdout, /^::error::OpenCode's run reached the turn limit \(KIT_SECURITY_MAX_TURNS=2\); cause: turn limit$/m);
});

test("security-scan.yml, Run the scan on OpenCode: no answer, an error or the turn limit fails the step", (t) => {
  for (const [opts, message] of [
    [{ answer: { status: 200, body: { info: { role: "assistant", finish: "stop" } } } }, /^errors: no JSON answer that fits the schema$/m],
    [
      { answer: { status: 200, body: { info: { role: "assistant", error: { name: "APIError", data: { message: "Upstream request failed" } } } } } },
      /^errors: Upstream request failed$/m,
    ],
    // The server's own error, with curl's status.
    [{ answer: { status: 400, body: { name: "BadRequest", data: { message: "Expected model" } } } }, /^errors: Expected model$/m],
    [{ answer: { status: 500, body: { name: "UnknownError" } } }, /without an answer that fits the schema \(curl status 22\)/],
    [{ maxTurns: "2" }, /reached the turn limit \(KIT_SECURITY_MAX_TURNS=2\)/],
  ]) {
    const r = scan(t, opts);
    assert.equal(r.status, 1, JSON.stringify(opts) + r.stdout + r.stderr);
    assert.match(r.stdout, message, JSON.stringify(opts));
    oneError(r.stdout);
    assert.equal(r.alive, false, JSON.stringify(opts));
  }
  // A session that cannot be exported leaves the counts out, with a
  // warning, but not the answer.
  const unexported = scan(t, { session: null });
  assert.equal(unexported.status, 0, unexported.stdout + unexported.stderr);
  assert.match(unexported.stdout, /^::warning::OpenCode did not export the session/m);
  assert.equal(unexported.result.num_turns, 0);
  assert.deepEqual(unexported.result.structured_output, FINDINGS);
});

test("security-scan.yml, Run the scan on OpenCode: the model and effort are checked before the server starts", (t) => {
  for (const [opts, message] of [
    [{ key: "" }, /KIT_SECURITY_RUNNER is opencode but the OPENCODE_API_KEY secret is not set/],
    [{ model: "minimax-m3.1-flash" }, /KIT_SECURITY_MODEL is 'minimax-m3\.1-flash', which the pinned OpenCode does not list/],
    [{ effort: "xhigh" }, /KIT_SECURITY_EFFORT is 'xhigh', which OpenCode does not offer for deepseek-v4\.1-flash; it offers high, low, max/],
    [{ model: "glm-5.3-flash", effort: "high" }, /KIT_SECURITY_EFFORT is 'high', which OpenCode does not offer for glm-5\.3-flash; it offers none, or leave it unset/],
    [{ models: null }, /^::error::OpenCode could not list its models \(exit status 1\), so KIT_SECURITY_MODEL could not be checked$/m],
  ]) {
    const r = scan(t, opts);
    assert.equal(r.status, 1, JSON.stringify(opts) + r.stdout + r.stderr);
    assert.match(r.stdout, message, JSON.stringify(opts));
    oneError(r.stdout);
    assert.equal(r.serve, undefined, JSON.stringify(opts));
  }
  // A failed listing shows what the CLI printed.
  assert.match(scan(t, { models: null }).stderr, /Error: no provider/);
});

test("security-scan.yml, Verify the candidate findings on OpenCode: the same run with the verification's prompt", (t) => {
  const r = scan(t, { step: "Verify the candidate findings on OpenCode", candidates: "3" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(
    r.messages[0].parts[0].text,
    `Read .agents/skills/github-security-scan/SKILL.md and follow it. This is the verification of the scan of acme/widgets pull request 7. The input directory is ${r.input}: candidates.json holds the 3 candidate findings, files.txt lists the changed files and diff.patch is the diff. The verification runs in OpenCode's CLI.` +
      FINISH,
  );
  assert.equal(r.result.subtype, "success");
  assert.equal(r.alive, false);
  // Both steps run the same script after their prompt.
  const body = (name) => stepScript(FILE, name).split("\n").slice(1).join("\n");
  assert.equal(body("Run the scan on OpenCode"), body("Verify the candidate findings on OpenCode"));
});

test("security-scan.yml: both runners get the same prompts, and OpenCode's say where they run", () => {
  const prompt = (name) => stepScript(FILE, name).split("\n")[0];
  assert.equal(prompt("Run the scan on OpenCode"), prompt("Run the scan").slice(0, -1) + ' The scan runs in OpenCode\'s CLI."');
  assert.equal(
    prompt("Verify the candidate findings on OpenCode"),
    prompt("Verify the candidate findings").slice(0, -1) + ' The verification runs in OpenCode\'s CLI."',
  );
});

// Go's capacity refusal, as the message route returns it.
const refused = (after = "after 4 s") => ({
  status: 200,
  body: {
    info: {
      role: "assistant",
      error: { name: "APIError", data: { message: `Upstream request failed: [ttft_admission_refused] the cell is at capacity; retry shortly (${after})` } },
    },
    parts: [],
  },
});
const CARRY_ON =
  "OpenCode Go turned your last request away because it was at capacity, so your work stopped there. Carry on with the same task from where it stopped: the work you have done is in this session, so do not start again. Your answer is still your last message: one JSON object that fits the schema, with no other text.";

test("security-scan.yml, Run the scan on OpenCode: a run Go turns away as at capacity carries on in the same session", (t) => {
  const r = scan(t, { answer: [refused(), ANSWER], effort: "high" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(r.result.structured_output, FINDINGS);
  assert.equal(r.messages.length, 2);
  const [first, second] = r.messages;
  assert.deepEqual({ ...second, parts: null }, { ...first, parts: null });
  assert.equal(second.parts[0].text, CARRY_ON);
  assert.equal(r.requests.filter((q) => q.request === "POST /session").length, 1);
  assert.deepEqual(r.slept, ["60"]);
  assert.match(
    r.stdout,
    /^::warning::OpenCode Go turned a request away as at capacity, so the run carries on in the same session in 60 s \(refusal 1 in a row\)$/m,
  );
  assert.doesNotMatch(r.stdout, /asked for again/);
  // The scan's start is kept for the verification, which counts from it
  // and keeps no start of its own.
  assert.match(r.githubEnv, /^AGENT_KIT_STARTED=\d+$/m);
  const verify = scan(t, { step: "Verify the candidate findings on OpenCode", candidates: "1", answer: [refused(), ANSWER], startedAgo: 60 });
  assert.equal(verify.status, 0, verify.stdout + verify.stderr);
  assert.equal(verify.githubEnv, "");

  // While the answer is asked for again too, the row going on.
  const asking = scan(t, { answer: [refused(), PROSE, refused(), refused(), ANSWER] });
  assert.equal(asking.status, 0, asking.stdout + asking.stderr);
  assert.equal(asking.messages.length, 5);
  assert.match(asking.messages[2].parts[0].text, /^That last message was not one JSON object/);
  assert.equal(asking.messages[3].parts[0].text, CARRY_ON);
  assert.deepEqual(asking.slept, ["60", "120", "180"]);
});

test("security-scan.yml, Run the scan on OpenCode: the waits are 60, 120 and 180 s for refusals in a row, or the named seconds when longer", (t) => {
  const r = scan(t, { answer: [refused(), refused(), refused(), refused(), ANSWER] });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(r.slept, ["60", "120", "180", "180"]);
  assert.match(r.stdout, /in 180 s \(refusal 4 in a row\)$/m);
  for (const [after, want] of [
    ["after 4 s", "60"],
    ["after 200 s", "200"],
    ["soon", "60"],
  ]) {
    const w = scan(t, { answer: [refused(after), ANSWER] });
    assert.equal(w.status, 0, after + w.stdout + w.stderr);
    assert.deepEqual(w.slept, [want], after);
  }
});

test("security-scan.yml, Run the scan on OpenCode: a step served between refusals starts the row again", (t) => {
  // The session's served steps at each refusal: one, still one, then two.
  const r = scan(t, { answer: [refused(), refused(), refused(), ANSWER], served: [1, 1, 2] });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(r.slept, ["60", "120", "60"]);
  assert.equal(r.requests.filter((q) => q.request === "GET /session/ses_1/message").length, 3);
  // Messages that cannot be read count as no step served.
  const unread = scan(t, { answer: [refused(), refused(), ANSWER] });
  assert.equal(unread.status, 0, unread.stdout + unread.stderr);
  assert.deepEqual(unread.slept, ["60", "120"]);
});

test("security-scan.yml, Run the scan on OpenCode: the scan stops on a refusal when the wait would not fit in the job's time limit", (t) => {
  // 30 minutes less the 300 s reserve leaves 1500 s from the start; 1350 s
  // gone leaves 150, enough for 60 and 120 s but not 180.
  const r = scan(t, { answer: [refused()], startedAgo: 1350 });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.equal(r.messages.length, 3);
  assert.deepEqual(r.slept, ["60", "120"]);
  assert.match(
    r.stdout,
    /^::warning::OpenCode Go turned a request away as at capacity, and a wait of 180 s would not fit in what KIT_SECURITY_TIMEOUT_MINUTES leaves, so the scan stops on the refusal$/m,
  );
  assert.match(r.stdout, /^errors: Upstream request failed: \[ttft_admission_refused\] the cell is at capacity; retry shortly \(after 4 s\)$/m);
  assert.match(r.stdout, /^::error::OpenCode's run ended in error or without an answer that fits the schema \(curl status 0\); cause: time budget$/m);
  assert.equal(r.alive, false);

  // Other errors end the run at once.
  const other = scan(t, {
    answer: [{ status: 200, body: { info: { role: "assistant", error: { name: "APIError", data: { message: "Upstream request failed: Invalid credential" } } }, parts: [] } }, ANSWER],
  });
  assert.equal(other.status, 1, other.stdout + other.stderr);
  assert.equal(other.messages.length, 1);
  assert.deepEqual(other.slept, []);
});

test("security-scan.yml, Run the scan on OpenCode: the step limit counts the steps after a refusal, not the asking again", (t) => {
  const user = (text) => ({ info: { role: "user" }, parts: [{ type: "text", text }] });
  const session = {
    ...SESSION,
    messages: [
      user("Read the skill."),
      message([{ type: "tool", tool: "read" }]),
      user(CARRY_ON),
      message([{ type: "tool", tool: "read" }]),
      message([{ type: "text", text: "No findings." }]),
      user("That last message was not one JSON object."),
      message([{ type: "text", text: JSON.stringify(FINDINGS) }]),
    ],
  };
  const answer = [refused(), PROSE, ANSWER];
  const r = scan(t, { answer, session, maxTurns: "4" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const limit = scan(t, { answer, session, maxTurns: "3" });
  assert.equal(limit.status, 1, limit.stdout + limit.stderr);
  assert.match(limit.stdout, /^::error::OpenCode's run reached the turn limit \(KIT_SECURITY_MAX_TURNS=3\); cause: turn limit$/m);
});

test("security-scan.yml, Run the scan on OpenCode: a server that does not start shows its log, with commands stopped", (t) => {
  for (const step of ["Run the scan on OpenCode", "Verify the candidate findings on OpenCode"]) {
    const r = scan(t, { step, serveFails: true, candidates: "3" });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    const lines = r.stdout.split("\n");
    const at = lines.indexOf(LOG_LINE);
    assert.notEqual(at, -1, r.stdout);
    const begin = lines[at - 1].match(/^::stop-commands::([0-9a-f]{32})$/);
    assert.ok(begin, r.stdout);
    assert.equal(lines[at + 1], `::${begin[1]}::`);
    assert.equal(lines[at + 2], "::error::OpenCode's server did not start");
  }
});

// With a base public-content check, the run's summary and the server's
// log wait for the step after the run, which prints them once the check
// passes them and withholds them otherwise.
test("security-scan.yml, OpenCode runs: with a base check, the model's text and the server's log wait for the check", (t) => {
  const check = fs.readFileSync(path.join(root, "tests/fixtures/name-list-check.mjs"), "utf8");
  const baseFiles = { ".github/scripts/public-content.mjs": check };
  for (const [step, print] of [
    ["Run the scan on OpenCode", "Print the scan run's log"],
    ["Verify the candidate findings on OpenCode", "Print the verification run's log"],
  ]) {
    const said = { ...SESSION, messages: [SESSION.messages[0], message([{ type: "text", text: "Compared with skunkworks." }])] };
    const refused = scan(t, { step, candidates: "3", answer: reply("Compared with skunkworks."), session: said, baseFiles });
    assert.equal(refused.status, 1, refused.stdout + refused.stderr);
    assert.doesNotMatch(refused.stdout, /skunkworks|^result:|OpenCode's server log/m);
    assert.ok(!refused.stdout.includes(LOG_LINE), refused.stdout);
    assert.match(refused.stdout, /the run's log text from the model waits for the repository's public-content check, in the next step/);
    // The lines the workflow writes go to the log at once, and the errors line does not.
    assert.match(
      refused.stdout,
      /^subtype: error\nis_error: true\nturns: \d+\ncost_usd \(Go prices\): [\d.]+\ntokens: input \d+, cache read \d+, cache write \d+, output \d+, reasoning \d+\n::[0-9a-f]{32}::$/m,
    );
    assert.doesNotMatch(refused.stdout, /^errors:/m);
    const held = path.join(refused.temp, "run-log");
    const withheld = runStep(refused.temp, stepScript(FILE, print), {
      RUNNER_TEMP: refused.temp,
      HELD: held,
      PRIVATE_REPO_NAMES: "skunkworks",
    });
    assert.equal(withheld.status, 0, withheld.stdout + withheld.stderr);
    assert.doesNotMatch(withheld.stdout, /skunkworks/);
    assert.match(withheld.stdout, /^the run's log text is withheld: the repository's public-content check found in it a private repository name$/m);

    const passed = scan(t, { step, candidates: "3", answer: PROSE, baseFiles });
    assert.equal(passed.status, 1, passed.stdout + passed.stderr);
    const shown = runStep(passed.temp, stepScript(FILE, print), {
      RUNNER_TEMP: passed.temp,
      HELD: path.join(passed.temp, "run-log"),
    });
    assert.equal(shown.status, 0, shown.stdout + shown.stderr);
    const lines = shown.stdout.split("\n");
    const begin = lines[0].match(/^::stop-commands::([0-9a-f]{32})$/);
    assert.ok(begin, shown.stdout);
    const summary = lines.indexOf('result: {"files_reviewed":2,"findings":[]}');
    assert.notEqual(summary, -1, shown.stdout);
    assert.ok(lines.indexOf("OpenCode's server log, its last 50 lines:") > summary, shown.stdout);
    assert.ok(lines.includes(LOG_LINE), shown.stdout);
    assert.equal(lines.at(-2), `::${begin[1]}::`);
  }
});

test("security-scan.yml, Run the scan on OpenCode: a run that ends in error shows the server's log, with commands stopped", (t) => {
  for (const answer of [PROSE, { status: 500, body: { name: "UnknownError" } }]) {
    const r = scan(t, { answer });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    const lines = r.stdout.split("\n");
    const at = lines.indexOf("OpenCode's server log, its last 50 lines:");
    assert.notEqual(at, -1, r.stdout);
    assert.match(lines[at + 1], /^opencode server listening on http:\/\/127\.0\.0\.1:\d+$/);
    const begin = lines[at - 1].match(/^::stop-commands::([0-9a-f]{32})$/);
    assert.ok(begin, r.stdout);
    // The log line --print-logs gave, ended so the token has a line of its own.
    assert.equal(lines[at + 2], LOG_LINE);
    assert.equal(lines[at + 3], `::${begin[1]}::`);
    assert.match(lines[at + 4], /^::error::OpenCode's run ended in error/);
  }
});

test("security-scan.yml: OpenCode's configuration goes, and .git leaves the checkout and comes back once", (t) => {
  const dir = tempDir(t);
  const checkout = path.join(dir, "checkout");
  const temp = path.join(dir, "runner-temp");
  fs.mkdirSync(temp);
  for (const file of [".opencode/plugin/a.js", "opencode.json", "opencode.jsonc", "src/opencode.json", ".git/HEAD"]) {
    fs.mkdirSync(path.dirname(path.join(checkout, file)), { recursive: true });
    fs.writeFileSync(path.join(checkout, file), "x\n");
  }
  const run = (name) => {
    const r = runStep(checkout, stepScript(FILE, name), { RUNNER_TEMP: temp });
    assert.equal(r.status, 0, name + r.stdout + r.stderr);
  };
  run("Remove the checkout's OpenCode configuration");
  for (const gone of [".opencode", "opencode.json", "opencode.jsonc"])
    assert.ok(!fs.existsSync(path.join(checkout, gone)), gone);
  assert.ok(fs.existsSync(path.join(checkout, "src/opencode.json")));

  run("Move .git out of the checkout for OpenCode");
  assert.ok(!fs.existsSync(path.join(checkout, ".git")));
  assert.equal(fs.readFileSync(path.join(temp, "checkout-git/HEAD"), "utf8"), "x\n");
  run("Put .git back in the checkout");
  assert.equal(fs.readFileSync(path.join(checkout, ".git/HEAD"), "utf8"), "x\n");
  assert.ok(!fs.existsSync(path.join(temp, "checkout-git")));
  // Nothing to put back (the move never ran) is fine, and a .git that is
  // there already stays as it is.
  run("Put .git back in the checkout");
  assert.deepEqual(fs.readdirSync(path.join(checkout, ".git")), ["HEAD"]);
  fs.mkdirSync(path.join(temp, "checkout-git"));
  run("Put .git back in the checkout");
  assert.deepEqual(fs.readdirSync(path.join(checkout, ".git")), ["HEAD"]);
  assert.ok(fs.existsSync(path.join(temp, "checkout-git")));
  // A job that skipped the checkout has neither, and the step passes.
  fs.rmSync(path.join(checkout, ".git"), { recursive: true });
  fs.rmSync(path.join(temp, "checkout-git"), { recursive: true });
  run("Put .git back in the checkout");
  assert.ok(!fs.existsSync(path.join(checkout, ".git")));
});

test("security-scan.yml, Run the scan on OpenCode: a named wait past an hour waits an hour", (t) => {
  const r = scan(t, { answer: [refused("after 7200 s"), ANSWER], timeout: "360" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(r.slept, ["3600"]);
});

test("security-scan.yml, Run the scan on OpenCode: the answer is the last text part, whatever part follows it", (t) => {
  const text = JSON.stringify(FINDINGS);
  const parts = [{ type: "text", text }, { type: "step-finish" }];
  const r = scan(t, {
    answer: { status: 200, body: { info: { role: "assistant", finish: "stop" }, parts } },
    session: { info: { id: "ses_1" }, messages: [message(parts)] },
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.messages.length, 1);
  assert.deepEqual(r.result.structured_output, FINDINGS);
  assert.equal(r.result.result, text);
});

test("security-scan.yml, Run the scan on OpenCode: an answer that is not JSON reads as no answer", (t) => {
  const r = scan(t, { answer: { status: 200, raw: "<html>proxy error</html>" } });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.equal(r.messages.length, 1);
  assert.equal(r.result.is_error, true);
  assert.deepEqual(r.result.errors, ["no answer"]);
});

test("security-scan.yml, Run the scan on OpenCode: an export without a message list counts nothing", (t) => {
  const r = scan(t, { session: { info: { id: "ses_1" } } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /::warning::OpenCode did not export the session/);
  assert.equal(r.result.num_turns, 0);
  assert.deepEqual(r.result.structured_output, FINDINGS);
});

test("security-scan.yml, Run the scan on OpenCode: a request that failed is not asked for again", (t) => {
  const r = scan(t, { answer: { status: 500, body: { info: { role: "assistant" }, parts: [] } } });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.equal(r.messages.length, 1);
});

test("security-scan.yml, Run the scan on OpenCode: a server that exits ends the wait for its address", (t) => {
  const r = scan(t, { serveFails: true });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.ok(r.polls < 10, `${r.polls} polls`);
});

test("security-scan.yml, Run the scan on OpenCode: only served steps start the row again, not other parts", (t) => {
  for (const step of ["Run the scan on OpenCode", "Verify the candidate findings on OpenCode"]) {
    const r = scan(t, {
      step,
      candidates: "3",
      answer: [refused(), refused(), ANSWER],
      served: [{ steps: 1, other: 0 }, { steps: 1, other: 2 }],
    });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual(r.slept, ["60", "120"], step);
  }
});

test("security-scan.yml, Run the scan on OpenCode: a failed request is not waited on, even when it says at capacity", (t) => {
  for (const step of ["Run the scan on OpenCode", "Verify the candidate findings on OpenCode"]) {
    const r = scan(t, { step, candidates: "3", answer: [{ ...refused(), status: 500 }, ANSWER] });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.deepEqual(r.slept, [], step);
    assert.equal(r.messages.length, 1, step);
  }
});

// Errors other than Go's capacity refusal (#133), in both steps: the reply
// the message route gives for each, and the carry-on's text.
const failed = (error) => ({ status: 200, body: { info: { role: "assistant", error }, parts: [] } });
const PASSING_CARRY_ON =
  "OpenCode Go's last request failed with an error that passes, so your work stopped there. Carry on with the same task from where it stopped: the work you have done is in this session, so do not start again. Your answer is still your last message: one JSON object that fits the schema, with no other text.";
for (const [step, candidates] of [
  ["Run the scan on OpenCode", ""],
  ["Verify the candidate findings on OpenCode", "1"],
]) {
  test(`security-scan.yml, ${step}: an error a wait can fix carries the scan on in the same session`, (t) => {
    for (const [why, error, cause] of PASSING) {
      const r = scan(t, { step, candidates, answer: [failed(error), ANSWER] });
      assert.equal(r.status, 0, why + r.stdout + r.stderr);
      assert.equal(r.messages.length, 2, why);
      assert.equal(r.messages[1].parts[0].text, PASSING_CARRY_ON, why);
      assert.equal(r.requests.filter((q) => q.request === "POST /session").length, 1, why);
      assert.deepEqual(r.slept, ["60"], why);
      hasLine(r.stdout, `::warning::OpenCode Go's request failed (${cause}), so the run carries on in the same session in 60 s (carry-on 1 of 3)`, why);
    }
  });

  test(`security-scan.yml, ${step}: the carry-on stops after three, and a wait that does not fit stops it on the time budget`, (t) => {
    for (const [why, error, cause] of PASSING) {
      const r = scan(t, { step, candidates, answer: [failed(error)] });
      assert.equal(r.status, 1, why + r.stdout + r.stderr);
      assert.equal(r.messages.length, 4, why);
      assert.deepEqual(r.slept, ["60", "120", "180"], why);
      annotated(r.stdout, cause, why);
      assert.match(r.stdout, /^::error::OpenCode's run ended in error or without an answer that fits the schema \(curl status 0\); cause: /m, why);
    }
    // The count of three holds across asking for the answer again.
    const asking = scan(t, { step, candidates, answer: [failed(PASSING[0][1]), PROSE, failed(PASSING[0][1])] });
    assert.equal(asking.status, 1, asking.stdout + asking.stderr);
    assert.deepEqual(asking.slept, ["60", "120", "180"]);
    // A step served between failures starts the row of waits again.
    const reset = scan(t, { step, candidates, answer: [failed(PASSING[0][1])], served: [1, 2, 3] });
    assert.deepEqual(reset.slept, ["60", "60", "60"]);
    // 30 minutes less the 300 s reserve leaves 1500 s; 1350 s gone leaves
    // 150, enough for 60 and 120 s but not 180.
    const late = scan(t, { step, candidates, answer: [failed(PASSING[2][1])], startedAgo: 1350 });
    assert.equal(late.status, 1, late.stdout + late.stderr);
    assert.deepEqual(late.slept, ["60", "120"]);
    assert.match(
      late.stdout,
      /^::warning::OpenCode Go's request failed \(rate limit\), and a wait of 180 s would not fit in what KIT_SECURITY_TIMEOUT_MINUTES leaves, so the scan stops on the error$/m,
    );
    annotated(late.stdout, "time budget");
  });

  test(`security-scan.yml, ${step}: an error a wait cannot fix fails at once, naming its class`, (t) => {
    for (const [why, error, cause] of FATAL) {
      const r = scan(t, { step, candidates, answer: [failed(error), ANSWER] });
      assert.equal(r.status, 1, why + r.stdout + r.stderr);
      assert.equal(r.messages.length, 1, why);
      assert.deepEqual(r.slept, [], why);
      annotated(r.stdout, cause, why);
    }
    // The server's own error, when the reply is not a message.
    const server = scan(t, { step, candidates, answer: { status: 500, body: { name: "UnknownError", data: { message: `boom ${MARK}` } } } });
    annotated(server.stdout, "other");
    const refused = scan(t, { step, candidates, answer: [failed({ name: "APIError", data: { message: "[ttft_admission_refused] the cell is at capacity" } })], timeout: "5" });
    assert.equal(refused.messages.length, 1);
    annotated(refused.stdout, "time budget");
    annotated(scan(t, { step, candidates, maxTurns: "2" }).stdout, "turn limit");
    annotated(scan(t, { step, candidates, answer: PROSE }).stdout, "other");
  });
}

// The progress lines (issue 127): one fixed format, constant labels and
// numbers only.
const PROGRESS =
  /^progress: phase=(scan|verification) source=opencode wrapper=(running|waiting) elapsed=\d+s total=(\d+s|unknown) turns=(\d+|unknown) since_event=(\d+s|unknown) model_progress=(yes|no|unknown) retries=\d+ retry_wait=\d+s cli_state=(idle|busy|retry|unknown) cli_attempt=(\d+|unknown) cli_attempt_max=(\d+|unknown)$/;
const fieldsOf = (line) => Object.fromEntries(line.slice("progress: ".length).split(" ").map((f) => f.split("=")));
const seconds = (value) => Number(value.replace(/s$/, ""));
// An answer the model does not finish before the step is killed.
const SLOW = { ...ANSWER, delay: 120 };
// OpenCode's own state for the session: working, with no retry.
const BUSY = { ses_1: { type: "busy" } };
// Text a retry state carries, which must never reach the log.
const SAID = "server-said-this";

test("security-scan.yml, Run the scan on OpenCode: the last progress line before a kill tells a slow pass from a stalled one", async (t) => {
  // A slow pass: each listing of the session shows one more finished step.
  const slow = await scanKilled(t, { answer: SLOW, served: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], status: [BUSY], progress: 1 }, 4);
  // A stalled pass: two steps, then nothing more.
  const stalled = await scanKilled(t, { answer: SLOW, served: [2], status: [BUSY], progress: 1 }, 4);
  for (const [label, r] of [
    ["slow", slow],
    ["stalled", stalled],
  ]) {
    // Killed, as the job's time limit kills it, with the lines in its log.
    assert.equal(r.signal, "SIGKILL", label + r.stdout + r.stderr);
    assert.ok(r.progress.length >= 4, `${label}: ${r.stdout}`);
    for (const line of r.progress) assert.match(line, PROGRESS, label);
    const fields = r.progress.map(fieldsOf);
    for (const f of fields) {
      assert.equal(f.phase, "scan", label);
      // The wrapper is running the model, OpenCode is working on it, and
      // neither has retried.
      assert.equal(f.wrapper, "running", label);
      assert.equal(f.retries, "0", label);
      assert.equal(f.retry_wait, "0s", label);
      assert.equal(f.cli_state, "busy", label);
      assert.equal(f.cli_attempt, "0", label);
      assert.equal(f.cli_attempt_max, "0", label);
    }
    // Each line is later than the one before.
    for (let i = 1; i < fields.length; i++) assert.ok(seconds(fields[i].elapsed) > seconds(fields[i - 1].elapsed), label);
    // The reporter's interval is no provider wait.
    assert.deepEqual(r.slept, [], label);
    // Nothing of the server's address or password.
    assert.doesNotMatch(r.stdout + r.stderr, /127\.0\.0\.1/, label);
    assert.ok(!(r.stdout + r.stderr).includes(r.serve.env.OPENCODE_SERVER_PASSWORD), label);
  }
  const slowFields = slow.progress.map(fieldsOf);
  const stalledFields = stalled.progress.map(fieldsOf);
  // The slow pass: more steps on every line, each just seen.
  for (let i = 1; i < slowFields.length; i++) assert.ok(Number(slowFields[i].turns) > Number(slowFields[i - 1].turns), slow.stdout);
  for (const f of slowFields) {
    assert.equal(f.model_progress, "yes", slow.stdout);
    assert.equal(f.since_event, "0s", slow.stdout);
  }
  // The stalled pass: the same two steps, seen first and then unchanged,
  // the time since they changed growing.
  for (const f of stalledFields) assert.equal(f.turns, "2", stalled.stdout);
  assert.deepEqual(
    stalledFields.map((f) => f.model_progress),
    ["yes", ...stalledFields.slice(1).map(() => "no")],
    stalled.stdout,
  );
  for (let i = 2; i < stalledFields.length; i++)
    assert.ok(seconds(stalledFields[i].since_event) > seconds(stalledFields[i - 1].since_event), stalled.stdout);
  // The last line before the kill tells them apart.
  const lastSlow = slowFields.at(-1);
  const lastStalled = stalledFields.at(-1);
  assert.equal(lastSlow.model_progress, "yes");
  assert.equal(lastStalled.model_progress, "no");
  assert.equal(lastSlow.since_event, "0s");
  assert.ok(seconds(lastStalled.since_event) >= 2, stalled.stdout);
  assert.equal(lastStalled.wrapper, "running");
});

test("security-scan.yml, Run the scan on OpenCode: a session that cannot be read is unknown in the progress lines", async (t) => {
  // No served steps and no states: both routes answer 404.
  const r = await scanKilled(t, { answer: SLOW, progress: 1 }, 2);
  assert.equal(r.signal, "SIGKILL", r.stdout + r.stderr);
  assert.ok(r.progress.length >= 2, r.stdout);
  for (const line of r.progress) {
    assert.match(line, PROGRESS);
    const f = fieldsOf(line);
    for (const name of ["turns", "since_event", "model_progress", "cli_state", "cli_attempt", "cli_attempt_max"]) assert.equal(f[name], "unknown", line);
    assert.equal(f.wrapper, "running");
  }
});

test("security-scan.yml, Run the scan on OpenCode: OpenCode's own retry state is shown by constant labels, its attempt and the highest seen", async (t) => {
  const retry = (attempt) => ({ ses_1: { type: "retry", attempt, message: `${SAID} 127.0.0.1`, next: 1767225600000, action: { note: SAID } } });
  const states = [
    BUSY,
    retry(2),
    retry(3),
    {},
    null,
    { ses_1: { type: SAID } },
    retry("3; rm"),
    retry(-1),
    retry(1.5),
    { ses_1: SAID },
    retry(1),
    { other: { type: "busy" } },
  ];
  const r = await scanKilled(t, { answer: SLOW, served: [1], status: states, progress: 1 }, states.length);
  assert.equal(r.signal, "SIGKILL", r.stdout + r.stderr);
  assert.ok(!(r.stdout + r.stderr).includes(SAID), r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout + r.stderr, /127\.0\.0\.1/);
  const seen = r.progress.slice(0, states.length).map((line) => {
    assert.match(line, PROGRESS);
    const f = fieldsOf(line);
    return [f.cli_state, f.cli_attempt, f.cli_attempt_max];
  });
  assert.deepEqual(seen, [
    ["busy", "0", "0"],
    ["retry", "2", "2"],
    ["retry", "3", "3"],
    // A session left out is idle.
    ["idle", "0", "3"],
    // A route that cannot be read, and states not on the list.
    ["unknown", "unknown", "3"],
    ["unknown", "unknown", "3"],
    ["retry", "unknown", "3"],
    ["retry", "unknown", "3"],
    ["retry", "unknown", "3"],
    ["unknown", "unknown", "3"],
    ["retry", "1", "3"],
    ["idle", "0", "3"],
  ]);
});

test("security-scan.yml, Run the scan on OpenCode: the wrapper's own retries are counted, and its wait shows", async (t) => {
  const s = scanSetup(t, { answer: [refused("after 4 s"), SLOW], progress: 1 });
  // A sleep that waits each wait out for 3 s, so that lines fall in it.
  const realSleep = spawnSync("bash", ["-c", "command -v sleep"], { encoding: "utf8" }).stdout.trim();
  const bin = s.env.PATH.split(":")[0];
  const slept = path.join(path.dirname(bin), "slept");
  fs.writeFileSync(path.join(bin, "sleep"), `#!/bin/bash\necho "$1" >> "${slept}"\nexec "${realSleep}" 3\n`, { mode: 0o755 });
  const r = await scanKilledWith(s, 6);
  assert.equal(r.signal, "SIGKILL", r.stdout + r.stderr);
  assert.ok(r.progress.length >= 6, r.stdout);
  assert.deepEqual(r.slept, ["60"]);
  const fields = r.progress.map((line) => {
    assert.match(line, PROGRESS);
    return fieldsOf(line);
  });
  // Before the retry nothing is counted; once it is, it stays counted
  // with its wait.
  const first = fields.findIndex((f) => f.retries !== "0");
  assert.notEqual(first, -1, r.stdout);
  for (const f of fields.slice(0, first)) assert.deepEqual([f.wrapper, f.retry_wait], ["running", "0s"], r.stdout);
  for (const f of fields.slice(first)) assert.deepEqual([f.retries, f.retry_wait], ["1", "60s"], r.stdout);
  // A line falls in the wait, and the last is after it.
  assert.ok(fields.slice(first).some((f) => f.wrapper === "waiting"), r.stdout);
  assert.equal(fields.at(-1).wrapper, "running", r.stdout);
});

test("security-scan.yml, Verify the candidate findings on OpenCode: its progress lines have their own phase and elapsed time, and the job's total", async (t) => {
  const r = await scanKilled(
    t,
    { step: "Verify the candidate findings on OpenCode", candidates: "3", answer: SLOW, served: [1], startedAgo: 500, progress: 1 },
    2,
  );
  assert.equal(r.signal, "SIGKILL", r.stdout + r.stderr);
  assert.ok(r.progress.length >= 2, r.stdout);
  for (const line of r.progress) {
    assert.match(line, PROGRESS);
    const f = fieldsOf(line);
    assert.equal(f.phase, "verification");
    assert.ok(seconds(f.elapsed) < 30, line);
    assert.ok(seconds(f.total) >= 500, line);
  }
  assert.equal(stepPhase("Run the scan on OpenCode"), "scan");
  assert.equal(stepPhase("Verify the candidate findings on OpenCode"), "verification");
});

test("security-scan.yml, Run the scan on OpenCode: the progress lines change no result, and none is printed and no session read once the export begins", async (t) => {
  const quiet = scan(t, { served: [1] });
  // An answer two seconds late and an export that takes three, with a
  // line each second.
  const r = await scanKilledWith(scanSetup(t, { answer: { ...ANSWER, delay: 2 }, served: [1], status: [BUSY], exportDelay: 3, progress: 1 }), Infinity);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(r.progress.length >= 1, r.stdout);
  for (const line of r.progress) assert.match(line, PROGRESS);
  // The same result and the same text held for the model's log.
  assert.deepEqual(r.result, quiet.result);
  const summary = (x) => fs.readFileSync(path.join(x.temp, "run-log.summary"), "utf8");
  assert.equal(summary(r), summary(quiet));
  // Every line came before the export began, and so did every read of
  // the session.
  const exported = r.calls.find((c) => c.command === "export").at;
  for (const at of r.times) assert.ok(at < exported, `${at} ${exported}\n${r.stdout}`);
  const reads = r.requests.filter((q) => q.request.startsWith("GET "));
  assert.ok(reads.length >= 2, JSON.stringify(reads));
  for (const q of reads) assert.ok(q.at < exported, q.request);
  assert.equal(r.alive, false);
  assert.deepEqual(r.slept, []);
});

test("security-scan.yml, Run the scan on OpenCode: the progress lines end when the step's shell is gone", async (t) => {
  // Only the shell is killed: the loop finds it gone at its next line
  // and ends, closing the log.
  const r = await scanKilledWith(scanSetup(t, { answer: SLOW, served: [1], progress: 1 }), 1, { shell: true });
  assert.ok(r.progress.length >= 1, r.stdout);
  assert.ok(r.held !== null && r.held < 5000, `the log stayed open ${r.held} ms`);
});

test("security-scan.yml, Run the scan on OpenCode: a step that fails while the model runs stops its progress lines", (t) => {
  // A refusal, then a wait that fails: the step ends there, the loop
  // still running, a line due only every 10 s.
  const s = scanSetup(t, { answer: [refused("after 4 s"), SLOW], progress: 10 });
  // The server's start-up polls (sleep 1) still pass.
  const realSleep = spawnSync("bash", ["-c", "command -v sleep"], { encoding: "utf8" }).stdout.trim();
  fs.writeFileSync(path.join(s.env.PATH.split(":")[0], "sleep"), `#!/bin/bash\n[ "$1" != 1 ] || exec "${realSleep}" 0.05\nexit 1\n`, { mode: 0o755 });
  const begun = Date.now();
  const r = s.finish(runStep(s.dir, s.script, s.env));
  assert.equal(r.status, 1, r.stdout + r.stderr);
  // The trap stopped the loop: the step's output closed at once.
  assert.ok(Date.now() - begun < 5000, `${Date.now() - begun} ms`);
  assert.doesNotMatch(r.stdout, /^progress: /m);
});

test("security-scan.yml: the reporter is written once and sourced by each model run before it runs and before any EXIT trap", () => {
  const text = workflow();
  const writer = stepScript(FILE, "Write the progress reporter");
  // Written from the workflow itself, never read from the checkout: the
  // step's script is the heredoc and nothing else.
  assert.match(writer, /^cat > "\$RUNNER_TEMP\/progress-reporter\.sh" <<'REPORTER'\n/);
  assert.match(writer, /\nREPORTER\n$/);
  assert.equal(writer.split("\nREPORTER\n").length, 2);
  assert.equal(stepIf("Write the progress reporter"), stepIf("Write the model-error classifier"));
  // The format has constant labels only.
  assert.ok(
    writer.includes(
      "printf 'progress: phase=%s source=%s wrapper=%s elapsed=%ss total=%s turns=%s since_event=%s model_progress=%s retries=%s retry_wait=%ss cli_state=%s cli_attempt=%s cli_attempt_max=%s\\n'",
    ),
  );
  for (const [step, phase, source] of [
    ["Run the scan", "scan", "claude-code"],
    ["Run the scan on OpenCode", "scan", "opencode"],
    ["Verify the candidate findings", "verification", "claude-code"],
    ["Verify the candidate findings on OpenCode", "verification", "opencode"],
  ]) {
    const script = stepScript(FILE, step);
    const source_ = '. "$RUNNER_TEMP/progress-reporter.sh"';
    assert.equal(script.split(`\n${source_}\n`).length, 2, step);
    const at = script.indexOf(source_);
    // Before the first model run (the CLI, or the first message) and
    // before the lines start.
    const model = ["/opt/agent-kit/claude -p", 'send_through "'].map((s) => script.indexOf(s)).filter((i) => i >= 0);
    assert.equal(model.length, 1, step);
    assert.ok(at < model[0], step);
    assert.ok(at < script.indexOf("\nprogress_start\n"), step);
    const trap = script.search(/^trap /m);
    assert.ok(trap !== -1 && at < trap, step);
    const me = '. "$RUNNER_TEMP/model-error-guard.sh"';
    assert.equal(script.split(`\n${me}\n`).length, 2, step);
    assert.ok(script.indexOf(me) < trap, step);
    if (source === "opencode") {
      const pc = '. "$RUNNER_TEMP/public-content-guard.sh"';
      const pcAt = script.indexOf(pc);
      assert.notEqual(pcAt, -1, step);
      const clear = script.indexOf("\ntrap - EXIT\n");
      assert.ok(clear !== -1 && clear < pcAt, step);
    }
    assert.ok(script.includes(`\nprogress_source=${source}\n`), step);
    assert.equal(stepPhase(step), phase);
    assert.ok(text.indexOf("name: Write the progress reporter\n") < text.indexOf(`name: ${step}\n`), step);
  }
});

test("security-scan.yml: the reporter's retry file, missing or written, puts nothing on stderr", (t) => {
  const dir = tempDir(t);
  const temp = path.join(dir, "runner-temp");
  progressReporter(temp);
  const r = runStep(
    dir,
    `. "$RUNNER_TEMP/progress-reporter.sh"
progress_source=claude-code
started=$(date +%s)
progress_retry 60
progress_read
echo "read: $progress_count $progress_waited $progress_waiting"
rm -f "$progress_retries"
progress_read
echo "missing: $progress_count $progress_waited $progress_waiting"
progress_running
progress_read
echo "again: $progress_count $progress_waited $progress_waiting"
rm -f "$progress_retries"
progress_start
sleep 2
progress_stop
ls "$RUNNER_TEMP" | grep -c '\\.new$' || true
`,
    { RUNNER_TEMP: temp, PROGRESS_PHASE: "scan", AGENT_KIT_PROGRESS_INTERVAL: "1" },
  );
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.stderr, "");
  assert.match(r.stdout, /^read: 1 60 1$/m);
  assert.match(r.stdout, /^missing: 0 0 0$/m);
  assert.match(r.stdout, /^again: 0 0 0$/m);
  assert.match(r.stdout, /^progress: phase=scan source=claude-code wrapper=running elapsed=\d+s total=\d+s turns=unknown since_event=unknown model_progress=unknown retries=0 retry_wait=0s cli_state=unknown cli_attempt=unknown cli_attempt_max=unknown$/m);
  assert.match(r.stdout, /^0$/m);
});
