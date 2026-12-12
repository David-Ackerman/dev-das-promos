import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { generateCaption } from "../src/ai.ts";
import { parseTaskOverrides, TASK_NAMES } from "../src/ai/overrides.ts";
import { scenePrompt } from "../src/ai/prompts/scene.ts";
import { ALL_TASKS } from "../src/ai/tasks.ts";
import { decideImage } from "../src/images.ts";
import { nicheFit, reviewCaption } from "../src/review.ts";
import type { Candidate } from "../src/types.ts";
import { golden } from "./golden.ts";
import { mockFetch, testConfig } from "./helpers.ts";

const product: Candidate = { marketplace: "shopee", externalId: "1", title: "Teclado Redragon", productUrl: "https://x", priceCents: 9990, discountPct: 0 };
const line = { choices: [{ message: { content: '{"texto":"Seu setup agradece","tweet":"Oi"}' } }] };
const tasks = (o: unknown, env: Record<string, string> = {}) => testConfig({ AI_TASKS: JSON.stringify(o), NICHE: "tech", ...env });

describe("prompts", () => {
  it("a changed prompt gets a new version", () => {
    const now = Object.fromEntries(ALL_TASKS.map((t) => [t.prompt.version, createHash("sha256").update(t.prompt.system({ niche: "X" })).digest("hex")]));
    const file = new URL("./fixtures/golden/prompt-versions.json", import.meta.url);
    const before = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Record<string, string>) : {};
    for (const [version, hash] of Object.entries(now)) {
      assert.ok(!before[version] || before[version] === hash, `the text of ${version} changed: give it a new version in src/ai/prompts/, so /stats can compare them`);
    }
    golden("prompt-versions", now);
  });
  it("every task has its own prompt version, and the names match AI_TASKS", () => {
    assert.deepEqual(ALL_TASKS.map((t) => t.name), [...TASK_NAMES]);
    for (const t of ALL_TASKS) assert.match(t.prompt.version, new RegExp(`^${t.name}@\\d{4}-\\d{2}-\\d{2}`));
  });
  it("the image model must keep the product identical and add no text", () => {
    const p = scenePrompt("Air Fryer", "kitchen");
    assert.match(p, /every detail identical; do not redesign, recolor or replace it/);
    assert.match(p, /Do NOT add any text, letters, numbers, logos/);
  });
});

describe("AI_TASKS", () => {
  it("changes models and parameters of one task only", async () => {
    const cfg = tasks({ caption: { models: ["groq:big"], temperature: 0.3, maxTokens: 500 } }, { GROQ_API_KEY: "gq" });
    const f = mockFetch([["chat/completions", (c) => (/revisa/.test(c.body.messages[0].content) ? { choices: [{ message: { content: '{"ok":true}' } }] } : line)]]);
    try {
      const c = await generateCaption(cfg.ai, product);
      assert.deepEqual([c.model, c.promptVersion?.split("@")[0]], ["groq:big", "caption"]);
      await reviewCaption(cfg.ai, product, "x");
      assert.deepEqual(f.calls.map((x) => [x.body.model, x.body.temperature, x.body.max_tokens]), [["big", 0.3, 500], ["test/model:free", 0.2, 800]]);
    } finally {
      f.restore();
    }
  });

  it("off skips a check and asks nobody", async () => {
    const cfg = tasks({ review: { off: true }, niche: { off: true }, "photo-check": { off: true } }, { IMAGE_MODEL: "gemini:g", GEMINI_API_KEY: "k" });
    const f = mockFetch([["cdn.store", () => new Response(new Uint8Array(3000), { headers: { "content-type": "image/jpeg" } })]]);
    try {
      assert.equal(await reviewCaption(cfg.ai, product, "x"), undefined);
      assert.equal(await nicheFit(cfg.ai, [product]), undefined);
      const photo = { title: "x", imageUrl: "https://cdn.store/a.jpg", marketplace: "shopee" };
      assert.deepEqual(await decideImage(cfg.ai, cfg.images, photo, { generatedToday: async () => 0 }), { kind: "store" });
      assert.equal(f.to("chat/completions").length, 0);
    } finally {
      f.restore();
    }
  });

  it("the Worker never gets more time than it has, whatever the setting says", async (t) => {
    const timeouts: number[] = [];
    const real = AbortSignal.timeout.bind(AbortSignal);
    t.mock.method(AbortSignal, "timeout", (ms: number) => (timeouts.push(ms), real(ms)));
    const cfg = tasks({ caption: { budgetMs: 300_000, perModelMs: 300_000 } });
    const f = mockFetch([["chat/completions", () => line]]);
    try {
      await generateCaption(cfg.ai, product);
      await generateCaption(cfg.ai, product, undefined, { budgetMs: 15_000 });
      await generateCaption(cfg.ai, product, undefined, { where: "jobs" });
      const [worker, link, jobs] = timeouts as [number, number, number];
      assert.ok(worker <= 22_000 && worker > 20_000);
      assert.ok(link <= 15_000, "a caller with less time keeps its limit");
      assert.ok(jobs > 250_000);
    } finally {
      f.restore();
    }
  });

  it("a typo is reported and the default used; it never stops a run", () => {
    const warnings: string[] = [];
    const parse = (raw: string) => parseTaskOverrides(raw, (m) => void warnings.push(m));
    assert.deepEqual(parse("{caption: }"), {});
    assert.deepEqual(parse("[]"), {});
    assert.deepEqual(parse('{"captoin":{"temperature":1},"review":{"temprature":1,"maxTokens":"many","temperature":0.1},"caption":{"off":true},"niche":{"models":[]}}'), {
      review: { temperature: 0.1 },
      caption: {},
      niche: {},
    });
    assert.equal(warnings.length, 7);
    assert.match(warnings.join("\n"), /"captoin" ignored[\s\S]*review\.temprature[\s\S]*review\.maxTokens[\s\S]*caption can't be off[\s\S]*niche\.models/);
    assert.deepEqual(parse('{"review":{"budgetMs":{"worker":9000},"perModelMs":8000,"busyRetries":[]}}'), {
      review: { budgetMs: { worker: 9000 }, perModelMs: { worker: 8000, jobs: 8000 }, busyRetries: [] },
    });
    assert.deepEqual(parseTaskOverrides(undefined), {});
  });

  it("models without a key fall back to AI_MODEL", async (t) => {
    const warn = t.mock.method(console, "warn", () => {});
    const f = mockFetch([["chat/completions", () => line]]);
    try {
      assert.equal((await generateCaption(tasks({ caption: { models: ["groq:x"] } }).ai, product)).model, "test/model:free");
      assert.match(String(warn.mock.calls[0]!.arguments[0]), /no API key for any of caption's models/);
    } finally {
      f.restore();
    }
  });
});
