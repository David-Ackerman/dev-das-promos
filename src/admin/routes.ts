import type { Config } from "../config.ts";
import type { Db } from "../db.ts";
import { countLoginAttempt, resetLoginAttempts } from "../repo.ts";
import { randomCode } from "../util.ts";
import { addressKey, type Admin, ATTEMPT_WINDOW_MINUTES, createSession, credentialsMatch, hasSession, isSameOrigin, MAX_ATTEMPTS, sessionCookie } from "./auth.ts";
import { categoriesView } from "./categories.ts";
import { channelsView } from "./channels.ts";
import { healthView } from "./health.ts";
import { pollsView } from "./polls.ts";
import { dealsView } from "./deals.ts";
import { dashboardPage, errorPage, loginPage, TABS, type TabPath } from "./layout.ts";
import { overview } from "./overview.ts";
import { parsePeriod, type Period, periodQuery } from "./period.ts";

/**
 * The admin's dashboard (Worker-safe):
 *   GET  /admin, /admin/ofertas, /admin/canais, /admin/categorias, /admin/enquetes, /admin/saude
 *        ?periodo=hoje|7|30|90|custom&de=&ate=
 *   GET  /admin/login, POST /admin/login, POST /admin/logout
 * 404 unless ADMIN_USER and ADMIN_PASSWORD are set. Never cached, indexed or framed.
 */
const VIEWS: Record<TabPath, (cfg: Config, db: Db, p: Period) => Promise<string>> = {
  "/admin": overview,
  "/admin/ofertas": (_cfg, db, p) => dealsView(db, p),
  "/admin/canais": channelsView,
  "/admin/categorias": (_cfg, db, p) => categoriesView(db, p),
  "/admin/enquetes": pollsView,
  "/admin/saude": (_cfg, db, p) => healthView(db, p),
};

const MAX_FORM_BYTES = 4096;

function secureHeaders(nonce: string): Record<string, string> {
  return {
    "cache-control": "no-store",
    "content-security-policy": [
      "default-src 'none'",
      `script-src 'nonce-${nonce}'`,
      `style-src 'nonce-${nonce}'`,
      "img-src data:",
      "form-action 'self'",
      "frame-ancestors 'none'",
      "base-uri 'none'",
    ].join("; "),
    "x-frame-options": "DENY",
    "x-content-type-options": "nosniff",
    "x-robots-tag": "noindex, nofollow",
    // Not "no-referrer": browsers then post forms with "Origin: null" and the same-origin check fails.
    "referrer-policy": "same-origin",
    "strict-transport-security": "max-age=31536000",
  };
}

function responder(request: Request, nonce: string) {
  const headers = secureHeaders(nonce);
  return {
    nonce,
    html: (body: string, status = 200) =>
      new Response(request.method === "HEAD" ? null : body, { status, headers: { ...headers, "content-type": "text/html; charset=utf-8" } }),
    redirect: (location: string, cookie?: string) =>
      new Response(null, { status: 303, headers: { ...headers, location, ...(cookie ? { "set-cookie": cookie } : {}) } }),
    plain: (body: string, status: number) => new Response(body, { status, headers }),
  };
}

/** Where to go after the login: only a dashboard page, rebuilt from known values so it can't point away. */
export function safeNext(value: string | null): string {
  const [path, query] = (value ?? "").split("?");
  const tab = TABS.find((t) => t.path === path);
  if (!tab) return "/admin";
  return query ? `${tab.path}${periodQuery(parsePeriod(new URLSearchParams(query)))}` : tab.path;
}

export async function handleAdmin(cfg: Config, db: Db, request: Request, url: URL, path: string): Promise<Response> {
  const { admin } = cfg;
  if (!admin) return new Response("Not found", { status: 404 });
  const reply = responder(request, randomCode(22));

  try {
    if (request.method === "POST") {
      if (path !== "/admin/login" && path !== "/admin/logout") return reply.plain("Method Not Allowed", 405);
      if (!isSameOrigin(request, url)) return reply.plain("Forbidden", 403);
      if (path === "/admin/logout") return reply.redirect("/admin/login", sessionCookie(url, ""));
      return await login(cfg, admin, db, request, url, reply);
    }
    if (request.method !== "GET" && request.method !== "HEAD") return reply.plain("Method Not Allowed", 405);

    const signedIn = await hasSession(admin, request.headers.get("cookie"));
    if (path === "/admin/login") {
      const next = safeNext(url.searchParams.get("next"));
      return signedIn ? reply.redirect(next) : reply.html(loginPage(cfg, reply.nonce, next));
    }
    const tab = TABS.find((t) => t.path === path);
    if (!signedIn) return reply.redirect(`/admin/login?next=${encodeURIComponent(tab ? `${tab.path}${url.search}` : "/admin")}`);
    if (!tab) return reply.plain("Not found", 404);
    const period = parsePeriod(url.searchParams);
    return reply.html(dashboardPage(cfg, tab.path, period, reply.nonce, await VIEWS[tab.path](cfg, db, period)));
  } catch (error) {
    console.error("admin dashboard failed", error);
    return reply.html(errorPage(cfg, reply.nonce), 503);
  }
}

async function login(cfg: Config, admin: Admin, db: Db, request: Request, url: URL, reply: ReturnType<typeof responder>): Promise<Response> {
  if (Number(request.headers.get("content-length") ?? 0) > MAX_FORM_BYTES) return reply.plain("Payload Too Large", 413);
  const body = await request.text();
  if (body.length > MAX_FORM_BYTES) return reply.plain("Payload Too Large", 413);
  const form = new URLSearchParams(body);
  const next = safeNext(form.get("next"));
  const key = await addressKey(admin, request.headers.get("cf-connecting-ip") ?? "");
  // Counted before the password is looked at, so parallel guesses can't share one attempt.
  if ((await countLoginAttempt(db, key, ATTEMPT_WINDOW_MINUTES)) > MAX_ATTEMPTS) {
    return reply.html(loginPage(cfg, reply.nonce, next, `Muitas tentativas. Espere até ${ATTEMPT_WINDOW_MINUTES} minutos e tente de novo.`), 429);
  }
  // loadConfig trims both settings, so stray spaces around what was typed don't count either.
  if (!(await credentialsMatch(admin, (form.get("user") ?? "").trim(), (form.get("password") ?? "").trim()))) {
    return reply.html(loginPage(cfg, reply.nonce, next, "Usuário ou senha incorretos."), 401);
  }
  await resetLoginAttempts(db, key);
  return reply.redirect(next, sessionCookie(url, await createSession(admin)));
}
