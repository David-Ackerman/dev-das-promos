import { escapeHtml } from "../util.ts";

/** For text and for attributes alike. */
export function esc(value: unknown): string {
  return escapeHtml(String(value)).replace(/"/g, "&quot;");
}

// Built once: a formatter per table cell would eat the Worker's 10 ms of CPU (util's brl() makes one per call).
const INTEGER = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 0 });
const ONE_DECIMAL = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1 });
const TWO_DECIMALS = new Intl.NumberFormat("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const UP_TO_THREE = new Intl.NumberFormat("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 3 });

export function count(n: number): string {
  return INTEGER.format(n);
}

/** API calls cost fractions of a cent: small amounts keep a third decimal. */
export function usd(n: number): string {
  return `US$ ${(n > 0 && n < 1 ? UP_TO_THREE : TWO_DECIMALS).format(n)}`;
}

export function reais(cents: number): string {
  return `R$ ${TWO_DECIMALS.format(cents / 100)}`;
}

export function percent(part: number, whole: number): string {
  return whole ? `${ONE_DECIMAL.format((part / whole) * 100)}%` : "—";
}

export function ratio(part: number, whole: number): string {
  return whole ? TWO_DECIMALS.format(part / whole) : "—";
}

/** The dashboard shows no emojis: poll options and the like carry one for Telegram and X. */
export function plain(text: string): string {
  return text.replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, "").trim();
}

export interface Column {
  label: string;
  numeric?: boolean;
}

/** Cells are HTML: escape any text before passing it. */
export function table(caption: string, columns: Column[], rows: string[][], empty = "Nada neste período."): string {
  if (!rows.length) return `<p class="empty">${esc(empty)}</p>`;
  const cls = columns.map((c) => (c.numeric ? ' class="n"' : ""));
  return `<div class="scroll" tabindex="0" role="region" aria-label="${esc(caption)}"><table>
<caption class="sr">${esc(caption)}</caption>
<thead><tr>${columns.map((c, i) => `<th scope="col"${cls[i]}>${esc(c.label)}</th>`).join("")}</tr></thead>
<tbody>${rows.map((row) => `<tr>${row.map((cell, i) => `<td${cls[i]}>${cell}</td>`).join("")}</tr>`).join("")}</tbody>
</table></div>`;
}
