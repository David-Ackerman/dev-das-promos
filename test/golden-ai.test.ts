/**
 * The exact requests every AI task sends with default settings (test/golden.ts): model,
 * temperature, max_tokens, prompts. A refactor of the AI code must leave them alone.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { generateCaption, SEARCH_CAPTION } from "../src/ai.ts";
import { checkPhoto } from "../src/images.ts";
import { nicheFit, reviewCaption } from "../src/review.ts";
import type { Candidate } from "../src/types.ts";
import { golden } from "./golden.ts";
import { mockFetch, testConfig } from "./helpers.ts";

const product: Candidate = {
  marketplace: "shopee",
  externalId: "1",
  title: "Fone de Ouvido Bluetooth JBL Tune 520BT Preto",
  productUrl: "https://shopee.com.br/p/1",
  priceCents: 19990,
  originalPriceCents: 29990,
  discountPct: 33,
  rating: 4.9,
  sales: 1200,
};
const coupon: Candidate = {
  marketplace: "kabum",
  externalId: "",
  title: "Cupom KaBuM!",
  productUrl: "https://www.kabum.com.br/",
  priceCents: 0,
  discountPct: 0,
  coupon: { code: "TEC10", pctOff: 10, minCents: 20000, rules: ["Só no app"] },
};

const cfg = testConfig({ AI_MODEL: "groq:openai/gpt-oss-20b,google/gemma:free", GROQ_API_KEY: "gq", GEMINI_API_KEY: "gm", NICHE: "tech, games e setup" });

async function requests(content: string, run: () => Promise<unknown>) {
  const f = mockFetch([["chat/completions", () => ({ choices: [{ message: { content } }] })]]);
  try {
    await run();
    return f.calls.map((c) => ({ url: c.url, authorization: c.headers.authorization, body: c.body }));
  } finally {
    f.restore();
  }
}

describe("AI requests", () => {
  const line = '{"texto":"Música sem fio o dia inteiro","tweet":"Música sem fio","tag":"JBL","nome":"Fone JBL Tune 520BT"}';

  it("deal caption", async () => {
    golden("ai-caption", await requests(line, () => generateCaption(cfg.ai, product)));
  });
  it("deal caption in a search: recent lines and the reviewer's reason", async () => {
    const opts = { ...SEARCH_CAPTION, recent: ["Suas costas agradecem", "Café de padaria em casa"], feedback: { text: "Fone JBL top", reason: "repete a marca" } };
    golden("ai-caption-search", await requests(line, () => generateCaption(cfg.ai, product, "Fone JBL top", opts)));
  });
  it("coupon caption", async () => {
    golden("ai-coupon", await requests(line, () => generateCaption(cfg.ai, coupon, undefined, { budgetMs: 15_000 })));
  });
  it("caption review", async () => {
    golden("ai-review", await requests('{"ok": true}', () => reviewCaption(cfg.ai, product, "Música sem fio o dia inteiro")));
  });
  it("niche fit", async () => {
    golden("ai-niche", await requests('{"itens":[{"n":1,"ok":true,"tema":"áudio"}]}', () => nicheFit(cfg.ai, [product])));
  });
  it("photo check", async () => {
    const photo = { bytes: new Uint8Array([1, 2, 3, 4]), mime: "image/jpeg" };
    const reply = '{"white_background": true, "too_much_text": false, "scene": "desk"}';
    golden("ai-photo-check", await requests(reply, () => checkPhoto(cfg.ai, cfg.images.checkModels.slice(-1), photo, product.title)));
  });
});

describe("AI fallback rules per task", () => {
  const tried = async (status: number, run: () => Promise<unknown>) => {
    const f = mockFetch([["chat/completions", () => new Response("{}", { status })]]);
    try {
      await run().catch(() => {});
      return f.calls.map((c) => c.body.model);
    } finally {
      f.restore();
    }
  };
  it("the review asks every model once, never twice", async () => {
    assert.deepEqual(await tried(429, () => reviewCaption(cfg.ai, product, "x")), ["openai/gpt-oss-20b", "google/gemma:free"]);
  });
  it("the photo check asks each model once, and throws when all fail", async () => {
    const photo = { bytes: new Uint8Array([1]), mime: "image/jpeg" };
    assert.deepEqual(await tried(503, () => checkPhoto(cfg.ai, ["gemini:g", "gemini:h"], photo, "x")), ["g", "h"]);
    const f = mockFetch([["chat/completions", () => new Response("{}", { status: 503 })]]);
    try {
      await assert.rejects(checkPhoto(cfg.ai, ["gemini:g"], photo, "x"), /gemini:g: HTTP 503/);
      await assert.rejects(checkPhoto(cfg.ai, ["cerebras:c"], photo, "x"), /no API key/);
    } finally {
      f.restore();
    }
  });
});
