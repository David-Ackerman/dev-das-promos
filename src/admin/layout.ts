import type { Config } from "../config.ts";
import { SCRIPT, STYLE } from "./assets.ts";
import { esc } from "./html.ts";
import { type Period, periodQuery, PRESETS } from "./period.ts";

export const TABS = [
  { path: "/admin", label: "Visão geral" },
  { path: "/admin/ofertas", label: "Ofertas" },
  { path: "/admin/canais", label: "Canais e origens" },
  { path: "/admin/categorias", label: "Categorias" },
  { path: "/admin/enquetes", label: "Enquetes" },
  { path: "/admin/saude", label: "Saúde" },
] as const;

export type TabPath = (typeof TABS)[number]["path"];

function page(cfg: Config, title: string, nonce: string, body: string): string {
  return `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${esc(title)} · ${esc(cfg.site.name)}</title>
<link rel="icon" href="data:,">
<style nonce="${nonce}">${STYLE}</style>
</head>
<body>
${body}
<script nonce="${nonce}">${SCRIPT}</script>
</body>
</html>`;
}

function dayLabel(day: string): string {
  return day.split("-").reverse().join("/");
}

function periodPicker(path: TabPath, p: Period): string {
  const links = PRESETS.map(
    (preset) => `<a href="${path}?periodo=${preset.key}"${p.key === preset.key ? ' aria-current="true"' : ""}>${preset.label}</a>`,
  ).join("");
  const range = p.from === p.to ? dayLabel(p.from) : `${dayLabel(p.from)} a ${dayLabel(p.to)}`;
  return `<div class="filters">
<nav class="presets" aria-label="Período">${links}</nav>
<form method="get" action="${path}" class="custom${p.key === "custom" ? " on" : ""}">
<input type="hidden" name="periodo" value="custom">
<label>De <input type="date" name="de" value="${p.from}" max="${p.today}" required></label>
<label>até <input type="date" name="ate" value="${p.to}" max="${p.today}" required></label>
<button>Aplicar</button>
</form>
<p class="range">${range} · horário de Brasília${p.to === p.today ? " · hoje ainda parcial" : ""}</p>
</div>${p.error ? `<p class="alert" role="alert">${esc(p.error)}</p>` : ""}`;
}

export function dashboardPage(cfg: Config, path: TabPath, p: Period, nonce: string, content: string): string {
  const query = esc(periodQuery(p));
  const current = TABS.find((t) => t.path === path)!;
  const tabs = TABS.map((t) => `<a href="${t.path}${query}"${t === current ? ' aria-current="page"' : ""}>${t.label}</a>`).join("");
  return page(
    cfg,
    current.label,
    nonce,
    `<header class="topbar">
<div class="inner">
<p class="brand">${esc(cfg.site.name)} <span>admin</span></p>
<nav class="tabs" aria-label="Seções">${tabs}</nav>
<form method="post" action="/admin/logout"><button>Sair</button></form>
</div>
</header>
<main>
<h1 class="sr">${current.label}</h1>
${periodPicker(path, p)}
${content}
</main>`,
  );
}

export function loginPage(cfg: Config, nonce: string, next: string, error?: string): string {
  return page(
    cfg,
    "Entrar",
    nonce,
    `<main class="login">
<form method="post" action="/admin/login" class="card">
<h1>${esc(cfg.site.name)} <span>admin</span></h1>
${error ? `<p class="alert" role="alert">${esc(error)}</p>` : ""}
<input type="hidden" name="next" value="${esc(next)}">
<label>Usuário<input name="user" autocomplete="username" autocapitalize="none" required autofocus></label>
<label>Senha<input name="password" type="password" autocomplete="current-password" required></label>
<button class="primary">Entrar</button>
</form>
</main>`,
  );
}

export function errorPage(cfg: Config, nonce: string): string {
  return page(
    cfg,
    "Erro",
    nonce,
    `<main class="login"><div class="card">
<h1>Não consegui carregar o painel</h1>
<p>Tente de novo em instantes. O motivo está nos logs do Worker.</p>
<p><a href="/admin">Tentar de novo</a></p>
</div></main>`,
  );
}
