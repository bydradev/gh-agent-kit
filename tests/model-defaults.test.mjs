import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { defaultProvider, modelDefaults } from "../scripts/model-defaults.mjs";
import { modelDefaultUpdates, replaceModelDefaultBlocks } from "../scripts/sync-model-defaults.mjs";
import { tempDir } from "./helpers/server.mjs";
import { runStep, stepScript } from "./helpers/workflow.mjs";

test("installed workflow and runner defaults match the maintainer source", () => {
  assert.deepEqual(
    modelDefaultUpdates().map(({ file }) => file),
    [],
    "Regenerate these defaults with node scripts/sync-model-defaults.mjs",
  );
});

test("regeneration rejects malformed markers and preserves text outside valid blocks", () => {
  const begin = "// BEGIN GENERATED MODEL DEFAULTS";
  const end = "// END GENERATED MODEL DEFAULTS";
  const old = `${begin}\nold defaults\n${end}`;
  const block = `${begin}\nnew defaults\n${end}`;
  const replace = (text) => replaceModelDefaultBlocks(text, "// ", block, 2, "fixture.mjs");

  for (const text of [
    `${begin}\nhand-written code\n${old}\n${old}`,
    `${end}\n${old}\n${old}`,
    `${old}\n${begin}`,
    old,
    `${old}\n${old}\n${old}`,
    `${end}\n${begin}\n${old}`,
  ]) {
    assert.throws(() => replace(text), /fixture\.mjs has malformed model defaults markers/);
  }

  assert.equal(
    replace(`before\n${old}\nhand-written code\n${old}\nafter\n`),
    `before\n${block}\nhand-written code\n${block}\nafter\n`,
  );
  assert.equal(
    replace(`before\n${old}\nhand-written code\n${old}\nafter\n`.replaceAll("\n", "\r\n")),
    `before\n${block}\nhand-written code\n${block}\nafter\n`.replaceAll("\n", "\r\n"),
  );
  assert.throws(() => replace(`${old}\r\n${old}\n`), /mixed or unsupported line endings/);

  for (const separator of ["\u2028", "\u2029"]) {
    const handWritten = `before${separator}${begin}\nhand-written code\n`;
    assert.equal(replace(`${handWritten}${old}\n${old}\n`), `${handWritten}${block}\n${block}\n`);
  }
});

test("the regeneration command writes nothing if a later file has malformed markers", (t) => {
  const dir = tempDir(t);
  for (const subdir of ["scripts", ".github/workflows", ".github/scripts"]) {
    mkdirSync(path.join(dir, subdir), { recursive: true });
  }
  for (const name of ["model-defaults.mjs", "sync-model-defaults.mjs"]) {
    copyFileSync(new URL(`../scripts/${name}`, import.meta.url), path.join(dir, "scripts", name));
  }

  const fixture = (prefix) =>
    `${prefix}BEGIN GENERATED MODEL DEFAULTS\nstale\n${prefix}END GENERATED MODEL DEFAULTS\n`;
  const yaml = fixture("          # ").repeat(2);
  const js = fixture("// ");
  const fixtures = [
    [".github/workflows/pr-review.yml", yaml],
    [".github/workflows/security-scan.yml", yaml],
    [".github/workflows/issue-triage.yml", yaml],
    [".github/scripts/codex-review-local.mjs", js],
    [".github/scripts/security-scan-local.mjs", js],
    [".github/scripts/openai-runner.mjs", js + "// END GENERATED MODEL DEFAULTS\n"],
  ];
  for (const [file, text] of fixtures) writeFileSync(path.join(dir, file), text);

  const run = spawnSync(process.execPath, ["scripts/sync-model-defaults.mjs"], {
    cwd: dir,
    encoding: "utf8",
  });
  assert.equal(run.status, 1, run.stderr);
  assert.match(run.stderr, /openai-runner\.mjs has malformed model defaults markers/);
  for (const [file, text] of fixtures) {
    assert.equal(readFileSync(path.join(dir, file), "utf8"), text, file);
  }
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
