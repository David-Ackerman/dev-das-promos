import type { Config } from "../config.ts";
import type { Db } from "../db.ts";
import { clickSeries, clicksByHour, costLines, costSeries, dashboardTotals, memberSeries, postSeries } from "../repo.ts";
import { chart, pivot } from "./charts.ts";
import { count, esc, percent, table, usd } from "./html.ts";
import type { Period } from "./period.ts";

const X_CALLS: Record<string, string> = { post: "Post", reply: "Resposta com link", poll: "Enquete", read: "Leitura de resultado" };

/** `upIsGood` is false for spend. */
export function delta(now: number, before: number, upIsGood: boolean, short = false): string {
  const versus = short ? "" : " vs. período anterior";
  if (!before) return `<p class="delta">${now ? (short ? "—" : "sem base no período anterior") : "igual" + (short ? "" : " ao período anterior")}</p>`;
  const change = Math.round(((now - before) / before) * 100);
  if (!change) return `<p class="delta">igual${short ? "" : " ao período anterior"}</p>`;
  const good = change > 0 === upIsGood;
  return `<p class="delta"><b class="${good ? "good" : "bad"}">${change > 0 ? "▲ +" : "▼ −"}${Math.abs(change)}%</b>${versus}</p>`;
}

function kpi(label: string, figure: string, sub: string, change: string): string {
  return `<div class="card kpi"><p class="label">${label}</p><p class="figure">${figure}</p><p class="sub">${sub}</p>${change}</div>`;
}

function budget(label: string, spent: number, limit: number, note: string): string {
  const used = limit > 0 ? spent / limit : 0;
  // Sums of fractions of a cent land a hair off the limit.
  const level = used >= 1 - 1e-9 ? "over" : used >= 0.8 ? "warn" : "";
  const status = level === "over" ? " · orçamento atingido" : level === "warn" ? " · perto do limite" : "";
  const fill = used > 0 ? `<rect class="fill ${level}" width="${Math.min(100, used * 100).toFixed(1)}%" height="10" rx="5"/>` : "";
  return `<div class="budget">
<p><b>${label}</b>: ${usd(spent)} de ${usd(limit)}${limit > 0 ? ` (${percent(spent, limit)})` : ""}${status}</p>
<svg class="meter" aria-hidden="true"><rect class="track" width="100%" height="10" rx="5"/>${fill}</svg>
<p class="note">${note}</p>
</div>`;
}

export async function overview(cfg: Config, db: Db, p: Period): Promise<string> {
  const [totals, clicks, posts, members, costs, lines, hours] = await Promise.all([
    dashboardTotals(db, p),
    clickSeries(db, p),
    postSeries(db, p),
    memberSeries(db, p),
    costSeries(db, p),
    costLines(db, p),
    clicksByHour(db, p),
  ]);
  const allDay = Array.from({ length: 24 }, (_, h) => `${p.from} ${String(h).padStart(2, "0")}`);
  const atHour = new Map(hours.map((h) => [h.hour, h.clicks]));
  const { buckets, step } = p;
  const per = { hour: "por hora", day: "por dia", week: "por semana" }[step];
  const allClicks = pivot(clicks.map((c) => ({ ...c, series: "all" })), buckets);
  const postsOf = pivot(posts, buckets);
  const membersOf = pivot(members, buckets);
  const costsOf = pivot(costs, buckets);
  const images = lines.filter((l) => l.area === "images").reduce((sum, l) => sum + l.calls, 0);
  const t = totals;
  const xNote =
    cfg.x.mode === "thread"
      ? "Teto aplicado pelo bot (X_MONTHLY_BUDGET_USD)."
      : `X_MONTHLY_BUDGET_USD só é um teto no modo thread; o modo atual é ${esc(cfg.x.mode)}.`;

  return `<div class="kpis">
${kpi("Cliques", count(t.clicks), `${count(t.people)} pessoas (por IP)`, delta(t.clicks, t.clicks_prev, true))}
${kpi("Posts", count(t.posts), "ofertas e cupons", delta(t.posts, t.posts_prev, true))}
${kpi("Entradas no Telegram", count(t.joins), `${count(t.leaves)} saíram`, delta(t.joins, t.joins_prev, true))}
${kpi("Custo do X", usd(t.x_usd), "API paga", delta(t.x_usd, t.x_usd_prev, false))}
${kpi("Custo de imagens IA", usd(t.images_usd), `${count(images)} ${images === 1 ? "imagem" : "imagens"}`, delta(t.images_usd, t.images_usd_prev, false))}
</div>
<div class="layout">
${chart({ title: `Cliques ${per}`, note: "Todos os canais, sem robôs", kind: "area", buckets, step, series: [{ name: "Cliques", slot: 1, values: allClicks("all") }] })}
${chart({
  title: `Posts ${per}`,
  note: "Publicados, em todos ou em parte dos canais",
  kind: "stack",
  buckets,
  step,
  series: [
    { name: "Ofertas", slot: 1, values: postsOf("deal") },
    { name: "Cupons", slot: 6, values: postsOf("coupon") },
  ],
})}
${chart({
  title: `Entradas e saídas ${per}`,
  note: "Só Telegram: o WhatsApp não informa entradas",
  kind: "group",
  buckets,
  step,
  series: [
    { name: "Entraram", slot: 1, values: membersOf("joined") },
    { name: "Saíram", slot: 6, values: membersOf("left") },
  ],
})}
${chart({
  title: `Custos ${per}`,
  note: "Em dólares, como foram registrados",
  kind: "stack",
  buckets,
  step,
  format: usd,
  series: [
    { name: "X", slot: 3, values: costsOf("x") },
    { name: "Imagens IA", slot: 4, values: costsOf("images") },
  ],
})}
${p.unit === "day" ? chart({ title: "Cliques por hora do dia", note: "Somando todos os dias do período: ajuda a escolher POSTING_HOURS", kind: "stack", wide: true, buckets: allDay, step: "hour", series: [{ name: "Cliques", slot: 1, values: allDay.map((_, h) => atHour.get(h) ?? 0) }] }) : ""}
<section class="card">
<h2>Orçamentos do mês</h2>
<p class="note">Sempre o mês atual, qualquer que seja o período</p>
${budget("X", t.x_month_usd, cfg.x.monthlyBudgetUsd, xNote)}
${budget("Imagens IA", t.images_month_usd, cfg.images.paidMonthlyUsd, "Teto dos modelos pagos (IMAGE_PAID_MONTHLY_USD).")}
</section>
<section class="card">
<h2>Para onde foi o dinheiro</h2>
<p class="note">No período. A IA de texto não tem custo registrado.</p>
${table(
  "Custos do período",
  [{ label: "Item" }, { label: "Chamadas", numeric: true }, { label: "Custo", numeric: true }],
  lines.map((l) => [l.area === "x" ? `X · ${esc(X_CALLS[l.item] ?? l.item)}` : `Imagem · <span class="model">${esc(l.item)}</span>`, count(l.calls), usd(l.usd)]),
)}
</section>
</div>`;
}
