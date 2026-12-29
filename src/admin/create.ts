import type { Config } from "../config.ts";
import { action } from "./today.ts";

/** /admin/criar: what the bot does by message, as forms. Previews and questions arrive in Telegram as always. */
export function createView(cfg: Config): string {
  const byId = (act: string, label: string, kind = "") =>
    `<button name="do" value="${act}${kind ? `:${kind}` : ""}"${kind ? ` data-confirm="Publicar no Instagram (${label})?"` : ""}>${label}</button>`;
  const ig = cfg.instagram.ready
    ? `${byId("instagram", "Story", "story")}${byId("instagram", "Feed", "feed")}${byId("instagram", "Reel", "reel")}`
    : "";
  return `<div class="layout">
<section class="card"><h2>Ofertas por link</h2>
<p class="note">Um link de afiliado por linha, até 20. Se quiser, com preço e nome depois: <code>link 349,90 499,90 Echo Dot</code></p>
<form method="post" action="/admin/criar" class="fields"><input type="hidden" name="do" value="links">
<label>Links<textarea name="text" rows="6" maxlength="6000" required></textarea></label>
<button class="primary">Criar prévias</button></form></section>

<section class="card"><h2>Cupom</h2>
<p class="note">Os números saem como você escrever</p>
<form method="post" action="/admin/criar" class="fields"><input type="hidden" name="do" value="coupon">
<label>Código, link, desconto e validade<textarea name="text" rows="6" maxlength="1000" placeholder="PROMO10 https://… 10% mínimo 100 validade 31/12" required></textarea></label>
<button class="primary">Criar cupom</button></form></section>

<section class="card"><h2>Pedir ao robô</h2>
<p class="note">O resultado chega no Telegram para você aprovar</p>
<div class="acts big">${action("search", "Buscar ofertas agora")}${action("roundup", "Montar Top 10")}${action("poll", "Enquete dos grupos", { kind: "groups" })}${action("poll", "Enquete do X", { kind: "x" })}</div></section>

<section class="card"><h2>Mídia de uma oferta</h2>
<p class="note">Imagem: só antes de publicar. Vídeo e amostra chegam no Telegram${ig ? "; Story, Feed e Reel publicam no Instagram" : ""}.</p>
<form method="post" action="/admin/acao" class="fields">
<label>Número da oferta<input name="id" inputmode="numeric" pattern="#?[0-9]{1,9}" placeholder="1050" required></label>
<div class="acts big">${byId("image", "Nova imagem")}${byId("video", "Vídeo")}${byId("ig-preview", "Amostra Instagram")}${ig}</div></form></section>

<section class="card"><h2>Link de convite</h2>
<p class="note">Um link com nome para cada lugar onde você divulga: Resultados mostra de onde vieram os inscritos</p>
<form method="post" action="/admin/criar" class="fields"><input type="hidden" name="do" value="invite">
<label>Nome<input name="text" maxlength="32" placeholder="ig-bio" required></label>
<button class="primary">Criar link</button></form></section>
</div>`;
}
