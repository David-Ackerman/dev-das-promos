import type { Config } from "./config.ts";
import type { Db } from "./db.ts";
import { fromBase64, toBase64 } from "./ai/base64.ts";
import { type InstagramAccount, instagramAccount, refreshInstagramToken } from "./publishers/instagram.ts";
import { readSettings, saveSetting } from "./repo.ts";
import { errorMessage, sha256Hex } from "./util.ts";

/**
 * Instagram's token lasts 60 days and a job can't change a GitHub secret, so the renewed one is kept
 * in the database, encrypted with a key made from the webhook secret (the database alone doesn't
 * give the account away). A new INSTAGRAM_ACCESS_TOKEN secret always wins over the renewed one.
 */
const TOKEN_KEY = "instagram_token";
const STATUS_KEY = "instagram_status";
const RENEW_AFTER_MS = 7 * 24 * 3600_000;

interface Saved {
  /** Which secret it was renewed from. */
  from: string;
  sealed: string;
  renewedAt: string;
  expiresAt: string;
}

/** What /admin/ajustes shows about the account. */
export interface InstagramStatus {
  username?: string;
  expiresAt?: string;
  error?: string;
}

const encoder = new TextEncoder();
async function aesKey(secret: string) {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(`instagram-token|${secret}`));
  return crypto.subtle.importKey("raw", digest, "AES-GCM", false, ["encrypt", "decrypt"]);
}
export async function seal(secret: string, text: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(secret), encoder.encode(text)));
  const out = new Uint8Array(iv.length + data.length);
  out.set(iv);
  out.set(data, iv.length);
  return toBase64(out);
}
export async function unseal(secret: string, sealed: string): Promise<string> {
  const bytes = fromBase64(sealed) as Uint8Array<ArrayBuffer>;
  const data = await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes.subarray(0, 12) }, await aesKey(secret), bytes.subarray(12));
  return new TextDecoder().decode(data);
}

/** The token to use now (renewed once a week) and the account it opens. Saves the status either way. */
export async function instagramAccess(cfg: Config, db: Db, now = Date.now()): Promise<{ token: string; account: InstagramAccount }> {
  const original = cfg.instagram.token;
  if (!original) throw new Error("INSTAGRAM_ACCESS_TOKEN is not set");
  const secret = cfg.telegram.webhookSecret;
  const from = (await sha256Hex(original)).slice(0, 16);
  const saved = (await readSettings(db))[TOKEN_KEY] as Saved | undefined;
  let token = original;
  let expiresAt: string | undefined;
  let renewedAt = 0;
  if (secret && saved?.from === from) {
    try {
      token = await unseal(secret, saved.sealed);
      expiresAt = saved.expiresAt;
      renewedAt = Date.parse(saved.renewedAt);
    } catch {
      console.warn("instagram: the renewed token can't be read (webhook secret changed?), using the secret's");
    }
  }
  if (secret && now - renewedAt > RENEW_AFTER_MS) {
    try {
      const fresh = await refreshInstagramToken(token);
      token = fresh.token;
      expiresAt = new Date(now + fresh.expiresInSeconds * 1000).toISOString();
      const next: Saved = { from, sealed: await seal(secret, token), renewedAt: new Date(now).toISOString(), expiresAt };
      await saveSetting(db, TOKEN_KEY, next);
    } catch (error) {
      // Normal in a token's first 24 hours; the current one goes on working.
      console.warn(`instagram: token not renewed: ${errorMessage(error)}`);
    }
  }
  try {
    const account = await instagramAccount(token);
    await saveSetting(db, STATUS_KEY, { username: account.username, expiresAt } satisfies InstagramStatus);
    return { token, account };
  } catch (error) {
    await saveSetting(db, STATUS_KEY, { expiresAt, error: errorMessage(error) } satisfies InstagramStatus).catch(() => {});
    throw error;
  }
}

export async function instagramStatus(db: Db): Promise<InstagramStatus> {
  return ((await readSettings(db))[STATUS_KEY] as InstagramStatus | undefined) ?? {};
}
