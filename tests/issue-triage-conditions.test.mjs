// Which events and states run each issue-triage job and step: every if: in
// issue-triage.yml, evaluated as GitHub evaluates it, against cases that
// hold each of its conditions true and false while the others let it decide.
import assert from "node:assert/strict";
import test from "node:test";
import { ifOf, runs } from "./helpers/expression.mjs";

const FILE = "issue-triage.yml";

const person = { login: "dev", type: "User" };
const bot = { login: "github-actions[bot]", type: "Bot" };

// An issues event's context. A labeled event's issue already carries the
// label it adds, as GitHub's payload does.
function issue({ action = "labeled", label = "needs-triage", user = person, state = "open", labels = [] } = {}) {
  if (action === "labeled" && !labels.includes(label)) labels = [...labels, label];
  return {
    github: {
      event_name: "issues",
      event: {
        action,
        label: action === "labeled" ? { name: label } : undefined,
        issue: { state, user, labels: labels.map((name) => ({ name })) },
      },
    },
  };
}

function check(where, cases) {
  const condition = ifOf(FILE, where);
  assert.notEqual(condition, "", `${JSON.stringify(where)} has an if:`);
  for (const [name, c, want] of cases) {
    assert.equal(
      runs(condition, c),
      want,
      `${where.job ?? where.step ?? where.uses}: ${name} should ${want ? "run" : "be skipped"}`,
    );
  }
}

test("the settings job runs on a sweep, a dispatch, and the issue events triage reads", () => {
  check({ job: "settings" }, [
    ["a sweep", { github: { event_name: "schedule" } }, true],
    ["a dispatch", { github: { event_name: "workflow_dispatch" } }, true],
    ["needs-triage added by a person", issue(), true],
    ["another label added", issue({ label: "bug" }), false],
    ["another label added to an issue with needs-triage", issue({ label: "bug", labels: ["needs-triage"] }), false],
    ["a closed issue", issue({ state: "closed" }), false],
    ["an issue opened without needs-triage", issue({ action: "opened" }), true],
    ["an issue opened with needs-triage", issue({ action: "opened", labels: ["needs-triage"] }), false],
    ["an issue opened with other labels", issue({ action: "opened", labels: ["bug"] }), true],
    ["an edit", issue({ action: "edited" }), true],
    ["a reopen", issue({ action: "reopened" }), true],
    ["another bot's issue", issue({ user: { login: "ci[bot]", type: "Bot" } }), false],
    ["another bot's issue, edited", issue({ action: "edited", user: { login: "ci[bot]", type: "Bot" } }), false],
    ["github-actions[bot]'s issue, needs-triage added", issue({ user: bot }), true],
    ["github-actions[bot]'s issue, edited", issue({ action: "edited", user: bot }), true],
    ["github-actions[bot]'s issue, another label added", issue({ user: bot, label: "bug" }), false],
    ["github-actions[bot]'s issue with needs-triage, another label added", issue({ user: bot, label: "bug", labels: ["needs-triage"] }), false],
    ["github-actions[bot]'s issue, opened", issue({ action: "opened", user: bot }), false],
    ["github-actions[bot]'s issue, reopened", issue({ action: "reopened", user: bot }), false],
  ]);
});

test("the settings are read, and the triage job runs, only while triage is on", () => {
  check({ step: "Read the triage settings" }, [
    ["on", { env: { KIT_ISSUE_TRIAGE: "on" } }, true],
    ["off", { env: { KIT_ISSUE_TRIAGE: "off" } }, false],
  ]);
  check({ job: "triage" }, [
    ["on", { needs: { settings: { outputs: { KIT_ISSUE_TRIAGE: "on" } } } }, true],
    ["off", { needs: { settings: { outputs: { KIT_ISSUE_TRIAGE: "off" } } } }, false],
    ["the settings job failed", { needs: { settings: { result: "failure", outputs: {} } }, status: "failure" }, false],
    [
      "the settings job was skipped for a timeout variable",
      { needs: { settings: { result: "skipped", outputs: {} } }, status: "skipped", github: { event_name: "schedule" } },
      true,
    ],
    [
      "the settings job was skipped, another bot's issue",
      {
        needs: { settings: { result: "skipped", outputs: {} } },
        github: {
          event_name: "issues",
          event: {
            action: "labeled",
            label: { name: "needs-triage" },
            issue: { state: "open", user: { login: "ci[bot]", type: "Bot" }, labels: [] },
          },
        },
      },
      false,
    ],
    [
      "the settings job was skipped, off in a variable",
      { needs: { settings: { result: "skipped", outputs: {} } }, vars: { KIT_ISSUE_TRIAGE: "off" } },
      false,
    ],
  ]);
});

test("the gate runs for one issue, and the steps after it unless it skipped", () => {
  check({ step: "Refuse an issue whose author, or an issue event whose actor, lacks write access" }, [
    ["one issue", { env: { TRIAGE_ISSUE: "7" } }, true],
    ["a sweep", { env: { TRIAGE_ISSUE: "" } }, false],
    [
      "a sweep with the triage off",
      { env: { TRIAGE_ISSUE: "", KIT_ISSUE_TRIAGE: "off" }, needs: { settings: { result: "skipped" } } },
      true,
    ],
  ]);
  const gated = [
    { uses: "actions/checkout@" },
    { step: "Scope the bot's tools to this run" },
    // Both runners' reads follow a symlink: every run removes them.
    { step: "Remove the checkout's symlinks" },
    { step: "Install the default branch's public-content check" },
    { step: "Write the model's settings and the MCP server's configuration" },
    { step: "Record when the run started" },
    { step: "Write the model-error classifier" },
  ];
  for (const where of gated)
    check(where, [
      ["a sweep", { env: { KIT_ISSUE_TRIAGE: "on" } }, false],
      ["the gate passed", { env: { TRIAGE_ISSUE: "7" }, steps: { gate: { outputs: { skip: "false" } } } }, true],
      ["the gate skipped", { env: { TRIAGE_ISSUE: "7" }, steps: { gate: { outputs: { skip: "true" } } } }, false],
    ]);
});

test("only numbered issues install and run their selected model runner", () => {
  const byRunner = {
    "claude-code": ["Install subprocess isolation dependencies", "Install Claude Code", "Run the triage"],
    opencode: ["Remove the checkout's OpenCode configuration", "Install OpenCode", "Hide .git from OpenCode", "Run the triage on OpenCode"],
    codex: ["Install the default branch's OpenAI runner", "Run the triage on OpenAI"],
  };
  for (const [own, steps] of Object.entries(byRunner)) {
    for (const step of steps) {
      const env = { KIT_TRIAGE_RUNNER: own, KIT_ISSUE_TRIAGE: "on", TRIAGE_ISSUE: "7" };
      check({ step }, [
        ["its runner", { env }, true],
        ...Object.keys(byRunner).filter((runner) => runner !== own).map((runner) =>
          [runner, { env: { ...env, KIT_TRIAGE_RUNNER: runner } }, false]),
        ["its runner, gate skipped", { env, steps: { gate: { outputs: { skip: "true" } } } }, false],
        ["an enabled sweep", { env: { ...env, TRIAGE_ISSUE: "" } }, false],
      ]);
    }
  }
});

test("the clean-up steps run for numbered issues even after a failure, unless the gate skipped", () => {
  const skipped = { gate: { outputs: { skip: "true" } } };
  const env = { KIT_TRIAGE_RUNNER: "opencode", TRIAGE_ISSUE: "7" };
  check({ step: "Put .git back in the checkout" }, [
    ["OpenCode", { env }, true],
    ["OpenCode after a failure", { env, status: "failure" }, true],
    ["OpenCode, cancelled", { env, status: "cancelled" }, true],
    ["Claude Code", { env: { ...env, KIT_TRIAGE_RUNNER: "claude-code" } }, false],
    ["OpenCode, gate skipped", { env, steps: skipped }, false],
    ["an OpenCode sweep", { env: { ...env, TRIAGE_ISSUE: "" } }, false],
  ]);
  check({ step: "Remove the token file" }, [
    ["a success", { env }, true],
    ["a failure", { env, status: "failure" }, true],
    ["gate skipped", { env, steps: skipped }, false],
    ["a sweep", { env: { ...env, TRIAGE_ISSUE: "" } }, false],
  ]);
});

test("the state check runs for one issue, and the sweep's steps for a sweep", () => {
  check({ step: "Fail when the run left the issue in the wrong state" }, [
    ["one issue", { env: { TRIAGE_ISSUE: "7" } }, true],
    ["a sweep", { env: { TRIAGE_ISSUE: "" } }, false],
    ["one issue, gate skipped", { env: { TRIAGE_ISSUE: "7" }, steps: { gate: { outputs: { skip: "true" } } } }, false],
    ["one issue, after a failure", { env: { TRIAGE_ISSUE: "7" }, status: "failure" }, false],
  ]);
  for (const step of ["List the issues a sweep dispatches", "Fail when the sweep left an eligible issue undispatched"])
    check({ step }, [
      ["a sweep", { env: { TRIAGE_ISSUE: "", KIT_ISSUE_TRIAGE: "on" } }, true],
      ["a sweep with the triage off", { env: { TRIAGE_ISSUE: "", KIT_ISSUE_TRIAGE: "off" } }, false],
      ["one issue", { env: { TRIAGE_ISSUE: "7", KIT_ISSUE_TRIAGE: "on" } }, false],
      ["a sweep after a failure", { env: { TRIAGE_ISSUE: "", KIT_ISSUE_TRIAGE: "on" }, status: "failure" }, false],
    ]);
  check({ step: "Pass the sweep's dispatches on" }, [
    ["a sweep", { env: { TRIAGE_ISSUE: "", KIT_ISSUE_TRIAGE: "on" } }, true],
    ["a sweep with the triage off", { env: { TRIAGE_ISSUE: "", KIT_ISSUE_TRIAGE: "off" } }, false],
    ["a sweep after a failure", { env: { TRIAGE_ISSUE: "", KIT_ISSUE_TRIAGE: "on" }, status: "failure" }, true],
    ["a cancelled sweep", { env: { TRIAGE_ISSUE: "", KIT_ISSUE_TRIAGE: "on" }, status: "cancelled" }, false],
    ["one issue", { env: { TRIAGE_ISSUE: "7", KIT_ISSUE_TRIAGE: "on" } }, false],
  ]);
});

test("the dispatch job runs when the sweep passed issues on, even after a failure", () => {
  const triage = (dispatch, status) => ({ needs: { triage: { outputs: { dispatch } } }, status });
  check({ job: "dispatch" }, [
    ["issues passed on", triage("3 5"), true],
    ["issues passed on, the triage job failed", triage("3 5", "failure"), true],
    ["none", triage(""), false],
    ["cancelled", triage("3 5", "cancelled"), false],
  ]);
});

// The object filter the label checks use, as the runner applies it
// (actions/runner, Operators/Index.cs, HandleFilteredArray, read
// 2026-11-28).
test("the helper's object filter keeps a present null, skips a missing name, and expands a second *", () => {
  const items = { github: { event: { items: [{ name: null }, { other: 1 }, { name: "a" }, "text"] } } };
  assert.equal(runs("contains(github.event.items.*.name, null)", items), true);
  assert.equal(runs("contains(github.event.items.*.name, 'a')", items), true);
  assert.equal(runs("contains(github.event.items.*.name, 1)", items), false);
  const nested = { github: { event: { groups: [{ ids: [1, 2] }, { ids: [3] }] } } };
  assert.equal(runs("contains(github.event.groups.*.ids.*, 3)", nested), true);
  assert.equal(runs("contains(github.event.groups.*.ids[1], 2)", nested), true);
  assert.equal(runs("contains(github.event.groups.*.ids[1], 3)", nested), false);
});
