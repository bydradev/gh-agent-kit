// A stub of OpenCode's CLI for the OpenCode runners' tests. `models` prints
// a model list the way `opencode models opencode-go --verbose` does (1.19.3:
// each model's id line, then its JSON); every other call records its
// environment and arguments and prints the given events, one a line.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const entry = (id, variants) => [
  `opencode-go/${id}`,
  JSON.stringify(
    {
      id,
      providerID: "opencode-go",
      api: { id, url: "https://opencode.ai/inference/go/openai/v1", npm: "@ai-sdk/openai-compatible" },
      ...(variants && { variants: Object.fromEntries(variants.map((v) => [v, { reasoningEffort: v }])) }),
    },
    null,
    2,
  ),
];

// DeepSeek V4.1 Flash with the variants 1.19.3 gives it, a model listed
// before it whose id starts the same way, and one without variants last.
export const MODELS =
  [
    ...entry("deepseek-v4-pro", ["high", "max"]),
    ...entry("deepseek-v4.1-flash", ["low", "high", "max"]),
    ...entry("glm-5.3-flash"),
  ].join("\n") + "\n";

// The environment a recorded call ran with, or null when there was none.
export function readEnv(file) {
  if (!fs.existsSync(file)) return null;
  return Object.fromEntries(
    fs
      .readFileSync(file, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => l.split(/=(.*)/s).slice(0, 2)),
  );
}

// The line a run given --print-logs writes to stderr, as 1.19.3 logs a
// refused request's retry, with no newline at its end and text a pull
// request could steer, which must not run as a workflow command.
export const LOG_LINE =
  'timestamp=2026-10-28T23:56:29.931Z level=ERROR message="stream error" error.error="AI_APICallError: ::error::steered"';

// Writes the stub to dir/opencode. `models` calls are recorded apart from
// the run, in models-env and models-args. A run prints `events` and exits
// with `exit`; `runs`, a list of {events, exit}, gives each run in turn
// its own (the last again once they run out). A run that also gives
// `state` writes it to `stateFile`, as the MCP server would during that
// run. Every run's arguments and configuration are kept in calls.jsonl,
// the last run's environment and arguments in seen-env and seen-args.
export function opencodeStub(dir, { events, exit = 0, runs, models = MODELS, modelsExit = 0, stateFile }) {
  const stub = path.join(dir, "opencode");
  const files = {
    stub,
    seen: path.join(dir, "seen-env"),
    argv: path.join(dir, "seen-args"),
    calls: path.join(dir, "calls.jsonl"),
    modelsSeen: path.join(dir, "models-env"),
    modelsArgv: path.join(dir, "models-args"),
    seeds: path.join(dir, "seeds.jsonl"),
  };
  const all = runs ?? [{ events, exit }];
  all.forEach((run, i) => {
    fs.writeFileSync(
      path.join(dir, `events-${i}.jsonl`),
      run.events.map((e) => (typeof e === "string" ? e : JSON.stringify(e))).join("\n") + "\n",
    );
    if (run.state !== undefined) {
      if (!stateFile) throw new Error("a run's state needs stateFile");
      fs.writeFileSync(path.join(dir, `state-${i}.json`), JSON.stringify(run.state) + "\n");
    }
  });
  const logLine = path.join(dir, "log-line");
  fs.writeFileSync(logLine, LOG_LINE);
  const count = path.join(dir, "runs");
  const list = path.join(dir, "models.txt");
  fs.writeFileSync(list, models);
  fs.writeFileSync(
    stub,
    `#!/bin/bash
# What the configuration folder holds as the call starts (SEEDED).
seed="$XDG_CONFIG_HOME/opencode"
if [ -n "$XDG_CONFIG_HOME" ] && [ -d "$seed/node_modules" ]; then
  entries=$(ls -A "$seed/node_modules" | jq -Rcs 'split("\\n") | map(select(. != ""))')
else
  entries=null
fi
if [ -n "$XDG_CONFIG_HOME" ] && [ -f "$seed/package-lock.json" ]; then
  lock=$(jq -Rs . < "$seed/package-lock.json")
else
  lock=null
fi
jq -cn --arg command "$1" --argjson node_modules "$entries" --argjson lock "$lock" \\
  '{command: $command, seed: {node_modules: $node_modules, lock: $lock}}' >> "${files.seeds}"
if [ "$1" = models ]; then
  env > "${files.modelsSeen}"
  printf '%s\\n' "$@" > "${files.modelsArgv}"
  # A failing list prints its error where the CLI does, on stderr.
  if [ ${modelsExit} -eq 0 ]; then cat "${list}"; else cat "${list}" >&2; fi
  exit ${modelsExit}
fi
n=$(cat "${count}" 2>/dev/null || echo 0)
echo $((n + 1)) > "${count}"
i=$(( n < ${all.length - 1} ? n : ${all.length - 1} ))
exits=(${all.map((run) => run.exit ?? 0).join(" ")})
env > "${files.seen}"
printf '%s\\n' "$@" > "${files.argv}"
for arg in "$@"; do jq -cn --arg a "$arg" '$a'; done \\
  | jq -cs --arg config "$OPENCODE_CONFIG_CONTENT" '{config: ($config | fromjson), args: .}' >> "${files.calls}"
case " $* " in *" --print-logs "*) cat "${logLine}" >&2 ;; esac
if [ -f "${dir}/state-$i.json" ]; then cp "${dir}/state-$i.json" "${stateFile}"; fi
cat "${dir}/events-$i.jsonl"
exit \${exits[$i]}
`,
    { mode: 0o755 },
  );
  return files;
}

// What the stub recorded: both calls' environments and arguments, and the
// configuration each was given, and every run's arguments and configuration.
export function recorded(files) {
  const env = readEnv(files.seen);
  const modelsEnv = readEnv(files.modelsSeen);
  const lines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean) : null);
  return {
    env,
    args: lines(files.argv),
    config: env ? JSON.parse(env.OPENCODE_CONFIG_CONTENT) : null,
    calls: (lines(files.calls) ?? []).map((l) => JSON.parse(l)),
    modelsEnv,
    modelsArgs: lines(files.modelsArgv),
    modelsConfig: modelsEnv ? JSON.parse(modelsEnv.OPENCODE_CONFIG_CONTENT) : null,
    // Each call's command and what its configuration folder held then.
    seeds: (lines(files.seeds) ?? []).map((l) => JSON.parse(l)),
  };
}

const realSleep = spawnSync("bash", ["-c", "command -v sleep"], { encoding: "utf8" }).stdout.trim();

// A sleep for dir/bin, ahead of the real one on PATH: it records the
// seconds asked for in dir/slept and sleeps a twentieth of a second, so a
// step's waits are seen without being waited out.
export function sleepStub(dir) {
  const bin = path.join(dir, "bin");
  const slept = path.join(dir, "slept");
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, "sleep"), `#!/bin/bash\necho "$1" >> "${slept}"\nexec "${realSleep}" 0.05\n`, { mode: 0o755 });
  return {
    path: `${bin}:${process.env.PATH}`,
    slept: () => (fs.existsSync(slept) ? fs.readFileSync(slept, "utf8").split("\n").filter(Boolean) : []),
  };
}

// Variables the operating system gives every process, even one started with
// `env -i`: macOS sets __CF_USER_TEXT_ENCODING. Only these are left out of a
// check of the variables the MCP server starts with.
const PLATFORM_ENV = new Set(["__CF_USER_TEXT_ENCODING"]);

// The names of a started process's variables, sorted, without the
// platform's own.
export function ownEnvNames(env) {
  return Object.keys(env)
    .filter((name) => !PLATFORM_ENV.has(name))
    .sort();
}

// What an OpenCode run of the kit finds in its configuration folder when
// the CLI starts (#153): an empty node_modules and this lock, which skip
// 1.19.3's install of @opencode-ai/plugin. Held here as written, apart
// from the workflows and the command that write it.
export const SEED_LOCK = '{"packages":{"":{"dependencies":{"@opencode-ai/plugin":"*"}}}}\n';
export const SEEDED = { node_modules: [], lock: SEED_LOCK };

// Source for a stub CLI: seedState(env), what $XDG_CONFIG_HOME/opencode
// holds as it starts (node_modules' entries and the lock's text, each null
// when missing), to compare with SEEDED.
export const SEED_STATE = `
function seedState(env) {
  const dir = path.join(env.XDG_CONFIG_HOME || "/nonexistent", "opencode");
  let node_modules = null, lock = null;
  try { node_modules = fs.readdirSync(path.join(dir, "node_modules")); } catch {}
  try { lock = fs.readFileSync(path.join(dir, "package-lock.json"), "utf8"); } catch {}
  return { node_modules, lock };
}
`;

// Source for a stub CLI: snapshot(dir), the tree a model would read there
// (each path to its content, "symlink -> target" or "dir", .git marked
// but not read), and listHome(dir), the files its home holds.
export const SNAPSHOT = `
function snapshot(root) {
  const out = {};
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      const p = rel ? rel + "/" + e.name : e.name;
      if (p === ".git") { out[p] = "git"; continue; }
      if (e.isSymbolicLink()) out[p] = "symlink -> " + fs.readlinkSync(path.join(root, p));
      else if (e.isDirectory()) { out[p] = "dir"; walk(p); }
      else out[p] = fs.readFileSync(path.join(root, p), "utf8");
    }
  };
  walk("");
  return out;
}
function listHome(home) {
  const out = [];
  const walk = (rel) => {
    let entries = [];
    try { entries = fs.readdirSync(path.join(home, rel), { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = rel ? rel + "/" + e.name : e.name;
      if (e.isDirectory()) walk(p);
      else out.push(p);
    }
  };
  if (home) walk("");
  return out;
}
`;

// How OpenCode 1.19.3 writes a long output: it exits before a pipe, or
// the socket pair Node's spawnSync gives a child as stdout, has taken all
// of it (on 2026-12-07, on macOS, an export of 205,008 bytes came through a
// shell pipe as 131,072), and a file it writes to gets all of it. This
// Perl program writes the file it is given to stdout the same way, and the
// same on any system: it makes stdout non-blocking and writes once, so a
// pipe or socket pair gets no more than it can hold at once, and a file
// gets everything. A pipe holds 65,536 bytes by default on Linux, and at
// most 1,048,576 without privileges (pipe(7), read 2026-12-07); measured
// on 2026-12-07, this program got 65,536 bytes through a shell pipe on
// macOS and Linux, and through spawnSync's socket pair 65,536 on macOS and
// 146,176 on Linux. Node cannot make stdout non-blocking itself, and
// whether its own writes to a pipe block differs between systems. The
// stand-in needs perl for this, and says so when it cannot start it.
export const EARLY_EXIT = `
open(my $in, "<:raw", $ARGV[0]) or die "$!";
my $text = do { local $/; <$in> };
fcntl(STDOUT, F_SETFL, fcntl(STDOUT, F_GETFL, 0) | O_NONBLOCK) or die "$!";
syswrite(STDOUT, $text);
exit 0;
`;

// A stub of OpenCode's CLI that serves the routes the security scan's
// OpenCode steps call, written to dir/opencode, for tests that run those
// steps and the local scan command alike. spec: `models` (null fails the
// listing), `answers` (what the message route returns in turn, the last
// again once they run out: { status, body } or { status, raw }, either with
// a `delay` in seconds before the response starts), `session`
// (what export prints; null fails it), `version`, `modelsError` (what a
// failing listing prints on stderr), `exportError` (what export prints on
// stderr, failing or not), `exportSignal` (a signal export kills itself
// with, after that), `log` (a line the server logs first) and `early`
// (the listing and the export are written as 1.19.3 writes them: see
// EARLY_EXIT). Every call is recorded
// in dir/opencode-calls.jsonl with its arguments, environment, working
// directory, home and, for serve, the working tree; every request to the
// server too. tests/security-scan-local.test.mjs uses it; tests/scan-opencode.test.mjs keeps a copy of its own.
export function opencodeServerStub(dir, { models = MODELS, answers, session, version = "1.19.3", modelsError = "Error: no provider\n", exportError = "", exportSignal = null, log: logLine = "", early = false }) {
  const spec = path.join(dir, "opencode-spec.json");
  fs.writeFileSync(spec, JSON.stringify({ models, answers: [answers].flat(), session, version, modelsError, exportError, exportSignal, logLine, early }));
  const log = path.join(dir, "opencode-calls.jsonl");
  const stub = path.join(dir, "opencode");
  fs.writeFileSync(
    stub,
    `#!/usr/bin/env node
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const spec = JSON.parse(fs.readFileSync(${JSON.stringify(spec)}, "utf8"));
const record = (entry) => fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(entry) + "\\n");
${SNAPSHOT}
${SEED_STATE}
// Answers count across runs (the scan's server, then the verification's).
const counter = ${JSON.stringify(path.join(dir, "opencode-asked"))};
const nextAnswer = () => {
  const n = fs.existsSync(counter) ? Number(fs.readFileSync(counter, "utf8")) : 0;
  fs.writeFileSync(counter, String(n + 1));
  return spec.answers[Math.min(n, spec.answers.length - 1)];
};
// The listing and the export: with spec.early, written once to a
// non-blocking stdout, then the process exits (EARLY_EXIT).
const print = (text) => {
  if (!spec.early) return process.stdout.write(text);
  const file = ${JSON.stringify(path.join(dir, "opencode-out"))};
  fs.writeFileSync(file, text);
  const r = require("node:child_process").spawnSync("perl", ["-MFcntl", "-e", ${JSON.stringify(EARLY_EXIT)}, file], { stdio: ["ignore", "inherit", "inherit"] });
  if (r.error) {
    process.stderr.write("the OpenCode stand-in could not start perl (" + r.error.code + "), which it needs to write its output as 1.19.3 does (early: true)\\n");
    process.exit(1);
  }
  process.exit(r.status ?? 1);
};
const [command, ...rest] = process.argv.slice(2);
record({ command, args: rest, env: process.env, cwd: process.cwd(), pid: process.pid,
  tree: command === "serve" ? snapshot(process.cwd()) : undefined, home: listHome(process.env.HOME), seed: seedState(process.env) });
if (command === "--version") {
  process.stdout.write(spec.version + "\\n");
} else if (command === "models") {
  if (spec.models === null) {
    process.stderr.write(spec.modelsError);
    process.exit(1);
  }
  print(spec.models);
} else if (command === "export") {
  // Written whole before anything else happens, however long it is.
  for (let b = Buffer.from(spec.exportError); b.length; ) b = b.subarray(fs.writeSync(2, b));
  if (spec.exportSignal) process.kill(process.pid, spec.exportSignal);
  if (spec.session === null) process.exit(1);
  print(JSON.stringify(spec.session, null, 2));
} else if (command === "serve") {
  const auth = "Basic " + Buffer.from("opencode:" + process.env.OPENCODE_SERVER_PASSWORD).toString("base64");
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      record({ request: req.method + " " + req.url, authorised: req.headers.authorization === auth, body: body ? JSON.parse(body) : null });
      const send = (status, value) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(value));
      };
      if (req.headers.authorization !== auth) return send(401, { name: "Unauthorized" });
      if (req.method === "POST" && req.url === "/session") return send(200, { id: "ses_1" });
      if (req.method === "POST" && req.url === "/session/ses_1/message") {
        const answer = nextAnswer();
        // An answer may come late (delay, in seconds), headers and all, as
        // the real server answers only when the model's run is over.
        return setTimeout(() => {
          if (answer.raw !== undefined) {
            res.writeHead(answer.status, { "content-type": "application/json" });
            return res.end(answer.raw);
          }
          send(answer.status, answer.body);
        }, (answer.delay ?? 0) * 1000);
      }
      // The session's messages, with as many served steps as the next
      // number in dir/opencode-served.json (beside the stub) gives, the
      // last again once they run out; without that file the route answers
      // 404.
      const served = path.join(__dirname, "opencode-served.json");
      if (req.method === "GET" && req.url === "/session/ses_1/message" && fs.existsSync(served)) {
        const listed = served + ".listed";
        const n = fs.existsSync(listed) ? Number(fs.readFileSync(listed, "utf8")) : 0;
        fs.writeFileSync(listed, String(n + 1));
        const steps = JSON.parse(fs.readFileSync(served, "utf8"));
        const parts = Array.from({ length: steps[Math.min(n, steps.length - 1)] }, () => ({ type: "step-finish" }));
        return send(200, [{ info: { role: "assistant" }, parts }]);
      }
      send(404, { name: "NotFound" });
    });
  });
  if (spec.logLine) console.log(spec.logLine);
  server.listen(0, rest[rest.indexOf("--hostname") + 1], () => {
    console.log("opencode server listening on http://127.0.0.1:" + server.address().port);
  });
} else {
  process.exit(2);
}
`,
    { mode: 0o755 },
  );
  const calls = () =>
    fs.existsSync(log)
      ? fs.readFileSync(log, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l))
      : [];
  const reset = () => {
    fs.rmSync(log, { force: true });
    fs.rmSync(path.join(dir, "opencode-asked"), { force: true });
  };
  return { stub, calls, reset };
}
