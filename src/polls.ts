import { CATEGORIES, categoryBySlug, categoryLabel } from "./categories.ts";
import { CHANNELS } from "./channels/index.ts";
import type { ChannelAdapter, PollAbility } from "./channels/types.ts";
import type { Config, PollAudience } from "./config.ts";
import type { Db } from "./db.ts";
import {
  applyPoll,
  type CategoryCount,
  createPoll,
  duePolls,
  getPoll,
  type PollOption,
  type PollRow,
  pollCategoryClicks,
  pollMessages,
  pollProposedSince,
  recordPollMessage,
  retryPollClose,
  setPollMessageVotes,
  setPollPreview,
  setPollResult,
  stuckPolls,
  transitionPoll,
} from "./repo.ts";
import { editPost, type Keyboard, sendText } from "./telegram.ts";
import { errorMessage, escapeHtml } from "./util.ts";

/**
 * Weekly polls, one per audience, each on its own schedule (POLL_GROUPS_AT, POLL_X_AT):
 *  - "groups": Telegram (sent, closed and counted by the bot) and WhatsApp through a gateway (sent only);
 *  - "x": a poll tweet (X closes it; the bot reads the votes once).
 * The options are the categories (src/categories.ts) that audience clicked most, plus one
 * that showed up little. Nothing goes out without the admin's ✅, and a winner only counts
 * after a second ✅ on the result, for POLL_WINNER_DAYS:
 *  - groups: every search run includes one topic of that category (nudgeTopics in quality.ts);
 *  - x: that category's deals always qualify for X's daily slots (planXPost; no slot is held).
 * Worker-safe: runs from the hourly cron (src/http.ts) and the bot's buttons.
 */

export const POLL_QUESTION: Record<PollAudience, string> = {
  groups: "Pra eu caçar essa semana: o que vocês querem ver mais por aqui?",
  x: "Pra eu caçar essa semana: o que vocês querem ver mais no feed?",
};

/** The question, dated: X refuses a post with the same text as an earlier one. */
export function pollQuestion(audience: PollAudience, now = new Date()): string {
  const local = new Date(now.getTime() - 3 * 3_600_000);
  const ddmm = `${String(local.getUTCDate()).padStart(2, "0")}/${String(local.getUTCMonth() + 1).padStart(2, "0")}`;
  return `${POLL_QUESTION[audience]} (semana de ${ddmm})`;
}

/** Failed counts tried again on the next hourly ticks before the result goes out with what was counted. */
const CLOSE_ATTEMPTS = 3;
/** A poll left in sending/closing this long was cut off halfway (the Worker has ~30 s per update). */
const STUCK_MINUTES = 10;

const AUDIENCE_NAME: Record<PollAudience, string> = { groups: "grupos", x: "X" };

/** Whose clicks pick the options: the audience's own links. */
const AUDIENCE_CHANNELS: Record<PollAudience, string[]> = { groups: ["telegram", "whatsapp"], x: ["x"] };

/** Fewer clicks than this on products with a category in a week: look at 4 weeks, then at every channel. */
export const MIN_CLICKS = 20;
const TOP_OPTIONS = 3;

/** What the winner does, in the admin's words: exactly what nudgeTopics / planXPost do, no more. */
export function effect(cfg: Config, audience: PollAudience, name: string): string {
  const days = cfg.polls.winnerDays;
  if (audience === "groups") return `por ${days} dias, cada busca inclui um tema de ${name}`;
  if (cfg.x.mode !== "thread") return `nada muda no X: só o X_MODE=thread escolhe quais ofertas vão pra lá (hoje vão todas as aprovadas)`;
  return `por ${days} dias, ofertas de ${name} da Shopee também entram nas vagas extras do X (Amazon e Mercado Livre já entravam; o limite diário e o orçamento continuam)`;
}

export interface CategoryScore {
  slug: string;
  clicks: number;
  posts: number;
}

/** Clicks and deals per category (every category, in CATEGORIES order); what fits none is left out. */
export function rankCategories(rows: Omit<CategoryCount, "marketplace">[]): CategoryScore[] {
  const scores = new Map(CATEGORIES.map((c) => [c.slug, { slug: c.slug, clicks: 0, posts: 0 }]));
  for (const r of rows) {
    const s = scores.get(r.slug);
    if (!s) continue;
    s.clicks += Number(r.clicks);
    s.posts += Number(r.posts);
  }
  return [...scores.values()];
}

/**
 * The 3 most clicked categories (then the ones with more deals), plus the one that
 * showed up least among the rest: a fresh option, so the poll can change the feed
 * instead of only confirming it.
 */
export function pickOptions(scores: CategoryScore[], count = TOP_OPTIONS + 1): PollOption[] {
  const order = new Map(CATEGORIES.map((c, i) => [c.slug, i]));
  const byIndex = (a: CategoryScore, b: CategoryScore) => order.get(a.slug)! - order.get(b.slug)!;
  const top = [...scores].sort((a, b) => b.clicks - a.clicks || b.posts - a.posts || byIndex(a, b)).slice(0, count - 1);
  const rest = scores.filter((s) => !top.includes(s)).sort((a, b) => a.posts - b.posts || byIndex(a, b));
  return [...top, ...rest.slice(0, 1)].map((s) => {
    const c = categoryBySlug(s.slug)!;
    return { slug: c.slug, label: categoryLabel(c) };
  });
}

export interface PollRanking {
  /** Whose clicks and how far back: what the thresholds settled on. */
  channels: string[];
  days: number;
  /** True when the audience alone had too few clicks and every channel was counted. */
  everyChannel: boolean;
  /** Clicks on products with a category, and on the ones without (those can't be an option). */
  clicks: number;
  uncategorized: number;
  scores: CategoryScore[];
  /** The same, split by store: context for the admin, never an option. */
  rows: CategoryCount[];
  /** The last one is the fresh option, the others are the most clicked. */
  options: PollOption[];
}

/** What the next poll of `audience` would propose and why: the poll and /admin both read it here. */
export async function pollRanking(db: Db, audience: PollAudience): Promise<PollRanking> {
  const tries = [
    { channels: AUDIENCE_CHANNELS[audience], days: 7, everyChannel: false },
    { channels: AUDIENCE_CHANNELS[audience], days: 28, everyChannel: false },
    { channels: ["telegram", "whatsapp", "x", "web"], days: 28, everyChannel: true },
  ];
  for (const [i, from] of tries.entries()) {
    const rows = await pollCategoryClicks(db, from.channels, from.days);
    const scores = rankCategories(rows);
    const clicks = scores.reduce((n, s) => n + s.clicks, 0);
    if (clicks < MIN_CLICKS && i < tries.length - 1) continue;
    const uncategorized = rows.reduce((n, r) => n + Number(r.clicks), 0) - clicks;
    return { ...from, clicks, uncategorized, scores, rows, options: pickOptions(scores) };
  }
  throw new Error("unreachable: the last try always returns");
}

export async function pollOptions(db: Db, audience: PollAudience): Promise<PollOption[]> {
  return (await pollRanking(db, audience)).options;
}

type PollChannel = ChannelAdapter & { poll: PollAbility };

/** The channels that send this audience's poll right now (auto mode only: share buttons can't make polls). */
export function pollChannels(cfg: Config, audience: PollAudience): PollChannel[] {
  return CHANNELS.filter((ch): ch is PollChannel => ch.poll?.audience === audience && ch.mode(cfg) === "auto");
}

function places(cfg: Config, audience: PollAudience): string {
  return pollChannels(cfg, audience)
    .map((ch) => `${ch.name}${ch.targets(cfg).length > 1 ? ` (${ch.targets(cfg).length})` : ""}`)
    .join(", ");
}

function pollHtml(cfg: Config, poll: PollRow, header: string): string {
  const options = poll.options.map((o, i) => `${i + 1}. ${escapeHtml(o.label)}`).join("\n");
  return `${header}\n➖➖➖➖➖➖\n<b>${escapeHtml(poll.question)}</b>\n${options}\n\nVai para: ${escapeHtml(places(cfg, poll.audience) || "nenhum canal")} · fica aberta ${poll.hours} h`;
}

const header = (poll: PollRow, emoji: string, text: string) => `${emoji} <b>Enquete #${poll.id} · ${AUDIENCE_NAME[poll.audience]}</b> ${escapeHtml(text)}`.trimEnd();

/** The hourly tick at the scheduled time, or /enquete: sends the preview to the admin. */
export async function proposePoll(cfg: Config, db: Db, audience: PollAudience): Promise<string> {
  if (!pollChannels(cfg, audience).length) {
    return audience === "x"
      ? "Enquete do X: só com X_MODE link, no-link ou thread (a API do X)."
      : "Enquete dos grupos: configure TELEGRAM_GROUP_IDS (ou WhatsApp com Evolution/Z-API).";
  }
  const options = await pollOptions(db, audience);
  const id = await createPoll(db, { audience, question: pollQuestion(audience), options, hours: cfg.polls[audience].hours });
  const poll = (await getPoll(db, id))!;
  const keyboard: Keyboard = [[{ text: "✅ Enviar", callback_data: `p:${id}` }, { text: "❌ Descartar", callback_data: `pd:${id}` }]];
  const msg = await sendText(cfg.telegram.botToken, cfg.telegram.adminChatId, pollHtml(cfg, poll, header(poll, "🗳️", "· prévia")), keyboard);
  await setPollPreview(db, id, cfg.telegram.adminChatId, msg.message_id);
  return `Enquete #${id} (${AUDIENCE_NAME[audience]}) enviada para aprovação.`;
}

async function editPreview(cfg: Config, poll: PollRow, html: string): Promise<void> {
  if (!poll.preview_chat_id || !poll.preview_message_id) return;
  await editPost(cfg.telegram.botToken, poll.preview_chat_id, Number(poll.preview_message_id), false, html, []).catch(() => {});
}

/**
 * ✅ on the preview. Safe to tap twice: pending -> sending lets one through, and a preview
 * over 3 days old can't be sent. A place that fails is reported, not retried (it's one poll a week).
 */
export async function sendPoll(cfg: Config, db: Db, id: number): Promise<string> {
  if (!(await transitionPoll(db, id, "pending", "sending"))) return "Essa enquete já foi processada (ou é de mais de 3 dias atrás).";
  const poll = (await getPoll(db, id))!;
  const ctx = { cfg, db, log: (m: string) => console.log(m) };
  const message = { question: poll.question, options: poll.options.map((o) => o.label), hours: poll.hours };
  const sent: string[] = [];
  const failed: string[] = [];
  for (const ch of pollChannels(cfg, poll.audience)) {
    for (const target of ch.targets(cfg)) {
      try {
        await recordPollMessage(db, id, ch.key, target, await ch.poll.send(ctx, target, message));
        sent.push(`${ch.name}${target ? ` ${target}` : ""}`);
      } catch (error) {
        failed.push(`${ch.name}${target ? ` ${target}` : ""}: ${errorMessage(error)}`);
      }
    }
  }
  const ok = sent.length > 0;
  await transitionPoll(db, id, "sending", ok ? "open" : "failed");
  const lines = [sent.length ? `Enviada: ${sent.join(", ")}` : "", failed.length ? `Falhou: ${failed.join(" | ")}` : ""].filter(Boolean);
  const status = ok ? header(poll, "✅", `enviada · fecha em ${poll.hours} h`) : header(poll, "⚠️", "não foi enviada");
  await editPreview(cfg, poll, `${status}${lines.length ? `\n<i>${escapeHtml(lines.join("\n"))}</i>` : ""}\n➖➖➖➖➖➖\n<b>${escapeHtml(poll.question)}</b>`);
  return ok ? "Enquete enviada! 🗳️" : "Falhou ao enviar 😕";
}

/** ❌ on the preview. */
export async function declinePoll(cfg: Config, db: Db, id: number): Promise<string> {
  if (!(await transitionPoll(db, id, "pending", "declined"))) return "Essa enquete já foi processada.";
  const poll = (await getPoll(db, id))!;
  await editPreview(cfg, poll, header(poll, "❌", "descartada"));
  return "Descartada.";
}

/** Sums the places that counted; the winner is the most voted option (ties: the one listed first). */
export function tally(options: PollOption[], counts: number[][]): { votes: number[]; winner?: PollOption } {
  const votes = options.map((_, i) => counts.reduce((n, c) => n + (Number(c[i]) || 0), 0));
  const best = Math.max(0, ...votes);
  return { votes, winner: best > 0 ? options[votes.indexOf(best)] : undefined };
}

/**
 * The hourly tick, once the poll's time is up: close it where needed, count, and ask the
 * admin about the winner. A count that fails (X busy, X not closed yet…) puts it back to
 * open for the next tick, up to CLOSE_ATTEMPTS, so a passing error can't end it as "no votes".
 */
export async function closePoll(cfg: Config, db: Db, id: number): Promise<void> {
  if (!(await transitionPoll(db, id, "open", "closing"))) return;
  const poll = (await getPoll(db, id))!;
  const ctx = { cfg, db, log: (m: string) => console.log(m) };
  const byKey = new Map(CHANNELS.map((ch) => [ch.key as string, ch]));
  const counts: number[][] = [];
  const counted: string[] = [];
  const problems: string[] = [];
  for (const m of await pollMessages(db, id)) {
    const ch = byKey.get(m.channel);
    if (!ch?.poll?.results || !m.external_id) continue;
    try {
      const votes = await ch.poll.results(ctx, m.target, m.external_id);
      await setPollMessageVotes(db, id, m.channel, m.target, votes);
      counts.push(votes);
      counted.push(`${ch.name}${m.target ? ` ${m.target}` : ""}`);
    } catch (error) {
      problems.push(`${ch.name}${m.target ? ` ${m.target}` : ""}: ${errorMessage(error)}`);
    }
  }
  if (problems.length && poll.close_attempts + 1 < CLOSE_ATTEMPTS && (await retryPollClose(db, id))) {
    console.warn(`poll #${id}: counting failed, trying again next hour (${problems.join(" | ")})`);
    return;
  }
  const { votes, winner } = tally(poll.options, counts);
  await setPollResult(db, id, votes, winner?.slug);
  await transitionPoll(db, id, "closing", "closed");

  const total = votes.reduce((a, b) => a + b, 0);
  const lines = poll.options.map((o, i) => {
    const pct = total ? Math.round((votes[i]! / total) * 100) : 0;
    return `${o === winner ? "🏆" : "▫️"} ${escapeHtml(o.label)}: ${votes[i]} (${pct}%)`;
  });
  const c = winner ? categoryBySlug(winner.slug) : undefined;
  const html =
    `🗳️ <b>Resultado da enquete #${id} · ${AUDIENCE_NAME[poll.audience]}</b> (${total} ${total === 1 ? "voto" : "votos"})\n${lines.join("\n")}` +
    (counted.length ? `\n<i>Contados: ${escapeHtml(counted.join(", "))}${poll.audience === "groups" ? " (o WhatsApp não devolve os votos)" : ""}</i>` : "") +
    (problems.length ? `\n⚠️ ${escapeHtml(problems.join(" | "))}` : "") +
    (c
      ? `\n\n✅ aplica o vencedor: ${escapeHtml(effect(cfg, poll.audience, c.name))}.`
      : counted.length
        ? "\n\nNinguém votou: nada muda."
        : "\n\nNenhum lugar desta enquete devolve os votos (o WhatsApp não devolve; só o Telegram e o X contam): nada muda.");
  const keyboard: Keyboard | undefined = c
    ? [[{ text: `✅ Aplicar ${c.name}`, callback_data: `pa:${id}` }, { text: "Ignorar", callback_data: `pi:${id}` }]]
    : undefined;
  await sendText(cfg.telegram.botToken, cfg.telegram.adminChatId, html, keyboard);
}

/** ✅ on the result. */
export async function applyPollWinner(cfg: Config, db: Db, id: number): Promise<string> {
  if (!(await applyPoll(db, id, cfg.polls.winnerDays))) return "Esse resultado já foi processado (ou tem mais de uma semana).";
  const poll = (await getPoll(db, id))!;
  const c = categoryBySlug(poll.winner ?? "");
  return c ? `Aplicado: ${effect(cfg, poll.audience, c.name)}.` : "Aplicado.";
}

/** "Ignorar" on the result. */
export async function ignorePollWinner(db: Db, id: number): Promise<string> {
  return (await transitionPoll(db, id, "closed", "ignored")) ? "Ok, nada muda." : "Esse resultado já foi processado.";
}

/** Day of the week (0 = Sunday) and hour in Brasília (always UTC−3). */
export function brasiliaClock(now: Date): { day: number; hour: number } {
  const local = new Date(now.getTime() - 3 * 3_600_000);
  return { day: local.getUTCDay(), hour: local.getUTCHours() };
}

/**
 * `audience`'s poll day, from its hour on (the hourly cron runs at :37): if the proposal
 * fails at its hour, the next ticks that day try again; pollProposedSince keeps it to one.
 */
export function pollDue(cfg: Config, audience: PollAudience, now: Date): boolean {
  const at = cfg.polls[audience].at;
  const clock = brasiliaClock(now);
  return !!at && at.day === clock.day && clock.hour >= at.hour;
}

/** Hourly (src/http.ts): pick up polls cut off halfway, propose each audience's poll at its time, close the ones that are due. */
export async function pollTick(cfg: Config, db: Db, now = new Date()): Promise<void> {
  for (const stuck of await stuckPolls(db, STUCK_MINUTES)) {
    if (stuck.status === "sending") {
      // Whatever went out stays out: count it as open (or failed when nothing did).
      const sent = (await pollMessages(db, stuck.id)).length > 0;
      await transitionPoll(db, stuck.id, "sending", sent ? "open" : "failed");
    } else {
      await transitionPoll(db, stuck.id, "closing", "open"); // closed again below, if due
    }
  }
  for (const audience of ["groups", "x"] as const) {
    if (!pollDue(cfg, audience, now) || !pollChannels(cfg, audience).length) continue;
    // A cron that fires twice in the hour proposes once.
    if (await pollProposedSince(db, audience, 20)) continue;
    await proposePoll(cfg, db, audience).catch((e: unknown) => console.error(`poll (${audience}) failed`, e));
  }
  for (const id of await duePolls(db)) {
    await closePoll(cfg, db, id).catch((e: unknown) => console.error(`closing poll #${id} failed`, e));
  }
}
