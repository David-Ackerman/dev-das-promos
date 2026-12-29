import { CHANNELS } from "./channels/index.ts";
import type { SendContext } from "./channels/types.ts";
import type { Config } from "./config.ts";
import { isExpired } from "./coupon.ts";
import { pingIndexNow } from "./seo.ts";
import { dealUrl } from "./site.ts";
import type { Db } from "./db.ts";
import { pendingKeyboard, queuedKeyboard, refreshPreview, retryKeyboard, statusHeader, updatePreview, videoKeyboard } from "./preview.ts";
import { checkPrice } from "./pricecheck.ts";
import { ADMIN_CAPTION_MINUTES, NEEDS_ADMIN, NO_CAPTION } from "./review.ts";
import { goUrl } from "./render.ts";
import {
  deliveredTargets,
  expiredCoupons,
  dueQueued,
  getOrCreateLink,
  getPost,
  lastPublishedAt,
  listQueued,
  countPending,
  postsAwaitingCaption,
  queueTail,
  recordPublication,
  markDealEnded,
  recentlyPublished,
  sentMessages,
  setSchedule,
  transition,
  updateCaption,
  postImageFileId,
  updatePostPrice,
} from "./repo.ts";
import { formatSlot, inHours, nextSlot, spreadSlot } from "./schedule.ts";
import type { Keyboard } from "./telegram.ts";
import type { PostRow } from "./types.ts";
import { brl, discountPct, errorMessage, escapeHtml } from "./util.ts";

export interface PublishResult {
  ok: string[];
  failed: string[];
  manual: Keyboard;
  /** Channels deliberately left out this time (e.g. X's daily limit), not failures. */
  skipped?: string[];
}

/**
 * Sends an approved post everywhere (src/channels/). Each destination fails independently.
 * Destinations in `done` ("channel:target") already got it and are skipped.
 */
export async function publishEverywhere(
  cfg: Config,
  db: Db,
  post: PostRow,
  done: Set<string> = new Set(),
): Promise<PublishResult> {
  const result: PublishResult = { ok: [], failed: [], manual: [], skipped: [] };
  const ctx: SendContext = { cfg, db, log: console.warn };
  for (const ch of CHANNELS) {
    const mode = ch.mode(cfg);
    if (mode === "off") continue;
    for (const target of ch.targets(cfg)) {
      const label = target ? `${ch.name} ${target}` : ch.name;
      const delivered = done.has(`${ch.key}:${target}`);
      const where = { postId: post.id, channel: ch.key, target };

      if (mode === "manual") {
        // The admin may need the button again, so a retry shows it too.
        const code = await getOrCreateLink(db, post.id, ch.key, target);
        if (!delivered) await recordPublication(db, { ...where, status: "manual" });
        if (ch.shareButton) result.manual.push([ch.shareButton(cfg, code)]);
        continue;
      }
      if (delivered) {
        result.ok.push(label);
        continue;
      }
      const allowed = ch.canPublish ? await ch.canPublish(ctx, post) : true;
      if (allowed !== true) {
        result.skipped!.push(`${label} (${allowed})`);
        continue;
      }
      try {
        if (!ch.send) throw new Error("this channel can't send by itself");
        const link = goUrl(cfg, await getOrCreateLink(db, post.id, ch.key, target));
        const sent = await ch.send(ctx, target, post, link);
        await recordPublication(db, { ...where, status: "sent", externalId: sent.externalId });
        result.ok.push((sent.label ?? label) + ((await sent.after?.()) ?? ""));
      } catch (error) {
        await recordPublication(db, { ...where, status: "failed", error: errorMessage(error) });
        result.failed.push(`${label}: ${errorMessage(error)}`);
      }
    }
  }
  return result;
}

/**
 * Approve button (and auto-approve). Safe to call twice: only the first call
 * wins the pending -> publishing / pending -> queued transition.
 * With the queue on, the post waits for its slot; if the slot is now, it goes out right away.
 */
export async function approvePost(cfg: Config, db: Db, postId: number, opts: { auto?: boolean } = {}): Promise<string> {
  const { paused } = cfg.control;
  if (cfg.queue.intervalMinutes <= 0 && !paused) {
    if (!(await transition(db, postId, "pending", "publishing"))) return "Esse post já foi processado.";
    return finishPublishing(cfg, db, postId, { checkPrice: true });
  }
  if (!(await transition(db, postId, "pending", "queued"))) return "Esse post já foi processado.";
  const now = new Date();
  // Spread over the time left until the next search, sharing it with the previews still waiting.
  const at = spreadSlot(now, await queueTail(db), await countPending(db), cfg.queue);
  if (!paused && at.getTime() <= now.getTime() + 60_000 && (await transition(db, postId, "queued", "publishing"))) {
    return finishPublishing(cfg, db, postId, { checkPrice: true });
  }
  await setSchedule(db, postId, at);
  const post = (await getPost(db, postId)) as PostRow;
  const who = `${opts.auto ? " · aprovado automaticamente 🤖" : ""}${paused ? " · ⏸️ pausado: sai quando você retomar" : ""}`;
  await updatePreview(cfg, post, `${statusHeader(post, "🕒", `Agendado para ${formatSlot(at, now)}`)}${who}`, queuedKeyboard(post));
  return `Agendado para ${formatSlot(at, now)}`;
}

/** ⚡ on a queued post. */
export async function publishNow(cfg: Config, db: Db, postId: number): Promise<string> {
  if (!(await transition(db, postId, "queued", "publishing"))) return "Esse post não está na fila.";
  return finishPublishing(cfg, db, postId, { checkPrice: true });
}

/** "Publicar a próxima agora" on /admin: the queue's first, also while paused (the admin asked). */
export async function publishNext(cfg: Config, db: Db): Promise<string> {
  const next = (await listQueued(db))[0];
  return next ? publishNow(cfg, db, next.id) : "A fila está vazia.";
}

/** A time the admin picked on /admin. It still waits for POSTING_HOURS and for the gap to the last post. */
export async function reschedulePost(cfg: Config, db: Db, postId: number, at: Date): Promise<string> {
  const now = new Date();
  if (at.getTime() < now.getTime() - 60_000) return "Esse horário já passou.";
  if (at.getTime() > now.getTime() + 30 * 86_400_000) return "Escolha um dia nos próximos 30.";
  const post = await getPost(db, postId);
  if (post?.status !== "queued") return "Esse post não está na fila.";
  await setSchedule(db, postId, at, true);
  await refreshPreview(cfg, { ...post, scheduled_at: at.toISOString() }).catch((e) => console.error("preview edit failed", errorMessage(e)));
  return inHours(at, cfg.queue)
    ? `#${postId} agendado para ${formatSlot(at, now)}.`
    : `#${postId} agendado para ${formatSlot(at, now)}, mas fora do horário de postagem: sai quando ele abrir.`;
}

/** ↩️ on a queued post: back to a normal preview. */
export async function unschedulePost(cfg: Config, db: Db, postId: number): Promise<string> {
  if (!(await transition(db, postId, "queued", "pending"))) return "Esse post não está na fila.";
  await setSchedule(db, postId, null);
  const post = (await getPost(db, postId)) as PostRow;
  await updatePreview(cfg, post, undefined, pendingKeyboard(post, cfg));
  return "Voltou para as prévias.";
}

/** The auto-approve rule (AUTO_APPROVE_MIN_DISCOUNT): big real discount, text from the AI or the admin. */
export function autoApproveOk(cfg: Config, post: PostRow): boolean {
  const min = cfg.autoApproveMinDiscountPct;
  if (min <= 0 || post.kind === "coupon" || post.discount_pct < min) return false;
  if (post.ai_model === "template" || post.ai_model === NEEDS_ADMIN) return false;
  const fake = cfg.selection.skipFakeDiscounts && post.lowest_seen_cents != null && post.lowest_seen_cents < post.price_cents * 0.98;
  return !fake;
}

/**
 * Worker cron: previews whose line the reviewer turned down and the admin didn't
 * write within ADMIN_CAPTION_MINUTES lose the line (name and price only) and,
 * when they'd have been auto-approved, go to the queue.
 */
export async function releaseUncaptioned(cfg: Config, db: Db): Promise<number> {
  let released = 0;
  for (const id of await postsAwaitingCaption(db, ADMIN_CAPTION_MINUTES)) {
    await updateCaption(db, id, "", "", NO_CAPTION);
    const post = await getPost(db, id);
    if (!post || post.status !== "pending") continue;
    released++;
    if (autoApproveOk(cfg, post)) await approvePost(cfg, db, id, { auto: true });
    else await updatePreview(cfg, post, undefined, pendingKeyboard(post, cfg)).catch(() => {});
  }
  return released;
}

/**
 * Worker cron: publishes the queued post whose time has come, one per tick.
 * Overdue posts (the cron was down, the admin approved many) keep the spacing
 * and wait for POSTING_HOURS instead of going out in a burst. ⚡ skips this.
 */
export async function publishDue(cfg: Config, db: Db): Promise<number> {
  if (cfg.control.paused) return 0;
  const now = new Date();
  if (nextSlot(now, null, cfg.queue).getTime() > now.getTime()) return 0; // outside POSTING_HOURS
  const last = await lastPublishedAt(db);
  if (last && now.getTime() - last.getTime() < (cfg.queue.intervalMinutes - 1) * 60_000) return 0;
  let published = 0;
  for (const id of await dueQueued(db, 1)) {
    if (await transition(db, id, "queued", "publishing")) {
      await finishPublishing(cfg, db, id, { checkPrice: true });
      published++;
    }
  }
  return published;
}

/** Retry button on a failed/partial post: sends only to the destinations that didn't get it. */
export async function retryPost(cfg: Config, db: Db, postId: number): Promise<string> {
  if (
    !(await transition(db, postId, "failed", "publishing")) &&
    !(await transition(db, postId, "partial", "publishing"))
  ) {
    return "Nada para reenviar.";
  }
  return finishPublishing(cfg, db, postId);
}

/**
 * Right before a post goes out: is the price still what the preview showed?
 * Higher -> back to the admin; gone -> not published; lower -> published with
 * the better price. Returns the message for the admin when it stopped the post.
 */
async function holdIfPriceChanged(cfg: Config, db: Db, post: PostRow): Promise<string | undefined> {
  if (post.kind === "coupon" && isExpired(post.valid_until)) {
    await transition(db, post.id, "publishing", "expired");
    await updatePreview(cfg, post, statusHeader(post, "⌛", "Não publicado: o cupom já venceu"), []);
    return "O cupom venceu: não publiquei.";
  }
  if (post.price_from_admin) return undefined; // typed by the admin (e.g. a coupon price): trust it
  const check = await checkPrice(cfg, post);
  if (check.verdict === "unknown" && check.detail) console.warn(`price check #${post.id}: ${check.detail}`);
  if (check.verdict === "gone") {
    await transition(db, post.id, "publishing", "expired");
    await updatePreview(cfg, post, `${statusHeader(post, "🚫", "Não publicado: o produto esgotou ou saiu do ar")}`, []);
    return "Esgotou: não publiquei.";
  }
  if ((check.verdict === "higher" || check.verdict === "lower") && check.priceCents) {
    const original = check.originalPriceCents ?? post.original_price_cents;
    await updatePostPrice(db, post, check.priceCents, original, discountPct(check.priceCents, original ?? undefined));
  }
  if (check.verdict === "higher" && check.priceCents) {
    await transition(db, post.id, "publishing", "pending");
    const fresh = (await getPost(db, post.id)) as PostRow;
    const header =
      `💸 <b>#${post.id} O preço subiu: ${brl(post.price_cents)} → ${brl(check.priceCents)}</b>\n` +
      "Não publiquei. Toque ✅ para publicar com o preço novo.";
    await updatePreview(cfg, fresh, header, pendingKeyboard(fresh, cfg), await pictureNow(db, fresh));
    return "O preço subiu: não publiquei.";
  }
  return undefined;
}

/** A picture we made may show the old price: what /img serves from now on. */
const pictureNow = async (db: Db, post: PostRow) => (post.image_source === "generated" ? postImageFileId(db, post.id) : undefined);

/** The post is already in "publishing" (so nobody else is sending it): send and record the outcome. */
async function finishPublishing(cfg: Config, db: Db, postId: number, opts: { checkPrice?: boolean } = {}): Promise<string> {
  let post = (await getPost(db, postId)) as PostRow;
  if (opts.checkPrice) {
    const held = await holdIfPriceChanged(cfg, db, post);
    if (held) return held;
    post = (await getPost(db, postId)) as PostRow; // may carry a lower price now
  }
  // Buttons come off first so nobody can tap ✅ / 🔄 again; this edit failing must not stop the publish.
  await updatePreview(cfg, post, statusHeader(post, "⏳", "Publicando…"), []).catch((e) =>
    console.error("preview edit failed", errorMessage(e)),
  );

  let result: PublishResult;
  try {
    result = await publishEverywhere(cfg, db, post, await deliveredTargets(db, postId));
  } catch (error) {
    result = { ok: [], failed: [errorMessage(error)], manual: [] };
  }
  if (!result.ok.length && !result.manual.length && !result.failed.length) {
    result.failed.push("nenhum canal configurado (TELEGRAM_GROUP_IDS, WHATSAPP_MODE, X_MODE)");
  }

  const status =
    result.failed.length === 0
      ? "published"
      : result.ok.length > 0 || result.manual.length > 0
        ? "partial"
        : "failed";
  await transition(db, postId, "publishing", status);
  // New deal page: tell Bing & co. now instead of waiting for the next crawl (no-op without INDEXNOW_KEY).
  if (status !== "failed" && post.kind === "deal") await pingIndexNow(cfg, [dealUrl(cfg, post.id, post.title), `${cfg.publicBaseUrl}/`]);

  const lines = [
    result.ok.length ? `Enviado: ${result.ok.join(", ")}` : "",
    result.manual.length ? "Toque nos botões abaixo para postar no WhatsApp / X" : "",
    result.failed.length ? `Falhou: ${result.failed.join(" | ")}` : "",
    result.skipped?.length ? `Fora desta vez: ${result.skipped.join(", ")}` : "",
  ].filter(Boolean);
  const emoji = status === "published" ? "✅" : status === "partial" ? "⚠️" : "❌";
  const header = `${statusHeader(post, emoji, status === "failed" ? "Falhou" : "Publicado")}${
    lines.length ? `\n<i>${escapeHtml(lines.join("\n"))}</i>` : ""
  }`;
  const keyboard = [
    ...result.manual,
    ...(result.failed.length ? retryKeyboard(post) : []),
    ...(cfg.githubDispatch && status !== "failed" ? videoKeyboard(post) : []),
  ];
  await updatePreview(cfg, post, header, keyboard);
  return status === "failed" ? "Falhou ao publicar 😕" : "Publicado! 🚀";
}

/** How long after publishing a deal is still watched, and how many are checked per run. */
const WATCH_DAYS = 3;
const WATCH_PER_RUN = 30;

/**
 * Search run: re-checks recently published deals. Sold out, or more than 5%
 * pricier than when posted -> messages already sent get a banner on top, so nobody
 * clicks a dead deal, where the channel can edit them (`markEnded`: only Telegram).
 */
export async function flagEndedDeals(cfg: Config, db: Db, log: (msg: string) => void = console.log): Promise<number> {
  let ended = 0;
  const deals = await recentlyPublished(db, WATCH_DAYS, WATCH_PER_RUN);
  for (const post of [...deals, ...(await expiredCoupons(db))]) {
    let banner: string | undefined;
    if (post.kind === "coupon") banner = "⌛ <b>CUPOM VENCIDO</b> · esse cupom não vale mais";
    else {
      const check = await checkPrice(cfg, post);
      if (check.verdict === "gone") banner = "❌ <b>ESGOTOU</b> · essa promoção acabou";
      else if (check.priceCents && check.priceCents > post.price_cents * 1.05) {
        banner = `⚠️ <b>O preço subiu</b>: agora ${brl(check.priceCents)}`;
      }
    }
    if (!banner || !(await markDealEnded(db, post.id, banner))) continue;
    ended++;
    for (const ch of CHANNELS) {
      if (!ch.markEnded) continue;
      for (const { target, message_id } of await sentMessages(db, post.id, ch.key)) {
        const link = goUrl(cfg, await getOrCreateLink(db, post.id, ch.key, target));
        await ch.markEnded(cfg, { target, externalId: message_id }, banner, post, link).catch((e) =>
          log(`Could not edit #${post.id} in ${target}: ${errorMessage(e)}`),
        );
      }
    }
    log(`Deal #${post.id} ended: ${banner.replace(/<[^>]+>/g, "")}`);
  }
  return ended;
}

export async function declinePost(cfg: Config, db: Db, postId: number): Promise<string> {
  if (!(await transition(db, postId, "pending", "declined"))) return "Esse post já foi processado.";
  const post = (await getPost(db, postId)) as PostRow;
  await updatePreview(cfg, post, statusHeader(post, "❌", "Recusado"), []);
  return "Recusado.";
}

