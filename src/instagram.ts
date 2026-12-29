import type { Config, InstagramKind } from "./config.ts";
import type { Db } from "./db.ts";
import { dispatchWorkflow } from "./github.ts";
import {
  createInstagramPost,
  failStuckInstagram,
  findInstagramPost,
  getInstagramPost,
  getPost,
  instagramCandidates,
  instagramToday,
  transitionInstagram,
} from "./repo.ts";
import { brtHour, inHours } from "./schedule.ts";
import { errorMessage } from "./util.ts";

/**
 * Instagram has its own rhythm: a few stories, feed posts and reels a day, spread over its hours, plus
 * one carousel with the day's best deals. So it isn't a channel each post goes to (src/channels/), but
 * a clock (`instagramTick`, every 5 minutes) that picks from the deals already published. The Worker
 * only decides; the pictures and the posting are the "Instagram" workflow's (src/jobs/instagram.ts).
 */
export const KIND_NAMES: Record<InstagramKind, string> = { story: "Story", feed: "Feed", reel: "Reel", carousel: "Carrossel" };
export const CAROUSEL_DEALS = 5;
const CAROUSEL_MIN = 3;
/** The workflow takes up to 15 minutes; GitHub may take some more to start it. */
const STUCK_MINUTES = 40;

export const isInstagramKind = (value: string): value is InstagramKind => Object.hasOwn(KIND_NAMES, value);

/** What's due now, most important first. */
export function dueKinds(cfg: Config, today: { kind: InstagramKind; n: number; minutes: number }[], now: Date): InstagramKind[] {
  const ig = cfg.instagram;
  if (!ig.ready || !ig.on || cfg.control.paused || !inHours(now, ig)) return [];
  const of = (kind: InstagramKind) => today.find((t) => t.kind === kind);
  const due: InstagramKind[] = [];
  if (ig.carousel && !of("carousel") && brtHour(now) >= ig.carouselHour) due.push("carousel");
  for (const kind of ["reel", "feed", "story"] as const) {
    const limit = ig.perDay[kind];
    const done = of(kind);
    // Spread over the whole window; a failed one also holds the next, so an outage isn't hammered.
    const gap = ((ig.endHour - ig.startHour) * 60) / limit;
    if (limit > 0 && (!done || (done.n < limit && done.minutes >= gap))) due.push(kind);
  }
  return due;
}

async function start(cfg: Config, db: Db, id: number): Promise<string | undefined> {
  const problem = await (async () => {
    if (!cfg.githubDispatch) return "Configure GH_DISPATCH_TOKEN e GH_REPO para postar no Instagram.";
    const res = await dispatchWorkflow(cfg.githubDispatch, "instagram.yml", { id: String(id) }).catch((e: unknown) => errorMessage(e));
    if (typeof res === "string") return res;
    return res.ok ? undefined : `GitHub respondeu HTTP ${res.status}`;
  })();
  if (problem) await transitionInstagram(db, id, "queued", "failed", problem);
  return problem;
}

/** Worker cron, every 5 minutes: starts at most one Instagram post. */
export async function instagramTick(cfg: Config, db: Db, now = new Date()): Promise<InstagramKind | undefined> {
  if (!cfg.instagram.ready) return undefined;
  await failStuckInstagram(db, STUCK_MINUTES, "Não terminou a tempo. Veja no Instagram se saiu antes de tentar de novo.");
  for (const kind of dueKinds(cfg, await instagramToday(db), now)) {
    const picks = await instagramCandidates(db, kind, kind === "carousel" ? CAROUSEL_DEALS : 1);
    if (picks.length < (kind === "carousel" ? CAROUSEL_MIN : 1)) continue;
    const id = await createInstagramPost(db, kind, picks);
    if (!id) continue;
    const problem = await start(cfg, db, id);
    if (problem) console.error(`instagram #${id}: ${problem}`);
    return kind;
  }
  return undefined;
}

/** The admin's button: this deal, in this format, now. */
export async function requestInstagram(cfg: Config, db: Db, kind: Exclude<InstagramKind, "carousel">, postId: number): Promise<string> {
  if (!cfg.instagram.ready) return "Falta o acesso ao Instagram (INSTAGRAM_ACCESS_TOKEN).";
  const post = await getPost(db, postId);
  if (!post) return `Não achei o post #${postId}.`;
  if (post.kind === "coupon") return "Cupom não tem foto nem preço para o Instagram.";
  if (post.status !== "published" && post.status !== "partial") return "Publique a oferta primeiro: o Instagram usa ofertas já publicadas.";
  const before = await findInstagramPost(db, kind, postId);
  if (before) return before.status === "failed" ? retryInstagram(cfg, db, before.id) : `O #${postId} já foi para o Instagram (${KIND_NAMES[kind]}).`;
  const id = await createInstagramPost(db, kind, [postId]);
  if (!id) return `O #${postId} já está a caminho do Instagram.`;
  return (await start(cfg, db, id)) ?? `${KIND_NAMES[kind]} do #${postId} a caminho: sai em 2 a 4 minutos.`;
}

/** The pictures of a post, to the admin only: works before the account is connected. */
export async function previewInstagram(cfg: Config, db: Db, postId: number): Promise<string> {
  if (!cfg.githubDispatch) return "Configure GH_DISPATCH_TOKEN e GH_REPO para montar a amostra.";
  const post = await getPost(db, postId);
  if (!post) return `Não achei o post #${postId}.`;
  if (post.kind === "coupon") return "Cupom não tem foto nem preço para o Instagram.";
  const res = await dispatchWorkflow(cfg.githubDispatch, "instagram.yml", { preview: String(postId) });
  return res.ok ? `Montando a amostra do #${postId}: chega no Telegram em 1 a 3 minutos.` : `GitHub respondeu HTTP ${res.status}`;
}

export async function retryInstagram(cfg: Config, db: Db, id: number): Promise<string> {
  const row = await getInstagramPost(db, id);
  if (!row || !(await transitionInstagram(db, id, "failed", "queued"))) return "Nada para tentar de novo.";
  return (await start(cfg, db, id)) ?? `${KIND_NAMES[row.kind]} a caminho: sai em 2 a 4 minutos.`;
}
