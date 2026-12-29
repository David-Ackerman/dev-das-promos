import type { Config } from "../config.ts";
import type { Db } from "../db.ts";
import type { InstagramStatus } from "../instagram-token.ts";
import { countLoginAttempt, readSettings, resetLoginAttempts } from "../repo.ts";
import { formatStamp } from "../schedule.ts";
import { applySettings } from "../settings.ts";
import { randomCode } from "../util.ts";
import { type Ctx, runAction } from "./actions.ts";
import { adjustView } from "./adjust.ts";
import { addressKey, type Admin, ATTEMPT_WINDOW_MINUTES, createSession, credentialsMatch, hasSession, isSameOrigin, MAX_ATTEMPTS, sessionCookie } from "./auth.ts";
import { categoriesView } from "./categories.ts";
import { channelsView } from "./channels.ts";
import { createView } from "./create.ts";
import { healthView } from "./health.ts";
import { pollsView } from "./polls.ts";
import { dealsView } from "./deals.ts";
import { centralPage, errorPage, loginPage, reportPage, type ReportPath, REPORTS, type TabPath, TABS, type TopBar } from "./layout.ts";
import { overview } from "./overview.ts";
import { parsePeriod, type Period, periodQuery } from "./period.ts";
import { todayView } from "./today.ts";

/**
 * The admin's central (Worker-safe):
 *   GET  /admin (today: queue, networks, stores), /admin/criar, /admin/ajustes
 *   GET  /admin/resultados, /admin/ofertas, /admin/canais, /admin/categorias, /admin/enquetes, /admin/saude
 *        ?periodo=hoje|7|30|90|custom&de=&ate=
 *   POST /admin/acao, /admin/criar, /admin/ajustes   (actions.ts; back to the page with a message)
 *   GET  /admin/login, POST /admin/login, POST /admin/logout
 * 404 unless ADMIN_USER and ADMIN_PASSWORD are set. Never cached, indexed or framed.
 */
const VIEWS: Record<ReportPath, (cfg: Config, db: Db, p: Period) => Promise<string>> = {
  "/admin/resultados": overview,
  "/admin/ofertas": (_cfg, db, p) => dealsView(db, p),
  "/admin/canais": channelsView,
  "/admin/categorias": (_cfg, db, p) => categoriesView(db, p),
  "/admin/enquetes": pollsView,
  "/admin/saude": (_cfg, db, p) => healthView(db, p),
};

const MAX_FORM_BYTES = 4096;
/** Twenty long affiliate links, percent-encoded. */
const MAX_ACTION_BYTES = 32_768;
const ACTIONS = ["/admin/acao", "/admin/criar", "/admin/ajustes"];

/** What a button did, shown once on the next page. Only text: the page escapes it. */
const FLASH = "das_flash";
const flashCookie = (url: URL, message: string) =>
  [`${FLASH}=${encodeURIComponent(message.slice(0, 700))}`, "Path=/admin", "HttpOnly", "SameSite=Lax", `Max-Age=${message ? 60 : 0}`, ...(url.protocol === "https:" ? ["Secure"] : [])].join("; ");
function readFlash(request: Request): string {
  const raw = request.headers.get("cookie")?.match(new RegExp(`(?:^|;\\s*)${FLASH}=([^;]*)`))?.[1];
  try {
    return raw ? decodeURIComponent(raw) : "";
  } catch {
    return "";
  }
}

function secureHeaders(nonce: string): Record<string, string> {
  return {
    "cache-control": "no-store",
    "content-security-policy": [
      "default-src 'none'",
      `script-src 'nonce-${nonce}'`,
      `style-src 'nonce-${nonce}'`,
      "img-src 'self' data: https:",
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
    html: (body: string, status = 200, cookie?: string) =>
      new Response(request.method === "HEAD" ? null : body, { status, headers: { ...headers, "content-type": "text/html; charset=utf-8", ...(cookie ? { "set-cookie": cookie } : {}) } }),
    redirect: (location: string, cookie?: string) =>
      new Response(null, { status: 303, headers: { ...headers, location, ...(cookie ? { "set-cookie": cookie } : {}) } }),
    plain: (body: string, status: number) => new Response(body, { status, headers }),
  };
}

/** Where to go after the login: only a dashboard page, rebuilt from known values so it can't point away. */
export function safeNext(value: string | null): string {
  const [path, query] = (value ?? "").split("?");
  const report = REPORTS.find((t) => t.path === path);
  if (!report) return TABS.find((t) => t.path === path)?.path ?? "/admin";
  return query ? `${report.path}${periodQuery(parsePeriod(new URLSearchParams(query)))}` : report.path;
}

export async function handleAdmin(cfg: Config, db: Db, request: Request, url: URL, path: string, ctx: Ctx): Promise<Response> {
  const { admin } = cfg;
  if (!admin) return new Response("Not found", { status: 404 });
  const reply = responder(request, randomCode(22));

  try {
    if (request.method === "POST") {
      if (path !== "/admin/login" && path !== "/admin/logout" && !ACTIONS.includes(path)) return reply.plain("Method Not Allowed", 405);
      if (!isSameOrigin(request, url)) return reply.plain("Forbidden", 403);
      if (path === "/admin/logout") return reply.redirect("/admin/login", sessionCookie(url, ""));
      if (ACTIONS.includes(path)) {
        if (!(await hasSession(admin, request.headers.get("cookie")))) return reply.redirect("/admin/login");
        const form = await readForm(request, MAX_ACTION_BYTES);
        if (!form) return reply.plain("Payload Too Large", 413);
        const message = await runAction(applySettings(cfg, await readSettings(db)), db, path, form, ctx);
        return reply.redirect(backTo(request, path), flashCookie(url, message));
      }
      return await login(cfg, admin, db, request, url, reply);
    }
    if (request.method !== "GET" && request.method !== "HEAD") return reply.plain("Method Not Allowed", 405);

    const signedIn = await hasSession(admin, request.headers.get("cookie"));
    if (path === "/admin/login") {
      const next = safeNext(url.searchParams.get("next"));
      return signedIn ? reply.redirect(next) : reply.html(loginPage(cfg, reply.nonce, next));
    }
    const report = REPORTS.find((t) => t.path === path);
    const tab = TABS.find((t) => t.path === path);
    if (!signedIn) return reply.redirect(`/admin/login?next=${encodeURIComponent(report ? `${report.path}${url.search}` : (tab?.path ?? "/admin"))}`);
    if (!report && !tab) return reply.plain("Not found", 404);

    const saved = await readSettings(db);
    const now = applySettings(cfg, saved);
    const status = (saved.instagram_status ?? {}) as InstagramStatus;
    const beat = typeof saved.heartbeat === "string" ? Date.parse(saved.heartbeat) : NaN;
    const flash = readFlash(request);
    const bar: TopBar = {
      paused: now.control.paused,
      heartbeatAge: Number.isNaN(beat) ? undefined : (Date.now() - beat) / 1000,
      now: formatStamp(new Date()),
      flash,
    };
    const forget = flash ? flashCookie(url, "") : undefined;
    if (report) {
      const period = parsePeriod(url.searchParams);
      return reply.html(reportPage(now, report.path, period, bar, reply.nonce, await VIEWS[report.path](now, db, period)), 200, forget);
    }
    const screen = tab!.path as Exclude<TabPath, ReportPath>;
    const content = screen === "/admin" ? await todayView(now, db, status) : screen === "/admin/criar" ? createView(now) : adjustView(now, status);
    return reply.html(centralPage(now, screen, bar, reply.nonce, content), 200, forget);
  } catch (error) {
    console.error("admin dashboard failed", error);
    return reply.html(errorPage(cfg, reply.nonce), 503);
  }
}

/** Undefined when it's bigger than `max` bytes. */
async function readForm(request: Request, max: number): Promise<URLSearchParams | undefined> {
  if (Number(request.headers.get("content-length") ?? 0) > max) return undefined;
  const body = await request.text();
  return body.length > max ? undefined : new URLSearchParams(body);
}

/** The page whose button was pressed (the referrer is only a hint: safeNext rebuilds it). */
function backTo(request: Request, path: string): string {
  if (path !== "/admin/acao") return path;
  try {
    const from = new URL(request.headers.get("referer") ?? "");
    return safeNext(`${from.pathname}${from.search}`);
  } catch {
    return "/admin";
  }
}

async function login(cfg: Config, admin: Admin, db: Db, request: Request, url: URL, reply: ReturnType<typeof responder>): Promise<Response> {
  const form = await readForm(request, MAX_FORM_BYTES);
  if (!form) return reply.plain("Payload Too Large", 413);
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
