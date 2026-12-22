import { CHANNELS } from "../channels/index.ts";
import type { Config } from "../config.ts";
import type { Db } from "../db.ts";
import { channelClicks, channelPosts, clickSeries, inviteJoins, type SeriesPoint, sourceSeries, sourceViews } from "../repo.ts";
import { SITE_SOURCES } from "../site.ts";
import { bars, chart, pivot, sparkline } from "./charts.ts";
import { count, esc, percent, ratio, table } from "./html.ts";
import type { Period } from "./period.ts";

/** Nothing is sent to these two: they only have links. */
const LINK_ONLY = [
  { key: "web", name: "Site" },
  { key: "ai", name: "IA" },
];

/** Every adapter, then the site and the links handed to AI assistants, each with its colour. */
export function dashboardChannels(): { key: string; name: string; slot: number }[] {
  return [...CHANNELS.map((c) => ({ key: c.key as string, name: c.name })), ...LINK_ONLY].map((c, i) => ({ ...c, slot: i + 1 }));
}

export function channelName(key: string): string {
  return dashboardChannels().find((c) => c.key === key)?.name ?? key;
}

const isLinkOnly = (key: string) => LINK_ONLY.some((c) => c.key === key);

const SOURCE_NAMES: Record<string, string> = {
  "": "Direto / sem src",
  x: "X",
  ig: "Instagram",
  tt: "TikTok",
  yt: "YouTube",
  tg: "Telegram",
  wa: "WhatsApp",
  share: "Compartilhado por visitante",
  google: "Google",
  ai: "IA (assistentes, MCP, API)",
  rss: "Feed RSS",
  other: "src desconhecido",
};

/** Set by us, not meant to be shared by hand: that would mix other people into these sources. */
const AUTOMATIC: Record<string, string> = {
  google: "automático, pela busca",
  ai: "automático, MCP e API",
  rss: "automático, no feed",
  share: "automático, botão de enviar",
  other: "qualquer outro ?src=",
};

/** Visits and clicks per ?src=, with every allowed one listed even at zero. */
function sourcesTable(cfg: Config, p: Period, points: SeriesPoint[], views: { source: string; views: number }[], people: Map<string, number>): string {
  const keys = new Set<string>(["", ...SITE_SOURCES, "other", ...points.map((s) => s.series), ...views.map((v) => v.source)]);
  const viewsOf = new Map(views.map((v) => [v.source, v.views]));
  const series = pivot(points, p.buckets);
  const rows = [...keys]
    .map((key) => {
      const trend = series(key);
      return { key, trend, visits: viewsOf.get(key) ?? 0, clicks: trend.reduce((a, b) => a + b, 0) };
    })
    .sort((a, b) => b.clicks - a.clicks || b.visits - a.visits);
  const max = Math.max(1, ...rows.map((r) => Math.max(0, ...r.trend)));
  return table(
    "Origens do site",
    [
      { label: "Origem" },
      { label: "Cliques", numeric: true },
      { label: "Visitas", numeric: true },
      { label: "Pessoas", numeric: true },
      { label: "Cliques por visita", numeric: true },
      { label: "Tendência de cliques" },
      { label: "Link para divulgar" },
    ],
    rows.map(({ key, trend, visits, clicks }) => {
      const query = key ? `?src=${encodeURIComponent(key)}` : "";
      const automatic = AUTOMATIC[key];
      const link = automatic
        ? `${key === "other" ? "" : `<code>${esc(query)}</code> `}<span class="muted">${automatic}</span>`
        : `<code>${key ? esc(query) : "/"}</code><button type="button" class="copy" data-copy="${esc(`${cfg.publicBaseUrl}/${query}`)}" hidden>Copiar</button>`;
      return [
        esc(SOURCE_NAMES[key] ?? key),
        `<b>${count(clicks)}</b>`,
        count(visits),
        count(people.get(key) ?? 0),
        // AI buy links skip the page, so clicks per visit would mean nothing there.
        key === "ai" ? "—" : ratio(clicks, visits),
        sparkline(trend, max),
        link,
      ];
    }),
  );
}

export async function channelsView(cfg: Config, db: Db, p: Period): Promise<string> {
  const [points, clicks, posts, sources, views, invites] = await Promise.all([
    clickSeries(db, p),
    channelClicks(db, p),
    channelPosts(db, p),
    sourceSeries(db, p),
    sourceViews(db, p.from, p.to),
    inviteJoins(db, p),
  ]);
  const channels = dashboardChannels();
  const clicksOf = new Map(clicks.filter((c) => c.target === null).map((c) => [c.channel, c]));
  const postsOf = new Map(posts.filter((c) => c.target === null).map((c) => [c.channel, c.posts]));
  const total = [...clicksOf.values()].reduce((sum, c) => sum + c.clicks, 0);
  const series = pivot(points, p.buckets);

  // The site's "targets" are its sources, which have their own table.
  const places = new Map<string, { channel: string; target: string; posts: number; clicks: number }>();
  const place = (channel: string, target: string) => {
    const key = `${channel}:${target}`;
    if (!places.has(key)) places.set(key, { channel, target, posts: 0, clicks: 0 });
    return places.get(key)!;
  };
  const people = new Map<string, number>();
  for (const c of clicks) {
    if (c.target === null) continue;
    if (isLinkOnly(c.channel)) people.set(c.target, c.people);
    else place(c.channel, c.target).clicks = c.clicks;
  }
  for (const c of posts) if (c.target !== null) place(c.channel, c.target).posts = c.posts;

  return `<div class="layout">
${chart({
  title: `Cliques por canal, ${{ hour: "hora a hora", day: "dia a dia", week: "semana a semana" }[p.step]}`,
  step: p.step,
  kind: "stack",
  wide: true,
  buckets: p.buckets,
  series: channels.map((c) => ({ name: c.name, slot: c.slot, values: series(c.key) })),
})}
${bars(
  "Canal contra canal",
  channels.map((c) => ({ name: c.name, slot: c.slot, value: clicksOf.get(c.key)?.clicks ?? 0 })),
  "Cliques. O Site não inclui os links de IA, que são um canal à parte",
)}
<section class="card">
<h2>Resumo por canal</h2>
<p class="note">Posts: enviados, ou com botão de compartilhar gerado</p>
${table(
  "Resumo por canal",
  [{ label: "Canal" }, { label: "Posts", numeric: true }, { label: "Cliques", numeric: true }, { label: "Pessoas", numeric: true }, { label: "Parte", numeric: true }],
  channels.map((c) => {
    const row = clicksOf.get(c.key);
    const sent = isLinkOnly(c.key) ? "—" : count(postsOf.get(c.key) ?? 0);
    return [esc(c.name), sent, `<b>${count(row?.clicks ?? 0)}</b>`, count(row?.people ?? 0), percent(row?.clicks ?? 0, total)];
  }),
)}
</section>
<section class="card wide">
<h2>Origens do site (cada link ?src=)</h2>
<p class="note">Visitas são páginas vistas. Cliques são nos botões de compra, pela origem de quem visitou.</p>
${sourcesTable(cfg, p, sources, views, people)}
</section>
<section class="card">
<h2>Por grupo ou destino</h2>
${table(
  "Por grupo ou destino",
  [{ label: "Canal" }, { label: "Destino" }, { label: "Posts", numeric: true }, { label: "Cliques", numeric: true }],
  [...places.values()]
    .sort((a, b) => b.clicks - a.clicks)
    .map((d) => [esc(channelName(d.channel)), d.target ? `<code>${esc(d.target)}</code>` : "conta / botão", count(d.posts), `<b>${count(d.clicks)}</b>`]),
)}
</section>
<section class="card">
<h2>Entradas por link de convite</h2>
<p class="note">Links do /link no bot. Retenção: de quem entrou há 7 dias ou mais.</p>
${table(
  "Entradas por link de convite",
  [{ label: "Link" }, { label: "Entraram", numeric: true }, { label: "Saíram", numeric: true }, { label: "Ficaram 7 dias", numeric: true }],
  invites.map((i) => [i.link_name ? esc(i.link_name) : "público / adicionados", count(i.joins), count(i.leaves), percent(i.stayed7, i.old7)]),
)}
</section>
</div>`;
}
