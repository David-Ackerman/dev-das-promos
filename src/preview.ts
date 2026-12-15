import { ADMIN_CAPTION_MINUTES, NEEDS_ADMIN, NO_CAPTION } from "./review.ts";
import type { Config } from "./config.ts";
import { activeCampaign } from "./config.ts";
import type { Db } from "./db.ts";
import { renderTelegram, storeName } from "./render.ts";
import type { ImageDecision } from "./images.ts";
import { getPost, type PricedFile, setPostImage, setPreview } from "./repo.ts";
import { editPhoto, editPost, type Keyboard, sendPhotoFile, sendPost, tg, type UploadedImage } from "./telegram.ts";
import type { PostRow } from "./types.ts";
import { formatSlot } from "./schedule.ts";
import { brl, escapeHtml } from "./util.ts";

/** 🔎 under the search's messages and /ajuda: run a search right away (callback "s"). */
export const SEARCH_AGAIN: Keyboard = [[{ text: "🔎 Buscar promoções agora", callback_data: "s:0" }]];

export function renderInput(cfg: Config, post: PostRow, link: string) {
  return {
    caption: post.caption,
    captionShort: post.caption_short,
    title: post.title,
    marketplace: post.marketplace,
    priceCents: post.price_cents,
    originalPriceCents: post.original_price_cents,
    discountPct: post.discount_pct,
    link,
    footer: cfg.footer,
    hashtag: post.hashtag,
    coupon: post.kind === "coupon" ? post.coupon : null,
    shortTitle: post.short_title ?? null,
    campaign: activeCampaign(cfg)?.tag ?? null,
    campaignHashtag: activeCampaign(cfg)?.hashtag ?? null,
  };
}

/** Only the admin sees this: is the "discount" real, judging by the prices we recorded? */
function priceHistoryNote(post: PostRow): string {
  const lowest = post.lowest_seen_cents;
  if (lowest === null) return "";
  if (lowest < post.price_cents) return `\n⚠️ Já esteve por ${brl(lowest)} nos últimos 30 dias`;
  if (lowest === post.price_cents) return "\n↔️ Mesmo preço que já vimos nos últimos 30 dias";
  return "\n📉 Menor preço que vimos em 30 dias";
}

/** What the admin sees: a status header + the post exactly as the group will see it. */
export function previewHtml(cfg: Config, post: PostRow, header?: string): string {
  const top =
    header ??
    `📝 <b>Prévia #${post.id}</b> · ${storeName(post.marketplace)}${post.kind === "coupon" ? " · 🎟️ cupom" : post.discount_pct ? ` · -${post.discount_pct}%` : ""}` +
      `${post.ai_model === "template" ? " · texto padrão" : ""}${priceHistoryNote(post)}` +
      (post.ai_model === NEEDS_ADMIN
        ? `\n✍️ <b>A IA não acertou a legenda.</b> Responda esta prévia com a sua em até ${ADMIN_CAPTION_MINUTES} min; senão sai só com nome e preço.`
        : post.ai_model === NO_CAPTION
          ? "\n✍️ Sem legenda (ninguém escreveu a tempo): sai só com nome e preço."
          : "") +
      `${post.image_note ? `\n${post.image_source ? "" : "⚠️ "}${escapeHtml(post.image_note)}` : ""}`;
  const body = renderTelegram(renderInput(cfg, post, `${cfg.publicBaseUrl}/go/•••••••`));
  return `${top}\n➖➖➖➖➖➖\n${body}`;
}

/** 🖼️ buttons only when an image model is set and the post has a photo at all. */
function imageRow(post: PostRow, cfg?: Config): Keyboard {
  if (!cfg?.images.model || !(post.store_image_url ?? post.image_url)) return [];
  const row = [{ text: "🖼️ Nova imagem", callback_data: `g:${post.id}` }];
  // Back to the original: the admin's photo under an AI scene, else the store's.
  const back = post.image_source === "generated" && post.has_admin_photo ? "↩️ Minha foto" : post.image_source && post.store_image_url ? "↩️ Foto da loja" : undefined;
  if (back) row.push({ text: back, callback_data: `o:${post.id}` });
  return [row];
}

export function pendingKeyboard(post: PostRow, cfg?: Config): Keyboard {
  return [
    [
      { text: "✅ Aprovar", callback_data: `a:${post.id}` },
      { text: "❌ Recusar", callback_data: `d:${post.id}` },
    ],
    [
      { text: "🔄 Outro texto", callback_data: `r:${post.id}` },
      { text: "✏️ Meu texto", callback_data: `e:${post.id}` },
    ],
    ...imageRow(post, cfg),
    [{ text: "🔗 Ver produto", url: post.affiliate_url }],
  ];
}

export function queuedKeyboard(post: PostRow): Keyboard {
  return [
    [
      { text: "⚡ Publicar agora", callback_data: `n:${post.id}` },
      { text: "↩️ Desagendar", callback_data: `u:${post.id}` },
    ],
    [{ text: "✏️ Meu texto", callback_data: `e:${post.id}` }],
  ];
}

/** Buttons for a preview in its current state (pending or queued). */
export function previewKeyboard(cfg: Config, post: PostRow): Keyboard {
  return post.status === "queued" ? queuedKeyboard(post) : pendingKeyboard(post, cfg);
}

function previewHeader(post: PostRow): string | undefined {
  return post.status === "queued" && post.scheduled_at
    ? statusHeader(post, "🕒", `Agendado para ${formatSlot(new Date(post.scheduled_at), new Date())}`)
    : undefined;
}

/** Waits between tries of a photo upload. An object, so tests don't have to wait. */
export const UPLOAD_RETRY = { delaysMs: [2_000, 5_000] };

/** Uploads are tried again: a dropped connection mustn't cost the picture. */
async function retryUpload<T>(upload: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await upload();
    } catch (error) {
      const { message, cause } = error as Error;
      const why = cause instanceof Error ? `${message} (${cause.message})` : message;
      const wait = UPLOAD_RETRY.delaysMs[attempt];
      if (wait === undefined) throw new Error(why);
      console.warn(`photo upload failed, trying again: ${why}`);
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
}

/**
 * Puts a new photo on a preview (an AI scene upload, or the store photo URL).
 * A preview that went out as text can't get a photo by editing, so it's sent
 * again and the old one removed. Returns the photo's Telegram file_id.
 */
export async function swapPreviewPhoto(cfg: Config, db: Db, post: PostRow, photo: UploadedImage | string): Promise<string | undefined> {
  const token = cfg.telegram.botToken;
  const html = previewHtml(cfg, post, previewHeader(post));
  const keyboard = previewKeyboard(cfg, post);
  if (post.preview_chat_id && post.preview_message_id && post.preview_has_photo) {
    return editPhoto(token, post.preview_chat_id, Number(post.preview_message_id), photo, html, keyboard);
  }
  const chatId = post.preview_chat_id ?? cfg.telegram.adminChatId;
  let messageId: number;
  let fileId: string | undefined;
  // A long text can't be a caption: sendPost then sends text, and the preview must be saved as text.
  let hasPhoto = true;
  if (typeof photo === "string") {
    const sent = await sendPost(token, chatId, html, photo, keyboard);
    messageId = sent.messageId;
    hasPhoto = sent.hasPhoto;
  } else {
    const sent = await sendPhotoFile(token, chatId, photo, html, keyboard);
    messageId = sent.messageId;
    fileId = sent.fileId;
  }
  if (post.preview_message_id) {
    await tg(token, "deleteMessage", { chat_id: chatId, message_id: Number(post.preview_message_id) }).catch(() => {});
  }
  await setPreview(db, post.id, chatId, messageId, hasPhoto);
  return fileId;
}

type Generated = Extract<ImageDecision, { kind: "generated" }>;

/** The preview already shows the priceless picture (`plainFileId`): put the one with the price over it. */
async function addPricedPhoto(cfg: Config, chatId: string, messageId: number, image: Generated, plainFileId: string, html: string, keyboard: Keyboard) {
  try {
    const fileId = await editPhoto(cfg.telegram.botToken, chatId, messageId, image.image, html, keyboard);
    return { fileId, priced: { priceCents: image.priced!.priceCents, plainFileId } };
  } catch (error) {
    console.warn(`picture with the price failed, keeping the one without: ${(error as Error).message}`);
    return { fileId: plainFileId };
  }
}

/**
 * swapPreviewPhoto for a picture we made. With a price on it, both versions go through the
 * preview (that's how Telegram gives each a file_id), the one with the price last.
 */
export async function swapPreviewImage(cfg: Config, db: Db, post: PostRow, image: Generated): Promise<{ fileId: string; priced?: PricedFile }> {
  const fileId = await retryUpload(() => swapPreviewPhoto(cfg, db, post, image.priced?.plain ?? image.image));
  if (!fileId) throw new Error("Telegram didn't return the photo");
  if (!image.priced) return { fileId };
  const fresh = await getPost(db, post.id); // the preview may be a new message now
  if (!fresh?.preview_chat_id || !fresh.preview_message_id) return { fileId };
  return addPricedPhoto(cfg, fresh.preview_chat_id, Number(fresh.preview_message_id), image, fileId, previewHtml(cfg, post, previewHeader(post)), previewKeyboard(cfg, post));
}

/** Redraws a preview for its current state (pending, or queued with its slot) after the text changed. */
export async function refreshPreview(cfg: Config, post: PostRow): Promise<void> {
  if (post.status === "queued" && post.scheduled_at) {
    const header = statusHeader(post, "🕒", `Agendado para ${formatSlot(new Date(post.scheduled_at), new Date())}`);
    await updatePreview(cfg, post, header, queuedKeyboard(post));
    return;
  }
  await updatePreview(cfg, post, undefined, pendingKeyboard(post, cfg));
}

/** Text of the bot's "write your text" prompt; the reply to it is matched by the "#id" in it. */
export function ownTextPrompt(postId: number): string {
  return `✏️ Escreva o texto do post #${postId} e envie como resposta a esta mensagem.\nDica: 1 ou 2 frases curtas; nome, foto e preço o bot coloca sozinho.`;
}

export function postIdFromOwnTextPrompt(text: string | undefined): number | undefined {
  const id = text?.match(/^✏️ Escreva o texto do post #(\d+)/)?.[1];
  return id ? Number(id) : undefined;
}

/** On published previews: a short video for Reels / TikTok, built in GitHub Actions. */
export function videoKeyboard(post: PostRow): Keyboard {
  if (post.kind === "coupon") return []; // videos show a product
  return [[{ text: "🎬 Vídeo para Reels/TikTok", callback_data: `v:${post.id}` }]];
}

export function retryKeyboard(post: PostRow): Keyboard {
  return [[{ text: "🔁 Tentar de novo", callback_data: `t:${post.id}` }]];
}

export const EDIT_HINT =
  "💡 Para usar o seu próprio texto, toque ✏️ Meu texto na prévia (ou responda à prévia com o texto).";

/** Preview line for a photo the admin sent (posts.image_source = 'admin'). */
export const ADMIN_PHOTO_NOTE = "📷 Foto enviada por você";

/** The admin's own photo for a post, even under an AI scene made from it (/img/<id>-admin.jpg). */
export function adminPhotoUrl(cfg: Config, postId: number): string {
  return `${cfg.publicBaseUrl}/img/${postId}-admin.jpg`;
}

/** The Worker's address for a post's own photo (served from Telegram, see /img in http.ts). */
export function postImageUrl(cfg: Config, postId: number): string {
  return `${cfg.publicBaseUrl}/img/${postId}.jpg`;
}

/**
 * Sends the preview. With a picture of ours (`image`), the photo is uploaded with
 * it and kept in Telegram; the post then uses /img/<id> everywhere. Throws when
 * the upload keeps failing: the store photo it replaces must not go out instead.
 */
export async function sendPreview(cfg: Config, db: Db, post: PostRow, image?: ImageDecision): Promise<PostRow> {
  if (image?.kind === "generated") {
    const withNote = { ...post, image_source: "generated", image_note: image.note };
    const { botToken, adminChatId } = cfg.telegram;
    const html = previewHtml(cfg, withNote);
    const keyboard = pendingKeyboard(withNote, cfg);
    const { messageId, fileId } = await retryUpload(() => sendPhotoFile(botToken, adminChatId, image.priced?.plain ?? image.image, html, keyboard)).catch(
      (error) => {
        throw new Error(`não consegui enviar a imagem ao Telegram: ${(error as Error).message}`);
      },
    );
    const files = image.priced ? await addPricedPhoto(cfg, adminChatId, messageId, image, fileId, html, keyboard) : { fileId };
    await setPostImage(db, post.id, { url: postImageUrl(cfg, post.id), ...files, source: "generated", note: image.note });
    await setPreview(db, post.id, adminChatId, messageId, true);
    return { ...withNote, image_url: postImageUrl(cfg, post.id) };
  }
  const note = image?.note;
  if (note) await setPostImage(db, post.id, null, note);
  const shown = { ...post, image_note: note ?? post.image_note ?? null };
  const { messageId, hasPhoto } = await sendPost(
    cfg.telegram.botToken,
    cfg.telegram.adminChatId,
    previewHtml(cfg, shown),
    post.image_url,
    pendingKeyboard(shown, cfg),
  );
  await setPreview(db, post.id, cfg.telegram.adminChatId, messageId, hasPhoto);
  return shown;
}

export async function updatePreview(
  cfg: Config,
  post: PostRow,
  header: string | undefined,
  keyboard: Keyboard,
  /** Also swaps the photo (a Telegram file_id). */
  photo?: string,
): Promise<void> {
  if (!post.preview_chat_id || !post.preview_message_id) return;
  if (photo && post.preview_has_photo) {
    const swapped = await editPhoto(cfg.telegram.botToken, post.preview_chat_id, Number(post.preview_message_id), photo, previewHtml(cfg, post, header), keyboard).catch((error) => {
      console.warn(`preview photo not swapped: ${(error as Error).message}`);
    });
    if (swapped) return;
  }
  await editPost(
    cfg.telegram.botToken,
    post.preview_chat_id,
    Number(post.preview_message_id),
    post.preview_has_photo,
    previewHtml(cfg, post, header),
    keyboard,
  );
}

export function statusHeader(post: PostRow, emoji: string, text: string): string {
  return `${emoji} <b>#${post.id} ${escapeHtml(text)}</b>`;
}
