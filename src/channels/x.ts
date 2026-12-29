import type { Config } from "../config.ts";
import { renderInput } from "../preview.ts";
import { categoryOf } from "../categories.ts";
import { postTweet, readTweetPoll, uploadProductImage } from "../publishers/x.ts";
import { renderX } from "../render.ts";
import { activePollWinner, minutesSinceXPost, recordXUsage, type XUsage, xUsage } from "../repo.ts";
import { inHours } from "../schedule.ts";
import type { PostRow } from "../types.ts";
import { errorMessage, hasAnyWord, sleep } from "../util.ts";
import type { ChannelAdapter, SendContext, Sent } from "./types.ts";

export interface XPlan {
  post: boolean;
  /** Also reply with the link (the expensive kind of post). */
  reply: boolean;
  reason?: string;
}

function daysInMonthBrasilia(now = new Date()): number {
  const local = new Date(now.getTime() - 3 * 60 * 60 * 1000);
  return new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth() + 1, 0)).getUTCDate();
}

/** Does `cost` fit today's share (budget ÷ days in the month) and what's left of the month? */
export function fitsXBudget(cfg: Config, usage: XUsage, cost: number, now = new Date()): boolean {
  const daily = cfg.x.monthlyBudgetUsd / daysInMonthBrasilia(now);
  return usage.spentMonthUsd + cost <= cfg.x.monthlyBudgetUsd + 1e-9 && usage.spentTodayUsd + cost <= daily + 1e-9;
}

/**
 * X_MODE=thread rules, so X stays inside X_MONTHLY_BUDGET_USD:
 * - at most X_DAILY_POSTS posts a day;
 * - each store's first deal of the day gets a slot; extra slots go to Amazon /
 *   Mercado Livre, and to Shopee only for niche hardware (X_SHOPEE_EXTRA_WORDS) or the
 *   category X's weekly poll picked (`favored`, src/polls.ts; soft: no slot is held for it);
 * - spending is capped per day (budget ÷ days in the month) and per month; every
 *   post carries its link reply ($0.20), so one that doesn't fit stays off X.
 */
export function planXPost(cfg: Config, post: PostRow, usage: XUsage, now = new Date(), favored?: string): XPlan {
  const x = cfg.x;
  if (usage.postsToday >= x.dailyPosts) return { post: false, reply: false, reason: `limite de ${x.dailyPosts} posts por dia` };
  const firstOfStore = !usage.byStoreToday[post.marketplace];
  const isFavored = !!favored && categoryOf(post.title)?.slug === favored;
  if (!firstOfStore && post.marketplace === "shopee" && !isFavored && !hasAnyWord(post.title, x.shopeeExtraWords)) {
    return { post: false, reply: false, reason: "já teve Shopee hoje e este não é hardware do nicho" };
  }
  if (!fitsXBudget(cfg, usage, x.postCostUsd + x.linkPostCostUsd, now)) return { post: false, reply: false, reason: "orçamento do X para hoje/mês" };
  return { post: true, reply: true };
}

/** X_MODE=thread: a post without link (cheaper and shown to more people), with the product photo, plus a reply with the link. */
async function sendThread({ cfg, db, log }: SendContext, post: PostRow, text: string, link: string): Promise<Sent> {
  const creds = cfg.x.credentials!;
  // A missing or broken photo never blocks the post.
  const mediaId = await uploadProductImage(creds, post.image_url).catch((e) => {
    log(`X image for #${post.id}: ${errorMessage(e)}`);
    return undefined;
  });
  const id = await postTweet(creds, text, mediaId ? { mediaIds: [mediaId] } : {});
  await recordXUsage(db, post.id, "post", cfg.x.postCostUsd);
  const reply = () => postTweet(creds, `🛒 Link da oferta: ${link}`, { replyTo: id });
  return {
    externalId: id,
    label: mediaId ? "X (com foto)" : "X",
    after: async () => {
      try {
        await reply().catch(async () => {
          // X sometimes refuses a reply to a tweet it just created: wait a moment and try once more.
          await sleep(3_000);
          return reply();
        });
        await recordXUsage(db, post.id, "reply", cfg.x.linkPostCostUsd);
        return " + link no comentário";
      } catch (error) {
        return ` (⚠️ comentário com link falhou, responda à mão com ${link}: ${errorMessage(error)})`;
      }
    },
  };
}

/** What stands where the link would be, per X_MODE. */
function tail(cfg: Config, link: string): string {
  if (cfg.x.mode === "thread") return "👇 Link da oferta no primeiro comentário";
  return cfg.x.mode === "no-link" ? cfg.x.noLinkText : link;
}

/**
 * X_MODE: share = a button for the admin (posting by hand is free, the API charges per post);
 * link, no-link and thread post through the API (src/publishers/x.ts).
 */
export const x: ChannelAdapter = {
  key: "x",
  name: "X",
  mode: (cfg) => (cfg.x.mode === "share" ? "manual" : cfg.x.mode !== "off" && cfg.x.credentials && cfg.control.x.on ? "auto" : "off"),
  targets: () => [""],
  render: (cfg, post, link) => renderX(renderInput(cfg, post, link), tail(cfg, link)),

  async canPublish({ cfg, db }, post) {
    const { gapMinutes, startHour, endHour } = cfg.control.x;
    if (!inHours(new Date(), { startHour, endHour })) return `fora do horário do X (${startHour}h às ${endHour}h)`;
    const since = gapMinutes > 0 ? await minutesSinceXPost(db) : null;
    if (since !== null && since < gapMinutes) return `intervalo de ${gapMinutes} min no X`;
    if (cfg.x.mode !== "thread") return true;
    const favored = await activePollWinner(db, "x").catch(() => undefined);
    const plan = planXPost(cfg, post, await xUsage(db), new Date(), favored);
    return plan.post || (plan.reason ?? "fora das regras do X");
  },
  async send(ctx, _target, post, link) {
    const text = x.render(ctx.cfg, post, link);
    if (ctx.cfg.x.mode === "thread") return sendThread(ctx, post, text, link);
    return { externalId: await postTweet(ctx.cfg.x.credentials!, text) };
  },
  shareButton: (cfg, code) => ({ text: "🐦 Postar no X", url: `${cfg.publicBaseUrl}/x/${code}` }),

  // X's own weekly poll (API modes only; X closes it by itself). It costs a post without a
  // link, inside the same budget as the deals, but doesn't take one of X_DAILY_POSTS.
  poll: {
    audience: "x",
    async send({ cfg, db }, _target, poll) {
      if (!fitsXBudget(cfg, await xUsage(db), cfg.x.postCostUsd)) throw new Error("orçamento do X para hoje/mês");
      const id = await postTweet(cfg.x.credentials!, poll.question, { poll: { options: poll.options, minutes: Math.min(10_080, poll.hours * 60) } });
      await recordXUsage(db, null, "poll", cfg.x.postCostUsd);
      return id;
    },
    async results({ cfg, db }, _target, externalId) {
      const { votes, closed } = await readTweetPoll(cfg.x.credentials!, externalId);
      await recordXUsage(db, null, "read", cfg.x.readCostUsd);
      // X's timer started a moment before ours: not closed yet means "ask again next hour".
      if (!closed) throw new Error("o X ainda não fechou a enquete");
      return votes;
    },
  },
};
