import type { Config } from "../config.ts";
import type { InstagramStatus } from "../instagram-token.ts";
import { readSetting, SETTINGS, type SettingKey } from "../settings.ts";
import { COLLECT_HOURS } from "../schedule.ts";
import { esc, usd } from "./html.ts";

/** The forms of /admin/ajustes; each saves only its own keys. */
export const GROUPS = {
  postagem: ["queue_interval", "queue_start", "queue_end", "quiet_on", "quiet_start", "quiet_end", "summary_on", "summary_hour"],
  instagram: ["ig_on", "ig_stories", "ig_feed", "ig_reels", "ig_start", "ig_end", "ig_carousel", "ig_carousel_hour"],
  x: ["x_on", "x_daily", "x_gap", "x_start", "x_end"],
  whatsapp: ["whatsapp_on"],
} satisfies Record<string, SettingKey[]>;
export type Group = keyof typeof GROUPS;
export const isGroup = (name: string): name is Group => Object.hasOwn(GROUPS, name);

export function adjustView(cfg: Config, status: InstagramStatus): string {
  const toggle = (key: SettingKey, label: string) => `<label class="check"><input type="checkbox" name="${key}"${readSetting(cfg, key) ? " checked" : ""}> ${label}</label>`;
  const number = (key: SettingKey, label: string, unit = "") => {
    const s = SETTINGS[key] as { min: number; max: number };
    return `<label>${label}<span class="unit"><input type="number" name="${key}" value="${readSetting(cfg, key)}" min="${s.min}" max="${s.max}" required>${unit ? ` ${unit}` : ""}</span></label>`;
  };
  const form = (group: Group, title: string, note: string, body: string) => `<section class="card" id="${group}"><h2>${title}</h2><p class="note">${note}</p>
<form method="post" action="/admin/ajustes" class="fields"><input type="hidden" name="grupo" value="${group}">${body}<button class="primary">Salvar</button></form></section>`;

  const until = status.expiresAt ? new Date(status.expiresAt) : undefined;
  const expires = until && !Number.isNaN(until.getTime()) ? `, acesso até ${until.toISOString().slice(0, 10).split("-").reverse().join("/")} (renova sozinho)` : "";
  const igNote = !cfg.instagram.ready
    ? "Não conectado"
    : status.error
      ? `Com erro: ${esc(status.error)}`
      : status.username
        ? `Conectado: @${esc(status.username)}${expires}`
        : "Acesso configurado; a conta aparece aqui depois da primeira publicação";
  const howTo = cfg.instagram.ready
    ? ""
    : `<ol class="steps"><li>No app do Instagram, mude a conta para profissional (Criador ou Empresa).</li>
<li>Em developers.facebook.com, crie um app com o produto Instagram e abra "API setup with Instagram business login".</li>
<li>Adicione a sua conta e toque em "Generate token", com permissão para publicar conteúdo.</li>
<li>No GitHub, salve o token como o secret <code>INSTAGRAM_ACCESS_TOKEN</code> e rode o deploy.</li></ol>`;
  const xMode: Record<string, string> = { off: "desligado (X_MODE)", share: "manual: você posta pelo botão" };
  const wa = cfg.whatsapp.mode;
  return `<div class="layout">
${form(
  "postagem",
  "Postagem",
  `Busca automática às ${COLLECT_HOURS.map((h) => `${h}h`).join(", ")}, horário de Brasília`,
  `${number("queue_interval", "Intervalo mínimo entre ofertas", "min")}
<div class="pair">${number("queue_start", "Posta das", "h")}${number("queue_end", "até", "h")}</div>
<p class="note">Intervalo 0 = sem fila: a oferta sai assim que você aprova.</p>
${toggle("quiet_on", "Sem som no Telegram de madrugada")}
<div class="pair">${number("quiet_start", "Sem som das", "h")}${number("quiet_end", "até", "h")}</div>
${toggle("summary_on", "Resumo do dia no meu Telegram")}
${number("summary_hour", "Hora do resumo", "h")}`,
)}
${form(
  "instagram",
  "Instagram",
  igNote,
  `${howTo}${toggle("ig_on", "Publicar sozinho")}
<div class="pair">${number("ig_stories", "Stories por dia")}${number("ig_feed", "Feed por dia")}${number("ig_reels", "Reels por dia")}</div>
<div class="pair">${number("ig_start", "Publica das", "h")}${number("ig_end", "até", "h")}</div>
<p class="note">Espalhados pelo horário, com as ofertas de maior desconto das últimas 24 horas.</p>
${toggle("ig_carousel", "Carrossel Achados do dia")}
${number("ig_carousel_hour", "Hora do carrossel", "h")}`,
)}
${form(
  "x",
  "X",
  cfg.x.credentials ? `Chaves configuradas · modo ${esc(cfg.x.mode)} · teto de ${usd(cfg.x.monthlyBudgetUsd)} por mês no modo thread` : `Sem chaves da API · ${xMode[cfg.x.mode] ?? `modo ${esc(cfg.x.mode)}`}`,
  `${toggle("x_on", "Publicar sozinho no X")}
<div class="pair">${number("x_daily", "Posts por dia")}${number("x_gap", "Intervalo", "min")}</div>
<div class="pair">${number("x_start", "Posta das", "h")}${number("x_end", "até", "h")}</div>
<p class="note">Fora do limite ou do horário, a oferta sai nos outros canais e pula o X.</p>`,
)}
${form(
  "whatsapp",
  "WhatsApp",
  wa === "off" ? "Desligado (WHATSAPP_MODE)" : wa === "share" ? "Manual: você envia pelo botão" : `Automático (${esc(wa)}) · ${cfg.whatsapp.groupIds.length} ${cfg.whatsapp.groupIds.length === 1 ? "destino" : "destinos"}`,
  toggle("whatsapp_on", "Enviar ofertas ao WhatsApp"),
)}
</div>`;
}
