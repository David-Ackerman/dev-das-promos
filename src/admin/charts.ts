import type { SeriesPoint } from "../repo.ts";
import { count, esc, table } from "./html.ts";

/**
 * Charts as SVG, drawn by the Worker, no library. Across they use percentages and down pixels, so they
 * fit any width without stretching the text and without inline styles (the page's CSP allows none).
 * Each has its numbers in a table below; the tooltip script reads that table, so hover never is the only way.
 */
const HEIGHT = 200;
const MAX_BAR_PX = 14;
/** About how wide a plot is on a desktop: in a card, and across the whole row. */
const PLOT_PX = { card: 500, wide: 1080 };

export interface Series {
  name: string;
  /** 1-6, the colour (--s1…--s6). It follows the thing, never its rank. */
  slot: number;
  values: number[];
}

export interface ChartSpec {
  title: string;
  note?: string;
  kind: "area" | "stack" | "group";
  buckets: string[];
  /** What a point is, for the table's first column. */
  step?: "hour" | "day" | "week";
  series: Series[];
  /** For what isn't a count (money). */
  format?: (n: number) => string;
  /** Takes the whole row of the grid. */
  wide?: boolean;
}

/**
 * A lookup of one series' values, with a zero for every bucket without rows. A point counts in the last
 * bucket that starts at or before it, so days add up into weeks.
 */
export function pivot(points: SeriesPoint[], buckets: string[]): (key: string) => number[] {
  const indexOf = new Map(buckets.map((b, i) => [b, i]));
  const byKey = new Map<string, number[]>();
  for (const p of points) {
    let i = indexOf.get(p.bucket);
    if (i === undefined) {
      i = buckets.findLastIndex((start) => start <= p.bucket);
      if (i < 0) continue;
      indexOf.set(p.bucket, i);
    }
    let values = byKey.get(p.series);
    if (!values) byKey.set(p.series, (values = buckets.map(() => 0)));
    values[i]! += p.value;
  }
  return (key) => byKey.get(key) ?? buckets.map(() => 0);
}

/** "2026-12-17" -> "17/12", "2026-12-17 09" -> "09h". */
export function bucketLabel(bucket: string): string {
  return bucket.length > 10 ? `${bucket.slice(11)}h` : `${bucket.slice(8, 10)}/${bucket.slice(5, 7)}`;
}

/** Round axis steps; `whole` = a count, never a fractional step. */
export function axisTicks(max: number, whole: boolean): number[] {
  if (max <= 0) return [0];
  const raw = max / 3;
  const power = 10 ** Math.floor(Math.log10(raw));
  let step = ([1, 2, 5, 10].find((m) => m * power >= raw * (1 - 1e-9)) ?? 10) * power;
  if (whole) step = Math.max(1, Math.ceil(step - 1e-9));
  const steps = Math.ceil(max / step - 1e-9);
  return Array.from({ length: steps + 1 }, (_, i) => Number((i * step).toPrecision(12)));
}

const round = (n: number) => Math.round(n * 100) / 100;

function areaMarks(series: Series[], x: (i: number) => number, y: (v: number) => number): string {
  return series
    .map((s) => {
      // The stretched inner viewBox is 1000 wide; the stroke doesn't stretch with it.
      const line = `M${s.values.map((v, i) => `${round(x(i) * 10)} ${y(v)}`).join("L")}`;
      const last = s.values.length - 1;
      return `<svg class="stretch" width="100%" height="${HEIGHT}" viewBox="0 0 1000 ${HEIGHT}" preserveAspectRatio="none"><path class="wash f${s.slot}" d="${line}V${HEIGHT}H${round(x(0) * 10)}Z"/><path class="line l${s.slot}" d="${line}" vector-effect="non-scaling-stroke"/></svg><circle class="dot f${s.slot}" cx="${x(last)}%" cy="${y(s.values[last]!)}" r="3.5"/>`;
    })
    .join("");
}

/** One bar, rounded at its data end only: a square piece covers the lower corners. */
function barMark(slot: number, left: number, width: number, top: number, height: number, rounded: boolean): string {
  const at = `x="${round(left)}%" width="${round(width)}%" class="f${slot}"`;
  if (!rounded || height <= 5) return `<rect ${at} y="${round(top)}" height="${round(height)}"/>`;
  return `<rect ${at} y="${round(top)}" height="${round(height)}" rx="3"/><rect ${at} y="${round(top + height - 3)}" height="3"/>`;
}

function barMarks(spec: ChartSpec, x: (i: number) => number, y: (v: number) => number): string {
  const { series, buckets } = spec;
  const stacked = spec.kind === "stack";
  const columns = stacked ? 1 : series.length;
  const widest = (MAX_BAR_PX / (spec.wide ? PLOT_PX.wide : PLOT_PX.card)) * 100;
  const width = Math.min(widest, ((100 / buckets.length) * 0.56) / columns);
  let out = "";
  for (let i = 0; i < buckets.length; i++) {
    const left = x(i) - (width * columns) / 2;
    const top = stacked ? series.findLast((s) => s.values[i]! > 0) : undefined;
    let below = 0;
    series.forEach((s, j) => {
      const value = s.values[i]!;
      if (value <= 0) return;
      // 2 px between stacked parts, taken from the part above.
      const bottom = y(below) - (below > 0 ? 2 : 0);
      const height = Math.max(1, bottom - y(below + value));
      out += barMark(s.slot, stacked ? left : left + j * width, stacked ? width : width * 0.9, bottom - height, height, !stacked || s === top);
      if (stacked) below += value;
    });
  }
  return out;
}

function plot(spec: ChartSpec, format: (n: number) => string): string {
  const { buckets, series } = spec;
  const highs = buckets.map((_, i) =>
    spec.kind === "stack" ? series.reduce((sum, s) => sum + s.values[i]!, 0) : Math.max(...series.map((s) => s.values[i]!)),
  );
  const max = Math.max(0, ...highs);
  const ticks = axisTicks(max, !spec.format);
  const top = ticks[ticks.length - 1] || 1;
  const x = (i: number) => round(((i + 0.5) / buckets.length) * 100);
  const y = (v: number) => round(HEIGHT - (v / top) * HEIGHT);

  let axes = "";
  for (const tick of ticks) {
    // "$" alone on the axis: there's only room for the number.
    axes += `<line class="${tick ? "gridline" : "baseline"}" x1="0" x2="100%" y1="${y(tick)}" y2="${y(tick)}"/><text class="tick" x="-8" y="${y(tick) + 4}" text-anchor="end">${esc(format(tick).replace("US$ ", "$"))}</text>`;
  }
  // At most five labels: that's what fits on a phone.
  const every = Math.max(1, Math.ceil(buckets.length / 5));
  for (let i = 0; i < buckets.length; i += every) {
    axes += `<text class="tick" x="${x(i)}%" y="${HEIGHT + 20}" text-anchor="middle">${bucketLabel(buckets[i]!)}</text>`;
  }
  const marks = !max ? "" : spec.kind === "area" ? areaMarks(series, x, y) : barMarks(spec, x, y);
  const summary = series.map((s) => `${s.name} ${format(s.values.reduce((a, b) => a + b, 0))}`).join(", ");
  return `<div class="plot"><svg width="100%" height="${HEIGHT + 28}" role="img" tabindex="0" aria-label="${esc(`${spec.title}: ${summary}. Use as setas para ver cada ponto.`)}" data-points="${buckets.length}">${axes}${marks}<line class="cross" y1="0" y2="${HEIGHT}" visibility="hidden"/></svg>${max ? "" : '<p class="nodata">Sem dados no período</p>'}</div>`;
}

const POINT_LABEL = { hour: "Hora", day: "Dia", week: "Semana de" };

export function chart(spec: ChartSpec): string {
  const format = spec.format ?? count;
  const { series, buckets } = spec;
  const withTotal = spec.kind === "stack" && series.length > 1;
  const columns = [
    { label: POINT_LABEL[spec.step ?? "day"] },
    ...series.map((s) => ({ label: s.name, numeric: true })),
    ...(withTotal ? [{ label: "Total", numeric: true }] : []),
  ];
  const rows = buckets.map((bucket, i) => [
    bucketLabel(bucket),
    ...series.map((s) => format(s.values[i]!)),
    ...(withTotal ? [format(series.reduce((sum, s) => sum + s.values[i]!, 0))] : []),
  ]);
  const legend =
    series.length > 1
      ? `<ul class="legend">${series.map((s) => `<li><svg class="key" aria-hidden="true"><rect class="f${s.slot}" width="10" height="10" rx="2"/></svg>${esc(s.name)}</li>`).join("")}</ul>`
      : "";
  return `<section class="card chart${spec.wide ? " wide" : ""}" data-slots="${series.map((s) => s.slot).join(",")}">
<h2>${esc(spec.title)}</h2>${spec.note ? `<p class="note">${esc(spec.note)}</p>` : ""}
${legend}${plot(spec, format)}
<details><summary>Ver números</summary>${table(spec.title, columns, rows)}</details>
</section>`;
}

export interface Bar {
  name: string;
  value: number;
  slot?: number;
}

/** Horizontal bars, each with its value and share beside it. */
export function bars(title: string, items: Bar[], note?: string): string {
  const max = Math.max(1, ...items.map((b) => b.value));
  const total = items.reduce((sum, b) => sum + b.value, 0);
  const list = items
    .map((b) => {
      const mark = b.value ? `<rect class="f${b.slot ?? 1}" width="${round((b.value / max) * 100)}%" height="8" rx="4"/>` : "";
      return `<li><span class="name">${esc(b.name)}</span><svg class="bar" aria-hidden="true">${mark}</svg><span class="value">${count(b.value)} <small>${total ? Math.round((b.value / total) * 100) : 0}%</small></span></li>`;
    })
    .join("");
  return `<section class="card"><h2>${esc(title)}</h2>${note ? `<p class="note">${esc(note)}</p>` : ""}${
    total ? `<ul class="bars">${list}</ul>` : '<p class="empty">Nada neste período.</p>'
  }</section>`;
}

/** A tiny trend line; `max` is shared by all the lines of a table so they compare. */
export function sparkline(values: number[], max: number): string {
  if (!values.some((v) => v > 0)) return '<span class="muted">—</span>';
  const height = (v: number) => round(22 - (v / max) * 20);
  const step = 96 / Math.max(1, values.length - 1);
  const points = values.map((v, i) => `${round(2 + i * step)} ${height(v)}`);
  if (points.length === 1) points.push(`98 ${height(values[0]!)}`);
  return `<svg class="spark" viewBox="0 0 100 24" aria-hidden="true"><path class="line l1" d="M${points.join("L")}"/></svg>`;
}
