import { candidateFromPost, generateCaption } from "./ai.ts";
import type { Config } from "./config.ts";
import type { Db } from "./db.ts";
import { dispatchWorkflow } from "./github.ts";
import {
  ADMIN_PHOTO_NOTE,
  EDIT_HINT,
  ownTextPrompt,
  pendingKeyboard,
  postIdFromOwnTextPrompt,
  postImageUrl,
  refreshPreview,
  SEARCH_AGAIN,
  sendPreview,
  swapPreviewPhoto,
  updatePreview,
} from "./preview.ts";
import {
  affiliateLinkFor,
  buildCandidate,
  ASK_PHOTO_KEPT,
  ASK_PHOTO_OFFER,
  fetchProductPage,
  isStoreAsk,
  marketplaceOf,
  parseSubmissions,
  SUBMIT_HELP,
  type Submission,
  shopeeLinkFor,
  storeKeyFromName,
  submissionFromReply,
} from "./manual.ts";
import { approvePost, autoApproveOk, declinePost, publishNow, retryPost, unschedulePost } from "./publish.ts";
import { applyPollWinner, declinePoll, ignorePollWinner, proposePoll, sendPoll } from "./polls.ts";
import { NEEDS_ADMIN } from "./review.ts";
import { declineRoundup, proposeRoundup, sendRoundup } from "./roundup.ts";
import { COUPON_HELP, couponTitle, isExpired, parseCoupon } from "./coupon.ts";
import { storeName } from "./render.ts";
import { formatSlot } from "./schedule.ts";
import {
  createCouponPost,
  createPost,
  dbNow,
  findPostByPreview,
  getPost,
  adminPhotoFileId,
  forgetAdminPhoto,
  setAdminPhoto,
  setPostImage,
  listPending,
  listQueued,
  recordJoin,
  recordLeave,
  lowestSeenPrice,
  recentCaptions,
  transition,
  updateCaption,
  upsertProduct,
} from "./repo.ts";
import { CAPTION_LIMIT, sendText, tg } from "./telegram.ts";
import type { PostRow } from "./types.ts";
import { errorMessage, escapeHtml, randomCode, sha256Hex, truncate } from "./util.ts";

interface TgUser {
  id: number;
}
interface TgPhotoSize {
  file_id: string;
  width: number;
  height: number;
}
interface TgMessage {
  message_id: number;
  chat: { id: number; type: string; title?: string };
  from?: TgUser;
  text?: string;
  /** Text under a photo/video; a shared product link can come this way. */
  caption?: string;
  /** A photo, in every size Telegram made of it. */
  photo?: TgPhotoSize[];
  reply_to_message?: { message_id: number; text?: string; caption?: string; photo?: TgPhotoSize[] };
}

/** The biggest size of a photo the admin sent (what the channels will get), or undefined. */
export function largestPhoto(sizes: TgPhotoSize[] | undefined): string | undefined {
  return sizes?.length ? [...sizes].sort((a, b) => b.width * b.height - a.width * a.height)[0]!.file_id : undefined;
}

/**
 * The admin's photo becomes the post's picture, kept in Telegram and served at
 * /img/<id>.jpg like an AI scene (posts.image_source = 'admin'). Used as sent:
 * no price drawn on it, no AI scene unless they tap 🖼️.
 */
async function useAdminPhoto(cfg: Config, db: Db, post: PostRow, fileId: string): Promise<void> {
  const url = postImageUrl(cfg, post.id);
  await swapPreviewPhoto(cfg, db, { ...post, image_source: "admin", image_note: ADMIN_PHOTO_NOTE, image_url: url, has_admin_photo: true }, fileId);
  await setAdminPhoto(db, post.id, { url, fileId, note: ADMIN_PHOTO_NOTE });
}
interface ChatMember {
  status: string; // creator | administrator | member | restricted | left | kicked
  is_member?: boolean;
  user: TgUser;
}
interface ChatMemberUpdated {
  chat: { id: number };
  old_chat_member: ChatMember;
  new_chat_member: ChatMember;
  /** Present when they joined through an invite link (name = what /link gave it). */
  invite_link?: { invite_link: string; name?: string };
}
export interface TgUpdate {
  update_id: number;
  message?: TgMessage;
  callback_query?: { id: string; from: TgUser; data?: string; message?: TgMessage };
  chat_member?: ChatMemberUpdated;
  /** Messages in channels the bot is admin of (only "/id" is answered there). */
  channel_post?: TgMessage;
}

function inChat(m: ChatMember): boolean {
  return ["creator", "administrator", "member"].includes(m.status) || (m.status === "restricted" && m.is_member === true);
}

/** Joins and leaves in our groups, per invite link, for the dashboard. Users are kept only as a salted hash. */
async function handleChatMember(cfg: Config, db: Db, u: ChatMemberUpdated): Promise<void> {
  const chatId = String(u.chat.id);
  if (!cfg.telegram.groupChatIds.includes(chatId)) return;
  const was = inChat(u.old_chat_member);
  const is = inChat(u.new_chat_member);
  if (was === is) return; // promotions, restrictions…
  const userHash = (await sha256Hex(`${u.new_chat_member.user.id}|${cfg.telegram.webhookSecret}`)).slice(0, 16);
  if (is) await recordJoin(db, chatId, userHash, u.invite_link ? (u.invite_link.name?.trim() || "link sem nome") : "");
  else await recordLeave(db, chatId, userHash);
}

/** /ajuda: the commands by use; the numbers are on the dashboard (src/admin/). */
function helpText(cfg: Config): string {
  return `<b>Criar</b>
Mande um link de qualquer loja para virar prévia.
/buscar — busca agora (sozinha às 6h, 12h e 18h)
/cupom — cupom de desconto
/resumo — Top 10 da semana
/enquete — enquete dos grupos (<code>/enquete x</code>: do X)
/video id — vídeo curto do post

<b>Acompanhar</b>
/pendentes — esperando aprovação
/fila — aprovados esperando o horário
/link nome — link de convite com nome
/id — id deste chat${cfg.admin ? `\n📊 <a href="${cfg.publicBaseUrl}/admin">Painel</a>: cliques, ofertas, canais, enquetes e saúde` : ""}

<b>Botões</b>
✅ aprovar · ❌ recusar · 🔄 outro texto · ✏️ meu texto
⚡ publicar agora · ↩️ voltar à prévia · 🔁 reenviar o que faltou

${SUBMIT_HELP}`;
}

function isAdmin(cfg: Config, userId: number | undefined): boolean {
  return userId !== undefined && cfg.telegram.adminUserIds.includes(String(userId));
}

/**
 * The Worker only has ~30s, often too little for busy free models. When every
 * model failed in time, GitHub Actions retries with minutes to spare
 * (heal.yml) and edits the preview; the admin is told it's on the way.
 */
async function aiBusyFallback(cfg: Config, error: string): Promise<void> {
  const gh = cfg.githubDispatch;
  const started = gh ? (await dispatchWorkflow(gh, "heal.yml").catch(() => undefined))?.ok : false;
  const text = started
    ? "⏳ Os modelos de IA estão ocupados agora. Deixei um texto provisório e já pedi de novo em segundo plano: a prévia se atualiza sozinha em 1–2 minutos."
    : `⚠️ A IA falhou, usei um texto padrão. Toque 🔄 mais tarde ou responda à prévia com o seu texto.\n<i>${escapeHtml(truncate(error, 300))}</i>`;
  await sendText(cfg.telegram.botToken, cfg.telegram.adminChatId, text);
}

export async function regenerateCaption(cfg: Config, db: Db, post: PostRow): Promise<void> {
  const caption = await generateCaption(cfg.ai, candidateFromPost(post), post.caption, {
    recent: (await recentCaptions(db)).filter((c) => c !== post.caption),
    postId: post.id,
  });
  await updateCaption(db, post.id, caption.caption, caption.short, caption.model, caption.hashtag, caption.name, caption.promptVersion);
  const fresh = (await getPost(db, post.id)) as PostRow;
  await updatePreview(cfg, fresh, undefined, pendingKeyboard(fresh, cfg));
  if (caption.error) await aiBusyFallback(cfg, caption.error);
}

/** 🎬 / /video: the video is built in GitHub Actions (ffmpeg) and arrives in the admin chat. */
export async function requestVideo(cfg: Config, db: Db, postId: number): Promise<string> {
  const gh = cfg.githubDispatch;
  if (!gh) return "Configure GH_DISPATCH_TOKEN e GH_REPO para gerar vídeos.";
  const post = await getPost(db, postId);
  if (!post) return `Não achei o post #${postId}.`;
  if (post.kind === "coupon") return "Vídeo só para produtos (cupons não têm foto nem preço).";
  const res = await dispatchWorkflow(gh, "video.yml", { post_id: String(postId) });
  return res.ok ? `🎬 Gerando o vídeo do #${postId}… chega aqui em 1–2 minutos.` : `GitHub respondeu HTTP ${res.status}`;
}

/**
 * 🖼️ Nova imagem: the scene is made in GitHub Actions (no 30s limit there).
 * "auto" (links the admin sends) only replaces white-background / text-heavy photos.
 */
export async function requestImage(cfg: Config, db: Db, postId: number, mode: "force" | "auto"): Promise<string> {
  const gh = cfg.githubDispatch;
  if (!cfg.images.model) return "Configure IMAGE_MODEL para gerar imagens.";
  if (!gh) return "Configure GH_DISPATCH_TOKEN e GH_REPO para gerar imagens.";
  const post = await getPost(db, postId);
  if (!post || (post.status !== "pending" && post.status !== "queued")) return "Só dá pra trocar a imagem antes de publicar.";
  const res = await dispatchWorkflow(gh, "image.yml", { post_id: String(postId), mode });
  return res.ok ? "🖼️ Gerando a imagem… a prévia muda em ~1 minuto." : `GitHub respondeu HTTP ${res.status}`;
}

/** ↩️ Foto da loja: back to the store photo (and the AI scene is forgotten). */
async function restoreStorePhoto(cfg: Config, db: Db, postId: number): Promise<string> {
  const post = await getPost(db, postId);
  if (!post || (post.status !== "pending" && post.status !== "queued")) return "Só dá pra trocar a imagem antes de publicar.";
  // Under an AI scene made from the admin's photo, "back" is to that photo.
  const adminFile = post.image_source === "generated" && post.has_admin_photo ? await adminPhotoFileId(db, postId) : undefined;
  if (adminFile) {
    await useAdminPhoto(cfg, db, post, adminFile);
    return "Sua foto de volta.";
  }
  if (!post.image_source || !post.store_image_url) return post.store_image_url ? "Já está com a foto da loja." : "Esse produto não tem foto da loja.";
  await setPostImage(db, postId, null);
  await forgetAdminPhoto(db, postId);
  const fresh = (await getPost(db, postId)) as PostRow;
  await swapPreviewPhoto(cfg, db, fresh, post.store_image_url);
  return "Foto da loja de volta.";
}

/** What a named invite link may be called ("" = nothing usable in it). */
export const inviteName = (raw: string) => raw.trim().split(/\s+/).join("-").toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 32);

/** /link: a named invite link per group, so the dashboard tells where members came from. */
export async function createInviteLinks(cfg: Config, name: string): Promise<{ group: string; link: string }[]> {
  const out: { group: string; link: string }[] = [];
  for (const group of cfg.telegram.groupChatIds) {
    const made = await tg<{ invite_link: string }>(cfg.telegram.botToken, "createChatInviteLink", { chat_id: group, name }).catch(
      (e: unknown) => ({ invite_link: `⚠️ ${errorMessage(e)} (o bot precisa ser admin com permissão de convidar)` }),
    );
    out.push({ group, link: made.invite_link });
  }
  return out;
}

/** Text typed on /admin, handled as if the admin had sent it to the bot: previews and questions arrive in Telegram. */
export async function handleAdminText(cfg: Config, db: Db, text: string): Promise<void> {
  const from = Number(cfg.telegram.adminUserIds[0]);
  await handleUpdate(cfg, db, { update_id: 0, message: { message_id: 0, chat: { id: Number(cfg.telegram.adminChatId), type: "private" }, from: { id: from }, text } });
}

/** More links than this in one message go to GitHub Actions (links.yml): the Worker only has ~30s. */
export const INLINE_LINKS = 3;
/** Links read from one message at most. */
export const MAX_LINKS = 20;

/** Several links in one message: all of them become previews in GitHub Actions, no 30s limit there. */
async function requestLinkBatch(cfg: Config, chatId: string, messageId: number, text: string, count: number): Promise<string> {
  const gh = cfg.githubDispatch;
  if (!gh) return `Recebi ${count} links, mas só consigo ler ${INLINE_LINKS} por mensagem sem GH_DISPATCH_TOKEN e GH_REPO.`;
  const res = await dispatchWorkflow(gh, "links.yml", { text, chat_id: chatId, message_id: String(messageId) });
  return res.ok
    ? `📥 Recebi ${count} links. Vou ler um por um: as prévias chegam aqui em alguns minutos.`
    : `Não consegui iniciar a leitura dos links: GitHub respondeu HTTP ${res.status}`;
}

/** Starts the "Collect deals" GitHub workflow. Used by /buscar, 🔎 and the Worker's cron. */
export async function triggerCollect(cfg: Config): Promise<{ ok: boolean; message: string }> {
  const gh = cfg.githubDispatch;
  if (!gh) return { ok: false, message: "Configure GH_DISPATCH_TOKEN e GH_REPO para buscar promoções pelo bot." };
  const res = await dispatchWorkflow(gh, gh.workflow);
  return res.ok
    ? { ok: true, message: "🔎 Buscando promoções… as prévias chegam em 1–2 minutos." }
    : { ok: false, message: `Não consegui iniciar a busca: GitHub respondeu HTTP ${res.status}` };
}

/** "/cupom CODE link 10% …" becomes a coupon preview; same ✅ / queue / publish flow as deals. */
async function postCoupon(cfg: Config, db: Db, chatId: string, messageId: number, text: string): Promise<void> {
  const token = cfg.telegram.botToken;
  const draft = parseCoupon(text);
  const c = draft.coupon;
  if (!draft.link || (!c.code && !c.pctOff && !c.centsOff && !c.discountText)) {
    const missing = !draft.link ? "Faltou o link do cupom." : "Faltou o código ou o desconto.";
    await sendText(token, chatId, text.trim().toLowerCase() === "/cupom" ? COUPON_HELP : `${missing}

${COUPON_HELP}`);
    return;
  }
  if (isExpired(c.validUntil)) {
    await sendText(token, chatId, "⌛ Essa validade já passou. Confira a data (ex.: <code>validade 10/11 23:59</code>).");
    return;
  }
  await tg(token, "setMessageReaction", { chat_id: chatId, message_id: messageId, reaction: [{ type: "emoji", emoji: "👀" }] }).catch(() => {});
  // The store: the name the admin typed, else the link's (following shorteners and affiliate redirects).
  let marketplace = draft.store ? storeKeyFromName(draft.store) : marketplaceOf(draft.link);
  if (!marketplace) marketplace = marketplaceOf((await fetchProductPage(draft.link)).finalUrl) ?? "loja";
  if (draft.store) c.store = draft.store;
  const store = c.store ?? storeName(marketplace);
  const ref = randomCode(10);
  const caption = draft.caption
    ? { caption: truncate(draft.caption, 600), short: truncate(draft.caption, 150), model: "manual", hashtag: undefined, promptVersion: undefined, error: undefined }
    : await generateCaption(
        cfg.ai,
        { marketplace, externalId: "", title: couponTitle(c, store), productUrl: draft.link, priceCents: 0, discountPct: 0, coupon: c },
        undefined,
        { budgetMs: 15_000 },
      );
  const post = await createCouponPost(db, {
    marketplace,
    title: couponTitle(c, store),
    link: draft.link, // the admin's link, byte for byte
    coupon: c,
    ref,
    caption: caption.caption,
    captionShort: caption.short,
    aiModel: caption.model,
    promptVersion: caption.promptVersion,
  });
  try {
    await sendPreview(cfg, db, post);
  } catch (error) {
    await transition(db, post.id, "pending", "failed");
    throw error;
  }
  if (caption.error) await aiBusyFallback(cfg, caption.error);
}

/** A link sent in the admin chat becomes a preview, like the ones the search sends. */
export async function postFromLink(cfg: Config, db: Db, chatId: string, messageId: number, sub: Submission): Promise<void> {
  const token = cfg.telegram.botToken;
  await tg(token, "setMessageReaction", { chat_id: chatId, message_id: messageId, reaction: [{ type: "emoji", emoji: "👀" }] }).catch(() => {});
  const built = await buildCandidate(sub, { shopee: cfg.shopee, aliexpress: cfg.aliexpress });
  if (!built.ok && built.ask) {
    // One reply with "price [old] Name" finishes it; the link travels inside the question,
    // and the admin's photo too: the question is that photo, with the text as its caption.
    const reply_markup = { force_reply: true, input_field_placeholder: "349,90 499,90 Nome do produto" };
    // A long link can push the question past a caption's limit: then it goes as text, and the
    // admin is told to send the photo again with the reply (it isn't kept anywhere else).
    const asked = sub.photoFileId && built.reason.length <= CAPTION_LIMIT
      ? await tg(token, "sendPhoto", { chat_id: chatId, photo: sub.photoFileId, caption: built.reason, reply_markup }).then(
          () => true,
          (e: unknown) => (console.warn(`question with the photo failed: ${errorMessage(e)}`), false),
        )
      : false;
    if (!asked) {
      const text = sub.photoFileId ? built.reason.replace(ASK_PHOTO_KEPT, `${ASK_PHOTO_OFFER} (A sua foto não coube aqui: mande de novo junto com a resposta.)`) : built.reason;
      await tg(token, "sendMessage", { chat_id: chatId, text, link_preview_options: { is_disabled: true }, reply_markup });
    }
    return;
  }
  if (!built.ok) {
    await sendText(token, chatId, built.reason);
    return;
  }
  const c = built.candidate;
  const text = built.caption;
  const ref = randomCode(10);
  // The admin's link byte for byte, except an Amazon link without their tag or a plain Shopee product page.
  const link =
    c.marketplace === "shopee"
      ? await shopeeLinkFor(cfg.shopee, sub.link, ref)
      : affiliateLinkFor(c, sub.link, cfg.amazonPartnerTag);
  const startedAt = await dbNow(db);
  const productId = await upsertProduct(db, c);
  // Page read + AI must fit in the ~30s the Worker gets after answering Telegram.
  const caption = text
    ? { caption: truncate(text, 600), short: truncate(text, 150), model: "manual", hashtag: undefined, promptVersion: undefined, error: undefined }
    : await generateCaption(cfg.ai, c, undefined, { budgetMs: 15_000, recent: await recentCaptions(db) });
  const post = await createPost(db, {
    productId,
    ref,
    candidate: c,
    affiliateUrl: link.url,
    priceFromAdmin: sub.priceCents !== undefined,
    lowestSeenCents: await lowestSeenPrice(db, productId, startedAt),
    caption: caption.caption,
    captionShort: caption.short,
    hashtag: caption.hashtag,
    shortTitle: "name" in caption ? caption.name : undefined,
    aiModel: caption.model,
    promptVersion: caption.promptVersion,
  });
  // The admin's photo wins over the store's (and is the only one when the page was blocked).
  const photo = sub.photoFileId;
  if (photo) await setAdminPhoto(db, post.id, { url: postImageUrl(cfg, post.id), fileId: photo, note: ADMIN_PHOTO_NOTE });
  try {
    // The preview sends the photo by its file_id: no trip through /img.
    await sendPreview(cfg, db, photo ? { ...post, image_source: "admin", image_note: ADMIN_PHOTO_NOTE, image_url: photo, has_admin_photo: true } : post);
  } catch (error) {
    await transition(db, post.id, "pending", "failed");
    throw error;
  }
  // White-background / text-heavy photo → AI scene, made in GitHub Actions; the preview updates by itself.
  // Never over the admin's own photo: they chose it (🖼️ still makes a scene on request).
  if (!photo && cfg.images.model && cfg.githubDispatch && post.image_url) {
    await requestImage(cfg, db, post.id, "auto").catch(() => "");
  }
  if (link.generated) {
    const why = c.marketplace === "shopee" ? "era um link de produto da Shopee sem rastreio de afiliado" : "não tinha a sua tag da Amazon";
    await sendText(token, chatId, `🔗 Esse link ${why}: o post #${post.id} usa o seu link de afiliado\n<code>${escapeHtml(link.url)}</code>`);
  }
  if (caption.error) await aiBusyFallback(cfg, caption.error);
}

async function handleCallback(cfg: Config, db: Db, cq: NonNullable<TgUpdate["callback_query"]>) {
  const answer = (text: string) =>
    tg(cfg.telegram.botToken, "answerCallbackQuery", { callback_query_id: cq.id, text }).catch(() => {});
  if (!isAdmin(cfg, cq.from.id)) return answer("Só o admin pode fazer isso.");
  const [action, rawId] = (cq.data ?? "").split(":");
  const postId = Number(rawId);
  if (!Number.isInteger(postId)) return answer("?");

  if (action === "s") {
    const res = await triggerCollect(cfg);
    return answer(res.ok ? "🔎 Buscando… as prévias chegam em 1–2 minutos." : res.message);
  }

  if (action === "w") {
    await answer("Enviando o resumo…");
    await sendRoundup(cfg, db, postId);
    return;
  }
  if (action === "wd") return answer(await declineRoundup(cfg, db, postId));

  if (action === "p") {
    await answer("Enviando a enquete…");
    await sendPoll(cfg, db, postId);
    return;
  }
  if (action === "pd") return answer(await declinePoll(cfg, db, postId));
  if (action === "pa" || action === "pi") {
    const text = action === "pa" ? await applyPollWinner(cfg, db, postId) : await ignorePollWinner(db, postId);
    // The result message keeps the votes; only the buttons go.
    if (cq.message) {
      await tg(cfg.telegram.botToken, "editMessageReplyMarkup", { chat_id: cq.message.chat.id, message_id: cq.message.message_id, reply_markup: { inline_keyboard: [] } }).catch(() => {});
      await sendText(cfg.telegram.botToken, String(cq.message.chat.id), escapeHtml(text)).catch(() => {});
    }
    return answer(text);
  }

  if (action === "v") return answer(await requestVideo(cfg, db, postId));
  if (action === "g") return answer(await requestImage(cfg, db, postId, "force"));
  if (action === "o") return answer(await restoreStorePhoto(cfg, db, postId));

  if (action === "a") {
    const post = await getPost(db, postId);
    if (!post || post.status !== "pending") return answer("Esse post já foi processado.");
    await answer(cfg.queue.intervalMinutes > 0 ? "Aprovado ✅" : "Publicando…");
    await approvePost(cfg, db, postId);
  } else if (action === "n") {
    const post = await getPost(db, postId);
    if (!post || post.status !== "queued") return answer("Esse post não está na fila.");
    await answer("Publicando…");
    await publishNow(cfg, db, postId);
  } else if (action === "u") {
    await answer(await unschedulePost(cfg, db, postId));
  } else if (action === "t") {
    const post = await getPost(db, postId);
    if (!post || (post.status !== "failed" && post.status !== "partial")) return answer("Nada para reenviar.");
    await answer("Tentando de novo…");
    await retryPost(cfg, db, postId);
  } else if (action === "d") {
    await answer(await declinePost(cfg, db, postId));
  } else if (action === "e") {
    const post = await getPost(db, postId);
    if (!post || (post.status !== "pending" && post.status !== "queued")) return answer("Esse post já foi publicado.");
    await answer("Escreva o seu texto 👇");
    await tg(cfg.telegram.botToken, "sendMessage", {
      chat_id: cfg.telegram.adminChatId,
      text: ownTextPrompt(postId),
      reply_markup: { force_reply: true, input_field_placeholder: "Seu texto para o post" },
    });
  } else if (action === "r") {
    const post = await getPost(db, postId);
    if (!post || post.status !== "pending") return answer("Esse post já foi processado.");
    await answer("Gerando outro texto…");
    await regenerateCaption(cfg, db, post);
  } else {
    await answer("?");
  }
}

async function handleMessage(cfg: Config, db: Db, msg: TgMessage) {
  const token = cfg.telegram.botToken;
  const chatId = String(msg.chat.id);
  const text = msg.text?.trim() ?? "";
  const command = text.startsWith("/") ? (text.split(/\s+/)[0] ?? "").split("@")[0]?.toLowerCase() : undefined;

  // Anyone can ask for the chat id (to configure groups), everything else is admin-only.
  if (command === "/id") {
    await sendText(token, chatId, `Chat id: <code>${chatId}</code>${msg.from ? `\nSeu user id: <code>${msg.from.id}</code>` : ""}`);
    return;
  }
  if (!isAdmin(cfg, msg.from?.id)) return;

  // A photo's words come as its caption.
  const photo = largestPhoto(msg.photo);
  const words = text || (photo ? (msg.caption?.trim() ?? "") : "");
  const replied = msg.reply_to_message;

  // Reply to "couldn't read the page": price + name for that link, and maybe a photo
  // (with the reply, or already on the question when it came with the link).
  const question = replied?.text ?? replied?.caption;
  if (!command && isStoreAsk(question)) {
    const storeReply = words ? submissionFromReply(question, words) : undefined;
    if (storeReply) {
      await postFromLink(cfg, db, chatId, msg.message_id, { ...storeReply, photoFileId: photo ?? largestPhoto(replied?.photo) });
      return;
    }
    if (photo) {
      await sendText(token, chatId, "📷 Recebi a foto, mas preciso do preço e do nome na legenda dela. Responda a pergunta de novo com a foto e, na legenda, por ex.: <code>349,90 499,90 Echo Dot</code>");
      return;
    }
  }

  // Replying to a preview, or to the ✏️ prompt, with text replaces the post's text; with a photo, its picture.
  const promptedId = postIdFromOwnTextPrompt(replied?.text);
  const replyTo = replied && (words || photo) && !command
    ? promptedId
      ? await getPost(db, promptedId)
      : await findPostByPreview(db, chatId, replied.message_id)
    : undefined;
  if (replyTo) {
    const post = replyTo;
    if (post.status !== "pending" && post.status !== "queued") {
      await sendText(token, chatId, `Esse post já foi publicado, não dá mais para trocar ${photo ? "a foto" : "o texto"}.`);
      return;
    }
    if (photo) await useAdminPhoto(cfg, db, post, photo);
    if (words) {
      await updateCaption(db, post.id, truncate(words, 600), truncate(words, 150), "manual");
      const fresh = (await getPost(db, post.id)) as PostRow;
      // The reviewer had asked for this line: the post goes on as it would have (auto-approve rule).
      if (post.ai_model === NEEDS_ADMIN && fresh.status === "pending" && autoApproveOk(cfg, fresh)) {
        const msg = await approvePost(cfg, db, post.id, { auto: true });
        await sendText(token, chatId, `👍 Legenda salva. ${escapeHtml(msg)}`).catch(() => {});
      } else {
        await refreshPreview(cfg, fresh);
      }
    }
    await tg(token, "setMessageReaction", {
      chat_id: chatId,
      message_id: msg.message_id,
      reaction: [{ type: "emoji", emoji: "👍" }],
    }).catch(() => {});
    return;
  }

  // A product link sent to the bot in the admin chat becomes a preview.
  if (!command && chatId === cfg.telegram.adminChatId) {
    const body = text || msg.caption?.trim() || "";
    const subs = parseSubmissions(body, MAX_LINKS);
    // A photo with one link in its caption is that post's picture.
    if (photo && subs.length === 1) subs[0]!.photoFileId = photo;
    if (subs.length > INLINE_LINKS) {
      await tg(token, "setMessageReaction", { chat_id: chatId, message_id: msg.message_id, reaction: [{ type: "emoji", emoji: "👀" }] }).catch(() => {});
      await sendText(token, chatId, await requestLinkBatch(cfg, chatId, msg.message_id, body, subs.length));
      return;
    }
    // One by one: the Worker has ~30s and each link is a page read + AI caption.
    for (const sub of subs) await postFromLink(cfg, db, chatId, msg.message_id, sub);
    if (subs.length) return;
  }

  switch (command) {
    case "/cupom":
      await postCoupon(cfg, db, chatId, msg.message_id, text);
      return;
    case "/start":
    case "/ajuda":
    case "/help":
      await sendText(token, chatId, helpText(cfg), SEARCH_AGAIN);
      return;
    case "/pendentes": {
      const pending = await listPending(db);
      await sendText(
        token,
        chatId,
        pending.length
          ? `⏳ <b>${pending.length} pendente(s)</b>\n${pending.map((p) => `#${p.id} ${escapeHtml(truncate(p.title, 60))}`).join("\n")}\n\n${EDIT_HINT}`
          : "Nada pendente 🎉",
      );
      return;
    }
    case "/fila": {
      const queued = await listQueued(db);
      const now = new Date();
      await sendText(
        token,
        chatId,
        queued.length
          ? `🕒 <b>${queued.length} na fila</b>\n${queued
              .map((p) => `${p.scheduled_at ? formatSlot(new Date(p.scheduled_at), now) : "—"} · #${p.id} ${escapeHtml(truncate(p.title, 50))}`)
              .join("\n")}`
          : "Fila vazia.",
      );
      return;
    }
    case "/video": {
      const id = Number((text.split(/\s+/)[1] ?? "").replace("#", ""));
      await sendText(token, chatId, Number.isInteger(id) && id > 0 ? await requestVideo(cfg, db, id) : "Use assim: <code>/video 123</code> (o número do post).");
      return;
    }
    case "/link": {
      const name = inviteName(text.split(/\s+/).slice(1).join(" "));
      if (!name) {
        await sendText(token, chatId, "Use assim: <code>/link ig-bio</code> (um nome para a origem: ig-bio, tiktok-bio, site, x-bio…)");
        return;
      }
      if (!cfg.telegram.groupChatIds.length) {
        await sendText(token, chatId, "Nenhum grupo configurado em TELEGRAM_GROUP_IDS.");
        return;
      }
      const lines = (await createInviteLinks(cfg, name)).map((l) => `${l.group}: ${escapeHtml(l.link)}`);
      await sendText(token, chatId, `🔗 Link "<b>${escapeHtml(name)}</b>":\n${lines.join("\n")}\n\nQuem entrar por ele aparece no painel (Canais e origens) como "${escapeHtml(name)}".`);
      return;
    }
    case "/resumo":
      await proposeRoundup(cfg, db);
      return;
    case "/enquete": {
      const audience = /^x$/i.test(text.split(/\s+/)[1] ?? "") ? "x" : "groups";
      const result = await proposePoll(cfg, db, audience);
      // On success the preview itself is the answer.
      if (!result.startsWith("Enquete #")) await sendText(token, chatId, escapeHtml(result));
      return;
    }
    case "/buscar":
      await sendText(token, chatId, (await triggerCollect(cfg)).message);
      return;
  }
}

/** "/id" posted in a channel: the bot answers with the channel id (then you can delete both messages). */
async function handleChannelPost(cfg: Config, post: TgMessage): Promise<void> {
  const command = (post.text?.trim().split(/\s+/)[0] ?? "").split("@")[0]?.toLowerCase();
  if (command !== "/id") return;
  await sendText(cfg.telegram.botToken, String(post.chat.id), `Chat id: <code>${post.chat.id}</code>`);
}

export async function handleUpdate(cfg: Config, db: Db, update: TgUpdate): Promise<void> {
  try {
    if (update.callback_query) await handleCallback(cfg, db, update.callback_query);
    else if (update.chat_member) await handleChatMember(cfg, db, update.chat_member);
    else if (update.message) await handleMessage(cfg, db, update.message);
    else if (update.channel_post) await handleChannelPost(cfg, update.channel_post);
  } catch (error) {
    console.error("bot update failed", errorMessage(error));
    await sendText(cfg.telegram.botToken, cfg.telegram.adminChatId, `⚠️ Erro: ${escapeHtml(errorMessage(error))}`).catch(() => {});
  }
}
