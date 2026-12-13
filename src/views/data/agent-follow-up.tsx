import { useState } from "react";
import { ArrowUpRight, Copy } from "lucide-react";
import { isGeminiModel, providerFromModel } from "../../provider";
import { investigationPrompt, type Investigation } from "./investigation";
import type { Provider } from "./insights";

// The default prompt is standalone. Session evidence requires a separate opt-in for each card.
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
    // Reserved for type completeness. Codex falls back to input guidance below.
    checkpoint: ["Codex · Supply task context", "https://learn.chatgpt.com/docs/prompting#prompting-codex"],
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
  if (provider === "antigravity" && topic === "cost") {
    const vendor = providerFromModel(model);
    if (vendor === "anthropic" || vendor === "codex") return guides[vendor].cost;
  }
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

export function AgentFollowUp({ topic, provider, model, includeCost, evidence }: {
  topic: string;
  provider: Provider;
  // A pattern family or a session model name. Vendor matching uses the prefix.
  model: string;
  includeCost?: boolean;
  evidence?: Investigation;
}) {
  if (!Object.hasOwn(prompts, topic)) return null;
  // Codex records turn context, not the usage events required for a checkpoint.
  const key = provider === "codex" && topic === "checkpoint" ? "input" : topic as Topic;
  let guideModel = model;
  if (provider === "antigravity" && key === "cold-cache" && evidence && "group" in evidence) {
    const session = evidence.session;
    const contributors = session?.modelBreakdowns.filter(row => row.cacheReadTokens || row.cacheCreationTokens);
    const known = session && contributors?.length &&
      contributors.every(row => isGeminiModel(row.modelName)) &&
      contributors.reduce((total, row) => total + row.cacheCreationTokens, 0) === session.cacheCreationTokens &&
      contributors.reduce((total, row) => total + row.cacheReadTokens, 0) === session.cacheReadTokens;
    guideModel = known ? contributors[0].modelName : "unknown";
  }
  return (
    <div className="agent-follow-up">
      <Prompt key={key} prompt={prompts[key]} evidence={evidence} />
      <PracticeLink guide={guideFor(provider, key, guideModel)} />
      {includeCost && key !== "cost" && <PracticeLink guide={guideFor(provider, "cost", model)} />}
    </div>
  );
}

function Prompt({ prompt, evidence }: { prompt: string; evidence?: Investigation }) {
  const [include, setInclude] = useState(false);
  const [revision, setRevision] = useState(0);
  const text = include && evidence ? investigationPrompt(evidence, new URL(window.location.href)) : prompt;

  return (
    <details onToggle={event => {
      if (!event.currentTarget.open) {
        setInclude(false);
        setRevision(n => n + 1);
      }
    }}>
      <summary>Agent prompt</summary>
      {evidence && <label>
        <input type="checkbox" checked={include} onChange={event => setInclude(event.currentTarget.checked)} />
        Include session links and metrics
      </label>}
      <p>{text}</p>
      <CopyPrompt key={revision + text} text={text} />
      <small>{include
        ? "Links contain session IDs. The agent needs access to this app to open them. No transcript text is copied."
        : "Only the prompt is copied. Choose what to share with your agent."}</small>
    </details>
  );
}

function CopyPrompt({ text }: { text: string }) {
  const [status, setStatus] = useState("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setStatus("Prompt copied.");
    } catch {
      setStatus("Select the prompt and copy it manually.");
    }
  }

  return (
    <>
      <button type="button" className="secondary-button" onClick={copy}><Copy aria-hidden="true" />Copy prompt</button>
      <span role="status">{status}</span>
    </>
  );
}
