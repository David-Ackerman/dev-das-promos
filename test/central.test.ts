/**
 * The admin's central: settings, pause, schedule, buttons; Instagram's clock, client, token and
 * pictures; the image route. Database parts need TEST_DATABASE_URL and use a schema of their own.
 */
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import sharp from "sharp";
import { createSession } from "../src/admin/auth.ts";
import { generate } from "../src/ai/images/cloudflare.ts";
import { handleImageRoute, imageRouteKey } from "../src/ai/images/route.ts";
import { summaryTick } from "../src/central.ts";
import { createNodeDb } from "../src/db-node.ts";
import { createHandler, QUEUE_CRON } from "../src/http.ts";
import { dueKinds, instagramTick, requestInstagram } from "../src/instagram.ts";
import { instagramAccess, seal, unseal } from "../src/instagram-token.ts";
import { sceneArt } from "../src/jobs/brand-art.ts";
import { carouselCover, socialArt, socialLayers, type SocialSpec } from "../src/jobs/social-art.ts";
import { sceneOnly } from "../src/jobs/social-source.ts";
import { migrate } from "../src/migrate.ts";
import { approvePost, publishDue, publishNext, reschedulePost } from "../src/publish.ts";
import { CONTAINER_POLL, prepareContainer, publishContainer } from "../src/publishers/instagram.ts";
import * as repo from "../src/repo.ts";
import { inHours, parseLocalTime, toLocalTime } from "../src/schedule.ts";
import { applySettings, parseSettingsForm } from "../src/settings.ts";
import { carouselCaption, socialCaption, stripEmoji, videoFilter } from "../src/video.ts";
import { mockFetch, telegramRoute, testConfig } from "./helpers.ts";

const ORIGIN = "https://promo.example.workers.dev";

describe("settings", () => {
  const cfg = testConfig({ QUEUE_INTERVAL_MINUTES: "20", POSTING_HOURS: "8-23" });

  it("puts the saved values over the environment's, without touching the original", () => {
    const out = applySettings(cfg, { paused: true, queue_interval: 45, ig_stories: 3, stores_off: ["shopee"] });
    assert.deepEqual([out.control.paused, out.queue.intervalMinutes, out.instagram.perDay.story, out.control.storesOff], [true, 45, 3, ["shopee"]]);
    assert.deepEqual([cfg.control.paused, cfg.queue.intervalMinutes, cfg.instagram.perDay.story, cfg.control.storesOff], [false, 20, 8, []]);
  });
  it("ignores what it can't use", () => {
    const out = applySettings(cfg, { queue_interval: -5, x_daily: "9", paused: "yes", stores_off: ["ebay"], heartbeat: "2026", queue_start: 23, queue_end: 9 });
    assert.deepEqual(out, applySettings(cfg, {}));
  });
  it("reads a form: an unchecked box is off, a closed window is refused", () => {
    const form = (q: string) => parseSettingsForm(cfg, new URLSearchParams(q), ["quiet_on", "queue_start", "queue_end"]);
    assert.deepEqual(form("queue_start=7&queue_end=22"), { values: { quiet_on: false, queue_start: 7, queue_end: 22 } });
    assert.match((form("queue_start=22&queue_end=7") as { error: string }).error, /antes de terminar/);
    assert.match((form("queue_start=7.5&queue_end=22") as { error: string }).error, /número inteiro/);
  });
  it("knows hours that go over midnight, and Brasília's local time", () => {
    const at = parseLocalTime("2026-12-29T02:30")!;
    assert.equal(at.toISOString(), "2026-12-29T05:30:00.000Z");
    assert.equal(toLocalTime(at), "2026-12-29T02:30");
    assert.deepEqual([inHours(at, { startHour: 23, endHour: 7 }), inHours(at, { startHour: 0, endHour: 2 })], [true, false]);
    assert.equal(parseLocalTime("tomorrow"), undefined);
  });
});

describe("image route", () => {
  const url = new URL(`${ORIGIN}/internal/image?model=@cf/black-forest-labs/flux-2-klein-4b`);
  const ask = async (o: { key?: string; url?: URL; type?: string } = {}, ai?: { run: (...a: any[]) => Promise<unknown> }) =>
    handleImageRoute("s3cret", ai as never, new Request(url, { method: "POST", body: "x", headers: { authorization: `Bearer ${o.key ?? (await imageRouteKey("s3cret"))}`, "content-type": o.type ?? "multipart/form-data; boundary=b" } }), o.url ?? url);

  it("runs only image models, only for our jobs", async () => {
    const seen: any[] = [];
    const ai = { run: async (model: string, input: any) => (seen.push([model, input.multipart.contentType]), { image: "abcd" }) };
    assert.deepEqual(await (await ask({}, ai)).json(), { image: "abcd" });
    assert.deepEqual(seen, [["@cf/black-forest-labs/flux-2-klein-4b", "multipart/form-data; boundary=b"]]);
    assert.equal((await ask({ key: "s3cret" }, ai)).status, 404, "the secret itself isn't the key");
    assert.equal((await ask({ url: new URL(`${ORIGIN}/internal/image?model=@cf/meta/llama`) }, ai)).status, 400);
    assert.equal((await ask({ type: "application/json" }, ai)).status, 400);
    assert.equal((await ask({})).status, 503);
    assert.equal(seen.length, 1);
  });
  it("never opens without a secret", async () => {
    const res = await handleImageRoute("", undefined, new Request(url, { method: "POST", headers: { authorization: "Bearer " } }), url);
    assert.equal(res.status, 404);
  });
  it("the jobs try the Worker first, then the API", async () => {
    const photo = { bytes: new Uint8Array([1]), mime: "image/jpeg" };
    const png = Buffer.from([0x89, 1, 2]).toString("base64");
    const both = { worker: { baseUrl: ORIGIN, secret: "s" }, cloudflare: { accountId: "acc", token: "t" } };
    let worker = true;
    const f = mockFetch([
      ["/internal/image", () => (worker ? { image: png } : new Response("{}", { status: 502 }))],
      ["api.cloudflare.com", () => ({ result: { image: png } })],
    ]);
    try {
      assert.equal((await generate(both, "@cf/x", photo, "p")).mime, "image/png");
      assert.equal(f.calls.length, 1);
      worker = false;
      await generate(both, "@cf/x", photo, "p");
      assert.equal(f.to("api.cloudflare.com").length, 1);
      await assert.rejects(generate({ worker: both.worker }, "@cf/x", photo, "p"), /Worker: HTTP 502/);
    } finally {
      f.restore();
    }
  });
});

describe("Instagram's clock", () => {
  const cfg = testConfig({ INSTAGRAM_READY: "1" });
  const noon = new Date("2026-12-29T15:00:00Z");
  it("spreads each format over the day", () => {
    assert.deepEqual(dueKinds(cfg, [], noon), ["reel", "feed", "story"]);
    // 15 hours / 8 stories = one every 112 minutes; the reel is done.
    const today = [{ kind: "story" as const, n: 1, minutes: 100 }, { kind: "feed" as const, n: 0, minutes: 5 }, { kind: "reel" as const, n: 1, minutes: 900 }];
    assert.deepEqual(dueKinds(cfg, today, noon), [], "a failed feed post waits too");
    assert.deepEqual(dueKinds(cfg, [{ ...today[0]!, minutes: 113 }, today[1]!, today[2]!], noon), ["story"]);
  });
  it("adds the carousel at its hour, once", () => {
    const evening = new Date("2026-12-29T22:10:00Z");
    assert.equal(dueKinds(cfg, [], evening)[0], "carousel");
    assert.ok(!dueKinds(cfg, [{ kind: "carousel", n: 0, minutes: 5 }], evening).includes("carousel"));
  });
  it("stays quiet when paused, off, not connected or outside its hours", () => {
    for (const off of [applySettings(cfg, { paused: true }), applySettings(cfg, { ig_on: false }), testConfig()]) assert.deepEqual(dueKinds(off, [], noon), []);
    assert.deepEqual(dueKinds(cfg, [], new Date("2026-12-29T05:00:00Z")), []);
  });
});

describe("Instagram API", () => {
  const waits = { ...CONTAINER_POLL };
  before(() => Object.assign(CONTAINER_POLL, { imageMs: 1, videoMs: 1, maxMs: 200 }));
  after(() => Object.assign(CONTAINER_POLL, waits));

  function api(status = ["IN_PROGRESS", "FINISHED"]) {
    let n = 0;
    let made = 0;
    return mockFetch([
      ["rupload.facebook.com", () => ({ success: true })],
      ["media_publish", () => ({ id: "m1" })],
      ["fields=permalink", () => ({ permalink: "https://www.instagram.com/p/x/" })],
      ["fields=status_code", () => ({ status_code: status[Math.min(n++, status.length - 1)] })],
      ["/77/media", () => ({ id: `c${++made}` })],
    ]);
  }

  it("prepares, waits, then publishes; the token never goes in an address", async () => {
    const f = api();
    try {
      const id = await prepareContainer("TOKEN", "77", { kind: "feed", imageUrl: "https://x/i.jpg", caption: "oi", altText: "SSD" });
      assert.deepEqual(f.calls[0]!.body, { image_url: "https://x/i.jpg", caption: "oi", alt_text: "SSD" });
      assert.equal(f.to("media_publish").length, 0);
      assert.deepEqual(await publishContainer("TOKEN", "77", id), { mediaId: "m1", permalink: "https://www.instagram.com/p/x/" });
      assert.deepEqual(f.to("media_publish")[0]!.body, { creation_id: "c1" });
      assert.ok(f.calls.every((c) => !c.url.includes("TOKEN")));
    } finally {
      f.restore();
    }
  });
  it("uploads a reel's bytes, and builds a carousel from its pictures", async () => {
    const f = api(["FINISHED"]);
    try {
      await prepareContainer("T", "77", { kind: "reel", video: new Uint8Array(10), caption: "c", coverAtMs: 4000 });
      const up = f.to("rupload")[0]!;
      assert.deepEqual([up.headers.authorization, up.headers.offset, up.headers.file_size], ["OAuth T", "0", "10"]);
      f.calls.length = 0;
      await prepareContainer("T", "77", { kind: "carousel", imageUrls: ["https://x/1.jpg", "https://x/2.jpg"], caption: "c" });
      assert.deepEqual(f.calls.filter((c) => c.method === "POST").at(-1)!.body, { media_type: "CAROUSEL", children: "c2,c3", caption: "c" });
    } finally {
      f.restore();
    }
  });
  it("stops on media Instagram refuses", async () => {
    const f = api(["ERROR"]);
    try {
      await assert.rejects(prepareContainer("T", "77", { kind: "story", imageUrl: "https://x/i.jpg" }), /recusou/);
    } finally {
      f.restore();
    }
  });
  it("keeps the token sealed", async () => {
    const sealed = await seal("secret", "IGAA-token");
    assert.ok(!atob(sealed).includes("IGAA"));
    assert.equal(await unseal("secret", sealed), "IGAA-token");
    await assert.rejects(unseal("other", sealed));
  });
});

describe("Instagram pictures and video", () => {
  const spec: SocialSpec = { hook: "Seu setup agradece 🎮", title: "Mouse Gamer sem fio com um nome bem comprido para caber em duas linhas", offer: { marketplace: "shopee", priceCents: 11990, originalPriceCents: 19990, discountPct: 40 } };
  const product = sharp({ create: { width: 500, height: 300, channels: 3, background: "#884422" } }).png().toBuffer();
  const text = { hook: spec.hook, title: "Mouse Gamer G203", marketplace: "shopee", priceCents: 11990, discountPct: 40 };

  it("has the sizes Instagram takes, as JPEG", async () => {
    const image = await product;
    const sizes = await Promise.all(
      [socialArt({ image, look: "card" }, spec, "tall"), socialArt({ image, look: "scene" }, { ...spec, offer: { ...spec.offer, originalPriceCents: null, discountPct: 0 } }, "feed"), carouselCover(4, "29 de dezembro", 40)].map(async (p) => {
        const { format, width, height } = await sharp((await p).bytes).metadata();
        return `${format} ${width}x${height}`;
      }),
    );
    assert.deepEqual(sizes, ["jpeg 1080x1920", "jpeg 1080x1350", "jpeg 1080x1350"]);
  });
  it("keeps every piece inside the picture, the discount only when it's real", async () => {
    const layers = await socialLayers({ image: await product, look: "card" }, spec, "tall");
    for (const l of [layers.hook, layers.product, layers.info, layers.tag!]) {
      assert.ok(l.left >= 0 && l.top >= 0 && l.left + l.width <= 1080 && l.top + l.height <= 1920, JSON.stringify({ ...l, input: 0 }));
    }
    assert.match(videoFilter(layers), /\[4:v\].*\[d\]format=yuv420p\[v\]$/);
    const plainLayers = await socialLayers({ image: await product, look: "card" }, { ...spec, offer: { ...spec.offer, originalPriceCents: null } }, "tall");
    assert.equal(plainLayers.tag, undefined);
    assert.match(videoFilter(plainLayers), /\[c\]format=yuv420p\[v\]$/);
  });
  it("takes our strip off an AI scene", async () => {
    const scene = await sharp({ create: { width: 1024, height: 1024, channels: 3, background: "#ff0000" } }).jpeg().toBuffer();
    const alone = sharp(await sceneOnly(await sceneArt(new Uint8Array(scene))));
    const { width, height } = await alone.metadata();
    assert.equal(width, height);
    const [r, , b] = await alone.extract({ left: 500, top: height! - 6, width: 1, height: 1 }).raw().toBuffer();
    assert.ok(r! > 200 && b! < 60, "still the scene at the bottom edge");
  });
  it("writes honest captions, within the limit", () => {
    assert.equal(stripEmoji("Corre 🏃‍♂️ que acaba 🔥!"), "Corre que acaba !");
    const caption = socialCaption(text, "Logitech");
    assert.match(caption, /R\$\s119,90 \(-40%\) na Shopee/);
    assert.match(caption, /Link na bio/i);
    assert.match(caption, /#publi .*#Logitech/);
    const many = carouselCaption(Array.from({ length: 19 }, () => ({ ...text, title: "Mouse ".repeat(40) })));
    assert.ok(many.length <= 2200);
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

describe("the central, with a database", { skip: !hasDb && "no test database" }, () => {
  const schema = `central_${Date.now().toString(36)}`;
  const url = new URL(DB_URL);
  url.searchParams.set("search_path", schema);
  let db: ReturnType<typeof createNodeDb>;
  const cfg = testConfig({ ADMIN_USER: "david", ADMIN_PASSWORD: "correct horse battery", QUEUE_INTERVAL_MINUTES: "20", POSTING_HOURS: "0-24", INSTAGRAM_READY: "1", GH_DISPATCH_TOKEN: "gh", GH_REPO: "a/b" });
  let net: ReturnType<typeof mockFetch>;
  let n = 0;

  async function post(status: string, o: { discount?: number; image?: string | null; at?: string } = {}): Promise<number> {
    const [product] = await db.query<{ id: number }>(
      `INSERT INTO products (marketplace, external_id, title, product_url, image_url) VALUES ('kabum', $1, $2, 'https://k', $3) RETURNING id`,
      [`p${++n}`, `Produto <b>${n}</b>`, o.image === undefined ? "https://cdn/x.jpg" : o.image],
    );
    const [row] = await db.query<{ id: number }>(
      `INSERT INTO posts (product_id, ref, status, price_cents, original_price_cents, discount_pct, affiliate_url, caption, caption_short, price_from_admin, scheduled_at, published_at)
       VALUES ($1, $2, $3, 10000, 20000, $4, 'https://a', 'c', 'c', true, $5::timestamptz, $6::timestamptz) RETURNING id`,
      [product!.id, `r${n}`, status, o.discount ?? 50, status === "queued" ? (o.at ?? new Date().toISOString()) : null, status === "published" ? (o.at ?? new Date().toISOString()) : null],
    );
    return row!.id;
  }
  const statusOf = async (id: number) => (await repo.getPost(db, id))!.status;
  const work: Promise<unknown>[] = [];
  const handler = createHandler(() => ({ cfg, db }));
  const send = async (path: string, form: Record<string, string>, headers: Record<string, string> = {}) =>
    handler.fetch(
      new Request(`${ORIGIN}${path}`, { method: "POST", body: new URLSearchParams(form).toString(), headers: { origin: ORIGIN, cookie: `das_admin=${await createSession(cfg.admin!)}`, ...headers } }),
      {},
      { waitUntil: (p) => void work.push(p) },
    );
  const flash = (res: Response) => decodeURIComponent(res.headers.get("set-cookie")!.match(/das_flash=([^;]*)/)![1]!);

  before(async () => {
    const root = createNodeDb(DB_URL);
    await root.query(`CREATE SCHEMA ${schema}`);
    await root.close();
    await migrate(url.href, () => {});
    db = createNodeDb(url.href);
  });
  beforeEach(async () => {
    net?.restore();
    net = mockFetch([["api.telegram.org", telegramRoute()], ["api.github.com", () => new Response(null, { status: 204 })]]);
    await db.query(`UPDATE posts SET status = 'declined', scheduled_at = NULL`);
    await db.query(`UPDATE settings SET value = 'false' WHERE key = 'paused'`);
  });
  after(async () => {
    net?.restore();
    await db?.close();
  });

  it("paused: approved posts wait, and only the admin's button sends one", async () => {
    const paused = applySettings(cfg, { paused: true });
    const id = await post("pending");
    await approvePost(paused, db, id);
    assert.equal(await statusOf(id), "queued");
    await db.query(`UPDATE posts SET scheduled_at = now() - interval '1 hour' WHERE id = $1`, [id]);
    assert.equal(await publishDue(paused, db), 0);
    await publishNext(paused, db);
    assert.equal(await statusOf(id), "published");
    assert.equal(await publishNext(paused, db), "A fila está vazia.");
  });

  it("a time the admin picks doesn't push the automatic queue", async () => {
    const id = await post("queued");
    const at = parseLocalTime(toLocalTime(new Date(Date.now() + 5 * 86_400_000)))!;
    assert.match(await reschedulePost(cfg, db, id, at), /agendado para/);
    assert.equal(new Date((await repo.getPost(db, id))!.scheduled_at!).getTime(), at.getTime());
    assert.ok(((await repo.queueTail(db))?.getTime() ?? 0) < Date.now() + 60_000);
    assert.match(await reschedulePost(cfg, db, id, new Date(Date.now() - 3_600_000)), /já passou/);
  });

  it("sends Telegram posts without a sound only in the quiet hours", async () => {
    for (const on of [true, false]) {
      await post("queued");
      await publishNext(applySettings(cfg, { quiet_on: on, quiet_start: 0, quiet_end: 24 }), db);
      const sent = net.to("sendPhoto").filter((c) => String(c.body.chat_id) === "-1001").at(-1)!;
      assert.equal(sent.body.disable_notification, on ? true : undefined);
    }
  });

  it("only signed-in, same-origin forms do anything", async () => {
    const id = await post("queued");
    assert.equal((await send("/admin/acao", { do: "now", id: String(id) }, { cookie: "" })).headers.get("location"), "/admin/login");
    assert.equal((await send("/admin/acao", { do: "now", id: String(id) }, { origin: "https://evil.example" })).status, 403);
    assert.equal((await send("/admin/ofertas", {})).status, 405);
    assert.equal((await send("/admin/criar", { do: "links", text: "x".repeat(40_000) })).status, 413);
    assert.equal(await statusOf(id), "queued");
    assert.equal(net.calls.length, 0);
  });

  it("buttons act, go back to their page and say what happened once", async () => {
    const id = await post("queued");
    let res = await send("/admin/acao", { do: "now", id: String(id) }, { referer: `${ORIGIN}/admin` });
    assert.deepEqual([res.status, res.headers.get("location"), flash(res)], [303, "/admin", "Publicado!"]);
    assert.equal(await statusOf(id), "published");
    assert.equal(flash(await send("/admin/acao", { do: "now", id: String(id) })), "Esse post não está na fila.");
    res = await send("/admin/acao", { do: "pause" }, { referer: "https://evil.example/admin/ofertas" });
    assert.equal(res.headers.get("location"), "/admin/ofertas", "only the path of a referrer counts");
    assert.equal((await repo.readSettings(db)).paused, true);
    assert.equal(flash(await send("/admin/acao", { do: "drop everything", id: "1" })), "Ação desconhecida.");
    assert.equal(flash(await send("/admin/acao", { do: "now", id: "1 OR 1=1" })), "Diga o número da oferta.");
  });

  it("saves a form of Ajustes, or says why not", async () => {
    const form = { grupo: "x", x_on: "on", x_daily: "5", x_gap: "60", x_start: "9", x_end: "21" };
    assert.equal(flash(await send("/admin/ajustes", form)), "Ajustes salvos.");
    assert.deepEqual([(await repo.readSettings(db)).x_daily, (await repo.readSettings(db)).x_on], [5, true]);
    assert.match(flash(await send("/admin/ajustes", { ...form, x_daily: "900" })), /^Não salvei/);
    assert.equal((await repo.readSettings(db)).x_daily, 5);
  });

  it("the links box doesn't run bot commands", async () => {
    assert.match(flash(await send("/admin/criar", { do: "links", text: "/buscar https://x" })), /Cole pelo menos um link/);
    assert.equal(net.calls.length, 0);
  });

  it("shows the four screens, escaped, with the message only once", async () => {
    await post("queued");
    await post("pending");
    const id = await post("published");
    await db.query(`INSERT INTO publications (post_id, channel, target, status, error) VALUES ($1, 'whatsapp', 'g', 'failed', 'off <script>')`, [id]);
    const cookie = `das_admin=${await createSession(cfg.admin!)}; das_flash=${encodeURIComponent("<i>oi</i>")}`;
    const expected: Record<string, string[]> = {
      "/admin": ["Na fila", "Esperando a sua aprovação", "Redes hoje", "Lojas", "Últimas publicadas", "off &lt;script&gt;", "&lt;i&gt;oi&lt;/i&gt;", "Robô sem resposta"],
      "/admin/criar": ["Ofertas por link", "Cupom", "Link de convite"],
      "/admin/resultados": ["Cliques por dia", "Orçamentos do mês"],
      "/admin/ajustes": ["Postagem", "Instagram", "WhatsApp"],
    };
    for (const [path, words] of Object.entries(expected)) {
      const res = await handler.fetch(new Request(`${ORIGIN}${path}`, { headers: { cookie } }), {}, { waitUntil: () => {} });
      const html = await res.text();
      assert.equal(res.status, 200, path);
      assert.match(res.headers.get("set-cookie")!, /das_flash=;.*Max-Age=0/);
      for (const w of words) assert.ok(html.includes(w), `${path}: ${w}`);
      assert.doesNotMatch(html, /<b>\d+<\/b><\/p>|NaN|undefined| style="/, path);
    }
  });

  it("the clock starts one Instagram post at a time, never the same deal twice", async () => {
    const noon = new Date("2026-12-29T15:00:00Z");
    await db.query(`UPDATE posts SET published_at = now() - interval '3 days' WHERE published_at IS NOT NULL`);
    const best = await post("published", { discount: 70 });
    const other = await post("published", { discount: 30 });
    await post("published", { discount: 90, image: null });
    assert.equal(await instagramTick(cfg, db, noon), "reel");
    assert.deepEqual((await repo.latestInstagram(db, 1))[0]!.post_ids, [best]);
    assert.match(JSON.stringify(net.to("api.github.com").at(-1)!.body), /"ref".*"id":"\d+"/);
    assert.equal(await instagramTick(cfg, db, noon), "feed");
    assert.equal(await instagramTick(cfg, db, noon), "story");
    assert.equal(await instagramTick(cfg, db, noon), undefined);
    assert.match(await requestInstagram(cfg, db, "story", best), /já foi/);
    assert.match(await requestInstagram(cfg, db, "story", other), /a caminho/);
  });

  it("serves a picture to Instagram only while its post is going out", async () => {
    const id = (await repo.latestInstagram(db, 1))[0]!.id;
    await repo.setInstagramFiles(db, id, ["file-id"]);
    net.restore();
    net = mockFetch([["/getFile", () => ({ ok: true, result: { file_path: "d/1.jpg" } })], ["/file/bot", () => new Response("jpeg")]]);
    const get = () => handler.fetch(new Request(`${ORIGIN}/ig/${id}-0.jpg?v=1`), {}, { waitUntil: () => {} });
    assert.equal((await get()).status, 404);
    await repo.transitionInstagram(db, id, "queued", "running");
    const res = await get();
    assert.deepEqual([res.status, res.headers.get("content-type"), await res.text()], [200, "image/jpeg", "jpeg"]);
    await repo.transitionInstagram(db, id, "running", "published");
    assert.equal((await get()).status, 404);
  });

  it("renews the token once a week, and a new secret wins", async () => {
    let made = 0;
    net.restore();
    net = mockFetch([
      ["refresh_access_token", () => ({ access_token: `renewed-${++made}`, expires_in: 5_184_000 })],
      ["/me?", () => ({ data: [{ user_id: "77", username: "dev" }] })],
    ]);
    const withToken = (token: string) => testConfig({ INSTAGRAM_ACCESS_TOKEN: token });
    const t0 = Date.parse("2026-12-29T12:00:00Z");
    assert.deepEqual(await instagramAccess(withToken("one"), db, t0), { token: "renewed-1", account: { id: "77", username: "dev" } });
    assert.equal((await instagramAccess(withToken("one"), db, t0 + 86_400_000)).token, "renewed-1");
    assert.equal((await instagramAccess(withToken("one"), db, t0 + 8 * 86_400_000)).token, "renewed-2");
    assert.ok(net.to("refresh").at(-1)!.url.includes("renewed-1"), "renews the renewed one");
    assert.equal((await instagramAccess(withToken("two"), db, t0 + 8 * 86_400_000)).token, "renewed-3");
    assert.doesNotMatch(JSON.stringify(await repo.readSettings(db)), /renewed-\d|"one"|"two"/);
  });

  it("sends the day's summary once, from its hour on", async () => {
    assert.equal(await summaryTick(cfg, db, new Date("2026-12-30T00:59:00Z")), false);
    const late = new Date("2026-12-30T01:37:00Z"); // 22:37 of the 29th
    assert.deepEqual([await summaryTick(cfg, db, late), await summaryTick(cfg, db, late)], [true, false]);
    assert.match(net.to("sendMessage")[0]!.body.text, /Resumo do dia/);
  });

  it("the queue's cron leaves a sign of life", async () => {
    const jobs: Promise<unknown>[] = [];
    await handler.scheduled({ cron: QUEUE_CRON }, {}, { waitUntil: (p) => void jobs.push(p) });
    await Promise.all(jobs);
    assert.ok((await repo.todayNumbers(db)).heartbeat_age! < 60);
  });
});
