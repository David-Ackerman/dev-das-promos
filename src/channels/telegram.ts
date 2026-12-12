import { renderInput } from "../preview.ts";
import { renderTelegram } from "../render.ts";
import { CAPTION_LIMIT, editAnyMessage, sendPost, sendText, visibleLength } from "../telegram.ts";
import { escapeHtml, truncate } from "../util.ts";
import { roundupText } from "./roundup-text.ts";
import type { ChannelAdapter, RoundupAbility } from "./types.ts";

const HTML = { bold: (s: string) => `<b>${s}</b>`, italic: (s: string) => `<i>${s}</i>`, esc: escapeHtml };

/** Groups and channels of TELEGRAM_GROUP_IDS: one tracked link per group, so we can compare them. */
export const telegram: ChannelAdapter & { roundup: RoundupAbility } = {
  key: "telegram",
  name: "Telegram",
  mode: (cfg) => (cfg.telegram.groupChatIds.length ? "auto" : "off"),
  targets: (cfg) => cfg.telegram.groupChatIds,
  render: (cfg, post, link) => renderTelegram(renderInput(cfg, post, link)),

  async send({ cfg }, target, post, link) {
    const { messageId } = await sendPost(cfg.telegram.botToken, target, telegram.render(cfg, post, link), post.image_url);
    return { externalId: String(messageId) };
  },

  async markEnded(cfg, { target, externalId }, banner, post, link) {
    let html = `${banner}\n\n${telegram.render(cfg, post, link)}`;
    if (post.image_url && visibleLength(html) > CAPTION_LIMIT) {
      html = `${banner}\n\n🛍️ <b>${escapeHtml(truncate(post.title, 110))}</b>`;
    }
    await editAnyMessage(cfg.telegram.botToken, target, Number(externalId), html, Boolean(post.image_url));
  },

  roundup: {
    render: (cfg, posts, linkFor) => roundupText(cfg, posts, linkFor, HTML),
    async send(cfg, target, text) {
      await sendText(cfg.telegram.botToken, target, text);
    },
  },
};
