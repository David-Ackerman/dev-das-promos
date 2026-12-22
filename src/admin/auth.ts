import type { Config } from "../config.ts";
import { sha256Hex } from "../util.ts";

/**
 * /admin login: ADMIN_USER + ADMIN_PASSWORD become a signed, stateless cookie. The signing key mixes the
 * webhook secret with both, so changing any of them signs everyone out, and a stolen cookie can't be
 * used to guess the password offline. Worker-safe: WebCrypto only.
 */
export type Admin = NonNullable<Config["admin"]>;

export const SESSION_SECONDS = 7 * 24 * 3600;
export const MAX_ATTEMPTS = 5;
export const ATTEMPT_WINDOW_MINUTES = 15;
const COOKIE = "das_admin";
const COOKIE_VALUE = new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]*)`);

const encoder = new TextEncoder();

async function hmac(key: string, text: string): Promise<Uint8Array> {
  const imported = await crypto.subtle.importKey("raw", encoder.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", imported, encoder.encode(text)));
}

/** Takes as long wherever the two differ. */
function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}

export async function credentialsMatch(admin: Admin, user: string, password: string): Promise<boolean> {
  // Digests, so the comparison doesn't tell the length either.
  const [gotUser, wantUser, gotPassword, wantPassword] = await Promise.all([
    hmac(admin.secret, user),
    hmac(admin.secret, admin.user),
    hmac(admin.secret, password),
    hmac(admin.secret, admin.password),
  ]);
  const userOk = sameBytes(gotUser, wantUser);
  const passwordOk = sameBytes(gotPassword, wantPassword);
  return userOk && passwordOk;
}

async function signature(admin: Admin, expires: string): Promise<string> {
  const bytes = await hmac(JSON.stringify([admin.secret, admin.user, admin.password]), `admin-session|${expires}`);
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function createSession(admin: Admin, now = Date.now()): Promise<string> {
  const expires = String(Math.floor(now / 1000) + SESSION_SECONDS);
  return `${expires}.${await signature(admin, expires)}`;
}

export async function hasSession(admin: Admin, cookies: string | null, now = Date.now()): Promise<boolean> {
  const m = cookies?.match(COOKIE_VALUE)?.[1]?.match(/^(\d{1,12})\.([0-9a-f]{64})$/);
  if (!m || Number(m[1]) <= now / 1000) return false;
  return sameBytes(encoder.encode(m[2]), encoder.encode(await signature(admin, m[1]!)));
}

/** An empty value signs out. Secure except on plain http (wrangler dev). */
export function sessionCookie(url: URL, value: string): string {
  const parts = [`${COOKIE}=${value}`, "Path=/admin", "HttpOnly", "SameSite=Lax", `Max-Age=${value ? SESSION_SECONDS : 0}`];
  if (url.protocol === "https:") parts.push("Secure");
  return parts.join("; ");
}

/** Forms are only taken from our own pages. */
export function isSameOrigin(request: Request, url: URL): boolean {
  const site = request.headers.get("sec-fetch-site");
  return site ? site === "same-origin" : request.headers.get("origin") === url.origin;
}

/** IPv6 counts per /64: one connection owns that whole range, so each address can't get its own attempts. */
export function networkOf(ip: string): string {
  if (!ip.includes(":") || ip.includes(".")) return ip;
  const [head = "", tail = ""] = ip.toLowerCase().split("::");
  const first = head ? head.split(":") : [];
  const last = tail ? tail.split(":") : [];
  const zeros = Array<string>(Math.max(0, 8 - first.length - last.length)).fill("0");
  return [...first, ...zeros, ...last]
    .slice(0, 4)
    .map((part) => part.replace(/^0+(?=.)/, ""))
    .join(":");
}

export async function addressKey(admin: Admin, ip: string): Promise<string> {
  return (await sha256Hex(`admin|${networkOf(ip)}|${admin.secret}`)).slice(0, 32);
}
