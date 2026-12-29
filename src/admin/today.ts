import { CHANNEL_NAMES, HEARTBEAT_LATE_SECONDS } from "../central.ts";
import { CHANNELS } from "../channels/index.ts";
import type { Config } from "../config.ts";
import type { Db } from "../db.ts";
import { KIND_NAMES } from "../instagram.ts";
import type { InstagramStatus } from "../instagram-token.ts";
import { storeName } from "../render.ts";
import {
  channelHealth,
  type CollectRunRow,
  type InstagramRow,
  instagramToday,
  lastCollectRun,
  latestInstagram,
  latestPublished,
  listPending,
  listQueued,
  type TodayRow,
  todayNumbers,
} from "../repo.ts";
import { formatSlot, inHours, toLocalTime } from "../schedule.ts";
import { SEARCH_STORES } from "../settings.ts";
import { tg } from "../telegram.ts";
import type { PostRow } from "../types.ts";
import { truncate } from "../util.ts";
import { missedSearch } from "./health.ts";
import { count, esc, plain, reais } from "./html.ts";

const QUEUE_SHOWN = 30;
const PENDING_SHOWN = 12;
const LATEST_SHOWN = 8;

const sum = (rows: { n: number }[]) => rows.reduce((total, r) => total + r.n, 0);
const of = <K extends string>(rows: ({ n: number } & Record<K, string>)[], key: K, value: string) => rows.find((r) => r[key] === value)?.n ?? 0;
const hours = (h: { startHour: number; endHour: number }) => `${h.startHour}h às ${h.endHour}h`;

/** One button = one form: the dashboard works without JavaScript. `confirm` asks first when there is JavaScript. */
export function action(act: string, label: string, o: { id?: number; kind?: string; cls?: string; confirm?: string } = {}): string {
  const field = (name: string, value: unknown) => `<input type="hidden" name="${name}" value="${esc(value)}">`;
  return `<form method="post" action="/admin/acao"${o.confirm ? ` data-confirm="${esc(o.confirm)}"` : ""}>${field("do", act)}${o.id ? field("id", o.id) : ""}${o.kind ? field("kind", o.kind) : ""}<button${o.cls ? ` class="${o.cls}"` : ""}>${esc(label)}</button></form>`;
}

/** Members of the Telegram groups; undefined when Telegram doesn't answer fast. */
async function members(cfg: Config): Promise<number | undefined> {
  const counts = await Promise.all(
    cfg.telegram.groupChatIds.map((chat_id) =>
      Promise.race([
        tg<number>(cfg.telegram.botToken, "getChatMemberCount", { chat_id }).catch(() => undefined),
        new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 4_000)),
      ]),
    ),
  );
  const known = counts.filter((n): n is number => typeof n === "number");
  return known.length ? known.reduce((a, b) => a + b, 0) : undefined;
}

/** What needs the admin, most urgent first. Empty = everything works. */
export function problems(
  cfg: Config,
  o: { today: TodayRow; channels: { channel: string; status: string; error: string | null }[]; run: CollectRunRow | undefined; instagram: InstagramStatus },
): string[] {
  const out: string[] = [];
  const age = o.today.heartbeat_age;
  if (age === null) out.push("O robô ainda não deu sinal: ele responde a cada 5 minutos depois do deploy.");
  else if (age > HEARTBEAT_LATE_SECONDS) out.push(`O robô não responde há ${count(Math.round(age / 60))} minutos: nada sai da fila. Veja os crons do Worker na Cloudflare.`);
  for (const c of o.channels) {
    if (c.status === "failed") out.push(`${CHANNEL_NAMES[c.channel] ?? c.channel}: o último envio falhou. ${truncate(c.error ?? "", 160)}`);
  }
  const missed = missedSearch(o.run?.started_iso);
  if (missed) out.push(missed);
  else if (o.run?.status === "failed" || o.run?.status === "interrupted") out.push(`A última busca (${o.run.started}) não terminou bem. ${truncate(o.run.errors[0] ?? "", 160)}`);
  if (cfg.instagram.ready && o.instagram.error) out.push(`Instagram: ${truncate(o.instagram.error, 160)}`);
  return out;
}

function kpi(label: string, figure: string, sub: string, cls = ""): string {
  return `<div class="card kpi${cls}"><p class="label">${label}</p><p class="figure">${figure}</p><p class="sub">${sub}</p></div>`;
}

function photo(post: PostRow): string {
  const url = post.image_url;
  return url && /^https:\/\//.test(url) ? `<img class="thumb" src="${esc(url)}" alt="" width="64" height="64" loading="lazy">` : `<span class="thumb" aria-hidden="true"></span>`;
}

function line(post: PostRow, when: string, actions: string): string {
  const price = post.kind === "coupon" ? "Cupom" : `<b>${reais(post.price_cents)}</b>${post.discount_pct ? ` <span class="off">−${post.discount_pct}%</span>` : ""}`;
  return `<li>${photo(post)}
<div class="what"><p class="title">${esc(truncate(plain(post.title), 90))}</p>
<p class="meta">${when ? `<span class="when">${when}</span> ` : ""}${price} · ${esc(storeName(post.marketplace))} · #${post.id}</p>
<div class="acts">${actions}</div></div></li>`;
}

function queue(posts: PostRow[], now: Date): string {
  if (!posts.length) return `<p class="empty">Fila vazia. Aprove uma prévia ou crie uma oferta.</p>`;
  const items = posts.slice(0, QUEUE_SHOWN).map((p) => {
    const at = p.scheduled_at ? new Date(p.scheduled_at) : undefined;
    const move = `<details class="move"><summary>Mudar horário</summary><form method="post" action="/admin/acao"><input type="hidden" name="do" value="reschedule"><input type="hidden" name="id" value="${p.id}">
<label><span class="sr">Novo horário do post ${p.id}</span><input type="datetime-local" name="at" value="${toLocalTime(at && at > now ? at : now)}" required></label><button>Salvar</button></form></details>`;
    return line(p, at ? formatSlot(at, now) : "sem horário", `${action("now", "Publicar agora", { id: p.id, cls: "small", confirm: `Publicar o post #${p.id} agora, em todos os canais?` })}${action("unschedule", "Tirar da fila", { id: p.id, cls: "small" })}${move}`);
  });
  const more = posts.length > QUEUE_SHOWN ? `<p class="note">E mais ${posts.length - QUEUE_SHOWN}.</p>` : "";
  return `<ul class="posts">${items.join("")}</ul>${more}`;
}

function pending(posts: PostRow[]): string {
  if (!posts.length) return "";
  const items = posts
    .slice(0, PENDING_SHOWN)
    .map((p) => line(p, "", `${action("approve", "Aprovar", { id: p.id, cls: "small primary" })}${action("decline", "Recusar", { id: p.id, cls: "small", confirm: `Recusar o post #${p.id}?` })}`));
  const more = posts.length > PENDING_SHOWN ? `<p class="note">E mais ${posts.length - PENDING_SHOWN} no Telegram.</p>` : "";
  return `<section class="card wide"><h2>Esperando a sua aprovação (${posts.length})</h2><ul class="posts two">${items.join("")}</ul>${more}</section>`;
}

/** Stores the search reads: the switch, and what the last search brought (the Worker doesn't have their keys, so the run tells). */
function stores(cfg: Config, today: TodayRow, run: CollectRunRow | undefined): string {
  const items = SEARCH_STORES.map((key) => {
    const off = cfg.control.storesOff.includes(key);
    // "Amazon (busca)" is Amazon too.
    const sources = (run?.sources ?? []).filter((s) => s.name.toLowerCase().replace(/\s/g, "").startsWith(key));
    const failed = sources.some((s) => s.error) && !sources.some((s) => s.found);
    const [dot, state] = off ? ["", "desligada"] : !sources.length ? ["", "ligada, sem registro na última busca"] : failed ? ["bad", "a última busca falhou"] : ["good", "ligada"];
    const found = sources.reduce((n, s) => n + s.found, 0);
    const seen = sources.length ? `${count(found)} vistos na última busca · ` : "";
    return `<li><span class="dot ${dot}"></span><div><p><b>${esc(storeName(key))}</b> · ${state}</p><p class="meta">${seen}${count(of(today.queued, "store", key))} na fila · ${count(of(today.published, "store", key))} hoje</p></div>
${action("store", off ? "Ligar" : "Desligar", { kind: key, cls: "small" })}</li>`;
  });
  return `<section class="card"><h2>Lojas</h2><p class="note">${run ? `Última busca: ${esc(run.started)}, ${count(run.found)} vistos, ${count(run.previews)} viraram prévia` : "Nenhuma busca registrada ainda"}</p><ul class="stores">${items.join("")}</ul></section>`;
}

function networks(cfg: Config, today: TodayRow, ig: { kind: string; n: number }[], status: InstagramStatus): string {
  const rows = CHANNELS.map((ch) => {
    const mode = ch.mode(cfg);
    const state = mode === "auto" ? "automático" : mode === "manual" ? "você envia pelo botão" : "desligado";
    return `<li><span class="dot ${mode === "off" ? "" : "good"}"></span><div><p><b>${esc(ch.name)}</b> · ${state}</p></div><p class="figure">${count(of(today.sent, "channel", ch.key))}</p></li>`;
  });
  const c = cfg.instagram;
  const done = (Object.keys(KIND_NAMES) as (keyof typeof KIND_NAMES)[]).map((k) => {
    const limit = k === "carousel" ? (c.carousel ? 1 : 0) : c.perDay[k];
    return `${KIND_NAMES[k]} ${of(ig, "kind", k)}/${limit}`;
  });
  const [dot, state] = !c.ready ? ["warn", "não conectado"] : !c.on ? ["", "desligado"] : status.error ? ["bad", "com erro"] : ["good", "automático"];
  rows.push(`<li><span class="dot ${dot}"></span><div><p><b>Instagram</b>${status.username ? ` @${esc(status.username)}` : ""} · ${state}</p>${c.ready ? `<p class="meta">${done.join(" · ")}</p>` : `<p class="meta"><a href="/admin/ajustes#instagram">Como conectar</a></p>`}</div><p class="figure">${count(sum(ig))}</p></li>`);
  const clicks = today.clicks.length ? today.clicks.map((r) => `${esc(CHANNEL_NAMES[r.channel] ?? r.channel)} ${count(r.n)}`).join(" · ") : "nenhum ainda";
  return `<section class="card"><h2>Redes hoje</h2><p class="note">Ofertas enviadas em cada uma</p><ul class="stores">${rows.join("")}</ul><p class="note">Cliques hoje: ${clicks}</p></section>`;
}

function latest(cfg: Config, posts: (PostRow & { published: string })[]): string {
  if (!posts.length) return `<p class="empty">Nada publicado ainda.</p>`;
  const items = posts.map((p) => {
    const buttons: string[] = [];
    if (p.status === "partial") buttons.push(action("retry", "Reenviar onde falhou", { id: p.id, cls: "small primary" }));
    if (p.kind === "deal") {
      if (cfg.instagram.ready) {
        for (const kind of ["story", "feed", "reel"] as const) buttons.push(action("instagram", KIND_NAMES[kind], { id: p.id, kind, cls: "small", confirm: `Publicar o #${p.id} no Instagram (${KIND_NAMES[kind]})?` }));
      } else buttons.push(action("ig-preview", "Amostra Instagram", { id: p.id, cls: "small" }));
      buttons.push(action("video", "Vídeo", { id: p.id, cls: "small" }));
    }
    return line(p, esc(p.published), buttons.join(""));
  });
  return `<ul class="posts two">${items.join("")}</ul>`;
}

const IG_STATUS: Record<InstagramRow["status"], [string, string]> = {
  queued: ["warn", "esperando"],
  running: ["warn", "publicando"],
  published: ["good", "publicado"],
  failed: ["bad", "falhou"],
};

function instagram(rows: InstagramRow[]): string {
  if (!rows.length) return "";
  const items = rows.map((r) => {
    const [cls, text] = IG_STATUS[r.status];
    const link = r.permalink && /^https:\/\/(www\.)?instagram\.com\//.test(r.permalink) ? ` · <a href="${esc(r.permalink)}" target="_blank" rel="noreferrer">abrir</a>` : "";
    return `<li><span class="pill ${cls}">${text}</span><div><p><b>${KIND_NAMES[r.kind]}</b> ${r.post_ids.map((id) => `#${id}`).join(" ")} · ${esc(r.at)}${link}</p>${r.error && r.status === "failed" ? `<p class="meta">${esc(truncate(r.error, 200))}</p>` : ""}</div>${r.status === "failed" ? action("ig-retry", "Tentar de novo", { id: r.id, cls: "small", confirm: "Se a publicação já saiu no Instagram, tentar de novo repete. Continuar?" }) : ""}</li>`;
  });
  return `<section class="card wide"><h2>Instagram</h2><p class="note">Últimas publicações</p><ul class="stores">${items.join("")}</ul></section>`;
}

export async function todayView(cfg: Config, db: Db, status: InstagramStatus, now = new Date()): Promise<string> {
  const [today, queued, waiting, published, run, channels, igToday, igLatest, people] = await Promise.all([
    todayNumbers(db),
    listQueued(db),
    listPending(db),
    latestPublished(db, LATEST_SHOWN),
    lastCollectRun(db),
    channelHealth(db),
    instagramToday(db),
    latestInstagram(db, 6),
    members(cfg),
  ]);
  const wrong = problems(cfg, { today, channels, run, instagram: status });
  const banner = cfg.control.paused
    ? `<div class="status warn"><h2>Publicações pausadas</h2><p>Nada sai sozinho. O que você aprovar espera na fila até você retomar.</p></div>`
    : "";
  const health = wrong.length
    ? `<div class="status bad" role="status"><h2>${wrong.length === 1 ? "Uma coisa precisa" : `${wrong.length} coisas precisam`} de você</h2><ul>${wrong.map((w) => `<li>${esc(w)}</li>`).join("")}</ul></div>`
    : `<div class="status good" role="status"><h2>Tudo funcionando</h2><p>Canais e busca sem erro.</p></div>`;
  const next = queued[0];
  const at = next?.scheduled_at ? new Date(next.scheduled_at) : undefined;
  // An overdue post goes out at the next tick, or when the posting hours open.
  const nextText = cfg.control.paused ? "Pausada" : !next ? "—" : at && at > now ? formatSlot(at, now) : inHours(now, cfg.queue) ? "Em instantes" : `Às ${cfg.queue.startHour}h`;
  const byStore = today.published.map((r) => `${esc(storeName(r.store))} ${count(r.n)}`).join(" · ");
  return `${banner}${health}
<div class="kpis four">
${kpi("Inscritos no Telegram", people === undefined ? "—" : count(people), `+${count(today.joins)} entraram · ${count(today.leaves)} saíram hoje`, " c1")}
${kpi("Publicadas hoje", count(sum(today.published)), byStore || "nenhuma ainda", " c2")}
${kpi("Na fila", count(queued.length), waiting.length ? `${count(waiting.length)} esperando aprovação` : "nenhuma prévia pendente", " c3")}
${kpi("Próxima oferta", nextText, cfg.queue.intervalMinutes ? `no mínimo a cada ${cfg.queue.intervalMinutes} min, das ${hours(cfg.queue)}` : "sem fila: sai ao aprovar", " c4")}
</div>
<div class="layout">
${pending(waiting)}
<section class="card tall"><h2>Na fila</h2><p class="note">Horário de Brasília</p>${queue(queued, now)}</section>
<div class="stack">
${networks(cfg, today, igToday, status)}
${stores(cfg, today, run)}
</div>
${instagram(igLatest)}
<section class="card wide"><h2>Últimas publicadas</h2>${latest(cfg, published)}</section>
</div>`;
}
