import { useState } from "react";
import { ArrowUpRight, Copy } from "lucide-react";
import { isGeminiModel } from "../../provider";
import type { Provider } from "./insights";

// Only fixed text leaves the page on Copy. Never interpolate paths, session IDs, notes or transcripts.
const prompts = {
  checkpoint: "On the next task, pause after the first working result. Run the agreed checks. Show what passed, what failed and what remains. Wait for my decision before you continue.",
  input: "Compare the two task summaries I provide. Did they require the same work? List the context each task needed. Mark anything you cannot verify.",
  cost: "Compare the two examples I provide. Check the input, cache reads, cache writes and output separately. Explain which differences affect the input share of estimated cost. List any missing data. Do not estimate savings.",
  "split-session": "Check whether the task changed. List the earlier decisions and constraints that still apply. If the next task is independent, draft a short handoff. Leave the current session open.",
  "model-switch": "Review the work I provide. Identify the contribution of each model where the evidence permits. Flag any repeated work. Compare the results against the same checks. Leave the model settings unchanged.",
  "cold-cache": "Compare the requests I provide. Identify repeated instructions and the first point where the requests differ. Check whether later requests could reuse the same prefix. List what you cannot verify.",
};

type Topic = keyof typeof prompts;
type Guide = readonly [label: string, href: string];

// Static destinations only. Use the agent for workflow guidance, even when another vendor
// supplied the model. The cost links explain API estimates, never subscription usage.
const guides = {
  anthropic: {
    checkpoint: ["Claude Code · Review against your spec", "https://code.claude.com/docs/en/best-practices#review-against-your-spec"],
    input: ["Claude Code · Scope the prompt", "https://code.claude.com/docs/en/best-practices#write-a-specific-prompt"],
    cost: ["Claude API · Token prices", "https://platform.claude.com/docs/en/about-claude/pricing#model-pricing"],
    "split-session": ["Claude Code · Manage session context", "https://code.claude.com/docs/en/best-practices#keep-cost-and-context-down"],
    "model-switch": ["Claude Code · Model selection", "https://code.claude.com/docs/en/model-config#setting-your-model"],
    "cold-cache": ["Claude API · Cache reuse", "https://platform.claude.com/docs/en/build-with-claude/prompt-caching#caching-strategies-and-considerations"],
  },
  codex: {
    checkpoint: ["Codex · Verify a change", "https://learn.chatgpt.com/docs/prompting#cli-workflow-tight-loop-with-reproduction-and-verification"],
    input: ["Codex · Supply task context", "https://learn.chatgpt.com/docs/prompting#prompting-codex"],
    cost: ["OpenAI API · Text token prices", "https://developers.openai.com/api/docs/pricing#text-tokens"],
    "split-session": ["Codex CLI · Start a new chat", "https://learn.chatgpt.com/docs/developer-commands?surface=cli#start-a-new-chat-with-new"],
    "model-switch": ["Codex · Choose a model", "https://learn.chatgpt.com/docs/models#choosing-a-model"],
    "cold-cache": ["OpenAI API · Prefix matching", "https://developers.openai.com/api/docs/guides/prompt-caching#how-prefix-matching-works"],
  },
  antigravity: {
    checkpoint: ["Antigravity · Verify the result", "https://antigravity.google/docs/learn/verification-and-guardrails/#build-a-layered-verification-loop"],
    input: ["Antigravity · Select task context", "https://antigravity.google/docs/learn/context-and-tokens/#active-working-set-vs-on-demand-search"],
    cost: ["Antigravity · Token accounting", "https://antigravity.google/docs/sdk/observability/#token-usage-tracking"],
    "split-session": ["Antigravity · Manage long sessions", "https://antigravity.google/docs/learn/context-and-tokens/#keep-long-sessions-sharp-in-antigravity"],
    "model-switch": ["Antigravity · Choose a model", "https://antigravity.google/docs/models/#select-a-model"],
    "cold-cache": ["Antigravity · Cached token counts", "https://antigravity.google/docs/sdk/observability/#usagemetadata-fields"],
  },
} satisfies Record<Provider, Record<Topic, Guide>>;

function guideFor(provider: Provider, topic: Topic, model: string): Guide {
  if (provider === "antigravity" && isGeminiModel(model)) {
    if (topic === "cost") return ["Gemini API · Token prices", "https://aistudio.google.com/docs/pricing"];
    if (topic === "cold-cache") return ["Gemini API · Context caching", "https://aistudio.google.com/docs/caching"];
  }
  return guides[provider][topic];
}

function PracticeLink({ guide: [label, href] }: { guide: Guide }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">
      {label}<ArrowUpRight aria-hidden="true" />
    </a>
  );
}

export function AgentFollowUp({ topic, provider, model, includeCost }: {
  topic: string;
  provider: Provider;
  model: string;
  includeCost?: boolean;
}) {
  if (!Object.hasOwn(prompts, topic)) return null;
  const key = topic as Topic;
  return (
    <div className="agent-follow-up">
      <Prompt key={key} prompt={prompts[key]} />
      <PracticeLink guide={guideFor(provider, key, model)} />
      {includeCost && key !== "cost" && <PracticeLink guide={guideFor(provider, "cost", model)} />}
    </div>
  );
}

function Prompt({ prompt }: { prompt: string }) {
  const [status, setStatus] = useState("");

  async function copy() {
    try {
      await navigator.clipboard.writeText(prompt);
      setStatus("Prompt copied.");
    } catch {
      setStatus("Select the prompt and copy it manually.");
    }
  }

  return (
    <details onToggle={event => { if (!event.currentTarget.open) setStatus(""); }}>
      <summary>Agent prompt</summary>
      <p>{prompt}</p>
      <button type="button" className="secondary-button" onClick={copy}><Copy aria-hidden="true" />Copy prompt</button>
      <span role="status">{status}</span>
      <small>Only the prompt is copied. Choose what to share with your agent.</small>
    </details>
  );
}
