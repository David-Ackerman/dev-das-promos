/**
 * "A white background never goes out": Cloudflare (free) → Gemini (paid, capped)
 * → the branded background, and the pixel work behind it. Also the daily
 * Mercado Livre batch and the toys/books rule.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import sharp from "sharp";
import { decideImage, type ImageDeps, toBase64 } from "../src/images.ts";
import type { Segment } from "../src/jobs/cutout.ts";
import { createImageTools } from "../src/jobs/image-tools.ts";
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
/** Stands in for the cut-out model: `alpha` inside the 300×300 box, nothing outside. */
const boxMask = (alpha: (x: number, y: number) => number): Segment => async (_rgb, width, height) =>
  Uint8Array.from({ length: width * height }, (_, p) => {
    const [x, y] = [p % width, Math.floor(p / width)];
    return x >= 150 && x < 450 && y >= 150 && y < 450 ? alpha(x, y) : 0;
  });
const imageTools = createImageTools(boxMask(() => 255));
const isCard = async (bytes: Uint8Array) => (await pixel(bytes, 100, 540)).every((v) => v > 240);
const pixel = async (bytes: Uint8Array, x: number, y: number) => [...(await sharp(bytes).extract({ left: x, top: y, width: 1, height: 1 }).raw().toBuffer())];

const env = {
  IMAGE_MODEL: "cloudflare:@cf/black-forest-labs/flux-2-klein-4b,gemini:gemini-3.1-flash-lite-image",
  IMAGE_PAID_MONTHLY_USD: "5",
  CLOUDFLARE_ACCOUNT_ID: "acc",
  CLOUDFLARE_API_TOKEN: "cf-token",
  GEMINI_API_KEY: "g-key",
  GEMINI_IMAGE_API_KEY: "g-paid",
};
const product = {
  title: "Teclado Mecânico", imageUrl: "https://cdn.store/t.png", marketplace: "shopee",
  offer: { marketplace: "shopee", priceCents: 15000, originalPriceCents: 30000, discountPct: 50 },
};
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
    assert.deepEqual(await imageTools.analyze({ bytes: await picture("#ffffff"), mime: "image/png" }), { whiteBackground: true, whiteFrame: true, blank: false });
    assert.deepEqual(await imageTools.analyze({ bytes: await picture("#305080"), mime: "image/png" }), { whiteBackground: false, whiteFrame: false, blank: false });
    assert.equal((await imageTools.analyze({ bytes: await picture("#ffffff", "#ffffff"), mime: "image/png" })).blank, true);
  });
  it("sees the white behind a product cropped tight, but not white inside a photo", async () => {
    // Amazon's crops: the product touches every side, so most of the border isn't white.
    const cropped = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600"><rect width="600" height="600" fill="#fff"/><circle cx="300" cy="300" r="370" fill="#303030"/></svg>`;
    const inside = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600"><rect width="600" height="600" fill="#705030"/><rect x="200" y="200" width="200" height="200" fill="#fff"/></svg>`;
    const analyze = async (svg: string) => imageTools.analyze({ bytes: new Uint8Array(await sharp(Buffer.from(svg)).png().toBuffer()), mime: "image/png" });
    assert.deepEqual(await analyze(cropped), { whiteBackground: true, whiteFrame: false, blank: false });
    assert.equal((await analyze(inside)).whiteBackground, false);
  });
  it("cuts the product out onto the branded background, keeping its colour", async () => {
    const { image: out } = await imageTools.brand({ bytes: await picture("#ffffff"), mime: "image/png" });
    assert.equal(out.mime, "image/jpeg");
    const [r, g, b] = await pixel(out.bytes, 20, 20);
    assert.ok(b! > r! && r! < 90, `corner is the dark blue brand colour, got ${r},${g},${b}`);
    assert.ok((await pixel(out.bytes, 540, 540)).every((v) => Math.abs(v - 32) < 8), "product untouched");
    assert.equal((await imageTools.analyze(out)).whiteBackground, false);
  });
  it("keeps a white product whole, with no white left around it", async () => {
    const { image: out } = await imageTools.brand({ bytes: await picture("#ffffff", "#f8f8f8"), mime: "image/png" });
    for (const [x, y] of [[180, 230], [540, 540], [900, 950]] as const) assert.ok((await pixel(out.bytes, x, y)).every((v) => v > 235), `product at ${x},${y}`);
    assert.equal(await isCard(out.bytes), false);
  });
  it("uses the white card when the model fails or its mask looks wrong", async () => {
    const masks: Record<string, Segment> = {
      "no model": async () => Promise.reject(new Error("offline")),
      "nothing found": boxMask(() => 0),
      "half of a dark product missing": boxMask((x) => (x < 300 ? 255 : 0)),
      "blurry": boxMask((x) => (x < 300 ? 255 : 140)),
    };
    for (const [name, mask] of Object.entries(masks)) {
      const { image: out } = await createImageTools(mask).brand({ bytes: await picture("#ffffff"), mime: "image/png" });
      assert.ok(await isCard(out.bytes), name);
      assert.ok((await pixel(out.bytes, 20, 20))[2]! < 150, "brand colour around it");
    }
  });
  it("uses the white card when the front of a light product is missing", async () => {
    const frame = boxMask((x, y) => (x < 190 || x >= 410 || y < 190 ? 255 : 0));
    const photo = { bytes: await picture("#ffffff", "#e5e5e5"), mime: "image/png" };
    assert.ok(await isCard((await createImageTools(frame).brand(photo)).image.bytes));
    assert.equal(await isCard((await imageTools.brand(photo)).image.bytes), false, "the whole product is fine");
  });
  it("shows the offer, and makes the same picture without it", async () => {
    const photo = { bytes: await picture("#ffffff"), mime: "image/png" };
    const offer = { marketplace: "shopee", priceCents: 19990, originalPriceCents: 39980, discountPct: 50 };
    const { image, plain } = await imageTools.brand(photo, offer);
    const orange = async (bytes: Uint8Array, left: number, top: number, width: number, height: number) => {
      const raw = await sharp(bytes).extract({ left, top, width, height }).raw().toBuffer();
      let n = 0;
      for (let i = 0; i < raw.length; i += 3) if (raw[i]! > 220 && raw[i + 1]! > 130 && raw[i + 1]! < 200 && raw[i + 2]! < 90) n++;
      return n / (width * height);
    };
    const price = [80, 880, 500, 100] as const;
    const tag = [800, 70, 220, 90] as const;
    assert.ok((await orange(image.bytes, ...price)) > 0.1, "price");
    assert.ok((await orange(image.bytes, ...tag)) > 0.3, "discount tag");
    assert.equal(await orange(plain!.bytes, ...price), 0, "no price");
    assert.equal(await orange(plain!.bytes, ...tag), 0, "no tag");
    const full = await imageTools.brand(photo, { ...offer, originalPriceCents: null, discountPct: 0 });
    assert.equal(await orange(full.image.bytes, ...tag), 0, "no discount, no tag");
    assert.equal((await imageTools.brand(photo)).plain, undefined);
  });
  it("puts the offer below an AI scene, never over it", async () => {
    const offer = { marketplace: "mercadolivre", priceCents: 1299990, originalPriceCents: 1599990, discountPct: 19 };
    const scene = { bytes: await picture("#704020", "#101010"), mime: "image/png" };
    const { image, plain } = await imageTools.frame(scene, offer);
    const untouched = await sharp(scene.bytes).resize(1080, 1080).removeAlpha().raw().toBuffer();
    for (const { bytes } of [image, plain!]) {
      const { width, height } = await sharp(bytes).metadata();
      assert.ok(width === 1080 && height! > 1080, `${width}x${height}`);
      const shown = await sharp(bytes).extract({ left: 0, top: 0, width: 1080, height: 1072 }).raw().toBuffer();
      let off = 0;
      for (let i = 0; i < shown.length; i++) if (Math.abs(shown[i]! - untouched[i]!) > 40) off++;
      assert.ok(off / shown.length < 0.001, "the scene is whole");
    }
    assert.notDeepEqual(image.bytes, plain!.bytes);
  });
  it("doesn't cut a photo that isn't on white", async () => {
    const never: Segment = async () => assert.fail("the model was asked");
    assert.ok((await createImageTools(never).brand({ bytes: await picture("#305080"), mime: "image/png" })).image.bytes.length);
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
    assert.equal(decision.kind === "generated" && decision.priced?.priceCents, 15000, "logo and price added");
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
