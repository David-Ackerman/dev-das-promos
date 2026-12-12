import { activeCampaign, type Config } from "../config.ts";
import type { PostRow } from "../types.ts";
import { brl, truncate } from "../util.ts";

/** Header and subtitle: "Top 10 da semana", or "Top 10 do 11.11" during a campaign. */
function heading(cfg: Config, count: number): { title: string; subtitle: string } {
  const campaign = activeCampaign(cfg);
  if (campaign) {
    const name = campaign.tag.split(/\s+/)[0]!;
    return { title: `Top ${count} do ${name}`, subtitle: `${campaign.tag}: as ofertas mais clicadas até agora 👇` };
  }
  return { title: `Top ${count} da semana`, subtitle: "As promoções que mais bombaram nos últimos 7 dias 👇" };
}

function priceText(post: PostRow): string {
  return post.discount_pct > 0 ? `${brl(post.price_cents)} (-${post.discount_pct}%)` : brl(post.price_cents);
}

/** The weekly Top 10, written with a channel's own formatting. */
export function roundupText(
  cfg: Config,
  posts: PostRow[],
  linkFor: (post: PostRow) => string,
  fmt: { bold: (s: string) => string; italic: (s: string) => string; esc: (s: string) => string },
): string {
  const { title, subtitle } = heading(cfg, posts.length);
  const items = posts.map(
    (p, i) => `${i + 1}. ${fmt.bold(fmt.esc(p.short_title || truncate(p.title, 80)))} — ${priceText(p)}\n👉 ${fmt.esc(linkFor(p))}`,
  );
  return [
    `🔥 ${fmt.bold(fmt.esc(title))}`,
    fmt.esc(subtitle),
    "",
    items.join("\n\n"),
    "",
    fmt.italic("Os preços podem ter mudado desde a postagem."),
    cfg.footer ? fmt.italic(fmt.esc(cfg.footer)) : "",
  ]
    .join("\n")
    .trim();
}
