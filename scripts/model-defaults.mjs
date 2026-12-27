// Maintainer source for the defaults embedded in installed workflows and scripts.
// After editing, run node scripts/sync-model-defaults.mjs.
export const defaultProvider = "anthropic";

const claude = { runner: "claude-code", model: "claude-opus-5-5", effort: "medium" };
const openCode = { runner: "opencode", model: "deepseek-v4.1-flash", effort: null };
const openAI = { runner: "codex", model: "gpt-6.2-sol", effort: "xhigh" };

const review = { anthropic: claude, "opencode-go": openCode, openai: openAI };

export const modelDefaults = {
  review,
  scan: { ...review, anthropic: { ...claude, effort: "xhigh" } },
  triage: {
    ...review,
    anthropic: { ...claude, model: "claude-sonnet-5-5" },
    openai: { ...openAI, effort: "low" },
  },
};

// Hosted Claude review and triage inherit medium from the pinned CLI with
// the default models. Leave overrides free to use their own model default.
// See docs/setup.md, "Models, effort and turn limits".
export function hostedEffort(phase, provider) {
  const { effort } = modelDefaults[phase][provider];
  if (provider === "anthropic" && phase !== "scan" && effort === "medium") return null;
  return effort;
}
