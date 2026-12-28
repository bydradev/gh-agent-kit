import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { defaultProvider, modelDefaults } from "../scripts/model-defaults.mjs";
import { modelDefaultUpdates } from "../scripts/sync-model-defaults.mjs";
import { tempDir } from "./helpers/server.mjs";
import { runStep, stepScript } from "./helpers/workflow.mjs";

test("installed workflow and runner defaults match the maintainer source", () => {
  assert.deepEqual(
    modelDefaultUpdates().map(({ file }) => file),
    [],
    "Regenerate these defaults with node scripts/sync-model-defaults.mjs",
  );
});

const workflows = [
  ["review", "pr-review.yml", "KIT_REVIEW"],
  ["scan", "security-scan.yml", "KIT_SECURITY"],
  ["triage", "issue-triage.yml", "KIT_TRIAGE"],
];
const overrideModels = {
  anthropic: "claude-custom",
  "opencode-go": "go-custom",
  openai: "gpt-custom",
};

for (const [phase, file, prefix] of workflows) {
  test(`${phase}: hosted settings apply the shared defaults and retain overrides`, (t) => {
    const dir = tempDir(t);
    const envFile = path.join(dir, "github-env");
    // kit-settings.test.mjs verifies the in-job step has this same body.
    const script = stepScript(file, `Read the ${phase} settings`);
    const cases = [
      ["", defaultProvider, {}],
      ...Object.entries(modelDefaults[phase]).flatMap(([provider, { runner, model }]) => [
        [provider, provider, {}],
        [provider, provider, { MODEL: model }],
        [provider, provider, { RUNNER: runner, MODEL: overrideModels[provider], EFFORT: "high" }],
      ]),
      ["opencode-go", "opencode-go", { RUNNER: "claude-code" }],
      [
        "anthropic",
        "anthropic",
        { MODEL: overrideModels.anthropic },
        phase === "scan" ? modelDefaults.scan.anthropic.effort : "",
      ],
    ];
    for (const [configuredProvider, provider, overrides, customModelEffort] of cases) {
      const defaults = modelDefaults[phase][provider];
      writeFileSync(envFile, "");
      const run = runStep(dir, script, {
        GITHUB_ENV: envFile,
        PROVIDER: configuredProvider,
        ...overrides,
      });
      const result = run.stdout + run.stderr;
      assert.equal(run.status, 0, result);
      const lines = readFileSync(envFile, "utf8").trimEnd().split("\n");
      for (const [setting, value] of [
        ["PROVIDER", provider],
        ["RUNNER", overrides.RUNNER ?? defaults.runner],
        ["MODEL", overrides.MODEL ?? defaults.model],
        ["EFFORT", overrides.EFFORT ?? customModelEffort ?? defaults.effort ?? ""],
      ]) {
        const assignment = `${prefix}_${setting}=`;
        assert.deepEqual(
          lines.filter((line) => line.startsWith(assignment)),
          [assignment + value],
          result,
        );
      }
    }
  });
}
