// Try an AI task before shipping a change, with the AI settings from .env / the environment
// (also .github/workflows/ai-check.yml, with the production keys). Saves nothing, posts nothing.
//
//   npm run ai:check                                             caption, current setup
//   npm run ai:check -- --task review --model groq:openai/gpt-oss-120b
//   npm run ai:check -- --task caption --set '{"temperature":0.6}'   current vs. changed, side by side
//   npm run ai:check -- --task photo-check --photo https://…/photo.jpg
//
// --task caption|coupon|review|niche|photo-check  --set <what AI_TASKS takes for one task>
// --model <one AI_MODEL entry>  --rounds 5  --products 10  --pause 30 (s)  --target 95 (%)  --worker (its time limits)
import { resolveModel } from "../ai/client.ts";
import { parseTaskOverrides, TASK_NAMES, type TaskName, type TaskOverride } from "../ai/overrides.ts";
import { CAPTION, COUPON, NICHE, PHOTO_CHECK, REVIEW, runTask, type TaskResult } from "../ai/tasks.ts";
import { type AiConfig, loadAiConfig, loadImageCheckModels } from "../config.ts";
import { downloadPhoto } from "../images.ts";
import type { Candidate } from "../types.ts";
import { sleep } from "../util.ts";

const text = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1]?.trim() || undefined : undefined;
};
const arg = (name: string, fallback: number) => {
  const n = Number(text(name) ?? Number.NaN);
  return Number.isFinite(n) ? n : fallback;
};
const rounds = arg("rounds", 5);
const perRound = arg("products", 10);
const pauseSec = arg("pause", 30);
const target = arg("target", 95);
const where = process.argv.includes("--worker") ? "worker" : "jobs";
const task = (text("task") ?? "caption") as TaskName;
if (!TASK_NAMES.includes(task)) throw new Error(`--task must be one of ${TASK_NAMES.join(", ")}`);

const PRODUCTS: Candidate[] = [
  ["Fone de Ouvido Bluetooth JBL Tune 520BT", 19990, 29990],
  ["Smartwatch Amazfit Bip 5 Tela 1.91\"", 39900, 59900],
  ["Caixa de Som Bluetooth Xiaomi Mi Portable 16W", 17990, 24990],
  ["Mouse Gamer Logitech G203 Lightsync RGB", 11990, 19990],
  ["Teclado Mecânico Redragon Kumara K552 Switch Blue", 18990, 26990],
  ["Power Bank Baseus 20000mAh 20W Carregamento Rápido", 12990, 19990],
  ["Carregador Turbo USB-C 33W Xiaomi", 6990, 9990],
  ["Headset Gamer HyperX Cloud Stinger 2", 24990, 34990],
  ["SSD Kingston NV2 1TB NVMe M.2", 37990, 54990],
  ["Webcam Logitech C920 Full HD 1080p", 29990, 44990],
  ["Controle Sem Fio Xbox Series Carbon Black", 38990, 49990],
  ["Tomada Inteligente Wi-Fi Positivo Casa Inteligente", 5990, 8990],
].map(([title, price, original], i) => ({
  marketplace: i % 3 === 0 ? "amazon" : "shopee",
  externalId: `check-${i}`,
  title: title as string,
  productUrl: "https://example.com",
  priceCents: price as number,
  originalPriceCents: original as number,
  discountPct: Math.round((1 - (price as number) / (original as number)) * 100),
}));

const COUPONS: Candidate[] = [
  { marketplace: "kabum", externalId: "", title: "Cupom KaBuM!", productUrl: "https://example.com", priceCents: 0, discountPct: 0, coupon: { code: "TEC10", pctOff: 10, rules: ["Só no app"] } },
  { marketplace: "shopee", externalId: "", title: "Cupom Shopee", productUrl: "https://example.com", priceCents: 0, discountPct: 0, coupon: { centsOff: 2000, minCents: 10000, rules: ["Primeira compra"] } },
];
/** Lines for the reviewer, good and bad ones. */
const LINES = ["Música sem fio o dia inteiro", "JBL Tune top demais imperdível", "Pra quem treina em casa", "Luxo absoluto que muda vidas", "Setup novo sem gastar a mesada"];

const base = loadAiConfig(process.env);
const set = text("set");
const model = text("model");
/** The config with this task's settings changed; here a typo stops everything instead of being ignored. */
function changed(ai: AiConfig, change: TaskOverride | string): AiConfig {
  const json = typeof change === "string" ? change : JSON.stringify(change);
  const parsed = parseTaskOverrides(`{"${task}": ${json}}`, (msg) => {
    throw new Error(msg);
  });
  return { ...ai, tasks: { ...ai.tasks, [task]: { ...ai.tasks?.[task], ...parsed[task] } } };
}
const current = model ? changed(base, { models: [model] }) : base;
const setups: { name: string; ai: AiConfig; ok: number; total: number; ms: number; byModel: Map<string, number> }[] = [
  { name: "current", ai: current, ok: 0, total: 0, ms: 0, byModel: new Map() },
  ...(set ? [{ name: "changed", ai: changed(current, set), ok: 0, total: 0, ms: 0, byModel: new Map<string, number>() }] : []),
];

const photoModels = loadImageCheckModels(process.env);
const photoUrl = text("photo");
const photo = task === "photo-check" && photoUrl ? await downloadPhoto(photoUrl) : undefined;
if (task === "photo-check" && !photo) throw new Error("photo-check needs --photo <image URL> (JPEG, PNG or WebP)");
if (task === "niche" && !base.niche) console.warn("NICHE is empty: the model is asked about no audience in particular.");

/** Task number `i` of the check: what it's about, and the question itself. */
function question(i: number): { about: string; run: (ai: AiConfig) => Promise<TaskResult<unknown>> } {
  const product = PRODUCTS[i % PRODUCTS.length]!;
  const opts = { where } as const;
  if (task === "coupon") {
    const candidate = COUPONS[i % COUPONS.length]!;
    return { about: candidate.title, run: (ai) => runTask(ai, COUPON, { candidate }, opts) };
  }
  if (task === "review") {
    const caption = LINES[i % LINES.length]!;
    return { about: `${product.title} / "${caption}"`, run: (ai) => runTask(ai, REVIEW, { candidate: product, caption }, opts) };
  }
  if (task === "niche") return { about: `${PRODUCTS.length} products`, run: (ai) => runTask(ai, NICHE, PRODUCTS, opts) };
  if (task === "photo-check") {
    return { about: photoUrl!, run: (ai) => runTask(ai, PHOTO_CHECK, { photo: photo!, title: text("title") ?? "Produto" }, { ...opts, models: photoModels.length ? photoModels : undefined }) };
  }
  return { about: product.title, run: (ai) => runTask(ai, CAPTION, { candidate: product }, opts) };
}

const show = (out: unknown) => JSON.stringify(out instanceof Map ? Object.fromEntries(out) : out);
const models = (ai: AiConfig) => ai.tasks?.[task]?.models ?? (task === "photo-check" && photoModels.length ? photoModels : ai.models);
for (const s of setups) {
  console.log(`${s.name}: ${task} with ${models(s.ai).map((m) => `${m}${resolveModel(s.ai, m).apiKey ? "" : " [no key]"}`).join(", ") || "no models"} ${show(s.ai.tasks?.[task] ?? {})}`);
}
if (!setups.some((s) => models(s.ai).length)) throw new Error("AI_MODEL is empty: nothing to check.");

// OpenRouter tells us the account's limits (free accounts: 50 free-model requests a day).
const openRouterKey = models(current).map((m) => resolveModel(current, m)).find((e) => e.baseUrl.includes("openrouter.ai") && e.apiKey)?.apiKey;
if (openRouterKey) {
  const res = await fetch("https://openrouter.ai/api/v1/key", { headers: { authorization: `Bearer ${openRouterKey}` } });
  const info = ((await res.json().catch(() => ({}))) as { data?: Record<string, unknown> }).data;
  console.log(`OpenRouter account: ${res.ok ? JSON.stringify(info) : `HTTP ${res.status}`}`);
}

async function measure(ai: AiConfig, q: ReturnType<typeof question>) {
  const t = Date.now();
  const result = await q.run(ai);
  return { result, ms: Date.now() - t };
}

console.log("\n== Each model once");
for (const m of models(current)) {
  const { result, ms } = await measure(changed(current, { models: [m], busyRetries: [] }), question(0));
  console.log(`${result.ok ? "ok  " : "FAIL"} ${(ms / 1000).toFixed(1)}s  ${m}: ${result.ok ? show(result.out) : result.error}`);
}

for (let r = 1; r <= rounds; r++) {
  console.log(`\n== Round ${r}/${rounds} (${where === "worker" ? "Worker" : "search"} time limits)`);
  for (let i = 0; i < (task === "niche" ? 1 : perRound); i++) {
    const q = question((r - 1) * perRound + i);
    console.log(q.about);
    for (const s of setups) {
      const { result, ms } = await measure(s.ai, q);
      s.total++;
      s.ms += ms;
      if (result.ok) {
        s.ok++;
        s.byModel.set(result.model, (s.byModel.get(result.model) ?? 0) + 1);
      }
      console.log(`  ${s.name.padEnd(8)} ${result.ok ? "ok  " : "FAIL"} ${(ms / 1000).toFixed(1)}s  ${result.ok ? `[${result.model}] ${show(result.out)}` : result.error}`);
    }
  }
  if (r < rounds && pauseSec > 0) await sleep(pauseSec * 1000);
}

for (const s of setups) {
  if (!s.total) continue;
  const pct = (s.ok / s.total) * 100;
  console.log(`\n== ${s.name}: ${s.ok}/${s.total} answered (${pct.toFixed(0)}%, target ${target}%), ${(s.ms / s.total / 1000).toFixed(1)}s on average`);
  for (const [m, n] of s.byModel) console.log(`   ${n} by ${m}`);
  if (pct < target) process.exitCode = 1;
}
