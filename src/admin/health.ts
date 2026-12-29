import { CHANNELS } from "../channels/index.ts";
import type { Db } from "../db.ts";
import { storeName } from "../render.ts";
import {
  aiUsage,
  type CollectRunRow,
  collectRunList,
  deliveryTotals,
  failedDeliverySeries,
  failingPosts,
  imageFallbackReasons,
  imageModelUse,
  imageProblems,
  imageSeries,
  imageTotals,
  lastCollectRun,
  pollProblems,
} from "../repo.ts";
import { COLLECT_HOURS } from "../schedule.ts";
import { duration } from "../timing.ts";
import { truncate } from "../util.ts";
import { channelName } from "./channels.ts";
import { chart, pivot } from "./charts.ts";
import { count, esc, percent, table } from "./html.ts";
import type { Period } from "./period.ts";

const HOUR = 3_600_000;
/** The Worker starts a search at :07 and the workflow needs a minute or two to begin. */
const START_GRACE_MINUTES = 30;
const RUNS = 20;
const PROBLEMS = 30;

const RUN_STATUS: Record<CollectRunRow["status"], [string, string]> = {
  ok: ["good", "sem problemas"],
  warnings: ["warn", "com avisos"],
  failed: ["bad", "falhou"],
  interrupted: ["bad", "interrompida"],
  running: ["warn", "rodando"],
};
const pill = (status: CollectRunRow["status"]) => `<span class="pill ${RUN_STATUS[status][0]}">${RUN_STATUS[status][1]}</span>`;

const FALLBACK: Record<string, string> = {
  failed: "a IA de imagem falhou",
  daily_limit: "limite diário atingido",
  budget: "orçamento do mês atingido",
  no_model: "sem modelo de imagem (IMAGE_MODEL)",
  other: "outro",
};
const OUTCOME: Record<string, string> = { ai: "Cena de IA", branded: "Fundo da marca", kept: "Foto ruim mantida", skipped: "Produto pulado", error: "Erro ao trocar" };

/** The newest search hour (Brasília) that should already have started a run, or undefined before the first ever. */
export function expectedSearch(now: Date, hours = COLLECT_HOURS): Date {
  const local = now.getTime() - 3 * HOUR - START_GRACE_MINUTES * 60_000;
  const day = Math.floor(local / (24 * HOUR)) * 24 * HOUR;
  const past = [...hours].reverse().find((h) => day + h * HOUR <= local);
  const slot = past !== undefined ? day + past * HOUR : day - 24 * HOUR + Math.max(...hours) * HOUR;
  return new Date(slot + 3 * HOUR);
}

/** Set when the scheduled search didn't run: the run list only knows what did. */
export function missedSearch(lastStartedIso: string | undefined, now = new Date()): string | undefined {
  if (!lastStartedIso) return undefined;
  const expected = expectedSearch(now);
  if (new Date(lastStartedIso).getTime() >= expected.getTime()) return undefined;
  return `A busca das ${new Date(expected.getTime() - 3 * HOUR).getUTCHours()}h não rodou. Veja o cron do Worker, o GH_DISPATCH_TOKEN e a aba Actions do GitHub.`;
}

function lastRun(run: CollectRunRow | undefined): string {
  if (!run) return `<section class="card wide"><h2>Última busca</h2><p class="empty">Nenhuma registrada ainda: o registro começa na primeira busca depois do deploy.</p></section>`;
  const missed = missedSearch(run.started_iso);
  const skipped = run.skipped;
  const facts: [string, string][] = [
    ["Ofertas encontradas", count(run.found)],
    ["Prévias", count(run.previews)],
    ["Aprovadas sozinhas", count(run.auto_approved)],
    ["Expiradas", count(run.expired)],
    ["Encerradas", count(run.ended)],
    ["Textos refeitos", count(run.healed)],
  ];
  const skips = [
    ["palavra bloqueada", skipped.blocked],
    ["desconto fake", skipped.fake],
    ["baixa qualidade", skipped.weak],
    ["sem foto", skipped.photo],
  ].filter(([, n]) => n);
  return `<section class="card wide">
<h2>Última busca <small class="muted">#${run.id} · ${esc(run.started)}${run.seconds === null ? "" : ` · ${duration(run.seconds * 1000)}`}</small> ${pill(run.status)}</h2>
${missed ? `<p class="alert" role="alert">${esc(missed)}</p>` : ""}
<dl class="facts">${facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join("")}</dl>
${skips.length ? `<p class="note">Puladas: ${skips.map(([k, n]) => `${count(Number(n))} por ${k}`).join(" · ")}.</p>` : ""}
${run.poll_winner ? `<p class="note">Vencedor da enquete aplicado na busca: ${esc(run.poll_winner)}.</p>` : ""}
${table(
  "Lojas na última busca",
  [{ label: "Fonte" }, { label: "Ofertas", numeric: true }, { label: "Tempo", numeric: true }, { label: "Erro" }],
  run.sources.map((s) => [esc(s.name), count(s.found), duration(s.ms), s.error ? `<span class="wrap">${esc(s.error)}</span>` : "—"]),
  "Nenhuma fonte consultada.",
)}
${run.errors.length ? `<h3>Erros e avisos</h3><ul class="errors">${run.errors.map((e) => `<li>${esc(e)}</li>`).join("")}</ul>` : ""}
${Object.keys(run.steps).length ? `<p class="note">Tempo por etapa: ${Object.entries(run.steps).map(([k, ms]) => `${esc(k)} ${duration(ms)}`).join(" · ")}</p>` : ""}
</section>`;
}

const seconds = (ms: number) => `${(ms / 1000).toFixed(1).replace(".", ",")}s`;

export async function healthView(db: Db, p: Period): Promise<string> {
  const [last, runs, failing, deliveries, deliveryFails, images, models, reasons, photoSeries, photoProblems, polls, textModels] = await Promise.all([
    lastCollectRun(db),
    collectRunList(db, p, RUNS),
    failingPosts(db, p, PROBLEMS),
    deliveryTotals(db, p),
    failedDeliverySeries(db, p),
    imageTotals(db, p),
    imageModelUse(db, p),
    imageFallbackReasons(db, p),
    imageSeries(db, p),
    imageProblems(db, p, PROBLEMS),
    pollProblems(db, p),
    aiUsage(db, p),
  ]);
  const { buckets, step } = p;
  const per = { hour: "por hora", day: "por dia", week: "por semana" }[step];
  const failedTries = deliveries.reduce((n, d) => n + d.failed, 0);
  const tries = deliveries.reduce((n, d) => n + d.failed + d.sent, 0);
  const postsFailing = failing[0]?.total ?? 0;
  const fallbacks = images.branded + images.kept;
  const failures = pivot(deliveryFails, buckets);
  const photos = pivot(photoSeries, buckets);

  const kpi = (label: string, figure: string, sub: string) => `<div class="card kpi"><p class="label">${label}</p><p class="figure">${figure}</p><p class="sub">${sub}</p></div>`;

  return `<div class="kpis">
${kpi("Posts com falha", count(postsFailing), "failed ou parcial no período")}
${kpi("Envios que falharam", percent(failedTries, tries), `${count(failedTries)} de ${count(tries)} tentativas`)}
${kpi("Fotos sem cena de IA", percent(fallbacks, images.needed), `${count(fallbacks)} de ${count(images.needed)} que precisavam`)}
${kpi("IA de imagem falhou", percent(images.ai_failed, images.ai_tried), `${count(images.ai_failed)} de ${count(images.ai_tried)} em que foi tentada`)}
${kpi("Buscas com falha", count(runs[0]?.broken ?? 0), `de ${count(runs[0]?.total ?? 0)} no período`)}
</div>
<div class="layout">
${lastRun(last)}
<section class="card wide">
<h2>Posts com falha</h2>
<p class="note">Ainda sem chegar a algum destino. O botão de reenviar da prévia no Telegram reenvia só o que faltou.${postsFailing > failing.length ? ` Mostrando ${failing.length} de ${count(postsFailing)}.` : ""}</p>
${table(
  "Posts com falha",
  [{ label: "Produto" }, { label: "Loja" }, { label: "Situação" }, { label: "Quando" }, { label: "O que falhou" }],
  failing.map((f) => [
    `<span class="product">${esc(truncate(f.title, 80))} <small>#${f.id}${f.kind === "coupon" ? " · cupom" : ""}</small></span>`,
    esc(storeName(f.marketplace)),
    esc(f.status === "publishing" ? "travado publicando" : f.status === "partial" ? "parcial" : "falhou"),
    esc(f.at),
    `<span class="wrap">${
      f.failures.length
        ? f.failures.map((e) => `${esc(channelName(e.channel))}${e.target ? ` <code>${esc(e.target)}</code>` : ""}: ${esc(e.error ?? "?")}`).join("<br>")
        : f.status === "failed" && !f.previewed ? "a prévia não chegou ao Telegram" : "sem detalhe registrado"
    }</span>`,
  ]),
  "Nenhum post com falha neste período.",
)}
</section>
${chart({ title: `Envios que falharam ${per}`, note: "Só envios automáticos; botões de compartilhar não falham", kind: "stack", buckets, step, series: CHANNELS.map((c, i) => ({ name: c.name, slot: i + 1, values: failures(c.key) })) })}
<section class="card">
<h2>Envios por canal</h2>
<p class="note">"Recuperados" = falharam e chegaram numa nova tentativa</p>
${table(
  "Envios por canal",
  [{ label: "Canal" }, { label: "Enviados", numeric: true }, { label: "Falhas", numeric: true }, { label: "Recuperados", numeric: true }],
  deliveries.map((d) => [esc(channelName(d.channel)), count(d.sent), count(d.failed), count(d.recovered)]),
)}
</section>
${chart({
  title: `Fotos trocadas ou com problema ${per}`,
  note: "Fotos boas da loja ficam de fora",
  kind: "stack",
  wide: true,
  buckets,
  step,
  series: Object.entries(OUTCOME).map(([key, name], i) => ({ name, slot: i + 1, values: photos(key) })),
})}
<section class="card wide">
<h2>Fotos no período</h2>
<p class="note">${images.since ? `Registro desde ${esc(images.since)}.` : "O registro começa depois do deploy."}${images.check_failed ? ` A checagem da foto falhou ${count(images.check_failed)} vezes (os pixels decidiram).` : ""}</p>
${table(
  "Fotos no período",
  [{ label: "Resultado" }, { label: "Fotos", numeric: true }],
  [
    ["Foto da loja estava boa", count(images.store)],
    ["Cena de IA", count(images.ai)],
    ["Fundo da marca (sem IA)", count(images.branded)],
    ["Foto ruim mantida", count(images.kept)],
    ["Produto pulado (sem foto)", count(images.skipped)],
    ["Erro ao trocar a foto", count(images.errors)],
  ],
)}
${reasons.length ? `<h3>Por que não saiu cena de IA</h3>${table("Motivos", [{ label: "Motivo" }, { label: "Fotos", numeric: true }], reasons.map((r) => [esc(FALLBACK[r.reason] ?? r.reason), count(r.n)]))}` : ""}
</section>
<section class="card wide">
<h2>Modelos de imagem</h2>
<p class="note">Cada tentativa de cada modelo da lista IMAGE_MODEL</p>
${table(
  "Modelos de imagem",
  [{ label: "Modelo" }, { label: "Tentativas", numeric: true }, { label: "Falha", numeric: true }, { label: "Tempo", numeric: true }, { label: "Último erro" }],
  models.map((m) => [
    `<span class="product model">${esc(m.model)}</span>${m.over_budget ? ` <small class="muted">${count(m.over_budget)}× sem orçamento</small>` : ""}`,
    count(m.tries),
    percent(m.errors + m.rejected, m.tries),
    m.p50_ms === null ? "—" : duration(m.p50_ms),
    `<span class="wrap">${esc(m.last_error ?? "—")}</span>`,
  ]),
  "Nenhuma tentativa neste período.",
)}
</section>
<section class="card wide">
<h2>Modelos de texto</h2>
<p class="note">Legendas, revisão e nicho: quantas vezes cada modelo respondeu direito e em quanto tempo</p>
${table(
  "Modelos de texto",
  [{ label: "Tarefa" }, { label: "Modelo" }, { label: "Tentativas", numeric: true }, { label: "Deu certo", numeric: true }, { label: "Mediana", numeric: true }, { label: "p90", numeric: true }],
  textModels.map((m) => [esc(m.task), `<span class="product model">${esc(m.model)}</span>`, count(m.calls), percent(m.ok, m.calls), seconds(m.p50_ms), seconds(m.p90_ms)]),
  "Nenhuma chamada registrada neste período.",
)}
</section>
<section class="card wide">
<h2>Últimos problemas de foto</h2>
${table(
  "Últimos problemas de foto",
  [{ label: "Quando" }, { label: "Produto" }, { label: "Resultado" }, { label: "Motivo" }],
  photoProblems.map((r) => [
    esc(r.at),
    `<span class="product">${esc(truncate(r.title, 70))}${r.post_id ? ` <small>#${r.post_id}</small>` : ""}</span>`,
    esc(OUTCOME[r.outcome] ?? r.outcome),
    `<span class="wrap">${esc(r.detail ?? (r.fallback ? (FALLBACK[r.fallback] ?? r.fallback) : "—"))}</span>`,
  ]),
  "Nenhum problema de foto neste período.",
)}
</section>
<section class="card wide">
<h2>Buscas no período</h2>
${table(
  "Buscas no período",
  [{ label: "Quando" }, { label: "Situação" }, { label: "Ofertas", numeric: true }, { label: "Prévias", numeric: true }, { label: "Duração", numeric: true }, { label: "Primeiro erro" }],
  runs.map((r) => [esc(r.started), pill(r.status), count(r.found), count(r.previews), r.seconds === null ? "—" : duration(r.seconds * 1000), `<span class="wrap">${esc(r.first_error ?? "—")}</span>`]),
  "Nenhuma busca registrada neste período.",
)}
</section>
${
  polls.length
    ? `<section class="card wide"><h2>Enquetes com problema</h2>${table("Enquetes com problema", [{ label: "Enquete" }, { label: "Problema" }, { label: "Quando" }], polls.map((x) => [`#${x.id} · ${x.audience === "x" ? "X" : "grupos"}`, { failed: "não foi enviada", stuck: "parada", uncounted: "votos não contados" }[x.problem], esc(x.at)]))}</section>`
    : ""
}
</div>`;
}
