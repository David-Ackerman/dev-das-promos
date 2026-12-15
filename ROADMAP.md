# Roadmap

What's left to do, in order. Product ideas come from [docs/GROWTH.md](docs/GROWTH.md) §7;
search/AI steps from [docs/AI-DISCOVERY.md](docs/AI-DISCOVERY.md). Effort: S ≤ half a day,
M 1–2 days, L 3+ days. 👤 = only the owner can do it.

## 1. Before making the repo public

- [ ] 👤 Move `AMAZON_CLIENT_ID`, `TELEGRAM_ADMIN_CHAT_ID` and `TELEGRAM_GROUP_IDS`
      from **Variables** to **Secrets** (GitHub → Settings → Environments → production).
      Variables are readable in public workflow logs; secrets are masked.
- [ ] 👤 Restrict the `production` environment to the `main` branch (Deployment
      branches → Selected branches → `main`), so a fork or PR can never deploy or read secrets.
- [ ] 👤 Settings → Actions → "Require approval for all outside collaborators" for fork PRs.
- [ ] 👤 Decide on `AMAZON_SCRAPE`: the search-page reader is visible in public code.
      Keep it off, or accept that anyone (Amazon included) can read it.
- [ ] 👤 Decide whether `docs/GROWTH.md` (the marketing plan) should be public.
- [x] MIT license for the code; name, logo and artwork reserved (`LICENSE`, README).

## 2. Ship what's in the working tree (S, next)

Category pages, admin photos and weekly polls are built and reviewed but not committed or deployed.

- [ ] Run `npm test` once with `TEST_DATABASE_URL` (a real Postgres): the new SQL
      (`categoryDeals`, `setAdminPhoto`, the poll queries) has only run against test doubles.
- [ ] Commit as three commits (category pages · admin photos · weekly polls).
- [ ] Run the **migrate** workflow (adds `018_polls`, `019_post_admin_photo`), *then* deploy the Worker.
- [ ] 👤 Smoke test on the real bot: `/categoria/ssd`; a photo with a blocked Amazon link;
      `/enquete` and `/enquete x` (then ❌ both, or let them run as the first week's polls).
- [ ] 👤 Optional settings: `POLL_GROUPS_AT`, `POLL_X_AT` (`off` turns one off),
      `POLL_*_HOURS`, `POLL_WINNER_DAYS`; check `X_READ_COST_USD` against X's console.

## 3. Clean up the repo (S)

- [ ] Stop tracking `.pnpm-store/v11/index.db` and `.agents/`; add both to `.gitignore`.
- [ ] Pick one package manager. Workflows use **npm**: drop `pnpm-lock.yaml` and
      `pnpm-workspace.yaml`, or switch the workflows to pnpm.
- [x] Commit the SEO / AI-discovery work (deal pages, sitemap, feed, `llms.txt`, MCP, JSON API).

## 4. Get found by Google, Bing and AI assistants (owner steps)

- [ ] 👤 Buy a custom domain (e.g. `devdaspromos.com.br`), add it as a Worker custom
      domain, set `PUBLIC_BASE_URL`. Do this first so every submitted URL is final.
- [ ] 👤 Set `INDEXNOW_KEY`, `GOOGLE_SITE_VERIFICATION`, `BING_SITE_VERIFICATION`.
- [ ] 👤 Google Search Console + Bing Webmaster Tools: verify, submit `/sitemap.xml`
      (it now lists the category pages too).
- [ ] 👤 Update the URLs in `server.json` and list the MCP server in the registry.
- [ ] 👤 Create the "Dev das Promos" GPT using `/openapi.json`.
- [ ] 👤 Submit `/feed.xml` to Feedly and Inoreader.

## 5. Product: next features

| # | Feature | Why | Effort |
|---|---|---|---|
| 1 | **Member referral links + monthly ranking** (`/convite`, `/ranking`, "Hall da Fama" with admin ✅) | Cheapest way to get new members; join tracking already exists | M |
| 2 | **Keyword and category alerts by DM** (`/alerta ssd 1tb`, `/alerta categoria monitores`, `/alertas`, `/parar`). Categories make the second form free: `categoryOf` already tags every deal | Keeps people who mute the feed; gets them to start the bot | M |
| 3 | 🆕 **Categories for AI agents and feed readers**: a `categoria` filter on `/api/ofertas` and the MCP `search_deals` tool, and `/categoria/:slug/feed.xml` | "Ofertas de SSD" asked to ChatGPT/Claude can answer from one niche; RSS per niche for Feedly users | S |
| 4 | 🆕 **Poll results in `/stats`**: votes per week and audience, votes ÷ members as an engagement number, the active winners and until when | Tells whether the polls are worth keeping, next to clicks and joins | S |
| 5 | 🆕 **"Top da categoria" after a groups' poll**: when the admin applies a winner, propose (with ✅) a short Top 5 of that category's live deals, linking to `/categoria/:slug` | Closes the loop: members see their vote change the feed the same day, and the category page gets traffic | S |
| 6 | **X weekly Top 3 thread + link-mode A/B test** | Learn if link-in-reply is worth the cost, within the $10/month budget | S |
| 7 | 🆕 **Stronger X priority, opt-in** (`X_POLL_RESERVED_SLOTS=1`): hold that many of X's daily slots for the X poll winner until a set hour, then release them. Only if the soft priority (Shopee extra slots only) shows little effect in `/stats` | The shipped rule changes little when the winner's deals come from Amazon / Mercado Livre | S |
| 8 | **Small copy items in renders** (disclosure, CTA lines) | Compliance and conversion | S |
| 9 | 🆕 **Price strip on the admin's photo, on request** (a 🏷️ button: the photo as sent, with the brand strip and price under it, like the AI scenes) | Blocked-Amazon posts look like the rest of the feed, without touching the photo itself | M |
| 10 | **Branded image cards: the rest.** The card with logo, price and store is shipped for the AI-scene and cut-out paths (`src/jobs/brand-art.ts`); still open: a 1200×675 version for X | Better-looking posts on X | M |
| 11 | 🆕 **WhatsApp poll votes** through the Evolution webhook (`messages.update` poll votes), so the groups' result counts WhatsApp too. Spike first: the gateways' vote events are not reliable today | WhatsApp members vote, but only Telegram is counted | M |

## 6. Technical debt and known limits (from the December review)

- [ ] **Sitemap inside the Worker's CPU.** `categoryOf` is now ~15× faster (word index
      built once) and the sitemap only reads the newest 500 deals for categories, but the
      sitemap still slugifies up to 5000 deal URLs per request. Cache it (Cache API, ~15 min)
      or split it into a sitemap index (`sitemap-deals-1.xml`…) before passing ~3000 deals. S
- [ ] **Link creation on public pages.** Home, deal and category pages create each missing
      "web" link one query at a time (`getOrCreateLink`); a new `?src=` on a busy page costs
      many Neon subrequests (category pages are capped at 24 live cards for now). One
      `INSERT … SELECT … ON CONFLICT DO NOTHING RETURNING` per page. S
- [ ] **A typo in an optional setting stops the Worker** (`POLL_*_AT`, `CAMPAIGN_UNTIL`…
      throw in `loadConfig`, so the site and the bot go down until the next deploy).
      Validate the config in the deploy workflow before `wrangler deploy`, so a bad value
      fails the deploy instead of production. S
- [ ] **Flow tests in CI.** The real-Postgres tests skip without `TEST_DATABASE_URL`;
      run them in CI with a `postgres` service container. S
- [ ] **Poll sends aren't retried per place.** A group that fails when the poll goes out
      is reported and skipped (one poll a week); stuck polls and failed counts are
      recovered automatically. Revisit only if it happens. —

## 7. Amazon

- [ ] 👤 When the Associates account gets **Creators API** access, set the API keys
      and confirm `/buscar` returns Amazon deals; then turn `AMAZON_SCRAPE` off.
- [ ] Until then: keep sending links from the app (auto-tagged) and use the
      one-reply price + name flow when Amazon blocks the page, with a photo
      attached so the post has a picture (save the product image in the app;
      a full-screen screenshot goes out as it is).

## 8. Growth routine (owner, ongoing)

- [ ] 👤 Named Telegram invite links per source (`site`, `x`, `ig`, `tt`) and `?src=` in every bio.
- [ ] 👤 Open a WhatsApp Channel; keep the group admin-only.
- [ ] 👤 Post 3–5 short videos a week (🎬 button) on Reels / TikTok / Shorts.
- [ ] 👤 Weekly: approve the two polls (Wed / Thu by default) and decide on their results;
      check `/stats` (joins and retention per link, site visits per source,
      `web ai` / `web rss`) and move time to what works.
- [ ] 👤 Link the category pages (`/categoria/ssd`…) from bios and pinned posts for niche audiences.

## Shipped

- **Category pages** `/categoria/:slug`: 10 shelves (`src/categories.ts`), linked from the
  home page, deal pages (breadcrumb), the footer, `sitemap.xml` and `llms.txt`. (GROWTH §7.5)
- **Photo for blocked Amazon posts**: the admin's photo with the link, the reply, or as a reply
  to the preview; kept apart (`admin_file_id`) so an AI scene can be made from it and undone.
- **Weekly polls**: two independent polls (groups: Telegram + WhatsApp; X), each on its own
  `POLL_*_AT` time; the winner nudges the searches (groups) or opens X's extra slots (X, soft). (GROWTH §7.7)
- Deal pages with price history, sitemap, RSS, `llms.txt`, MCP server and JSON API. (GROWTH §7.5)
- Branded pictures: model cut-out, price on the picture, AI scenes with a price strip.
