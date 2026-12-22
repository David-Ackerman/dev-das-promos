import { categoryOf } from "../categories.ts";
import type { Db } from "../db.ts";
import { storeName } from "../render.ts";
import { clickedDeals, type DealRow, promptVersions, type UnclickedDeal, unclickedDeals } from "../repo.ts";
import { truncate } from "../util.ts";
import { channelName } from "./channels.ts";
import { type Bar, bars } from "./charts.ts";
import { type Column, count, esc, percent, ratio, reais, table } from "./html.ts";
import type { Period } from "./period.ts";

const TOP = 50;
const UNCLICKED = 100;
const MAX_BARS = 10;
const NO_CATEGORY = "Sem categoria";
/** categoryOf takes a few µs a title; past this many the rest is one bar (the Worker has 10 ms of CPU). */
const CATEGORIZED = 400;
const NOT_CATEGORIZED = "Ofertas menos clicadas";

const DEAL_COLUMNS: Column[] = [
  { label: "Produto" },
  { label: "Loja" },
  { label: "Categoria" },
  { label: "Preço", numeric: true },
  { label: "Desconto", numeric: true },
];

function dealCells(d: DealRow): string[] {
  const was = d.original_price_cents && d.discount_pct > 0 ? `<s class="was">${reais(d.original_price_cents)}</s>` : "";
  const ended = d.ended ? ' <small class="tag">encerrada</small>' : "";
  return [
    `<span class="product">${esc(truncate(d.title, 90))} <small>#${d.id}</small>${ended}</span>`,
    esc(storeName(d.marketplace)),
    esc(categoryOf(d.title)?.name ?? NO_CATEGORY),
    `${was}${reais(d.price_cents)}`,
    d.discount_pct > 0 ? `−${d.discount_pct}%` : "—",
  ];
}

function unclickedTable(caption: string, rows: UnclickedDeal[]): string {
  return table(
    caption,
    [...DEAL_COLUMNS, { label: "Publicada" }, { label: "Saiu em" }],
    rows.map((d) => [...dealCells(d), esc(d.published ?? "—"), esc(d.channels ? d.channels.split(",").map(channelName).join(", ") : "—")]),
    "Nenhuma oferta com zero cliques neste período.",
  );
}

/** Biggest first; past MAX_BARS the tail becomes one bar. */
function ranked(totals: Map<string, number>): Bar[] {
  const all = [...totals].map(([name, value]) => ({ name, value })).sort((a, b) => b.value - a.value);
  if (all.length <= MAX_BARS) return all;
  const rest = all.slice(MAX_BARS - 1);
  return [...all.slice(0, MAX_BARS - 1), { name: `Outras (${rest.length})`, value: rest.reduce((sum, b) => sum + b.value, 0) }];
}

export async function dealsView(db: Db, p: Period): Promise<string> {
  const [clicked, unclicked, prompts] = await Promise.all([clickedDeals(db, p), unclickedDeals(db, p, UNCLICKED), promptVersions(db, p)]);

  const byStore = new Map<string, number>();
  const byCategory = new Map<string, number>();
  for (const [i, d] of clicked.entries()) {
    const store = storeName(d.marketplace);
    const category = i < CATEGORIZED ? (categoryOf(d.title)?.name ?? NO_CATEGORY) : NOT_CATEGORIZED;
    byStore.set(store, (byStore.get(store) ?? 0) + d.clicks);
    byCategory.set(category, (byCategory.get(category) ?? 0) + d.clicks);
  }

  const cold = unclicked.deals.filter((d) => !d.too_new);
  const fresh = unclicked.deals.filter((d) => d.too_new);
  const coldTotal = cold[0]?.total ?? 0;
  const freshTotal = fresh[0]?.total ?? 0;

  return `<div class="kpis three">
<div class="card kpi"><p class="label">Ofertas com cliques</p><p class="figure">${count(clicked.length)}</p><p class="sub">de qualquer data de publicação</p></div>
<div class="card kpi"><p class="label">Zero cliques</p><p class="figure">${count(coldTotal)}</p><p class="sub">${percent(coldTotal, unclicked.judged)} das ${count(unclicked.judged)} publicadas há mais de 24h</p></div>
<div class="card kpi"><p class="label">Cedo para julgar</p><p class="figure">${count(freshTotal)}</p><p class="sub">sem clique, publicadas há menos de 24h</p></div>
</div>
<div class="layout">
${bars("Cliques por loja", ranked(byStore))}
${bars(
  "Cliques por categoria",
  ranked(byCategory),
  clicked.length > CATEGORIZED
    ? `Das ${CATEGORIZED} ofertas mais clicadas; as outras ${count(clicked.length - CATEGORIZED)} ficam em "${NOT_CATEGORIZED}"`
    : "As mesmas categorias das páginas do site",
)}
<section class="card wide">
<h2>Ofertas mais clicadas</h2>
<p class="note">Cliques dentro do período. Cupons ficam de fora.${clicked.length > TOP ? ` Mostrando ${TOP} de ${count(clicked.length)}.` : ""}</p>
${table(
  "Ofertas mais clicadas",
  // Clicks right after the product, so a phone shows them without scrolling sideways.
  [{ label: "#", numeric: true }, DEAL_COLUMNS[0]!, { label: "Cliques", numeric: true }, { label: "Pessoas", numeric: true }, ...DEAL_COLUMNS.slice(1)],
  clicked.slice(0, TOP).map((d, i) => {
    const [product, ...rest] = dealCells(d);
    return [String(i + 1), product!, `<b>${count(d.clicks)}</b>`, count(d.people), ...rest];
  }),
  "Nenhuma oferta teve clique neste período.",
)}
</section>
<section class="card wide">
<h2>Publicadas com zero cliques</h2>
<p class="note">Publicadas no período, há mais de 24h, e nunca clicadas em nenhum canal.${coldTotal > cold.length ? ` Mostrando as ${cold.length} mais recentes de ${count(coldTotal)}.` : ""}</p>
${unclickedTable("Publicadas com zero cliques", cold)}
${fresh.length ? `<details><summary>Cedo para julgar: ${count(freshTotal)} sem clique com menos de 24h</summary>${unclickedTable("Cedo para julgar", fresh)}</details>` : ""}
</section>
<section class="card wide">
<h2>Por versão do prompt</h2>
<p class="note">Cliques das ofertas publicadas no período, pela versão do texto da IA que as escreveu</p>
${table(
  "Por versão do prompt",
  [{ label: "Versão" }, { label: "Posts", numeric: true }, { label: "Cliques", numeric: true }, { label: "Cliques/post", numeric: true }],
  prompts.map((v) => [esc(v.version), count(v.posts), `<b>${count(v.clicks)}</b>`, ratio(v.clicks, v.posts)]),
)}
</section>
</div>`;
}
