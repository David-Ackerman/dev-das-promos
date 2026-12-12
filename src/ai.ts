import { chat, type ChatRequest, type ModelEntry, type ReplySource, resolveModel } from "./ai/client.ts";
import type { Config } from "./config.ts";
import { inStore, storeName } from "./render.ts";
import type { Candidate, PostRow } from "./types.ts";
import { brl, truncate } from "./util.ts";

export { type ModelEntry, resolveModel };

export interface Caption {
  caption: string; // Telegram / WhatsApp
  short: string; // X
  model: string; // "template" when AI wasn't used
  /** Brand/product hashtag for X, without "#" (e.g. "Kindle"). */
  hashtag?: string;
  /** Short product name for the post ("Smartwatch Bettdow"); undefined = derive it from the title. */
  name?: string;
  /** Why the AI wasn't used, when it was configured but failed. */
  error?: string;
}

/**
 * Works with any OpenAI-compatible chat API: OpenRouter (default), Groq,
 * Google Gemini's OpenAI endpoint, etc. Set AI_BASE_URL / AI_API_KEY / AI_MODEL.
 * Price, link and disclosure are added by our code, never by the model, so
 * the AI can't invent a wrong price.
 */
const SYSTEM_PROMPT = `Você escreve a chamada de um post de promoção num canal/grupo brasileiro (Telegram e WhatsApp).
O post sai assim (o sistema monta tudo, menos a chamada):

ATENÇÃO MAMÃES E PAPAIS            ← a chamada (você), em MAIÚSCULAS no post
Sabonete Líquido Johnson's Baby    ← nome do produto (o sistema)
De R$ 49 por R$ 26 na Amazon       ← preço (o sistema)
link

Como a chamada deve ser:
- CURTA: 2 a 7 palavras (até uns 45 caracteres). Fala de gente de verdade num grupo de ofertas, não de propaganda.
- NUNCA repita o nome do produto, a marca nem o modelo: eles vêm na linha de baixo. Fale da categoria, de quem vai usar, da ocasião ou da novidade.
- Varie o tipo de chamada de um post pro outro. Escolha UM:
  - chamar quem vai gostar: "ATENÇÃO MAMÃES E PAPAIS", "PRA QUEM TREINA EM CASA", "GAMERS, OLHA ISSO"
  - a categoria com um adjetivo: "OS MELHORES ÁRABES FEMININOS", "FONE BOM PRA ACADEMIA", "TÊNIS PRA CORRER O DIA TODO"
  - novidade: "VOLTOU A LAVADORA PARCELADA", "CHEGOU O PERFUME QUE ESGOTA", "VOLTOU AO MENOR PREÇO"
  - a cena de uso ou um exagero leve: "CAFÉ PRONTO ANTES DO DESPERTADOR", "SUAS COSTAS AGRADECEM"
  - uma pergunta curta: "AINDA SEM AIR FRYER?"
- Sem valores, porcentagens, link, @menção ou hashtag (o preço o sistema mostra). Nada de "bolso", "liso", "precinho", "imperdível", "não perca", "aproveite", "ideal para", "perfeito para".
- Sem piada sem relação com o produto, nem trocadilho forçado. Não invente característica que não dá pra tirar do nome do produto.
- No máximo 1 emoji, e quase sempre nenhum.
- Se vierem "frases recentes do canal", a sua tem que ser diferente delas: outro tipo de chamada, outra palavra principal, outro começo.

Exemplos (produto → chamada):
- Perfume Árabe Al Wataniah Sabah 100ml feminino → Os melhores árabes femininos
- Sabonete Líquido Johnson's Baby 400ml → Atenção mamães e papais
- Máquina de Lavar Electrolux 13kg → Voltou a lavadora parcelada
- Tênis Nike Air Max 90 masculino → Pra quem quer pisar fofo
- Cadeira gamer ThunderX3 → Suas costas agradecem depois da ranked
- Power bank Xiaomi 20000mAh → Cansado de celular descarregando?
- Cafeteira Nespresso Essenza Mini → Café de cafeteria em casa ☕
- Fone Bluetooth JBL Tune 520BT → Música sem fio o dia inteiro

Responda APENAS com JSON: {"texto": "...", "tweet": "...", "tag": "...", "nome": "..."}
- "texto": a chamada (até 45 caracteres), escrita normal (o sistema põe em maiúsculas).
- "tweet": a mesma chamada ou uma variação (até 100 caracteres), também sem o nome do produto.
- "tag": a marca ou o nome curto do produto, para virar hashtag (ex.: "Kindle", "JBL", "AirMax"), sem # e sem espaços; "" se não houver uma marca clara.
- "nome": o nome do produto pro post, curto (2 a 4 palavras): o tipo + a marca/modelo, em português. Ex.: "Bettdow SmartWatch, relógio com Ecrã tátil e Alexa, IP68..." → "Smartwatch Bettdow"; "Fone de Ouvido Bluetooth JBL Tune 520BT Preto" → "Fone JBL Tune 520BT"; "Fritadeira Elétrica Air Fryer Mondial 4L 1500W" → "Air Fryer Mondial 4L".`;

/** Coupons: a call to use the coupon; the system writes code, value and rules below it. */
const COUPON_PROMPT = `Você escreve a frase de chamada de um post de CUPOM DE DESCONTO num canal/grupo brasileiro de promoções (Telegram e WhatsApp).
Abaixo da frase o sistema coloca o código do cupom, o desconto, as regras e o passo a passo.

Como a frase deve ser:
- UMA frase curta (até uns 60 caracteres), no jeito de quem fala com amigo, chamando pra usar o cupom na loja.
- Pode citar a loja e, se as regras deixarem claro, pra que serve (primeira compra, app, frete).
- NÃO escreva o código, o valor, a porcentagem, datas, link, @menção ou hashtag (o sistema coloca).
- NÃO use frases de vendedor: "imperdível", "corre", "aproveite", "não perca". No máximo 1 emoji.

Exemplos: "Cupom fresquinho pra encher o carrinho na KaBuM!" · "Desconto extra na Shopee pra quem compra pelo app" · "Primeira compra na Amazon saindo mais barata"

Responda APENAS com JSON: {"texto": "...", "tweet": "...", "tag": "..."}
- "texto": a frase (até 70 caracteres). "tweet": a mesma ou uma variação (até 100). "tag": o nome da loja sem espaços (ex.: "KaBuM", "Shopee").`;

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

/** Whole budget for one caption. The Worker (🔄 button) is cut off ~30s after answering Telegram. */
const AI_BUDGET_MS = 22_000;

export interface CaptionOptions {
  /** Total time for this caption, across all models and retries. */
  budgetMs?: number;
  /** Cap per request, so one slow model can't eat the whole budget. */
  perModelMs?: number;
  /** The channel's latest captions: the new one must not repeat their idea or words. */
  recent?: string[];
  /** A previous line the reviewer turned down, and why: the new one must fix that. */
  feedback?: { text: string; reason: string };
  /** The post the caption is for, when it already exists (only for the measurements). */
  postId?: number;
}

/** Tells the writer what the reviewer didn't like about its last line. */
export function feedbackBlock(feedback?: { text: string; reason: string }): string {
  return feedback
    ? `\n\nSua chamada anterior foi recusada pela revisão: "${feedback.text}". Motivo: ${feedback.reason}\nEscreva outra, diferente, que resolva isso.`
    : "";
}

/** GitHub Actions has no 30s limit: the search gives every model time and busy ones extra rounds. */
export const SEARCH_CAPTION: CaptionOptions = { budgetMs: 90_000, perModelMs: 25_000 };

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
function readCaption(text: string, source: ReplySource): Omit<Caption, "model"> | undefined {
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

function captionRequest(candidate: Candidate, models: string[], opts: CaptionOptions): ChatRequest<Omit<Caption, "model">> {
  return {
    task: candidate.coupon ? "coupon" : "caption",
    models,
    system: candidate.coupon ? COUPON_PROMPT : SYSTEM_PROMPT,
    user: facts(candidate) + recentBlock(opts.recent ?? []) + feedbackBlock(opts.feedback),
    temperature: 0.9,
    // Room for reasoning models to think *and* answer; without it some return an empty reply.
    maxTokens: 1500,
    budgetMs: opts.budgetMs ?? AI_BUDGET_MS,
    perModelMs: opts.perModelMs ?? 12_000,
    busyRetries: [2_000, 6_000, 15_000],
    parse: readCaption,
    postId: opts.postId,
  };
}

/** One model, one request. For the AI check job. */
export async function askModel(cfg: Config["ai"], entry: ModelEntry, candidate: Candidate, timeoutMs: number): Promise<Caption> {
  const request = captionRequest(candidate, [entry.label], { budgetMs: timeoutMs, perModelMs: timeoutMs });
  const result = await chat(cfg, { ...request, busyRetries: [] });
  if (!result.ok) throw new Error(result.errors.join(" | "));
  return { ...result.out, model: result.model };
}

/**
 * Tries every model in AI_MODEL once, in order; then, while time is left,
 * gives the busy ones (HTTP 429) more rounds, waiting longer each time.
 * If nothing answers, a template line is used and `error` lists what each model said.
 */
export async function generateCaption(
  cfg: Config["ai"],
  candidate: Candidate,
  avoid?: string,
  opts: CaptionOptions = {},
): Promise<Caption> {
  // No AI set up at all isn't an error to report.
  if (!cfg.models.some((m) => resolveModel(cfg, m).apiKey)) return templateCaption(candidate, Date.now(), avoid);
  const result = await chat(cfg, captionRequest(candidate, cfg.models, opts));
  if (result.ok) return { ...result.out, model: result.model };
  const error = result.errors.join(" | ");
  console.warn(`AI caption failed, using template: ${error}`);
  return { ...templateCaption(candidate, Date.now(), avoid), error };
}

/** What the AI needs to know about an existing post (regenerate, healing template texts). */
export function candidateFromPost(
  post: Pick<PostRow, "marketplace" | "title" | "product_url" | "price_cents" | "original_price_cents" | "discount_pct"> &
    Partial<Pick<PostRow, "kind" | "coupon">>,
): Candidate {
  return {
    ...(post.kind === "coupon" && post.coupon ? { coupon: post.coupon } : {}),
    marketplace: post.marketplace,
    externalId: "",
    title: post.title,
    productUrl: post.product_url,
    priceCents: post.price_cents,
    originalPriceCents: post.original_price_cents ?? undefined,
    discountPct: post.discount_pct,
  };
}
