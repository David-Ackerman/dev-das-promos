/**
 * The admin's own photo as the post's picture: for store pages that block reading
 * (Amazon from Cloudflare), the only way such a post gets one. Runs on a scripted
 * in-memory database, so it needs no Postgres.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { handleUpdate, largestPhoto } from "../src/bot.ts";
import { askText, isStoreAsk, submissionFromReply } from "../src/manual.ts";
import { ADMIN_PHOTO_NOTE, pendingKeyboard, previewHtml } from "../src/preview.ts";
import type { PostRow } from "../src/types.ts";
import { mockFetch, testConfig } from "./helpers.ts";

const cfg = testConfig({ AMAZON_PARTNER_TAG: "meu-20", IMAGE_MODEL: "cf/flux" });
const ADMIN = 111;
const LINK = "https://link.amazon/B0photo01";
const PHOTO = [
  { file_id: "small", width: 90, height: 90 },
  { file_id: "big", width: 1280, height: 1280 },
  { file_id: "mid", width: 320, height: 320 },
];

const basePost = {
  id: 5, product_id: 1, ref: "r5", status: "pending", price_cents: 34990, original_price_cents: 49990, discount_pct: 30,
  lowest_seen_cents: null, affiliate_url: `${LINK}`, caption: "A Alexa agradece", caption_short: "A Alexa agradece", hashtag: null,
  short_title: null, ai_model: "manual", preview_chat_id: null, preview_message_id: null, preview_has_photo: false, scheduled_at: null,
  price_from_admin: true, kind: "deal", coupon: null, valid_until: null, marketplace: "amazon", external_id: "B0photo01",
  title: "Echo Dot 5ª geração", image_url: null, store_image_url: null, image_source: null, image_note: null, product_url: LINK,
} as unknown as PostRow;

/** Just the queries the link and reply paths make; every write is kept to look at. */
function scriptedDb(start?: Partial<PostRow>) {
  let post: PostRow | undefined = start ? { ...basePost, ...start } : undefined;
  let adminFile: string | undefined = start?.has_admin_photo ? "kept-admin" : undefined;
  const writes: { sql: string; params: unknown[] }[] = [];
  const db = {
    async query(sql: string, params: unknown[] = []) {
      if (/^SELECT now\(\)/.test(sql)) return [{ now: "2026-12-15 10:00:00+00" }];
      if (/INSERT INTO products/.test(sql)) return [{ id: 1 }];
      if (/min\(price_cents\)/.test(sql)) return [{ lowest: null }];
      if (/INSERT INTO posts/.test(sql)) {
        writes.push({ sql, params });
        post = { ...basePost, price_cents: params[2] as number, original_price_cents: params[3] as number, caption: params[7] as string };
        return [{ id: 5 }];
      }
      if (/WHERE p\.id = \$1|WHERE p\.preview_chat_id = \$1/.test(sql)) return post ? [post] : [];
      if (/^UPDATE posts SET admin_file_id = \$3/.test(sql)) {
        writes.push({ sql, params });
        const [, url, fileId, note] = params as string[];
        adminFile = fileId;
        post = { ...post!, image_url: url!, image_source: "admin", image_note: note!, has_admin_photo: true };
        return [];
      }
      if (/^UPDATE posts SET image_url/.test(sql)) {
        writes.push({ sql, params });
        const [, url, , source, note] = params as string[];
        post = { ...post!, image_url: url ?? post!.store_image_url ?? null, image_source: source ?? null, image_note: note ?? null };
        return [];
      }
      if (/^UPDATE posts SET admin_file_id = NULL/.test(sql)) {
        adminFile = undefined;
        post = { ...post!, has_admin_photo: false };
        return [];
      }
      if (/^SELECT admin_file_id FROM posts/.test(sql)) return [{ admin_file_id: adminFile ?? null }];
      if (/^UPDATE posts SET preview_chat_id/.test(sql)) {
        const [, chat, message, hasPhoto] = params;
        post = { ...post!, preview_chat_id: chat as string, preview_message_id: String(message), preview_has_photo: hasPhoto as boolean };
        return [];
      }
      return [];
    },
  };
  return {
    db: db as never,
    writes,
    /** The admin's photo saved: [post id, /img url, file id, note]. */
    imageWrites: () => writes.filter((w) => /SET admin_file_id = \$3/.test(w.sql)).map((w) => w.params),
    post: () => post,
  };
}

const telegram = () =>
  mockFetch([
    ["link.amazon", () => new Response("To discuss automated access to Amazon data please contact…", { status: 503 })],
    ["api.telegram.org", () => ({ ok: true, result: { message_id: 9, photo: [{ file_id: "big", width: 1280, height: 1280 }] } })],
  ]);

const message = (over: Record<string, unknown>) =>
  ({ update_id: 1, message: { message_id: 50, chat: { id: ADMIN, type: "private" }, from: { id: ADMIN }, ...over } }) as never;

describe("the admin's photo as the post's picture", () => {
  it("picks the biggest size Telegram made", () => {
    assert.equal(largestPhoto(PHOTO), "big");
    assert.equal(largestPhoto(undefined), undefined);
    assert.equal(largestPhoto([]), undefined);
  });

  it("the question offers a photo, unless it already carries one; either form is recognised", () => {
    const plain = askText(LINK, "Amazon", true, true);
    assert.match(plain, /📷 Sem foto\? Responda com uma foto do produto/);
    const withPhoto = askText(LINK, "Amazon", true, true, undefined, true);
    assert.match(withPhoto, /📷 Vou usar esta foto no post/);
    assert.ok(isStoreAsk(withPhoto) && !isStoreAsk("outra coisa") && !isStoreAsk(undefined));
    assert.equal(submissionFromReply(withPhoto, "349,90 Echo Dot")?.link, LINK, "the link still travels in the question");
  });

  it("a photo with a blocked Amazon link: the question goes out as that photo", async () => {
    const f = telegram();
    const { db, writes } = scriptedDb();
    try {
      await handleUpdate(cfg, db, message({ photo: PHOTO, caption: LINK }));
      const ask = f.to("sendPhoto").at(-1)!.body;
      assert.equal(ask.photo, "big");
      assert.match(ask.caption, /Não consegui ler o preço e o nome do produto/);
      assert.match(ask.caption, /Vou usar esta foto/);
      assert.equal(ask.reply_markup.force_reply, true);
      assert.equal(writes.length, 0, "no post until the admin answers");
    } finally {
      f.restore();
    }
  });

  it("a text reply to that question makes the post with the photo, as sent", async () => {
    const f = telegram();
    const { db, imageWrites } = scriptedDb();
    try {
      const question = askText(LINK, "Amazon", true, true, undefined, true);
      await handleUpdate(cfg, db, message({ text: "349,90 499,90 Echo Dot 5ª geração\nA Alexa agradece", reply_to_message: { message_id: 9, caption: question, photo: PHOTO } }));
      assert.deepEqual(imageWrites(), [[5, "https://promo.example.workers.dev/img/5.jpg", "big", ADMIN_PHOTO_NOTE]]);
      const preview = f.to("sendPhoto").at(-1)!.body;
      assert.equal(preview.chat_id, "111");
      assert.equal(preview.photo, "big", "the preview sends the file_id, no trip through /img");
      assert.match(preview.caption, /Prévia #5/);
      assert.match(preview.caption, /\n📷 Foto enviada por você/);
      assert.doesNotMatch(preview.caption, /⚠️ 📷/);
      assert.equal(f.to("api.github.com").length, 0, "no automatic AI scene over the admin's photo");
    } finally {
      f.restore();
    }
  });

  it("a photo reply to the question needs the price and name in its caption", async () => {
    const f = telegram();
    const { db, writes } = scriptedDb();
    try {
      await handleUpdate(cfg, db, message({ photo: PHOTO, reply_to_message: { message_id: 9, text: askText(LINK, "Amazon", true, true) } }));
      assert.match(f.to("sendMessage").at(-1)!.body.text, /preciso do preço e do nome na legenda/);
      assert.equal(writes.length, 0);
      // With the caption it goes through, the photo from the reply itself.
      await handleUpdate(cfg, db, message({ photo: PHOTO, caption: "349,90 Echo Dot", reply_to_message: { message_id: 9, text: askText(LINK, "Amazon", true, true) } }));
      assert.equal(f.to("sendPhoto").at(-1)!.body.photo, "big");
    } finally {
      f.restore();
    }
  });

  it("replying to a preview with a photo swaps its picture; not after publishing", async () => {
    const f = telegram();
    const { db, imageWrites } = scriptedDb({ preview_chat_id: "111", preview_message_id: "40", preview_has_photo: false });
    try {
      await handleUpdate(cfg, db, message({ photo: PHOTO, reply_to_message: { message_id: 40 } }));
      assert.deepEqual(imageWrites()[0], [5, "https://promo.example.workers.dev/img/5.jpg", "big", ADMIN_PHOTO_NOTE]);
      // A text-only preview can't take a photo by editing: it's sent again with it, and the old one goes.
      assert.equal(f.to("sendPhoto").at(-1)!.body.photo, "big");
      assert.equal(f.to("deleteMessage").at(-1)!.body.message_id, 40);
      assert.equal(f.to("setMessageReaction").at(-1)!.body.reaction[0].emoji, "👍");
    } finally {
      f.restore();
    }
    const g = telegram();
    const published = scriptedDb({ status: "published", preview_chat_id: "111", preview_message_id: "40" });
    try {
      await handleUpdate(cfg, published.db, message({ photo: PHOTO, reply_to_message: { message_id: 40 } }));
      assert.match(g.to("sendMessage").at(-1)!.body.text, /não dá mais para trocar a foto/);
      assert.equal(published.imageWrites().length, 0);
    } finally {
      g.restore();
    }
  });

  it("a question too long for a caption goes as text, and says the photo must come again", async () => {
    const f = telegram();
    const { db } = scriptedDb();
    try {
      await handleUpdate(cfg, db, message({ photo: PHOTO, caption: `${LINK}?${"x".repeat(1000)}` }));
      assert.equal(f.to("sendPhoto").length, 0);
      const ask = f.to("sendMessage").at(-1)!.body.text as string;
      assert.match(ask, /A sua foto não coube aqui: mande de novo junto com a resposta/);
      assert.doesNotMatch(ask, /Vou usar esta foto/);
    } finally {
      f.restore();
    }
  });

  it("↩️ under an AI scene made from the admin's photo brings that photo back", async () => {
    const f = telegram();
    const scene = { image_source: "generated", has_admin_photo: true, image_url: "https://promo.example.workers.dev/img/5.jpg", preview_chat_id: "111", preview_message_id: "40", preview_has_photo: true };
    const { db, imageWrites, post } = scriptedDb(scene as Partial<PostRow>);
    try {
      await handleUpdate(cfg, db, { update_id: 1, callback_query: { id: "c", from: { id: ADMIN } as never, data: "o:5" } });
      assert.deepEqual(imageWrites(), [[5, "https://promo.example.workers.dev/img/5.jpg", "kept-admin", ADMIN_PHOTO_NOTE]]);
      assert.equal(post()!.image_source, "admin");
      assert.equal(JSON.parse((f.to("editMessageMedia").at(-1)!.body as FormData).get("media") as string).media, "kept-admin");
      assert.match(f.to("answerCallbackQuery").at(-1)!.body.text, /Sua foto de volta/);
    } finally {
      f.restore();
    }
  });

  it("the preview marks the admin's photo, and ↩️ only shows when there's a store photo to go back to", () => {
    const admin = { ...basePost, image_source: "admin", image_note: ADMIN_PHOTO_NOTE, image_url: "https://promo.example.workers.dev/img/5.jpg" } as PostRow;
    assert.match(previewHtml(cfg, admin), /\n📷 Foto enviada por você/);
    const buttons = (p: PostRow) => pendingKeyboard(p, cfg).flat().map((b) => b.text);
    assert.ok(buttons(admin).includes("🖼️ Nova imagem"));
    assert.ok(!buttons(admin).includes("↩️ Foto da loja"));
    assert.ok(buttons({ ...admin, store_image_url: "https://m.media-amazon.com/x.jpg" } as PostRow).includes("↩️ Foto da loja"));
    assert.ok(buttons({ ...admin, image_source: "generated", has_admin_photo: true } as PostRow).includes("↩️ Minha foto"), "a scene made from the admin's photo");
    assert.match(previewHtml(cfg, { ...basePost, image_note: "Foto com muito texto" } as PostRow), /⚠️ Foto com muito texto/, "store-photo warnings keep their ⚠️");
  });
});
