/**
 * The /admin dashboard: login, periods and charts without a database; the numbers against a real
 * Postgres (TEST_DATABASE_URL), each run in a schema of its own so other tests' rows don't count.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { createSession, hasSession, networkOf, SESSION_SECONDS } from "../src/admin/auth.ts";
import { axisTicks, chart, pivot } from "../src/admin/charts.ts";
import { delta } from "../src/admin/overview.ts";
import { parsePeriod } from "../src/admin/period.ts";
import { safeNext } from "../src/admin/routes.ts";
import { createNodeDb } from "../src/db-node.ts";
import type { Db } from "../src/db.ts";
import { createHandler } from "../src/http.ts";
import { migrate } from "../src/migrate.ts";
import * as repo from "../src/repo.ts";
import { withSource } from "../src/site.ts";
import { BOT_UA } from "../src/util.ts";
import { testConfig } from "./helpers.ts";

const PASSWORD = "correct horse battery";
const adminConfig = (over: Record<string, string> = {}) => testConfig({ ADMIN_USER: "david", ADMIN_PASSWORD: PASSWORD, ...over });
const ORIGIN = "https://promo.example.workers.dev";
const ctx = { waitUntil: () => {} };

const BROWSER = "Mozilla/5.0 (Linux; Android 14; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36";
const PEOPLE = [
  BROWSER,
  `${BROWSER} Telegram-Android/11.4.2 (Samsung SM-A546E; Android 14; SDK 34; AVERAGE)`,
  `${BROWSER} TwitterAndroid`,
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Twitter for iPhone/10.70",
  "Mozilla/5.0 (Linux; Android 11; CUBOT X50) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36",
];
const ROBOTS = [
  "TelegramBot (like TwitterBot)",
  "Twitterbot/1.0",
  "WhatsApp/2.23.20.0 A",
  "WhatsApp/2.2445.7 W",
  "facebookexternalhit/1.1 Facebot Twitterbot/1.0",
  "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
  "Mozilla/5.0 (Linux; Android 11; CUBOT X50) AppleWebKit/537.36 (compatible; Googlebot/2.1)",
  "Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)",
  "curl/8.7.1",
];

describe("BOT_UA", () => {
  it("counts in-app browsers as people", () => {
    for (const ua of PEOPLE) assert.ok(!BOT_UA.test(ua), ua);
  });
  it("still catches robots and link previews", () => {
    for (const ua of ROBOTS) assert.ok(BOT_UA.test(ua), ua);
  });
});

describe("withSource", () => {
  it("keeps the source on links to our pages only", () => {
    const html = [
      '<a href="/">home</a>',
      '<a class="info" href="/oferta/7-ssd-1tb">deal</a>',
      '<a href="/categoria/ssd" aria-current="page">category</a>',
      '<a href="/privacidade">privacy</a>',
      '<a href="/feed.xml">feed</a>',
      '<a href="https://promo.example/go/abc1234">store</a>',
      '<a href="https://wa.me/?text=x">share</a>',
      '<link rel="canonical" href="/oferta/7-ssd-1tb">',
      '<img src="/banner.webp">',
    ];
    assert.deepEqual(withSource(html.join("\n"), "ig").split("\n"), [
      '<a href="/?src=ig">home</a>',
      '<a class="info" href="/oferta/7-ssd-1tb?src=ig">deal</a>',
      '<a href="/categoria/ssd?src=ig" aria-current="page">category</a>',
      '<a href="/privacidade?src=ig">privacy</a>',
      ...html.slice(4),
    ]);
    assert.equal(withSource(html.join("\n"), ""), html.join("\n"), "direct visits get clean links");
  });
});

describe("admin periods", () => {
  // 02:30 UTC on the 17th is still 23:30 of the 16th in Brasília.
  const lateNight = new Date("2026-12-17T02:30:00Z");
  const period = (query: string, now = lateNight) => parsePeriod(new URLSearchParams(query), now);

  it("uses Brasília days, the last 7 by default", () => {
    const p = period("");
    assert.deepEqual([p.key, p.from, p.to, p.unit, p.buckets.length], ["7", "2026-12-10", "2026-12-16", "day", 7]);
    assert.equal(p.start.toISOString(), "2026-12-10T03:00:00.000Z");
    assert.equal(p.end.toISOString(), "2026-12-17T03:00:00.000Z");
  });

  it("compares with the previous period up to the same time of day", () => {
    const p = period("periodo=hoje", new Date("2026-12-17T13:00:00Z"));
    assert.equal(p.prevStart.toISOString(), "2026-12-16T03:00:00.000Z");
    assert.equal(p.prevEnd.toISOString(), "2026-12-16T13:00:00.000Z");
    assert.deepEqual([p.unit, p.buckets.length, p.buckets.at(-1)], ["hour", 11, "2026-12-17 10"]);
  });

  it("takes custom dates across months and years, and stops at today", () => {
    assert.deepEqual(period("periodo=custom&de=2025-12-30&ate=2026-01-02").buckets, ["2025-12-30", "2025-12-31", "2026-01-01", "2026-01-02"]);
    assert.equal(period("periodo=custom&de=2026-12-01&ate=2026-12-31").to, "2026-12-16");
    assert.equal(period("periodo=custom&de=2026-03-03&ate=2026-03-03").buckets.length, 24);
  });

  it("shows more than 92 days week by week, without losing a day", () => {
    assert.equal(period("periodo=90").step, "day");
    const year = period("periodo=custom&de=2025-12-16&ate=2026-12-16");
    assert.deepEqual([year.step, year.unit, year.buckets.length, year.buckets[1]], ["week", "day", 53, "2025-12-23"]);
    const days = ["2025-12-16", "2025-12-22", "2025-12-23", "2026-12-16"];
    const values = pivot(days.map((bucket) => ({ bucket, series: "a", value: 1 })), year.buckets)("a");
    assert.deepEqual([values[0], values[1], values[52]], [2, 1, 1]);
  });

  it("falls back with a message for dates it can't use", () => {
    for (const q of ["de=2026-02-30&ate=2026-03-02", "de=&ate=", "de=2026-12-10&ate=2026-12-01", "de=2027-01-01&ate=2027-01-02", "de=2024-01-01&ate=2026-01-01", "de=0001-01-01&ate=0001-01-01", 'de="><script>&ate=2026-12-01']) {
      const p = period(`periodo=custom&${q}`);
      assert.ok(p.error, q);
      assert.equal(p.key, "7", q);
    }
  });
});

describe("admin charts", () => {
  it("has round steps, whole ones for counts", () => {
    assert.deepEqual(axisTicks(0, true), [0]);
    assert.deepEqual(axisTicks(1, true), [0, 1]);
    assert.deepEqual(axisTicks(37, true), [0, 20, 40]);
    assert.deepEqual(axisTicks(0.43, false), [0, 0.2, 0.4, 0.6]);
  });

  it("draws empty and single-point series without broken numbers", () => {
    for (const kind of ["area", "stack", "group"] as const) {
      for (const values of [[], [0], [5], [0, 0, 0]]) {
        const svg = chart({ title: "t", kind, buckets: values.map((_, i) => `2026-12-0${i + 1}`), series: [{ name: "s", slot: 1, values }] });
        assert.doesNotMatch(svg, /NaN|Infinity|undefined/, `${kind} ${values}`);
      }
    }
  });

  it("colours a change by whether it's good", () => {
    assert.match(delta(150, 100, true), /class="good">▲ \+50%/);
    assert.match(delta(150, 100, false), /class="bad">▲ \+50%/);
    assert.match(delta(5, 0, true), /sem base/);
  });
});

describe("admin login", () => {
  /** Only the attempts table; the dashboard's own queries fail like a database that's down. */
  function attemptsDb(): Db {
    const attempts = new Map<string, number>();
    return {
      async query<T>(sql: string, params: unknown[] = []) {
        const key = String(params[0]);
        if (sql.includes("INSERT INTO admin_login_attempts")) {
          attempts.set(key, (attempts.get(key) ?? 0) + 1);
          return [{ attempts: attempts.get(key) }] as T[];
        }
        if (sql.includes("UPDATE admin_login_attempts")) {
          attempts.set(key, 0);
          return [] as T[];
        }
        throw new Error("database down: postgres://user:hunter2@host");
      },
    };
  }

  function site(cfg = adminConfig()) {
    const db = attemptsDb();
    const handler = createHandler(() => ({ cfg, db }));
    const get = (path: string, cookie = "") => handler.fetch(new Request(`${ORIGIN}${path}`, { headers: cookie ? { cookie } : {} }), {}, ctx);
    const post = (path: string, form: Record<string, string>, headers: Record<string, string> = { origin: ORIGIN }, base = ORIGIN) =>
      handler.fetch(new Request(`${base}${path}`, { method: "POST", body: new URLSearchParams(form).toString(), headers: { "cf-connecting-ip": "203.0.113.7", ...headers } }), {}, ctx);
    return { get, post };
  }

  it("doesn't exist until both settings are valid", async () => {
    const off: Record<string, string>[] = [{}, { ADMIN_USER: "david" }, { ADMIN_PASSWORD: PASSWORD }, { ADMIN_USER: "david", ADMIN_PASSWORD: "short" }, { ADMIN_USER: "david", ADMIN_PASSWORD: PASSWORD, TELEGRAM_WEBHOOK_SECRET: "" }];
    for (const env of off) {
      const { get, post } = site(testConfig(env));
      assert.equal((await get("/admin")).status, 404);
      assert.equal((await post("/admin/login", { user: "david", password: PASSWORD })).status, 404);
    }
  });

  it("sends every page to the login without a session, without querying", async () => {
    const { get } = site();
    for (const path of ["/admin", "/admin/ofertas", "/admin/canais", "/admin/nope", "/admin/"]) {
      const res = await get(path);
      assert.equal(res.status, 303, path);
      assert.match(res.headers.get("location")!, /^\/admin\/login\?next=/);
      assert.equal(await res.text(), "");
    }
  });

  it("signs in with a locked-down cookie and goes back where you were", async () => {
    const res = await site().post("/admin/login", { user: "david", password: PASSWORD, next: "/admin/canais?periodo=30" });
    assert.equal(res.status, 303);
    assert.equal(res.headers.get("location"), "/admin/canais?periodo=30");
    const cookie = res.headers.get("set-cookie")!;
    for (const part of ["Path=/admin", "HttpOnly", "SameSite=Lax", "Secure", `Max-Age=${SESSION_SECONDS}`]) assert.ok(cookie.includes(part), part);
    assert.ok(!cookie.includes(PASSWORD));
  });

  it("leaves Secure out only on plain http", async () => {
    const local = "http://localhost:8787";
    const res = await site().post("/admin/login", { user: "david", password: PASSWORD }, { origin: local }, local);
    assert.ok(!res.headers.get("set-cookie")!.includes("Secure"));
  });

  it("refuses a wrong user or password with the same answer", async () => {
    const { post } = site();
    for (const form of [{ user: "david", password: "wrong password!" }, { user: "root", password: PASSWORD }, { user: "", password: "" }]) {
      const res = await post("/admin/login", form);
      assert.equal(res.status, 401);
      assert.equal(res.headers.get("set-cookie"), null);
      assert.match(await res.text(), /Usuário ou senha incorretos/);
    }
  });

  it("stops after 5 tries from an address, even with the right password", async () => {
    const { post } = site();
    for (let i = 0; i < 5; i++) assert.equal((await post("/admin/login", { user: "david", password: "nope" })).status, 401);
    assert.equal((await post("/admin/login", { user: "david", password: PASSWORD })).status, 429);
    const other = await post("/admin/login", { user: "david", password: PASSWORD }, { origin: ORIGIN, "cf-connecting-ip": "203.0.113.8" });
    assert.equal(other.status, 303, "someone else's tries don't lock the admin out");
  });

  it("only takes forms from its own pages, and small ones", async () => {
    const { post } = site();
    const form = { user: "david", password: PASSWORD };
    for (const headers of [{}, { origin: "https://evil.example" }, { origin: "null" }, { origin: ORIGIN, "sec-fetch-site": "cross-site" }] as Record<string, string>[]) {
      assert.equal((await post("/admin/login", form, headers)).status, 403, JSON.stringify(headers));
      assert.equal((await post("/admin/logout", {}, headers)).status, 403);
    }
    assert.equal((await post("/admin/login", { ...form, next: "x".repeat(5000) })).status, 413);
  });

  it("never redirects away from the dashboard", () => {
    for (const next of ["https://evil.example", "//evil.example", "/admin/../go/abc", "/\\evil.example", "/admin/login", null]) assert.equal(safeNext(next), "/admin");
    assert.equal(safeNext('/admin/ofertas?periodo="><script>'), "/admin/ofertas?periodo=7");
    assert.equal(safeNext("/admin/canais?periodo=custom&de=2026-01-01&ate=2026-01-31"), "/admin/canais?periodo=custom&de=2026-01-01&ate=2026-01-31");
  });

  it("rejects forged, edited, expired and outdated sessions", async () => {
    const admin = adminConfig().admin!;
    const now = Date.now();
    const value = await createSession(admin, now);
    const check = (v: string, a = admin, at = now) => hasSession(a, `other=1; das_admin=${v}`, at);
    assert.equal(await check(value), true);
    const [expires, mac] = value.split(".") as [string, string];
    assert.equal(await check(`${Number(expires) + 1}.${mac}`), false, "longer life");
    assert.equal(await check(`${expires}.${"0".repeat(64)}`), false, "forged");
    assert.equal(await check(value, admin, now + (SESSION_SECONDS + 1) * 1000), false, "expired");
    for (const change of [{ user: "maria" }, { password: "another long password" }, { secret: "rotated" }]) {
      assert.equal(await check(value, { ...admin, ...change }), false, JSON.stringify(change));
    }
  });

  it("counts an IPv6 /64 as one address", () => {
    assert.equal(networkOf("2001:db8:1:2:aaaa::1"), networkOf("2001:0db8:0001:0002:ffff:1:2:3"));
    assert.notEqual(networkOf("2001:db8:1:2::1"), networkOf("2001:db8:1:3::1"));
    assert.equal(networkOf("203.0.113.7"), "203.0.113.7");
  });

  it("is never cached, framed or indexed, and scripts need the nonce", async () => {
    const res = await site().get("/admin/login");
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal(res.headers.get("x-frame-options"), "DENY");
    assert.match(res.headers.get("x-robots-tag")!, /noindex/);
    const csp = res.headers.get("content-security-policy")!;
    assert.doesNotMatch(csp, /unsafe-inline/);
    const body = await res.text();
    const nonce = csp.match(/script-src 'nonce-([^']+)'/)![1];
    assert.ok(body.includes(`<script nonce="${nonce}">`) && body.includes(`<style nonce="${nonce}">`));
    assert.doesNotMatch(body, / style="/, "inline styles wouldn't apply under this CSP");
  });

  it("shows a plain error when the database fails, without its details", async () => {
    const cookie = `das_admin=${await createSession(adminConfig().admin!)}`;
    const original = console.error;
    console.error = () => {};
    try {
      const res = await site().get("/admin", cookie);
      assert.equal(res.status, 503);
      assert.doesNotMatch(await res.text(), /hunter2|postgres:/);
    } finally {
      console.error = original;
    }
  });
});

const DB_URL = process.env.TEST_DATABASE_URL ?? "postgres://postgres@127.0.0.1:5433/promos_test";
const hasDb = await (async () => {
  const db = createNodeDb(DB_URL);
  try {
    await db.query("select 1");
    return true;
  } catch {
    return false;
  } finally {
    await db.close();
  }
})();

describe("admin numbers", { skip: !hasDb && "no test database" }, () => {
  const schema = `admin_${Date.now().toString(36)}`;
  const url = new URL(DB_URL);
  url.searchParams.set("search_path", schema);
  let db: ReturnType<typeof createNodeDb>;

  /** 1-3 March 2026, long over: nothing in it is "too new". */
  const march = parsePeriod(new URLSearchParams("periodo=custom&de=2026-03-01&ate=2026-03-03"));
  const ids: Record<string, number> = {};

  async function post(name: string, o: { at: string | null; title?: string; kind?: string; status?: string }) {
    const [product] = await db.query<{ id: number }>(
      `INSERT INTO products (marketplace, external_id, title, product_url) VALUES ('shopee', $1, $2, 'https://shopee.com.br/p') RETURNING id`,
      [name, o.title ?? name],
    );
    const [row] = await db.query<{ id: number }>(
      `INSERT INTO posts (product_id, ref, status, kind, price_cents, original_price_cents, discount_pct, affiliate_url, caption, caption_short, published_at)
       VALUES ($1, $2, $3, $4, 12990, 19990, 35, 'https://s.shopee.com.br/x', 'c', 'c', $5::timestamptz) RETURNING id`,
      [product!.id, name, o.status ?? "published", o.kind ?? "deal", o.at],
    );
    ids[name] = row!.id;
  }
  async function click(name: string, channel: "telegram" | "x" | "web", target: string, at: string, o: { bot?: boolean; ua?: string | null; ip?: string } = {}) {
    const code = await repo.getOrCreateLink(db, ids[name]!, channel, target);
    await db.query(`INSERT INTO clicks (code, clicked_at, is_bot, user_agent, ip_hash) VALUES ($1, $2::timestamptz, $3, $4, $5)`, [
      code,
      at,
      o.bot ?? false,
      o.ua === undefined ? BROWSER : o.ua,
      o.ip ?? "a",
    ]);
  }

  before(async () => {
    const root = createNodeDb(DB_URL);
    await root.query(`CREATE SCHEMA ${schema}`);
    await root.close();
    await migrate(url.href, () => {});
    db = createNodeDb(url.href);

    await post("popular", { at: "2026-03-01T15:00:00Z", title: 'SSD <img src=x onerror=alert(1)> "1TB"' });
    await post("inapp", { at: "2026-03-01T16:00:00Z" });
    await post("cold", { at: "2026-03-02T15:00:00Z" });
    await post("robots-only", { at: "2026-03-02T16:00:00Z" });
    await post("clicked-later", { at: "2026-03-03T15:00:00Z" });
    await post("coupon", { at: "2026-03-03T16:00:00Z", kind: "coupon" });
    await post("declined", { at: null, status: "declined" });
    await post("older", { at: "2026-02-20T15:00:00Z" });
    await post("fresh", { at: new Date(Date.now() - 3_600_000).toISOString() });

    await click("popular", "telegram", "-1001", "2026-03-01T15:10:00Z");
    await click("popular", "telegram", "-1002", "2026-03-01T15:11:00Z"); // same person, other group
    await click("popular", "web", "ig", "2026-03-02T02:59:59Z", { ip: "b" }); // 23:59:59 of the 1st in Brasília
    await click("popular", "web", "ai", "2026-03-02T03:00:00Z", { ip: "c" }); // midnight of the 2nd
    await click("popular", "telegram", "-1001", "2026-03-02T12:00:00Z", { bot: true, ua: ROBOTS[0] });
    await click("popular", "telegram", "-1001", "2026-03-02T12:00:00Z", { bot: true, ua: null });
    await click("inapp", "x", "", "2026-03-02T12:00:00Z", { bot: true, ua: PEOPLE[3], ip: "d" }); // saved as a robot by the old filter
    await click("inapp", "x", "", "2026-03-02T12:00:00Z", { bot: true, ua: `${BROWSER}${" ".repeat(300)}`.slice(0, 300), ip: "e" }); // cut: stays a robot
    await click("robots-only", "telegram", "-1001", "2026-03-02T17:00:00Z", { bot: true, ua: ROBOTS[2] });
    await click("clicked-later", "telegram", "-1001", "2026-03-20T12:00:00Z");
    await click("older", "telegram", "-1001", "2026-03-04T02:59:59Z", { ip: "f" }); // the period's last second
    await click("older", "telegram", "-1001", "2026-02-27T12:00:00Z"); // previous period
    await click("older", "telegram", "-1001", "2026-03-04T03:00:00Z"); // just after
    await click("coupon", "web", "", "2026-03-03T17:00:00Z", { ip: "g" });

    await db.query(`INSERT INTO publications (post_id, channel, target, status) VALUES
      ($1, 'telegram', '-1001', 'sent'), ($1, 'telegram', '-1002', 'sent'), ($1, 'x', '', 'failed'), ($2, 'whatsapp', '', 'manual')`, [ids.popular, ids.cold]);
    await db.query(`UPDATE publications SET created_at = '2026-03-02T15:00:00Z'`);
    await db.query(`INSERT INTO member_joins (chat_id, user_hash, link_name, joined_at, left_at) VALUES
      ('-1001', 'a', 'ig-bio', '2026-03-01T12:00:00Z', NULL), ('-1001', 'b', 'ig-bio', '2026-03-01T13:00:00Z', '2026-03-02T13:00:00Z'),
      ('-1001', 'c', '', '2026-02-27T12:00:00Z', '2026-03-03T13:00:00Z')`);
    await db.query(`INSERT INTO x_usage (kind, cost_usd, created_at) VALUES
      ('post', 0.015, '2026-03-01T12:00:00Z'), ('reply', 0.2, '2026-03-01T12:00:00Z'), ('post', 0.015, '2026-02-27T12:00:00Z')`);
    await db.query(`INSERT INTO image_usage (model, cost_usd, created_at) VALUES
      ('gemini:x', 0.034, '2026-03-02T12:00:00Z'), ('cloudflare:y', 0, '2026-03-02T12:00:00Z')`);
    await db.query(`INSERT INTO site_views (day, source, views) VALUES ('2026-03-01', 'ig', 4), ('2026-03-04', 'ig', 99)`);
  });
  after(() => db?.close());

  it("Postgres reads BOT_UA like JavaScript does", async () => {
    for (const ua of [...PEOPLE, ...ROBOTS]) {
      const [row] = await db.query<{ robot: boolean }>(`SELECT $1::text ~* $2::text AS robot`, [ua, BOT_UA.source]);
      assert.equal(row!.robot, BOT_UA.test(ua), ua);
    }
  });

  it("totals the period and the one before", async () => {
    const t = await repo.dashboardTotals(db, march);
    assert.deepEqual([t.clicks, t.clicks_prev, t.people, t.people_prev], [7, 1, 6, 1]);
    assert.deepEqual([t.posts, t.posts_prev], [6, 0]);
    assert.deepEqual([t.joins, t.joins_prev, t.leaves], [2, 1, 2]);
    assert.deepEqual([t.x_usd, t.x_usd_prev, t.images_usd].map((n) => n.toFixed(3)), ["0.215", "0.015", "0.034"]);
  });

  it("puts each click on its Brasília day and channel", async () => {
    const points = (await repo.clickSeries(db, march)).map((p) => `${p.bucket} ${p.series} ${p.value}`).sort();
    assert.deepEqual(points, ["2026-03-01 telegram 2", "2026-03-01 web 1", "2026-03-02 ai 1", "2026-03-02 x 1", "2026-03-03 telegram 1", "2026-03-03 web 1"]);
    const oneDay = parsePeriod(new URLSearchParams("periodo=custom&de=2026-03-01&ate=2026-03-01"));
    const hours = (await repo.clickSeries(db, oneDay)).map((p) => `${p.bucket} ${p.series} ${p.value}`).sort();
    assert.deepEqual(hours, ["2026-03-01 12 telegram 2", "2026-03-01 23 web 1"]);
  });

  it("splits posts, members and costs", async () => {
    const sum = (points: repo.SeriesPoint[], series: string) => points.filter((p) => p.series === series).reduce((n, p) => n + p.value, 0);
    const posts = await repo.postSeries(db, march);
    assert.deepEqual([sum(posts, "deal"), sum(posts, "coupon")], [5, 1]);
    const members = await repo.memberSeries(db, march);
    assert.deepEqual([sum(members, "joined"), sum(members, "left")], [2, 2]);
    assert.equal(sum(await repo.costSeries(db, march), "x").toFixed(3), "0.215");
    assert.equal((await repo.costLines(db, march)).length, 4);
  });

  it("ranks deals by clicks in the period, without coupons", async () => {
    const deals = await repo.clickedDeals(db, march);
    assert.deepEqual(deals.map((d) => [d.id, d.clicks, d.people]), [[ids.popular, 4, 3], [ids.older, 1, 1], [ids.inapp, 1, 1]]);
    assert.deepEqual([deals[0]!.price_cents, deals[0]!.discount_pct, deals[0]!.marketplace], [12990, 35, "shopee"]);
  });

  it("lists deals nobody ever clicked, robots aside", async () => {
    const { judged, deals } = await repo.unclickedDeals(db, march, 100);
    assert.equal(judged, 5);
    assert.deepEqual(deals.map((d) => d.id), [ids["robots-only"], ids.cold], "a later click counts; coupons and drafts are out");
    assert.equal(deals[1]!.channels, "whatsapp");
    const cut = await repo.unclickedDeals(db, march, 1);
    assert.deepEqual([cut.deals.length, cut.deals[0]!.total], [1, 2], "the total survives the cut");
  });

  it("keeps deals under 24h apart", async () => {
    const { judged, deals } = await repo.unclickedDeals(db, parsePeriod(new URLSearchParams("periodo=7")), 100);
    assert.equal(judged, 0);
    assert.deepEqual(deals.map((d) => [d.id, d.too_new]), [[ids.fresh, true]]);
  });

  it("compares channels, groups and sources", async () => {
    const clicks = await repo.channelClicks(db, march);
    const totals = clicks.filter((c) => c.target === null).map((c) => `${c.channel} ${c.clicks} ${c.people}`).sort();
    assert.deepEqual(totals, ["ai 1 1", "telegram 3 2", "web 2 2", "x 1 1"], "people in two groups count once");
    const posts = (await repo.channelPosts(db, march)).filter((c) => c.target === null).map((c) => `${c.channel} ${c.posts}`).sort();
    assert.deepEqual(posts, ["telegram 1", "whatsapp 1"]);
    const sources = (await repo.sourceSeries(db, march)).map((p) => `${p.series} ${p.value}`).sort();
    assert.deepEqual(sources, [" 1", "ai 1", "ig 1"]);
    assert.deepEqual((await repo.sourceViews(db, march.from, march.to)).map((v) => [v.source, v.views]), [["ig", 4]]);
    assert.deepEqual((await repo.inviteJoins(db, march)).map((i) => [i.link_name, i.joins, i.leaves, i.stayed7, i.old7]), [["ig-bio", 2, 1, 1, 2]]);
  });

  it("counts parallel login attempts one by one, and forgets after the window", async () => {
    const counts = await Promise.all(Array.from({ length: 8 }, () => repo.countLoginAttempt(db, "k", 15)));
    assert.deepEqual(counts.sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8]);
    await db.query(`UPDATE admin_login_attempts SET window_start = now() - interval '16 minutes' WHERE address_hash = 'k'`);
    assert.equal(await repo.countLoginAttempt(db, "k", 15), 1);
  });

  it("renders the three pages, with store and product text escaped", async () => {
    const cfg = adminConfig();
    const cookie = `das_admin=${await createSession(cfg.admin!)}`;
    const handler = createHandler(() => ({ cfg, db }));
    const pages: Record<string, string[]> = {
      "/admin/resultados": ["Cliques por dia", "Posts por dia", "Entradas e saídas por dia", "Custos por dia"],
      "/admin/ofertas": ["Ofertas mais clicadas", "R$ 129,90", "−35%", "SSD e armazenamento", "Publicadas com zero cliques"],
      "/admin/canais": ["Canal contra canal", "?src=ig", "?src=rss", "ig-bio"],
    };
    for (const [path, expected] of Object.entries(pages)) {
      const res = await handler.fetch(new Request(`${ORIGIN}${path}?periodo=custom&de=2026-03-01&ate=2026-03-03`, { headers: { cookie } }), {}, ctx);
      assert.equal(res.status, 200, path);
      const html = await res.text();
      for (const text of expected) assert.ok(html.includes(text), `${path}: ${text}`);
      assert.doesNotMatch(html, /<img src=x|NaN|Infinity|>undefined<| style="/, path);
    }
  });
});
