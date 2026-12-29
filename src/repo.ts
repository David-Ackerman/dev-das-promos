import type { AiCall } from "./ai/client.ts";
import type { InstagramKind, PollAudience } from "./config.ts";
import type { Db } from "./db.ts";
import type { SiteDeal } from "./site.ts";
import { type Category, CATEGORY_PHRASES, categoryOf } from "./categories.ts";
import type { ImageReport } from "./images.ts";
import type { Candidate, Channel, Coupon, Marketplace, PostRow } from "./types.ts";
import { BOT_UA, normalizeWords, randomCode, safeError } from "./util.ts";

const POST_SELECT = `
  SELECT p.id, p.product_id, p.ref, p.status, p.price_cents, p.original_price_cents,
         p.discount_pct, p.lowest_seen_cents, p.affiliate_url, p.caption, p.caption_short, p.hashtag, p.short_title, p.ai_model,
         p.preview_chat_id, p.preview_message_id::text AS preview_message_id, p.preview_has_photo,
         to_char(p.scheduled_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS scheduled_at,
         p.price_from_admin, p.kind, p.coupon,
         to_char(p.valid_until AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS valid_until,
         pr.marketplace, pr.external_id, pr.title,
         COALESCE(p.image_url, pr.image_url) AS image_url, pr.image_url AS store_image_url,
         p.image_source, p.image_note, pr.product_url, (p.admin_file_id IS NOT NULL) AS has_admin_photo
  FROM posts p JOIN products pr ON pr.id = p.product_id`;

export async function upsertProduct(db: Db, c: Candidate): Promise<number> {
  const rows = await db.query<{ id: number }>(
    `INSERT INTO products (marketplace, external_id, title, image_url, product_url)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (marketplace, external_id) DO UPDATE
       SET title = EXCLUDED.title, image_url = EXCLUDED.image_url,
           product_url = EXCLUDED.product_url, updated_at = now()
     RETURNING id`,
    [c.marketplace, c.externalId, c.title, c.imageUrl ?? null, c.productUrl],
  );
  const productId = (rows[0] as { id: number }).id;
  await db.query(
    `INSERT INTO price_snapshots (product_id, price_cents, original_price_cents) VALUES ($1, $2, $3)`,
    [productId, c.priceCents, c.originalPriceCents ?? null],
  );
  return productId;
}

/**
 * upsertProduct for a whole search result in a few round trips (one per 200
 * products) instead of two queries per product, which took 7+ minutes for ~600
 * offers from GitHub to Neon. Returns "marketplace:externalId" -> product id.
 */
export async function upsertProducts(db: Db, candidates: Candidate[], chunk = 200): Promise<Map<string, number>> {
  const unique = new Map<string, Candidate>();
  for (const c of candidates) unique.set(`${c.marketplace}:${c.externalId}`, c);
  const all = [...unique.values()];
  const ids = new Map<string, number>();
  for (let i = 0; i < all.length; i += chunk) {
    const rows = all.slice(i, i + chunk).map((c) => ({
      marketplace: c.marketplace,
      external_id: c.externalId,
      title: c.title,
      image_url: c.imageUrl ?? null,
      product_url: c.productUrl,
      price_cents: c.priceCents,
      original_price_cents: c.originalPriceCents ?? null,
    }));
    const out = await db.query<{ id: number; marketplace: string; external_id: string }>(
      `WITH input AS (
         SELECT * FROM jsonb_to_recordset($1::text::jsonb) AS x(
           marketplace text, external_id text, title text, image_url text, product_url text,
           price_cents int, original_price_cents int)
       ), up AS (
         INSERT INTO products (marketplace, external_id, title, image_url, product_url)
         SELECT marketplace, external_id, title, image_url, product_url FROM input
         ON CONFLICT (marketplace, external_id) DO UPDATE
           SET title = EXCLUDED.title, image_url = EXCLUDED.image_url,
               product_url = EXCLUDED.product_url, updated_at = now()
         RETURNING id, marketplace, external_id
       ), snap AS (
         INSERT INTO price_snapshots (product_id, price_cents, original_price_cents)
         SELECT up.id, input.price_cents, input.original_price_cents
         FROM up JOIN input USING (marketplace, external_id)
       )
       SELECT id, marketplace, external_id FROM up`,
      [JSON.stringify(rows)],
    );
    for (const r of out) ids.set(`${r.marketplace}:${r.external_id}`, Number(r.id));
  }
  return ids;
}

/** The deals that went (or are going) out in the last `hours`, for the "same thing" limit. */
export async function recentDeals(db: Db, hours = 24): Promise<{ title: string; marketplace: string; externalId: string }[]> {
  const rows = await db.query<{ title: string; marketplace: string; externalId: string }>(
    `SELECT pr.title, pr.marketplace, pr.external_id AS "externalId" FROM posts p JOIN products pr ON pr.id = p.product_id
     WHERE p.kind = 'deal' AND p.created_at > now() - make_interval(hours => $1::int)
       AND p.preview_message_id IS NOT NULL
       AND p.status IN ('pending', 'queued', 'publishing', 'published', 'partial')`,
    [hours],
  );
  return rows;
}

/**
 * Products that already had a post (approved, pending, declined…) inside the cooldown window.
 * Posts whose preview never reached the admin don't count, so the product can come back.
 */
export async function recentlyUsedProductIds(db: Db, cooldownDays: number): Promise<Set<number>> {
  const rows = await db.query<{ product_id: number }>(
    `SELECT DISTINCT product_id FROM posts
     WHERE created_at > now() - make_interval(days => $1::int) AND preview_message_id IS NOT NULL`,
    [cooldownDays],
  );
  return new Set(rows.map((r) => r.product_id));
}

/** The database clock, used to tell this run's price snapshots from older ones. */
export async function dbNow(db: Db): Promise<string> {
  const rows = await db.query<{ now: string }>(`SELECT now()::text AS now`);
  return (rows[0] as { now: string }).now;
}

/** Lowest price seen for a product in the `days` before `before`, or null without history. */
export async function lowestSeenPrice(db: Db, productId: number, before: string, days = 30): Promise<number | null> {
  const rows = await db.query<{ lowest: number | null }>(
    `SELECT min(price_cents)::int AS lowest FROM price_snapshots
     WHERE product_id = $1 AND captured_at < $2::timestamptz
       AND captured_at > $2::timestamptz - make_interval(days => $3::int)`,
    [productId, before, days],
  );
  return rows[0]?.lowest ?? null;
}

/** Lowest price per product in the `days` before `before` (one query for a whole run). */
export async function lowestSeenPrices(
  db: Db,
  productIds: number[],
  before: string,
  days = 30,
): Promise<Map<number, number>> {
  if (!productIds.length) return new Map();
  const rows = await db.query<{ product_id: number; lowest: number }>(
    `SELECT product_id, min(price_cents)::int AS lowest FROM price_snapshots
     WHERE product_id = ANY($1::int[]) AND captured_at < $2::timestamptz
       AND captured_at > $2::timestamptz - make_interval(days => $3::int)
     GROUP BY product_id`,
    [productIds, before, days],
  );
  return new Map(rows.map((r) => [r.product_id, r.lowest]));
}

export async function createPost(
  db: Db,
  input: {
    productId: number;
    ref: string;
    candidate: Candidate;
    affiliateUrl: string;
    lowestSeenCents?: number | null;
    hashtag?: string | null;
    /** Short product name for the posts ("Smartwatch Bettdow"); null = the title. */
    shortTitle?: string | null;
    priceFromAdmin?: boolean;
    caption: string;
    captionShort: string;
    aiModel: string;
    promptVersion?: string;
  },
): Promise<PostRow> {
  const rows = await db.query<{ id: number }>(
    `INSERT INTO posts (product_id, ref, price_cents, original_price_cents, discount_pct,
                        commission_rate, affiliate_url, caption, caption_short, ai_model, lowest_seen_cents, hashtag,
                        price_from_admin, short_title, prompt_version)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) RETURNING id`,
    [
      input.productId,
      input.ref,
      input.candidate.priceCents,
      input.candidate.originalPriceCents ?? null,
      input.candidate.discountPct,
      input.candidate.commissionRate ?? null,
      input.affiliateUrl,
      input.caption,
      input.captionShort,
      input.aiModel,
      input.lowestSeenCents ?? null,
      input.hashtag ?? null,
      input.priceFromAdmin ?? false,
      input.shortTitle ?? null,
      input.promptVersion ?? null,
    ],
  );
  return (await getPost(db, (rows[0] as { id: number }).id)) as PostRow;
}

/** The latest captions of the channel, newest first: the AI is asked not to repeat them. */
export async function recentCaptions(db: Db, limit = 12): Promise<string[]> {
  const rows = await db.query<{ caption: string }>(
    `SELECT caption FROM posts WHERE kind = 'deal' AND status IN ('pending', 'queued', 'publishing', 'published', 'partial')
     ORDER BY id DESC LIMIT $1`,
    [limit],
  );
  return rows.map((r) => r.caption);
}

/**
 * A coupon from /cupom: its own "product" row (store + code, no price history)
 * and a post of kind 'coupon' that goes through the usual approve / publish flow.
 */
export async function createCouponPost(
  db: Db,
  input: {
    marketplace: string;
    title: string;
    link: string;
    coupon: Coupon;
    ref: string;
    caption: string;
    captionShort: string;
    aiModel: string;
    promptVersion?: string;
  },
): Promise<PostRow> {
  const products = await db.query<{ id: number }>(
    `INSERT INTO products (marketplace, external_id, title, image_url, product_url)
     VALUES ($1, $2, $3, NULL, $4)
     ON CONFLICT (marketplace, external_id) DO UPDATE SET title = EXCLUDED.title, product_url = EXCLUDED.product_url, updated_at = now()
     RETURNING id`,
    [input.marketplace, `cupom:${input.coupon.code ?? input.ref}`, input.title, input.link],
  );
  const rows = await db.query<{ id: number }>(
    `INSERT INTO posts (product_id, ref, price_cents, discount_pct, affiliate_url, caption, caption_short, ai_model,
                        price_from_admin, kind, coupon, valid_until, prompt_version)
     VALUES ($1, $2, 0, $3, $4, $5, $6, $7, true, 'coupon', $8::text::jsonb, $9::timestamptz, $10) RETURNING id`,
    [
      (products[0] as { id: number }).id,
      input.ref,
      input.coupon.pctOff ?? 0,
      input.link,
      input.caption,
      input.captionShort,
      input.aiModel,
      JSON.stringify(input.coupon),
      input.coupon.validUntil ?? null,
      input.promptVersion ?? null,
    ],
  );
  return (await getPost(db, (rows[0] as { id: number }).id)) as PostRow;
}

/** Published coupons whose validity ran out and that weren't flagged yet. */
export async function expiredCoupons(db: Db, days = 60): Promise<PostRow[]> {
  return db.query<PostRow>(
    `${POST_SELECT} WHERE p.kind = 'coupon' AND p.status IN ('published', 'partial') AND p.deal_ended_at IS NULL
       AND p.valid_until < now() AND p.published_at > now() - make_interval(days => $1::int)
     ORDER BY p.valid_until`,
    [days],
  );
}

/** Coupons still valid, for the site: published in the last `days`, newest first, with their "web" link. */
export async function siteCoupons(db: Db, days: number, limit: number, source = ""): Promise<(PostRow & { code: string })[]> {
  const rows = await db.query<PostRow>(
    `${POST_SELECT} WHERE p.kind = 'coupon' AND p.status IN ('published', 'partial') AND p.deal_ended_at IS NULL
       AND (p.valid_until IS NULL OR p.valid_until > now()) AND p.published_at > now() - make_interval(days => $1::int)
     ORDER BY p.published_at DESC LIMIT $2`,
    [days, limit],
  );
  const out: (PostRow & { code: string })[] = [];
  for (const r of rows) out.push({ ...r, code: await getOrCreateLink(db, r.id, "web", source) });
  return out;
}

/** A re-checked price: the post shows it from now on, and it joins the price history. */
export async function updatePostPrice(
  db: Db,
  post: { id: number; product_id: number },
  priceCents: number,
  originalPriceCents: number | null,
  discountPct: number,
): Promise<void> {
  await db.query(`UPDATE posts SET price_cents = $2, original_price_cents = $3, discount_pct = $4 WHERE id = $1`, [
    post.id,
    priceCents,
    originalPriceCents,
    discountPct,
  ]);
  await db.query(`INSERT INTO price_snapshots (product_id, price_cents, original_price_cents) VALUES ($1, $2, $3)`, [
    post.product_id,
    priceCents,
    originalPriceCents,
  ]);
}

export async function getPost(db: Db, id: number): Promise<PostRow | undefined> {
  const rows = await db.query<PostRow>(`${POST_SELECT} WHERE p.id = $1`, [id]);
  return rows[0];
}

export async function findPostByPreview(
  db: Db,
  chatId: string,
  messageId: number,
): Promise<PostRow | undefined> {
  const rows = await db.query<PostRow>(
    `${POST_SELECT} WHERE p.preview_chat_id = $1 AND p.preview_message_id = $2 ORDER BY p.id DESC LIMIT 1`,
    [chatId, messageId],
  );
  return rows[0];
}

/** A photo with a price drawn on it: which price, and the same photo without it. */
export interface PricedFile {
  priceCents: number;
  plainFileId: string;
}

/** Our own photo for a post (an AI scene), or back to the store photo with `null`. */
export async function setPostImage(
  db: Db,
  postId: number,
  image: { url: string; fileId: string; source: string; note?: string; priced?: PricedFile } | null,
  note?: string,
): Promise<void> {
  await db.query(
    `UPDATE posts SET image_url = $2, image_file_id = $3, image_source = $4, image_note = $5,
            image_price_cents = $6, image_plain_file_id = $7 WHERE id = $1`,
    [
      postId,
      image?.url ?? null,
      image?.fileId ?? null,
      image?.source ?? null,
      image?.note ?? note ?? null,
      image?.priced?.priceCents ?? null,
      image?.priced?.plainFileId ?? null,
    ],
  );
}

/**
 * The admin's photo becomes the post's picture, and is also kept on its own
 * (admin_file_id) so an AI scene made from it can be undone and redone from it.
 */
export async function setAdminPhoto(db: Db, postId: number, photo: { url: string; fileId: string; note: string }): Promise<void> {
  await db.query(
    `UPDATE posts SET admin_file_id = $3, image_url = $2, image_file_id = $3, image_source = 'admin', image_note = $4,
            image_price_cents = NULL, image_plain_file_id = NULL WHERE id = $1`,
    [postId, photo.url, photo.fileId, photo.note],
  );
}

/** "↩️ Foto da loja" over the admin's photo: it's no longer the post's original. */
export async function forgetAdminPhoto(db: Db, postId: number): Promise<void> {
  await db.query(`UPDATE posts SET admin_file_id = NULL WHERE id = $1`, [postId]);
}

export async function adminPhotoFileId(db: Db, postId: number): Promise<string | undefined> {
  const rows = await db.query<{ admin_file_id: string | null }>(`SELECT admin_file_id FROM posts WHERE id = $1`, [postId]);
  return rows[0]?.admin_file_id ?? undefined;
}

/** The post's own photo in Telegram; the one without a price when the price in the picture is no longer the post's, or with `plain`. */
export async function postImageFileId(db: Db, postId: number, plain = false): Promise<string | undefined> {
  const rows = await db.query<{ image_file_id: string | null }>(
    `SELECT CASE WHEN image_price_cents <> price_cents OR ($2 AND image_plain_file_id IS NOT NULL) THEN image_plain_file_id ELSE image_file_id END AS image_file_id
     FROM posts WHERE id = $1`,
    [postId, plain],
  );
  return rows[0]?.image_file_id ?? undefined;
}

/** AI images made today (Brasília), for IMAGE_DAILY_LIMIT. */
export async function generatedImagesToday(db: Db): Promise<number> {
  const rows = await db.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM image_usage
     WHERE (created_at AT TIME ZONE 'America/Sao_Paulo')::date = (now() AT TIME ZONE 'America/Sao_Paulo')::date`,
  );
  return rows[0]?.n ?? 0;
}

/** Spent on paid image models this month (Brasília), for IMAGE_PAID_MONTHLY_USD. */
export async function paidImageSpendThisMonth(db: Db): Promise<number> {
  const rows = await db.query<{ usd: string }>(
    `SELECT COALESCE(sum(cost_usd), 0)::text AS usd FROM image_usage
     WHERE date_trunc('month', created_at AT TIME ZONE 'America/Sao_Paulo') = date_trunc('month', now() AT TIME ZONE 'America/Sao_Paulo')`,
  );
  return Number(rows[0]?.usd ?? 0);
}

export async function recordImageUsage(db: Db, model: string, costUsd: number): Promise<void> {
  await db.query(`INSERT INTO image_usage (model, cost_usd) VALUES ($1, $2)`, [model, costUsd]);
}

/** Whether today's (Brasília) Mercado Livre batch already went to the admin. */
export async function mlBatchSentToday(db: Db): Promise<boolean> {
  const rows = await db.query(`SELECT 1 FROM ml_suggestions WHERE day = (now() AT TIME ZONE 'America/Sao_Paulo')::date LIMIT 1`);
  return rows.length > 0;
}

export async function recentMlSuggestions(db: Db, days = 14): Promise<Set<string>> {
  const rows = await db.query<{ external_id: string }>(
    `SELECT external_id FROM ml_suggestions WHERE day > (now() AT TIME ZONE 'America/Sao_Paulo')::date - $1::int`,
    [days],
  );
  return new Set(rows.map((r) => r.external_id));
}

export async function recordMlSuggestions(db: Db, items: { externalId: string; title: string }[]): Promise<void> {
  for (const item of items) {
    await db.query(
      `INSERT INTO ml_suggestions (external_id, day, title) VALUES ($1, (now() AT TIME ZONE 'America/Sao_Paulo')::date, $2)
       ON CONFLICT DO NOTHING`,
      [item.externalId, item.title],
    );
  }
}

export async function setPreview(
  db: Db,
  postId: number,
  chatId: string,
  messageId: number,
  hasPhoto: boolean,
): Promise<void> {
  await db.query(
    `UPDATE posts SET preview_chat_id = $2, preview_message_id = $3, preview_has_photo = $4 WHERE id = $1`,
    [postId, chatId, messageId, hasPhoto],
  );
}

export async function updateCaption(
  db: Db,
  postId: number,
  caption: string,
  captionShort: string,
  aiModel: string,
  hashtag?: string,
  shortTitle?: string,
  promptVersion?: string,
): Promise<void> {
  // A new hashtag / short name replaces the old one; none (template, typed text) keeps it.
  // The prompt version always belongs to the new text: none when the admin typed it.
  // Queued posts can still get a new text while they wait for their slot.
  await db.query(
    `UPDATE posts SET caption = $2, caption_short = $3, ai_model = $4, hashtag = COALESCE($5::text, hashtag),
                      short_title = COALESCE($6::text, short_title), prompt_version = $7::text
     WHERE id = $1 AND status IN ('pending', 'queued')`,
    [postId, caption, captionShort, aiModel, hashtag ?? null, shortTitle ?? null, promptVersion ?? null],
  );
}

/**
 * Atomically moves a post from one status to another. Returns false if it
 * wasn't in `from` anymore (e.g. the Approve button was tapped twice).
 */
export async function transition(db: Db, postId: number, from: string, to: string): Promise<boolean> {
  const rows = await db.query(
    `UPDATE posts SET status = $3,
       decided_at = CASE WHEN $2 = 'pending' OR $3 = 'publishing' THEN now() ELSE decided_at END,
       published_at = CASE WHEN $3 IN ('published', 'partial') THEN now() ELSE published_at END
     WHERE id = $1 AND status = $2 RETURNING id`,
    [postId, from, to],
  );
  return rows.length > 0;
}

export async function expireStalePending(db: Db, ttlHours: number): Promise<PostRow[]> {
  const ids = await db.query<{ id: number }>(
    `UPDATE posts SET status = 'expired', decided_at = now()
     WHERE status = 'pending' AND created_at < now() - make_interval(hours => $1::int)
     RETURNING id`,
    [ttlHours],
  );
  const out: PostRow[] = [];
  for (const { id } of ids) {
    const post = await getPost(db, id);
    if (post) out.push(post);
  }
  return out;
}

/**
 * Posts left in "publishing" (the Worker was cut off mid-send) become "failed",
 * so the admin gets the retry button instead of a preview stuck forever.
 */
export async function failStuckPublishing(db: Db, minutes: number): Promise<PostRow[]> {
  const ids = await db.query<{ id: number }>(
    `UPDATE posts SET status = 'failed'
     WHERE status = 'publishing' AND decided_at < now() - make_interval(mins => $1::int)
     RETURNING id`,
    [minutes],
  );
  const out: PostRow[] = [];
  for (const { id } of ids) {
    const post = await getPost(db, id);
    if (post) out.push(post);
  }
  return out;
}

export async function listPending(db: Db): Promise<PostRow[]> {
  return db.query<PostRow>(`${POST_SELECT} WHERE p.status = 'pending' ORDER BY p.id`);
}

/** Published deals from the last `days` that haven't been marked as ended yet. */
export async function recentlyPublished(db: Db, days: number, limit: number): Promise<PostRow[]> {
  return db.query<PostRow>(
    `${POST_SELECT} WHERE p.status IN ('published', 'partial') AND p.deal_ended_at IS NULL AND p.kind = 'deal'
       AND p.published_at > now() - make_interval(days => $1::int)
     ORDER BY p.published_at DESC LIMIT $2`,
    [days, limit],
  );
}

/** Marks a deal as over; false if someone already did. */
export async function markDealEnded(db: Db, postId: number, note: string): Promise<boolean> {
  const rows = await db.query(
    `UPDATE posts SET deal_ended_at = now(), deal_note = $2 WHERE id = $1 AND deal_ended_at IS NULL RETURNING id`,
    [postId, note],
  );
  return rows.length > 0;
}

/** The messages a post was delivered as on one channel (target + the channel's message id). */
export async function sentMessages(db: Db, postId: number, channel: Channel): Promise<{ target: string; message_id: string }[]> {
  return db.query<{ target: string; message_id: string }>(
    `SELECT DISTINCT target, external_id AS message_id FROM publications
     WHERE post_id = $1 AND channel = $2 AND status = 'sent' AND external_id IS NOT NULL`,
    [postId, channel],
  );
}

/**
 * Live deals for the public page, each with its "web" link for the visit's
 * source (created on first view), so the dashboard shows "web x", "web ig"…
 */
export async function siteDeals(db: Db, days: number, limit: number, source = ""): Promise<SiteDeal[]> {
  const rows = await db.query<Omit<SiteDeal, "code"> & { code: string | null }>(
    `SELECT p.id, pr.title, pr.marketplace, COALESCE(p.image_url, pr.image_url) AS image_url, p.price_cents, p.original_price_cents, p.discount_pct, p.caption,
            p.lowest_seen_cents,
            to_char(p.published_at AT TIME ZONE 'America/Sao_Paulo', 'DD/MM "às" HH24:MI') AS published, l.code
     FROM posts p JOIN products pr ON pr.id = p.product_id
     LEFT JOIN links l ON l.post_id = p.id AND l.channel = 'web' AND l.target = $3
     WHERE p.status IN ('published', 'partial') AND p.deal_ended_at IS NULL AND p.kind = 'deal'
       AND p.published_at > now() - make_interval(days => $1::int)
     ORDER BY p.published_at DESC LIMIT $2`,
    [days, limit, source],
  );
  const out: SiteDeal[] = [];
  for (const r of rows) out.push({ ...r, code: r.code ?? (await getOrCreateLink(db, r.id, "web", source)) });
  return out;
}

/**
 * A deal is "live" on the site, in feeds and for AI agents while it hasn't been
 * flagged as ended and was published in the last 7 days (the home page window).
 * Older pages stay up for their price history, but never claim the price still holds.
 */
const LIVE_SQL = `(p.deal_ended_at IS NULL AND p.published_at > now() - interval '7 days')`;

/** Everything a deal's own page (/oferta/:id), the API and the MCP tools show. */
export interface DealDetail extends SiteDeal {
  product_id: number;
  live: boolean;
  ended: boolean;
  /** UTC ISO time of publishing. */
  published_iso: string;
}

const DEAL_COLUMNS = `p.id, p.product_id, pr.title, pr.marketplace, COALESCE(p.image_url, pr.image_url) AS image_url,
            p.price_cents, p.original_price_cents, p.discount_pct, p.caption, p.lowest_seen_cents,
            ${LIVE_SQL} AS live, (p.deal_ended_at IS NOT NULL) AS ended,
            to_char(p.published_at AT TIME ZONE 'America/Sao_Paulo', 'DD/MM "às" HH24:MI') AS published,
            to_char(p.published_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS published_iso`;

/** A published deal of any age (null for drafts, declined or unknown ids), with its "web" link for `source`. */
export async function dealDetail(db: Db, id: number, source = ""): Promise<DealDetail | undefined> {
  const rows = await db.query<Omit<DealDetail, "code"> & { code: string | null }>(
    `SELECT ${DEAL_COLUMNS}, l.code
     FROM posts p JOIN products pr ON pr.id = p.product_id
     LEFT JOIN links l ON l.post_id = p.id AND l.channel = 'web' AND l.target = $2
     WHERE p.id = $1 AND p.status IN ('published', 'partial') AND p.kind = 'deal'`,
    [id, source],
  );
  const r = rows[0];
  if (!r) return undefined;
  return { ...r, code: r.code ?? (await getOrCreateLink(db, r.id, "web", source)) };
}

/**
 * Published deals matching every word of `words` in the title (accents and case
 * ignored), live ones first, newest first. Each comes with its "web" link for `source`.
 */
export async function findDeals(
  db: Db,
  opts: { words?: string[]; maxPriceCents?: number; marketplace?: Marketplace; days: number; limit: number; liveOnly: boolean; source: string },
): Promise<DealDetail[]> {
  const params: unknown[] = [opts.days, opts.limit, opts.source];
  const where = [`p.status IN ('published', 'partial')`, `p.kind = 'deal'`, `p.published_at > now() - make_interval(days => $1::int)`];
  if (opts.liveOnly) where.push(LIVE_SQL);
  if (opts.maxPriceCents !== undefined) {
    params.push(opts.maxPriceCents);
    where.push(`p.price_cents <= $${params.length}`);
  }
  if (opts.marketplace) {
    params.push(opts.marketplace);
    where.push(`pr.marketplace = $${params.length}`);
  }
  for (const word of (opts.words ?? []).slice(0, 8)) {
    params.push(`%${word.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    where.push(`translate(lower(pr.title), 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc') LIKE $${params.length} ESCAPE '\\'`);
  }
  const rows = await db.query<Omit<DealDetail, "code"> & { code: string | null }>(
    `SELECT ${DEAL_COLUMNS}, l.code
     FROM posts p JOIN products pr ON pr.id = p.product_id
     LEFT JOIN links l ON l.post_id = p.id AND l.channel = 'web' AND l.target = $3
     WHERE ${where.join(" AND ")}
     ORDER BY ${LIVE_SQL} DESC, p.published_at DESC LIMIT $2`,
    params,
  );
  const out: DealDetail[] = [];
  for (const r of rows) out.push({ ...r, code: r.code ?? (await getOrCreateLink(db, r.id, "web", opts.source)) });
  return out;
}

/**
 * Live deals that look like `deal`, for its page: ranked by how many of `words`
 * (the title's keywords) their title shares, then same store, then newest.
 * `shared` counts the shared words; 0 means "just another deal of today".
 */
export async function similarDeals(
  db: Db,
  deal: { id: number; product_id: number; marketplace: string },
  words: string[],
  limit: number,
  source: string,
): Promise<(DealDetail & { shared: number })[]> {
  const params: unknown[] = [deal.id, limit, source, deal.product_id, deal.marketplace];
  const hits = words.slice(0, 8).map((word) => {
    params.push(`%${word.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    return `(translate(lower(pr.title), 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc') LIKE $${params.length} ESCAPE '\\')::int`;
  });
  const rows = await db.query<Omit<DealDetail, "code"> & { code: string | null; shared: number }>(
    `SELECT ${DEAL_COLUMNS}, l.code, (${hits.join(" + ") || "0"})::int AS shared
     FROM posts p JOIN products pr ON pr.id = p.product_id
     LEFT JOIN links l ON l.post_id = p.id AND l.channel = 'web' AND l.target = $3
     WHERE p.status IN ('published', 'partial') AND p.kind = 'deal' AND ${LIVE_SQL} AND p.id <> $1 AND p.product_id <> $4
     ORDER BY shared DESC, (pr.marketplace = $5) DESC, p.published_at DESC LIMIT $2`,
    params,
  );
  const out: (DealDetail & { shared: number })[] = [];
  for (const r of rows) out.push({ ...r, code: r.code ?? (await getOrCreateLink(db, r.id, "web", source)) });
  return out;
}

/**
 * Published deals of one category (/categoria/:slug) from the last `days`, live
 * ones first, newest first. SQL only narrows by whole words; `categoryOf` decides,
 * so a deal is on the same shelf here as in its page's breadcrumb. Only the live
 * ones get a "web" link for `source` (the others link to their own page).
 */
export async function categoryDeals(
  db: Db,
  category: Category,
  /** `maxLive`: live cards at most; each may create a "web" link (Neon subrequests are capped per Worker request). */
  opts: { days: number; limit: number; source: string; maxLive: number },
): Promise<{ live: DealDetail[]; past: Omit<DealDetail, "code">[] }> {
  const patterns = [...new Set(category.words.map((w) => normalizeWords(w)).filter(Boolean))].map((w) => `% ${w} %`);
  const rows = await db.query<Omit<DealDetail, "code"> & { code: string | null }>(
    `SELECT ${DEAL_COLUMNS}, l.code
     FROM posts p JOIN products pr ON pr.id = p.product_id
     LEFT JOIN links l ON l.post_id = p.id AND l.channel = 'web' AND l.target = $3
     WHERE p.status IN ('published', 'partial') AND p.kind = 'deal' AND p.published_at > now() - make_interval(days => $1::int)
       AND ' ' || regexp_replace(translate(lower(pr.title), 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc'), '[^a-z0-9]+', ' ', 'g') || ' ' LIKE ANY($4::text[])
     ORDER BY ${LIVE_SQL} DESC, p.published_at DESC LIMIT $2`,
    [opts.days, opts.limit * 3, opts.source, patterns],
  );
  const mine = rows.filter((r) => categoryOf(r.title)?.slug === category.slug);
  const live: DealDetail[] = [];
  const past: Omit<DealDetail, "code">[] = [];
  const seen = new Set<number>();
  for (const r of mine) {
    if (live.length + past.length >= opts.limit) break;
    if (r.live && live.length < opts.maxLive) {
      live.push({ ...r, code: r.code ?? (await getOrCreateLink(db, r.id, "web", opts.source)) });
    } else if (!seen.has(r.product_id)) {
      // One line per product in the history list: its newest page.
      past.push(r);
    }
    seen.add(r.product_id);
  }
  return { live, past };
}

/** Lowest price of each day (Brasília) we saw a product at, oldest first. */
export async function priceHistory(db: Db, productId: number, days = 90): Promise<{ day: string; price_cents: number }[]> {
  return db.query<{ day: string; price_cents: number }>(
    `SELECT to_char((captured_at AT TIME ZONE 'America/Sao_Paulo')::date, 'YYYY-MM-DD') AS day, min(price_cents)::int AS price_cents
     FROM price_snapshots WHERE product_id = $1 AND captured_at > now() - make_interval(days => $2::int)
     GROUP BY 1 ORDER BY 1`,
    [productId, days],
  );
}

/** Deal pages for sitemap.xml: published in the last `days`, newest first. */
export async function sitemapDeals(db: Db, days: number, limit: number): Promise<{ id: number; title: string; lastmod: string }[]> {
  return db.query<{ id: number; title: string; lastmod: string }>(
    `SELECT p.id, pr.title,
            to_char(GREATEST(p.published_at, COALESCE(p.deal_ended_at, p.published_at)) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS lastmod
     FROM posts p JOIN products pr ON pr.id = p.product_id
     WHERE p.status IN ('published', 'partial') AND p.kind = 'deal' AND p.published_at > now() - make_interval(days => $1::int)
     ORDER BY p.published_at DESC LIMIT $2`,
    [days, limit],
  );
}

/** One more visit to the public page today from `source`. */
export async function recordSiteView(db: Db, source: string): Promise<void> {
  await db.query(
    `INSERT INTO site_views (day, source, views) VALUES ((now() AT TIME ZONE 'America/Sao_Paulo')::date, $1, 1)
     ON CONFLICT (day, source) DO UPDATE SET views = site_views.views + 1`,
    [source],
  );
}

/** Live deals of the last `days`, most clicked first (discount breaks ties). */
export async function topDealsForRoundup(db: Db, days: number, limit: number): Promise<number[]> {
  const rows = await db.query<{ id: number }>(
    `SELECT p.id FROM posts p
     LEFT JOIN links l ON l.post_id = p.id
     LEFT JOIN clicks c ON c.code = l.code AND NOT c.is_bot
     WHERE p.status IN ('published', 'partial') AND p.deal_ended_at IS NULL AND p.kind = 'deal'
       AND p.published_at > now() - make_interval(days => $1::int)
     GROUP BY p.id, p.discount_pct, p.published_at
     ORDER BY count(c.id) DESC, p.discount_pct DESC, p.published_at DESC
     LIMIT $2`,
    [days, limit],
  );
  return rows.map((r) => r.id);
}

/** Posts in the order of `ids`. */
export async function getPostsByIds(db: Db, ids: number[]): Promise<PostRow[]> {
  if (!ids.length) return [];
  const rows = await db.query<PostRow>(`${POST_SELECT} WHERE p.id = ANY($1::int[])`, [ids]);
  const byId = new Map(rows.map((r) => [Number(r.id), r]));
  return ids.map((id) => byId.get(id)).filter((p): p is PostRow => Boolean(p));
}

export interface RoundupRow {
  id: number;
  post_ids: number[];
  status: string;
  preview_chat_id: string | null;
  preview_message_id: string | null;
}

export async function createRoundup(db: Db, postIds: number[]): Promise<number> {
  const rows = await db.query<{ id: number }>(`INSERT INTO roundups (post_ids) VALUES ($1::int[]) RETURNING id`, [postIds]);
  return (rows[0] as { id: number }).id;
}

export async function getRoundup(db: Db, id: number): Promise<RoundupRow | undefined> {
  const rows = await db.query<RoundupRow>(
    `SELECT id, post_ids, status, preview_chat_id, preview_message_id::text AS preview_message_id FROM roundups WHERE id = $1`,
    [id],
  );
  const row = rows[0];
  return row && { ...row, post_ids: row.post_ids.map(Number) };
}

export async function setRoundupPreview(db: Db, id: number, chatId: string, messageId: number): Promise<void> {
  await db.query(`UPDATE roundups SET preview_chat_id = $2, preview_message_id = $3 WHERE id = $1`, [id, chatId, messageId]);
}

/** Same idea as transition() for posts: only one caller moves it out of `from`. */
export async function transitionRoundup(db: Db, id: number, from: string, to: string): Promise<boolean> {
  const rows = await db.query(
    `UPDATE roundups SET status = $3, sent_at = CASE WHEN $3 = 'sent' THEN now() ELSE sent_at END
     WHERE id = $1 AND status = $2 RETURNING id`,
    [id, from, to],
  );
  return rows.length > 0;
}

export interface PollOption {
  slug: string;
  label: string;
}

export interface PollRow {
  id: number;
  audience: PollAudience;
  question: string;
  options: PollOption[];
  hours: number;
  status: string;
  preview_chat_id: string | null;
  preview_message_id: string | null;
  votes: number[] | null;
  winner: string | null;
  close_attempts: number;
}

const POLL_COLUMNS = `id, audience, question, options, hours, status, preview_chat_id, preview_message_id::text AS preview_message_id, votes, winner, close_attempts`;

/** A new poll waiting for the admin; older ones of the same audience still waiting expire. */
export async function createPoll(db: Db, p: { audience: PollAudience; question: string; options: PollOption[]; hours: number }): Promise<number> {
  await db.query(`UPDATE polls SET status = 'expired' WHERE audience = $1 AND status = 'pending'`, [p.audience]);
  const rows = await db.query<{ id: number }>(
    `INSERT INTO polls (audience, question, options, hours) VALUES ($1, $2, $3::text::jsonb, $4) RETURNING id`,
    [p.audience, p.question, JSON.stringify(p.options), p.hours],
  );
  return (rows[0] as { id: number }).id;
}

export async function getPoll(db: Db, id: number): Promise<PollRow | undefined> {
  return (await db.query<PollRow>(`SELECT ${POLL_COLUMNS} FROM polls WHERE id = $1`, [id]))[0];
}

/** Did a poll for `audience` reach the admin in the last `hours`? (A row whose preview never went out doesn't count.) */
export async function pollProposedSince(db: Db, audience: PollAudience, hours: number): Promise<boolean> {
  const rows = await db.query(
    `SELECT 1 FROM polls WHERE audience = $1 AND preview_message_id IS NOT NULL AND created_at > now() - make_interval(hours => $2::int) LIMIT 1`,
    [audience, hours],
  );
  return rows.length > 0;
}

export async function setPollPreview(db: Db, id: number, chatId: string, messageId: number): Promise<void> {
  await db.query(`UPDATE polls SET preview_chat_id = $2, preview_message_id = $3 WHERE id = $1`, [id, chatId, messageId]);
}

/**
 * Same idea as transition() for posts: only one caller moves a poll out of `from`.
 * A preview older than 3 days can't be sent any more (the options are a week's clicks).
 */
export async function transitionPoll(db: Db, id: number, from: string, to: string): Promise<boolean> {
  const rows = await db.query(
    `UPDATE polls SET status = $3, status_at = now(),
            sent_at = CASE WHEN $3 = 'open' THEN now() ELSE sent_at END,
            closes_at = CASE WHEN $3 = 'open' THEN now() + make_interval(hours => hours) ELSE closes_at END,
            closed_at = CASE WHEN $3 = 'closed' THEN now() ELSE closed_at END
     WHERE id = $1 AND status = $2 AND NOT ($2 = 'pending' AND $3 = 'sending' AND created_at < now() - interval '3 days') RETURNING id`,
    [id, from, to],
  );
  return rows.length > 0;
}

/** A count failed: back to open for the next hourly tick, one attempt more. */
export async function retryPollClose(db: Db, id: number): Promise<boolean> {
  const rows = await db.query(
    `UPDATE polls SET status = 'open', status_at = now(), close_attempts = close_attempts + 1 WHERE id = $1 AND status = 'closing' RETURNING id`,
    [id],
  );
  return rows.length > 0;
}

/** Polls left in sending/closing for over `minutes`: the Worker stopped halfway. */
export async function stuckPolls(db: Db, minutes: number): Promise<{ id: number; status: string }[]> {
  return db.query(
    `SELECT id, status FROM polls WHERE status IN ('sending', 'closing') AND status_at < now() - make_interval(mins => $1::int) ORDER BY id`,
    [minutes],
  );
}

export async function recordPollMessage(db: Db, pollId: number, channel: string, target: string, externalId: string | undefined): Promise<void> {
  await db.query(
    `INSERT INTO poll_messages (poll_id, channel, target, external_id) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
    [pollId, channel, target, externalId ?? null],
  );
}

export async function pollMessages(db: Db, pollId: number): Promise<{ channel: string; target: string; external_id: string | null }[]> {
  return db.query(`SELECT channel, target, external_id FROM poll_messages WHERE poll_id = $1 ORDER BY sent_at`, [pollId]);
}

export async function setPollMessageVotes(db: Db, pollId: number, channel: string, target: string, votes: number[]): Promise<void> {
  await db.query(`UPDATE poll_messages SET votes = $4::text::jsonb WHERE poll_id = $1 AND channel = $2 AND target = $3`, [pollId, channel, target, JSON.stringify(votes)]);
}

export async function setPollResult(db: Db, id: number, votes: number[], winner: string | undefined): Promise<void> {
  await db.query(`UPDATE polls SET votes = $2::text::jsonb, winner = $3 WHERE id = $1`, [id, JSON.stringify(votes), winner ?? null]);
}

/** Open polls whose time is up, oldest first. */
export async function duePolls(db: Db): Promise<number[]> {
  const rows = await db.query<{ id: number }>(`SELECT id FROM polls WHERE status = 'open' AND closes_at <= now() ORDER BY closes_at`);
  return rows.map((r) => r.id);
}

/** ✅ on the result: the winner counts for `days` (closed -> applied, once; a result over a week old is stale). */
export async function applyPoll(db: Db, id: number, days: number): Promise<boolean> {
  const rows = await db.query(
    `UPDATE polls SET status = 'applied', status_at = now(), applied_until = now() + make_interval(days => $2::int)
     WHERE id = $1 AND status = 'closed' AND winner IS NOT NULL AND closed_at > now() - interval '7 days' RETURNING id`,
    [id, days],
  );
  return rows.length > 0;
}

/** The winning category the admin applied for `audience`, while it lasts (the newest one). */
export async function activePollWinner(db: Db, audience: PollAudience): Promise<string | undefined> {
  const rows = await db.query<{ winner: string }>(
    `SELECT winner FROM polls WHERE audience = $1 AND status = 'applied' AND applied_until > now() ORDER BY applied_until DESC LIMIT 1`,
    [audience],
  );
  return rows[0]?.winner;
}

/** Pending previews from the last 12h whose text is still the stock template. */
export async function pendingTemplatePosts(db: Db, limit: number): Promise<PostRow[]> {
  return db.query<PostRow>(
    `${POST_SELECT} WHERE p.status = 'pending' AND p.ai_model = 'template'
       AND p.created_at > now() - interval '12 hours'
     ORDER BY p.id DESC LIMIT $1`,
    [limit],
  );
}

export async function listQueued(db: Db): Promise<PostRow[]> {
  return db.query<PostRow>(`${POST_SELECT} WHERE p.status = 'queued' ORDER BY p.scheduled_at NULLS LAST, p.id`);
}

/** Previews still waiting for the admin: each will need a queue slot if approved. */
/** Pending previews still waiting for the admin's line after `minutes` (see review.ts). */
export async function postsAwaitingCaption(db: Db, minutes: number): Promise<number[]> {
  const rows = await db.query<{ id: number }>(
    `SELECT id FROM posts WHERE status = 'pending' AND ai_model = 'needs-admin'
       AND created_at < now() - make_interval(mins => $1::int) ORDER BY id LIMIT 20`,
    [minutes],
  );
  return rows.map((r) => Number(r.id));
}

export async function countPending(db: Db): Promise<number> {
  const rows = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM posts WHERE status = 'pending'`);
  return rows[0]?.n ?? 0;
}

/** The last post that went out or is waiting to: the next one is spaced from it. */
export async function queueTail(db: Db): Promise<Date | null> {
  const rows = await db.query<{ last: string | null }>(
    `SELECT to_char(greatest(max(scheduled_at) FILTER (WHERE status = 'queued' AND NOT schedule_by_admin), max(published_at))
                    AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS last
     FROM posts`,
  );
  return rows[0]?.last ? new Date(rows[0].last) : null;
}

export async function setSchedule(db: Db, postId: number, at: Date | null, byAdmin = false): Promise<void> {
  await db.query(`UPDATE posts SET scheduled_at = $2::timestamptz, schedule_by_admin = $3 WHERE id = $1`, [postId, at?.toISOString() ?? null, byAdmin]);
}

const BRT_DAY = `(created_at AT TIME ZONE 'America/Sao_Paulo')::date = (now() AT TIME ZONE 'America/Sao_Paulo')::date`;
const BRT_MONTH = `date_trunc('month', created_at AT TIME ZONE 'America/Sao_Paulo') = date_trunc('month', now() AT TIME ZONE 'America/Sao_Paulo')`;

export interface XUsage {
  /** X posts made today (Brasília), per store of the product. */
  postsToday: number;
  byStoreToday: Record<string, number>;
  spentTodayUsd: number;
  spentMonthUsd: number;
  postsMonth: number;
  repliesMonth: number;
}

export async function xUsage(db: Db): Promise<XUsage> {
  const [totals] = await db.query<{ posts_today: number; spent_today: string; spent_month: string; posts_month: number; replies_month: number }>(
    `SELECT count(*) FILTER (WHERE kind = 'post' AND ${BRT_DAY})::int AS posts_today,
            coalesce(sum(cost_usd) FILTER (WHERE ${BRT_DAY}), 0)::text AS spent_today,
            coalesce(sum(cost_usd) FILTER (WHERE ${BRT_MONTH}), 0)::text AS spent_month,
            count(*) FILTER (WHERE kind = 'post' AND ${BRT_MONTH})::int AS posts_month,
            count(*) FILTER (WHERE kind = 'reply' AND ${BRT_MONTH})::int AS replies_month
     FROM x_usage`,
  );
  const stores = await db.query<{ marketplace: string; n: number }>(
    `SELECT pr.marketplace, count(*)::int AS n FROM x_usage u
     JOIN posts p ON p.id = u.post_id JOIN products pr ON pr.id = p.product_id
     WHERE u.kind = 'post' AND (u.created_at AT TIME ZONE 'America/Sao_Paulo')::date = (now() AT TIME ZONE 'America/Sao_Paulo')::date
     GROUP BY pr.marketplace`,
  );
  return {
    postsToday: totals?.posts_today ?? 0,
    byStoreToday: Object.fromEntries(stores.map((s) => [s.marketplace, s.n])),
    spentTodayUsd: Number(totals?.spent_today ?? 0),
    spentMonthUsd: Number(totals?.spent_month ?? 0),
    postsMonth: totals?.posts_month ?? 0,
    repliesMonth: totals?.replies_month ?? 0,
  };
}

/** `post` / `reply` belong to a deal; `poll` / `read` (the weekly poll and its result) have no post. */
export async function recordXUsage(db: Db, postId: number | null, kind: "post" | "reply" | "poll" | "read", costUsd: number): Promise<void> {
  await db.query(`INSERT INTO x_usage (post_id, kind, cost_usd) VALUES ($1, $2, $3)`, [postId, kind, costUsd]);
}

/** One row per AI call; see migrations/015_ai_calls.sql. */
export async function recordAiCall(db: Db, c: AiCall & { runtime: string }): Promise<void> {
  await db.query(
    `INSERT INTO ai_calls (task, model, ms, outcome, runtime, post_id, attempts) VALUES ($1, $2, $3, $4, $5, $6, $7::text::jsonb)`,
    [c.task, c.model, c.ms, c.outcome, c.runtime, c.postId ?? null, JSON.stringify(c.attempts)],
  );
}

export interface AiUsage {
  task: string;
  model: string;
  calls: number;
  ok: number;
  p50_ms: number;
  p90_ms: number;
}

/** Every try of every model, per task, in the window: how often it delivered, and how fast. */
export async function aiUsage(db: Db, r: DashboardRange): Promise<AiUsage[]> {
  return db.query<AiUsage>(
    `SELECT c.task, a.model, count(*)::int AS calls,
            count(*) FILTER (WHERE a.outcome = 'ok')::int AS ok,
            round(percentile_cont(0.5) WITHIN GROUP (ORDER BY a.ms))::int AS p50_ms,
            round(percentile_cont(0.9) WITHIN GROUP (ORDER BY a.ms))::int AS p90_ms
     FROM ai_calls c CROSS JOIN LATERAL jsonb_to_recordset(c.attempts) AS a(model text, ms int, outcome text)
     WHERE ${inWindow("c.at")}
     GROUP BY c.task, a.model ORDER BY c.task, calls DESC LIMIT 30`,
    windowParams(r),
  );
}

export async function recordJoin(db: Db, chatId: string, userHash: string, linkName: string): Promise<void> {
  await db.query(`INSERT INTO member_joins (chat_id, user_hash, link_name) VALUES ($1, $2, $3)`, [chatId, userHash, linkName]);
}

/** Closes the member's latest open join in that chat. */
export async function recordLeave(db: Db, chatId: string, userHash: string): Promise<void> {
  await db.query(
    `UPDATE member_joins SET left_at = now()
     WHERE id = (SELECT id FROM member_joins WHERE chat_id = $1 AND user_hash = $2 AND left_at IS NULL ORDER BY joined_at DESC LIMIT 1)`,
    [chatId, userHash],
  );
}

/** When the last post went out (any channel), or null. */
export async function lastPublishedAt(db: Db): Promise<Date | null> {
  const rows = await db.query<{ last: string | null }>(
    `SELECT to_char(max(published_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS last FROM posts`,
  );
  return rows[0]?.last ? new Date(rows[0].last) : null;
}

/** Queued posts whose time has come, oldest first. */
export async function dueQueued(db: Db, limit: number): Promise<number[]> {
  const rows = await db.query<{ id: number }>(
    `SELECT id FROM posts WHERE status = 'queued' AND scheduled_at <= now() ORDER BY scheduled_at, id LIMIT $1`,
    [limit],
  );
  return rows.map((r) => r.id);
}

export async function getOrCreateLink(
  db: Db,
  postId: number,
  channel: Channel,
  target = "",
): Promise<string> {
  const existing = await db.query<{ code: string }>(
    `SELECT code FROM links WHERE post_id = $1 AND channel = $2 AND target = $3`,
    [postId, channel, target],
  );
  if (existing[0]) return existing[0].code;
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = randomCode(7);
    const rows = await db.query<{ code: string }>(
      `INSERT INTO links (code, post_id, channel, target) VALUES ($1, $2, $3, $4)
       ON CONFLICT DO NOTHING RETURNING code`,
      [code, postId, channel, target],
    );
    if (rows[0]) return rows[0].code;
    const again = await db.query<{ code: string }>(
      `SELECT code FROM links WHERE post_id = $1 AND channel = $2 AND target = $3`,
      [postId, channel, target],
    );
    if (again[0]) return again[0].code;
  }
  throw new Error("Could not allocate a link code");
}

export interface LinkTarget {
  code: string;
  channel: Channel;
  post_id: number;
  affiliate_url: string;
}

export async function resolveLink(db: Db, code: string): Promise<LinkTarget | undefined> {
  const rows = await db.query<LinkTarget>(
    `SELECT l.code, l.channel, l.post_id, p.affiliate_url
     FROM links l JOIN posts p ON p.id = l.post_id WHERE l.code = $1`,
    [code],
  );
  return rows[0];
}

export async function recordClick(
  db: Db,
  click: { code: string; isBot: boolean; country?: string; userAgent?: string; referer?: string; ipHash?: string },
): Promise<void> {
  await db.query(
    `INSERT INTO clicks (code, is_bot, country, user_agent, referer, ip_hash) VALUES ($1, $2, $3, $4, $5, $6)`,
    [
      click.code,
      click.isBot,
      click.country ?? null,
      click.userAgent?.slice(0, 300) ?? null,
      click.referer?.slice(0, 300) ?? null,
      click.ipHash ?? null,
    ],
  );
}

export async function recordPublication(
  db: Db,
  p: { postId: number; channel: Channel; target: string; status: "sent" | "failed" | "manual"; externalId?: string; error?: string },
): Promise<void> {
  await db.query(
    `INSERT INTO publications (post_id, channel, target, status, external_id, error) VALUES ($1, $2, $3, $4, $5, $6)`,
    [p.postId, p.channel, p.target, p.status, p.externalId ?? null, p.error?.slice(0, 500) ?? null],
  );
}

/** "channel:target" of every delivery that already worked, so a retry never sends twice. */
export async function deliveredTargets(db: Db, postId: number): Promise<Set<string>> {
  const rows = await db.query<{ channel: string; target: string }>(
    `SELECT DISTINCT channel, target FROM publications WHERE post_id = $1 AND status IN ('sent', 'manual')`,
    [postId],
  );
  return new Set(rows.map((r) => `${r.channel}:${r.target}`));
}

/** One more login attempt from this address; returns how many it made in the current window. Atomic. */
export async function countLoginAttempt(db: Db, addressHash: string, windowMinutes: number): Promise<number> {
  const expired = `admin_login_attempts.window_start < now() - make_interval(mins => $2::int)`;
  const rows = await db.query<{ attempts: number }>(
    `INSERT INTO admin_login_attempts (address_hash, attempts) VALUES ($1, 1)
     ON CONFLICT (address_hash) DO UPDATE
       SET attempts = CASE WHEN ${expired} THEN 1 ELSE LEAST(admin_login_attempts.attempts + 1, 1000) END,
           window_start = CASE WHEN ${expired} THEN now() ELSE admin_login_attempts.window_start END
     RETURNING attempts`,
    [addressHash, windowMinutes],
  );
  return rows[0]!.attempts;
}

export async function resetLoginAttempts(db: Db, addressHash: string): Promise<void> {
  await db.query(`UPDATE admin_login_attempts SET attempts = 0 WHERE address_hash = $1`, [addressHash]);
}

// ---------- /admin dashboard (src/admin/): read-only, every window is [start, end) ----------

/** The time window of a dashboard query, and how its rows are bucketed. */
export interface DashboardRange {
  start: Date;
  end: Date;
  prevStart: Date;
  prevEnd: Date;
  unit: "hour" | "day";
}

/**
 * A person's click, with BOT_UA in parameter `$n`: saved as one, or saved as a robot and not one by
 * BOT_UA (the filter older clicks went through took X's and Telegram's in-app browsers for robots).
 * A user-agent cut at 300 characters stays as saved: the robot's word may be in the part we lost.
 */
const personClick = (n: number) =>
  `(NOT c.is_bot OR (c.user_agent <> '' AND length(c.user_agent) < 300 AND c.user_agent !~* $${n}))`;

/** "web" links handed out to AI assistants are a channel of their own on the dashboard. */
const DASHBOARD_CHANNEL = `CASE WHEN l.channel = 'web' AND l.target = 'ai' THEN 'ai' ELSE l.channel END`;

// $1 and $2 are always the window, $3 the bucket's format where there is one.
const inWindow = (column: string) => `${column} >= $1::timestamptz AND ${column} < $2::timestamptz`;
const bucketOf = (column: string) => `to_char(${column} AT TIME ZONE 'America/Sao_Paulo', $3::text)`;
const windowParams = (r: DashboardRange) => [r.start.toISOString(), r.end.toISOString()];
const bucketParams = (r: DashboardRange) => [...windowParams(r), r.unit === "hour" ? "YYYY-MM-DD HH24" : "YYYY-MM-DD"];

export interface SeriesPoint {
  bucket: string;
  series: string;
  value: number;
}

export interface DashboardTotals {
  clicks: number;
  clicks_prev: number;
  people: number;
  people_prev: number;
  posts: number;
  posts_prev: number;
  joins: number;
  joins_prev: number;
  leaves: number;
  x_usd: number;
  x_usd_prev: number;
  images_usd: number;
  images_usd_prev: number;
  /** This calendar month, whatever the period: what the budgets are measured against. */
  x_month_usd: number;
  images_month_usd: number;
}

export async function dashboardTotals(db: Db, r: DashboardRange): Promise<DashboardTotals> {
  const before = (column: string) => `${column} >= $3::timestamptz AND ${column} < $4::timestamptz`;
  const either = (column: string) => `((${inWindow(column)}) OR (${before(column)}))`;
  const rows = await db.query<DashboardTotals>(
    `SELECT * FROM
      (SELECT count(*) FILTER (WHERE ${inWindow("c.clicked_at")})::int AS clicks,
              count(*) FILTER (WHERE ${before("c.clicked_at")})::int AS clicks_prev,
              count(DISTINCT c.ip_hash) FILTER (WHERE ${inWindow("c.clicked_at")})::int AS people,
              count(DISTINCT c.ip_hash) FILTER (WHERE ${before("c.clicked_at")})::int AS people_prev
       FROM clicks c WHERE ${either("c.clicked_at")} AND ${personClick(5)}) click_totals,
      (SELECT count(*) FILTER (WHERE ${inWindow("published_at")})::int AS posts,
              count(*) FILTER (WHERE ${before("published_at")})::int AS posts_prev
       FROM posts WHERE status IN ('published', 'partial') AND ${either("published_at")}) post_totals,
      (SELECT count(*) FILTER (WHERE ${inWindow("joined_at")})::int AS joins,
              count(*) FILTER (WHERE ${before("joined_at")})::int AS joins_prev,
              count(*) FILTER (WHERE ${inWindow("left_at")})::int AS leaves
       FROM member_joins) member_totals,
      (SELECT coalesce(sum(cost_usd) FILTER (WHERE ${inWindow("created_at")}), 0)::float8 AS x_usd,
              coalesce(sum(cost_usd) FILTER (WHERE ${before("created_at")}), 0)::float8 AS x_usd_prev,
              coalesce(sum(cost_usd) FILTER (WHERE ${BRT_MONTH}), 0)::float8 AS x_month_usd
       FROM x_usage) x_totals,
      (SELECT coalesce(sum(cost_usd) FILTER (WHERE ${inWindow("created_at")}), 0)::float8 AS images_usd,
              coalesce(sum(cost_usd) FILTER (WHERE ${before("created_at")}), 0)::float8 AS images_usd_prev,
              coalesce(sum(cost_usd) FILTER (WHERE ${BRT_MONTH}), 0)::float8 AS images_month_usd
       FROM image_usage) image_totals`,
    [...windowParams(r), r.prevStart.toISOString(), r.prevEnd.toISOString(), BOT_UA.source],
  );
  return rows[0]!;
}

export async function clickSeries(db: Db, r: DashboardRange): Promise<SeriesPoint[]> {
  return db.query<SeriesPoint>(
    `SELECT ${bucketOf("c.clicked_at")} AS bucket, ${DASHBOARD_CHANNEL} AS series, count(*)::int AS value
     FROM clicks c JOIN links l ON l.code = c.code
     WHERE ${inWindow("c.clicked_at")} AND ${personClick(4)}
     GROUP BY 1, 2`,
    [...bucketParams(r), BOT_UA.source],
  );
}

/** Series "deal" / "coupon". */
export async function postSeries(db: Db, r: DashboardRange): Promise<SeriesPoint[]> {
  return db.query<SeriesPoint>(
    `SELECT ${bucketOf("published_at")} AS bucket, kind AS series, count(*)::int AS value
     FROM posts WHERE status IN ('published', 'partial') AND ${inWindow("published_at")}
     GROUP BY 1, 2`,
    bucketParams(r),
  );
}

/** Series "joined" / "left". */
export async function memberSeries(db: Db, r: DashboardRange): Promise<SeriesPoint[]> {
  return db.query<SeriesPoint>(
    `SELECT ${bucketOf("moved_at")} AS bucket, series, count(*)::int AS value
     FROM (SELECT joined_at AS moved_at, 'joined' AS series FROM member_joins WHERE ${inWindow("joined_at")}
           UNION ALL
           SELECT left_at, 'left' FROM member_joins WHERE ${inWindow("left_at")}) moves
     GROUP BY 1, 2`,
    bucketParams(r),
  );
}

/** Series "x" / "images", in US dollars. */
export async function costSeries(db: Db, r: DashboardRange): Promise<SeriesPoint[]> {
  return db.query<SeriesPoint>(
    `SELECT ${bucketOf("created_at")} AS bucket, series, sum(cost_usd)::float8 AS value
     FROM (SELECT created_at, cost_usd, 'x' AS series FROM x_usage WHERE ${inWindow("created_at")}
           UNION ALL
           SELECT created_at, cost_usd, 'images' FROM image_usage WHERE ${inWindow("created_at")}) spend
     GROUP BY 1, 2`,
    bucketParams(r),
  );
}

export interface CostLine {
  area: "x" | "images";
  /** The X call's kind, or the image model. */
  item: string;
  calls: number;
  usd: number;
}

export async function costLines(db: Db, r: DashboardRange): Promise<CostLine[]> {
  return db.query<CostLine>(
    `SELECT 'x' AS area, kind AS item, count(*)::int AS calls, sum(cost_usd)::float8 AS usd
     FROM x_usage WHERE ${inWindow("created_at")} GROUP BY kind
     UNION ALL
     SELECT 'images', model, count(*)::int, sum(cost_usd)::float8
     FROM image_usage WHERE ${inWindow("created_at")} GROUP BY model
     ORDER BY usd DESC, calls DESC`,
    windowParams(r),
  );
}

export interface DealRow {
  id: number;
  title: string;
  marketplace: Marketplace;
  price_cents: number;
  original_price_cents: number | null;
  discount_pct: number;
  ended: boolean;
  /** Brasília, "DD/MM/YY HH:MI". */
  published: string | null;
}

const DEAL_ROW = `p.id, pr.title, pr.marketplace, p.price_cents, p.original_price_cents, p.discount_pct,
            (p.deal_ended_at IS NOT NULL) AS ended,
            to_char(p.published_at AT TIME ZONE 'America/Sao_Paulo', 'DD/MM/YY HH24:MI') AS published`;

/** Every deal clicked in the window (whenever it was posted), most clicked first. */
export async function clickedDeals(db: Db, r: DashboardRange): Promise<(DealRow & { clicks: number; people: number })[]> {
  return db.query<DealRow & { clicks: number; people: number }>(
    `SELECT ${DEAL_ROW}, totals.clicks, totals.people
     FROM (SELECT l.post_id, count(*)::int AS clicks, count(DISTINCT c.ip_hash)::int AS people
           FROM clicks c JOIN links l ON l.code = c.code
           WHERE ${inWindow("c.clicked_at")} AND ${personClick(3)}
           GROUP BY l.post_id) totals
     JOIN posts p ON p.id = totals.post_id JOIN products pr ON pr.id = p.product_id
     WHERE p.kind = 'deal'
     ORDER BY totals.clicks DESC, totals.people DESC, p.id DESC`,
    [...windowParams(r), BOT_UA.source],
  );
}

export interface UnclickedDeal extends DealRow {
  /** Posted less than 24 hours ago: too soon to call it a failure. */
  too_new: boolean;
  /** How many there are in its group (too new or not), since the list is cut. */
  total: number;
  /** Channels it went to, comma separated. */
  channels: string;
}

/**
 * Deals posted in the window that no person ever clicked, newest first, at most `limit` per group
 * (too new or not), and how many posted deals are old enough to judge.
 */
export async function unclickedDeals(db: Db, r: DashboardRange, limit: number): Promise<{ judged: number; deals: UnclickedDeal[] }> {
  const posted = `p.kind = 'deal' AND p.status IN ('published', 'partial') AND ${inWindow("p.published_at")}`;
  const [summary, deals] = await Promise.all([
    db.query<{ judged: number }>(
      `SELECT count(*)::int AS judged FROM posts p WHERE ${posted} AND p.published_at <= now() - interval '24 hours'`,
      windowParams(r),
    ),
    db.query<UnclickedDeal>(
      `WITH unclicked AS (
         SELECT p.id, p.published_at, p.published_at > now() - interval '24 hours' AS too_new
         FROM posts p
         WHERE ${posted}
           AND NOT EXISTS (SELECT 1 FROM links l JOIN clicks c ON c.code = l.code WHERE l.post_id = p.id AND ${personClick(3)})
       ), ranked AS (
         SELECT id, too_new, count(*) OVER (PARTITION BY too_new)::int AS total,
                row_number() OVER (PARTITION BY too_new ORDER BY published_at DESC, id DESC) AS n
         FROM unclicked
       )
       SELECT ${DEAL_ROW}, u.too_new, u.total,
              coalesce((SELECT string_agg(DISTINCT pb.channel, ',') FROM publications pb
                        WHERE pb.post_id = p.id AND pb.status IN ('sent', 'manual')), '') AS channels
       FROM ranked u JOIN posts p ON p.id = u.id JOIN products pr ON pr.id = p.product_id
       WHERE u.n <= $4
       ORDER BY p.published_at DESC, p.id DESC`,
      [...windowParams(r), BOT_UA.source, limit],
    ),
  ]);
  return { judged: summary[0]?.judged ?? 0, deals };
}

/** Clicks and people per channel; `target` is null on the channel's own total (people don't add up). */
export async function channelClicks(db: Db, r: DashboardRange): Promise<{ channel: string; target: string | null; clicks: number; people: number }[]> {
  return db.query<{ channel: string; target: string | null; clicks: number; people: number }>(
    `SELECT channel, target, count(*)::int AS clicks, count(DISTINCT ip_hash)::int AS people
     FROM (SELECT ${DASHBOARD_CHANNEL} AS channel, l.target, c.ip_hash
           FROM clicks c JOIN links l ON l.code = c.code
           WHERE ${inWindow("c.clicked_at")} AND ${personClick(3)}) person_clicks
     GROUP BY GROUPING SETS ((channel), (channel, target))
     ORDER BY clicks DESC`,
    [...windowParams(r), BOT_UA.source],
  );
}

/** Posts delivered per channel (sent, or handed to the admin as a share button); `target` null = the channel's total. */
export async function channelPosts(db: Db, r: DashboardRange): Promise<{ channel: string; target: string | null; posts: number }[]> {
  return db.query<{ channel: string; target: string | null; posts: number }>(
    `SELECT channel, target, count(DISTINCT post_id)::int AS posts
     FROM publications
     WHERE status IN ('sent', 'manual') AND ${inWindow("created_at")}
     GROUP BY GROUPING SETS ((channel), (channel, target))`,
    windowParams(r),
  );
}

/** The site's clicks per ?src= and bucket ('' = direct). */
export async function sourceSeries(db: Db, r: DashboardRange): Promise<SeriesPoint[]> {
  return db.query<SeriesPoint>(
    `SELECT ${bucketOf("c.clicked_at")} AS bucket, l.target AS series, count(*)::int AS value
     FROM clicks c JOIN links l ON l.code = c.code
     WHERE l.channel = 'web' AND ${inWindow("c.clicked_at")} AND ${personClick(4)}
     GROUP BY 1, 2`,
    [...bucketParams(r), BOT_UA.source],
  );
}

/** site_views is per day, so this takes the window's first and last day. */
export async function sourceViews(db: Db, from: string, to: string): Promise<{ source: string; views: number }[]> {
  return db.query<{ source: string; views: number }>(
    `SELECT source, sum(views)::int AS views FROM site_views WHERE day BETWEEN $1::date AND $2::date GROUP BY source`,
    [from, to],
  );
}

export interface InviteRow {
  link_name: string;
  joins: number;
  leaves: number;
  stayed7: number;
  old7: number;
}

/** Joins in the window per invite link and their 7-day retention. */
export async function inviteJoins(db: Db, r: DashboardRange): Promise<InviteRow[]> {
  return db.query<InviteRow>(
    `SELECT link_name,
            count(*)::int AS joins,
            count(*) FILTER (WHERE left_at IS NOT NULL)::int AS leaves,
            count(*) FILTER (WHERE joined_at <= now() - interval '7 days'
                               AND (left_at IS NULL OR left_at > joined_at + interval '7 days'))::int AS stayed7,
            count(*) FILTER (WHERE joined_at <= now() - interval '7 days')::int AS old7
     FROM member_joins WHERE ${inWindow("joined_at")}
     GROUP BY link_name ORDER BY joins DESC, link_name`,
    windowParams(r),
  );
}

// ---------- Categories in SQL ----------

/**
 * `categoryOf` for many titles at once, inside Postgres: the Worker has 10 ms of CPU and a title costs
 * it about 6 µs, so a busy quarter wouldn't fit. The words and the rules' order come from CATEGORIES
 * (`CATEGORY_PHRASES`); test/insights.test.ts checks both give the same answer.
 *
 * Returns the CTEs `category_phrases` and `categorized (id, marketplace, slug)`, slug '' = none,
 * for the posts whose ids `postIds` selects; parameter `$n` is CATEGORY_PHRASES as JSON.
 */
const categorizedPosts = (n: number, postIds: string) => `
  category_phrases AS MATERIALIZED (
    SELECT * FROM jsonb_to_recordset($${n}::text::jsonb) AS x(phrase text, slug text, ord int, veto boolean)
  ),
  titled AS MATERIALIZED (
    SELECT p.id, pr.marketplace, ${foldedTitle("pr.title")} AS words
    FROM posts p JOIN products pr ON pr.id = p.product_id
    WHERE p.kind = 'deal' AND p.id IN (${postIds})
  ),
  categorized AS MATERIALIZED (
    SELECT t.id, t.marketplace, coalesce((${CATEGORY_OF_WORDS}), '') AS slug
    FROM titled t
  )`;

/** normalizeWords, plus categoryOf's "manga longa" rule, with a space at both ends. */
function foldedTitle(column: string): string {
  const plain = `btrim(regexp_replace(lower(regexp_replace(normalize(${column}, NFD), '[\\u0300-\\u036f]', '', 'g')), '[^a-z0-9]+', ' ', 'g'))`;
  return `' ' || btrim(regexp_replace(regexp_replace(${plain}, '\\mmanga (longa|curta)\\M', ' ', 'g'), ' +', ' ', 'g')) || ' '`;
}

/** The earliest phrase wins, then the longer one, then CATEGORIES' order; a vetoed category steps aside. */
const CATEGORY_OF_WORDS = `
      SELECT w.slug FROM category_phrases w
      WHERE NOT w.veto AND strpos(t.words, w.phrase) > 0
        AND NOT EXISTS (SELECT 1 FROM category_phrases v WHERE v.veto AND v.slug = w.slug AND strpos(t.words, v.phrase) > 0)
      ORDER BY strpos(t.words, w.phrase), length(w.phrase) DESC, w.ord
      LIMIT 1`;

/** The category of each title, '' = none (what the dashboard and the polls count with). */
export async function categoriesOfTitles(db: Db, titles: string[]): Promise<string[]> {
  const rows = await db.query<{ slug: string }>(
    `WITH category_phrases AS MATERIALIZED (
       SELECT * FROM jsonb_to_recordset($2::text::jsonb) AS x(phrase text, slug text, ord int, veto boolean)
     ), t AS (
       SELECT i, ${foldedTitle("title")} AS words
       FROM jsonb_array_elements_text($1::text::jsonb) WITH ORDINALITY AS list(title, i)
     )
     SELECT coalesce((${CATEGORY_OF_WORDS}), '') AS slug FROM t ORDER BY i`,
    [JSON.stringify(titles), CATEGORY_PHRASES],
  );
  return rows.map((r) => r.slug);
}

/** One category in one store. */
export interface CategoryCount {
  slug: string;
  marketplace: Marketplace;
  clicks: number;
  posts: number;
}

/**
 * What the poll options come from: deals published in the last `days`, per category and store, with
 * the clicks people gave their links on `channels` in those days (robots out, like /admin counts them).
 */
export async function pollCategoryClicks(db: Db, channels: string[], days: number): Promise<CategoryCount[]> {
  return db.query<CategoryCount>(
    `WITH recent AS MATERIALIZED (
       SELECT p.id FROM posts p
       WHERE p.kind = 'deal' AND p.status IN ('published', 'partial') AND p.published_at > now() - make_interval(days => $1::int)
     ), ${categorizedPosts(4, "SELECT id FROM recent")},
     post_clicks AS MATERIALIZED (
       SELECT l.post_id, count(*) AS n
       FROM clicks c JOIN links l ON l.code = c.code
       WHERE l.post_id IN (SELECT id FROM recent) AND l.channel = ANY($2::text[])
         AND c.clicked_at > now() - make_interval(days => $1::int) AND ${personClick(3)}
       GROUP BY l.post_id
     )
     SELECT k.slug, k.marketplace, coalesce(sum(pc.n), 0)::int AS clicks, count(*)::int AS posts
     FROM categorized k LEFT JOIN post_clicks pc ON pc.post_id = k.id
     GROUP BY k.slug, k.marketplace`,
    [days, channels, BOT_UA.source, CATEGORY_PHRASES],
  );
}

export interface CategoryClicks {
  slug: string;
  marketplace: Marketplace;
  channel: string;
  clicks: number;
  clicks_prev: number;
}

/** Deal clicks per category, store and channel, in the window and in the one before. */
export async function categoryClicks(db: Db, r: DashboardRange): Promise<CategoryClicks[]> {
  const before = `c.clicked_at >= $3::timestamptz AND c.clicked_at < $4::timestamptz`;
  return db.query<CategoryClicks>(
    `WITH activity AS MATERIALIZED (
       SELECT l.post_id, ${DASHBOARD_CHANNEL} AS channel,
              count(*) FILTER (WHERE ${inWindow("c.clicked_at")}) AS clicks,
              count(*) FILTER (WHERE ${before}) AS clicks_prev
       FROM clicks c JOIN links l ON l.code = c.code
       WHERE ((${inWindow("c.clicked_at")}) OR (${before})) AND ${personClick(5)}
       GROUP BY 1, 2
     ), ${categorizedPosts(6, "SELECT post_id FROM activity")}
     SELECT k.slug, k.marketplace, a.channel, sum(a.clicks)::int AS clicks, sum(a.clicks_prev)::int AS clicks_prev
     FROM activity a JOIN categorized k ON k.id = a.post_id
     GROUP BY 1, 2, 3`,
    [...windowParams(r), r.prevStart.toISOString(), r.prevEnd.toISOString(), BOT_UA.source, CATEGORY_PHRASES],
  );
}

export interface CategoryPosts {
  slug: string;
  marketplace: Marketplace;
  posts: number;
  /** Of those, how many a person ever clicked. */
  clicked: number;
}

/** Deals posted in the window per category and store. */
export async function categoryPosts(db: Db, r: DashboardRange): Promise<CategoryPosts[]> {
  return db.query<CategoryPosts>(
    `WITH posted AS MATERIALIZED (
       SELECT p.id,
              EXISTS (SELECT 1 FROM links l JOIN clicks c ON c.code = l.code WHERE l.post_id = p.id AND ${personClick(3)}) AS clicked
       FROM posts p
       WHERE p.kind = 'deal' AND p.status IN ('published', 'partial') AND ${inWindow("p.published_at")}
     ), ${categorizedPosts(4, "SELECT id FROM posted")}
     SELECT k.slug, k.marketplace, count(*)::int AS posts, count(*) FILTER (WHERE d.clicked)::int AS clicked
     FROM posted d JOIN categorized k ON k.id = d.id
     GROUP BY 1, 2`,
    [...windowParams(r), BOT_UA.source, CATEGORY_PHRASES],
  );
}

/** Deal clicks per chart point (0 = the window's first `stepSeconds`): a category or a store in `key`. */
export async function categoryTrend(
  db: Db,
  r: DashboardRange,
  stepSeconds: number,
): Promise<{ point: number; by: "category" | "store"; key: string; clicks: number }[]> {
  return db.query<{ point: number; by: "category" | "store"; key: string; clicks: number }>(
    `WITH activity AS MATERIALIZED (
       SELECT l.post_id, floor(extract(epoch FROM c.clicked_at - $1::timestamptz) / $3::int)::int AS point, count(*) AS n
       FROM clicks c JOIN links l ON l.code = c.code
       WHERE ${inWindow("c.clicked_at")} AND ${personClick(4)}
       GROUP BY 1, 2
     ), ${categorizedPosts(5, "SELECT post_id FROM activity")}
     SELECT a.point, CASE WHEN GROUPING(k.slug) = 0 THEN 'category' ELSE 'store' END AS by,
            CASE WHEN GROUPING(k.slug) = 0 THEN k.slug ELSE k.marketplace END AS key,
            sum(a.n)::int AS clicks
     FROM activity a JOIN categorized k ON k.id = a.post_id
     GROUP BY GROUPING SETS ((a.point, k.slug), (a.point, k.marketplace))`,
    [...windowParams(r), stepSeconds, BOT_UA.source, CATEGORY_PHRASES],
  );
}

// ---------- Polls on the dashboard ----------

export interface PollReport {
  id: number;
  audience: PollAudience;
  options: PollOption[];
  status: string;
  votes: number[] | null;
  winner: string | null;
  close_attempts: number;
  /** Brasília, "DD/MM HH:MI". */
  created: string;
  sent: string | null;
  closes: string | null;
  closed: string | null;
  applied_until: string | null;
  /** A preview over 3 days old, which can't be sent any more. */
  stale_preview: boolean;
  /** A result over a week old, which can't be applied any more. */
  stale_result: boolean;
  places: { channel: string; target: string; votes: number[] | null }[];
}

const BRT_MINUTE = (column: string) => `to_char(${column} AT TIME ZONE 'America/Sao_Paulo', 'DD/MM HH24:MI')`;

/** Polls of the window (by their last milestone), plus any still under way whenever it started. */
export async function pollReports(db: Db, r: DashboardRange, limit: number): Promise<PollReport[]> {
  return db.query<PollReport>(
    `SELECT p.id, p.audience, p.options, p.status, p.votes, p.winner, p.close_attempts,
            ${BRT_MINUTE("p.created_at")} AS created, ${BRT_MINUTE("p.sent_at")} AS sent,
            ${BRT_MINUTE("p.closes_at")} AS closes, ${BRT_MINUTE("p.closed_at")} AS closed,
            ${BRT_MINUTE("p.applied_until")} AS applied_until,
            (p.status = 'pending' AND p.created_at < now() - interval '3 days') AS stale_preview,
            coalesce(p.status = 'closed' AND p.closed_at < now() - interval '7 days', false) AS stale_result,
            coalesce((SELECT jsonb_agg(jsonb_build_object('channel', m.channel, 'target', m.target, 'votes', m.votes) ORDER BY m.sent_at)
                      FROM poll_messages m WHERE m.poll_id = p.id), '[]'::jsonb) AS places
     FROM polls p
     WHERE (${inWindow("coalesce(p.closed_at, p.sent_at, p.created_at)")})
        OR p.status IN ('sending', 'open', 'closing')
        OR (p.status = 'pending' AND p.created_at > now() - interval '3 days')
     ORDER BY p.id DESC LIMIT $3`,
    [...windowParams(r), limit],
  );
}

/** Each audience's winner in effect now: the same one activePollWinner steers with. */
export async function activeWinners(db: Db): Promise<{ audience: PollAudience; winner: string; until: string }[]> {
  return db.query<{ audience: PollAudience; winner: string; until: string }>(
    `SELECT DISTINCT ON (audience) audience, winner, ${BRT_MINUTE("applied_until")} AS until
     FROM polls WHERE status = 'applied' AND applied_until > now()
     ORDER BY audience, applied_until DESC`,
  );
}

/** Polls that didn't go out or couldn't be counted in the window, plus any stuck now. */
export async function pollProblems(db: Db, r: DashboardRange): Promise<{ id: number; audience: PollAudience; problem: "failed" | "stuck" | "uncounted"; at: string }[]> {
  return db.query<{ id: number; audience: PollAudience; problem: "failed" | "stuck" | "uncounted"; at: string }>(
    `SELECT id, audience, problem, ${BRT_MINUTE("happened")} AS at
     FROM (
       SELECT id, audience, 'failed' AS problem, status_at AS happened
       FROM polls WHERE status = 'failed' AND ${inWindow("status_at")}
       UNION ALL
       SELECT id, audience, 'stuck', status_at
       FROM polls WHERE (status IN ('sending', 'closing') AND status_at < now() - interval '70 minutes')
                     OR (status = 'open' AND closes_at < now() - interval '4 hours')
       UNION ALL
       SELECT p.id, p.audience, 'uncounted', p.closed_at
       FROM polls p
       WHERE ${inWindow("p.closed_at")} AND p.close_attempts > 0
         AND EXISTS (SELECT 1 FROM poll_messages m
                     WHERE m.poll_id = p.id AND m.channel IN ('telegram', 'x') AND m.external_id IS NOT NULL AND m.votes IS NULL)
     ) problems
     ORDER BY happened DESC`,
    windowParams(r),
  );
}

// ---------- Health: search runs, photos, deliveries ----------

/** Opens the run's row; a run killed halfway leaves it 'running'. */
export async function startCollectRun(db: Db): Promise<number> {
  const rows = await db.query<{ id: number }>(`INSERT INTO collect_runs DEFAULT VALUES RETURNING id`);
  return rows[0]!.id;
}

export interface CollectRunEnd {
  status: "ok" | "warnings" | "failed";
  found: number;
  previews: number;
  autoApproved: number;
  expired: number;
  ended: number;
  healed: number;
  pollWinner?: string;
  sources: { name: string; found: number; ms: number; error?: string }[];
  skipped: Record<string, number>;
  steps: Record<string, number>;
  errors: string[];
}

export async function finishCollectRun(db: Db, id: number, run: CollectRunEnd): Promise<void> {
  await db.query(
    `UPDATE collect_runs
     SET finished_at = now(), status = $2, found = $3, previews = $4, auto_approved = $5, expired = $6, ended = $7, healed = $8,
         poll_winner = $9, sources = $10::text::jsonb, skipped = $11::text::jsonb, steps = $12::text::jsonb, errors = $13::text::jsonb
     WHERE id = $1`,
    [
      id, run.status, run.found, run.previews, run.autoApproved, run.expired, run.ended, run.healed,
      run.pollWinner ?? null,
      JSON.stringify(run.sources.map((s) => (s.error ? { ...s, error: safeError(s.error) } : s))),
      JSON.stringify(run.skipped),
      JSON.stringify(run.steps),
      JSON.stringify(run.errors.slice(0, 30).map(safeError)),
    ],
  );
}

/** One photo decision. Error texts are cleaned: backups of this table leave the database. */
export async function recordImageRun(db: Db, run: ImageReport & { source: "collect" | "job"; postId?: number; title: string }): Promise<void> {
  await db.query(
    `INSERT INTO image_runs (source, post_id, title, outcome, problem, fallback, detail, check_error, attempts)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::text::jsonb)`,
    [
      run.source,
      run.postId ?? null,
      run.title.slice(0, 200),
      run.outcome,
      run.problem ?? null,
      run.fallback ?? null,
      run.detail ? safeError(run.detail) : null,
      run.checkError ? safeError(run.checkError) : null,
      JSON.stringify(run.attempts.map((a) => (a.error ? { ...a, error: safeError(a.error) } : a))),
    ],
  );
}

export interface CollectRunRow {
  id: number;
  started: string;
  /** UTC ISO, to compare with the schedule. */
  started_iso: string;
  seconds: number | null;
  /** 'interrupted' = still 'running' after the workflow's 20-minute limit. */
  status: "running" | "interrupted" | "ok" | "warnings" | "failed";
  found: number;
  previews: number;
  auto_approved: number;
  expired: number;
  ended: number;
  healed: number;
  poll_winner: string | null;
  sources: CollectRunEnd["sources"];
  skipped: Record<string, number>;
  steps: Record<string, number>;
  errors: string[];
}

const RUN_STATUS = `CASE WHEN status = 'running' AND started_at < now() - interval '25 minutes' THEN 'interrupted' ELSE status END`;

/** The newest run, whatever the period. */
export async function lastCollectRun(db: Db): Promise<CollectRunRow | undefined> {
  const rows = await db.query<CollectRunRow>(
    `SELECT id, ${BRT_MINUTE("started_at")} AS started,
            to_char(started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS started_iso,
            round(extract(epoch FROM finished_at - started_at))::int AS seconds, ${RUN_STATUS} AS status,
            found, previews, auto_approved, expired, ended, healed, poll_winner, sources, skipped, steps, errors
     FROM collect_runs ORDER BY started_at DESC, id DESC LIMIT 1`,
  );
  return rows[0];
}

export interface CollectRunBrief {
  id: number;
  started: string;
  seconds: number | null;
  status: CollectRunRow["status"];
  found: number;
  previews: number;
  first_error: string | null;
  total: number;
  /** Failed or interrupted, in the whole window. */
  broken: number;
}

export async function collectRunList(db: Db, r: DashboardRange, limit: number): Promise<CollectRunBrief[]> {
  return db.query<CollectRunBrief>(
    `SELECT id, started, seconds, status, found, previews, first_error,
            count(*) OVER ()::int AS total,
            count(*) FILTER (WHERE status IN ('failed', 'interrupted')) OVER ()::int AS broken
     FROM (
       SELECT id, started_at, ${BRT_MINUTE("started_at")} AS started,
              round(extract(epoch FROM finished_at - started_at))::int AS seconds,
              ${RUN_STATUS} AS status, found, previews, errors->>0 AS first_error
       FROM collect_runs WHERE ${inWindow("started_at")}
     ) runs
     ORDER BY started_at DESC, id DESC LIMIT $3`,
    [...windowParams(r), limit],
  );
}

export interface ImageTotals {
  runs: number;
  /** The photo had a problem (or the admin asked): a new picture was needed. */
  needed: number;
  store: number;
  ai: number;
  branded: number;
  kept: number;
  skipped: number;
  errors: number;
  /** An AI model really ran (not just over the budget). */
  ai_tried: number;
  /** ...and none of them delivered. */
  ai_failed: number;
  check_failed: number;
  /** Brasília day of the first row ever, or null. */
  since: string | null;
}

export async function imageTotals(db: Db, r: DashboardRange): Promise<ImageTotals> {
  const tried = `attempts @? '$[*] ? (@.outcome != "budget")'`;
  const worked = `attempts @? '$[*] ? (@.outcome == "ok")'`;
  const rows = await db.query<ImageTotals>(
    `SELECT count(*)::int AS runs,
            count(*) FILTER (WHERE problem IS NOT NULL)::int AS needed,
            count(*) FILTER (WHERE outcome = 'store')::int AS store,
            count(*) FILTER (WHERE outcome = 'ai')::int AS ai,
            count(*) FILTER (WHERE outcome = 'branded')::int AS branded,
            count(*) FILTER (WHERE outcome = 'kept')::int AS kept,
            count(*) FILTER (WHERE outcome = 'skipped')::int AS skipped,
            count(*) FILTER (WHERE outcome = 'error')::int AS errors,
            count(*) FILTER (WHERE ${tried})::int AS ai_tried,
            count(*) FILTER (WHERE ${tried} AND NOT (${worked}))::int AS ai_failed,
            count(*) FILTER (WHERE check_error IS NOT NULL)::int AS check_failed,
            (SELECT to_char(min(at) AT TIME ZONE 'America/Sao_Paulo', 'DD/MM/YYYY') FROM image_runs) AS since
     FROM image_runs WHERE ${inWindow("at")}`,
    windowParams(r),
  );
  return rows[0]!;
}

export interface ImageModelUse {
  model: string;
  tries: number;
  ok: number;
  errors: number;
  rejected: number;
  over_budget: number;
  p50_ms: number | null;
  last_error: string | null;
}

/** Every try of every image model in the window. */
export async function imageModelUse(db: Db, r: DashboardRange): Promise<ImageModelUse[]> {
  return db.query<ImageModelUse>(
    `SELECT a.model,
            count(*) FILTER (WHERE a.outcome <> 'budget')::int AS tries,
            count(*) FILTER (WHERE a.outcome = 'ok')::int AS ok,
            count(*) FILTER (WHERE a.outcome = 'error')::int AS errors,
            count(*) FILTER (WHERE a.outcome = 'rejected')::int AS rejected,
            count(*) FILTER (WHERE a.outcome = 'budget')::int AS over_budget,
            round(percentile_cont(0.5) WITHIN GROUP (ORDER BY a.ms) FILTER (WHERE a.outcome <> 'budget'))::int AS p50_ms,
            (array_agg(a.error ORDER BY i.at DESC) FILTER (WHERE a.error IS NOT NULL))[1] AS last_error
     FROM image_runs i CROSS JOIN LATERAL jsonb_to_recordset(i.attempts) AS a(model text, outcome text, ms int, error text)
     WHERE ${inWindow("i.at")}
     GROUP BY a.model ORDER BY tries DESC, a.model`,
    windowParams(r),
  );
}

export async function imageFallbackReasons(db: Db, r: DashboardRange): Promise<{ reason: string; n: number }[]> {
  return db.query<{ reason: string; n: number }>(
    `SELECT coalesce(fallback, 'other') AS reason, count(*)::int AS n
     FROM image_runs WHERE outcome IN ('branded', 'kept') AND ${inWindow("at")}
     GROUP BY 1 ORDER BY 2 DESC`,
    windowParams(r),
  );
}

/** Photos per outcome and bucket, the fine ones aside. */
export async function imageSeries(db: Db, r: DashboardRange): Promise<SeriesPoint[]> {
  return db.query<SeriesPoint>(
    `SELECT ${bucketOf("at")} AS bucket, outcome AS series, count(*)::int AS value
     FROM image_runs WHERE outcome <> 'store' AND ${inWindow("at")}
     GROUP BY 1, 2`,
    bucketParams(r),
  );
}

export interface ImageProblem {
  at: string;
  post_id: number | null;
  title: string;
  outcome: string;
  fallback: string | null;
  detail: string | null;
}

export async function imageProblems(db: Db, r: DashboardRange, limit: number): Promise<ImageProblem[]> {
  return db.query<ImageProblem>(
    `SELECT ${BRT_MINUTE("i.at")} AS at, i.post_id, i.title, i.outcome, i.fallback, i.detail
     FROM image_runs i WHERE i.outcome IN ('branded', 'kept', 'skipped', 'error') AND ${inWindow("i.at")}
     ORDER BY i.at DESC, i.id DESC LIMIT $3`,
    [...windowParams(r), limit],
  );
}

export interface FailingPost {
  id: number;
  title: string;
  marketplace: Marketplace;
  kind: string;
  status: string;
  at: string;
  /** False = the preview never reached the admin, so it was never published. */
  previewed: boolean;
  /** Destinations still without the post, with their last error. */
  failures: { channel: string; target: string; error: string | null }[];
  total: number;
}

/** Posts of the window that are still failed or partial, plus any stuck in "publishing" now. */
export async function failingPosts(db: Db, r: DashboardRange, limit: number): Promise<FailingPost[]> {
  return db.query<FailingPost>(
    `WITH failing AS (
       SELECT p.id, p.product_id, p.kind, p.status, coalesce(p.decided_at, p.created_at) AS happened,
              p.preview_message_id IS NOT NULL AS previewed
       FROM posts p
       WHERE (p.status IN ('failed', 'partial') AND ${inWindow("coalesce(p.decided_at, p.created_at)")})
          OR (p.status = 'publishing' AND p.decided_at < now() - interval '15 minutes')
     ), newest AS (
       SELECT *, count(*) OVER ()::int AS total FROM failing ORDER BY happened DESC, id DESC LIMIT $3
     )
     SELECT f.id, pr.title, pr.marketplace, f.kind, f.status, ${BRT_MINUTE("f.happened")} AS at, f.previewed, f.total,
            coalesce((
              SELECT jsonb_agg(jsonb_build_object('channel', e.channel, 'target', e.target, 'error', e.error) ORDER BY e.channel, e.target)
              FROM (
                SELECT DISTINCT ON (b.channel, b.target) b.channel, b.target, b.error
                FROM publications b
                WHERE b.post_id = f.id AND b.status = 'failed'
                  AND NOT EXISTS (SELECT 1 FROM publications s
                                  WHERE s.post_id = b.post_id AND s.channel = b.channel AND s.target = b.target AND s.status IN ('sent', 'manual'))
                ORDER BY b.channel, b.target, b.id DESC
              ) e), '[]'::jsonb) AS failures
     FROM newest f JOIN products pr ON pr.id = f.product_id
     ORDER BY f.happened DESC, f.id DESC`,
    [...windowParams(r), limit],
  );
}

export interface DeliveryTotals {
  channel: string;
  sent: number;
  failed: number;
  /** Failed tries whose destination got the post later, on a retry. */
  recovered: number;
}

/** Automatic deliveries in the window (share buttons can't fail). */
export async function deliveryTotals(db: Db, r: DashboardRange): Promise<DeliveryTotals[]> {
  return db.query<DeliveryTotals>(
    `SELECT b.channel,
            count(*) FILTER (WHERE b.status = 'sent')::int AS sent,
            count(*) FILTER (WHERE b.status = 'failed')::int AS failed,
            count(*) FILTER (WHERE b.status = 'failed' AND EXISTS (
              SELECT 1 FROM publications s
              WHERE s.post_id = b.post_id AND s.channel = b.channel AND s.target = b.target
                AND s.status IN ('sent', 'manual') AND s.id > b.id))::int AS recovered
     FROM publications b
     WHERE b.status IN ('sent', 'failed') AND ${inWindow("b.created_at")}
     GROUP BY b.channel`,
    windowParams(r),
  );
}

export async function failedDeliverySeries(db: Db, r: DashboardRange): Promise<SeriesPoint[]> {
  return db.query<SeriesPoint>(
    `SELECT ${bucketOf("created_at")} AS bucket, channel AS series, count(*)::int AS value
     FROM publications WHERE status = 'failed' AND ${inWindow("created_at")}
     GROUP BY 1, 2`,
    bucketParams(r),
  );
}

/** Human clicks per hour of the day (Brasília) in the window: a guide for POSTING_HOURS. */
export async function clicksByHour(db: Db, r: DashboardRange): Promise<{ hour: number; clicks: number }[]> {
  return db.query<{ hour: number; clicks: number }>(
    `SELECT extract(hour FROM c.clicked_at AT TIME ZONE 'America/Sao_Paulo')::int AS hour, count(*)::int AS clicks
     FROM clicks c WHERE ${inWindow("c.clicked_at")} AND ${personClick(3)}
     GROUP BY 1 ORDER BY 1`,
    [...windowParams(r), BOT_UA.source],
  );
}

/** Clicks of the posts each prompt version wrote, for posts published in the window; newest first. */
export async function promptVersions(db: Db, r: DashboardRange): Promise<{ version: string; posts: number; clicks: number }[]> {
  return db.query<{ version: string; posts: number; clicks: number }>(
    `SELECT p.prompt_version AS version, count(DISTINCT p.id)::int AS posts, count(c.id)::int AS clicks
     FROM posts p
     LEFT JOIN links l ON l.post_id = p.id
     LEFT JOIN clicks c ON c.code = l.code AND ${personClick(3)}
     WHERE p.status IN ('published', 'partial') AND p.prompt_version IS NOT NULL AND ${inWindow("p.published_at")}
     GROUP BY p.prompt_version ORDER BY max(p.id) DESC LIMIT 8`,
    [...windowParams(r), BOT_UA.source],
  );
}

// ---------- The admin's central: settings, today's numbers, Instagram ----------

export async function readSettings(db: Db): Promise<Record<string, unknown>> {
  const rows = await db.query<{ key: string; value: unknown }>(`SELECT key, value FROM settings`);
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}

export async function saveSetting(db: Db, key: string, value: unknown): Promise<void> {
  await db.query(
    `INSERT INTO settings (key, value) VALUES ($1, $2::text::jsonb)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [key, JSON.stringify(value)],
  );
}

/** True for one caller only: the first to put `value` on `key` ("the summary of day X was sent"). */
export async function claimOnce(db: Db, key: string, value: string): Promise<boolean> {
  const rows = await db.query(
    `INSERT INTO settings (key, value) VALUES ($1, to_jsonb($2::text))
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now() WHERE settings.value <> EXCLUDED.value
     RETURNING key`,
    [key, value],
  );
  return rows.length > 0;
}

const BRT_TODAY = `(now() AT TIME ZONE 'America/Sao_Paulo')::date`;
const isToday = (column: string) => `(${column} AT TIME ZONE 'America/Sao_Paulo')::date = ${BRT_TODAY}`;

export interface TodayRow {
  /** Seconds since the queue clock (every 5 minutes) last ran; null = never. */
  heartbeat_age: number | null;
  joins: number;
  leaves: number;
  clicks: { channel: string; n: number }[];
  published: { store: string; n: number }[];
  queued: { store: string; n: number }[];
  sent: { channel: string; n: number }[];
  /** Posts that failed somewhere today and weren't sent again. */
  failed: number;
}

/** Everything /admin shows about today, in one trip. */
export async function todayNumbers(db: Db): Promise<TodayRow> {
  const list = (sql: string) => `(SELECT coalesce(jsonb_agg(t ORDER BY t.n DESC), '[]') FROM (${sql}) t)`;
  const rows = await db.query<TodayRow>(
    `SELECT
      (SELECT extract(epoch FROM now() - updated_at)::int FROM settings WHERE key = 'heartbeat') AS heartbeat_age,
      (SELECT count(*)::int FROM member_joins WHERE ${isToday("joined_at")}) AS joins,
      (SELECT count(*)::int FROM member_joins WHERE ${isToday("left_at")}) AS leaves,
      ${list(`SELECT ${DASHBOARD_CHANNEL} AS channel, count(*)::int AS n FROM clicks c JOIN links l ON l.code = c.code
              WHERE ${isToday("c.clicked_at")} AND ${personClick(1)} GROUP BY 1`)} AS clicks,
      ${list(`SELECT pr.marketplace AS store, count(*)::int AS n FROM posts p JOIN products pr ON pr.id = p.product_id
              WHERE p.status IN ('published', 'partial') AND ${isToday("p.published_at")} GROUP BY 1`)} AS published,
      ${list(`SELECT pr.marketplace AS store, count(*)::int AS n FROM posts p JOIN products pr ON pr.id = p.product_id
              WHERE p.status = 'queued' GROUP BY 1`)} AS queued,
      ${list(`SELECT channel, count(DISTINCT post_id)::int AS n FROM publications WHERE status = 'sent' AND ${isToday("created_at")} GROUP BY 1`)} AS sent,
      (SELECT count(*)::int FROM posts WHERE status IN ('failed', 'partial') AND ${isToday("coalesce(published_at, decided_at, created_at)")}) AS failed`,
    [BOT_UA.source],
  );
  return rows[0]!;
}

/** The last delivery to each channel in the last 24 hours: a channel that recovered isn't a problem anymore. */
export async function channelHealth(db: Db): Promise<{ channel: string; status: string; error: string | null }[]> {
  return db.query(
    `SELECT DISTINCT ON (channel) channel, status, error FROM publications
     WHERE status IN ('sent', 'failed') AND created_at > now() - interval '24 hours' ORDER BY channel, id DESC`,
  );
}

/** The newest posts that went out, for /admin. */
export async function latestPublished(db: Db, limit: number): Promise<(PostRow & { published: string })[]> {
  const rows = await db.query<{ id: number; published: string }>(
    `SELECT id, ${BRT_MINUTE("published_at")} AS published FROM posts
     WHERE status IN ('published', 'partial') AND published_at IS NOT NULL ORDER BY published_at DESC LIMIT $1`,
    [limit],
  );
  const posts = new Map((await getPostsByIds(db, rows.map((r) => r.id))).map((p) => [p.id, p]));
  return rows.flatMap((r) => (posts.has(r.id) ? [{ ...posts.get(r.id)!, published: r.published }] : []));
}

/** Minutes since the last automatic post on X; null when there's none. */
export async function minutesSinceXPost(db: Db): Promise<number | null> {
  const rows = await db.query<{ minutes: number | null }>(`SELECT (extract(epoch FROM now() - max(created_at)) / 60)::float8 AS minutes FROM x_usage WHERE kind = 'post'`);
  return rows[0]?.minutes ?? null;
}

export interface InstagramRow {
  id: number;
  kind: InstagramKind;
  post_id: number | null;
  post_ids: number[];
  status: "queued" | "running" | "published" | "failed";
  files: string[];
  media_id: string | null;
  permalink: string | null;
  error: string | null;
  /** Brasília, "28/12 18:25". */
  at: string;
}

const INSTAGRAM_SELECT = `SELECT id, kind, post_id, post_ids, status, files, media_id, permalink, error, ${BRT_MINUTE("coalesce(published_at, created_at)")} AS at FROM instagram_posts`;

/** Today's count and the minutes since the last one, per kind. Failed ones don't use up the day. */
export async function instagramToday(db: Db): Promise<{ kind: InstagramKind; n: number; minutes: number }[]> {
  return db.query(
    `SELECT kind, count(*) FILTER (WHERE status <> 'failed')::int AS n,
            (extract(epoch FROM now() - max(created_at)) / 60)::float8 AS minutes
     FROM instagram_posts WHERE day = ${BRT_TODAY} GROUP BY kind`,
  );
}

/** Takes the slot; undefined when that post already went out in that format (or today's carousel exists). */
export async function createInstagramPost(db: Db, kind: InstagramKind, postIds: number[]): Promise<number | undefined> {
  const rows = await db.query<{ id: number }>(
    `INSERT INTO instagram_posts (kind, post_id, post_ids) VALUES ($1, $2, $3::int[]) ON CONFLICT DO NOTHING RETURNING id`,
    [kind, kind === "carousel" ? null : postIds[0], postIds],
  );
  return rows[0]?.id;
}

export async function getInstagramPost(db: Db, id: number): Promise<InstagramRow | undefined> {
  return (await db.query<InstagramRow>(`${INSTAGRAM_SELECT} WHERE id = $1`, [id]))[0];
}

export async function findInstagramPost(db: Db, kind: InstagramKind, postId: number): Promise<InstagramRow | undefined> {
  return (await db.query<InstagramRow>(`${INSTAGRAM_SELECT} WHERE kind = $1 AND post_id = $2`, [kind, postId]))[0];
}

export async function latestInstagram(db: Db, limit: number): Promise<InstagramRow[]> {
  return db.query<InstagramRow>(`${INSTAGRAM_SELECT} ORDER BY id DESC LIMIT $1`, [limit]);
}

/** Only one caller wins each move, like `transition` for posts. */
export async function transitionInstagram(db: Db, id: number, from: string, to: string, error?: string): Promise<boolean> {
  const rows = await db.query(
    `UPDATE instagram_posts SET status = $3, error = $4, updated_at = now(),
            published_at = CASE WHEN $3 = 'published' THEN now() ELSE published_at END
     WHERE id = $1 AND status = $2 RETURNING id`,
    [id, from, to, error ?? null],
  );
  return rows.length > 0;
}

export async function setInstagramFiles(db: Db, id: number, files: string[]): Promise<void> {
  await db.query(`UPDATE instagram_posts SET files = $2::text::jsonb, updated_at = now() WHERE id = $1`, [id, JSON.stringify(files)]);
}

export async function setInstagramMedia(db: Db, id: number, mediaId: string, permalink: string | undefined): Promise<void> {
  await db.query(`UPDATE instagram_posts SET media_id = $2, permalink = $3 WHERE id = $1`, [id, mediaId, permalink ?? null]);
}

/** Jobs that were started and never came back. */
export async function failStuckInstagram(db: Db, minutes: number, error: string): Promise<number[]> {
  const rows = await db.query<{ id: number }>(
    `UPDATE instagram_posts SET status = 'failed', error = $2, updated_at = now()
     WHERE status IN ('queued', 'running') AND updated_at < now() - make_interval(mins => $1::int) RETURNING id`,
    [minutes, error],
  );
  return rows.map((r) => r.id);
}

/**
 * Deals of the last 24 hours that are still on, best discount first, and never sent in this
 * format (a carousel may repeat them). Without a photo there's nothing to show on Instagram.
 */
export async function instagramCandidates(db: Db, kind: InstagramKind, limit: number): Promise<number[]> {
  const rows = await db.query<{ id: number }>(
    `SELECT p.id FROM posts p JOIN products pr ON pr.id = p.product_id
     WHERE p.status IN ('published', 'partial') AND p.kind = 'deal' AND p.deal_ended_at IS NULL
       AND p.published_at > now() - interval '24 hours' AND coalesce(p.image_url, pr.image_url) IS NOT NULL
       AND ($1 = 'carousel' OR NOT EXISTS (SELECT 1 FROM instagram_posts i WHERE i.kind = $1 AND i.post_id = p.id))
     ORDER BY p.discount_pct DESC, p.published_at DESC LIMIT $2`,
    [kind, limit],
  );
  return rows.map((r) => r.id);
}
