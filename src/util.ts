const ALPHABET = "0123456789abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ";

/** Short random code for links / marketplace sub-ids (no ambiguous l/I/O). */
export function randomCode(length = 7): string {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let out = "";
  for (const b of bytes) out += ALPHABET[b % ALPHABET.length];
  return out;
}

export function isValidCode(code: string): boolean {
  return /^[0-9a-zA-Z]{4,16}$/.test(code);
}

/** 12990 -> "R$ 129,90" */
export function brl(cents: number): string {
  const value = (cents / 100).toLocaleString("pt-BR", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `R$ ${value}`;
}

/** Parses "129.90", "R$ 1.299,90", 129.9 -> cents. */
export function toCents(raw: string | number | undefined | null): number | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw === "number") return Number.isFinite(raw) ? Math.round(raw * 100) : undefined;
  const trimmed = raw.replace(/R\$\s*/gi, "").trim();
  if (!trimmed) return undefined;
  const normalized =
    trimmed.includes(",") && trimmed.lastIndexOf(",") > trimmed.lastIndexOf(".")
      ? trimmed.replace(/\./g, "").replace(",", ".")
      : trimmed;
  const value = Number.parseFloat(normalized);
  return Number.isFinite(value) ? Math.round(value * 100) : undefined;
}

/** "129,90", "R$129,90", "1.299", "1.299,90", "129.90" -> cents; anything else -> undefined. */
export function parsePriceToken(raw: string): number | undefined {
  const token = raw.replace(/^R\$/i, "");
  if (/^\d{1,3}(\.\d{3})+$/.test(token)) return toCents(token.replace(/\./g, ""));
  if (/^\d{1,3}(\.\d{3})*,\d{1,2}$/.test(token) || /^\d+([.,]\d{1,2})?$/.test(token)) return toCents(token);
  return undefined;
}

export function discountPct(priceCents: number, originalCents?: number): number {
  if (!originalCents || originalCents <= priceCents) return 0;
  return Math.round(((originalCents - priceCents) / originalCents) * 100);
}

export function normalizeWords(text: string): string {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

/** True when `text` has any of `words` as whole words/phrases; accents, case and hyphens ignored. */
export function hasAnyWord(text: string, words: string[]): boolean {
  const t = ` ${normalizeWords(text)} `;
  return words.some((w) => {
    const word = normalizeWords(w);
    return word !== "" && t.includes(` ${word} `);
  });
}

const FILLER = new Set(
  "com sem para por pra das dos uma uns umas que mais muito novo nova original kit unidade unidades pecas peca cor cores preto preta branco branca azul cinza rosa verde vermelho tamanho modelo versao promocao oferta frete gratis envio".split(" "),
);

/**
 * What a product title is about, for "similar products": accent-free words of 3+
 * letters, without filler and colors, first ones first (titles start with the product type).
 */
export function titleKeywords(title: string, max = 6): string[] {
  const words = normalizeWords(title)
    .split(" ")
    .filter((w) => w.length >= 3 && !FILLER.has(w) && !/^\d+$/.test(w));
  return [...new Set(words)].slice(0, max);
}

export function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function truncate(text: string, max: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length <= max ? clean : `${clean.slice(0, max - 1).trimEnd()}…`;
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Who isn't a person clicking. Link-preview robots of Telegram, WhatsApp and X either say "bot" or start
 * with the app's name; their in-app browsers only mention it later in a normal browser user-agent, and
 * those are people ("CUBOT" is a phone brand). The admin dashboard also runs this in Postgres to recount
 * old clicks, so use only syntax both understand (no \b, no named groups).
 */
export const BOT_UA =
  /(?<!cu)bot|crawl|spider|slurp|preview|^whatsapp|^telegram|^twitter|facebookexternalhit|discord|slack|skype|headless|curl|wget|python|axios|node-fetch/i;

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * An error text fit to keep in the database (and so in its backups): no bot token, key or database
 * password, and short.
 */
export function safeError(text: string): string {
  return truncate(
    text
      .replace(/\d{6,}:[A-Za-z0-9_-]{30,}/g, "[token]")
      .replace(/\b(bearer|basic)\s+[\w.~+/=-]{16,}/gi, "$1 [token]")
      .replace(/(\w+:\/\/)[^\s/@]+:[^\s/@]+@/g, "$1[credentials]@")
      .replace(/\b((?:api[_-]?key|apikey|key|token|secret|password)["']?\s*[=:]\s*["']?)[\w.~+/=-]{16,}/gi, "$1[secret]")
      .replace(/\b(AIza[\w-]{30,}|gsk_\w{20,}|sk-[\w-]{20,}|github_pat_\w{20,}|gh[pousr]_\w{20,})/g, "[secret]"),
    300,
  );
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
