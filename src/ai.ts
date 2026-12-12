import { CAPTION, COUPON, runTask } from "./ai/tasks.ts";
import { type Caption, templateCaption } from "./ai/text.ts";
import type { Config } from "./config.ts";
import type { Candidate, PostRow } from "./types.ts";

/**
 * Captions for the rest of the app. The prompts are in src/ai/prompts/, models and
 * parameters in src/ai/tasks.ts (changed per task with AI_TASKS), reply parsing in src/ai/text.ts.
 */
export { resolveModel } from "./ai/client.ts";
export * from "./ai/text.ts";

export interface CaptionOptions {
  /** "jobs" (GitHub Actions) has time to wait for busy models; "worker" is cut off ~30s after answering Telegram. */
  where?: "worker" | "jobs";
  /** At most this long for this caption, across all models and retries. */
  budgetMs?: number;
  /** The channel's latest captions: the new one must not repeat their idea or words. */
  recent?: string[];
  /** A previous line the reviewer turned down, and why: the new one must fix that. */
  feedback?: { text: string; reason: string };
  /** The post the caption is for, when it already exists (only for the measurements). */
  postId?: number;
}

/** GitHub Actions has no 30s limit: the search gives every model time and busy ones extra rounds. */
export const SEARCH_CAPTION: CaptionOptions = { where: "jobs" };

/**
 * The call line of a deal or a coupon. If no model answers, a template line is used
 * and `error` lists what each model said (nothing when no AI is set up at all).
 */
export async function generateCaption(
  cfg: Config["ai"],
  candidate: Candidate,
  avoid?: string,
  opts: CaptionOptions = {},
): Promise<Caption> {
  const { recent, feedback, where = "worker", budgetMs, postId } = opts;
  const result = await runTask(cfg, candidate.coupon ? COUPON : CAPTION, { candidate, recent, feedback }, { where, budgetMs, postId });
  if (result.ok) return { ...result.out, model: result.model, promptVersion: result.promptVersion };
  const template = templateCaption(candidate, Date.now(), avoid);
  if (result.skipped) return template;
  console.warn(`AI caption failed, using template: ${result.error}`);
  return { ...template, error: result.error };
}

/** What the AI needs to know about an existing post (regenerate, healing template texts). */
export function candidateFromPost(
  post: Pick<PostRow, "marketplace" | "title" | "product_url" | "price_cents" | "original_price_cents" | "discount_pct"> &
    Partial<Pick<PostRow, "kind" | "coupon">>,
): Candidate {
  return {
    ...(post.kind === "coupon" && post.coupon ? { coupon: post.coupon } : {}),
    marketplace: post.marketplace,
    externalId: "",
    title: post.title,
    productUrl: post.product_url,
    priceCents: post.price_cents,
    originalPriceCents: post.original_price_cents ?? undefined,
    discountPct: post.discount_pct,
  };
}
