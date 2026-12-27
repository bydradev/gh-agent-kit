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
