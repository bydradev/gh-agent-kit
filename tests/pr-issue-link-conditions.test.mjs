// Which pull requests and states run each pr-issue-link job and step: every
// if: in pr-issue-link.yml, evaluated as GitHub evaluates it.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { ifOf, runs } from "./helpers/expression.mjs";
import { root } from "./helpers/server.mjs";

function check(file, where, cases) {
  const condition = ifOf(file, where);
  assert.notEqual(condition, "", `${JSON.stringify(where)} has an if:`);
  for (const [name, c, want] of cases) {
    assert.equal(runs(condition, c), want, `${file} ${where.job ?? where.step}: ${name} should ${want ? "run" : "be skipped"}`);
  }
}

const pr = (login, type, head_ref = "fix/1-x", vars = {}) => ({
  github: { head_ref, event: { pull_request: { user: { login, type } } } },
  vars,
});

test("pr-issue-link: one job, with no settings job before it", () => {
  const text = fs.readFileSync(path.join(root, ".github/workflows/pr-issue-link.yml"), "utf8");
  const jobs = [...text.slice(text.indexOf("\njobs:\n")).matchAll(/^ {2}([a-z][\w-]*):$/gm)].map((m) => m[1]);
  assert.deepEqual(jobs, ["link"]);
  assert.doesNotMatch(text, /needs\.settings|needs: settings/);
});

test("pr-issue-link: the link job skips Dependabot's and Release Please's pull requests, and an off variable", () => {
  check("pr-issue-link.yml", { job: "link" }, [
    ["a person's", pr("dev", "User"), true],
    ["Dependabot's", pr("dependabot[bot]", "Bot"), false],
    ["Release Please's", pr("rp[bot]", "Bot", "release-please--branches--main"), false],
    ["a person's release-please-- branch", pr("dev", "User", "release-please--x"), true],
    ["a bot's other branch", pr("x[bot]", "Bot"), true],
    // Only a repository variable is known before a runner starts.
    ["off in a variable", pr("dev", "User", "fix/1-x", { KIT_ISSUE_LINK_CHECK: "off" }), false],
    // GitHub's comparison ignores case, as for the other switches' early skip.
    ["OFF in a variable", pr("dev", "User", "fix/1-x", { KIT_ISSUE_LINK_CHECK: "OFF" }), false],
    ["on in a variable", pr("dev", "User", "fix/1-x", { KIT_ISSUE_LINK_CHECK: "on" }), true],
    // The settings file may still turn it on, so unset takes a runner.
    ["unset", pr("dev", "User", "fix/1-x", {}), true],
  ]);
});

test("pr-issue-link: the body is checked only while the check is on, and otherwise says it is off", () => {
  const env = (v) => ({ env: v === undefined ? {} : { KIT_ISSUE_LINK_CHECK: v } });
  check("pr-issue-link.yml", { step: "Look for a closing issue or a No issue line" }, [
    ["on", env("on"), true],
    ["off", env("off"), false],
    ["unset", env(""), false],
  ]);
  check("pr-issue-link.yml", { step: "Say that the check is off" }, [
    ["on", env("on"), false],
    ["off", env("off"), true],
    ["unset", env(""), true],
  ]);
});
