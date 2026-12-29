import { trackAiCalls } from "../ai/track.ts";
import { createInviteLinks, handleAdminText, inviteName, MAX_LINKS, requestImage, requestVideo, triggerCollect } from "../bot.ts";
import type { Config } from "../config.ts";
import type { Db } from "../db.ts";
import { isInstagramKind, previewInstagram, requestInstagram, retryInstagram } from "../instagram.ts";
import { proposePoll } from "../polls.ts";
import { approvePost, declinePost, publishNext, publishNow, reschedulePost, retryPost, unschedulePost } from "../publish.ts";
import { saveSetting } from "../repo.ts";
import { proposeRoundup } from "../roundup.ts";
import { parseLocalTime } from "../schedule.ts";
import { parseSettingsForm, SEARCH_STORES } from "../settings.ts";
import { plain } from "./html.ts";
import { GROUPS, isGroup } from "./adjust.ts";

/** Longer than this and the page comes back first; the work goes on (waitUntil) and Telegram tells the end. */
const ANSWER_WITHIN_MS = 8_000;

export interface Ctx {
  waitUntil(promise: Promise<unknown>): void;
}

/** Runs to the end even if the browser goes away: a post must never stop halfway through its channels. */
async function finish(ctx: Ctx, work: Promise<string>): Promise<string> {
  const safe = work.catch((error: unknown) => {
    console.error("admin action failed", error);
    return "Não deu certo. O motivo está nos logs do Worker.";
  });
  ctx.waitUntil(safe);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<string>((resolve) => {
    timer = setTimeout(() => resolve("Ainda em andamento: atualize a página em alguns segundos."), ANSWER_WITHIN_MS);
  });
  const message = await Promise.race([safe, late]);
  clearTimeout(timer);
  return plain(message);
}

async function act(cfg: Config, db: Db, form: URLSearchParams): Promise<string> {
  // A row of buttons shares one form: "instagram:reel".
  const [name = "", inline] = (form.get("do") ?? "").split(":");
  const kind = inline ?? form.get("kind") ?? "";
  const id = Number((form.get("id") ?? "").trim().replace(/^#/, ""));
  switch (name) {
    case "pause":
      await saveSetting(db, "paused", true);
      return "Publicações pausadas.";
    case "resume":
      await saveSetting(db, "paused", false);
      return "Publicações retomadas: a fila volta a sair em até 5 minutos.";
    case "next":
      return publishNext(cfg, db);
    case "search":
      return (await triggerCollect(cfg)).message;
    case "roundup":
      return proposeRoundup(cfg, db);
    case "poll":
      return proposePoll(cfg, db, kind === "x" ? "x" : "groups");
    case "store": {
      if (!(SEARCH_STORES as readonly string[]).includes(kind)) return "Loja desconhecida.";
      const off = cfg.control.storesOff;
      const next = off.includes(kind) ? off.filter((s) => s !== kind) : [...off, kind];
      await saveSetting(db, "stores_off", next);
      return next.includes(kind) ? "Loja desligada: a próxima busca pula ela." : "Loja ligada: entra na próxima busca.";
    }
  }
  if (!Number.isInteger(id) || id <= 0 || id > 999_999_999) return "Diga o número da oferta.";
  switch (name) {
    case "approve":
      return approvePost(cfg, db, id);
    case "decline":
      return declinePost(cfg, db, id);
    case "now":
      return publishNow(cfg, db, id);
    case "unschedule":
      return unschedulePost(cfg, db, id);
    case "reschedule": {
      const at = parseLocalTime(form.get("at") ?? "");
      return at ? reschedulePost(cfg, db, id, at) : "Não entendi esse horário.";
    }
    case "retry":
      return retryPost(cfg, db, id);
    case "image":
      return requestImage(cfg, db, id, "force");
    case "video":
      return requestVideo(cfg, db, id);
    case "ig-preview":
      return previewInstagram(cfg, db, id);
    case "ig-retry":
      return retryInstagram(cfg, db, id);
    case "instagram":
      return isInstagramKind(kind) && kind !== "carousel" ? requestInstagram(cfg, db, kind, id) : "Formato desconhecido.";
  }
  return "Ação desconhecida.";
}

async function create(cfg: Config, db: Db, form: URLSearchParams): Promise<string> {
  const text = (form.get("text") ?? "").trim();
  if (!text) return "Faltou preencher.";
  switch (form.get("do")) {
    case "links":
      // A bot command typed here would run as one: this box is only for links.
      if (text.startsWith("/") || !/https?:\/\//i.test(text)) return "Cole pelo menos um link que comece com https://.";
      await handleAdminText(cfg, db, text);
      return `Links lidos: as prévias (ou perguntas de preço) estão no Telegram. No máximo ${MAX_LINKS} por vez.`;
    case "coupon":
      await handleAdminText(cfg, db, `/cupom ${text.replace(/^\/cupom\s*/i, "")}`);
      return "Cupom enviado: a prévia (ou o que faltou) está no Telegram.";
    case "invite": {
      const name = inviteName(text);
      if (!name) return "Use letras, números e hífen no nome.";
      if (!cfg.telegram.groupChatIds.length) return "Nenhum grupo configurado em TELEGRAM_GROUP_IDS.";
      const links = await createInviteLinks(cfg, name);
      return `Link "${name}": ${links.map((l) => l.link).join("  ")}`;
    }
  }
  return "Ação desconhecida.";
}

/** Saves one form of /admin/ajustes. */
async function adjust(cfg: Config, db: Db, form: URLSearchParams): Promise<string> {
  const group = form.get("grupo") ?? "";
  if (!isGroup(group)) return "Formulário desconhecido.";
  const parsed = parseSettingsForm(cfg, form, GROUPS[group]);
  if ("error" in parsed) return `Não salvei. ${parsed.error}`;
  for (const [key, value] of Object.entries(parsed.values)) await saveSetting(db, key, value);
  return "Ajustes salvos.";
}

/** POST /admin/acao, /admin/criar and /admin/ajustes, already signed in and from our own page. Returns what to tell the admin. */
export async function runAction(cfg: Config, db: Db, path: string, form: URLSearchParams, ctx: Ctx): Promise<string> {
  const tracked = trackAiCalls(cfg, db, "worker", (saving) => ctx.waitUntil(saving));
  const work = path === "/admin/ajustes" ? adjust(cfg, db, form) : path === "/admin/criar" ? create(tracked.cfg, db, form) : act(tracked.cfg, db, form);
  return finish(ctx, work);
}
