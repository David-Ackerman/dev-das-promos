import { CHANNELS } from "./channels/index.ts";
import { telegram } from "./channels/telegram.ts";
import type { ChannelKey } from "./channels/types.ts";
import { whatsapp } from "./channels/whatsapp.ts";
import { activeCampaign, type Config } from "./config.ts";
import type { Db } from "./db.ts";
import { shareUrl } from "./publishers/whatsapp.ts";
import { goUrl } from "./render.ts";
import {
  createRoundup,
  getOrCreateLink,
  getPostsByIds,
  getRoundup,
  setRoundupPreview,
  topDealsForRoundup,
  transitionRoundup,
} from "./repo.ts";
import { editPost, type Keyboard, sendText } from "./telegram.ts";
import type { PostRow } from "./types.ts";
import { errorMessage, escapeHtml } from "./util.ts";

/**
 * Weekly "Top 10": the deals people clicked most in the last 7 days that are
 * still live, as one easy-to-forward message. The admin approves it like a
 * post; each group gets its own tracked links.
 */
const MIN_DEALS = 3;

/** How the admin sees it, and the Telegram groups get it. */
export const roundupTelegram = telegram.roundup.render;

function previewKeyboard(id: number): Keyboard {
  return [
    [
      { text: "✅ Enviar nos grupos", callback_data: `w:${id}` },
      { text: "❌ Descartar", callback_data: `wd:${id}` },
    ],
  ];
}

/** Weekly cron and /resumo: builds the roundup and sends it to the admin for approval. */
export async function proposeRoundup(cfg: Config, db: Db): Promise<string> {
  // During a campaign: only what was posted today (it runs at 12h and 19h).
  const ids = await topDealsForRoundup(db, activeCampaign(cfg) ? 1 : 7, 10);
  if (ids.length < MIN_DEALS) {
    const msg = `Poucas promoções ativas no período para o resumo (${ids.length}; preciso de ${MIN_DEALS}).`;
    await sendText(cfg.telegram.botToken, cfg.telegram.adminChatId, msg);
    return msg;
  }
  const id = await createRoundup(db, ids);
  const posts = await getPostsByIds(db, ids);
  const html = `📝 <b>Resumo #${id}</b> · prévia\n➖➖➖➖➖➖\n${roundupTelegram(cfg, posts, () => `${cfg.publicBaseUrl}/go/•••••••`)}`;
  const msg = await sendText(cfg.telegram.botToken, cfg.telegram.adminChatId, html, previewKeyboard(id));
  await setRoundupPreview(db, id, cfg.telegram.adminChatId, msg.message_id);
  return `Resumo #${id} com ${posts.length} promoções enviado para aprovação.`;
}

/** Each target's own tracked link for every deal in the list. */
async function roundupLinks(cfg: Config, db: Db, posts: PostRow[], channel: ChannelKey, target: string): Promise<(post: PostRow) => string> {
  const codes = new Map<number, string>();
  for (const p of posts) codes.set(p.id, await getOrCreateLink(db, p.id, channel, target));
  return (p) => goUrl(cfg, codes.get(p.id)!);
}

/** ✅ on the roundup preview. Safe to tap twice: the pending -> sent gate lets one through. */
export async function sendRoundup(cfg: Config, db: Db, id: number): Promise<string> {
  if (!(await transitionRoundup(db, id, "pending", "sent"))) return "Esse resumo já foi processado.";
  const roundup = (await getRoundup(db, id))!;
  const posts = await getPostsByIds(db, roundup.post_ids);
  const sentTo: string[] = [];
  const failed: string[] = [];
  const keyboard: Keyboard = [];
  for (const ch of CHANNELS) {
    const mode = ch.mode(cfg);
    if (!ch.roundup || mode === "off") continue;
    if (mode === "manual") {
      if (ch.roundup.shareButton) keyboard.push([ch.roundup.shareButton(cfg, id)]);
      continue;
    }
    if (!ch.roundup.send) continue;
    const ok: string[] = [];
    for (const target of ch.targets(cfg)) {
      try {
        await ch.roundup.send(cfg, target, ch.roundup.render(cfg, posts, await roundupLinks(cfg, db, posts, ch.key, target)));
        ok.push(target);
      } catch (error) {
        failed.push(`${target}: ${errorMessage(error)}`);
      }
    }
    if (ok.length) sentTo.push(`${ch.name} ${ok.join(", ")}`);
  }
  const lines = [
    sentTo.length ? `Enviado: ${sentTo.join(", ")}` : "",
    failed.length ? `Falhou: ${failed.join(" | ")}` : "",
  ].filter(Boolean);
  if (roundup.preview_chat_id && roundup.preview_message_id) {
    const html = `✅ <b>Resumo #${id} enviado</b>${lines.length ? `\n<i>${escapeHtml(lines.join("\n"))}</i>` : ""}\n➖➖➖➖➖➖\n${roundupTelegram(cfg, posts, () => `${cfg.publicBaseUrl}/go/•••••••`)}`;
    await editPost(cfg.telegram.botToken, roundup.preview_chat_id, Number(roundup.preview_message_id), false, html, keyboard).catch(() => {});
  }
  return failed.length && !sentTo.length ? "Falhou ao enviar 😕" : "Resumo enviado! 🚀";
}

/** ❌ on the roundup preview. */
export async function declineRoundup(cfg: Config, db: Db, id: number): Promise<string> {
  if (!(await transitionRoundup(db, id, "pending", "declined"))) return "Esse resumo já foi processado.";
  const roundup = (await getRoundup(db, id))!;
  if (roundup.preview_chat_id && roundup.preview_message_id) {
    await editPost(cfg.telegram.botToken, roundup.preview_chat_id, Number(roundup.preview_message_id), false, `❌ <b>Resumo #${id} descartado</b>`, []).catch(() => {});
  }
  return "Descartado.";
}

/** GET /wr/:id: WhatsApp with the roundup written, WhatsApp-tracked links. */
export async function roundupWhatsAppUrl(cfg: Config, db: Db, id: number): Promise<string | undefined> {
  const roundup = await getRoundup(db, id);
  if (!roundup || roundup.status !== "sent") return undefined;
  const posts = await getPostsByIds(db, roundup.post_ids);
  return shareUrl(whatsapp.roundup.render(cfg, posts, await roundupLinks(cfg, db, posts, whatsapp.key, "")));
}
