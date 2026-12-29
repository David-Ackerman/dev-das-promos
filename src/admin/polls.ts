import { categoryBySlug } from "../categories.ts";
import type { Config, PollAudience } from "../config.ts";
import type { Db } from "../db.ts";
import { effect, MIN_CLICKS, pollChannels, type PollRanking, pollRanking } from "../polls.ts";
import { storeName } from "../render.ts";
import { activeWinners, type PollReport, pollReports } from "../repo.ts";
import { categoryName } from "./categories.ts";
import { channelName } from "./channels.ts";
import { count, esc, percent, plain, table } from "./html.ts";
import type { Period } from "./period.ts";

const AUDIENCE: Record<PollAudience, string> = { groups: "Grupos (Telegram + WhatsApp)", x: "X" };
const WEEKDAY = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];
const HISTORY = 30;

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

function status(p: PollReport): string {
  if (p.stale_preview) return "prévia vencida";
  if (p.stale_result) return "resultado vencido";
  return (
    {
      pending: "esperando sua aprovação",
      sending: "enviando",
      open: "aberta",
      closing: "apurando",
      closed: "resultado esperando aprovação",
      applied: "aplicada",
      ignored: "ignorada",
      declined: "descartada",
      expired: "expirada",
      failed: "não foi enviada",
    }[p.status] ?? p.status
  );
}

function nextRanking(cfg: Config, audience: PollAudience, r: PollRanking, winner: { winner: string; until: string } | undefined): string {
  const at = cfg.polls[audience].at;
  const when = at ? `Próxima prévia: ${WEEKDAY[at.day]}, ${at.hour}h` : "Desligada (só com /enquete)";
  const sendable = pollChannels(cfg, audience).length > 0;
  const window = `cliques de ${r.days} dias${r.everyChannel ? " em todos os canais (este público teve poucos)" : ` em ${r.channels.map(channelName).join(" + ")}`}`;
  const active = winner ? categoryBySlug(winner.winner) : undefined;

  const rows = r.options.map((o, i) => {
    const score = r.scores.find((s) => s.slug === o.slug)!;
    const stores = r.rows
      .filter((row) => row.slug === o.slug && row.clicks > 0)
      .sort((a, b) => b.clicks - a.clicks)
      .map((row) => `${esc(storeName(row.marketplace))} ${percent(row.clicks, score.clicks)}`);
    const fresh = i === r.options.length - 1 ? ' <small class="muted">aposta nova</small>' : "";
    return [`${esc(plain(o.label))}${fresh}`, `<b>${count(score.clicks)}</b>`, count(score.posts), stores.length ? `<span class="wrap">${stores.join(" · ")}</span>` : "—"];
  });

  return `<section class="card">
<h2>${AUDIENCE[audience]}</h2>
<p class="note">${when}. Opções que sairiam agora, por ${esc(window)}.</p>
${!sendable ? '<p class="alert">Nenhum canal envia esta enquete com a configuração atual.</p>' : ""}
${r.clicks < MIN_CLICKS ? `<p class="alert">Só ${count(r.clicks)} cliques com categoria (mínimo ${MIN_CLICKS}): a escolha é fraca.</p>` : ""}
${table(`Próxima enquete: ${AUDIENCE[audience]}`, [{ label: "Opção" }, { label: "Cliques", numeric: true }, { label: "Posts", numeric: true }, { label: "Lojas" }], rows)}
${r.uncategorized ? `<p class="note">${count(r.uncategorized)} cliques de produtos sem categoria ficaram de fora.</p>` : ""}
<p class="winner">${active ? `Vencedor em vigor até ${esc(winner!.until)}: <b>${esc(categoryName(active.slug))}</b>. ${esc(capital(effect(cfg, audience, active.name)))}.` : "Nenhum vencedor em vigor."}</p>
</section>`;
}

function history(p: PollReport): string {
  const total = (p.votes ?? []).reduce((a, b) => a + Number(b), 0);
  const max = Math.max(1, ...(p.votes ?? []));
  const counted = p.places.filter((m) => m.votes);
  const options = p.options
    .map((o, i) => {
      const votes = Number(p.votes?.[i] ?? 0);
      const won = p.winner === o.slug;
      const width = p.votes && votes ? `<rect class="f1" width="${Math.round((votes / max) * 100)}%" height="8" rx="4"/>` : "";
      return `<li${won ? ' class="won"' : ""}><span class="name">${esc(plain(o.label))}${won ? ' <small class="pill good">vencedor</small>' : ""}</span><svg class="bar" aria-hidden="true">${width}</svg><span class="value">${p.votes ? `${count(votes)} <small>${total ? Math.round((votes / total) * 100) : 0}%</small>` : "—"}</span></li>`;
    })
    .join("");
  const when = [p.sent ? `enviada ${p.sent}` : `criada ${p.created}`, p.status === "open" && p.closes ? `fecha ${p.closes}` : "", p.closed ? `apurada ${p.closed}` : "", p.status === "applied" && p.applied_until ? `vale até ${p.applied_until}` : ""]
    .filter(Boolean)
    .join(" · ");
  const places = p.places.map((m) => `${channelName(m.channel)}${p.votes && !m.votes ? " (sem contagem)" : ""}`);
  return `<article class="card poll">
<h2>Enquete #${p.id} · ${p.audience === "x" ? "X" : "grupos"} <span class="pill">${status(p)}</span></h2>
<p class="note">${esc(when)}${places.length ? ` · ${esc([...new Set(places)].join(", "))}` : ""}</p>
<ul class="bars">${options}</ul>
${p.votes ? `<p class="note">${count(total)} ${total === 1 ? "voto" : "votos"} contados em ${counted.length} ${counted.length === 1 ? "lugar" : "lugares"}. O WhatsApp não devolve votos.</p>` : ""}
</article>`;
}

export async function pollsView(cfg: Config, db: Db, p: Period): Promise<string> {
  const [groups, x, winners, polls] = await Promise.all([pollRanking(db, "groups"), pollRanking(db, "x"), activeWinners(db), pollReports(db, p, HISTORY)]);
  const winnerOf = (a: PollAudience) => winners.find((w) => w.audience === a);
  const votes = polls.reduce((n, poll) => n + (poll.votes ?? []).reduce((a, b) => a + Number(b), 0), 0);

  return `<p class="hint">As próximas opções usam os últimos dias, não o período escolhido. Nada é enviado nem aplicado sem a sua aprovação no Telegram.</p>
<div class="layout">
${nextRanking(cfg, "groups", groups, winnerOf("groups"))}
${nextRanking(cfg, "x", x, winnerOf("x"))}
</div>
<h2 class="section">Histórico no período <small class="muted">${count(polls.length)} enquetes · ${count(votes)} votos</small></h2>
${polls.length ? `<div class="layout">${polls.map(history).join("\n")}</div>` : '<p class="empty">Nenhuma enquete neste período.</p>'}`;
}
