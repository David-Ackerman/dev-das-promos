/**
 * Exactly what each channel gets for a deal and a coupon, in every mode, plus the
 * `publications` rows and what a retry skips (test/golden.ts). Runs on an in-memory
 * database, so it needs no Postgres.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { approvePost, flagEndedDeals, publishEverywhere, retryPost } from "../src/publish.ts";
import { roundupWhatsAppUrl, sendRoundup } from "../src/roundup.ts";
import { whatsappShareUrl, xShareText } from "../src/share.ts";
import type { PostRow } from "../src/types.ts";
import { fakeDb } from "./fake-db.ts";
import { golden } from "./golden.ts";
import { mockFetch, testConfig } from "./helpers.ts";

const deal: PostRow = {
  id: 7, product_id: 1, ref: "ref7", status: "publishing", price_cents: 19990, original_price_cents: 29990, discount_pct: 33,
  lowest_seen_cents: null, affiliate_url: "https://s.shopee.com.br/abc", caption: "Música sem fio o dia inteiro",
  caption_short: "Música sem fio", hashtag: "JBL", short_title: "Fone JBL Tune 520BT", ai_model: "m",
  preview_chat_id: "111", preview_message_id: "55", preview_has_photo: true, scheduled_at: null, price_from_admin: true,
  kind: "deal", coupon: null, valid_until: null, marketplace: "shopee", external_id: "1",
  title: "Fone de Ouvido Bluetooth JBL Tune 520BT Preto & Azul", image_url: "https://cdn.store/fone.jpg", product_url: "https://shopee.com.br/p/1",
};
const couponPost: PostRow = {
  ...deal, id: 8, ref: "ref8", kind: "coupon", price_cents: 0, original_price_cents: null, discount_pct: 10, hashtag: null, short_title: null,
  caption: "Cupom fresquinho na KaBuM!", caption_short: "Cupom fresquinho", marketplace: "kabum", title: "Cupom KaBuM! TEC10",
  coupon: { code: "TEC10", pctOff: 10, minCents: 20000, maxCents: 5000, rules: ["Só no app"], validUntil: "2099-01-10T02:59:00Z" },
  valid_until: "2099-01-10T02:59:00Z", image_url: null,
};

const X_KEYS = { X_API_KEY: "a", X_API_SECRET: "b", X_ACCESS_TOKEN: "c", X_ACCESS_TOKEN_SECRET: "d" };
const OFF = { WHATSAPP_MODE: "off", X_MODE: "off" };
const EVOLUTION = { WHATSAPP_MODE: "evolution", WHATSAPP_GROUP_IDS: "123@g.us,456@newsletter", EVOLUTION_API_URL: "https://evo.test", EVOLUTION_API_KEY: "e", EVOLUTION_INSTANCE: "promos" };
const CHANNELS: Record<string, Record<string, string>> = {
  telegram: OFF,
  "whatsapp-share": { ...OFF, TELEGRAM_GROUP_IDS: "", WHATSAPP_MODE: "share" },
  "whatsapp-evolution": { ...OFF, TELEGRAM_GROUP_IDS: "", ...EVOLUTION },
  "whatsapp-zapi": { ...OFF, TELEGRAM_GROUP_IDS: "", WHATSAPP_MODE: "zapi", WHATSAPP_GROUP_IDS: "789", ZAPI_INSTANCE_ID: "i", ZAPI_TOKEN: "t", ZAPI_CLIENT_TOKEN: "ct" },
  "x-share": { ...OFF, TELEGRAM_GROUP_IDS: "", X_MODE: "share" },
  "x-link": { ...OFF, TELEGRAM_GROUP_IDS: "", X_MODE: "link", ...X_KEYS },
  "x-no-link": { ...OFF, TELEGRAM_GROUP_IDS: "", X_MODE: "no-link", ...X_KEYS },
  "x-thread": { ...OFF, TELEGRAM_GROUP_IDS: "", X_MODE: "thread", ...X_KEYS },
};
const EVERYTHING = { ...EVOLUTION, X_MODE: "thread", ...X_KEYS };

/** Every outside call, with ids that count up from 1 so runs compare. `fail` makes matching calls fail. */
function world(fail: (url: string, body: any) => boolean = () => false) {
  let n = 0;
  const guard = (ok: () => unknown, broken: () => unknown) => (c: { url: string; body: any }) => (fail(c.url, c.body) ? broken() : ok());
  const f = mockFetch([
    ["cdn.store", () => new Response(new Uint8Array(3000), { headers: { "content-type": "image/jpeg" } })],
    ["api.telegram.org", guard(() => ({ ok: true, result: { message_id: ++n } }), () => ({ ok: false, description: "chat not found" }))],
    ["api.x.com/2/media", () => ({ data: { id: "media-1" } })],
    ["api.x.com", guard(() => ({ data: { id: `tweet-${++n}` } }), () => new Response('{"detail":"duplicate"}', { status: 403 }))],
    ["evo.test", guard(() => ({ key: { id: `wa-${++n}` } }), () => new Response('{"message":"number not exists"}', { status: 400 }))],
    ["api.z-api.io", () => ({ messageId: `z-${++n}` })],
  ]);
  // X's OAuth header is random; uploads are FormData (shown by field name only).
  const calls = () => f.calls.map((c) => ({ call: `${c.method} ${c.url}`, body: c.body instanceof FormData ? [...c.body.keys()] : c.body }));
  return { calls, restore: f.restore };
}

describe("what each channel gets", () => {
  for (const [name, env] of Object.entries(CHANNELS)) {
    for (const post of [deal, couponPost]) {
      it(`${name}: ${post.kind}`, async () => {
        const w = world();
        const { db, publications, xCalls } = fakeDb([post]);
        try {
          const cfg = testConfig(env);
          const result = await publishEverywhere(cfg, db, post);
          const sent = w.calls();
          // Again, now that everything was delivered: nothing may go out twice.
          const done = new Set(publications.map((p) => `${p.channel}:${p.target}`));
          const before = publications.length;
          const retry = await publishEverywhere(cfg, db, post, done);
          assert.equal(w.calls().length, sent.length, "a retry sends nothing new");
          assert.equal(publications.length, before, "and records nothing new");
          golden(`publish-${name}-${post.kind}`, { calls: sent, publications, xCalls, result, done: [...done], retry });
        } finally {
          w.restore();
        }
      });
    }
  }

  it("with a campaign on and a footer", async () => {
    const w = world();
    const { db } = fakeDb([deal]);
    try {
      const cfg = testConfig({ ...EVERYTHING, CAMPAIGN_TAG: "11.11 A maior liquida", CAMPAIGN_HASHTAG: "1111", CAMPAIGN_UNTIL: "2099-11-11", POST_FOOTER: "#publi · link de afiliado" });
      await publishEverywhere(cfg, db, deal);
      golden("publish-campaign", w.calls());
    } finally {
      w.restore();
    }
  });

  it("the share pages", () => {
    const cfg = testConfig();
    const link = "https://promo.example.workers.dev/go/abc";
    golden("share-pages", [deal, couponPost].map((p) => ({ whatsapp: whatsappShareUrl(cfg, p, link), x: xShareText(cfg, p, link) })));
  });
});

describe("a post through approval, failure and retry", () => {
  it("each destination fails alone, and 🔁 sends only what's missing", async () => {
    const broken = (url: string, body: any) => body?.chat_id === "-1002" || body?.number === "123@g.us" || url.endsWith("/2/tweets");
    const post = { ...deal, status: "pending" };
    const { db, posts, publications, xCalls } = fakeDb([post]);
    const cfg = testConfig(EVERYTHING);
    const first = world(broken);
    let log: unknown;
    try {
      const answer = await approvePost(cfg, db, 7);
      log = { answer, status: posts.get(7)!.status, calls: first.calls(), publications: [...publications] };
    } finally {
      first.restore();
    }
    const second = world();
    try {
      const answer = await retryPost(cfg, db, 7);
      golden("publish-failure-and-retry", { first: log, retry: { answer, status: posts.get(7)!.status, calls: second.calls(), publications, xCalls } });
    } finally {
      second.restore();
    }
  });

  it("X's budget keeps a post off X without failing it", async () => {
    const w = world();
    const { db, publications, links } = fakeDb([deal]);
    try {
      const result = await publishEverywhere(testConfig({ ...CHANNELS["x-thread"], X_DAILY_POSTS: "0" }), db, deal);
      golden("publish-x-budget", { calls: w.calls(), publications, links: [...links], result });
    } finally {
      w.restore();
    }
  });

  it("a failed link reply is told to the admin, but the tweet stays sent", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const w = world((_url, body) => Boolean(body?.reply));
    const { db, publications, xCalls } = fakeDb([deal]);
    try {
      const running = publishEverywhere(testConfig(CHANNELS["x-thread"]), db, deal);
      let finished = false;
      void running.then(() => (finished = true));
      while (!finished) {
        await new Promise((r) => setImmediate(r));
        t.mock.timers.tick(3_000);
      }
      golden("publish-x-reply-failed", { calls: w.calls(), publications, xCalls, result: await running });
    } finally {
      w.restore();
    }
  });
});

describe("after publishing", () => {
  it("ended deals and coupons get a banner in the Telegram groups only", async () => {
    const w = world();
    const expired = { ...couponPost, valid_until: "2020-01-01T00:00:00Z" };
    const { db, posts, ended } = fakeDb([expired]);
    try {
      const cfg = testConfig(EVERYTHING);
      await publishEverywhere(cfg, db, expired);
      posts.get(8)!.status = "published";
      const before = w.calls().length;
      assert.equal(await flagEndedDeals(cfg, db, () => {}), 1);
      assert.equal(await flagEndedDeals(cfg, db, () => {}), 0, "only once");
      golden("ended-coupon", { calls: w.calls().slice(before), ended: [...ended] });
    } finally {
      w.restore();
    }
  });

  for (const [name, env] of Object.entries({ share: {}, evolution: EVERYTHING, "telegram-only": OFF })) {
    it(`weekly Top 10 (${name})`, async () => {
      const w = world((_url, body) => name === "share" && body?.chat_id === "-1002");
      const { db } = fakeDb([deal, { ...deal, id: 9, short_title: null, discount_pct: 0 }], { roundup: [7, 9] });
      try {
        const cfg = testConfig(env);
        const answer = await sendRoundup(cfg, db, 1);
        assert.equal(await sendRoundup(cfg, db, 1), "Esse resumo já foi processado.");
        golden(`roundup-${name}`, { answer, calls: w.calls(), whatsappUrl: await roundupWhatsAppUrl(cfg, db, 1) });
      } finally {
        w.restore();
      }
    });
  }
});
