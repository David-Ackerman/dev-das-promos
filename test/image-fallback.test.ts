/**
 * "A white background never goes out": Cloudflare (free) → Gemini (paid, capped)
 * → the branded background, and the pixel work behind it. Also the daily
 * Mercado Livre batch and the toys/books rule.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import sharp from "sharp";
import { decideImage, type ImageDeps, toBase64 } from "../src/images.ts";
import { imageTools } from "../src/jobs/image-tools.ts";
import { mlBatchMessage, sendMlBatch } from "../src/mlbatch.ts";
import { fetchMercadoLivreBestSellers } from "../src/providers/mercadolivre.ts";
import { limitedCategory } from "../src/quality.ts";
import { mockFetch, testConfig } from "./helpers.ts";

/** A dark "product" in the middle of a `background` square. */
async function picture(background: string, product = "#202020"): Promise<Uint8Array> {
  const box = await sharp({ create: { width: 300, height: 300, channels: 3, background: product } }).png().toBuffer();
  return new Uint8Array(
    await sharp({ create: { width: 600, height: 600, channels: 3, background } })
      .composite([{ input: box, left: 150, top: 150 }])
      .png()
      .toBuffer(),
  );
}
const pixel = async (bytes: Uint8Array, x: number, y: number) => [...(await sharp(bytes).extract({ left: x, top: y, width: 1, height: 1 }).raw().toBuffer())];

const env = {
  IMAGE_MODEL: "cloudflare:@cf/black-forest-labs/flux-2-klein-4b,gemini:gemini-3.1-flash-lite-image",
  IMAGE_PAID_MONTHLY_USD: "5",
  CLOUDFLARE_ACCOUNT_ID: "acc",
  CLOUDFLARE_API_TOKEN: "cf-token",
  GEMINI_API_KEY: "g-key",
  GEMINI_IMAGE_API_KEY: "g-paid",
};
const product = { title: "Teclado Mecânico", imageUrl: "https://cdn.store/t.png", marketplace: "shopee" };
/** Pads the file past downloadPhoto's minimum size (PNG readers ignore what follows the end). */
const padded = (bytes: Uint8Array) => {
  const out = new Uint8Array(bytes.length + 3000);
  out.set(bytes);
  return out;
};

function deps(spent = 0): ImageDeps & { made: [string, number][] } {
  const made: [string, number][] = [];
  return { made, tools: imageTools, generatedToday: async () => 0, paidThisMonth: async () => spent, record: async (m, c) => void made.push([m, c]) };
}

describe("pixel work", () => {
  it("spots white backgrounds and blank pictures without any AI", async () => {
    assert.deepEqual(await imageTools.analyze({ bytes: await picture("#ffffff"), mime: "image/png" }), { whiteBackground: true, blank: false });
    assert.deepEqual(await imageTools.analyze({ bytes: await picture("#305080"), mime: "image/png" }), { whiteBackground: false, blank: false });
    assert.equal((await imageTools.analyze({ bytes: await picture("#ffffff", "#ffffff"), mime: "image/png" })).blank, true);
  });
  it("cuts the product out onto the branded background, keeping its colour", async () => {
    const out = await imageTools.brand({ bytes: await picture("#ffffff"), mime: "image/png" });
    assert.equal(out.mime, "image/jpeg");
    const [r, g, b] = await pixel(out.bytes, 20, 20);
    assert.ok(b! > r! && r! < 90, `corner is the dark blue brand colour, got ${r},${g},${b}`);
    assert.ok((await pixel(out.bytes, 540, 540)).every((v) => Math.abs(v - 32) < 8), "product untouched");
    assert.equal((await imageTools.analyze(out)).whiteBackground, false);
  });
  it("puts a white product on a card instead of cutting holes in it", async () => {
    const out = await imageTools.brand({ bytes: await picture("#ffffff", "#f8f8f8"), mime: "image/png" });
    assert.ok((await pixel(out.bytes, 200, 200)).every((v) => v > 240), "white card");
    assert.ok((await pixel(out.bytes, 20, 20))[2]! < 150, "brand colour around it");
  });
});

describe("image fallback chain", () => {
  const run = async (routes: Parameters<typeof mockFetch>[0], d = deps()) => {
    const store = padded(await picture("#ffffff"));
    const f = mockFetch([["cdn.store", () => new Response(store, { headers: { "content-type": "image/png" } })], ["chat/completions", () => new Response("busy", { status: 503 })], ...routes]);
    try {
      const cfg = testConfig(env);
      return { decision: await decideImage(cfg.ai, cfg.images, product, d), f, d };
    } finally {
      f.restore();
    }
  };
  const scene = () => picture("#704020", "#101010");

  it("uses the free Cloudflare model first", async () => {
    const image = toBase64(await scene());
    const { decision, f, d } = await run([["api.cloudflare.com", () => ({ success: true, result: { image } })]]);
    assert.equal(decision.kind, "generated");
    assert.equal(f.to("generateContent").length, 0, "nothing paid");
    const call = f.to("api.cloudflare.com")[0]!;
    assert.match(call.url, /accounts\/acc\/ai\/run\/@cf\/black-forest-labs\/flux-2-klein-4b$/);
    assert.equal(call.headers.authorization, "Bearer cf-token");
    assert.ok((call.body as FormData).get("input_image_0"));
    assert.deepEqual(d.made, [["cloudflare:@cf/black-forest-labs/flux-2-klein-4b", 0]]);
  });
  it("falls back to paid Gemini with its own key, and counts the money", async () => {
    const data = toBase64(await scene());
    const { decision, f, d } = await run([
      ["api.cloudflare.com", () => new Response("{}", { status: 403 })],
      ["generateContent", () => ({ candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data } }] } }] })],
    ]);
    assert.equal(decision.kind, "generated");
    assert.equal(f.to("generateContent")[0]!.headers["x-goog-api-key"], "g-paid");
    assert.deepEqual(d.made, [["gemini:gemini-3.1-flash-lite-image", 0.034]]);
  });
  it("stops paying at the monthly limit and brands the store photo", async () => {
    const { decision, f } = await run([["api.cloudflare.com", () => new Response("{}", { status: 429 })]], deps(4.99));
    assert.equal(f.to("generateContent").length, 0);
    assert.equal(decision.kind, "generated");
    if (decision.kind !== "generated") return;
    assert.equal(decision.model, "branded");
    assert.match(decision.note, /fundo da marca.*US\$ 5 por mês/);
  });
  it("marks a product without a usable photo", async () => {
    const f = mockFetch([["cdn.store", () => new Response("gone", { status: 404 })]]);
    try {
      const cfg = testConfig(env);
      assert.equal((await decideImage(cfg.ai, cfg.images, product, deps())).kind, "unusable");
    } finally {
      f.restore();
    }
  });
});

describe("toys and books", () => {
  const of = (title: string, externalId = "B0ABC", topic?: string) => limitedCategory({ title, externalId, marketplace: "amazon", topic });
  it("recognises them, also by Amazon's ISBN", () => {
    assert.equal(of("O Hobbit", "8595084742"), "books");
    assert.equal(of("Mangá One Piece Vol. 1"), "books");
    assert.equal(of("LEGO Star Wars X-Wing"), "toys");
    assert.equal(of("Cartas Pokémon Booster"), "toys");
    assert.equal(of("Pokémon Legends Z-A Nintendo Switch"), undefined);
    assert.equal(of("Camiseta manga longa"), undefined);
    assert.equal(of("Teclado Mecânico Redragon"), undefined);
  });
});

describe("Mercado Livre daily batch", () => {
  const cfg = () => testConfig({ ML_APP_ID: "id", ML_CLIENT_SECRET: "s", ML_CATEGORIES: "MLB1,MLB2", ML_DAILY_PICKS: "6" });
  it("reads best sellers through the official API", async () => {
    const f = mockFetch([
      ["oauth/token", () => ({ access_token: "tok" })],
      ["highlights/MLB/category", () => ({ content: [{ id: "MLB10", type: "PRODUCT" }, { id: "MLB11", type: "ITEM" }] })],
      ["/items", () => ({ results: [{ price: 199.9, original_price: 399.8 }] })],
      ["/products/", () => ({ name: "SSD Kingston 1TB", pictures: [{ url: "http://http2.mlstatic.com/a.jpg" }] })],
    ]);
    try {
      const found = await fetchMercadoLivreBestSellers(cfg().mercadolivre!);
      assert.deepEqual(
        [found[0]!.priceCents, found[0]!.discountPct, found[0]!.productUrl, found[0]!.imageUrl],
        [19990, 50, "https://www.mercadolivre.com.br/p/MLB10", "https://http2.mlstatic.com/a.jpg"],
      );
      assert.match(f.to("oauth/token")[0]!.body, /grant_type=client_credentials/);
    } finally {
      f.restore();
    }
  });
  it("picks 6 that pass the channel's rules, at most one toy and one book", async () => {
    const names = ["SSD Kingston 1TB", "Mouse Logitech G203", "Monitor AOC 24", "Teclado Redragon Kumara", "Webcam Logitech C920", "Cadeira Gamer", "LEGO Technic", "Funko Pop Goku", "Livro Código Limpo", "Livro Refatoração", "Boneca Baby"];
    let sent = "";
    const picked = await sendMlBatch(cfg(), { query: async () => [] }, {
      dryRun: true,
      log: (m) => void (sent += m),
      fetchBestSellers: async () => names.map((title, i) => ({ marketplace: "mercadolivre" as const, externalId: `MLB${i}`, title, productUrl: `https://www.mercadolivre.com.br/p/MLB${i}`, priceCents: 20000, discountPct: 0, topic: i % 2 ? "MLB1" : "MLB2" })),
    });
    assert.equal(picked, 6);
    assert.ok((sent.match(/LEGO|Funko/g)?.length ?? 0) <= 1);
    assert.ok((sent.match(/Livro /g)?.length ?? 0) <= 1);
    assert.doesNotMatch(sent, /Boneca/);
  });
  it("writes a message the admin can act on", () => {
    const text = mlBatchMessage([{ marketplace: "mercadolivre", externalId: "MLB1", title: "SSD <1TB>", productUrl: "https://www.mercadolivre.com.br/p/MLB1", priceCents: 19990, originalPriceCents: 39980, discountPct: 50 }]);
    assert.match(text, /SSD &lt;1TB&gt;/);
    assert.match(text, /Compartilhar como afiliado/);
  });
});
