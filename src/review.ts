import { generateCaption, type Caption, type CaptionOptions } from "./ai.ts";
import { NICHE, type NicheVerdict, REVIEW, type Review, runTask } from "./ai/tasks.ts";
import type { Config } from "./config.ts";
import type { Candidate } from "./types.ts";

/**
 * A second AI that checks the first one's work:
 * - reviewCaption: is the call line natural, right for this product and price?
 * - writeReviewedCaption: write → review → (rewrite with the reason → review) →
 *   if still bad, the admin is asked (the post waits up to 1 h, then goes without a line).
 * - nicheFit: which found products fit the channel's audience, and their theme,
 *   so a run doesn't fill up with one theme (four coffee things) or off-topic items.
 * When no model answers, nothing is blocked: the caption passes, every product fits.
 */

export { lastJsonObject } from "./ai/text.ts";

/** The post waits for the admin's line (ai_model of the post). */
export const NEEDS_ADMIN = "needs-admin";
/** The admin didn't write one in time: the post goes with the name and price only. */
export const NO_CAPTION = "no-caption";
/** How long the admin has to write the line. */
export const ADMIN_CAPTION_MINUTES = 60;

/** undefined = no model answered, or the review is off (the caption is let through). */
export async function reviewCaption(cfg: Config["ai"], c: Candidate, caption: string): Promise<Review | undefined> {
  const result = await runTask(cfg, REVIEW, { candidate: c, caption }, { where: "jobs" });
  if (!result.ok && !result.skipped) console.warn(`review: ${result.error}`);
  return result.ok ? result.out : undefined;
}

export interface ReviewedCaption {
  caption: Caption;
  /** Both tries were turned down: why the last one was. The admin is asked. */
  needsAdmin?: string;
}

/** write → review → rewrite with the reviewer's reason → review. Templates (no model answered) aren't reviewed. */
export async function writeReviewedCaption(
  cfg: Config["ai"],
  c: Candidate,
  opts: CaptionOptions = {},
  deps: { generate?: typeof generateCaption; review?: typeof reviewCaption } = {},
): Promise<ReviewedCaption> {
  const generate = deps.generate ?? generateCaption;
  const review = deps.review ?? reviewCaption;
  const first = await generate(cfg, c, undefined, opts);
  if (first.model === "template") return { caption: first };
  const r1 = await review(cfg, c, first.caption);
  if (!r1 || r1.ok) return { caption: first };
  const second = await generate(cfg, c, first.caption, { ...opts, feedback: { text: first.caption, reason: r1.reason } });
  if (second.model === "template") return { caption: first, needsAdmin: r1.reason };
  const r2 = await review(cfg, c, second.caption);
  if (!r2 || r2.ok) return { caption: second };
  return { caption: second, needsAdmin: r2.reason };
}

/**
 * One request for the whole shortlist. Returns a verdict per item (same order),
 * or undefined when there's no niche set, the task is off or no model answered.
 */
export async function nicheFit(cfg: Config["ai"], items: Candidate[]): Promise<NicheVerdict[] | undefined> {
  if (!cfg.niche || !items.length) return undefined;
  const result = await runTask(cfg, NICHE, items, { where: "jobs" });
  if (!result.ok && !result.skipped) console.warn(`niche: ${result.error}`);
  return result.ok ? items.map((_, i) => result.out.get(i + 1) ?? { ok: true, theme: "" }) : undefined;
}
