// Maintainer source for the defaults embedded in installed workflows and scripts.
// After editing, run node scripts/sync-model-defaults.mjs.
export const defaultProvider = "anthropic";

const claude = { runner: "claude-code", model: "claude-opus-5-6", effort: "medium" };
const openCode = { runner: "opencode", model: "deepseek-v4.1-flash", effort: "high" };
const openAI = { runner: "codex", model: "gpt-6.2-sol", effort: "high" };

const review = { anthropic: claude, "opencode-go": openCode, openai: openAI };

export const modelDefaults = {
  review,
  scan: {
    anthropic: { ...claude, effort: "xhigh" },
    "opencode-go": { ...openCode, effort: "max" },
    openai: { ...openAI, effort: "xhigh" },
  },
  triage: {
    ...review,
    anthropic: { ...claude, model: "claude-sonnet-5-6", effort: "high" },
    openai: { ...openAI, effort: "medium" },
  },
};
