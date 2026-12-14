// Independent expectations for the rendered links, including query strings and section anchors.
export const practiceGuides = {
  anthropic: {
    checkpoint: "https://code.claude.com/docs/en/best-practices#review-against-your-spec",
    input: "https://code.claude.com/docs/en/best-practices#write-a-specific-prompt",
    cost: "https://platform.claude.com/docs/en/about-claude/pricing#model-pricing",
    "split-session": "https://code.claude.com/docs/en/best-practices#keep-cost-and-context-down",
    "model-switch": "https://code.claude.com/docs/en/model-config#setting-your-model",
    "cold-cache": "https://platform.claude.com/docs/en/build-with-claude/prompt-caching#caching-strategies-and-considerations",
  },
  codex: {
    checkpoint: "https://learn.chatgpt.com/docs/prompting#prompting-codex",
    input: "https://learn.chatgpt.com/docs/prompting#prompting-codex",
    cost: "https://developers.openai.com/api/docs/pricing#text-tokens",
    "split-session": "https://learn.chatgpt.com/docs/developer-commands?surface=cli#start-a-new-chat-with-new",
    "model-switch": "https://learn.chatgpt.com/docs/models#choosing-a-model",
    "cold-cache": "https://developers.openai.com/api/docs/guides/prompt-caching#how-prefix-matching-works",
  },
  antigravity: {
    checkpoint: "https://antigravity.google/docs/learn/verification-and-guardrails/#build-a-layered-verification-loop",
    input: "https://antigravity.google/docs/learn/context-and-tokens/#active-working-set-vs-on-demand-search",
    cost: "https://antigravity.google/docs/sdk/observability/#token-usage-tracking",
    "split-session": "https://antigravity.google/docs/learn/context-and-tokens/#keep-long-sessions-sharp-in-antigravity",
    "model-switch": "https://antigravity.google/docs/models/#select-a-model",
    "cold-cache": "https://antigravity.google/docs/sdk/observability/#usagemetadata-fields",
  },
};

export const geminiGuides = {
  cost: "https://aistudio.google.com/docs/pricing",
  "cold-cache": "https://aistudio.google.com/docs/caching",
};
