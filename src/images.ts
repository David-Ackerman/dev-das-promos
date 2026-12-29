import * as cloudflare from "./ai/images/cloudflare.ts";
import * as gemini from "./ai/images/gemini.ts";
import * as openrouter from "./ai/images/openrouter.ts";
import { scenePrompt } from "./ai/prompts/scene.ts";
import { PHOTO_CHECK, runTask } from "./ai/tasks.ts";
import type { PhotoCheck } from "./ai/text.ts";
import type { AiConfig, ImageConfig } from "./config.ts";
import { bestImageUrl } from "./publishers/x.ts";
import type { UploadedImage } from "./telegram.ts";
import type { Marketplace } from "./types.ts";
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

export { fromBase64, toBase64 } from "./ai/base64.ts";
export { parsePhotoCheck, type PhotoCheck } from "./ai/text.ts";
export { scenePrompt };

export type ImageDecision =
  | { kind: "store"; note?: string }
  | {
      kind: "generated";
      image: UploadedImage;
      note: string;
      model: string;
      /** When `image` shows a price: that price, and the same picture without it. */
      priced?: { plain: UploadedImage; priceCents: number };
    }
  /** No photo, or a blank one: the search skips the product. */
  | { kind: "unusable"; note: string };

/** What the branded picture says about the deal. */
export interface Offer {
  marketplace: Marketplace;
  priceCents: number;
  originalPriceCents?: number | null;
  discountPct: number;
}

/** How the note of a post whose picture is an AI scene starts (posts.image_note). */
export const AI_SCENE_NOTE = "🖼️ imagem de IA";

/** `plain` is the same picture without the price, made when `image` has one. */
export interface Branded {
  image: UploadedImage;
  plain?: UploadedImage;
}

export interface ImageAttempt {
  model: string;
  /** rejected = it answered, but blank or on white; budget = not tried, the month's money was used up. */
  outcome: "ok" | "error" | "rejected" | "budget";
  ms: number;
  error?: string;
}

export type ImageFallback = "failed" | "daily_limit" | "budget" | "no_model";

/** What happened to one photo, for /admin's health tab (`image_runs`). */
export interface ImageReport {
  /** kept = the photo had a problem and stayed; skipped = no usable photo; error = the picture never reached the post. */
  outcome: "store" | "ai" | "branded" | "kept" | "skipped" | "error";
  problem?: "white" | "text" | "forced";
  /** Why there was no AI scene. */
  fallback?: ImageFallback;
  detail?: string;
  /** The photo check didn't answer, so the pixels decided. */
  checkError?: string;
  attempts: ImageAttempt[];
}

/** Pixel work (src/jobs/image-tools.ts). Passed in by the jobs: it needs a native library. */
export interface ImageTools {
  /** whiteFrame: white all around. An AI scene may have a bright window, but not that. */
  analyze(photo: UploadedImage): Promise<{ whiteBackground: boolean; whiteFrame?: boolean; blank: boolean }>;
  /** The product in the channel's own picture, with the offer's price when given. */
  brand(photo: UploadedImage, offer?: Offer): Promise<Branded>;
  /** An AI scene, untouched, with the logo and the offer in a strip below it. */
  frame(scene: UploadedImage, offer?: Offer): Promise<Branded>;
  shrink(photo: UploadedImage, max: number): Promise<UploadedImage>;
}

const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"];
const MAX_BYTES = 7 * 1024 * 1024;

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

/** Asks a vision model (the next one when it doesn't answer) what the photo looks like. Throws when none can tell. */
export async function checkPhoto(ai: AiConfig, models: string[], photo: UploadedImage, title: string): Promise<PhotoCheck> {
  const result = await runTask(ai, PHOTO_CHECK, { photo, title }, { where: "jobs", models });
  if (!result.ok) throw new Error(result.error);
  return result.out;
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
      if (!tools) throw new Error("only runs in the GitHub jobs");
      return await cloudflare.generate(cfg, name, await tools.shrink(photo, 511), prompt);
    }
    if (provider === "gemini") {
      const key = cfg.geminiKey ?? ai.providers.gemini?.apiKey;
      if (!key) throw new Error("GEMINI_API_KEY is not set");
      return await gemini.generate(key, name, photo, prompt);
    }
    if (provider === "openrouter") {
      const p = ai.providers.openrouter;
      if (!p?.apiKey) throw new Error("OPENROUTER_API_KEY is not set");
      return await openrouter.generate(p.baseUrl, p.apiKey, name, photo, prompt);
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
  /** Told what happened, once per decision (never in a dry run). Its failure changes nothing. */
  report?: (report: ImageReport) => void | Promise<void>;
  log?: (msg: string) => void;
}

/** What a decision notes down for its ImageReport on the way. */
type Trace = Omit<ImageReport, "outcome">;

/** The AI part: every model in order, within the daily limit and the monthly money. */
async function aiScene(
  ai: AiConfig,
  cfg: ImageConfig,
  photo: UploadedImage,
  title: string,
  scene: string,
  deps: ImageDeps,
  trace: Trace,
): Promise<{ image: UploadedImage; model: string } | { why: string }> {
  const log = deps.log ?? (() => {});
  const models = imageModels(cfg);
  if (!models.length) {
    trace.fallback = "no_model";
    return { why: "sem modelo de imagem" };
  }
  if ((await deps.generatedToday()) >= cfg.dailyLimit) {
    trace.fallback = "daily_limit";
    return { why: `limite de ${cfg.dailyLimit} imagens de IA por dia atingido` };
  }
  let why = "";
  for (const model of models) {
    const cost = imageCost(cfg, model);
    if (cost > 0 && ((await deps.paidThisMonth?.()) ?? 0) + cost > cfg.paidMonthlyUsd + 1e-9) {
      why = `orçamento de US$ ${cfg.paidMonthlyUsd} por mês para imagens pagas atingido`;
      trace.attempts.push({ model, outcome: "budget", ms: 0 });
      continue;
    }
    const startedAt = Date.now();
    let answered = false;
    try {
      const image = await generateScene(ai, cfg, model, photo, title, scene, deps.tools);
      await deps.record?.(model, cost); // billed even if we turn the picture down
      answered = true;
      const result = await deps.tools?.analyze(image).catch(() => undefined);
      if (result && (result.blank || (result.whiteFrame ?? result.whiteBackground))) throw new Error(`${model}: the picture came out blank or on white`);
      trace.attempts.push({ model, outcome: "ok", ms: Date.now() - startedAt });
      return { image, model };
    } catch (error) {
      trace.attempts.push({ model, outcome: answered ? "rejected" : "error", ms: Date.now() - startedAt, error: errorMessage(error) });
      log(`scene generation failed: ${errorMessage(error)}`);
      why = `a IA de imagem falhou: ${truncate(errorMessage(error), 120)}`;
    }
  }
  trace.fallback = trace.attempts.every((a) => a.outcome === "budget") ? "budget" : "failed";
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
  product: { title: string; imageUrl?: string | null; marketplace: string; offer?: Offer },
  deps: ImageDeps,
  opts: { force?: boolean; dryRun?: boolean } = {},
): Promise<ImageDecision> {
  const trace: Trace = { attempts: [] };
  const decision = await decide(ai, cfg, product, deps, opts, trace);
  if (deps.report && !opts.dryRun) {
    try {
      await deps.report(reportOf(decision, trace));
    } catch (error) {
      deps.log?.(`image report not saved: ${errorMessage(error)}`);
    }
  }
  return decision;
}

function reportOf(decision: ImageDecision, trace: Trace): ImageReport {
  if (decision.kind === "unusable") return { ...trace, outcome: "skipped", detail: decision.note };
  if (decision.kind === "store") {
    return decision.note ? { ...trace, outcome: "kept", detail: trace.detail ?? decision.note } : { ...trace, outcome: "store" };
  }
  return { ...trace, outcome: decision.model === "branded" ? "branded" : "ai" };
}

async function decide(
  ai: AiConfig,
  cfg: ImageConfig,
  product: { title: string; imageUrl?: string | null; marketplace: string; offer?: Offer },
  deps: ImageDeps,
  opts: { force?: boolean; dryRun?: boolean },
  trace: Trace,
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
  const checkTask = ai.tasks?.["photo-check"];
  const checkModels = cfg.checkModels.length ? cfg.checkModels : (checkTask?.models ?? []);
  if (checkModels.length && !checkTask?.off) {
    check = await checkPhoto(ai, checkModels, photo, product.title).catch((error) => {
      log(`photo check failed: ${errorMessage(error)}`);
      trace.checkError = errorMessage(error);
      return undefined;
    });
  }
  // The pixels don't time out; without them or the check, Amazon's main photo is always on white.
  const white = Boolean(pixels?.whiteBackground || (check?.whiteBackground ?? (!pixels && product.marketplace === "amazon")));
  const text = check?.tooMuchText ?? false;
  if (!opts.force && !white && !text) return { kind: "store" };

  const problem = opts.force ? "nova imagem" : text ? "foto da loja com muito texto" : "foto da loja com fundo branco";
  if (opts.dryRun) return { kind: "store", note: `${problem}: geraria uma cena (${check?.scene || "cena padrão"})` };
  trace.problem = opts.force ? "forced" : text ? "text" : "white";
  const made = await aiScene(ai, cfg, photo, product.title, check?.scene ?? "", deps, trace);
  const withPrice = ({ image, plain }: Branded) => ({ image, priced: plain && product.offer ? { plain, priceCents: product.offer.priceCents } : undefined });
  if ("image" in made) {
    const framed = await tools?.frame(made.image, product.offer).catch((error) => {
      log(`logo and price not added to the scene: ${errorMessage(error)}`);
      trace.detail = `cena sem logo e preço: ${errorMessage(error)}`;
      return undefined;
    });
    return { kind: "generated", ...withPrice(framed ?? { image: made.image }), model: made.model, note: `${AI_SCENE_NOTE} (${problem})` };
  }
  trace.detail = made.why;
  // The free fallback: only for white backgrounds (or on request); it wouldn't remove text.
  if (tools && (white || opts.force)) {
    try {
      return { kind: "generated", ...withPrice(await tools.brand(photo, product.offer)), model: "branded", note: `🖼️ fundo da marca (${problem}; ${made.why})` };
    } catch (error) {
      log(`branded background failed: ${errorMessage(error)}`);
      trace.detail = `o fundo da marca falhou: ${errorMessage(error)}; ${made.why}`;
    }
  }
  return { kind: "store", note: `${problem}; ${made.why}` };
}
