import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AgentFollowUp } from "./views/data/agent-follow-up";

describe("practice references", () => {
  const render = (provider: "anthropic" | "codex" | "antigravity", topic: string, model: string, includeCost = false) =>
    renderToStaticMarkup(createElement(AgentFollowUp, { provider, topic, model, includeCost }));

  test("each provider gets a distinct official guide for each observation", () => {
    const topics = ["checkpoint", "input", "cost", "split-session", "model-switch", "cold-cache"];
    const cases = [
      ["anthropic", "claude-example", ["#review-against-your-spec", "#write-a-specific-prompt", "#model-pricing",
        "#keep-cost-and-context-down", "#setting-your-model", "#caching-strategies-and-considerations"]],
      ["codex", "gpt-example", ["#cli-workflow-tight-loop-with-reproduction-and-verification", "#prompting-codex",
        "pricing#text-tokens", "#start-a-new-chat-with-new", "#choosing-a-model", "#how-prefix-matching-works"]],
      ["antigravity", "gemini-example", ["#build-a-layered-verification-loop", "#active-working-set-vs-on-demand-search",
        "aistudio.google.com/docs/pricing", "#keep-long-sessions-sharp-in-antigravity", "#select-a-model", "aistudio.google.com/docs/caching"]],
    ] as const;
    for (const [provider, model, destinations] of cases) {
      topics.forEach((topic, index) => {
        const html = render(provider, topic, model);
        const url = html.match(/href="([^"]+)"/)?.[1] ?? "";
        expect(url.endsWith(destinations[index])).toBe(true);
        expect(html).toContain('rel="noopener noreferrer"');
        expect(html).toContain('referrerPolicy="no-referrer"');
        expect(url).not.toContain(model);
        if (provider !== "anthropic") expect(url).not.toContain("claude.com");
      });
    }
  });

  test("combined cards keep both guides and alternate Antigravity models avoid Gemini-specific pricing", () => {
    const combined = render("antigravity", "input", "gemini-example", true);
    expect(combined.match(/<a /g)).toHaveLength(2);
    expect(combined).toContain("active-working-set-vs-on-demand-search");
    expect(combined).toContain("aistudio.google.com/docs/pricing");
    expect(render("antigravity", "cost", "other", true).match(/<a /g)).toHaveLength(1);
    expect(render("antigravity", "cost", "other")).toContain("observability/#token-usage-tracking");
    expect(render("antigravity", "cold-cache", "other")).toContain("#usagemetadata-fields");
    expect(render("codex", "unknown", "other")).toBe("");
  });
});
