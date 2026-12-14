import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { geminiGuides, practiceGuides } from "../tests/fixtures/practice-guides";
import { investigationPrompt } from "./views/data/investigation";
import type { FindingGroup } from "./views/data/insights";
import { AgentFollowUp } from "./views/data/agent-follow-up";

describe("practice references", () => {
  const render = (provider: "anthropic" | "codex" | "antigravity", topic: string, model: string, includeCost = false) =>
    renderToStaticMarkup(createElement(AgentFollowUp, { provider, topic, model, includeCost }));

  function destinations(html: string) {
    return Array.from(html.matchAll(/<a [^>]*>/g), ([link]) => {
      expect(link).toContain('rel="noopener noreferrer"');
      expect(link).toContain('referrerPolicy="no-referrer"');
      return link.match(/href="([^"]+)"/)?.[1];
    });
  }

  test("each supported observation gets the correct provider guide", () => {
    const cases = [
      ["anthropic", "claude-example", practiceGuides.anthropic],
      ["codex", "gpt-example", practiceGuides.codex],
      ["antigravity", "other", practiceGuides.antigravity],
      // A Gemini model name alone does not establish who contributed cache traffic.
      ["antigravity", "gemini-example", { ...practiceGuides.antigravity, cost: geminiGuides.cost }],
    ] as const;
    for (const [provider, model, guides] of cases) {
      for (const [topic, expected] of Object.entries(guides)) {
        expect(destinations(render(provider, topic, model))).toEqual([expected]);
      }
    }
    expect(render("codex", "unknown", "other")).toBe("");
    expect(render("codex", "checkpoint", "gpt-example")).not.toContain("pause after");
  });

  test("combined cards and Antigravity pricing use the exact guides for the model", () => {
    expect(destinations(render("antigravity", "input", "gemini-example", true)))
      .toEqual([practiceGuides.antigravity.input, geminiGuides.cost]);
    expect(destinations(render("antigravity", "cost", "other", true))).toEqual([practiceGuides.antigravity.cost]);
    expect(destinations(render("antigravity", "cost", "claude-example"))).toEqual([practiceGuides.anthropic.cost]);
    expect(destinations(render("antigravity", "cost", "gpt-example"))).toEqual([practiceGuides.codex.cost]);
  });
});

describe("investigation prompts", () => {
  const page = new URL("http://user:password@127.0.0.1:4319/?view=sources&range=custom&from=2026-07-01&to=2026-07-07&cache=0&path=private&agent=agent:codex&extra=secret#private");
  const finding = {
    ruleId: "cold-cache", severity: "notice" as const, headline: "unused",
    metrics: [{ label: "Cache writes", value: "65K" }, { label: "Cache reads", value: "15K" }],
  };
  const group: FindingGroup = {
    provider: "antigravity", agent: "antigravity", model: "gemini-example", sessionId: "example",
    tokens: { inputTokens: 100, outputTokens: 1_000, cacheCreationTokens: 65_000, cacheReadTokens: 15_000 },
    date: "2026-07-05T16:00:00Z", reportingDay: "2026-07-05", project: "/private/project", findings: [finding], cost: 2, processed: 110000,
  };

  test("one session, exact dates, no page secrets or project names", () => {
    const text = investigationPrompt({ group, finding }, page);
    expect(text).toContain("Antigravity · Dominant model gemini-example");
    expect(text).toContain("Last activity 2026-07-05T16:00:00.000Z");
    expect(text).not.toContain("Reporting date");
    expect(text).toContain("Cache writes 65K");
    expect(text).toContain("Uncached input 100");
    expect(text).not.toMatch(/secret|private|password|good|unused/);
    const urls = text.split("\n").filter(line => line.startsWith("http"));
    expect(urls).toHaveLength(1);
    const url = new URL(urls[0]);
    expect(url.origin).toBe("http://127.0.0.1:4319");
    expect(url.searchParams.get("session")).toBe(group.sessionId);
    expect(url.searchParams.get("from")).toBe("2026-07-01");
    expect(url.searchParams.get("cache")).toBe("0");
    expect(url.hash).toBe("");
  });

  test("no date label appears if neither activity nor a reporting day is available", () => {
    const text = investigationPrompt({ group: { ...group, date: null, reportingDay: null }, finding }, page);
    expect(text).not.toMatch(/Last activity|Reporting date|Invalid Date/);
  });

  test("copied links keep a safe provider union or omit the entire filter", () => {
    const copy = (...selection: string[]) => {
      const source = new URL(page);
      source.searchParams.delete("agent");
      for (const entry of selection) source.searchParams.append("agent", entry);
      const prompt = investigationPrompt({ group, finding }, source);
      const link = new URL(prompt.split("\n").find(line => line.startsWith("http"))!);
      expect(link.searchParams.get("session")).toBe(group.sessionId);
      expect(link.searchParams.get("from")).toBe("2026-07-01");
      expect(link.searchParams.get("cache")).toBe("0");
      expect(link.href).not.toMatch(/secret|private|password/);
      return link.searchParams.getAll("agent");
    };
    const providers = ["agent:codex", "agent:antigravity"];
    expect(copy(...providers)).toEqual(providers);
    expect(copy("agent:codex", "antigravity:gemini-example")).toEqual([]);
    expect(copy("agent:antigravity", "model:private")).toEqual([]);
    expect(copy("agent:antigravity", "agent:unknown")).toEqual([]);
    expect(copy("agent:codex")).toEqual([]);
    expect(copy("model:private")).toEqual([]);
  });

  test("cost examples retain the price comparison and encode each ID as one parameter", () => {
    const text = investigationPrompt({ range: null, pattern: {
      provider: "codex", family: "gpt-example", project: "private", id: "unused", sessions: 10,
      automation: false, hasWrites: false, input: null,
      cost: { median: 0.6, baseline: 0.4, peers: 24, hasWrites: false, direct: 1, writes: 0,
        examples: ["one&extra=2", "two"].map((id, i) => ({
          id, day: "2026-07-05", input: 12000, output: 1000, events: null, share: i ? 0.4 : 0.6,
        })),
      },
    } }, page);
    expect(text).toContain("60.0% here vs 40.0% in 24 sessions");
    expect(text).toContain("This folder · 2026-07-05");
    expect(text).toContain("Other project · 2026-07-05");
    expect(text).not.toMatch(/private|password|secret|model calls|assistant usage/);
    const urls = text.split("\n").filter(line => line.startsWith("http")).map(line => new URL(line));
    expect(urls.map(url => url.searchParams.get("session"))).toEqual(["one&extra=2", "two"]);
    expect(urls[0].searchParams.has("extra")).toBe(false);
  });
});
