import { renderInput } from "../preview.ts";
import { ensureWhatsAppConnected, relinkMessage, sendWhatsApp } from "../publishers/whatsapp.ts";
import { renderWhatsApp } from "../render.ts";
import { errorMessage } from "../util.ts";
import { roundupText } from "./roundup-text.ts";
import type { ChannelAdapter, RoundupAbility } from "./types.ts";

const MARKDOWN = { bold: (s: string) => `*${s}*`, italic: (s: string) => `_${s}_`, esc: (s: string) => s };

/** WHATSAPP_MODE: share = a button for the admin; evolution / zapi = a gateway sends (src/publishers/whatsapp.ts). */
export const whatsapp: ChannelAdapter & { roundup: RoundupAbility } = {
  key: "whatsapp",
  name: "WhatsApp",
  mode: ({ whatsapp: { mode } }) => (mode === "share" ? "manual" : mode === "off" ? "off" : "auto"),
  targets: (cfg) => (cfg.whatsapp.mode === "share" ? [""] : cfg.whatsapp.groupIds),
  render: (cfg, post, link) => renderWhatsApp(renderInput(cfg, post, link)),

  async send({ cfg }, target, post, link) {
    return { externalId: await sendWhatsApp(cfg.whatsapp, target, whatsapp.render(cfg, post, link), post.image_url) };
  },
  shareButton: (cfg, code) => ({ text: "📲 Enviar no WhatsApp", url: `${cfg.publicBaseUrl}/wa/${code}` }),

  // No `send`: the Top 10 only goes to WhatsApp by hand (/wr/:id), also with a gateway.
  roundup: {
    render: (cfg, posts, linkFor) => roundupText(cfg, posts, linkFor, MARKDOWN),
    shareButton: (cfg, id) => ({ text: "📲 Enviar no WhatsApp", url: `${cfg.publicBaseUrl}/wr/${id}` }),
  },

  /** Evolution: reconnects a dropped session now, or says it needs a QR scan, instead of finding out post by post. */
  async healthCheck(cfg, log) {
    const { mode, evolution } = cfg.whatsapp;
    if (mode !== "evolution" || !evolution) return undefined;
    const state = await ensureWhatsAppConnected(cfg.whatsapp).catch((e: unknown) => `erro: ${errorMessage(e)}`);
    if (state !== "open") return `${relinkMessage(evolution)} (estado: ${state})`;
    log("WhatsApp (Evolution): connected");
    return undefined;
  },
};
