import { resolveModel } from "./ai.ts";
import type { AiConfig, ImageConfig } from "./config.ts";
import { bestImageUrl } from "./publishers/x.ts";
import type { UploadedImage } from "./telegram.ts";
import { errorMessage, truncate } from "./util.ts";

/**
 * Product photos for the posts.
 *
 * Store photos with a plain white background (every Amazon main photo) look
 * flat in a feed, and some Shopee photos are covered in text/banners. For
 * those, an image model puts the SAME product in a real scene where it's used
 * (kitchen, desk, gamer setup…), filling the frame. Runs in GitHub Actions
 * (collect, and the 🖼️ button's workflow): fetch only, no native image libs.
 *
 * 1. a vision model looks at the photo (free: Gemini's free tier) → white
 *    background? lots of text? which scene fits?
 * 2. if needed, the IMAGE_MODEL list is tried in order: Cloudflare Workers AI
 *    (free daily allowance), then Gemini (paid, capped by IMAGE_PAID_MONTHLY_USD);
 * 3. if none of them delivers, the jobs' ImageTools put the real product on the
 *    channel's branded background. A white background never goes out.
 */

export interface PhotoCheck {
  whiteBackground: boolean;
  tooMuchText: boolean;
  /** Where the product is used, in English, e.g. "modern kitchen countertop". */
  scene: string;
}

export type ImageDecision =
  | { kind: "store"; note?: string }
  | { kind: "generated"; image: UploadedImage; note: string; model: string }
  /** No photo, or a blank one: the search skips the product. */
  | { kind: "unusable"; note: string };

/** Pixel work (src/jobs/image-tools.ts). Passed in by the jobs: it needs a native library. */
export interface ImageTools {
  analyze(photo: UploadedImage): Promise<{ whiteBackground: boolean; blank: boolean }>;
  /** The product on the channel's own background. */
  brand(photo: UploadedImage): Promise<UploadedImage>;
  shrink(photo: UploadedImage, max: number): Promise<UploadedImage>;
}

const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"];
const MAX_BYTES = 7 * 1024 * 1024;

export function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** The store photo, biggest variant first. */
export async function downloadPhoto(url: string): Promise<UploadedImage | undefined> {
  const tries = [...new Set([bestImageUrl(url), url])];
  for (const u of tries) {
    const res = await fetch(u, { signal: AbortSignal.timeout(15_000) }).catch(() => undefined);
    const mime = res?.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
    if (!res?.ok || !IMAGE_TYPES.includes(mime)) continue;
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length > 2_000 && bytes.length <= MAX_BYTES) return { bytes, mime };
  }
  return undefined;
}

const CHECK_PROMPT = `You review the product photo of an online deal before it is posted.
Answer ONLY with JSON: {"white_background": boolean, "too_much_text": boolean, "scene": string}
- "white_background": true if the product sits on a plain white / very light solid studio background (typical marketplace photo).
- "too_much_text": true if big text, banners, badges, prices, stickers or an infographic/collage cover a noticeable part of the image (a small brand logo on the product itself does not count).
- "scene": a short English description of the realistic place where this product is typically used, e.g. "modern kitchen countertop", "home office desk", "gamer desk setup with RGB lights", "living room sofa", "bathroom sink", "city street".`;

export function parsePhotoCheck(raw: string): PhotoCheck {
  const json = raw.replace(/<think>[\s\S]*?<\/think>/gi, "").match(/\{[\s\S]*\}/)?.[0];
  if (!json) throw new Error("vision model did not return JSON");
  const obj = JSON.parse(json) as Record<string, unknown>;
  const yes = (v: unknown) => v === true || v === "true";
  const scene = typeof obj.scene === "string" ? obj.scene.trim() : "";
  return {
    whiteBackground: yes(obj.white_background),
    tooMuchText: yes(obj.too_much_text),
    scene: truncate(scene.replace(/["\n]/g, " "), 120),
  };
}

/** Asks a vision model (OpenAI-compatible chat with an image) what the photo looks like. */
export async function checkPhoto(ai: AiConfig, model: string, photo: UploadedImage, title: string): Promise<PhotoCheck> {
  const entry = resolveModel(ai, model);
  if (!entry.apiKey) throw new Error(`no API key for ${model}`);
  const res = await fetch(`${entry.baseUrl}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${entry.apiKey}` },
    body: JSON.stringify({
      model: entry.model,
      temperature: 0,
      max_tokens: 800,
      messages: [
        { role: "system", content: CHECK_PROMPT },
        {
          role: "user",
          content: [
            { type: "text", text: `Product: ${title}` },
            { type: "image_url", image_url: { url: `data:${photo.mime};base64,${toBase64(photo.bytes)}` } },
          ],
        },
      ],
    }),
    signal: AbortSignal.timeout(45_000),
  });
  const body = (await res.json().catch(() => ({}))) as {
    choices?: { message?: { content?: string | { text?: string }[] } }[];
    error?: { message?: string };
  };
  if (!res.ok) throw new Error(`${model}: HTTP ${res.status} ${body.error?.message ?? ""}`.trim());
  const content = body.choices?.[0]?.message?.content;
  return parsePhotoCheck(Array.isArray(content) ? content.map((p) => p.text ?? "").join("") : (content ?? ""));
}

export function scenePrompt(title: string, scene: string): string {
  return [
    `Product: ${title}.`,
    "Create a photorealistic lifestyle product photo using the EXACT product from the attached image:",
    "keep its shape, colors, materials, logo and every detail identical; do not redesign, recolor or replace it.",
    `Place it naturally in this setting: ${scene || "the realistic place where this product is typically used"}.`,
    "The scene must fill the whole frame edge to edge (no white or plain studio background, no borders).",
    "The product is the clear hero: large, in focus, centered or on the rule of thirds, realistic scale.",
    "Soft natural light, shallow depth of field, high-end advertising look, square 1:1.",
    "Remove any text, banners, badges, prices, stickers or watermarks from the original photo.",
    "Do NOT add any text, letters, numbers, logos or people's faces.",
  ].join(" ");
}

interface InlineData {
  mimeType?: string;
  mime_type?: string;
  data?: string;
}

/** Google's Gemini API (generateContent with an image in and an image out). Needs GEMINI_API_KEY with billing. */
async function geminiImage(apiKey: string, model: string, photo: UploadedImage, prompt: string): Promise<UploadedImage> {
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: prompt }, { inline_data: { mime_type: photo.mime, data: toBase64(photo.bytes) } }] }],
      generationConfig: { responseModalities: ["IMAGE", "TEXT"], imageConfig: { aspectRatio: "1:1" } },
    }),
    signal: AbortSignal.timeout(120_000),
  });
  const body = (await res.json().catch(() => ({}))) as {
    candidates?: { content?: { parts?: { inlineData?: InlineData; inline_data?: InlineData; text?: string }[] }; finishReason?: string }[];
    promptFeedback?: { blockReason?: string };
    error?: { message?: string };
  };
  if (!res.ok) throw new Error(`HTTP ${res.status} ${body.error?.message ?? ""}`.trim());
  const parts = body.candidates?.[0]?.content?.parts ?? [];
  const data = parts.map((p) => p.inlineData ?? p.inline_data).find((d) => d?.data);
  if (!data?.data) {
    const why = body.promptFeedback?.blockReason ?? body.candidates?.[0]?.finishReason ?? parts.find((p) => p.text)?.text ?? "no image";
    throw new Error(`no image in reply (${truncate(String(why), 80)})`);
  }
  return { bytes: fromBase64(data.data), mime: data.mimeType ?? data.mime_type ?? "image/png" };
}

/** OpenRouter image models (chat completions with modalities ["image","text"]). */
async function openRouterImage(baseUrl: string, apiKey: string, model: string, photo: UploadedImage, prompt: string): Promise<UploadedImage> {
  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}`, "X-Title": "das-promos" },
    body: JSON.stringify({
      model,
      modalities: ["image", "text"],
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: prompt },
            { type: "image_url", image_url: { url: `data:${photo.mime};base64,${toBase64(photo.bytes)}` } },
          ],
        },
      ],
    }),
    signal: AbortSignal.timeout(120_000),
  });
  const body = (await res.json().catch(() => ({}))) as {
    choices?: { message?: { images?: { image_url?: { url?: string } }[] } }[];
    error?: { message?: string };
  };
  if (!res.ok) throw new Error(`HTTP ${res.status} ${body.error?.message ?? ""}`.trim());
  const url = body.choices?.[0]?.message?.images?.[0]?.image_url?.url ?? "";
  const m = url.match(/^data:([^;]+);base64,(.+)$/);
  if (!m) throw new Error("no image in reply");
  return { bytes: fromBase64(m[2] as string), mime: m[1] as string };
}

/** Cloudflare Workers AI, FLUX.2: the reference photo goes in as multipart (under 512x512). */
async function cloudflareImage(cf: { accountId: string; token: string }, model: string, photo: UploadedImage, prompt: string): Promise<UploadedImage> {
  const form = new FormData();
  form.append("prompt", prompt);
  form.append("input_image_0", new Blob([photo.bytes as Uint8Array<ArrayBuffer>], { type: photo.mime }), "product.jpg");
  form.append("width", "1024");
  form.append("height", "1024");
  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${cf.accountId}/ai/run/${model}`, {
    method: "POST",
    headers: { authorization: `Bearer ${cf.token}` },
    body: form,
    signal: AbortSignal.timeout(120_000),
  });
  const body = (await res.json().catch(() => ({}))) as { result?: { image?: string }; image?: string; errors?: { message?: string }[] };
  const data = body.result?.image ?? body.image;
  if (!res.ok || !data) throw new Error(`HTTP ${res.status} ${body.errors?.[0]?.message ?? "no image"}`.trim());
  const bytes = fromBase64(data);
  return { bytes, mime: bytes[0] === 0x89 ? "image/png" : "image/jpeg" };
}

/** Money one image of this model costs: Cloudflare's daily allowance and ":free" models cost nothing. */
export function imageCost(cfg: ImageConfig, model: string): number {
  return model.startsWith("cloudflare:") || model.endsWith(":free") ? 0 : cfg.paidCostUsd;
}

export function imageModels(cfg: ImageConfig): string[] {
  return (cfg.model ?? "").split(",").map((m) => m.trim()).filter(Boolean);
}

/** Puts the product in its scene with one model: "cloudflare:", "gemini:" or "openrouter:<model>". */
export async function generateScene(ai: AiConfig, cfg: ImageConfig, model: string, photo: UploadedImage, title: string, scene: string, tools?: ImageTools): Promise<UploadedImage> {
  const at = model.indexOf(":");
  const provider = at > 0 ? model.slice(0, at).toLowerCase() : "";
  const name = model.slice(at + 1);
  const prompt = scenePrompt(title, scene);
  try {
    if (provider === "cloudflare") {
      if (!cfg.cloudflare) throw new Error("CLOUDFLARE_ACCOUNT_ID / CLOUDFLARE_AI_TOKEN are not set");
      if (!tools) throw new Error("only runs in the GitHub jobs");
      return await cloudflareImage(cfg.cloudflare, name, await tools.shrink(photo, 511), prompt);
    }
    if (provider === "gemini") {
      const key = cfg.geminiKey ?? ai.providers.gemini?.apiKey;
      if (!key) throw new Error("GEMINI_API_KEY is not set");
      return await geminiImage(key, name, photo, prompt);
    }
    if (provider === "openrouter") {
      const p = ai.providers.openrouter;
      if (!p?.apiKey) throw new Error("OPENROUTER_API_KEY is not set");
      return await openRouterImage(p.baseUrl, p.apiKey, name, photo, prompt);
    }
    throw new Error('IMAGE_MODEL entries start with "cloudflare:", "gemini:" or "openrouter:"');
  } catch (error) {
    throw new Error(`${model}: ${errorMessage(error)}`);
  }
}

export interface ImageDeps {
  /** AI images already made today (for IMAGE_DAILY_LIMIT). */
  generatedToday: () => Promise<number>;
  /** Spent on paid image models this month (for IMAGE_PAID_MONTHLY_USD). */
  paidThisMonth?: () => Promise<number>;
  /** Remembers an image a model made (and its cost). */
  record?: (model: string, costUsd: number) => Promise<void>;
  tools?: ImageTools;
  log?: (msg: string) => void;
}

/** The AI part: every model in order, within the daily limit and the monthly money. */
async function aiScene(
  ai: AiConfig,
  cfg: ImageConfig,
  photo: UploadedImage,
  title: string,
  scene: string,
  deps: ImageDeps,
): Promise<{ image: UploadedImage; model: string } | { why: string }> {
  const log = deps.log ?? (() => {});
  const models = imageModels(cfg);
  if (!models.length) return { why: "sem modelo de imagem" };
  if ((await deps.generatedToday()) >= cfg.dailyLimit) return { why: `limite de ${cfg.dailyLimit} imagens de IA por dia atingido` };
  let why = "";
  for (const model of models) {
    const cost = imageCost(cfg, model);
    if (cost > 0 && ((await deps.paidThisMonth?.()) ?? 0) + cost > cfg.paidMonthlyUsd + 1e-9) {
      why = `orçamento de US$ ${cfg.paidMonthlyUsd} por mês para imagens pagas atingido`;
      continue;
    }
    try {
      const image = await generateScene(ai, cfg, model, photo, title, scene, deps.tools);
      await deps.record?.(model, cost); // billed even if we turn the picture down
      const result = await deps.tools?.analyze(image).catch(() => undefined);
      if (result && (result.blank || result.whiteBackground)) throw new Error(`${model}: the picture came out blank or on white`);
      return { image, model };
    } catch (error) {
      log(`scene generation failed: ${errorMessage(error)}`);
      why = `a IA de imagem falhou: ${truncate(errorMessage(error), 120)}`;
    }
  }
  return { why };
}

/**
 * Decides the post's photo. `force` (the 🖼️ button) skips the check and
 * always makes a new picture. Never throws: on any problem the store photo
 * stays (or, with ImageTools, gets the branded background), with a note.
 */
export async function decideImage(
  ai: AiConfig,
  cfg: ImageConfig,
  product: { title: string; imageUrl?: string | null; marketplace: string },
  deps: ImageDeps,
  opts: { force?: boolean; dryRun?: boolean } = {},
): Promise<ImageDecision> {
  const log = deps.log ?? (() => {});
  const { tools } = deps;
  if (!product.imageUrl) return tools ? { kind: "unusable", note: "sem foto" } : { kind: "store" };
  // Without an image model or tools there's nothing to do about a bad photo, so don't even look.
  if (!imageModels(cfg).length && !tools) return { kind: "store" };
  const photo = await downloadPhoto(product.imageUrl);
  const note = "não consegui baixar a foto da loja";
  if (!photo) return tools ? { kind: "unusable", note } : { kind: "store", note };
  const pixels = await tools?.analyze(photo).catch(() => undefined);
  if (pixels?.blank) return { kind: "unusable", note: "a foto da loja está em branco" };

  let check: PhotoCheck | undefined;
  if (cfg.checkModel) {
    check = await checkPhoto(ai, cfg.checkModel, photo, product.title).catch((error) => {
      log(`photo check failed: ${errorMessage(error)}`);
      return undefined;
    });
  }
  // The pixels don't time out; without them or the check, Amazon's main photo is always on white.
  const white = Boolean(pixels?.whiteBackground || (check?.whiteBackground ?? (!pixels && product.marketplace === "amazon")));
  const text = check?.tooMuchText ?? false;
  if (!opts.force && !white && !text) return { kind: "store" };

  const problem = opts.force ? "nova imagem" : text ? "foto da loja com muito texto" : "foto da loja com fundo branco";
  if (opts.dryRun) return { kind: "store", note: `${problem}: geraria uma cena (${check?.scene || "cena padrão"})` };
  const made = await aiScene(ai, cfg, photo, product.title, check?.scene ?? "", deps);
  if ("image" in made) return { kind: "generated", image: made.image, model: made.model, note: `🖼️ imagem de IA (${problem})` };
  // The free fallback: only for white backgrounds (or on request); it wouldn't remove text.
  if (tools && (white || opts.force)) {
    try {
      return { kind: "generated", image: await tools.brand(photo), model: "branded", note: `🖼️ fundo da marca (${problem}; ${made.why})` };
    } catch (error) {
      log(`branded background failed: ${errorMessage(error)}`);
    }
  }
  return { kind: "store", note: `${problem}; ${made.why}` };
}
