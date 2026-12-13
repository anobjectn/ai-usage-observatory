import { useState } from "react";
import { ArrowUpRight, Copy } from "lucide-react";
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
const guides = {
  anthropic: ["Claude Code best practices", "https://code.claude.com/docs/en/best-practices"],
  codex: ["OpenAI prompting guide", "https://developers.openai.com/codex/prompting/"],
  antigravity: ["Google prompting guide", "https://ai.google.dev/gemini-api/docs/prompting-strategies"],
  caching: ["Claude prompt caching", "https://platform.claude.com/docs/en/build-with-claude/prompt-caching"],
} as const;

export function AgentFollowUp({ topic, provider }: { topic: string; provider: Provider }) {
  const [status, setStatus] = useState("");
  if (!Object.hasOwn(prompts, topic)) return null;
  const prompt = prompts[topic as keyof typeof prompts];
  const [label, href] = guides[topic === "cold-cache" && provider === "anthropic" ? "caching" : provider];

  async function copy() {
    try {
      await navigator.clipboard.writeText(prompt);
      setStatus("Prompt copied.");
    } catch {
      setStatus("Select the prompt and copy it manually.");
    }
  }

  return (
    <div className="agent-follow-up">
      <details onToggle={event => { if (!event.currentTarget.open) setStatus(""); }}>
        <summary>Agent prompt</summary>
        <p>{prompt}</p>
        <button type="button" className="secondary-button" onClick={copy}><Copy aria-hidden="true" />Copy prompt</button>
        <span role="status">{status}</span>
        <small>Only the prompt is copied. Choose what to share with your agent.</small>
      </details>
      <a href={href} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">
        {label}<ArrowUpRight aria-hidden="true" />
      </a>
    </div>
  );
}
