import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type AiCall, chat, type ChatRequest } from "../src/ai/client.ts";
import { trackAiCalls } from "../src/ai/track.ts";
import { formatStats } from "../src/bot.ts";
import { generateCaption } from "../src/ai.ts";
import { createTimer, duration } from "../src/timing.ts";
import { mockFetch, testConfig } from "./helpers.ts";

const request = (over: Partial<ChatRequest<string>> = {}): ChatRequest<string> => ({
  task: "test", models: ["a", "b"], system: "s", user: "u", temperature: 0, maxTokens: 10,
  budgetMs: 10_000, perModelMs: 5_000, busyRetries: [], parse: (t) => t, ...over,
});
const say = (content: unknown) => ({ choices: [{ message: { content } }] });

describe("AI client", () => {
  it("measures every attempt, and the call as a whole", async () => {
    const calls: AiCall[] = [];
    const ai = { ...testConfig().ai, tracker: { attempt: () => {}, call: (c: AiCall) => void calls.push(c) } };
    const replies: Record<string, () => unknown> = {
      busy: () => new Response("{}", { status: 429 }),
      broken: () => new Response("{}", { status: 400 }),
      silent: () => say(""),
      down: () => { throw new Error("ECONNRESET"); },
      slow: () => { throw new DOMException("timed out", "TimeoutError"); },
      good: () => say("<think>hm</think> oi"),
    };
    const f = mockFetch([["chat/completions", (c) => replies[c.body.model]!()]]);
    try {
      const res = await chat(ai, request({ models: ["busy", "broken", "silent", "down", "good"], postId: 3 }));
      assert.ok(res.ok && res.out === "oi" && res.model === "good");
      assert.deepEqual(calls[0]!.attempts.map((a) => `${a.model} ${a.outcome}`), ["busy busy", "broken http_400", "silent unusable", "down error", "good ok"]);
      assert.deepEqual([calls[0]!.task, calls[0]!.model, calls[0]!.outcome, calls[0]!.postId], ["test", "good", "ok", 3]);
      const failed = await chat(ai, request({ models: ["broken", "silent"] }));
      assert.deepEqual(failed, { ok: false, errors: ["broken: HTTP 400", "silent: empty reply"] });
      assert.equal(calls[1]!.outcome, "unusable", "a failed call keeps the last outcome");
    } finally {
      f.restore();
    }
  });

  it("calls a model that takes too long a timeout, not a bad reply", async () => {
    const original = globalThis.fetch;
    globalThis.fetch = ((_url: string, init: RequestInit) =>
      new Promise((_, reject) => {
        const alive = setTimeout(() => {}, 5_000); // AbortSignal.timeout alone doesn't keep Node running
        init.signal!.addEventListener("abort", () => (clearTimeout(alive), reject(init.signal!.reason)));
      })) as typeof fetch;
    try {
      const calls: AiCall[] = [];
      const ai = { ...testConfig().ai, tracker: { attempt: () => {}, call: (c: AiCall) => void calls.push(c) } };
      const res = await chat(ai, request({ models: ["slow"], perModelMs: 30 }));
      assert.equal(res.ok, false);
      assert.equal(calls[0]!.outcome, "timeout");
    } finally {
      globalThis.fetch = original;
    }
  });

  it("says so when no model has a key", async () => {
    assert.deepEqual(await chat(testConfig().ai, request({ models: ["groq:x"] })), { ok: false, errors: ["groq:x: no API key for this provider"] });
  });
});

describe("measuring AI calls", () => {
  const candidate = { marketplace: "shopee", externalId: "1", title: "Teclado", productUrl: "https://x", priceCents: 100, discountPct: 0 };

  it("saves one row per call without holding the caption back, even when saving fails", async (t) => {
    t.mock.method(console, "log", () => {});
    const warn = t.mock.method(console, "warn", () => {});
    const f = mockFetch([["chat/completions", () => say('{"texto":"Seu setup agradece","tweet":"Oi"}')]]);
    try {
      const rows: unknown[][] = [];
      const kept: Promise<unknown>[] = [];
      const good = trackAiCalls(testConfig(), { query: async (_sql, params) => (rows.push(params!), []) }, "worker", (p) => void kept.push(p));
      await generateCaption(good.cfg.ai, candidate, undefined, { postId: 9 });
      assert.equal(kept.length, 1, "handed to waitUntil");
      await good.flush();
      assert.deepEqual([rows[0]![0], rows[0]![1], rows[0]![3], rows[0]![4], rows[0]![5]], ["caption", "test/model:free", "ok", "worker", 9]);
      assert.equal(JSON.parse(rows[0]![6] as string).length, 1);

      const bad = trackAiCalls(testConfig(), { query: async () => { throw new Error("no table"); } }, "jobs");
      assert.equal((await generateCaption(bad.cfg.ai, candidate)).caption, "Seu setup agradece");
      await bad.flush();
      assert.match(String(warn.mock.calls.at(-1)!.arguments[0]), /ai_calls: no table/);
    } finally {
      f.restore();
    }
  });

  it("/stats shows each model's success rate and speed", () => {
    const empty = { days: 7, posts: { published: 0, declined: 0, pending: 0 }, byChannel: [], byTarget: [], byMarketplace: [], topPosts: [], bestHours: [], siteViews: [], joins: [], byPrompt: [], x: { postsToday: 0, byStoreToday: {}, spentTodayUsd: 0, spentMonthUsd: 0, postsMonth: 0, repliesMonth: 0 } };
    assert.doesNotMatch(formatStats({ ...empty, ai: [] }), /IA/);
    const text = formatStats({ ...empty, ai: [{ task: "caption", model: "groq:x", calls: 40, ok: 38, p50_ms: 2140, p90_ms: 8000 }] });
    assert.match(text, /• caption groq:x: 40×, 95% ok, 2,1s \/ 8,0s/);
  });
});

describe("run timing", () => {
  it("adds up a step that runs many times", async () => {
    let now = 0;
    const timer = createTimer(() => now);
    const spend = (ms: number) => async () => void (now += ms);
    await timer.run("Shopee", spend(41_000));
    await timer.run("captions", spend(60_000));
    await timer.run("captions", spend(65_000));
    await assert.rejects(timer.run("previews", async () => { now += 9_000; throw new Error("x"); }));
    assert.equal(timer.breakdown(), "Shopee 41s · captions 2m05s · previews 9s");
    assert.equal(duration(timer.of("Shopee", "captions", "nothing")), "2m46s");
    assert.equal(duration(timer.total()), "2m55s");
  });
});
