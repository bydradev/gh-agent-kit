import { spawn, spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { root, tempDir } from "./helpers/server.mjs";
import {
  modelErrorGuard,
  oneError,
  progressReporter,
  publicContentGuard,
  runStep,
  spawnStep,
  stepScript,
} from "./helpers/workflow.mjs";

const waitWhenOwned = `
if (!process.connected) process.exit(0);
const orphaned = () => process.exit(0);
process.once("disconnect", orphaned);
process.once("message", () => {
  process.removeListener("disconnect", orphaned);
  process.disconnect();
  setTimeout(() => {}, 60000);
});
`;

const FILE = "security-scan.yml";
const steps = {
  claude: ["Run the scan", "Verify the candidate findings"],
  opencode: ["Run the scan on OpenCode", "Verify the candidate findings on OpenCode"],
  openai: ["Run the scan on OpenAI", "Verify the candidate findings on OpenAI"],
};
const restart =
  /^::warning::Restarting stalled security scan model pass \(restart=1, limit=60s, remaining=\d+s\)$/m;
const structured = { files_reviewed: 2, findings: [] };
const verified = { verdicts: [{ id: "F1", keep: true, confidence: 9, reason: "Verified input." }] };
const verifySchema = {
  type: "object",
  required: ["verdicts"],
  properties: {
    verdicts: {
      type: "array",
      items: {
        type: "object",
        required: ["id", "keep", "confidence", "reason"],
        properties: {
          id: { type: "string" },
          keep: { type: "boolean" },
          confidence: { type: "integer" },
          reason: { type: "string" },
        },
      },
    },
  },
};

function processState(pid) {
  const status = spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" });
  if (status.error) throw status.error;
  if (status.status === 0) return status.stdout.trim();
  if (status.status === 1 && !status.stdout.trim() && !status.stderr.trim()) return "";
  throw new Error("could not read fixture process state: " + status.stderr);
}

function processGone(pid) {
  try {
    process.kill(pid, 0);
    // A dead detached server may briefly remain in the process table.
    const state = processState(pid);
    if (state) return state.startsWith("Z");
    // The kernel may have reaped the process between the first two calls.
    process.kill(pid, 0);
    return false;
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
    return true;
  }
}

function fixturePid(pid) {
  return Number.isInteger(pid) && pid > 1 && pid <= 0x7fffffff;
}

function stopIfAlive(pid) {
  try {
    process.kill(pid, "SIGKILL");
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
  }
}

function stopRecordedProcess(pid, marker) {
  if (!fixturePid(pid)) return;
  const { status, stdout } = spawnSync("ps", ["-ww", "-o", "args=", "-p", String(pid)], {
    encoding: "utf8",
  });
  if (status === 0 && (" " + stdout.trim() + " ").includes(" " + marker + " ")) stopIfAlive(pid);
}

function stepGroupHasAnchor(pid, anchor) {
  const { status, stdout } = spawnSync("ps", ["-axwwo", "pgid=,args="], { encoding: "utf8" });
  if (status !== 0) return false;
  return stdout.split("\n").some((line) => {
    const match = line.trim().match(/^(\d+)\s+(.+)$/);
    return match?.[1] === String(pid) && match[2].endsWith(" " + anchor);
  });
}

async function run(
  t,
  provider,
  behavior,
  {
    verification = false,
    started = 10000,
    timeoutMinutes = "30",
    stallMinutes = "1",
    checkLog = false,
  } = {},
) {
  const dir = tempDir(t);
  const temp = path.join(dir, "runner-temp");
  const bin = path.join(dir, "bin");
  const clock = path.join(dir, "clock");
  const tracked = path.join(dir, "attempts");
  const serverPid = path.join(dir, "server-pid");
  const cleanupReady = path.join(dir, "cleanup-ready");
  const cleanupInterrupted = path.join(dir, "cleanup-interrupted");
  const staleSample = path.join(dir, "stale-sample");
  const listDiagnostic = path.join(dir, "list-diagnostic");
  const groupAnchor = path.join(dir, "group-anchor");
  const serverMarker = path.join(dir, "detached-server");
  const result = path.join(temp, "result.json");
  fs.mkdirSync(bin);
  const check = path.join(root, "tests/fixtures/name-list-check.mjs");
  publicContentGuard(
    t,
    temp,
    checkLog ? { ".github/scripts/public-content.mjs": fs.readFileSync(check, "utf8") } : {},
  );
  modelErrorGuard(temp, FILE);
  progressReporter(temp);
  if (behavior === "watchdog-setup-error") fs.mkdirSync(path.join(temp, "progress-scan-watch"));
  fs.writeFileSync(clock, "10000\n");
  fs.writeFileSync(tracked, "");
  fs.writeFileSync(path.join(bin, "date"), '#!/bin/bash\nexec cat "$FIXTURE_CLOCK"\n', {
    mode: 0o755,
  });
  fs.writeFileSync(
    path.join(bin, "curl"),
    `#!/bin/bash
case " $* " in
  *" --connect-timeout 5 --max-time 10 "*) ;;
  *) exit 90 ;;
esac
printf '%s\\n' '{"data":[{"providerID":"opencode-go","modelID":"deepseek-v4.1-flash"}]}'
`,
    { mode: 0o755 },
  );
  if (behavior === "cancel-cleanup") {
    const pgrep = spawnSync("bash", ["-c", "command -v pgrep"], { encoding: "utf8" }).stdout.trim();
    // Pause the monitor's second tree lookup after it has stopped the CLI
    // and the step shell has returned from waiting for that process.
    fs.writeFileSync(
      path.join(bin, "pgrep"),
      `#!/bin/bash
pidfile="$RUNNER_TEMP/progress-scan-watch.pid"
if [ "$1" = -P ] && read -r model 2>/dev/null < "$pidfile" &&
  [ "$2" = "$model" ] && ! kill -0 "$model" 2>/dev/null; then
  for _ in {1..40}; do
    [ ! -f "$RUNNER_TEMP/progress-scan-watch.done" ] || break
    sleep 0.05
  done
  if [ -f "$RUNNER_TEMP/progress-scan-watch.done" ]; then
    : > "$FIXTURE_CLEANUP_READY"
    for _ in {1..180}; do
      [ ! -f "$FIXTURE_CLEANUP_INTERRUPTED" ] || break
      sleep 0.05
    done
    [ -f "$FIXTURE_CLEANUP_INTERRUPTED" ] || exit 91
  fi
fi
exec "${pgrep}" "$@"
`,
      { mode: 0o755 },
    );
  }
  const schema = path.join(temp, verification ? "verify-schema.json" : "scan-schema.json");
  fs.writeFileSync(schema, JSON.stringify(verification ? verifySchema : {}));
  const input = path.join(temp, "scan-input");
  if (verification) {
    fs.mkdirSync(input, { recursive: true });
    fs.writeFileSync(path.join(input, "candidates.json"), '{"findings":[{"id":"F1"}]}');
  }
  fs.writeFileSync(path.join(temp, "claude-settings.json"), "{}");
  const executable = {
    claude: path.join(bin, "claude.mjs"),
    opencode: path.join(bin, "opencode.mjs"),
    openai: path.join(temp, "openai-runner.mjs"),
  }[provider];
  fs.writeFileSync(
    executable,
    `#!${process.execPath}
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
const {
  FIXTURE_CLOCK, FIXTURE_ATTEMPTS, FIXTURE_SERVER, FIXTURE_SERVER_MARKER, FIXTURE_STALE_SAMPLE,
  FIXTURE_LIST_DIAGNOSTIC, RUNNER_TEMP, RESULT,
} = process.env;
const provider = ${JSON.stringify(provider)};
const behavior = ${JSON.stringify(behavior)};
const args = process.argv.slice(2);
const json = (value) => console.log(JSON.stringify(value));
${processState.toString()}
${processGone.toString()}
const publish = (file, value) => {
  fs.writeFileSync(file + ".tmp", value);
  fs.renameSync(file + ".tmp", file);
};
async function waitForMarker(file) {
  for (let poll = 0; poll < 180 && !fs.existsSync(file); poll++) await delay(50);
  if (!fs.existsSync(file)) throw new Error("watchdog did not reach the expected poll");
}
const tick = (seconds) => {
  const now = Number(fs.readFileSync(FIXTURE_CLOCK, "utf8"));
  publish(FIXTURE_CLOCK, (now + seconds) + "\\n");
};
const finish = (turn) => {
  if (provider === "opencode") json({ type: "step_finish", sessionID: "session-" + process.pid, part: {} });
  if (provider === "claude") json({ type: "stream_event", parent_tool_use_id: null, event: { type: "message_stop" } });
  if (provider === "openai")
    fs.writeFileSync(path.join(RUNNER_TEMP, "openai-completed-turns"), turn + "\\n");
};
async function main() {
  if (args[0] === "serve") {
    publish(FIXTURE_SERVER, String(process.pid));
    fs.writeSync(2, "fixture model-list diagnostic\\n");
    fs.writeFileSync(FIXTURE_LIST_DIAGNOSTIC, "");
    console.log("http://127.0.0.1:12345");
    await delay(30000);
    return;
  }
  const previous = fs.readFileSync(FIXTURE_ATTEMPTS, "utf8");
  const attempts = previous.trim().split("\\n").filter(Boolean).map(JSON.parse);
  const attempt = attempts.length;
  const previousServer = attempts.at(-1)?.modelServerPid;
  const previousServerGone = previousServer ? processGone(previousServer) : undefined;
  let server;
  if (provider === "opencode" && (behavior === "repeat" || behavior === "budget" || behavior === "cancel-cleanup" || (["restart", "stopped"].includes(behavior) && attempt === 0))) {
    // OpenCode v2 starts its standalone server detached. This child
    // deliberately outlives ordinary CLI termination unless cleaned up.
    // The IPC peer exits if the parent dies before recording ownership.
    server = spawn(process.execPath, ["-e", ${JSON.stringify(waitWhenOwned)}, FIXTURE_SERVER_MARKER], {
      detached: true, stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    server.unref();
    server.channel.unref();
  }
  publish(FIXTURE_ATTEMPTS, previous + JSON.stringify({
    pid: process.pid, args, modelServerPid: server?.pid, previousServerGone,
  }) + "\\n");
  server?.send("owned");
  const output = ${JSON.stringify(verification ? verified : structured)};
  if (${verification}) {
    const candidates = JSON.parse(fs.readFileSync(path.join(process.env.SCAN_INPUT, "candidates.json"), "utf8"));
    if (candidates.findings[0]?.id !== output.verdicts[0].id) throw new Error("wrong candidate");
  }
  const final = { type: "result", subtype: "success", is_error: false, num_turns: 1, structured_output: output };
  if (provider === "opencode") json({ type: "step_start", sessionID: "session-" + process.pid });
  if (provider === "openai" && behavior !== "legacy") finish(0);
  await delay(400);
  if (behavior === "cancel") {
    await delay(30000);
    return;
  } else if (behavior === "backoff" || behavior === "backoff-stale-sample") {
    fs.writeFileSync(path.join(RUNNER_TEMP, "openai-completed-turns.backoff"), "1 10040 10100\\n");
    if (behavior === "backoff") finish(1);
    tick(40);
    if (behavior === "backoff-stale-sample") {
      // Publish the turn only after the watchdog sampled the old counter
      // alongside the new backoff record.
      await waitForMarker(FIXTURE_STALE_SAMPLE);
      finish(1);
    }
    await waitForMarker(FIXTURE_STALE_SAMPLE + ".ready");
    tick(65);
    await waitForMarker(FIXTURE_STALE_SAMPLE + ".decision");
    finish(2);
  } else if (behavior === "backoff-unrelated" || behavior === "backoff-expired") {
    if (attempt === 0) {
      const unrelated = behavior === "backoff-unrelated";
      tick(40);
      finish(1);
      // The unrelated record is still active at 10101, when we expect a stall.
      const record = unrelated ? "2 10042 10102" : "1 10040 10100";
      publish(path.join(RUNNER_TEMP, "openai-completed-turns.backoff"), record + "\\n");
      await waitForMarker(FIXTURE_STALE_SAMPLE);
      tick(unrelated ? 61 : 121);
      await delay(30000);
      return;
    }
  } else if (behavior === "stopped" && attempt === 0) {
    process.kill(process.pid, "SIGSTOP");
    await delay(30000);
    return;
  } else if (behavior === "budget") {
    tick(250);
    await delay(30000);
    return;
  } else if (behavior === "provider-error") {
    tick(30);
    json({ ...final, subtype: "error", is_error: true, errors: ["API error 503"] });
    process.exitCode = 1;
    return;
  } else if (behavior === "restart-progress") {
    finish(1);
    if (provider === "opencode" && attempt === 0) json({ type: "retry", attempt: 4 });
    await waitForMarker(FIXTURE_STALE_SAMPLE + ".reported-" + attempt);
    if (attempt === 0) {
      await waitForMarker(FIXTURE_STALE_SAMPLE + ".watched");
      tick(61);
      await delay(30000);
      return;
    }
  } else if (behavior === "slow") {
    for (let turn = 1; turn <= 3; turn++) {
      tick(40);
      finish(turn);
      await waitForMarker(FIXTURE_STALE_SAMPLE + ".turn-" + turn);
    }
  } else if (behavior === "legacy") {
    tick(61);
    await delay(1200);
  } else if (behavior === "repeat" || attempt === 0) {
    // The first session can emit text or a misleading result as it stalls.
    // None can restart the inactivity clock or become the scan result.
    const text = "fixture untrusted stream text";
    if (provider === "opencode") {
      json({ type: "text", part: { text } });
      for (let line = 1; line <= 55; line++) {
        console.error("fixture stderr attempt " + (attempt + 1) + " line " + line);
      }
      console.error("::warning::" + (${JSON.stringify(checkLog === "allow")} ? "fixture-public-label" : "fixture-private-label"));
    }
    if (provider === "claude") {
      json({ type: "stream_event", parent_tool_use_id: "child", event: { type: "message_stop" } });
      json({ ...final, result: text, num_turns: 7, structured_output: { ...output, files_reviewed: 7 } });
    }
    if (provider === "openai") console.log(text);
    tick(61);
    await delay(30000);
    return;
  }
  if (provider === "opencode") {
    json({ type: "text", part: { text: JSON.stringify(output) } });
    finish(1);
  }
  if (provider === "claude") json(final);
  if (provider === "openai") fs.writeFileSync(RESULT, JSON.stringify(final), { flag: "wx" });
}
main().catch(() => { process.exitCode = 1; });
`,
    { mode: 0o755 },
  );
  const name = steps[provider][Number(verification)];
  const script = stepScript(FILE, name)
    .replaceAll("/opt/agent-kit/claude", executable)
    .replaceAll("/opt/agent-kit/opencode", executable);
  // The anchor reserves this detached group ID after Bash exits. Its
  // unique argument identifies the group even if no step script is left,
  // and its redirected streams cannot delay the child's close event.
  const anchor = `"$FIXTURE_NODE" -e 'setTimeout(() => {}, 60000)' "$FIXTURE_GROUP_ANCHOR" >/dev/null 2>&1 &\n`;
  const observedTurn = behavior === "backoff-stale-sample" ? 0 : 1;
  const observedBackoff = behavior === "backoff-unrelated" ? 2 : 1;
  const observeBackoff = `read() {
    # This read sleeps only after the watchdog has decided to keep running.
    if [ "$1 $2" = "-r -t" ] && [ "$4 $5" = "-u 6" ]; then
      case "$now:$turns" in
        10040:1) : > "$FIXTURE_STALE_SAMPLE.ready" ;;
        10105:1) : > "$FIXTURE_STALE_SAMPLE.decision" ;;
      esac
      if [ "${behavior}" = restart-progress ] && [ "$now:$turns" = 10000:1 ]; then
        : > "$FIXTURE_STALE_SAMPLE.watched"
      fi
      if [ "${behavior}" = slow ]; then
        case "$now:$turns" in
          10040:1|10080:2|10120:3) : > "$FIXTURE_STALE_SAMPLE.turn-$turns" ;;
        esac
      fi
    fi
    builtin read "$@" || return
    if [ "$*" = "-r count" ] && [ "$count" = ${observedTurn} ] &&
      [ "$backoff_turn" = ${observedBackoff} ] &&
      [ "$now" -eq 10040 ]; then
      : > "$FIXTURE_STALE_SAMPLE"
    fi
  }\n`;
  const fixtureScript = anchor + (
    behavior === "pipe-holder"
      ? '/bin/sleep 60 &\nprintf "fixture pipe holder %s\\n" "$!"\nprintf \'{"pid":\' > "$FIXTURE_ATTEMPTS"\nexit 0\n'
      : (behavior.startsWith("backoff") || behavior === "slow" || behavior === "restart-progress" ? observeBackoff : "") + script
  );
  const child = spawnStep(dir, fixtureScript, {
    PATH: bin + path.delimiter + process.env.PATH,
    FIXTURE_CLOCK: clock,
    FIXTURE_ATTEMPTS: tracked,
    FIXTURE_SERVER: serverPid,
    FIXTURE_CLEANUP_READY: cleanupReady,
    FIXTURE_CLEANUP_INTERRUPTED: cleanupInterrupted,
    FIXTURE_STALE_SAMPLE: staleSample,
    FIXTURE_LIST_DIAGNOSTIC: listDiagnostic,
    FIXTURE_GROUP_ANCHOR: groupAnchor,
    FIXTURE_NODE: process.execPath,
    FIXTURE_SERVER_MARKER: serverMarker,
    RUNNER_TEMP: temp,
    SCAN_INPUT: input,
    CANDIDATES: verification ? "1" : "",
    RESULT: result,
    HELD: path.join(temp, "held"),
    SCHEMA: schema,
    KIT_SECURITY_MODEL: "deepseek-v4.1-flash",
    KIT_SECURITY_MAX_TURNS: "80",
    KIT_SECURITY_PROVIDER: "anthropic",
    KIT_SECURITY_TIMEOUT_MINUTES: timeoutMinutes,
    KIT_SECURITY_STALL_MINUTES: stallMinutes,
    AGENT_KIT_STARTED: String(started),
    AGENT_KIT_PROGRESS_INTERVAL: "1",
    AGENT_KIT_OPENCODE_API_KEY: "fixture-opencode-key",
    ANTHROPIC_API_KEY: "fixture-anthropic-key",
    OPENAI_API_KEY: "fixture-openai-key",
    PROGRESS_PHASE: verification ? "verification" : "scan",
  });
  const attempts = (recoverIncomplete = false) =>
    fs.readFileSync(tracked, "utf8").trim().split("\n").filter(Boolean).flatMap((line) => {
      try {
        return [JSON.parse(line)];
      } catch (error) {
        if (!recoverIncomplete || !(error instanceof SyntaxError)) throw error;
        return [];
      }
    });
  const modelListPid = () =>
    fs.existsSync(serverPid) ? Number(fs.readFileSync(serverPid, "utf8")) : undefined;
  let reaped = false;
  try {
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      if (behavior === "restart-progress") {
        const restartAt = stdout.search(restart);
        const attempt = restartAt === -1 ? 0 : 1;
        const stage = stdout.slice(Math.max(restartAt, 0));
        let sampled = /^progress: .* turns=1 /m;
        if (provider === "opencode") {
          sampled = attempt === 0
            ? /^progress: .* turns=1 .* cli_state=retry cli_attempt=4 cli_attempt_max=4$/m
            : /^progress: .* turns=1 .* cli_state=busy cli_attempt=0 /m;
        }
        if (sampled.test(stage)) fs.writeFileSync(staleSample + ".reported-" + attempt, "");
      }
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    const timeout = setTimeout(() => child.kill("SIGINT"), 20000);
    let hardTimeout;
    const expired = new Promise((_, reject) => {
      hardTimeout = setTimeout(
        () => {
          reject(new Error("scan fixture exceeded its hard deadline\n" + stdout + stderr));
        },
        behavior === "pipe-holder" ? 1500 : 24000,
      );
    });
    let closedAt;
    const closed = new Promise((resolve, reject) => {
      child.once("close", (status) => {
        closedAt = performance.now();
        resolve(status);
      });
      child.once("error", reject);
    });
    let status;
    let interruptedAt;
    try {
      if (behavior === "stopped") {
        let stopped = false;
        for (let poll = 0; poll < 120 && !stopped; poll++) {
          const model = attempts()[0]?.pid;
          stopped = Boolean(model && processState(model).startsWith("T"));
          if (!stopped) await delay(50);
        }
        assert.ok(stopped, "the fixture CLI did not stop before advancing the stall clock");
        fs.writeFileSync(clock + ".tmp", "10061\n");
        fs.renameSync(clock + ".tmp", clock);
      }
      if (behavior === "cancel-cleanup") {
        for (let poll = 0; poll < 180 && !fs.existsSync(cleanupReady); poll++) await delay(50);
        assert.ok(
          fs.existsSync(cleanupReady),
          "the OpenCode monitor did not reach its detached cleanup",
        );
        interruptedAt = performance.now();
        assert.ok(child.kill("SIGINT"), "could not interrupt the step during teardown");
        fs.writeFileSync(cleanupInterrupted, "");
      }
      if (behavior === "cancel") {
        for (let poll = 0; poll < 120 && attempts().length === 0; poll++) await delay(50);
        assert.equal(attempts().length, 1, "the OpenAI fixture did not start");
        child.kill("SIGINT");
      }
      status = await Promise.race([closed, expired]);
    } finally {
      clearTimeout(timeout);
      clearTimeout(hardTimeout);
    }
    const recorded = attempts();
    for (const { pid } of recorded) {
      assert.ok(fixturePid(pid), "invalid fixture model PID");
      assert.throws(() => process.kill(pid, 0), { code: "ESRCH" }, "the model process survived");
    }
    const modelServers = recorded.map(({ modelServerPid }) => modelServerPid).filter((pid) => pid !== undefined);
    assert.ok(modelServers.every(fixturePid), "invalid fixture model server PID");
    // A detached child can briefly be a zombie before its new parent reaps it.
    for (let poll = 0; poll < 20 && modelServers.some((pid) => !processGone(pid)); poll++)
      await delay(50);
    assert.ok(modelServers.every(processGone), "an OpenCode model server survived");
    const listPid = modelListPid();
    if (listPid !== undefined) {
      assert.ok(fixturePid(listPid), "invalid fixture model-list PID");
      assert.throws(() => process.kill(listPid, 0), { code: "ESRCH" }, "the model-list server survived");
    }
    reaped = true;
    const privateText = /fixture-(anthropic|openai|opencode)-key|fixture untrusted stream text/;
    assert.doesNotMatch(stdout + stderr, privateText);
    assert.doesNotMatch(stdout + stderr, /fixture stderr attempt|fixture-(private|public)-label/);
    const printName = verification
      ? "Print the verification run's log"
      : "Print the scan run's log";
    const printed =
      provider === "opencode"
        ? runStep(dir, stepScript(FILE, printName), {
            RUNNER_TEMP: temp,
            HELD: path.join(temp, "held"),
            RUN_OUTCOME: status === 0 ? "success" : "failure",
            PROGRESS_PHASE: verification ? "verification" : "scan",
            PRIVATE_REPO_NAMES: "fixture-private-label",
          })
        : undefined;
    if (printed) {
      assert.equal(printed.status, 0, printed.stdout + printed.stderr);
      if (behavior === "budget") {
        assert.ok(fs.existsSync(listDiagnostic), "the model-list server did not write stderr");
        assert.doesNotMatch(
          stdout + stderr + printed.stdout + printed.stderr,
          /fixture model-list diagnostic/,
        );
      }
      assert.doesNotMatch(printed.stdout + printed.stderr, privateText);
      assert.doesNotMatch(printed.stderr, /fixture stderr attempt|fixture-(private|public)-label/);
    }
    const resultText = fs.existsSync(result) ? fs.readFileSync(result, "utf8").trim() : "";
    return {
      log: printed?.stdout,
      status,
      stdout,
      stderr,
      recorded,
      clock: Number(fs.readFileSync(clock, "utf8")),
      cancellationMs: interruptedAt === undefined ? undefined : closedAt - interruptedAt,
      staleSampleObserved: fs.existsSync(staleSample),
      result: resultText === "" ? undefined : JSON.parse(resultText),
    };
  } finally {
    try {
      if (!reaped) {
        const listPid = modelListPid();
        stopRecordedProcess(listPid, executable);
        for (const attempt of attempts(true)) {
          stopRecordedProcess(attempt?.modelServerPid, serverMarker);
          stopRecordedProcess(attempt?.pid, executable);
        }
      }
    } finally {
      try {
        const live = child.exitCode === null && child.signalCode === null;
        if (fixturePid(child.pid) && (live || stepGroupHasAnchor(child.pid, groupAnchor))) {
          stopIfAlive(-child.pid);
        }
      } finally {
        child.stdout.destroy();
        child.stderr.destroy();
      }
    }
  }
}

test("the scan job records its start before taking settings or installing a runner", (t) => {
  const dir = tempDir(t);
  const githubEnv = path.join(dir, "github-env");
  const start = "Record the scan job's start";
  const workflow = fs.readFileSync(path.join(root, ".github/workflows", FILE), "utf8");
  assert.match(
    workflow.slice(workflow.indexOf("\n  security:")),
    /\n    steps:\n      - name: Record the scan job's start\n/,
  );
  const run = runStep(dir, stepScript(FILE, start), { GITHUB_ENV: githubEnv });
  assert.equal(run.status, 0, run.stderr);
  assert.match(fs.readFileSync(githubEnv, "utf8"), /^AGENT_KIT_STARTED=\d+\n$/);
});

for (const provider of Object.keys(steps)) {
  test(`${provider} restarts a stalled scan in a fresh session`, async (t) => {
    const r = await run(t, provider, "restart");
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(r.recorded.length, 2);
    assert.match(r.stdout, restart);
    assert.deepEqual(r.result.structured_output, structured);
    assert.equal(r.result.num_turns, 1);
    if (provider === "opencode") {
      assert.ok(r.recorded[0].modelServerPid);
      assert.doesNotMatch(r.log, /fixture stderr attempt|fixture-private-label/);
      assert.equal(
        r.recorded[1].previousServerGone,
        true,
        "the previous server survived into the retry",
      );
    }
    for (const { args } of r.recorded) {
      assert.ok(!args.includes("--session") && !args.includes("--resume"));
      if (provider === "claude") {
        assert.ok(args.includes("--no-session-persistence"));
        assert.ok(args.includes("--include-partial-messages"));
      }
      if (provider === "opencode") assert.ok(args.includes("--standalone"));
    }
  });

  test(`${provider} ends verification after the second stall with no completed result`, async (t) => {
    const r = await run(t, provider, "repeat", { verification: true, checkLog: provider === "opencode" ? "allow" : false });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.equal(r.recorded.length, 2);
    if (provider === "opencode") {
      assert.ok(r.recorded.every(({ modelServerPid }) => modelServerPid));
      const tail = r.log.match(/^::stop-commands::([0-9a-f]{32})\n([\s\S]*?)^::\1::$/m);
      assert.ok(tail, r.log);
      assert.deepEqual(tail[2].trimEnd().split("\n"), [
        "OpenCode's log after the run was stopped by the watchdog, its last 50 lines:",
        ...Array.from({ length: 49 }, (_, i) => "fixture stderr attempt 2 line " + (i + 7)),
        "::warning::fixture-public-label",
      ]);
      assert.doesNotMatch(
        r.log.replace(tail[0], ""),
        /fixture stderr attempt|fixture-public-label/,
      );
      assert.equal(
        r.recorded[1].previousServerGone,
        true,
        "the previous server survived into the retry",
      );
    }
    assert.match(r.stdout, restart);
    assert.doesNotMatch(r.stdout, /; cause: time budget/);
    assert.match(
      r.stdout,
      /^::error::Security scan model pass stalled again \(limit=60s, restarts=1\)$/m,
    );
    oneError(r.stdout);
    assert.equal(r.result, undefined);
  });

  test(`${provider} does not restart when the job needs its verification and record time`, async (t) => {
    // A start of 8811 leaves 550 s after the fixture advances 61 s.
    const r = await run(t, provider, "restart", {
      started: 8811,
      checkLog: provider === "opencode",
    });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.equal(r.recorded.length, 1);
    assert.doesNotMatch(r.stdout, restart);
    assert.match(
      r.stdout,
      /^::error::Security scan model pass stalled with too little time to restart \(limit=60s, remaining=550s, required=551s\); cause: time budget$/m,
    );
    oneError(r.stdout);
    assert.equal(r.result, undefined);
    if (provider === "opencode") {
      assert.match(r.log, /^the run's log text is withheld:/m);
      assert.doesNotMatch(r.log, /fixture stderr attempt|fixture-private-label/);
    }
  });

  test(`${provider} allows a long verification that keeps completing steps`, async (t) => {
    const r = await run(t, provider, "slow", { verification: true });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(r.recorded.length, 1);
    assert.doesNotMatch(r.stdout, restart);
    assert.deepEqual(r.result.structured_output, verified);
    assert.equal(r.clock, 10120);
  });
}

for (const provider of ["claude", "openai"]) {
  test(`${provider} reports the first turn again after a fresh watchdog session`, async (t) => {
    const r = await run(t, provider, "restart-progress", { verification: provider === "openai" });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(r.recorded.length, 2);
    assert.match(r.stdout, restart);
    const restartAt = r.stdout.search(restart);
    const firstTurn = /^progress: .* turns=1 since_event=0s model_progress=yes /m;
    assert.match(r.stdout.slice(0, restartAt), firstTurn);
    assert.match(
      r.stdout.slice(restartAt),
      /^progress: .* elapsed=61s total=61s turns=1 since_event=0s model_progress=yes /m,
    );
  });
}

test("OpenCode keeps its peak CLI retry count after a fresh watchdog session", async (t) => {
  const r = await run(t, "opencode", "restart-progress");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.recorded.length, 2);
  assert.match(r.stdout, restart);
  const restartAt = r.stdout.search(restart);
  assert.match(r.stdout.slice(0, restartAt), /cli_state=retry cli_attempt=4 cli_attempt_max=4$/m);
  assert.match(
    r.stdout.slice(restartAt),
    /^progress: .* turns=1 .* cli_state=busy cli_attempt=0 cli_attempt_max=4$/m,
  );
});

test("an older trusted OpenAI runner can complete without a turn counter", async (t) => {
  const r = await run(t, "openai", "legacy");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.recorded.length, 1);
  assert.doesNotMatch(r.stdout, restart);
  assert.match(r.stdout, /elapsed=61s.*turns=unknown/);
  assert.deepEqual(r.result.structured_output, structured);
});

for (const verification of [false, true]) {
  test("OpenCode withholds watchdog stderr without a base checker (" + (verification ? "verification" : "scan") + ")", async (t) => {
    const r = await run(t, "opencode", "restart", { verification, started: verification ? 8620 : 8811 });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.equal(r.recorded.length, 1);
    assert.match(r.stdout, /; cause: time budget$/m);
    assert.match(r.log, /withheld: the base has no public-content checker/);
    assert.doesNotMatch(r.log, /fixture stderr attempt|fixture-private-label/);
  });

  test(`the job budget stops a short OpenCode ${verification ? "verification" : "scan"} without printing model-list logs`, async (t) => {
    const r = await run(t, "opencode", "budget", {
      timeoutMinutes: "5",
      stallMinutes: "5",
      verification,
    });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.equal(r.recorded.length, 1);
    assert.doesNotMatch(r.stdout, restart);
    assert.match(
      r.stdout,
      /^::error::Security scan model pass cannot continue within the job time budget \(remaining=50s, report_margin=60s\); cause: time budget$/m,
    );
    oneError(r.stdout);
    assert.equal(r.result, undefined);
    assert.equal(r.log, "", "watchdog failure with empty stderr must not show model-list logs");
  });
}

for (const verification of [false, true]) {
  test(`Claude Code refuses a provider-error wait near the job deadline (${verification ? "verification" : "scan"})`, async (t) => {
    const r = await run(t, "claude", "provider-error", { started: 8330, verification });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.equal(r.recorded.length, 1);
    assert.doesNotMatch(r.stdout, /runs once more/);
    assert.match(
      r.stdout,
      /^::error::Security scan model pass cannot continue within the job time budget \(remaining=100s, report_margin=60s\); cause: time budget$/m,
    );
    oneError(r.stdout);
    assert.equal(r.result, undefined);
  });
}

test("the exact remaining stall, verification and reporting budget admits a restart", async (t) => {
  const r = await run(t, "claude", "restart", { started: 8812 });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.recorded.length, 2);
  assert.match(r.stdout, /remaining=551s\)$/m);
  assert.deepEqual(r.result.structured_output, structured);
});

test("a watchdog that cannot start fails before running the model", async (t) => {
  const r = await run(t, "claude", "watchdog-setup-error");
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.equal(r.recorded.length, 0);
  assert.match(r.stdout, /^::error::Could not start the security scan stall watchdog$/m);
  oneError(r.stdout);
  assert.equal(r.result, undefined);
});

test("OpenCode watchdog stops a suspended CLI and its detached server before restarting", async (t) => {
  const r = await run(t, "opencode", "stopped");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.recorded.length, 2);
  assert.ok(r.recorded[0].modelServerPid);
  assert.equal(r.recorded[1].previousServerGone, true);
  assert.match(r.stdout, restart);
  assert.deepEqual(r.result.structured_output, structured);
});

for (const verification of [false, true]) {
  test(`cancelling an active OpenAI ${verification ? "verification" : "scan"} reaps its process`, async (t) => {
    const r = await run(t, "openai", "cancel", { verification });
    assert.equal(r.status, 130, r.stdout + r.stderr);
    assert.match(r.stdout, /cause: runner shutdown or cancel/);
    assert.equal(r.result, undefined);
  });
}

for (const behavior of ["backoff", "backoff-stale-sample"]) {
  test(`the hosted watcher credits bounded OpenAI backoff (${behavior})`, async (t) => {
    const r = await run(t, "openai", behavior);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    if (behavior === "backoff-stale-sample") assert.ok(r.staleSampleObserved);
    assert.equal(r.recorded.length, 1);
    assert.doesNotMatch(r.stdout, restart);
    assert.deepEqual(r.result.structured_output, structured);
  });
}

for (const behavior of ["backoff-unrelated", "backoff-expired"]) {
  test("the hosted watchdog stalls when backoff cannot cover inactivity (" + behavior + ")", async (t) => {
    const r = await run(t, "openai", behavior);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.ok(r.staleSampleObserved, "the watchdog did not sample the backoff before time advanced");
    assert.equal(r.recorded.length, 2);
    assert.match(r.stdout, restart);
    assert.deepEqual(r.result.structured_output, structured);
  });
}

test("OpenCode verifies the original candidate after restarting a stalled pass", async (t) => {
  const r = await run(t, "opencode", "restart", { verification: true });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.recorded.length, 2);
  assert.match(r.stdout, restart);
  assert.deepEqual(r.result.structured_output, verified);
});

test("a detached fixture exits when its parent disconnects without recording ownership", { timeout: 5000 }, async (t) => {
  const server = spawn(process.execPath, ["-e", waitWhenOwned], {
    detached: true,
    stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
  t.after(() => {
    if (server.exitCode === null && server.signalCode === null) server.kill("SIGKILL");
  });
  const exited = new Promise((resolve, reject) => {
    server.once("error", reject);
    server.once("exit", resolve);
  });
  server.disconnect();
  assert.equal(await exited, 0);
});

test("cancelling during watchdog teardown lets it reap the detached OpenCode server", async (t) => {
  const r = await run(t, "opencode", "cancel-cleanup");
  assert.equal(r.status, 130, r.stdout + r.stderr);
  assert.ok(r.cancellationMs < 7500, `step closed ${r.cancellationMs} ms after SIGINT`);
  assert.equal(r.recorded.length, 1);
  assert.ok(r.recorded[0].modelServerPid);
  assert.match(r.stdout, /cause: runner shutdown or cancel/);
  assert.equal(r.result, undefined);
});

test("a deadline reaps the owned pipe holder despite an incomplete fixture record", async (t) => {
  let holder;
  await assert.rejects(run(t, "claude", "pipe-holder"), (error) => {
    assert.match(error.message, /scan fixture exceeded its hard deadline/);
    const pid = error.message.match(/fixture pipe holder (\d+)/);
    assert.ok(pid, error.message);
    holder = Number(pid[1]);
    return true;
  });
  for (let poll = 0; poll < 20 && !processGone(holder); poll++) await delay(50);
  assert.ok(processGone(holder), "the owned fixture pipe holder survived");
});
