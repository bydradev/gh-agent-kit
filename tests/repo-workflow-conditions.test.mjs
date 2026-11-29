// Which events run each job and step of this repository's own workflows
// (public-content.yml, and pr-title-check.yml, gh-repo-bootstrapper's
// template: read here, never changed), every if: evaluated as GitHub
// evaluates it.
import assert from "node:assert/strict";
import test from "node:test";
import { ifOf, runs } from "./helpers/expression.mjs";

function check(file, where, cases) {
  const condition = ifOf(file, where);
  assert.notEqual(condition, "", `${JSON.stringify(where)} has an if:`);
  for (const [name, c, want] of cases) {
    assert.equal(runs(condition, c), want, `${file} ${where.job ?? where.step}: ${name} should ${want ? "run" : "be skipped"}`);
  }
}

const push = { github: { event_name: "push", event: {} } };
const pullRequest = (merged) => ({ github: { event_name: "pull_request", event: { pull_request: { merged } } } });

test("public-content: the job runs on a push and an open pull request, not a merged one's edit", () => {
  check("public-content.yml", { job: "public-content" }, [
    ["a push", push, true],
    ["an open pull request", pullRequest(false), true],
    ["a merged pull request's edit", pullRequest(true), false],
  ]);
});

test("public-content: a pull request's run checks its text, a push's run its commits", () => {
  check("public-content.yml", { step: "Check the pull request's title, body and commits" }, [
    ["a pull request", pullRequest(false), true],
    ["a push", push, false],
  ]);
  check("public-content.yml", { step: "Check the pushed commits" }, [
    ["a push", push, true],
    ["a pull request", pullRequest(false), false],
  ]);
});

test("pr-title-check: the job skips merged, Dependabot's and Release Please's own pull requests", () => {
  const pr = ({ merged = false, login = "dev", type = "User", head_ref = "fix/1-x", fork = false } = {}) => ({
    github: {
      head_ref,
      repository: "acme/widgets",
      event: {
        pull_request: {
          merged,
          user: { login, type },
          head: { repo: { full_name: fork ? "someone/widgets" : "acme/widgets" } },
        },
      },
    },
  });
  const rp = "release-please--branches--main";
  check("pr-title-check.yml", { job: "validate-title" }, [
    ["a person's", pr(), true],
    ["a merged one's edit", pr({ merged: true }), false],
    ["Dependabot's", pr({ login: "dependabot[bot]", type: "Bot" }), false],
    ["Release Please's", pr({ login: "rp[bot]", type: "Bot", head_ref: rp }), false],
    ["a person's release-please-- branch", pr({ head_ref: rp }), true],
    ["a bot's other branch", pr({ login: "x[bot]", type: "Bot" }), true],
    ["a bot's release-please-- branch from a fork", pr({ login: "x[bot]", type: "Bot", head_ref: rp, fork: true }), true],
  ]);
});
