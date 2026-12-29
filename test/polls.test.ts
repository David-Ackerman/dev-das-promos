/**
 * Weekly polls (src/polls.ts): one for the groups, one for X, each on its own schedule.
 * Runs on a scripted in-memory database, so it needs no Postgres.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { handleUpdate } from "../src/bot.ts";
import { planXPost } from "../src/channels/x.ts";
import { categoryOf } from "../src/categories.ts";
import { parsePollAt } from "../src/config.ts";
import { closePoll, pickOptions, pollDue, pollTick, proposePoll, rankCategories, sendPoll, tally } from "../src/polls.ts";
import { oauthHeader } from "../src/publishers/x.ts";
import { nudgeTopics } from "../src/quality.ts";
import type { XUsage } from "../src/repo.ts";
import type { PostRow } from "../src/types.ts";
import { mockFetch, testConfig } from "./helpers.ts";

const X_KEYS = { X_MODE: "thread", X_API_KEY: "a", X_API_SECRET: "b", X_ACCESS_TOKEN: "c", X_ACCESS_TOKEN_SECRET: "d" };

/** Wednesday 19:37 in Brasília: when the hourly cron meets POLL_GROUPS_AT=WED 19. */
const WED_19 = new Date("2026-12-16T22:37:00Z");

/** What Postgres answers for these deals: one row per category. */
const categoryRows = (deals: { title: string; clicks: number }[]) =>
  deals.map((d) => ({ slug: categoryOf(d.title)?.slug ?? "", marketplace: "shopee", clicks: d.clicks, posts: 1 }));

/** The poll tables in memory, plus the clicks and X spending the code reads. */
function pollDb(opts: { clicks?: { title: string; clicks: number }[]; xSpentToday?: number; stuck?: number[] } = {}) {
  type Poll = Record<string, any>;
  const polls: Poll[] = [];
  const messages: { poll_id: number; channel: string; target: string; external_id: string | null; votes?: number[] }[] = [];
  const xUsage: { kind: string; cost: number }[] = [];
  const db = {
    async query(sql: string, p: any[] = []) {
      const s = sql.replace(/\s+/g, " ").trim();
      if (s.startsWith("WITH recent AS")) return categoryRows(opts.clicks ?? []);
      if (s.startsWith("UPDATE polls SET status = 'expired'")) {
        for (const x of polls) if (x.audience === p[0] && x.status === "pending") x.status = "expired";
        return [];
      }
      if (s.startsWith("INSERT INTO polls")) {
        const id = polls.length + 1;
        polls.push({ id, audience: p[0], question: p[1], options: JSON.parse(p[2]), hours: p[3], status: "pending", preview_chat_id: null, preview_message_id: null, votes: null, winner: null, close_attempts: 0 });
        return [{ id }];
      }
      if (s.startsWith("SELECT id, audience")) return polls.filter((x) => x.id === p[0]).map((x) => ({ ...x }));
      if (s.startsWith("UPDATE polls SET preview_chat_id")) {
        Object.assign(polls[p[0] - 1]!, { preview_chat_id: p[1], preview_message_id: String(p[2]) });
        return [];
      }
      if (s.startsWith("UPDATE polls SET status = $3")) {
        const x = polls[p[0] - 1];
        if (!x || x.status !== p[1]) return [];
        x.status = p[2];
        return [{ id: x.id }];
      }
      if (s.startsWith("INSERT INTO poll_messages")) {
        messages.push({ poll_id: p[0], channel: p[1], target: p[2], external_id: p[3] });
        return [];
      }
      if (s.startsWith("SELECT channel, target, external_id FROM poll_messages")) return messages.filter((m) => m.poll_id === p[0]);
      if (s.startsWith("UPDATE poll_messages SET votes")) {
        messages.find((m) => m.poll_id === p[0] && m.channel === p[1] && m.target === p[2])!.votes = JSON.parse(p[3]);
        return [];
      }
      if (s.startsWith("UPDATE polls SET votes")) {
        Object.assign(polls[p[0] - 1]!, { votes: JSON.parse(p[1]), winner: p[2] });
        return [];
      }
      if (s.startsWith("UPDATE polls SET status = 'applied'")) {
        const x = polls[p[0] - 1];
        if (!x || x.status !== "closed" || !x.winner) return [];
        x.status = "applied";
        return [{ id: x.id }];
      }
      if (s.startsWith("SELECT winner FROM polls")) return polls.filter((x) => x.audience === p[0] && x.status === "applied").map((x) => ({ winner: x.winner }));
      if (s.startsWith("SELECT 1 FROM polls")) return polls.filter((x) => x.audience === p[0] && x.preview_message_id).slice(0, 1);
      if (s.startsWith("SELECT id, status FROM polls")) return polls.filter((x) => opts.stuck?.includes(x.id) && ["sending", "closing"].includes(x.status)).map((x) => ({ id: x.id, status: x.status }));
      if (s.startsWith("UPDATE polls SET status = 'open'")) {
        const x = polls[p[0] - 1];
        if (!x || x.status !== "closing") return [];
        x.status = "open";
        x.close_attempts += 1;
        return [{ id: x.id }];
      }
      if (s.startsWith("SELECT id FROM polls WHERE status = 'open'")) return polls.filter((x) => x.status === "open").map((x) => ({ id: x.id }));
      if (s.includes("FROM x_usage")) {
        if (s.includes("GROUP BY pr.marketplace")) return [];
        return [{ posts_today: 0, spent_today: String(opts.xSpentToday ?? 0), spent_month: String(opts.xSpentToday ?? 0), posts_month: 0, replies_month: 0 }];
      }
      if (s.startsWith("INSERT INTO x_usage")) {
        xUsage.push({ kind: p[1], cost: p[2] });
        return [];
      }
      throw new Error(`pollDb: unexpected SQL ${s.slice(0, 80)}`);
    },
  };
  return { db: db as never, polls, messages, xUsage };
}

const CLICKS = [
  { title: "SSD Kingston NV2 1TB", clicks: 40 },
  { title: "SSD Crucial P3 500GB", clicks: 25 },
  { title: "Monitor Gamer LG 27", clicks: 30 },
  { title: "Teclado Mecânico Redragon", clicks: 20 },
  { title: "Mouse Logitech G203", clicks: 4 },
  { title: "Fone JBL Tune 520BT", clicks: 10 },
  { title: "Controle DualSense PS5", clicks: 3 },
  { title: "Kindle 11ª geração", clicks: 1 },
  { title: "Cadeira Gamer ThunderX3", clicks: 0 },
  { title: "Notebook Asus Vivobook", clicks: 0 },
  { title: "LEGO Star Wars", clicks: 0 },
  { title: "Perfume Malbec", clicks: 99 },
];

describe("weekly polls: settings", () => {
  it("reads each poll's time from its own variable, in English or Portuguese, and turns it off", () => {
    assert.deepEqual(parsePollAt("POLL_X_AT", "WED 19", ""), { day: 3, hour: 19 });
    assert.deepEqual(parsePollAt("POLL_X_AT", "qua 19h", ""), { day: 3, hour: 19 });
    assert.deepEqual(parsePollAt("POLL_X_AT", "Sábado 9", ""), { day: 6, hour: 9 });
    assert.deepEqual(parsePollAt("POLL_X_AT", "", "THU 12"), { day: 4, hour: 12 }, "empty = the default");
    assert.equal(parsePollAt("POLL_X_AT", "off", "THU 12"), undefined);
    assert.throws(() => parsePollAt("POLL_X_AT", "quarta-feira", ""), /POLL_X_AT must look like/);
    assert.throws(() => parsePollAt("POLL_X_AT", "WED 25", ""), /POLL_X_AT/);
    const cfg = testConfig({ POLL_GROUPS_AT: "sex 20", POLL_GROUPS_HOURS: "500", POLL_X_AT: "off" });
    assert.deepEqual(cfg.polls.groups, { at: { day: 5, hour: 20 }, hours: 168 });
    assert.equal(cfg.polls.x.at, undefined);
    assert.deepEqual(testConfig().polls, { groups: { at: { day: 3, hour: 19 }, hours: 48 }, x: { at: { day: 4, hour: 12 }, hours: 24 }, winnerDays: 7 });
  });

  it("is due only at its own day and hour in Brasília", () => {
    const cfg = testConfig();
    assert.equal(pollDue(cfg, "groups", WED_19), true);
    assert.equal(pollDue(cfg, "x", WED_19), false);
    assert.equal(pollDue(cfg, "x", new Date("2026-12-17T15:37:00Z")), true, "Thursday 12:37 Brasília");
    assert.equal(pollDue(cfg, "groups", new Date("2026-12-16T21:37:00Z")), false, "18:37");
  });
});

describe("weekly polls: options and result", () => {
  it("offers the 3 most clicked categories plus the one that showed up least", () => {
    const scores = rankCategories(categoryRows(CLICKS));
    assert.deepEqual(scores.find((s) => s.slug === "ssd"), { slug: "ssd", clicks: 65, posts: 2 });
    assert.equal(scores.reduce((n, s) => n + s.clicks, 0), 133, "a perfume fits no category and is left out");
    assert.deepEqual(pickOptions(scores).map((o) => o.label), ["💾 SSD e armazenamento", "🖥️ Monitores", "🖱️ Periféricos", "🔧 Hardware de PC"]);
    for (const o of pickOptions(scores)) assert.ok([...o.label].length <= 25, `${o.label} fits X's 25 characters`);
  });

  it("adds up the places that counted; ties go to the option listed first; no votes, no winner", () => {
    const options = [{ slug: "ssd", label: "a" }, { slug: "monitores", label: "b" }];
    assert.deepEqual(tally(options, [[3, 5], [4, 1]]), { votes: [7, 6], winner: options[0] });
    assert.equal(tally(options, [[2, 2]]).winner, options[0]);
    assert.equal(tally(options, [[0, 0]]).winner, undefined);
    assert.equal(tally(options, []).winner, undefined);
  });
});

describe("weekly polls: what a winner changes", () => {
  it("groups: each run's searches include a topic of the voted category", () => {
    const pool = ["teclado mecânico", "ssd", "hd externo", "monitor gamer", "kindle"];
    const now = Date.UTC(2026, 11, 16, 9);
    const nudged = nudgeTopics(["teclado mecânico", "kindle"], pool, "ssd", now);
    assert.equal(nudged[0], "teclado mecânico");
    assert.ok(["ssd", "hd externo"].includes(nudged[1]!), nudged[1]);
    assert.notEqual(nudgeTopics(["kindle"], pool, "ssd", now, 1)[0], nudgeTopics(["kindle"], pool, "ssd", now, 0)[0], "each store gets a different one");
    assert.deepEqual(nudgeTopics(["ssd", "kindle"], pool, "ssd", now), ["ssd", "kindle"], "already there: unchanged");
    assert.deepEqual(nudgeTopics(["kindle"], ["kindle"], "hardware", now), ["placa de video"], "no topic of it in the pool: its own word");
    assert.deepEqual(nudgeTopics(["kindle"], pool, undefined, now), ["kindle"]);
  });

  it("X (soft): the voted category always qualifies, but no slot is held and limits stay", () => {
    const cfg = testConfig(X_KEYS);
    const usage = (over: Partial<XUsage> = {}): XUsage => ({ postsToday: 1, byStoreToday: { shopee: 1 }, spentTodayUsd: 0, spentMonthUsd: 0, postsMonth: 0, repliesMonth: 0, ...over });
    const ssd = { marketplace: "shopee", title: "SSD Kingston NV2 1TB" } as PostRow;
    const now = new Date("2026-12-16T15:00:00Z");
    assert.equal(planXPost(cfg, ssd, usage(), now).post, false, "second Shopee deal of the day, not niche");
    assert.equal(planXPost(cfg, ssd, usage(), now, "ssd").post, true, "the X poll picked SSD");
    assert.equal(planXPost(cfg, { ...ssd, title: "Fone JBL" } as PostRow, usage(), now, "ssd").post, false, "other categories as before");
    assert.match(planXPost(cfg, ssd, usage({ postsToday: 3 }), now, "ssd").reason!, /limite de 3/);
    assert.match(planXPost(cfg, ssd, usage({ spentMonthUsd: 9.99 }), now, "ssd").reason!, /orçamento/);
  });
});

describe("weekly polls: the groups' poll from preview to winner", () => {
  const cfg = testConfig({ WHATSAPP_MODE: "evolution", WHATSAPP_GROUP_IDS: "123@g.us", EVOLUTION_API_URL: "https://evo.test", EVOLUTION_API_KEY: "e", EVOLUTION_INSTANCE: "promos" });

  it("proposes at its time, sends on ✅ to every group, closes when due and applies the winner on ✅", async () => {
    let stopped = 0;
    const f = mockFetch([
      ["sendPoll/promos", () => ({ key: { id: "wa-1" } })],
      ["stopPoll", () => ({ ok: true, result: { options: [{ voter_count: 9 - 4 * stopped++ }, { voter_count: 3 }, { voter_count: 1 }, { voter_count: 0 }] } })],
      ["api.telegram.org", () => ({ ok: true, result: { message_id: 70 } })],
    ]);
    const { db, polls, messages } = pollDb({ clicks: CLICKS });
    try {
      await pollTick(cfg, db, new Date("2026-12-16T21:37:00Z"));
      assert.equal(polls.length, 0, "not at 18h");
      await pollTick(cfg, db, WED_19);
      await pollTick(cfg, db, WED_19);
      assert.equal(polls.length, 1, "a second tick in the same hour proposes nothing");
      const preview = f.to("sendMessage").at(-1)!.body;
      assert.match(preview.text, /Enquete #1 · grupos/);
      assert.match(preview.text, /1\. 💾 SSD e armazenamento/);
      assert.match(preview.text, /Vai para: Telegram \(2\), WhatsApp · fica aberta 48 h/);
      assert.deepEqual(preview.reply_markup.inline_keyboard[0].map((b: { callback_data: string }) => b.callback_data), ["p:1", "pd:1"]);
      assert.equal(f.to("sendPoll").filter((c) => c.url.includes("api.telegram.org")).length, 0, "nothing goes out before ✅");

      const admin = Number(cfg.telegram.adminChatId);
      await handleUpdate(cfg, db, { update_id: 1, callback_query: { id: "c", from: { id: admin } as never, data: "p:1" } });
      await handleUpdate(cfg, db, { update_id: 2, callback_query: { id: "c", from: { id: admin } as never, data: "p:1" } });
      const tgPolls = f.to("sendPoll").filter((c) => c.url.includes("api.telegram.org"));
      assert.deepEqual(tgPolls.map((c) => c.body.chat_id), ["-1001", "-1002"], "once per group, a double tap sends nothing more");
      assert.equal(tgPolls[0]!.body.is_anonymous, true);
      assert.deepEqual(tgPolls[0]!.body.options[0], { text: "💾 SSD e armazenamento" });
      const wa = f.to("evo.test/message/sendPoll/promos")[0]!.body;
      assert.deepEqual([wa.number, wa.selectableCount, wa.values.length], ["123@g.us", 1, 4]);
      assert.equal(polls[0]!.status, "open");
      assert.deepEqual(messages.map((m) => `${m.channel}:${m.target}:${m.external_id}`), ["telegram:-1001:70", "telegram:-1002:70", "whatsapp:123@g.us:wa-1"]);

      await closePoll(cfg, db, 1);
      assert.equal(f.to("stopPoll").length, 2, "Telegram counts; WhatsApp can't");
      assert.deepEqual(polls[0]!.votes, [14, 6, 2, 0]);
      assert.equal(polls[0]!.winner, "ssd");
      const result = f.to("sendMessage").at(-1)!.body;
      assert.match(result.text, /Resultado da enquete #1 · grupos<\/b> \(22 votos\)/);
      assert.match(result.text, /🏆 💾 SSD e armazenamento: 14 \(64%\)/);
      assert.match(result.text, /o WhatsApp não devolve os votos/);
      assert.match(result.text, /cada busca inclui um tema de SSD e armazenamento/);
      assert.equal(result.reply_markup.inline_keyboard[0][0].callback_data, "pa:1");

      await handleUpdate(cfg, db, { update_id: 3, callback_query: { id: "c", from: { id: admin } as never, data: "pa:1", message: { message_id: 71, chat: { id: admin, type: "private" } } } });
      assert.equal(polls[0]!.status, "applied");
      assert.match(f.to("answerCallbackQuery").at(-1)!.body.text, /Aplicado: por 7 dias/);
      assert.deepEqual(f.to("editMessageReplyMarkup").at(-1)!.body.reply_markup, { inline_keyboard: [] });
    } finally {
      f.restore();
    }
  });

  it("❌ discards it, and a poll nobody voted in changes nothing", async () => {
    const f = mockFetch([
      ["stopPoll", () => ({ ok: true, result: { options: [{ voter_count: 0 }, { voter_count: 0 }, { voter_count: 0 }, { voter_count: 0 }] } })],
      ["api.telegram.org", () => ({ ok: true, result: { message_id: 80 } })],
    ]);
    const { db, polls } = pollDb({ clicks: CLICKS });
    const tgOnly = testConfig();
    try {
      await proposePoll(tgOnly, db, "groups");
      await handleUpdate(tgOnly, db, { update_id: 1, callback_query: { id: "c", from: { id: 111 } as never, data: "pd:1" } });
      assert.equal(polls[0]!.status, "declined");
      await handleUpdate(tgOnly, db, { update_id: 2, callback_query: { id: "c", from: { id: 111 } as never, data: "p:1" } });
      assert.equal(f.to("sendPoll").length, 0, "a declined poll can't be sent");

      await proposePoll(tgOnly, db, "groups");
      await sendPoll(tgOnly, db, 2);
      await closePoll(tgOnly, db, 2);
      assert.equal(polls[1]!.winner, null);
      assert.match(f.to("sendMessage").at(-1)!.body.text, /Ninguém votou: nada muda/);
      assert.deepEqual(f.to("sendMessage").at(-1)!.body.reply_markup, undefined);
    } finally {
      f.restore();
    }
  });
});

describe("weekly polls: X's own poll", () => {
  it("only in X's API modes", async () => {
    const f = mockFetch([["api.telegram.org", () => ({ ok: true, result: { message_id: 1 } })]]);
    try {
      assert.match(await proposePoll(testConfig({ X_MODE: "share" }), pollDb().db, "x"), /só com X_MODE link, no-link ou thread/);
    } finally {
      f.restore();
    }
  });

  it("posts a poll tweet with X's clicks, inside the budget, and reads the votes once it closes", async () => {
    const cfg = testConfig(X_KEYS);
    const f = mockFetch([
      ["api.x.com/2/tweets/555", () => ({ data: { id: "555" }, includes: { polls: [{ voting_status: "closed", options: [{ position: 2, votes: 30 }, { position: 1, votes: 12 }, { position: 4, votes: 1 }, { position: 3, votes: 0 }] }] } })],
      ["api.x.com/2/tweets", () => ({ data: { id: "555" } })],
      ["api.telegram.org", () => ({ ok: true, result: { message_id: 90 } })],
    ]);
    const { db, polls, xUsage } = pollDb({ clicks: CLICKS });
    try {
      assert.match(await proposePoll(cfg, db, "x"), /Enquete #1 \(X\)/);
      assert.match(f.to("sendMessage").at(-1)!.body.text, /Vai para: X · fica aberta 24 h/);
      await sendPoll(cfg, db, 1);
      const tweet = f.calls.find((c) => c.url === "https://api.x.com/2/tweets")!.body;
      assert.match(tweet.text, /^Pra eu caçar essa semana: o que vocês querem ver mais no feed\? \(semana de \d\d\/\d\d\)$/, "dated: X refuses repeated text");
      assert.deepEqual(tweet.poll, { options: ["💾 SSD e armazenamento", "🖥️ Monitores", "🖱️ Periféricos", "🔧 Hardware de PC"], duration_minutes: 1440 });
      assert.equal(f.to("sendPoll").length, 0, "the groups don't get X's poll");

      await closePoll(cfg, db, 1);
      const read = f.to("api.x.com/2/tweets/555")[0]!;
      assert.equal(read.method, "GET");
      assert.match(read.url, /expansions=attachments\.poll_ids&poll\.fields=options%2Cvoting_status$/);
      assert.deepEqual(polls[0]!.votes, [12, 30, 0, 1], "in option order (X numbers them from 1)");
      assert.equal(polls[0]!.winner, "monitores");
      assert.match(f.to("sendMessage").at(-1)!.body.text, /ofertas de Monitores da Shopee também entram nas vagas extras do X/);
      assert.deepEqual(xUsage, [{ kind: "poll", cost: 0.015 }, { kind: "read", cost: 0.005 }]);
    } finally {
      f.restore();
    }
  });

  it("a count that fails is tried again on the next ticks, then the result goes out with what was counted", async () => {
    const cfg = testConfig(X_KEYS);
    let reads = 0;
    const f = mockFetch([
      ["api.x.com/2/tweets/555", () => (++reads < 3 ? new Response('{"title":"Too Many Requests"}', { status: 429 }) : { includes: { polls: [{ voting_status: "closed", options: [{ position: 1, votes: 2 }, { position: 2, votes: 0 }, { position: 3, votes: 0 }, { position: 4, votes: 0 }] }] } })],
      ["api.x.com/2/tweets", () => ({ data: { id: "555" } })],
      ["api.telegram.org", () => ({ ok: true, result: { message_id: 90 } })],
    ]);
    const { db, polls } = pollDb({ clicks: CLICKS });
    try {
      await proposePoll(cfg, db, "x");
      await sendPoll(cfg, db, 1);
      await closePoll(cfg, db, 1);
      assert.deepEqual([polls[0]!.status, polls[0]!.close_attempts], ["open", 1], "not 'nobody voted' after one 429");
      await closePoll(cfg, db, 1);
      await closePoll(cfg, db, 1);
      assert.equal(polls[0]!.status, "closed");
      assert.equal(polls[0]!.winner, "ssd");
    } finally {
      f.restore();
    }
  });

  it("picks up a poll the Worker left halfway", async () => {
    const f = mockFetch([["api.telegram.org", () => ({ ok: true, result: { message_id: 1 } })]]);
    const { db, polls } = pollDb({ clicks: CLICKS, stuck: [1, 2] });
    try {
      const cfg = testConfig({ POLL_GROUPS_AT: "off", POLL_X_AT: "off" });
      await proposePoll(cfg, db, "groups");
      await proposePoll(cfg, db, "groups");
      polls[0]!.status = "sending";
      polls[1]!.status = "sending";
      await (db as { query: (s: string, p: unknown[]) => Promise<unknown> }).query("INSERT INTO poll_messages", [2, "telegram", "-1001", "7"]);
      await pollTick(cfg, db, WED_19);
      assert.deepEqual(polls.map((x) => x.status), ["failed", "open"], "nothing went out: failed; something did: open, so it gets closed and counted");
    } finally {
      f.restore();
    }
  });

  it("stays off X when the day's budget is spent", async () => {
    const cfg = testConfig(X_KEYS);
    const f = mockFetch([["api.x.com", () => ({ data: { id: "1" } })], ["api.telegram.org", () => ({ ok: true, result: { message_id: 1 } })]]);
    const { db, polls } = pollDb({ clicks: CLICKS, xSpentToday: 10 });
    try {
      await proposePoll(cfg, db, "x");
      assert.equal(await sendPoll(cfg, db, 1), "Falhou ao enviar 😕");
      assert.equal(f.to("api.x.com").length, 0);
      assert.equal(polls[0]!.status, "failed");
      assert.match(f.to("editMessageText").at(-1)!.body.text, /orçamento do X/);
    } finally {
      f.restore();
    }
  });

  it("signs a GET's query parameters, without putting them in the header", async () => {
    const creds = { apiKey: "a", apiSecret: "b", accessToken: "c", accessTokenSecret: "d" };
    const plain = await oauthHeader("GET", "https://api.x.com/2/tweets/1", creds, "n", "1");
    const signed = await oauthHeader("GET", "https://api.x.com/2/tweets/1", creds, "n", "1", { expansions: "attachments.poll_ids" });
    const sig = (h: string) => h.match(/oauth_signature="([^"]+)"/)![1];
    assert.notEqual(sig(plain), sig(signed));
    assert.doesNotMatch(signed, /expansions/);
  });
});
