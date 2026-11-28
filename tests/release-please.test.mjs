// release-please.yml's rules: the credentials step's output and warning, and
// the if: of the two steps it gates, evaluated as GitHub evaluates them. The
// workflow is gh-repo-bootstrapper's template: these tests read it, never
// change it.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { ifOf, runs } from "./helpers/expression.mjs";
import { tempDir } from "./helpers/server.mjs";
import { runStep, stepScript } from "./helpers/workflow.mjs";

const script = stepScript("release-please.yml", "Check Release Please credentials");

function credentials(t, clientId, appKey) {
  const dir = tempDir(t);
  const out = path.join(dir, "output");
  fs.writeFileSync(out, "");
  const r = runStep(dir, script, { HAS_CLIENT_ID: clientId, HAS_APP_KEY: appKey, GITHUB_OUTPUT: out });
  return { ...r, output: fs.readFileSync(out, "utf8") };
}

test("release-please: the credentials step reports configured only when both are set", (t) => {
  const both = credentials(t, "true", "true");
  assert.equal(both.status, 0, both.stderr);
  assert.equal(both.output, "configured=true\n");
  assert.doesNotMatch(both.stdout, /::warning::/);
  for (const [clientId, appKey] of [
    ["false", "true"],
    ["true", "false"],
    ["false", "false"],
  ]) {
    const r = credentials(t, clientId, appKey);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.output, "configured=false\n", `client id ${clientId}, app key ${appKey}`);
    assert.match(r.stdout, /^::warning::Release Please is not configured/m);
  }
});

test("release-please: the token and release steps run only when the credentials are configured", () => {
  const ctx = (configured) => ({ steps: { credentials: { outputs: configured === undefined ? {} : { configured } } } });
  for (const where of [{ step: "Generate GitHub App token" }, { uses: "googleapis/release-please-action@" }]) {
    const condition = ifOf("release-please.yml", where);
    assert.notEqual(condition, "", `${JSON.stringify(where)} has an if:`);
    assert.equal(runs(condition, ctx("true")), true, `${JSON.stringify(where)} runs when configured`);
    assert.equal(runs(condition, ctx("false")), false, `${JSON.stringify(where)} skips when not configured`);
    assert.equal(runs(condition, ctx(undefined)), false, `${JSON.stringify(where)} skips with no output`);
  }
});
