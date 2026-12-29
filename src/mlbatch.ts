import { isBlocked, pickCandidates } from "./collect.ts";
import type { Config } from "./config.ts";
import type { Db } from "./db.ts";
import { fetchMercadoLivreBestSellers } from "./providers/mercadolivre.ts";
import { type LimitedCategory, limitedCategory, productKind, qualityProblem } from "./quality.ts";
import { mlBatchSentToday, recentMlSuggestions, recordMlSuggestions } from "./repo.ts";
import { sendText } from "./telegram.ts";
import type { Candidate } from "./types.ts";
import { brl, escapeHtml, truncate } from "./util.ts";

/** The daily "make these affiliate links" message. */
export function mlBatchMessage(items: Candidate[]): string {
  const lines = items.map((c, i) => {
    const price = c.originalPriceCents ? `<s>${brl(c.originalPriceCents)}</s> <b>${brl(c.priceCents)}</b> (-${c.discountPct}%)` : `<b>${brl(c.priceCents)}</b>`;
    return `${i + 1}. <a href="${escapeHtml(c.productUrl)}">${escapeHtml(truncate(c.title, 80))}</a>\n    ${price}`;
  });
  return [
    `🛒 <b>Mercado Livre de hoje: ${items.length} produtos</b>`,
    "",
    ...lines,
    "",
    "Abra cada um no app do Mercado Livre, toque em Compartilhar como afiliado e me mande os links numa mensagem só, um por linha. Cada um vira uma prévia.",
  ].join("\n");
}

/** Once a day (the first search run): best sellers that pass the channel's rules. */
export async function sendMlBatch(
  cfg: Config,
  db: Db,
  opts: { dryRun?: boolean; log?: (msg: string) => void; fetchBestSellers?: typeof fetchMercadoLivreBestSellers } = {},
): Promise<number> {
  const ml = cfg.mercadolivre;
  const log = opts.log ?? console.log;
  if (!ml || (!opts.dryRun && (await mlBatchSentToday(db)))) return 0;
  const seen = opts.dryRun ? new Set<string>() : await recentMlSuggestions(db);
  const found = await (opts.fetchBestSellers ?? fetchMercadoLivreBestSellers)(ml, seen, log);
  const category = (name: LimitedCategory, max: number) => ({ of: (c: Candidate) => (limitedCategory(c) === name ? name : undefined), max });
  const picks = pickCandidates(found, {
    limit: ml.picks,
    // Best sellers often carry no "de/por": the discount only orders them.
    minDiscountPct: 0,
    exclude: (c) => seen.has(c.externalId) || isBlocked(c.title, cfg.selection.blockedWords) || qualityProblem(c, cfg.selection.quality) !== undefined,
    kindOf: (c) => productKind(c.title),
    maxPerKind: 1,
    limits: [
      { of: (c) => c.topic, max: Math.ceil(ml.picks / Math.max(1, ml.categories.length)) },
      category("toys", cfg.selection.maxToysPerDay),
      category("books", cfg.selection.maxBooksPerDay),
      category("decor", cfg.selection.maxDecorPerDay),
      category("appliances", cfg.selection.maxAppliancesPerDay),
    ],
  });
  log(`Mercado Livre: ${picks.length} of ${found.length} best sellers for the admin`);
  if (!picks.length) return 0;
  if (opts.dryRun) {
    log(mlBatchMessage(picks));
    return picks.length;
  }
  await sendText(cfg.telegram.botToken, cfg.telegram.adminChatId, mlBatchMessage(picks));
  await recordMlSuggestions(db, picks);
  return picks.length;
}
