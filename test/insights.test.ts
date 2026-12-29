/**
 * /admin's categories, polls and health tabs, and what feeds them. The numbers run against a real
 * Postgres (TEST_DATABASE_URL), each run in a schema of its own.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { createSession } from "../src/admin/auth.ts";
import { expectedSearch, missedSearch } from "../src/admin/health.ts";
import { parsePeriod } from "../src/admin/period.ts";
import { CATEGORIES, categoryOf } from "../src/categories.ts";
import { collectFailed, runCollect } from "../src/collect.ts";
import { createNodeDb } from "../src/db-node.ts";
import { createHandler } from "../src/http.ts";
import { decideImage, type ImageReport } from "../src/images.ts";
import { migrate } from "../src/migrate.ts";
import { pollRanking } from "../src/polls.ts";
import * as repo from "../src/repo.ts";
import { safeError } from "../src/util.ts";
import { mockFetch, testConfig } from "./helpers.ts";

describe("safeError", () => {
  it("keeps tokens and passwords out of the database", () => {
    const text = safeError("Telegram 123456789:AAH9aBcDeFgHiJkLmNoPqRsTuVwXyZ01234 Bearer abcdefghijklmnop1234 postgres://u:hunter2@db/x key=AIzaSyA1234567890abcdefghijklmnopqrstu gsk_abcdefghijklmnopqrstuv");
    for (const secret of ["AAH9aBc", "abcdefghijklmnop1234", "hunter2", "AIzaSy", "gsk_abc"]) assert.ok(!text.includes(secret), secret);
    assert.ok(safeError("x".repeat(1000)).length <= 300);
  });
});

describe("missed searches", () => {
  // 12:40 in Brasília: the 12h search should have started.
  const now = new Date("2026-12-17T15:40:00Z");
  it("expects the latest scheduled hour, after a grace period", () => {
    assert.equal(expectedSearch(now).toISOString(), "2026-12-17T15:00:00.000Z");
    assert.equal(expectedSearch(new Date("2026-12-17T15:10:00Z")).toISOString(), "2026-12-17T09:00:00.000Z");
    // Before 6h: yesterday's 18h.
    assert.equal(expectedSearch(new Date("2026-12-17T07:00:00Z")).toISOString(), "2026-12-16T21:00:00.000Z");
  });
  it("flags a run older than it, and nothing before the first run", () => {
    assert.match(missedSearch("2026-12-17T09:08:00Z", now)!, /12h/);
    assert.equal(missedSearch("2026-12-17T15:08:00Z", now), undefined);
    assert.equal(missedSearch(undefined, now), undefined);
  });
});

describe("image reports", () => {
  const cfg = testConfig({ IMAGE_MODEL: "gemini:x", GEMINI_API_KEY: "g", IMAGE_PAID_MONTHLY_USD: "5" });
  const product = { title: "t", imageUrl: "https://cdn/x.png", marketplace: "amazon" };

  const run = async (deps: Partial<Parameters<typeof decideImage>[3]>, images = cfg.images) => {
    const f = mockFetch([
      ["cdn/x.png", () => new Response(new Uint8Array(3000), { headers: { "content-type": "image/png" } })],
      ["generativelanguage", () => new Response(JSON.stringify({ error: { message: "boom" } }), { status: 500 })],
    ]);
    let report: ImageReport | undefined;
    try {
      await decideImage({ ...cfg.ai, tasks: { "photo-check": { off: true } } }, images, product, { generatedToday: async () => 0, report: (r) => void (report = r), ...deps });
      return report!;
    } finally {
      f.restore();
    }
  };

  it("says a model failed", async () => {
    const r = await run({});
    assert.deepEqual([r.outcome, r.problem, r.fallback, r.attempts[0]!.outcome], ["kept", "white", "failed", "error"]);
  });
  it("says why no model was tried", async () => {
    assert.equal((await run({ generatedToday: async () => 999 })).fallback, "daily_limit");
    assert.equal((await run({ paidThisMonth: async () => 5 })).fallback, "budget");
    assert.equal((await run({}, { ...cfg.images, model: undefined, checkModels: [] })).outcome, "store");
  });
  it("never lets a failing report change the decision", async () => {
    const f = mockFetch([["cdn/x.png", () => new Response("", { status: 404 })]]);
    try {
      const d = await decideImage(cfg.ai, cfg.images, product, { generatedToday: async () => 0, report: () => { throw new Error("db down"); } });
      assert.equal(d.kind, "store");
    } finally {
      f.restore();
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

describe("categories, polls and health numbers", { skip: !hasDb && "no test database" }, () => {
  const schema = `insights_${Date.now().toString(36)}`;
  const url = new URL(DB_URL);
  url.searchParams.set("search_path", schema);
  let db: ReturnType<typeof createNodeDb>;
  const BROWSER = "Mozilla/5.0 Chrome/131.0 Safari/537.36";
  const ids: Record<string, number> = {};
  const period = () => parsePeriod(new URLSearchParams("periodo=7"));

  async function post(name: string, title: string, store: string, status = "published") {
    const [product] = await db.query<{ id: number }>(
      `INSERT INTO products (marketplace, external_id, title, product_url) VALUES ($1, $2, $3, 'https://s/p') RETURNING id`,
      [store, name, title],
    );
    const [row] = await db.query<{ id: number }>(
      `INSERT INTO posts (product_id, ref, status, price_cents, affiliate_url, caption, caption_short, published_at, decided_at, preview_message_id)
       VALUES ($1, $2, $3, 100, 'https://s/x', 'c', 'c', now() - interval '1 hour', now() - interval '1 hour', 1) RETURNING id`,
      [product!.id, name, status],
    );
    ids[name] = row!.id;
  }
  async function clicks(name: string, channel: "telegram" | "x", n: number, o: { bot?: boolean; ua?: string } = {}) {
    const code = await repo.getOrCreateLink(db, ids[name]!, channel, "");
    for (let i = 0; i < n; i++) {
      await db.query(`INSERT INTO clicks (code, is_bot, user_agent, ip_hash) VALUES ($1, $2, $3, $4)`, [code, o.bot ?? false, o.ua ?? BROWSER, `ip${i}`]);
    }
  }

  before(async () => {
    const root = createNodeDb(DB_URL);
    await root.query(`CREATE SCHEMA ${schema}`);
    await root.close();
    await migrate(url.href, () => {});
    db = createNodeDb(url.href);
    await post("ssd", "SSD NVMe Kingston 1TB", "amazon");
    await post("monitor", "Monitor Gamer LG 27", "shopee");
    await post("fryer", "Perfume Invictus 100ml", "shopee");
    await post("failed", "Fone JBL Tune", "shopee", "failed");
    await post("partial", "Teclado Redragon", "shopee", "partial");
    await clicks("ssd", "telegram", 30);
    await clicks("monitor", "telegram", 5);
    await clicks("fryer", "telegram", 25);
    await clicks("monitor", "x", 25, { bot: true, ua: `${BROWSER} Twitter for iPhone/10.70` });
  });
  after(() => db?.close());

  it("matches categoryOf in SQL, including the rules that step aside", async () => {
    const titles = [
      "SSD NVMe 1TB", "Notebook Asus Ryzen 5 SSD 512GB", "Controle remoto universal", "Controle PS5 DualSense", "Camiseta manga longa",
      "Mangá Naruto vol 1", "Suporte para monitor articulado", "Fone com microfone", "Pokémon Nintendo Switch", "Perfume Invictus", "",
      ...CATEGORIES.flatMap((c) => c.words),
    ];
    const sql = await repo.categoriesOfTitles(db, titles);
    assert.deepEqual(sql, titles.map((t) => categoryOf(t)?.slug ?? ""));
  });

  it("ranks the next poll by categorized clicks, counting in-app browsers", async () => {
    const x = await pollRanking(db, "x");
    assert.equal(x.options[0]!.slug, "monitores", "25 in-app clicks saved as robots count");
    const groups = await pollRanking(db, "groups");
    // 35 categorized clicks this week: the 25 on the perfume don't count toward the minimum.
    assert.deepEqual([groups.days, groups.clicks, groups.uncategorized], [7, 35, 25]);
    assert.deepEqual(groups.options.slice(0, 2).map((o) => o.slug), ["ssd", "monitores"]);
    assert.ok(groups.rows.some((r) => r.slug === "ssd" && r.marketplace === "amazon" && r.clicks === 30));
  });

  it("splits clicks by category, store and channel", async () => {
    const rows = await repo.categoryClicks(db, period());
    const of = (slug: string) => rows.filter((r) => r.slug === slug).reduce((n, r) => n + r.clicks, 0);
    assert.deepEqual([of("ssd"), of("monitores"), of("")], [30, 30, 25]);
    const posts = await repo.categoryPosts(db, period());
    assert.deepEqual(posts.find((p) => p.slug === "ssd"), { slug: "ssd", marketplace: "amazon", posts: 1, clicked: 1 });
    const trend = await repo.categoryTrend(db, period(), 86_400);
    assert.equal(trend.filter((t) => t.by === "store").reduce((n, t) => n + t.clicks, 0), 85);
  });

  it("lists posts still missing a destination, with the last error", async () => {
    await db.query(
      `INSERT INTO publications (post_id, channel, target, status, error) VALUES
       ($1, 'telegram', '-1', 'failed', 'first'), ($1, 'telegram', '-1', 'failed', 'chat not found'), ($2, 'x', '', 'failed', 'no credits'), ($2, 'x', '', 'sent', NULL)`,
      [ids.partial, ids.failed],
    );
    const failing = await repo.failingPosts(db, period(), 10);
    assert.equal(failing[0]!.total, 2);
    assert.deepEqual(failing.find((f) => f.id === ids.partial)!.failures, [{ channel: "telegram", target: "-1", error: "chat not found" }]);
    assert.deepEqual(failing.find((f) => f.id === ids.failed)!.failures, [], "retried and sent since");
    const totals = await repo.deliveryTotals(db, period());
    assert.deepEqual(totals.find((t) => t.channel === "x"), { channel: "x", sent: 1, failed: 1, recovered: 1 });
  });

  it("keeps technical warnings out of the search message when the dashboard is on", async () => {
    const summary = async (over: Record<string, string>) => {
      const cfg = testConfig({ SHOPEE_APP_ID: "a", SHOPEE_APP_SECRET: "b", WHATSAPP_MODE: "off", X_MODE: "off", AMAZON_CLIENT_ID: "c", AMAZON_CLIENT_SECRET: "d", AMAZON_PARTNER_TAG: "t-20", ...over });
      const f = mockFetch([["api.telegram.org", () => ({ ok: true, result: { message_id: 1 } })]]);
      try {
        const offer = { marketplace: "shopee", externalId: "q1", title: "Capinha", productUrl: "https://s/p", priceCents: 100, discountPct: 1 };
        await runCollect(cfg, db, { fetchShopee: async () => [offer], fetchAmazon: async () => { throw new Error("captcha"); }, log: () => {} });
        return f.to("sendMessage").at(-1)!.body.text as string;
      } finally {
        f.restore();
      }
    };
    const quiet = await summary({ ADMIN_USER: "david", ADMIN_PASSWORD: "correct horse battery" });
    assert.match(quiet, /1 aviso técnico: <a href=".*\/admin\/saude">/);
    assert.doesNotMatch(quiet, /captcha|⏱️/);
    const loud = await summary({});
    assert.match(loud, /Amazon: captcha/, "without a dashboard there is nowhere else to read it");
    await db.query(`DELETE FROM collect_runs`);
  });

  it("saves a search run, including one that throws", async () => {
    const cfg = testConfig({ SHOPEE_APP_ID: "a", SHOPEE_APP_SECRET: "b", WHATSAPP_MODE: "off", X_MODE: "off" });
    const f = mockFetch([["api.telegram.org", () => ({ ok: true, result: { message_id: 1 } })]]);
    try {
      await runCollect(cfg, db, { fetchShopee: async () => { throw new Error("Shopee down token=abcdefghijklmnopqrstu"); }, log: () => {} });
      await assert.rejects(runCollect({ ...cfg, shopee: undefined, amazon: undefined, amazonScrape: undefined }, db, { log: () => {} }));
    } finally {
      f.restore();
    }
    const last = (await repo.lastCollectRun(db))!;
    assert.deepEqual([last.status, last.found], ["failed", 0]);
    assert.match(last.errors[0]!, /No marketplace configured/);
    const list = await repo.collectRunList(db, period(), 10);
    assert.deepEqual([list[0]!.total, list[0]!.broken], [2, 2]);
    assert.ok(!JSON.stringify(await db.query(`SELECT sources, errors FROM collect_runs`)).includes("abcdefghijklmnop"));
    assert.equal(collectFailed({ errors: ["x"], previews: 1, found: 0 } as never), false);
  });

  it("shows a run killed halfway as interrupted", async () => {
    const id = await repo.startCollectRun(db);
    await db.query(`UPDATE collect_runs SET started_at = now() - interval '1 hour' WHERE id = $1`, [id]);
    const [row] = (await repo.collectRunList(db, period(), 10)).filter((r) => r.id === id);
    assert.equal(row!.status, "interrupted");
  });

  it("totals the photo decisions", async () => {
    const save = (r: ImageReport) => repo.recordImageRun(db, { ...r, source: "collect", title: "t" });
    await save({ outcome: "store", attempts: [] });
    await save({ outcome: "ai", problem: "white", attempts: [{ model: "m1", outcome: "error", ms: 10, error: "e" }, { model: "m2", outcome: "ok", ms: 20 }] });
    await save({ outcome: "branded", problem: "white", fallback: "failed", attempts: [{ model: "m1", outcome: "rejected", ms: 30, error: "blank" }] });
    await save({ outcome: "branded", problem: "white", fallback: "budget", attempts: [{ model: "m2", outcome: "budget", ms: 0 }] });
    const t = await repo.imageTotals(db, period());
    assert.deepEqual([t.runs, t.needed, t.ai, t.branded, t.ai_tried, t.ai_failed], [4, 3, 1, 2, 2, 1]);
    const models = await repo.imageModelUse(db, period());
    assert.deepEqual(models.map((m) => [m.model, m.tries, m.ok, m.errors, m.rejected, m.over_budget]), [["m1", 2, 0, 1, 1, 0], ["m2", 1, 1, 0, 0, 1]]);
    assert.deepEqual((await repo.imageFallbackReasons(db, period())).map((r) => [r.reason, r.n]).sort(), [["budget", 1], ["failed", 1]]);
  });

  it("reports polls with their votes and winner, and the ones with trouble", async () => {
    const id = await repo.createPoll(db, { audience: "groups", question: "q", options: [{ slug: "ssd", label: "SSD" }, { slug: "audio", label: "Áudio" }], hours: 48 });
    await repo.transitionPoll(db, id, "pending", "sending");
    await repo.recordPollMessage(db, id, "telegram", "-1", "5");
    await repo.transitionPoll(db, id, "sending", "open");
    await repo.transitionPoll(db, id, "open", "closing");
    await repo.setPollMessageVotes(db, id, "telegram", "-1", [3, 1]);
    await repo.setPollResult(db, id, [3, 1], "ssd");
    await repo.transitionPoll(db, id, "closing", "closed");
    await repo.applyPoll(db, id, 7);
    const [report] = await repo.pollReports(db, period(), 10);
    assert.deepEqual([report!.status, report!.votes, report!.winner], ["applied", [3, 1], "ssd"]);
    assert.deepEqual((await repo.activeWinners(db)).map((w) => [w.audience, w.winner]), [["groups", "ssd"]]);
    const stuck = await repo.createPoll(db, { audience: "x", question: "q", options: [{ slug: "ssd", label: "SSD" }], hours: 24 });
    await repo.transitionPoll(db, stuck, "pending", "sending");
    await db.query(`UPDATE polls SET status_at = now() - interval '2 hours' WHERE id = $1`, [stuck]);
    assert.deepEqual((await repo.pollProblems(db, period())).map((p) => p.problem), ["stuck"]);
  });

  it("renders the three tabs with store text escaped", async () => {
    await db.query(`UPDATE posts SET prompt_version = 'caption@1' WHERE id = $1`, [ids.ssd]);
    await db.query(`INSERT INTO ai_calls (task, model, ms, outcome, runtime, attempts)
      SELECT 'caption', 'groq:x', 2000, 'ok', 'jobs', jsonb_build_array(jsonb_build_object('model', 'groq:x', 'ms', 2000, 'outcome', CASE WHEN n = 1 THEN 'busy' ELSE 'ok' END))
      FROM generate_series(1, 20) n`);
    await db.query(`INSERT INTO collect_runs (status, errors, sources) VALUES ('warnings', '["<img src=x onerror=1>"]', '[]')`);
    const cfg = testConfig({ ADMIN_USER: "david", ADMIN_PASSWORD: "correct horse battery" });
    const cookie = `das_admin=${await createSession(cfg.admin!)}`;
    const handler = createHandler(() => ({ cfg, db }));
    const expected: Record<string, string[]> = {
      "/admin/categorias": ["Categoria × loja", "SSD e armazenamento"],
      "/admin/enquetes": ["Próxima prévia", "vencedor</small>", "3 <small>75%</small>"],
      "/admin/saude": ["Última busca", "Posts com falha", "chat not found", "Modelos de imagem", "Modelos de texto", "95%"],
      "/admin/resultados": ["Cliques por hora do dia"],
      "/admin/ofertas": ["Por versão do prompt", "caption@1"],
    };
    for (const [path, texts] of Object.entries(expected)) {
      for (const query of ["periodo=7", "periodo=hoje"]) {
        const res = await handler.fetch(new Request(`https://w.example${path}?${query}`, { headers: { cookie } }), {}, { waitUntil: () => {} });
        const html = await res.text();
        assert.equal(res.status, 200, `${path} ${query}`);
        // "Hoje" may not hold the rows made an hour ago (just after midnight), so only its markup is checked.
        if (query !== "periodo=hoje") for (const text of texts) assert.ok(html.includes(text), `${path} ${query}: ${text}`);
        assert.doesNotMatch(html, /<img src=x|NaN|Infinity|>undefined<| style="|\[object/, `${path} ${query}`);
        assert.doesNotMatch(html.replace(/<script[\s\S]*?<\/script>/g, ""), /\p{Extended_Pictographic}/u, `${path} ${query}: emoji`);
      }
    }
  });
});
