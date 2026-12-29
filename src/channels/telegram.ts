import { renderInput } from "../preview.ts";
import { renderTelegram } from "../render.ts";
import { inHours } from "../schedule.ts";
import { CAPTION_LIMIT, editAnyMessage, sendPost, sendText, tg, visibleLength } from "../telegram.ts";
import { escapeHtml, truncate } from "../util.ts";
import { roundupText } from "./roundup-text.ts";
import type { ChannelAdapter, PollAbility, RoundupAbility } from "./types.ts";

const HTML = { bold: (s: string) => `<b>${s}</b>`, italic: (s: string) => `<i>${s}</i>`, esc: escapeHtml };

/** Groups and channels of TELEGRAM_GROUP_IDS: one tracked link per group, so we can compare them. */
export const telegram: ChannelAdapter & { roundup: RoundupAbility; poll: PollAbility } = {
  key: "telegram",
  name: "Telegram",
  mode: (cfg) => (cfg.telegram.groupChatIds.length ? "auto" : "off"),
  targets: (cfg) => cfg.telegram.groupChatIds,
  render: (cfg, post, link) => renderTelegram(renderInput(cfg, post, link)),

  async send({ cfg }, target, post, link) {
    const { messageId } = await sendPost(cfg.telegram.botToken, target, telegram.render(cfg, post, link), post.image_url, undefined, {
      silent: cfg.control.quiet.on && inHours(new Date(), cfg.control.quiet),
    });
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

  // Anonymous (the only kind channels allow). Telegram can't close a poll days later by
  // itself, so the bot stops it when it's due, and stopPoll answers with the final count.
  poll: {
    audience: "groups",
    async send({ cfg }, target, poll) {
      const msg = await tg<{ message_id: number }>(cfg.telegram.botToken, "sendPoll", {
        chat_id: target,
        question: poll.question,
        options: poll.options.map((text) => ({ text })),
        is_anonymous: true,
      });
      return String(msg.message_id);
    },
    async results({ cfg }, target, externalId) {
      const poll = await tg<{ options: { voter_count: number }[] }>(cfg.telegram.botToken, "stopPoll", { chat_id: target, message_id: Number(externalId) });
      return poll.options.map((o) => o.voter_count);
    },
  },
};
