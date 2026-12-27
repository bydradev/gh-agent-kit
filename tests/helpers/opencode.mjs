// A stub of OpenCode's CLI for the OpenCode runners' tests. v2's model list
// comes from GET /api/model on a short-lived `serve`; every run prints its
// JSON events, one a line, and exits with its status.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export const modelEntry = (id, variants = []) => ({
  id,
  modelID: id,
  providerID: "opencode-go",
  name: id,
  variants: variants.map((variant) => ({ id: variant })),
});

// DeepSeek V4.1 Flash with the variants OpenCode gives it, a model listed
// before it whose id starts the same way, and one without variants last.
export const MODEL_DATA = {
  location: { directory: "/repo" },
  data: [
    modelEntry("deepseek-v4-pro", ["high", "max"]),
    modelEntry("deepseek-v4.1-flash", ["low", "high", "max"]),
    modelEntry("glm-5.3-flash"),
  ],
};
export const MODELS = JSON.stringify(MODEL_DATA, null, 2) + "\n";
export const OTHER_MODELS =
  JSON.stringify({
    location: { directory: "/repo" },
    data: [{ id: "other", modelID: "other", providerID: "openai", name: "other", variants: [] }],
  }) + "\n";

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

// The line a run given --print-logs writes to stderr, as OpenCode logs a
// refused request's retry, with no newline at its end and text a pull
// request could steer, which must not run as a workflow command.
export const LOG_LINE =
  'timestamp=2026-10-28T23:56:29.931Z level=ERROR message="stream error" error.error="AI_APICallError: ::error::steered"';

// Writes the stub to dir/opencode. `serve` (the model list) is recorded in
// models-env, models-args and models-config; `run` calls are recorded in
// calls.jsonl, with the last run's env and arguments in seen-env and
// seen-args. A run prints `events` and exits with `exit`; `runs`, a list of
// {events, exit, stderr}, gives each run in turn its own (the last again
// once they run out). A run that also gives `state` writes it to
// `stateFile`, as the MCP server would during that run.
export function opencodeStub(
  dir,
  {
    events,
    exit = 0,
    runs,
    models = MODELS,
    modelsResponses,
    modelsPassword,
    modelsExit = 0,
    modelsError = "Error: no provider\n",
    stateFile,
  },
) {
  const stub = path.join(dir, "opencode");
  const files = {
    stub,
    seen: path.join(dir, "seen-env"),
    argv: path.join(dir, "seen-args"),
    calls: path.join(dir, "calls.jsonl"),
    modelsSeen: path.join(dir, "models-env"),
    modelsArgv: path.join(dir, "models-args"),
    modelsConfig: path.join(dir, "models-config"),
  };
  const all = runs ?? [{ events, exit }];
  all.forEach((run, i) => {
    fs.writeFileSync(
      path.join(dir, `events-${i}.jsonl`),
      run.events.map((e) => (typeof e === "string" ? e : JSON.stringify(e))).join("\n") + "\n",
    );
    if (run.stderr !== undefined) fs.writeFileSync(path.join(dir, `stderr-${i}`), run.stderr);
    if (run.exit !== undefined)
      fs.writeFileSync(path.join(dir, `exit-${i}`), String(run.exit));
    if (run.pauseAfter !== undefined) {
      fs.writeFileSync(path.join(dir, `pause-after-${i}`), String(run.pauseAfter));
      fs.writeFileSync(path.join(dir, `pause-ms-${i}`), String(run.pauseMs ?? 1000));
    }
    if (run.state !== undefined) {
      if (!stateFile) throw new Error("a run's state needs stateFile");
      fs.writeFileSync(path.join(dir, `state-${i}.json`), JSON.stringify(run.state) + "\n");
    }
  });
  const logLine = path.join(dir, "log-line");
  fs.writeFileSync(logLine, LOG_LINE);
  const count = path.join(dir, "runs");
  fs.writeFileSync(path.join(dir, "models.txt"), models === null ? "" : models);
  fs.writeFileSync(path.join(dir, "models-exit"), String(models === null ? modelsExit || 1 : modelsExit));
  fs.writeFileSync(path.join(dir, "models-error"), modelsError);
  if (modelsResponses !== undefined)
    fs.writeFileSync(path.join(dir, "models-responses.json"), JSON.stringify(modelsResponses));
  if (modelsPassword !== undefined)
    fs.writeFileSync(path.join(dir, "models-password"), modelsPassword);
  fs.writeFileSync(
    path.join(dir, "serve.cjs"),
    `const fs = require("node:fs");
const http = require("node:http");
const body = fs.readFileSync(${JSON.stringify(path.join(dir, "models.txt"))}, "utf8");
const responsesPath = ${JSON.stringify(path.join(dir, "models-responses.json"))};
const responses = fs.existsSync(responsesPath) ? JSON.parse(fs.readFileSync(responsesPath, "utf8")) : null;
const countPath = ${JSON.stringify(path.join(dir, "models-responses-count"))};
const passwordPath = ${JSON.stringify(path.join(dir, "models-password"))};
const expectedPassword = fs.existsSync(passwordPath)
  ? fs.readFileSync(passwordPath, "utf8")
  : (process.env.OPENCODE_SERVER_PASSWORD ?? "");
const expectedAuth = "Basic " + Buffer.from("opencode:" + expectedPassword).toString("base64");
const server = http.createServer((req, res) => {
  if (!expectedPassword || req.headers.authorization !== expectedAuth) {
    res.writeHead(401, { "content-type": "application/json" });
    res.end(JSON.stringify({ name: "Unauthorized" }));
    return;
  }
  if (req.method === "GET" && req.url === "/api/model") {
    let reply = body;
    if (responses) {
      const n = fs.existsSync(countPath) ? Number(fs.readFileSync(countPath, "utf8")) : 0;
      fs.writeFileSync(countPath, String(n + 1));
      reply = responses[Math.min(n, responses.length - 1)];
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(reply);
    return;
  }
  res.writeHead(404, { "content-type": "application/json" });
  res.end("{}");
});
server.listen(0, "127.0.0.1", () => {
  console.log("server listening on http://127.0.0.1:" + server.address().port);
});
`,
  );
  fs.writeFileSync(
    stub,
    `#!/bin/bash
if [ "$1" = serve ]; then
  echo $$ > ${JSON.stringify(path.join(dir, "models-pid"))}
  env > "${files.modelsSeen}"
  printf '%s\\n' "$@" > "${files.modelsArgv}"
  printf '%s' "$OPENCODE_CONFIG_CONTENT" > "${files.modelsConfig}"
  code=$(cat ${JSON.stringify(path.join(dir, "models-exit"))})
  if [ "$code" != 0 ]; then cat ${JSON.stringify(path.join(dir, "models-error"))} >&2; exit "$code"; fi
  exec ${JSON.stringify(process.execPath)} ${JSON.stringify(path.join(dir, "serve.cjs"))}
fi
n=$(cat "${count}" 2>/dev/null || echo 0)
echo $((n + 1)) > "${count}"
i=$(( n < ${all.length - 1} ? n : ${all.length - 1} ))
exits=(${all.map((run) => run.exit ?? 0).join(" ")})
env > "${files.seen}"
printf '%s\\n' "$@" > "${files.argv}"
for arg in "$@"; do jq -cn --arg a "$arg" '$a'; done \\
  | jq -cs --arg config "$OPENCODE_CONFIG_CONTENT" '{config: ($config | fromjson), args: .}' >> "${files.calls}"
if [ -f "${dir}/stderr-$i" ]; then cat "${dir}/stderr-$i" >&2; fi
case " $* " in *" --print-logs "*) cat "${logLine}" >&2 ;; esac
if [ -f "${dir}/state-$i.json" ]; then cp "${dir}/state-$i.json" "${stateFile}"; fi
if [ -f "${dir}/pause-after-$i" ]; then
  n=0
  while IFS= read -r line; do
    printf '%s\\n' "$line"
    n=$((n + 1))
    if [ "$n" -eq "$(cat "${dir}/pause-after-$i")" ]; then
      ${JSON.stringify(process.execPath)} -e 'setTimeout(() => {}, Number(process.argv[1]))' "$(cat "${dir}/pause-ms-$i")"
    fi
  done < "${dir}/events-$i.jsonl"
else
  cat "${dir}/events-$i.jsonl"
fi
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
  const lines = (file) =>
    fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean) : null;
  return {
    env,
    args: lines(files.argv),
    config: env ? JSON.parse(env.OPENCODE_CONFIG_CONTENT) : null,
    calls: (lines(files.calls) ?? []).map((l) => JSON.parse(l)),
    modelsEnv,
    modelsArgs: lines(files.modelsArgv),
    modelsConfig: fs.existsSync(files.modelsConfig)
      ? JSON.parse(fs.readFileSync(files.modelsConfig, "utf8").trim())
      : null,
    modelsPid: fs.existsSync(path.join(path.dirname(files.stub), "models-pid"))
      ? Number(fs.readFileSync(path.join(path.dirname(files.stub), "models-pid"), "utf8").trim())
      : null,
  };
}

// The step gave up on a model-list server that exited, instead of polling
// for its address all 120 times. Half of that leaves a loaded machine room:
// a poll can come before the server's process is seen to be gone.
export function endedPromptly(r) {
  assert.ok(r.polled.length < 60, `${r.polled.length} polls for a server that had exited`);
}

export function processGone(pid) {
  if (!pid) return true;
  try {
    process.kill(pid, 0);
    return false;
  } catch {
    return true;
  }
}

const realSleep = spawnSync("bash", ["-c", "command -v sleep"], { encoding: "utf8" }).stdout.trim();

// A sleep for dir/bin, ahead of the real one on PATH: it records the
// seconds asked for and sleeps a twentieth of a second, or the seconds
// `real` gives for them, so a step's waits are seen without being waited
// out. A model wait only follows a model run, so a sleep before
// opencodeStub's first `run` (which writes dir/runs) is a poll of the
// model-list server: it goes to dir/polled, and any later one to dir/slept.
export function sleepStub(dir, real = {}) {
  const bin = path.join(dir, "bin");
  const files = { slept: path.join(dir, "slept"), polled: path.join(dir, "polled") };
  const cases = Object.entries(real).map(([asked, s]) => `${asked}) exec "${realSleep}" ${s} ;;\n`);
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(
    path.join(bin, "sleep"),
    `#!/bin/bash
if [ -e "${path.join(dir, "runs")}" ]; then echo "$1" >> "${files.slept}"; else echo "$1" >> "${files.polled}"; fi
case $1 in
${cases.join("")}*) exec "${realSleep}" 0.05 ;;
esac
`,
    { mode: 0o755 },
  );
  const lines = (file) =>
    fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
  return {
    path: `${bin}:${process.env.PATH}`,
    // The waits after the first OpenCode run, whatever their length.
    slept: () => lines(files.slept),
    // The model-list polls before it.
    polled: () => lines(files.polled),
    // Every sleep, for a step whose CLI is not opencodeStub.
    rawSlept: () => [...lines(files.polled), ...lines(files.slept)],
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

// A stub of OpenCode's CLI for the local scan command's tests: `serve` lists
// the models on GET /api/model, and `run` prints a run's JSON events and
// exits with its status. spec: `models` (null fails the listing), `runs`
// (a list of {events, exit, delay, stderr}; the last again once they run
// out), or `answers` (each a reply object {status, body, delay} or an
// events object, translated to run events), `version`, `modelsError`, and
// `log` (a line the server logs first). Every call is recorded in
// dir/opencode-calls.jsonl with its arguments, environment, working
// directory and home.
export function opencodeServerStub(
  dir,
  {
    models = MODELS,
    modelsResponses,
    modelsPassword,
    modelsDelay = 0,
    modelsExit = 1,
    runs,
    answers = [],
    version = "2.5.1",
    modelsError = "Error: no provider\n",
    log: logLine = "",
  } = {},
) {
  const spec = path.join(dir, "opencode-spec.json");
  fs.writeFileSync(
    spec,
    JSON.stringify({
      models,
      modelsResponses,
      modelsPassword,
      modelsDelay,
      modelsExit,
      runs,
      answers: [answers].flat(),
      version,
      modelsError,
      logLine,
    }),
  );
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
const counter = ${JSON.stringify(path.join(dir, "opencode-asked"))};
const next = () => {
  const n = fs.existsSync(counter) ? Number(fs.readFileSync(counter, "utf8")) : 0;
  fs.writeFileSync(counter, String(n + 1));
  return n;
};
const [command, ...rest] = process.argv.slice(2);
record({ command, args: rest, env: process.env, cwd: process.cwd(), pid: process.pid,
  tree: command === "run" || command === "serve" ? snapshot(process.cwd()) : undefined,
  home: listHome(process.env.HOME) });
if (command === "--version") {
  process.stdout.write(spec.version + "\\n");
} else if (command === "serve") {
  if (spec.models === null) {
    process.stderr.write(spec.modelsError);
    process.exit(spec.modelsExit ?? 1);
  }
  if (spec.logLine) console.log(spec.logLine);
  fs.writeFileSync(${JSON.stringify(path.join(dir, "opencode-models-pid"))}, String(process.pid));
  const modelCount = ${JSON.stringify(path.join(dir, "opencode-models-count"))};
  const expectedPassword = spec.modelsPassword !== undefined ? spec.modelsPassword : (process.env.OPENCODE_SERVER_PASSWORD ?? "");
  const expectedAuth = "Basic " + Buffer.from("opencode:" + expectedPassword).toString("base64");
  const server = http.createServer((req, res) => {
    if (!expectedPassword || req.headers.authorization !== expectedAuth) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ name: "Unauthorized" }));
      return;
    }
    if (req.method === "GET" && req.url === "/api/model") {
      let reply = spec.models;
      if (spec.modelsResponses && spec.modelsResponses.length) {
        const n = fs.existsSync(modelCount) ? Number(fs.readFileSync(modelCount, "utf8")) : 0;
        fs.writeFileSync(modelCount, String(n + 1));
        reply = spec.modelsResponses[Math.min(n, spec.modelsResponses.length - 1)];
      }
      const send = () => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(reply);
      };
      if (spec.modelsDelay > 0) setTimeout(send, spec.modelsDelay * 1000);
      else send();
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end("{}");
  });
  server.listen(0, rest[rest.indexOf("--hostname") + 1] || "127.0.0.1", () => {
    console.log("server listening on http://127.0.0.1:" + server.address().port);
  });
} else if (command === "run") {
  const i = next();
  const run = spec.runs
    ? spec.runs[Math.min(i, spec.runs.length - 1)]
    : (() => {
        const answer = spec.answers.length ? spec.answers[Math.min(i, spec.answers.length - 1)] : {};
        if (answer.events) return answer;
        const status = answer.status ?? 200;
        const body = answer.body;
        const error = body && body.info && body.info.error ? body.info.error : (status >= 400 ? body : null);
        if (error) {
          return {
            events: [
              { type: "step_start", sessionID: "ses_1", part: { type: "step-start" } },
              { type: "error", sessionID: "ses_1", error },
            ],
            exit: 1,
            delay: answer.delay,
          };
        }
        const parts = body && Array.isArray(body.parts) ? body.parts : [];
        const text = parts.filter((p) => p && p.type === "text").map((p) => p.text).at(-1) ?? "";
        return {
          events: [
            { type: "step_start", sessionID: "ses_1", part: { type: "step-start" } },
            { type: "text", sessionID: "ses_1", part: { type: "text", text } },
            { type: "step_finish", sessionID: "ses_1", part: { reason: "stop", cost: 0.01, tokens: { input: 10, output: 2, reasoning: 3, cache: { read: 100, write: 1 } } } },
          ],
          exit: 0,
          delay: answer.delay,
        };
      })();
  if (run.stderr !== undefined) process.stderr.write(run.stderr);
  if (spec.logLine) process.stderr.write(spec.logLine);
  setTimeout(() => {
    for (const event of run.events ?? []) {
      process.stdout.write((typeof event === "string" ? event : JSON.stringify(event)) + "\\n");
    }
    if (run.signal) {
      process.kill(process.pid, run.signal);
      return;
    }
    process.exit(run.exit ?? 0);
  }, (run.delay ?? 0) * 1000);
} else {
  process.exit(2);
}
`,
    { mode: 0o755 },
  );
  const calls = () =>
    fs.existsSync(log)
      ? fs
          .readFileSync(log, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((l) => JSON.parse(l))
      : [];
  const reset = () => {
    fs.rmSync(log, { force: true });
    fs.rmSync(path.join(dir, "opencode-asked"), { force: true });
    fs.rmSync(path.join(dir, "opencode-models-count"), { force: true });
    fs.rmSync(path.join(dir, "opencode-models-pid"), { force: true });
  };
  return { stub, calls, reset };
}
