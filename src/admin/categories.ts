import { CATEGORIES, categoryBySlug } from "../categories.ts";
import type { Db } from "../db.ts";
import { storeName } from "../render.ts";
import { categoryClicks, categoryPosts, categoryTrend } from "../repo.ts";
import type { Marketplace } from "../types.ts";
import { dashboardChannels } from "./channels.ts";
import { bars, chart, sparkline } from "./charts.ts";
import { count, esc, percent, ratio, table } from "./html.ts";
import { delta } from "./overview.ts";
import { type Period, periodQuery } from "./period.ts";

export const NO_CATEGORY = "Sem categoria";
/** Stores with a colour of their own; the rest share the last one, so a colour never changes owner. */
const MAIN_STORES: Marketplace[] = ["shopee", "amazon", "mercadolivre", "aliexpress"];
const STEP_SECONDS = { hour: 3600, day: 86_400, week: 7 * 86_400 };

export const categoryName = (slug: string) => {
  const c = categoryBySlug(slug);
  return c ? c.name : NO_CATEGORY;
};

const sum = <T>(rows: T[], of: (row: T) => number) => rows.reduce((n, r) => n + of(r), 0);

export async function categoriesView(db: Db, p: Period): Promise<string> {
  const [clicks, posts, trend] = await Promise.all([categoryClicks(db, p), categoryPosts(db, p), categoryTrend(db, p, STEP_SECONDS[p.step])]);

  const inWindow = clicks.filter((c) => c.clicks > 0);
  const total = sum(inWindow, (c) => c.clicks);
  const uncategorized = sum(inWindow.filter((c) => !c.slug), (c) => c.clicks);
  const stores = [...new Set([...clicks.map((c) => c.marketplace), ...posts.map((c) => c.marketplace)])].sort(
    (a, b) => sum(inWindow.filter((c) => c.marketplace === b), (c) => c.clicks) - sum(inWindow.filter((c) => c.marketplace === a), (c) => c.clicks),
  );

  const series = (by: "category" | "store", keys: (key: string) => boolean) => {
    const values = p.buckets.map(() => 0);
    for (const t of trend) if (t.by === by && keys(t.key) && t.point >= 0 && t.point < values.length) values[t.point]! += t.clicks;
    return values;
  };

  const slugs = [...CATEGORIES.map((c) => c.slug), ""];
  const rows = slugs
    .map((slug) => {
      const mine = clicks.filter((c) => c.slug === slug);
      const published = posts.filter((c) => c.slug === slug);
      return {
        slug,
        clicks: sum(mine, (c) => c.clicks),
        before: sum(mine, (c) => c.clicks_prev),
        posts: sum(published, (c) => c.posts),
        clicked: sum(published, (c) => c.clicked),
        trend: series("category", (k) => k === slug),
      };
    })
    .sort((a, b) => b.clicks - a.clicks || b.posts - a.posts);
  const max = Math.max(1, ...rows.map((r) => Math.max(0, ...r.trend)));

  const storeSeries = [
    ...MAIN_STORES.map((store, i) => ({ name: storeName(store), slot: i + 1, values: series("store", (k) => k === store) })),
    { name: "Outras", slot: 5, values: series("store", (k) => !MAIN_STORES.includes(k)) },
  ];

  const channels = dashboardChannels();
  const cross = (columns: { name: string; of: (slug: string) => number }[], caption: string) =>
    table(
      caption,
      [{ label: "Categoria" }, ...columns.map((c) => ({ label: c.name, numeric: true }))],
      rows.filter((r) => r.clicks > 0).map((r) => [esc(categoryName(r.slug)), ...columns.map((c) => count(c.of(r.slug)))]),
    );
  const cell = (match: (c: (typeof clicks)[number]) => boolean) => sum(clicks.filter(match), (c) => c.clicks);

  return `<p class="hint">Cliques de ofertas (sem cupons), pela categoria do título. <a href="/admin/enquetes${esc(periodQuery(p))}">Ver o que a próxima enquete vai propor →</a></p>
<div class="layout">
${bars(
  "Cliques por categoria",
  rows.filter((r) => r.clicks > 0).map((r) => ({ name: categoryName(r.slug), value: r.clicks })),
  uncategorized ? `${percent(uncategorized, total)} dos cliques são de produtos sem categoria, que não viram opção de enquete` : "Todos os cliques têm categoria",
)}
${bars(
  "Cliques por loja",
  stores.map((store) => ({ name: storeName(store), value: sum(inWindow.filter((c) => c.marketplace === store), (c) => c.clicks) })),
)}
${chart({ title: `Cliques por loja, ${{ hour: "hora a hora", day: "dia a dia", week: "semana a semana" }[p.step]}`, kind: "stack", wide: true, buckets: p.buckets, step: p.step, series: storeSeries })}
<section class="card wide">
<h2>Categorias: interesse e oferta</h2>
<p class="note">Cliques por post compara o interesse com o quanto publicamos. "Com clique" = ofertas publicadas no período que alguém já clicou.</p>
${table(
  "Categorias: interesse e oferta",
  [{ label: "Categoria" }, { label: "Cliques", numeric: true }, { label: "vs. anterior" }, { label: "Posts", numeric: true }, { label: "Cliques/post", numeric: true }, { label: "Com clique", numeric: true }, { label: "Tendência" }],
  rows.map((r) => [
    esc(categoryName(r.slug)),
    `<b>${count(r.clicks)}</b>`,
    delta(r.clicks, r.before, true, true),
    count(r.posts),
    ratio(r.clicks, r.posts),
    percent(r.clicked, r.posts),
    sparkline(r.trend, max),
  ]),
)}
</section>
<section class="card wide">
<h2>Categoria × loja</h2>
<p class="note">De onde vêm os cliques de cada categoria</p>
${cross(
  stores.map((store) => ({ name: storeName(store), of: (slug: string) => cell((c) => c.slug === slug && c.marketplace === store) })),
  "Cliques por categoria e loja",
)}
</section>
<section class="card wide">
<h2>Categoria × canal</h2>
<p class="note">Os grupos (Telegram + WhatsApp) e o X têm enquetes separadas</p>
${cross(
  channels.map((ch) => ({ name: ch.name, of: (slug: string) => cell((c) => c.slug === slug && c.channel === ch.key) })),
  "Cliques por categoria e canal",
)}
</section>
</div>`;
}
