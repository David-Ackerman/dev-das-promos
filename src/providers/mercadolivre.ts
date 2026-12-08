import type { Config } from "../config.ts";
import type { Candidate } from "../types.ts";
import { discountPct, errorMessage } from "../util.ts";

/**
 * Mercado Livre's official API (a free app at developers.mercadolivre.com.br):
 * the best sellers of a few categories, with catalog name, photo and price.
 * Mercado Livre has no affiliate-link API, so these go to the admin, who makes
 * the links in the app and sends them back (src/mlbatch.ts). Their pages are
 * never scraped: they answer robots with an account check.
 */
type Ml = NonNullable<Config["mercadolivre"]>;
const API = "https://api.mercadolibre.com";
/** Products read per category: enough to choose from, few requests. */
const PER_CATEGORY = 12;

async function call<T>(url: string, init: RequestInit): Promise<T> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(15_000) });
  const body = (await res.json().catch(() => ({}))) as T & { message?: string; error?: string };
  if (!res.ok) throw new Error(`HTTP ${res.status} ${body.message ?? body.error ?? ""}`.trim());
  return body;
}

export async function mlToken(ml: Ml): Promise<string> {
  const body = await call<{ access_token?: string }>(`${API}/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({ grant_type: "client_credentials", client_id: ml.appId, client_secret: ml.clientSecret }).toString(),
  });
  if (!body.access_token) throw new Error("no access token: check ML_APP_ID and ML_CLIENT_SECRET");
  return body.access_token;
}

interface Offer {
  price?: number;
  original_price?: number | null;
}

async function product(token: string, id: string, category: string): Promise<Candidate | undefined> {
  const auth = { headers: { authorization: `Bearer ${token}` } };
  const info = await call<{ name?: string; permalink?: string; pictures?: { url?: string }[]; buy_box_winner?: Offer | null }>(`${API}/products/${id}`, auth);
  let offer = info.buy_box_winner ?? undefined;
  if (!offer?.price) offer = (await call<{ results?: Offer[] }>(`${API}/products/${id}/items?limit=1`, auth)).results?.[0];
  if (!info.name || !offer?.price) return undefined;
  const priceCents = Math.round(offer.price * 100);
  const originalPriceCents = offer.original_price && offer.original_price > offer.price ? Math.round(offer.original_price * 100) : undefined;
  return {
    marketplace: "mercadolivre",
    externalId: id,
    title: info.name,
    productUrl: info.permalink || `https://www.mercadolivre.com.br/p/${id}`,
    imageUrl: info.pictures?.[0]?.url?.replace(/^http:/, "https:"),
    priceCents,
    originalPriceCents,
    discountPct: discountPct(priceCents, originalPriceCents),
    topic: category,
  };
}

/** Best sellers of every category (catalog products only), skipping `skip`. */
export async function fetchMercadoLivreBestSellers(ml: Ml, skip: Set<string> = new Set(), log: (msg: string) => void = () => {}): Promise<Candidate[]> {
  const token = await mlToken(ml);
  const out: Candidate[] = [];
  let lastError = "";
  for (const category of ml.categories) {
    try {
      const body = await call<{ content?: { id: string; type?: string }[] }>(`${API}/highlights/MLB/category/${category}`, {
        headers: { authorization: `Bearer ${token}` },
      });
      const ids = (body.content ?? []).filter((c) => c.type === "PRODUCT" && !skip.has(c.id)).slice(0, PER_CATEGORY);
      for (const { id } of ids) {
        const found = await product(token, id, category).catch((error) => {
          lastError = errorMessage(error);
          return undefined;
        });
        if (found) out.push(found);
      }
    } catch (error) {
      lastError = errorMessage(error);
      log(`Mercado Livre ${category}: ${lastError}`);
    }
  }
  if (!out.length && lastError) throw new Error(lastError);
  return out;
}
