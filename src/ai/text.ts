import { inStore, storeName } from "../render.ts";
import type { Candidate } from "../types.ts";
import { brl, truncate } from "../util.ts";
import type { ReplySource } from "./client.ts";

/** Everything around the models' texts: what they are told, how their replies are read and cleaned, and the stock lines without AI. */

export interface Caption {
  caption: string; // Telegram / WhatsApp
  short: string; // X
  model: string; // "template" when AI wasn't used
  /** Brand/product hashtag for X, without "#" (e.g. "Kindle"). */
  hashtag?: string;
  /** Short product name for the post ("Smartwatch Bettdow"); undefined = derive it from the title. */
  name?: string;
  /** Version of the prompt that wrote it; undefined for templates and typed texts. */
  promptVersion?: string;
  /** Why the AI wasn't used, when it was configured but failed. */
  error?: string;
}

/** What a model (or a template) writes; who wrote it is added by the caller. */
export type CaptionText = Omit<Caption, "model" | "promptVersion" | "error">;

const COUPON_TEMPLATES = [
  (s: string) => `Cupom novo ${inStore(s)} 🎟️`,
  (s: string) => `Desconto extra ${inStore(s)} pra encher o carrinho`,
  (s: string) => `Bora economizar ${inStore(s)}?`,
];

/** Short product name for template lines: "Fone Bluetooth JBL Tune 520BT, Preto" -> "Fone Bluetooth JBL Tune". */
export function shortProductName(title: string): string {
  const head = title.split(/\s[-–|,(/]|[,(|]/)[0] ?? title;
  const words = head.replace(/\s+/g, " ").trim().split(" ").slice(0, 4).join(" ");
  return words || title;
}

// No product name here: the name is the next line of the post.
const TEMPLATES = [
  (_n: string) => `Separei essa pra você`,
  (_n: string) => `Chegou oferta nova 👀`,
  (_n: string) => `Vale dar uma olhada`,
  (_n: string) => `Essa tá valendo a pena`,
  (_n: string) => `Olha o que apareceu hoje`,
  (_n: string) => `Voltou com preço bom`,
];

/** A template line; `avoid` (the current text) is skipped so 🔄 always changes something. */
export function templateCaption(
  candidate: Pick<Candidate, "title"> & Partial<Pick<Candidate, "marketplace" | "coupon">>,
  seed = Date.now(),
  avoid?: string,
): Caption {
  const name = shortProductName(candidate.title);
  const options = (candidate.coupon && candidate.marketplace
    ? COUPON_TEMPLATES.map((t) => t(candidate.coupon!.store ?? storeName(candidate.marketplace!)))
    : TEMPLATES.map((t) => t(name))
  ).filter((t) => t !== avoid);
  const line = options[Math.abs(seed) % options.length] as string;
  return { caption: line, short: line, model: "template" };
}

/** The niche (NICHE) is left out on purpose: texts are about the product, not the audience. */
export function facts(c: Candidate): string {
  if (c.coupon) {
    return [
      `Loja: ${c.coupon.store ?? storeName(c.marketplace)}`,
      "Tipo: cupom de desconto",
      c.coupon.code ? "Tem código para digitar no pagamento" : "Cupom de resgatar no link (sem código)",
      c.coupon.rules.length ? `Regras: ${c.coupon.rules.join("; ")}` : "",
    ]
      .filter(Boolean)
      .join("\n");
  }
  return [
    `Produto: ${c.title}`,
    `Loja: ${storeName(c.marketplace)}`,
    `Preço (só contexto, não escreva): ${brl(c.priceCents)}`,
    c.discountPct ? `Desconto (só contexto, não escreva): ${c.discountPct}%` : "",
    c.rating ? `Nota dos compradores: ${c.rating}` : "",
    c.sales ? `Vendidos: ${c.sales}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

const LINK_RE = /(https?:\/\/|www\.)\S+|\b[a-z0-9-]+\.(com|br|net|io|ly)(\/\S*)?/gi;
const PRICE_RE = /R\$\s?\d[\d.,]*/gi;

/**
 * At most `sentences` sentences and `max` characters: the caption is a quick
 * joke above the product, even when a model ignores "keep it short".
 */
export function shortCaption(text: string, sentences: number, max: number): string {
  const parts = text.replace(/\s+/g, " ").trim().match(/[^.!?…]+[.!?…]+["”']?(\s*\p{Extended_Pictographic}[\uFE0F\u200D\p{Extended_Pictographic}]*)*|[^.!?…]+$/gu) ?? [];
  const kept = parts.slice(0, sentences).join("").trim();
  return truncate(kept || text, max);
}

export function cleanAiText(text: string, max: number): string {
  return truncate(
    text
      .replace(LINK_RE, "")
      .replace(PRICE_RE, "")
      .replace(/#\w+/g, "")
      .replace(/\s+([,.!?])/g, "$1"),
    max,
  );
}

/** "Frases recentes do canal" for the model: the last captions, so the new one isn't the same joke again. */
export function recentBlock(recent: string[]): string {
  const lines = [...new Set(recent.map((r) => r.replace(/\s+/g, " ").trim()).filter(Boolean))].slice(0, 12);
  return lines.length ? `\n\nFrases recentes do canal (a sua tem que ser diferente):\n${lines.map((l) => `- ${l}`).join("\n")}` : "";
}

/** The AI's short product name: 2–5 words, no price/link, else undefined (the title is used). */
export function cleanProductName(raw: string | undefined): string | undefined {
  const name = cleanAiText(raw ?? "", 60).replace(/["“”]/g, "").replace(/\s+/g, " ").trim();
  const words = name.split(" ").filter(Boolean).length;
  return words >= 1 && words <= 6 && name.length >= 3 && name.length <= 45 ? name : undefined;
}

/** Generic tags reach nobody (and look like spam); only a brand/product name is worth it. */
const GENERIC_TAGS = new Set([
  "promo", "promocao", "promocoes", "oferta", "ofertas", "desconto", "descontos", "publi", "achado", "achadinho",
  "achadinhos", "barato", "shopee", "amazon", "mercadolivre", "tech", "tecnologia", "gadget", "gadgets", "produto",
]);

/** "#Kindle" / "Echo Dot" -> "Kindle" / "EchoDot"; generic or odd tags -> undefined. */
export function cleanHashtag(raw: string | undefined): string | undefined {
  const tag = (raw ?? "").replace(/[^\p{L}\p{N}]+/gu, "");
  if (tag.length < 2 || tag.length > 24 || /^\d+$/.test(tag)) return undefined;
  const plain = tag.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  return GENERIC_TAGS.has(plain) ? undefined : tag;
}

export function parseAiJson(raw: string): { texto: string; tweet: string; tag?: string; nome?: string } {
  const match = raw.match(/\{[\s\S]*\}/);
  if (!match) throw new Error("AI did not return JSON");
  const obj = JSON.parse(match[0]) as Record<string, unknown>;
  const texto = typeof obj.texto === "string" ? obj.texto : "";
  const tweet = typeof obj.tweet === "string" ? obj.tweet : texto;
  if (!texto.trim()) throw new Error('AI JSON missing "texto"');
  return {
    texto,
    tweet,
    tag: typeof obj.tag === "string" ? obj.tag : undefined,
    ...(typeof obj.nome === "string" ? { nome: obj.nome } : {}),
  };
}

/** Tells the writer what the reviewer didn't like about its last line. */
export function feedbackBlock(feedback?: { text: string; reason: string }): string {
  return feedback
    ? `\n\nSua chamada anterior foi recusada pela revisão: "${feedback.text}". Motivo: ${feedback.reason}\nEscreva outra, diferente, que resolva isso.`
    : "";
}

/**
 * Reasoning models may wrap their answer in <think>…</think>, and some ignore the
 * JSON instruction and just write the line. A short plain-text reply is used as is.
 */
export function parseAiReply(raw: string): { texto: string; tweet: string; tag?: string; nome?: string } {
  const text = raw.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  if (!text) throw new Error("empty reply");
  if (text.includes("{")) return parseAiJson(text);
  const line = text.replace(/^["“]|["”]$/g, "").trim();
  if (line.length > 400) throw new Error(`no JSON in reply: "${truncate(line, 60)}"`);
  return { texto: line, tweet: line };
}

/** A model's reply as a caption; throws with the reason when it can't be used. */
export function readCaption(text: string, source: ReplySource): CaptionText | undefined {
  // In the reasoning, only the final JSON counts, never the thinking around it.
  const json = source === "reasoning" ? text.match(/\{[^{}]*"texto"[^{}]*\}/g)?.at(-1) : text;
  if (!json) return undefined;
  const parsed = parseAiReply(json);
  const caption = shortCaption(cleanAiText(parsed.texto, 400), 1, 90);
  const short = shortCaption(cleanAiText(parsed.tweet, 300), 1, 110);
  // "...", "ok", a lone emoji: not a caption, let the next model try.
  if ((caption.match(/\p{L}/gu) ?? []).length < 8) throw new Error(`reply too short: "${caption}"`);
  return { caption, short: short || truncate(caption, 150), hashtag: cleanHashtag(parsed.tag), name: cleanProductName(parsed.nome) };
}

/** The last parseable {...} in a text (models sometimes think out loud first). */
export function lastJsonObject(text: string): Record<string, unknown> | undefined {
  for (let end = text.lastIndexOf("}"); end >= 0; end = text.lastIndexOf("}", end - 1)) {
    for (let start = text.lastIndexOf("{", end); start >= 0; start = text.lastIndexOf("{", start - 1)) {
      try {
        const obj = JSON.parse(text.slice(start, end + 1));
        if (obj && typeof obj === "object" && !Array.isArray(obj)) return obj as Record<string, unknown>;
      } catch {}
    }
  }
  return undefined;
}

export interface PhotoCheck {
  whiteBackground: boolean;
  tooMuchText: boolean;
  /** Where the product is used, in English, e.g. "modern kitchen countertop". */
  scene: string;
}

export function parsePhotoCheck(raw: string): PhotoCheck {
  const json = raw.replace(/<think>[\s\S]*?<\/think>/gi, "").match(/\{[\s\S]*\}/)?.[0];
  if (!json) throw new Error("vision model did not return JSON");
  const obj = JSON.parse(json) as Record<string, unknown>;
  const yes = (v: unknown) => v === true || v === "true";
  const scene = typeof obj.scene === "string" ? obj.scene.trim() : "";
  return {
    whiteBackground: yes(obj.white_background),
    tooMuchText: yes(obj.too_much_text),
    scene: truncate(scene.replace(/["\n]/g, " "), 120),
  };
}
