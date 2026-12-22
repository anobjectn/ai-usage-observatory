import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { appendFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// `server/test-setup.ts` (preloaded via bunfig.toml) has already pinned the database to a
// throwaway path; this file only needs its own directory for transcript fixtures.
const workspace = mkdtempSync(join(tmpdir(), "effort-index-"));
afterAll(() => rmSync(workspace, { recursive: true, force: true }));

import { Database } from "bun:sqlite";
import { db } from "./store";
import { migrations, runMigrations } from "./migrations";
import * as store from "./effort-store";
import * as index from "./effort-index";
import { MAX_LINE_BYTES, PARSER_VERSION } from "./effort-parse";
import * as fixtures from "./effort-fixtures";
import { longestParentSuffixPrefix, resolveCodexReplay, rolloutIdentity } from "./codex-replay";
import type { SessionSource as Source } from "./path-indexer";

const { SENSITIVE_SENTINEL } = fixtures;

let counter = 0;

async function writeSource(agent: "claude" | "codex", body: string, options: { cwd?: string; sessionId?: string } = {}): Promise<Source> {
  const sessionId = options.sessionId ?? `session-${++counter}`;
  const sourceFile = join(workspace, `${sessionId}.jsonl`);
  await writeFile(sourceFile, body);
  const info = await stat(sourceFile);
  db.query(`INSERT INTO session_paths (session_id, agent, native_session_key, source_file, cwd, source_mtime, source_size)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(session_id) DO UPDATE SET source_mtime = excluded.source_mtime, source_size = excluded.source_size`)
    .run(sessionId, agent, sessionId, sourceFile, options.cwd ?? "/fixture/project", info.mtimeMs, info.size);
  return { sessionId, agent, sourceFile, mtimeMs: info.mtimeMs, size: info.size, sourceIdentity: `${info.dev}:${info.ino}` };
}

/** Replaces a source with the `.jsonl.zst` copy Codex leaves when it compresses an old rollout. */
async function compress(source: Source): Promise<Source> {
  const sourceFile = `${source.sourceFile}.zst`;
  await writeFile(sourceFile, Bun.zstdCompressSync(await Bun.file(source.sourceFile).bytes()));
  await rm(source.sourceFile);
  const info = await stat(sourceFile);
  db.query("UPDATE session_paths SET source_file = ?, source_mtime = ?, source_size = ? WHERE session_id = ?")
    .run(sourceFile, info.mtimeMs, info.size, source.sessionId);
  return { ...source, sourceFile, mtimeMs: info.mtimeMs, size: info.size, sourceIdentity: `${info.dev}:${info.ino}` };
}

async function restat(source: Source): Promise<Source> {
  const info = await stat(source.sourceFile);
  return { ...source, mtimeMs: info.mtimeMs, size: info.size };
}

function derived(sessionId: string) {
  return db.query("SELECT occurred_on, model, effort, observations, total_tokens FROM session_effort_usage WHERE session_id = ? ORDER BY occurred_on, model, effort")
    .all(sessionId) as Array<Record<string, unknown>>;
}

const codexBody = (turns = 2) => fixtures.transcript(
  Array.from({ length: turns }, (_, turn) => [
    fixtures.codexTurnContext({ effort: turn % 2 === 0 ? "high" : "low" }),
    fixtures.codexTokenCount({ timestamp: `2026-07-01T15:${String(turn + 1).padStart(2, "0")}:00.000Z` }),
    fixtures.codexMessage(),
  ]).flat(),
);

beforeEach(() => {
  db.query("DELETE FROM session_effort_usage").run();
  db.query("DELETE FROM session_effort_state").run();
  db.query("DELETE FROM session_paths").run();
  index.resetVerifiedBoundaries();
});

describe("migration 3", () => {
  test("applies to a database that stops at migration 2", () => {
    const legacy = new Database(":memory:");
    legacy.exec("PRAGMA foreign_keys = ON");
    runMigrations(legacy, migrations.filter((migration) => migration.id <= 2));
    legacy.query("INSERT INTO session_paths (session_id, agent, native_session_key, source_file, source_mtime) VALUES ('a','claude','a','/tmp/a.jsonl', 1)").run();
    runMigrations(legacy);

    const columns = (legacy.query("PRAGMA table_info(session_paths)").all() as Array<{ name: string }>).map((column) => column.name);
    expect(columns).toContain("source_size");
    expect(legacy.query("SELECT enabled, index_version FROM effort_index_meta WHERE id = 1").get()).toMatchObject({ enabled: 0, index_version: 0 });

    legacy.query("INSERT INTO session_effort_state (session_id, parser_version, source_size, source_mtime, last_offset, resume_hash, coverage_state, last_indexed_at) VALUES ('a', 1, 0, 1, 0, '', 'unavailable', 'now')").run();
    legacy.query("INSERT INTO session_effort_usage (session_id, occurred_on, model, effort) VALUES ('a','2026-07-01','m','high')").run();
    legacy.query("DELETE FROM session_paths WHERE session_id = 'a'").run();
    expect((legacy.query("SELECT COUNT(*) AS count FROM session_effort_usage").get() as { count: number }).count).toBe(0);
    expect((legacy.query("SELECT COUNT(*) AS count FROM session_effort_state").get() as { count: number }).count).toBe(0);
    legacy.close();
  });
});

describe("incremental indexing", () => {
  test("a clean backfill records grouped rows and a resumable offset", async () => {
    const source = await writeSource("codex", codexBody());
    const result = await index.indexOneSession(source, { kind: "rebuild", reason: "new" }, { budgetMs: 60_000 });
    expect(result.done).toBe(true);
    expect(result.offset).toBe(source.size);

    const state = store.getEffortState(source.sessionId)!;
    expect(state.parserVersion).toBe(PARSER_VERSION);
    expect(state.observations).toBe(2);
    expect(state.attributedTokens).toBe(2120);
    expect(state.resumeHash).not.toBe("");
    expect(derived(source.sessionId).map((row) => row.effort)).toEqual(["high", "low"]);
  });

  test("interrupted, resumed, and rebuilt indexes produce identical rows", async () => {
    const body = codexBody(6);
    const clean = await writeSource("codex", body);
    await index.indexOneSession(clean, { kind: "rebuild", reason: "new" }, { budgetMs: 60_000 });
    const expected = derived(clean.sessionId);

    // Tiny chunks plus a zero-millisecond budget force a resume after nearly every span.
    const chunked = await writeSource("codex", body);
    let passes = 0;
    for (;;) {
      const state = store.getEffortState(chunked.sessionId);
      const work = state ? { kind: "append" as const } : { kind: "rebuild" as const, reason: "new" };
      const result = await index.indexOneSession(chunked, work, { budgetMs: 0, chunkBytes: 700 });
      if (result.done) break;
      expect(++passes).toBeLessThan(1_000);
    }
    expect(derived(chunked.sessionId)).toEqual(expected);
    expect(store.getEffortState(chunked.sessionId)!.attributedTokens).toBe(store.getEffortState(clean.sessionId)!.attributedTokens);

    // A rebuild of the already-complete session must land on the same numbers, not double them.
    await index.indexOneSession(chunked, { kind: "rebuild", reason: "parser-version" }, { budgetMs: 60_000 });
    expect(derived(chunked.sessionId)).toEqual(expected);
  });

  test("multi-byte UTF-8 survives every chunk boundary", async () => {
    const marker = "café-日本語-🚀";
    const body = fixtures.transcript([
      fixtures.codexTurnContext({ effort: "high", model: `gpt-${marker}` }),
      fixtures.codexTokenCount({}),
    ]);
    for (const chunkBytes of [1, 2, 3, 5, 7, 11, 13, 17, 64]) {
      const source = await writeSource("codex", body);
      let guard = 0;
      for (;;) {
        const state = store.getEffortState(source.sessionId);
        const result = await index.indexOneSession(source, state ? { kind: "append" } : { kind: "rebuild", reason: "new" }, { budgetMs: 60_000, chunkBytes });
        if (result.done) break;
        expect(++guard).toBeLessThan(100_000);
      }
      const rows = derived(source.sessionId);
      expect(rows.map((row) => row.model)).toEqual([`gpt-${marker}`]);
      expect(rows[0].total_tokens).toBe(1060);
    }
  });

  test("a compressed log is parsed whole in one pass, matches its plain form, then leaves the backlog", async () => {
    const body = codexBody(6);
    const plain = await writeSource("codex", body);
    await index.indexOneSession(plain, { kind: "rebuild", reason: "new" }, { budgetMs: 60_000 });
    const compressed = await compress(await writeSource("codex", body));
    // No time budget and tiny chunks: a compressed log cannot resume mid-file, so it must still finish.
    const result = await index.indexOneSession(compressed, { kind: "rebuild", reason: "new" }, { budgetMs: 0, chunkBytes: 700 });
    expect(result.done).toBe(true);
    expect(result.offset).toBe(body.length);
    expect(derived(compressed.sessionId)).toEqual(derived(plain.sessionId));
    expect(store.getEffortState(compressed.sessionId)!.resumeHash).toBe("");
    expect(index.buildBacklog([compressed])).toEqual([]);
    // A replaced compressed file is a different file and is parsed again.
    expect(index.buildBacklog([{ ...compressed, sourceIdentity: "replaced" }])).toHaveLength(1);
  });

  test.each(["plain", "compressed"])("a fork subtracts the history it copied from its %s parent, across resumed spans", async (form) => {
    const usage = (input: number) => ({ input_tokens: input, cached_input_tokens: 0, output_tokens: 100, reasoning_output_tokens: 0, total_tokens: input + 100 });
    const at = (second: number, ms = 0) => `2026-07-01T15:00:${String(second).padStart(2, "0")}.${String(ms).padStart(3, "0")}Z`;
    const meta = (payload: Record<string, unknown>, timestamp: string) => JSON.stringify({ timestamp, type: "session_meta", payload });
    const parent = await writeSource("codex", fixtures.transcript([
      meta({ id: "parent-rollout" }, at(0)),
      fixtures.codexTurnContext({ effort: "high" }),
      fixtures.codexTokenCount({ last: usage(1000), timestamp: at(1) }),
      fixtures.codexTokenCount({ last: usage(2000), timestamp: at(2) }),
      // Recorded after the fork instant: the fork never copied it, so it must not mask anything.
      fixtures.codexTokenCount({ last: usage(3000), timestamp: at(40) }),
    ]), { sessionId: "parent-rollout" }).then((source) => (form === "compressed" ? compress(source) : source));
    const child = await writeSource("codex", fixtures.transcript([
      meta({ id: "child-rollout", forked_from_id: "parent-rollout" }, at(30)),
      meta({ id: "parent-rollout" }, at(30)),
      fixtures.codexTokenCount({ last: usage(1000), timestamp: at(30, 5) }),
      fixtures.codexTokenCount({ last: usage(2000), timestamp: at(30, 9) }),
      JSON.stringify({ timestamp: at(30, 10), type: "event_msg", payload: { type: "thread_rolled_back" } }),
      fixtures.codexTurnContext({ effort: "low" }),
      fixtures.codexTokenCount({ last: usage(3000), timestamp: at(45) }),
    ]), { sessionId: "child-rollout" });

    await index.indexOneSession(parent, { kind: "rebuild", reason: "new" }, { budgetMs: 60_000 });
    expect(store.getEffortState(parent.sessionId)!.observedUsageTokens).toBe(6300);

    // A zero budget with small chunks stops after every span, including mid-replay, so the position has to be persisted.
    let result = await index.indexOneSession(child, { kind: "rebuild", reason: "new" }, { budgetMs: 0, chunkBytes: 1024 });
    for (let pass = 0; !result.done && pass < 200; pass++) {
      result = await index.indexOneSession(child, { kind: "append" }, { budgetMs: 0, chunkBytes: 1024 });
    }
    expect(result.done).toBe(true);
    const state = store.getEffortState(child.sessionId)!;
    expect(state.observedUsageTokens).toBe(3100);
    expect(derived(child.sessionId)).toEqual([expect.objectContaining({ effort: "low", total_tokens: 3100 })]);
  });

  describe("fork ownership, as ccusage 20.1 decides it", () => {
    const usage = (input: number) => ({ input_tokens: input, cached_input_tokens: 0, output_tokens: 100, reasoning_output_tokens: 0, total_tokens: input + 100 });
    const at = (second: number, ms = 0) => `2026-07-01T15:00:${String(second).padStart(2, "0")}.${String(ms).padStart(3, "0")}Z`;
    const meta = (payload: Record<string, unknown>, timestamp: string) => JSON.stringify({ timestamp, type: "session_meta", payload });
    const settings = (thread: string | null, timestamp: string) => JSON.stringify({
      timestamp, type: "event_msg", payload: { type: "thread_settings_applied", ...(thread === null ? {} : { thread_id: thread }), thread_settings: { service_tier: "default" } },
    });
    const count = (input: number, second: number, ms = 0) => fixtures.codexTokenCount({ last: usage(input), timestamp: at(second, ms) });
    const tokens = async (source: Source) => {
      await index.indexOneSession(source, { kind: "rebuild", reason: "new" }, { budgetMs: 60_000 });
      return store.getEffortState(source.sessionId)!.observedUsageTokens;
    };
    const parentOf = (id: string, inputs: number[]) => writeSource("codex", fixtures.transcript([
      meta({ id }, at(0)),
      fixtures.codexTurnContext({ effort: "high" }),
      ...inputs.map((input, turn) => count(input, turn + 1)),
    ]), { sessionId: id });

    test("a fork that copied nothing counts records written within milliseconds of each other", async () => {
      // The August case: 20.0 skipped a back-to-back opening as a rewritten burst; 20.1 never consults timing.
      await tokens(await parentOf("parent-timing", [1000, 2000]));
      const child = await writeSource("codex", fixtures.transcript([
        meta({ id: "child-timing", forked_from_id: "parent-timing" }, at(30)),
        fixtures.codexTurnContext({ effort: "low" }),
        count(5000, 30, 1),
        count(6000, 30, 1),
        count(7000, 31),
      ]), { sessionId: "child-timing" });
      expect(await tokens(child)).toBe(18_300);
    });

    test("history copied after the parent compacted matches as a suffix of the parent", async () => {
      await tokens(await parentOf("parent-suffix", [1000, 2000, 3000]));
      const child = await writeSource("codex", fixtures.transcript([
        meta({ id: "child-suffix", forked_from_id: "parent-suffix" }, at(30)),
        fixtures.codexTurnContext({ effort: "low" }),
        // Seconds apart, so only the suffix match, not the retired timing rule, can skip them.
        count(2000, 30),
        count(3000, 35),
        count(4000, 40),
      ]), { sessionId: "child-suffix" });
      expect(await tokens(child)).toBe(4100);
    });

    test("ownership markers prove copied usage when the parent log is missing", async () => {
      const child = await writeSource("codex", fixtures.transcript([
        meta({ id: "child-marked", forked_from_id: "parent-missing" }, at(30)),
        count(1000, 1),
        settings("parent-missing", at(2)),
        count(2000, 3),
        count(3000, 4),
        settings("child-marked", at(31)),
        fixtures.codexTurnContext({ effort: "low" }),
        count(4000, 32),
      ]), { sessionId: "child-marked" });
      // Usage before the first foreign marker is not proven copied, so it still counts.
      expect(await tokens(child)).toBe(1100 + 4100);
      expect(derived(child.sessionId)).toEqual([
        expect.objectContaining({ effort: "", total_tokens: 1100 }),
        expect.objectContaining({ effort: "low", total_tokens: 4100 }),
      ]);
    });

    test("a settings line without a thread ID proves nothing", async () => {
      const child = await writeSource("codex", fixtures.transcript([
        meta({ id: "child-unmarked", forked_from_id: "parent-unmarked" }, at(30)),
        settings(null, at(1)),
        count(1000, 2),
        settings("child-unmarked", at(31)),
        count(2000, 32),
      ]), { sessionId: "child-unmarked" });
      expect(await tokens(child)).toBe(3200);
    });

    test("a rollout rebuilt from a history base is not a fork", async () => {
      await tokens(await parentOf("parent-base", [1000]));
      const child = await writeSource("codex", fixtures.transcript([
        meta({ id: "child-base", forked_from_id: "parent-base", history_base: { rollout_path: "elsewhere" } }, at(30)),
        count(1000, 30),
        count(2000, 31),
      ]), { sessionId: "child-base" });
      expect(await tokens(child)).toBe(3200);
    });

    test("a history base that is not an object leaves the rollout a fork, as ccusage reads it", async () => {
      await tokens(await parentOf("parent-lossy", [1000]));
      const child = await writeSource("codex", fixtures.transcript([
        meta({ id: "child-lossy", forked_from_id: "parent-lossy", history_base: "parent-lossy" }, at(30)),
        count(1000, 30),
        count(2000, 31),
      ]), { sessionId: "child-lossy" });
      expect(await tokens(child)).toBe(2100);
    });

    test("an own usage record ends the copied window, so later matching usage is the fork's own", async () => {
      await tokens(await parentOf("parent-record", [1000, 2000]));
      const child = await writeSource("codex", fixtures.transcript([
        meta({ id: "child-record", forked_from_id: "parent-record" }, at(30)),
        count(1000, 30),
        fixtures.codexUsageRecord({ responseId: "resp_own", timestamp: at(31), threadId: "child-record" }),
        count(2000, 32),
      ]), { sessionId: "child-record" });
      expect(await tokens(child)).toBe(2100);
    });

    test("a spawned subagent's usage record without a thread ends the copied window", async () => {
      await tokens(await parentOf("parent-spawn", [1000, 2000]));
      const child = await writeSource("codex", fixtures.transcript([
        meta({ id: "child-spawn", source: { subagent: { thread_spawn: { parent_thread_id: "parent-spawn", depth: 1 } } } }, at(30)),
        count(1000, 30),
        fixtures.codexUsageRecord({ responseId: "resp_spawn", timestamp: at(31), threadId: null }),
        count(2000, 32),
      ]), { sessionId: "child-spawn" });
      expect(await tokens(child)).toBe(2100);
    });

    test("a further rollout of the same thread is not a fork", async () => {
      const thread = "019a0000-0000-7000-8000-00000000000b";
      const rollout = "019a0000-0000-7000-8000-00000000000c";
      await tokens(await parentOf("parent-same-thread", [1000]));
      const child = await writeSource("codex", fixtures.transcript([
        meta({ id: thread, forked_from_id: "parent-same-thread" }, at(30)),
        count(1000, 30),
      ]), { sessionId: `rollout-2026-07-01T15-00-30-${thread}_${rollout}` });
      expect(await tokens(child)).toBe(1100);
    });

    /** Indexes `head`, appends `tail`, indexes the append, and returns that total with the total
     * a clean rebuild of the final file gives. */
    const grow = async (sessionId: string, head: string[], tail: string[]) => {
      let child = await writeSource("codex", fixtures.transcript(head), { sessionId });
      await tokens(child);
      await appendFile(child.sourceFile, fixtures.transcript(tail));
      child = await restat(child);
      await index.indexOneSession(child, { kind: "append" }, { budgetMs: 60_000 });
      const appended = { tokens: store.getEffortState(sessionId)!.observedUsageTokens, rows: derived(sessionId) };
      await index.indexOneSession(child, { kind: "rebuild", reason: "parser-version" }, { budgetMs: 60_000 });
      return { appended, rebuilt: { tokens: store.getEffortState(sessionId)!.observedUsageTokens, rows: derived(sessionId) } };
    };

    test("a fork that grows its copied prefix after being indexed skips the rest of it", async () => {
      await tokens(await parentOf("parent-grow", [1000, 2000]));
      const { appended, rebuilt } = await grow("child-grow",
        [meta({ id: "child-grow", forked_from_id: "parent-grow" }, at(30)), count(1000, 30)],
        [count(2000, 32), count(3000, 40)]);
      expect(appended).toEqual(rebuilt);
      expect(rebuilt.tokens).toBe(3100);
    });

    test("an own marker written after indexing takes back usage that a foreign marker proved copied", async () => {
      const { appended, rebuilt } = await grow("child-live",
        [meta({ id: "child-live", forked_from_id: "parent-gone" }, at(30)), count(1000, 1), settings("parent-gone", at(2)), count(2000, 3)],
        [settings("child-live", at(31)), count(4000, 32)]);
      expect(appended).toEqual(rebuilt);
      expect(rebuilt.tokens).toBe(1100 + 4100);
    });

    test("a copied range indexed across resumed spans matches a single pass", async () => {
      const body = fixtures.transcript([
        meta({ id: "child-spans", forked_from_id: "parent-absent" }, at(30)),
        count(1000, 1),
        settings("parent-absent", at(2)),
        ...[2000, 3000, 4000].map((input, step) => count(input, 3 + step)),
        settings("child-spans", at(31)),
        fixtures.codexTurnContext({ effort: "low" }),
        count(5000, 32),
      ]);
      const whole = await writeSource("codex", body, { sessionId: "child-spans" });
      const single = await tokens(whole);
      let result = await index.indexOneSession(whole, { kind: "rebuild", reason: "new" }, { budgetMs: 0, chunkBytes: 1024 });
      for (let pass = 0; !result.done && pass < 200; pass++) {
        result = await index.indexOneSession(whole, { kind: "append" }, { budgetMs: 0, chunkBytes: 1024 });
      }
      expect(result.done).toBe(true);
      expect(store.getEffortState(whole.sessionId)!.observedUsageTokens).toBe(single);
      expect(single).toBe(1100 + 5100);
    });

    const snapshot = (percent: number, second: number, input: number | null = null) => JSON.stringify({
      timestamp: at(second),
      type: "event_msg",
      payload: {
        type: "token_count",
        info: input === null ? null : { last_token_usage: usage(input) },
        rate_limits: { primary: { used_percent: percent, window_minutes: 300, resets_at: 1_787_940_980 } },
      },
    });
    const everything = (sessionId: string) => ({
      tokens: store.getEffortState(sessionId)!.observedUsageTokens,
      rows: derived(sessionId),
      quota: db.query("SELECT observed_at, used_percent FROM session_quota_observations WHERE session_id = ? ORDER BY observed_at, used_percent").all(sessionId),
      activity: db.query("SELECT occurred_at FROM session_activity_events WHERE session_id = ? ORDER BY occurred_at").all(sessionId),
    });

    test.each([
      // With the parent log, the opening 1,000 also matches the parent's usage, so it is copied too.
      ["with its parent log", "parent-split", [1000, 2000], 4100, [13, 14]],
      // The opening 1,000 matches nothing, but the parent is longer, so the plan stays open.
      ["with a parent log it does not repeat", "parent-split-other", [5000, 6000], 1100 + 4100, [10, 13, 14]],
      ["without its parent log", "parent-split-gone", null, 1100 + 4100, [10, 13, 14]],
    ])("a fork appended at any line ends as a rebuild of it does, %s", async (_label, parentId, parentUsage, total, readings) => {
      if (parentUsage) await tokens(await parentOf(parentId as string, parentUsage as number[]));
      const lines = [
        meta({ id: "child-split", forked_from_id: parentId }, at(30)),
        snapshot(10, 1),
        count(1000, 1),
        settings(parentId as string, at(2)),
        snapshot(11, 2, 2000),
        snapshot(12, 3),
        settings("child-split", at(31)),
        fixtures.codexTurnContext({ effort: "low" }),
        snapshot(13, 32, 4000),
        snapshot(14, 33),
      ];
      const expected = await (async () => {
        const source = await writeSource("codex", fixtures.transcript(lines), { sessionId: "child-split" });
        await tokens(source);
        return everything(source.sessionId);
      })();
      // Cut at every line end, before anything was written, and inside the rollout header.
      const text = fixtures.transcript(lines);
      const cuts = [0, 40, ...lines.slice(0, -1).map((_, line) => fixtures.transcript(lines.slice(0, line + 1)).length)];
      for (const split of cuts) {
        db.query("DELETE FROM session_effort_state WHERE session_id = 'child-split'").run();
        let source = await writeSource("codex", text.slice(0, split), { sessionId: "child-split" });
        await tokens(source);
        await appendFile(source.sourceFile, text.slice(split));
        source = await restat(source);
        await index.indexOneSession(source, { kind: "append" }, { budgetMs: 60_000 });
        expect({ split, ...everything(source.sessionId) }).toEqual({ split, ...expected });
      }
      // Copied usage is skipped, and so are the readings that came with it.
      expect(expected.tokens).toBe(total as number);
      expect(expected.quota.map((row) => (row as { used_percent: number }).used_percent)).toEqual(readings as number[]);
    });

    test("an ownership marker whose type is spelled with a JSON escape still counts", async () => {
      const escapedSettings = (thread: string, timestamp: string) =>
        `{"timestamp":"${timestamp}","type":"event_msg","payload":{"type":"thread_settings_\\u0061pplied","thread_id":"${thread}"}}`;
      const child = await writeSource("codex", fixtures.transcript([
        meta({ id: "child-escaped", forked_from_id: "parent-escaped" }, at(30)),
        escapedSettings("parent-escaped", at(1)),
        count(2000, 2),
        escapedSettings("child-escaped", at(31)),
        count(4000, 32),
      ]), { sessionId: "child-escaped" });
      expect(await tokens(child)).toBe(4100);
    });

    test("an ownership marker whose type and thread key are both spelled with JSON escapes still counts", async () => {
      const escapedKey = (thread: string, timestamp: string) =>
        `{"timestamp":"${timestamp}","type":"event_msg","payload":{"type":"thread_settings_\\u0061pplied","thread_\\u0069d":"${thread}"}}`;
      const child = await writeSource("codex", fixtures.transcript([
        meta({ id: "child-escaped-key", forked_from_id: "parent-escaped-key" }, at(30)),
        escapedKey("parent-escaped-key", at(1)),
        count(2000, 2),
        escapedKey("child-escaped-key", at(31)),
        count(4000, 32),
      ]), { sessionId: "child-escaped-key" });
      expect(await tokens(child)).toBe(4100);
    });

    test("a usage line that also names a compaction response stays in the parent's usage", async () => {
      const compactedCount = (input: number, second: number) => {
        const row = JSON.parse(count(input, second));
        row.payload.compaction_response_id = null;
        return JSON.stringify(row);
      };
      await tokens(await writeSource("codex", fixtures.transcript([
        meta({ id: "parent-compaction-field" }, at(0)),
        count(1000, 1),
        count(2000, 2),
        compactedCount(3000, 3),
      ]), { sessionId: "parent-compaction-field" }));
      const child = await writeSource("codex", fixtures.transcript([
        meta({ id: "child-compaction-field", forked_from_id: "parent-compaction-field" }, at(30)),
        count(2000, 31),
        count(4000, 42),
      ]), { sessionId: "child-compaction-field" });
      // [2000] is not a suffix of the parent's [1000, 2000, 3000].
      expect(await tokens(child)).toBe(2100 + 4100);
    });

    test("a fork instant written as epoch seconds still bounds the parent's pre-fork usage", async () => {
      await tokens(await writeSource("codex", fixtures.transcript([
        meta({ id: "parent-epoch" }, at(0)),
        count(1000, 1),
        count(2000, 2),
        count(3000, 35),
      ]), { sessionId: "parent-epoch" }));
      const child = await writeSource("codex", fixtures.transcript([
        JSON.stringify({ timestamp: Date.parse(at(30)) / 1000, type: "session_meta", payload: { id: "child-epoch", forked_from_id: "parent-epoch" } }),
        count(3000, 36),
        count(4000, 42),
      ]), { sessionId: "child-epoch" });
      // The parent's 3,000 came after the fork, so it is not history the child copied.
      expect(await tokens(child)).toBe(3100 + 4100);
    });

    test("a usage record whose payload type says token_count is read as a usage record", async () => {
      const child = await writeSource("codex", fixtures.transcript([
        meta({ id: "child-record-type", forked_from_id: "parent-record-type" }, at(30)),
        JSON.stringify({ timestamp: at(4), type: "token_usage_record", payload: { thread_id: "parent-record-type", type: "token_count", info: { last_token_usage: { input_tokens: 1100, output_tokens: 100, total_tokens: 1200 } } } }),
        count(2200, 5),
        settings("child-record-type", at(31)),
        count(4400, 38),
      ]), { sessionId: "child-record-type" });
      expect(await tokens(child)).toBe(4500);
    });

    test("a line with a non-string type does not stop a fork from indexing", async () => {
      const child = await writeSource("codex", fixtures.transcript([
        meta({ id: "child-odd-type", forked_from_id: "parent-odd-type" }, at(30)),
        JSON.stringify({ timestamp: at(31), type: "response_item", payload: { type: { toString: "token_count" } } }),
        count(6000, 32),
      ]), { sessionId: "child-odd-type" });
      expect(await tokens(child)).toBe(6100);
    });

    test("a parent snapshot that adds no usage does not end the parent's pre-fork stream", async () => {
      const snapshotAt = (input: number, cumulative: number, outputs: number, second: number) => fixtures.codexTokenCount({
        last: usage(input),
        total: { input_tokens: cumulative, cached_input_tokens: 0, output_tokens: outputs, reasoning_output_tokens: 0, total_tokens: cumulative + outputs },
        timestamp: at(second),
      });
      await tokens(await writeSource("codex", fixtures.transcript([
        meta({ id: "parent-repeat" }, at(0)),
        snapshotAt(1000, 1000, 100, 1),
        snapshotAt(2000, 3000, 200, 2),
        // Repeats the totals after the fork instant, then a pre-fork event follows out of order.
        snapshotAt(2000, 3000, 200, 35),
        snapshotAt(3000, 6000, 300, 3),
      ]), { sessionId: "parent-repeat" }));
      const child = await writeSource("codex", fixtures.transcript([
        meta({ id: "child-repeat", forked_from_id: "parent-repeat" }, at(30)),
        snapshotAt(2000, 2000, 100, 36),
        snapshotAt(4000, 6000, 200, 42),
      ]), { sessionId: "child-repeat" });
      // The parent's stream is [1000, 2000, 3000], so [2000] is not a suffix of it.
      expect(await tokens(child)).toBe(2100 + 4100);
    });

    test("a fork instant that is not a whole number of epoch seconds is no instant", async () => {
      await tokens(await writeSource("codex", fixtures.transcript([
        meta({ id: "parent-fraction" }, at(0)),
        count(3000, 35),
      ]), { sessionId: "parent-fraction" }));
      const child = await writeSource("codex", fixtures.transcript([
        JSON.stringify({ timestamp: Date.parse(at(30)) / 1000 + 0.5, type: "session_meta", payload: { id: "child-fraction", forked_from_id: "parent-fraction" } }),
        count(3000, 36),
        count(4000, 42),
      ]), { sessionId: "child-fraction" });
      // Without an instant the parent's whole stream counts as copied, as ccusage reads it.
      expect(await tokens(child)).toBe(4100);
    });

    test.each([
      ["a blank line", ""],
      ["a turn context", fixtures.codexTurnContext({ effort: "low" })],
    ])("a rollout whose first line is %s is not a fork, appended or rebuilt", async (_label, first) => {
      const lines = [
        first,
        meta({ id: "child-late-meta", forked_from_id: "parent-late-meta" }, at(30)),
        settings("parent-late-meta", at(31)),
        count(2000, 32),
        settings("child-late-meta", at(35)),
        count(4000, 42),
      ];
      const rebuilt = await writeSource("codex", fixtures.transcript(lines), { sessionId: "child-late-meta" });
      expect(await tokens(rebuilt)).toBe(2100 + 4100);
      db.query("DELETE FROM session_effort_state WHERE session_id = 'child-late-meta'").run();
      let source = await writeSource("codex", fixtures.transcript(lines.slice(0, 1)), { sessionId: "child-late-meta" });
      await tokens(source);
      await appendFile(source.sourceFile, fixtures.transcript(lines.slice(1)));
      source = await restat(source);
      await index.indexOneSession(source, { kind: "append" }, { budgetMs: 60_000 });
      expect(store.getEffortState(source.sessionId)!.observedUsageTokens).toBe(2100 + 4100);
    });

    test("a line whose outer and payload types conflict is numbered as the parser reads it", async () => {
      const child = await writeSource("codex", fixtures.transcript([
        meta({ id: "child-conflict", forked_from_id: "parent-conflict" }, at(30)),
        JSON.stringify({ timestamp: at(1), type: "turn_context", payload: { type: "token_count", info: { last_token_usage: usage(1000) } } }),
        settings("parent-conflict", at(2)),
        count(2000, 3),
        settings("child-conflict", at(31)),
        count(4000, 32),
      ]), { sessionId: "child-conflict" });
      expect(await tokens(child)).toBe(4100);
    });
  });

  test("rollout names yield their thread and rollout IDs", () => {
    const thread = "019a0000-0000-7000-8000-000000000001";
    const rollout = "019a0000-0000-7000-8000-000000000002";
    expect(rolloutIdentity(`/x/rollout-2026-08-01T12-00-00-${thread}.jsonl`)).toEqual({ thread, rollout: thread });
    expect(rolloutIdentity(`/x/rollout-2026-08-01T12-00-00-${thread}_${rollout}.jsonl.zst`)).toEqual({ thread, rollout });
    expect(rolloutIdentity("/x/rollout-2026-08-01-not-a-thread.jsonl")).toBeNull();
  });

  test("the copied run is the longest prefix or contiguous parent suffix, never a later match", () => {
    const u = (input: number) => ({ inputTokens: input, cachedInputTokens: 0, cacheCreationTokens: 0, outputTokens: 1, reasoningOutputTokens: 0, totalTokens: input + 1 });
    const window = (inputs: number[], marks: { own?: number; foreign?: number; settled?: boolean } = {}) => ({
      leading: inputs.map(u), own: marks.own ?? null, foreign: marks.foreign ?? null, end: inputs.length,
      settled: marks.settled ?? marks.own !== undefined,
    });
    const parent = [1, 2, 3, 2, 3].map(u);
    const settled = { settled: true };
    expect(resolveCodexReplay(parent, window([1, 2, 9], settled))).toEqual({ skip: 2, copied: null, open: false });
    expect(resolveCodexReplay(parent, window([2, 3, 9], settled))).toEqual({ skip: 2, copied: null, open: false });
    expect(resolveCodexReplay(parent, window([3, 9], settled))).toEqual({ skip: 1, copied: null, open: false });
    // A run that appears inside the parent but does not reach its end is not a copied suffix.
    expect(resolveCodexReplay([1, 2, 3, 4].map(u), window([2, 3, 9], settled))).toEqual({ skip: 0, copied: null, open: false });
    // The longest copied suffix wins when a shorter one also fits.
    expect(resolveCodexReplay(parent, window([2, 3, 2, 3, 9], settled))).toEqual({ skip: 4, copied: null, open: false });
    // Usage at or after the fork's own boundary is never matched.
    expect(resolveCodexReplay(parent, window([1, 2, 3], { own: 1 }))).toEqual({ skip: 1, copied: null, open: false });
    expect(resolveCodexReplay([], window([7, 8, 9], { foreign: 1, own: 3 }))).toEqual({ skip: 0, copied: { start: 1, end: 3 }, open: false });
    // Until a line settles where the fork's own usage starts, later lines can still lengthen the
    // match or prove a range copied, with or without a parent log.
    expect(resolveCodexReplay(parent, window([1, 2]))).toEqual({ skip: 2, copied: null, open: true });
    expect(resolveCodexReplay(parent, window([9]))).toEqual({ skip: 0, copied: null, open: true });
    expect(resolveCodexReplay([], window([7, 8], { foreign: 1 }))).toEqual({ skip: 0, copied: null, open: true });
    expect(resolveCodexReplay([], window([7, 8]))).toEqual({ skip: 0, copied: null, open: true });
    expect(longestParentSuffixPrefix([], [u(1)])).toBe(0);
  });

  test("an append does work proportional to the appended bytes and never re-counts", async () => {
    // Built once: each fixture call advances the cumulative total, so a second build would
    // change the prefix bytes and force a rebuild.
    const body = codexBody(1);
    let source = await writeSource("codex", body);
    await index.indexOneSession(source, { kind: "rebuild", reason: "new" }, { budgetMs: 60_000 });
    const firstOffset = store.getEffortState(source.sessionId)!.lastOffset;

    await writeFile(source.sourceFile, body + fixtures.transcript([
      fixtures.codexTokenCount({ timestamp: "2026-07-01T15:02:00.000Z" }),
    ]));
    source = await restat(source);
    // One chunk the size of the appended bytes, and no time budget for a second: only a pass
    // that resumes at the prior offset can reach the end.
    const result = await index.indexOneSession(source, { kind: "append" }, { budgetMs: 0, chunkBytes: source.size - firstOffset });
    expect(result.offset).toBe(source.size);
    // Two usage events under one high-effort turn context.
    expect(store.getEffortState(source.sessionId)!.attributedTokens).toBe(2120);
    expect(store.getEffortState(source.sessionId)!.observations).toBe(1);
  });

  test("an incomplete final line is normal and is re-read once terminated", async () => {
    const appended = fixtures.codexTokenCount({ timestamp: "2026-07-01T15:02:00.000Z" });
    const body = codexBody(1);
    const partial = body + appended.slice(0, 30);
    let source = await writeSource("codex", partial);
    await index.indexOneSession(source, { kind: "rebuild", reason: "new" }, { budgetMs: 60_000 });
    const state = store.getEffortState(source.sessionId)!;
    expect(state.lastOffset).toBeLessThan(source.size);
    expect(state.parseErrors).toBe(0);

    await writeFile(source.sourceFile, body + fixtures.transcript([appended]));
    source = await restat(source);
    // Sized to reach the end only from the committed offset, so a fallback rebuild cannot pass.
    const result = await index.indexOneSession(source, { kind: "append" }, { budgetMs: 0, chunkBytes: source.size - state.lastOffset });
    expect(result.offset).toBe(source.size);
    expect(store.getEffortState(source.sessionId)!.observedUsageTokens).toBe(2120);
  });

  test("a rewritten boundary forces a rebuild instead of a corrupt append", async () => {
    let source = await writeSource("codex", codexBody(2));
    await index.indexOneSession(source, { kind: "rebuild", reason: "new" }, { budgetMs: 60_000 });
    const before = store.getEffortState(source.sessionId)!;

    // Same prefix length, different bytes, then more content: a naive offset resume would splice
    // two unrelated transcripts together.
    await writeFile(source.sourceFile, codexBody(3).replace("high", "xhigh"));
    source = await restat(source);
    await index.indexOneSession(source, { kind: "append" }, { budgetMs: 60_000 });
    const after = store.getEffortState(source.sessionId)!;
    expect(after.observations).toBe(3);
    expect(after.observations).not.toBe(before.observations + 3);
    // codexBody(3) is high / low / high; replacing only the first occurrence gives xhigh / low / high.
    expect(derived(source.sessionId).map((row) => row.effort)).toEqual(["high", "low", "xhigh"]);
  });

  test("shrink, mtime-backwards, and identity changes are classified as rebuilds", async () => {
    const source = await writeSource("codex", codexBody(3));
    await index.indexOneSession(source, { kind: "rebuild", reason: "new" }, { budgetMs: 60_000 });
    const states = store.getEffortStates();

    expect(index.buildBacklog([source], states)).toEqual([]);
    expect(index.buildBacklog([{ ...source, size: 10 }], states)[0].work).toMatchObject({ kind: "rebuild", reason: "shrink" });
    expect(index.buildBacklog([{ ...source, mtimeMs: source.mtimeMs - 5_000 }], states)[0].work).toMatchObject({ kind: "rebuild", reason: "mtime-backwards" });
    expect(index.buildBacklog([{ ...source, mtimeMs: source.mtimeMs + 5_000 }], states)[0].work).toMatchObject({ kind: "rebuild", reason: "rewritten-in-place" });
    expect(index.buildBacklog([{ ...source, sourceIdentity: "9:9" }], states)[0].work).toMatchObject({ kind: "rebuild", reason: "source-identity" });
  });

  test("a parser-version bump rebuilds from byte zero", async () => {
    const source = await writeSource("codex", codexBody(2));
    await index.indexOneSession(source, { kind: "rebuild", reason: "new" }, { budgetMs: 60_000 });
    db.query("UPDATE session_effort_state SET parser_version = parser_version - 1 WHERE session_id = ?").run(source.sessionId);
    expect(index.buildBacklog([source], store.getEffortStates())[0].work).toMatchObject({ kind: "rebuild", reason: "parser-version" });
  });

  test("a relevant line over the buffer limit clears attribution and records a gap", async () => {
    const oversized = `{"type":"turn_context","payload":{"effort":"high","note":"${"x".repeat(MAX_LINE_BYTES + 16)}"}}`;
    const body = fixtures.transcript([
      fixtures.codexTurnContext({ effort: "high" }),
      oversized,
      fixtures.codexTokenCount({}),
    ]);
    const source = await writeSource("codex", body);
    await index.indexOneSession(source, { kind: "rebuild", reason: "new" }, { budgetMs: 60_000 });
    const state = store.getEffortState(source.sessionId)!;
    expect(state.parseErrors).toBe(1);
    expect(state.skippedBytes).toBeGreaterThan(MAX_LINE_BYTES);
    expect(state.contextGaps).toBe(1);
    expect(state.attributedTokens).toBe(0);
  });

  test("an oversized line that is not a boundary keeps Codex attribution", async () => {
    // A `compacted` event replays the whole conversation on one line and can run to tens of
    // megabytes. It changes nothing about which model and effort later token events belong to.
    const compacted = `{"timestamp":"2026-07-01T15:00:00.000Z","type":"compacted","payload":{"message":"","replacement_history":["${"x".repeat(MAX_LINE_BYTES + 16)}"]}}`;
    const body = fixtures.transcript([
      fixtures.codexTurnContext({ effort: "high" }),
      compacted,
      fixtures.codexTokenCount({}),
    ]);
    const source = await writeSource("codex", body);
    await index.indexOneSession(source, { kind: "rebuild", reason: "new" }, { budgetMs: 60_000 });
    const state = store.getEffortState(source.sessionId)!;
    expect(state.parseErrors).toBe(0);
    expect(state.skippedBytes).toBeGreaterThan(MAX_LINE_BYTES);
    expect(state.contextGaps).toBe(0);
    expect(state.attributedTokens).toBe(1060);
    expect(derived(source.sessionId)).toEqual([{ occurred_on: "2026-07-01", model: "gpt-5.4", effort: "high", observations: 1, total_tokens: 1060 }]);
  });

  test("an over-limit compacted line pairs with a usage record persisted by an earlier span", async () => {
    // The usage record is committed and waits in persisted state; the response ID arrives in an
    // append, after megabytes of replacement history read across several chunks.
    const source = await writeSource("codex", fixtures.transcript([
      fixtures.codexTurnContext({ effort: "high" }),
      fixtures.codexUsageRecord({ responseId: "resp_remote" }),
      fixtures.codexMessage(),
    ]));
    await index.indexOneSession(source, { kind: "rebuild", reason: "new" }, { budgetMs: 60_000 });
    expect(store.getEffortState(source.sessionId)!.observedUsageTokens).toBe(0);

    await appendFile(source.sourceFile, fixtures.transcript([
      fixtures.codexCompacted("resp_remote", { padding: "x".repeat(MAX_LINE_BYTES + 16) }),
      fixtures.codexTokenCount({}),
    ]));
    const result = await index.indexOneSession(await restat(source), { kind: "append" }, { budgetMs: 60_000, chunkBytes: 1024 * 1024 });
    expect(result.done).toBe(true);
    const state = store.getEffortState(source.sessionId)!;
    expect(state.parseErrors).toBe(0);
    expect(state.contextGaps).toBe(0);
    expect(state.observedUsageTokens).toBe(2300 + 1060);
    expect(derived(source.sessionId)).toEqual([{ occurred_on: "2026-07-01", model: "gpt-5.4", effort: "high", observations: 1, total_tokens: 3360 }]);
  });

  test("a fork skips the compactions its parent made before the fork instant", async () => {
    const at = (second: number) => `2026-07-01T15:00:${String(second).padStart(2, "0")}.000Z`;
    const meta = (payload: Record<string, unknown>, timestamp: string) => JSON.stringify({ timestamp, type: "session_meta", payload });
    const parent = await writeSource("codex", fixtures.transcript([
      meta({ id: "parent-compacting" }, at(0)),
      fixtures.codexTurnContext({ effort: "high" }),
      fixtures.codexUsageRecord({ responseId: "resp_before", timestamp: at(5) }),
      fixtures.codexCompacted("resp_before", { timestamp: at(6) }),
      fixtures.codexUsageRecord({ responseId: "resp_after", timestamp: at(50) }),
      fixtures.codexCompacted("resp_after", { timestamp: at(51) }),
    ]), { sessionId: "parent-compacting" });
    const child = await writeSource("codex", fixtures.transcript([
      meta({ id: "child-compacting", forked_from_id: "parent-compacting" }, at(30)),
      fixtures.codexTurnContext({ effort: "low" }),
      fixtures.codexUsageRecord({ responseId: "resp_before", timestamp: at(5) }),
      fixtures.codexCompacted("resp_before", { timestamp: at(6) }),
      fixtures.codexUsageRecord({ responseId: "resp_child", timestamp: at(40) }),
      fixtures.codexCompacted("resp_child", { timestamp: at(41) }),
    ]), { sessionId: "child-compacting" });
    await index.indexOneSession(parent, { kind: "rebuild", reason: "new" }, { budgetMs: 60_000 });
    expect(store.getEffortState(parent.sessionId)!.observedUsageTokens).toBe(4600);
    await index.indexOneSession(child, { kind: "rebuild", reason: "new" }, { budgetMs: 60_000 });
    expect(store.getEffortState(child.sessionId)!.observedUsageTokens).toBe(2300);
  });

  test("an oversized line whose type cannot be read is still a gap", async () => {
    const body = fixtures.transcript([
      fixtures.codexTurnContext({ effort: "high" }),
      `{"padding":"${"x".repeat(MAX_LINE_BYTES + 16)}","type":"compacted"}`,
      fixtures.codexTokenCount({}),
    ]);
    const source = await writeSource("codex", body);
    await index.indexOneSession(source, { kind: "rebuild", reason: "new" }, { budgetMs: 60_000 });
    const state = store.getEffortState(source.sessionId)!;
    expect(state.parseErrors).toBe(1);
    expect(state.contextGaps).toBe(1);
    expect(state.attributedTokens).toBe(0);
  });

  test("Claude sessions index through the same path", async () => {
    const source = await writeSource("claude", fixtures.transcript([
      fixtures.claudeUser(),
      fixtures.claudeAssistant({ effort: "high" }),
      fixtures.claudeAssistant({ effort: null }),
    ]));
    await index.indexOneSession(source, { kind: "rebuild", reason: "new" }, { budgetMs: 60_000 });
    const state = store.getEffortState(source.sessionId)!;
    expect(state.observations).toBe(2);
    expect(state.unknownObservations).toBe(1);
    expect(state.attributedTokens).toBe(135);
    expect(state.observedUsageTokens).toBe(270);
    expect(state.coverageState).toBe("partial");
  });
});

describe("backlog and lifecycle", () => {
  test("the full catalog enqueues a first enable even when no path changed", async () => {
    const source = await writeSource("codex", codexBody(1));
    const backlog = index.buildBacklog([source], store.getEffortStates());
    expect(backlog).toHaveLength(1);
    expect(backlog[0].pendingBytes).toBe(source.size);
  });

  test("recent sources are prioritised, and older ones still remain in the backlog", async () => {
    const old = await writeSource("codex", codexBody(1));
    const recent = await writeSource("codex", codexBody(1));
    const older = { ...old, mtimeMs: Date.now() - (index.RECENT_WINDOW_DAYS + 30) * 86_400_000 };
    const backlog = index.buildBacklog([older, recent], store.getEffortStates());
    expect(backlog.map((entry) => entry.source.sessionId)).toEqual([recent.sessionId, older.sessionId]);
  });

  test("progress reports both indexed and pending work", async () => {
    const done = await writeSource("codex", codexBody(1));
    const pending = await writeSource("codex", codexBody(1));
    await index.indexOneSession(done, { kind: "rebuild", reason: "new" }, { budgetMs: 60_000 });
    const progress = index.effortProgress([done, pending], store.getEffortStates());
    expect(progress).toMatchObject({ indexedSessions: 1, pendingSessions: 1 });
    expect(progress.indexedBytes).toBe(done.size);
    expect(progress.pendingBytes).toBe(pending.size);
  });

  test("disabled indexing schedules no work at all", async () => {
    await writeSource("codex", codexBody(1));
    store.setEffortEnabled(false);
    expect(index.scheduleEffortIndexing()).toBeNull();
    expect(store.getEffortStates().size).toBe(0);
  });

  test("enabling drains the backlog, and deleting removes only derived rows", async () => {
    const source = await writeSource("codex", codexBody(2));
    index.setEffortCatalog([source]);
    store.setEffortEnabled(true);
    await index.scheduleEffortIndexing();
    expect(store.getEffortStates().size).toBe(1);
    expect(store.getEffortMeta().indexedAt).not.toBeNull();

    const versionBefore = store.getEffortMeta().indexVersion;
    store.deleteEffortDerived();
    expect(store.getEffortStates().size).toBe(0);
    expect(db.query("SELECT COUNT(*) AS count FROM session_effort_usage").get()).toMatchObject({ count: 0 });
    expect(db.query("SELECT COUNT(*) AS count FROM session_paths").get()).toMatchObject({ count: 1 });
    expect(store.getEffortMeta().enabled).toBe(false);
    expect(store.getEffortMeta().indexVersion).toBeGreaterThan(versionBefore);
    index.setEffortCatalog([]);
  });

  test("deleting derived data during a pass discards that pass's later spans", async () => {
    const source = await writeSource("codex", codexBody(8));
    const pass = index.indexOneSession(source, { kind: "rebuild", reason: "new" }, { budgetMs: 60_000, chunkBytes: 300 });
    while (!store.getEffortState(source.sessionId)) await new Promise((resolve) => setImmediate(resolve));
    store.deleteEffortDerived();
    const result = await pass;
    expect(result.done).toBe(true);
    expect(result.offset).toBeLessThan(source.size);
    expect(store.getEffortStates().size).toBe(0);
    expect(derived(source.sessionId)).toEqual([]);
    expect(db.query("SELECT COUNT(*) AS count FROM session_activity_events").get()).toMatchObject({ count: 0 });

    // A pass that starts after the deletion indexes normally.
    await index.indexOneSession(source, { kind: "rebuild", reason: "new" }, { budgetMs: 60_000 });
    expect(store.getEffortState(source.sessionId)!.lastOffset).toBe(source.size);
  });

  test("deleting during boundary verification stops the drain before its next session", async () => {
    const complete = await writeSource("codex", codexBody(1));
    const pending = await writeSource("codex", codexBody(1));
    await index.indexOneSession(complete, { kind: "rebuild", reason: "new" });
    index.setEffortCatalog([complete, pending]);
    store.setEffortEnabled(true);
    const drain = index.scheduleEffortIndexing();
    store.deleteEffortDerived();
    try {
      await drain;
      expect(store.getEffortMeta()).toMatchObject({ enabled: false, indexedAt: null });
      expect(store.getEffortStates().size).toBe(0);
      expect(derived(pending.sessionId)).toEqual([]);
      expect(db.query("SELECT COUNT(*) AS count FROM session_activity_events").get()).toMatchObject({ count: 0 });
    } finally {
      store.setEffortEnabled(false);
      index.setEffortCatalog([]);
    }
  });

  test("a delete and re-enable during boundary verification rebuilds from current state", async () => {
    const complete = await writeSource("codex", codexBody(1));
    await index.indexOneSession(complete, { kind: "rebuild", reason: "new" });
    index.setEffortCatalog([complete]);
    store.setEffortEnabled(true);
    const drain = index.scheduleEffortIndexing();
    store.deleteEffortDerived();
    store.setEffortEnabled(true);
    try {
      await drain;
      expect(store.getEffortState(complete.sessionId)?.lastOffset).toBe(complete.size);
      expect(derived(complete.sessionId).length).toBeGreaterThan(0);
    } finally {
      store.setEffortEnabled(false);
      index.setEffortCatalog([]);
    }
  });

  test("deleting during an append boundary check prevents its fallback rebuild", async () => {
    const source = await writeSource("codex", codexBody(1));
    await index.indexOneSession(source, { kind: "rebuild", reason: "new" });
    // Force the append path to discover a changed resume boundary.
    db.query("UPDATE session_effort_state SET resume_hash = 'changed' WHERE session_id = ?").run(source.sessionId);
    const pass = index.indexOneSession(source, { kind: "append" });
    store.deleteEffortDerived();
    await pass;
    expect(store.getEffortStates().size).toBe(0);
    expect(derived(source.sessionId)).toEqual([]);
  });

  test("a disappeared source cascades its derived rows away", async () => {
    const source = await writeSource("codex", codexBody(1));
    await index.indexOneSession(source, { kind: "rebuild", reason: "new" }, { budgetMs: 60_000 });
    expect(derived(source.sessionId).length).toBeGreaterThan(0);
    db.query("DELETE FROM session_paths WHERE session_id = ?").run(source.sessionId);
    expect(derived(source.sessionId)).toEqual([]);
    expect(store.getEffortState(source.sessionId)).toBeNull();
  });

  test("the index version advances when the stored error changes, not when it repeats", () => {
    const version = () => store.getEffortMeta().indexVersion;
    store.setEffortError(null);
    const start = version();
    store.setEffortError("disk read failed");
    expect(version()).toBe(start + 1);
    store.setEffortError("disk read failed");
    expect(version()).toBe(start + 1);
    store.setEffortError(null);
    expect(version()).toBe(start + 2);
  });

  test("a drain that indexed something advances the version when it ends", async () => {
    const source = await writeSource("codex", codexBody(1));
    index.setEffortCatalog([source]);
    store.setEffortEnabled(true);
    await index.scheduleEffortIndexing();
    const after = store.getEffortMeta().indexVersion;
    // Nothing left to index: the next drain leaves the version alone.
    await index.scheduleEffortIndexing();
    expect(store.getEffortMeta().indexVersion).toBe(after);
    store.setEffortEnabled(false);
    index.setEffortCatalog([]);
  });

  test("the index version advances on every derived write", async () => {
    const source = await writeSource("codex", codexBody(1));
    const before = store.getEffortMeta().indexVersion;
    await index.indexOneSession(source, { kind: "rebuild", reason: "new" }, { budgetMs: 60_000 });
    expect(store.getEffortMeta().indexVersion).toBeGreaterThan(before);
  });
});

describe("privacy", () => {
  test("no transcript text reaches SQLite", async () => {
    const codex = await writeSource("codex", codexBody(2));
    const claude = await writeSource("claude", fixtures.transcript([fixtures.claudeUser(), fixtures.claudeAssistant({ effort: "high" })]));
    for (const source of [codex, claude]) await index.indexOneSession(source, { kind: "rebuild", reason: "new" }, { budgetMs: 60_000 });

    const tables = ["session_effort_usage", "session_effort_state", "effort_index_meta"];
    for (const table of tables) {
      const rows = db.query(`SELECT * FROM ${table}`).all();
      expect(JSON.stringify(rows)).not.toContain(SENSITIVE_SENTINEL);
    }
    // Belt and braces: the sentinel must not survive anywhere in the database file either.
    const bytes = await Bun.file(process.env.USAGE_OBSERVATORY_DB!).arrayBuffer();
    expect(new TextDecoder().decode(bytes).includes(SENSITIVE_SENTINEL)).toBe(false);
  });
});
