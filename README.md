# dev-das-promos

Finds Amazon and Shopee deals a few times a day and turns them into posts with your affiliate links and a short, funny AI-written text. It sends each post to **you on Telegram for approval**. When you tap ✅, it publishes to your **Telegram groups**, **WhatsApp** and **X**, and every link goes through our own redirect so we can see **which products, stores and channels get clicks**.

```
GitHub Actions (started 3x/day by the Worker) Cloudflare Worker (always on, free)
 ├─ fetch Shopee / Amazon deals               ├─ /telegram/webhook  ✅ ❌ 🔄 buttons, /admin
 ├─ pick the best (discount, commission,      │     └─ on ✅: queue → Telegram groups, WhatsApp, X
 │  sales, no repeats, no fake discounts)     ├─ every 5 min: publish the next queued post
 ├─ affiliate link + AI text                  ├─ /  public page with the live deals
 ├─ preview → your Telegram bot               ├─ /go/<code>  log click → 302 to affiliate link
 └─ flag deals that sold out in the groups    └─ /wa/<code>  open WhatsApp with the post ready
                     \                       /
                      Neon Postgres (free, 1 GB) ← daily backup to GitHub
```

The Worker's cron (in `wrangler.toml`) starts the **Collect deals** workflow at the scheduled times. GitHub's own scheduler isn't used because it ran hours late or skipped runs entirely.

Everything runs on free plans: **GitHub Actions**, **Cloudflare Workers** and **Neon Postgres**. The full architecture, with diagrams of every flow, is in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). There are no servers to look after. To deploy, you push to `main`.

## How it works day to day

1. At 6h, 12h and 18h (Brasília time), the bot sends you previews of the best new deals (`POSTS_PER_RUN`, default 2). It ranks them by discount, what a sale pays you (commission), sales and rating, and skips products that were cheaper in the last 30 days (fake "discounts").
2. Each preview has these buttons:
   - **✅ Aprovar** puts it in the queue (see below). If nothing went out recently, it's published right away.
   - **❌ Recusar** discards it. The product won't come back for 14 days.
   - **🔄 Outro texto** asks the AI for a new joke.
   - **Reply to the preview with your own text** and it replaces the AI text.
3. After you approve, the ✅ ❌ 🔄 buttons disappear, so a post can't be sent twice. The preview then shows **📲 Enviar no WhatsApp** and **🐦 Postar no X**. Each one opens the app with the post already written and its own tracked link, so you just send it (see the WhatsApp and X sections below for why).
4. If a channel fails (the bot was removed from a group, X is out of credits…), the preview says which one and shows **🔁 Tentar de novo**. It sends only where it's still missing, so nobody gets the post twice.
5. If you don't answer a preview within 12h, it expires, because prices change.

**Searches and queue.** The bot searches at **6h, 12h and 18h** (Brasília) and sends the best `POSTS_PER_RUN` deals of each search (5–10 is a good number; fewer when there aren't that many real discounts, none when nothing is worth it, and then the queue just carries on). The posts you approve from a batch go out **spread evenly until the next search** (or the end of `POSTING_HOURS`, default `6-23`), never closer than `QUEUE_INTERVAL_MINUTES` (default 20). To search right away: **🔎 Buscar promoções agora** (under each search summary and `/ajuda`) or `/buscar`. A queued preview shows "🕒 Agendado para 14:40" with **⚡ Publicar agora** and **↩️ Desagendar**. `/fila` lists the queue. Set `QUEUE_INTERVAL_MINUTES=0` to publish the moment you approve.

**Auto-approve** (off by default). With `AUTO_APPROVE_MIN_DISCOUNT=40`, previews with at least 40% off, AI-written text and no fake discount are approved for you (they still go through the queue, and you can unschedule them).

**Price check.** Right before a post goes out, the bot reads the current price again. If it went up, the post is held and sent back to you with the new price; if the product is gone, it isn't published; if it dropped, it's published with the better price. Prices you typed yourself are never changed.

**Ended deals.** Each search run re-checks the deals published in the last 3 days. If one sold out or got more than 5% pricier, its message in every Telegram group gets a banner on top ("❌ ESGOTOU" / "⚠️ O preço subiu"). WhatsApp and X messages can't be edited by the bot.

**Weekly Top 10.** Sundays at 18h (Brasília) the bot sends you the week's most-clicked live deals as one message, with **✅ Enviar nos grupos** and **❌ Descartar**. Each group gets its own tracked links, and there's a 📲 button for WhatsApp. `/resumo` makes one any time.

**Weekly polls.** Two independent polls, each with its own time: one for the groups (`POLL_GROUPS_AT`, default Wednesday 19h: Telegram, plus WhatsApp with Evolution/Z-API) and one for X (`POLL_X_AT`, default Thursday 12h, only with the X API). The options are the 3 categories that audience clicked most plus 1 that showed up little. You get a preview first (**✅ Enviar** / **❌ Descartar**); when it closes (`POLL_GROUPS_HOURS`, `POLL_X_HOURS`) you get the result, and **✅ Aplicar** makes the winner count for `POLL_WINNER_DAYS`: the groups' winner gets one search topic in every run, X's winner lets that category's Shopee deals into X's extra slots too (Amazon and Mercado Livre deals already get in; `X_DAILY_POSTS` and the budget still apply; only with `X_MODE=thread`, the mode that picks which deals go to X). `/enquete` (or `/enquete x`) makes one any time; `POLL_X_AT=off` turns one off.

**Public page.** The Worker's main address (your `PUBLIC_BASE_URL`) shows the live deals of the last 7 days, with your affiliate links tracked as the "web" channel. Set `SITE_NAME`, and `SITE_TELEGRAM_URL` / `SITE_WHATSAPP_URL` (group invite links) to show "join" buttons, plus `SITE_X_URL` / `SITE_TIKTOK_URL` for your profiles. Tapping a deal's photo or title opens its own page with the price history and similar products. Share it in your bio.

Each preview also tells you, from our own price history, whether the deal is real: **📉** lowest price we've seen in 30 days, **↔️** same price as before, or **⚠️** it was recently cheaper (with the price). Only you see that line.

**Central (`/admin`).** `PUBLIC_BASE_URL/admin`, with the login you set in the `ADMIN_USER` and `ADMIN_PASSWORD` Secrets (password of 12+ characters; then run **Deploy**). Four screens, with **Pausar** and **Publicar a próxima agora** always on top:

- **Hoje:** what needs you, today's numbers, the queue (publish now, take out, change the time), previews to approve, each network, each store (on/off) and the latest posts.
- **Criar:** paste links, make a coupon, start a search, the Top 10 or a poll, ask for a picture, video or Instagram post of a deal, and make a named invite link.
- **Ajustes:** interval and hours, silent hours on Telegram, the daily summary, Instagram, X and WhatsApp. It takes effect in up to 5 minutes, without a deploy; the Variables stay as the defaults.
- **Resultados:** the reports below.

**Instagram** (optional). The bot can publish stories, feed posts, reels and a daily "Achados do dia" carousel by itself, picked from the best deals of the last 24 hours. You need a professional account (Criador or Empresa) and a token from [developers.facebook.com](https://developers.facebook.com) (your app → Instagram → *API setup with Instagram business login* → *Generate token*), saved as the `INSTAGRAM_ACCESS_TOKEN` Secret; then run **Deploy**. The bot renews the token. Without it, **Amostra Instagram** sends you the pictures to post by hand. Instagram's API can't add link stickers to stories, so everything points to the link in your bio.

The reports share a period selector (today, 7, 30, 90 days or any dates up to a year; past 92 days the charts go week by week):

- **Visão geral:** clicks, posts, Telegram joins and what X and AI images cost, per day, against the previous period, plus this month's budgets.
- **Ofertas:** the most clicked deals with store, category, price and discount, and the deals posted over 24h ago that nobody ever clicked.
- **Canais e origens:** Telegram, WhatsApp, X, site and AI side by side, each group, each `?src=` link and each invite link.
- **Categorias:** clicks per category and per store, over time, against the previous period and by channel.
- **Enquetes:** the 4 options each next poll would propose and the clicks behind them, then past polls with their votes and winners, and the winner in effect.
- **Saúde:** the last search (and a warning when a scheduled one didn't run), failed posts and why, how often AI images fail or fall back, and polls that got stuck. It records from the deploy on.

Bot commands: `/ajuda` lists them (the numbers are on the dashboard). `/pendentes` lists posts waiting for you. `/fila` shows the queue. `/resumo` builds the weekly Top 10. `/enquete` proposes the weekly poll now. `/buscar` looks for deals right now. `/id` shows the id of the chat it's sent in, which you need when setting up groups.

## Setup (one time, about 30 minutes)

### 1. Database: Neon
1. Create a free account at [neon.tech](https://neon.tech) and make a project in the **São Paulo** region.
2. Click **Connect** and copy the connection string. That's `DATABASE_URL`.

Neon's free plan never deletes your data. If you go over a limit, it pauses instead of deleting anything. Migrations here only ever *add* tables and columns, and a test blocks any `DROP` or `TRUNCATE`. On top of that, every deploy and every night saves a `pg_dump` backup to GitHub.

### 2. Cloudflare Worker
1. Create a free account at [dash.cloudflare.com](https://dash.cloudflare.com). Open **Workers & Pages** once so your `*.workers.dev` subdomain gets created.
2. Go to **My Profile → API Tokens → Create Token → "Edit Cloudflare Workers"**. That token is `CLOUDFLARE_API_TOKEN`.
3. Copy the **Account ID** from the Workers overview page. That's `CLOUDFLARE_ACCOUNT_ID`.

### 3. Telegram
1. You already have the bot. Its token from @BotFather is `TELEGRAM_BOT_TOKEN`.
2. Make up a random secret (`openssl rand -hex 24`, or any 32+ letters and numbers). That's `TELEGRAM_WEBHOOK_SECRET`.
3. Add the bot as an **admin** in each promo group or channel (in a channel it needs "Post messages").
4. The `TELEGRAM_ADMIN_CHAT_ID` and `TELEGRAM_GROUP_IDS` values come from the bot's `/id` command, which only works after the first deploy (step 5). For now you can put a placeholder like `0` in `TELEGRAM_ADMIN_CHAT_ID`, then update both and redeploy.

### 4. GitHub settings
In the repo, go to **Settings → Environments → production** (create it if it doesn't exist) and add:

| Secrets | Variables |
| --- | --- |
| `DATABASE_URL` | `PUBLIC_BASE_URL` (after the first deploy) |
| `GH_DISPATCH_TOKEN` (see below) | `GH_REPO` = `owner/repo` |
| `TELEGRAM_BOT_TOKEN` | `TELEGRAM_ADMIN_CHAT_ID`, `TELEGRAM_GROUP_IDS` |
| `TELEGRAM_WEBHOOK_SECRET` | `SHOPEE_APP_ID`, `SHOPEE_KEYWORDS` |
| `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` | `AMAZON_CLIENT_ID`, `AMAZON_PARTNER_TAG`, `AMAZON_KEYWORDS` |
| `SHOPEE_APP_SECRET`, `AMAZON_CLIENT_SECRET` | `AI_MODEL`, `WHATSAPP_MODE`, `X_MODE`, `MIN_DISCOUNT_PCT`… |
| `AI_API_KEY` (and X/WhatsApp keys if used) | |
| `ADMIN_USER`, `ADMIN_PASSWORD` (optional: the `/admin` dashboard) | |

To focus on a niche, set `SHOPEE_KEYWORDS` (what to search for), `BLOCKED_WORDS` (titles to skip, e.g. `capinha,película`) and `NICHE` (who the group is for, so the AI writes for them).

`GH_DISPATCH_TOKEN` is what lets the Worker start the deal search on schedule and from `/buscar`. Create it at **GitHub → Settings → Developer settings → Fine-grained tokens**: only this repository, permission **Actions: Read and write**. Without it, no search runs on its own, and the bot warns you at each scheduled time.

Every setting is explained in [`.env.example`](.env.example). Any name you add here is picked up automatically, so you never need to edit a workflow.

### 5. Deploy
Push to `main`, or open **Actions → Deploy → Run workflow**. The deploy:
1. runs the tests,
2. backs up the database, then applies new migrations,
3. deploys the Worker and uploads its settings,
4. points your Telegram bot at the Worker.

The first run prints your Worker URL in a warning. Save it as the `PUBLIC_BASE_URL` variable. Then send `/id` to your bot privately and inside each group, fill in `TELEGRAM_ADMIN_CHAT_ID` and `TELEGRAM_GROUP_IDS`, and run **Deploy** once more.

Test it with **Actions → Collect deals → Run workflow**. The previews should show up in your Telegram chat.

## Posting from your own links (any store)
Send the bot an affiliate link from **any store** in your private chat: Amazon, Mercado Livre, Shopee, AliExpress, KaBuM!, Magalu…

```
https://amzn.to/abc123 129,90 199,90
Texto do post (optional; without it the AI writes one)
```

- The bot opens the link and reads the product name, photo and prices when the store allows it (the standard product data most stores publish). For Mercado Livre, share the product from the app as an affiliate and send the `meli.la` link as is: it opens your affiliate showcase, and the bot reads the featured product from it.
- **Shopee:** the bot asks the Shopee API about the item, so name, photo, price and commission are exact. A plain `shopee.com.br` product link (no affiliate tracking) is swapped for your affiliate short link; `s.shopee.com.br` links you made are kept.
- **AliExpress:** its pages have the name and photo but no price (it loads by script). With the optional AliExpress Affiliate API keys (`ALIEXPRESS_APP_KEY`, `ALIEXPRESS_APP_SECRET`, see `.env.example`) the bot gets the price in reais, the photo and the commission by itself; without them it shows the product it found and asks only for the price.
- If a store blocks the read (Amazon often does), the bot asks for what's missing. Reply to its question with `preço [preço antigo] Nome do produto` and, on the lines below, the post text if you want.
- The numbers after the link are the price and the old price, in any order. Prices you type win over what the page says.
- Your link is kept **exactly as you sent it**, so your affiliate tag is untouched (except the Amazon/Shopee cases above that had no tracking). Clicks still go through the bot's `/go` tracking.
- From there it's the normal flow: preview, ✅ ❌ 🔄, publish.
- **Mercado Livre every day:** with a free app at developers.mercadolivre.com.br (`ML_APP_ID`, `ML_CLIENT_SECRET`), the first search of the day sends you 6 best sellers; make the affiliate links in the app and send them back in one message.
- **Many links at once:** send up to 20 links in one message, one per line (prices after each are optional). Up to 3 are read right away; more go to GitHub Actions (`links.yml`) and the previews arrive in a few minutes, followed by a summary. Handy for a batch of Mercado Livre affiliate links made in the affiliate portal.

Links sent inside groups are ignored. Only your private chat with the bot counts.

## Coupons
Send `/cupom` alone and the bot shows the format. One example:

```
/cupom KABUM10 https://your-affiliate-link 10%
mínimo 200
máximo 50
validade 10/11 23:59
só no app, primeira compra
```

- The first line holds the code, the link and the discount (`10%`, `R$20`) in any order. Coupons you "pick up" on the link have no code: just leave it out.
- The other lines are optional: `mínimo`, `máximo`, `validade` (`10/11`, `hoje`, `amanhã 23h`), `desconto: frete grátis`, `loja: Nome`, `texto: your own line`. Any other line becomes a rule.
- The post shows the code (tap to copy on Telegram), the limits, the validity and **step-by-step instructions for that store** (where to paste the code on Shopee, Amazon, Mercado Livre, AliExpress, or a generic checkout). The AI only writes the call line on top; every number comes from what you typed.
- Same flow as deals: preview, ✅ queue, publish everywhere. A coupon past its validity is never published, and the group messages get a "⌛ CUPOM VENCIDO" banner when it runs out. Live coupons also show at the top of the site.

## Telegram: channel or group?
For posting deals, a **channel** works better than a group: only you post, so offers aren't buried under chat or spam; there's no member limit; members can't see or DM each other; and every post shows how many people saw it. Want comments too? Link a **discussion group** to the channel (channel settings → Discussion) and people can reply under each post.

The bot treats channels like groups: make it an admin with permission to post, send `/id` in the channel (the bot answers with the channel id, then you can delete both messages), and add that id to `TELEGRAM_GROUP_IDS`. Public channels can also be written as `@channelname`.

## Post texts
The AI writes **one short line about what the product does for you**, in the tone of a friend in the group: "Nike Air Max pra você pisar fofo", "Esse teclado vai melhorar sua gameplay", "Placa de vídeo com RGB dá mais FPS". It changes the angle from post to post (the scene of use, who'll like it, a funny exaggeration, a question) and never talks about money or "bolso", since the price is right below: the AI sees the channel's latest lines and must not repeat them. No jokes unrelated to the product and no salesy words like "imperdível" or "corre". Below it the bot adds a **short product name** written by the AI ("Smartwatch Bettdow" instead of the store's long title; the site keeps the full title), the photo and the price. No "#publi" line by default; set `POST_FOOTER` to add one. Without AI (or when every model is busy) a simple line with the product name is used. The examples the AI learns from are in `src/ai/prompts/caption.ts`; add your own there and bump its `version` (the dashboard's **Ofertas** tab then compares clicks per version). To change only the models, temperature or timeouts of one AI task, set the `AI_TASKS` variable (see `.env.example`); `npm run ai:check` tries a change side by side first.

## Product photos
Store photos on a plain white background (every Amazon main photo) look flat in the feed, and some Shopee photos are covered in text. With `IMAGE_MODEL` set, the search checks each photo and swaps those for an **AI image of the same product in the place it's used** (kitchen, desk, gamer setup…), filling the whole frame, with no text. The logo, price, discount and store go in a strip below the scene, so nothing covers it.
- A free vision model (Gemini's free tier) does the check; only the swap itself costs money (a few US cents per image, at most `IMAGE_DAILY_LIMIT` a day).
- The preview shows which photo it uses and why. **🖼️ Nova imagem** makes another one (in GitHub Actions, about a minute), **↩️ Foto da loja** goes back to the original.
- Links you send to the bot get the same treatment right after the preview arrives.
- **Your own photo:** send the link as the caption of a photo, attach a photo to your answer when the bot asks for price and name (Amazon often blocks the page, so those posts have no store photo), or reply to any preview with a photo. It's used as sent: no price drawn on it and no automatic AI scene (🖼️ still makes one if you ask).
- When no image model delivers, the **real product is cut out and put on the channel's background**. A small AI model does the cutting inside GitHub Actions: free, no key, about 224 MB downloaded once and kept between runs. If the cut can't be made or looks wrong, the whole photo goes on a white card instead. That picture has the logo, the slogan, the price, the discount and the store. If the price changes before the post goes out, the same picture without the price is published. If Telegram won't take the picture after three tries, the search skips the product instead of showing the white photo. To use your own brand, replace `src/jobs/assets/logo.png` and the colours and slogan in `src/jobs/brand-art.ts`.
- AI images and your photos are kept in Telegram and served at `/img/<id>.jpg`, so the groups, WhatsApp, X and the site all use the same picture.

## Amazon without the API (optional, off by default)
`AMAZON_SCRAPE=on` makes the search read public Amazon search pages for your `AMAZON_SCRAPE_QUERIES` and post the biggest discounts with your link (`amazon.com.br/dp/<ASIN>?tag=<your tag>`). It's polite (one page per term, a few seconds apart, stops at the first captcha), but know the risks before turning it on:
- **Automated reading of Amazon pages goes against the Associates agreement.** If Amazon notices, it can close the account and **withhold commissions already earned**.
- Amazon often answers GitHub's servers with a captcha; those runs just report "Amazon bloqueou a busca" and carry on with Shopee.
- Amazon changes its pages without notice; when that happens the search finds nothing from Amazon until the parser (`src/providers/amazon-scrape.ts`) is updated.

The safe routes stay the same: send links to the bot, or the Creators API once your account qualifies.

## WhatsApp
WhatsApp's official API **can't post into normal groups**: its groups API is capped at 8 participants. So there are three options:

- `WHATSAPP_MODE=share` (default) is free and safe. After you approve, you tap **📲 Enviar no WhatsApp**, pick the groups and send. That's 2 taps, and it's still tracked through its own `/go` link.
- `evolution` uses [Evolution API](https://github.com/EvolutionAPI/evolution-api), a self-hosted server with a WhatsApp number linked by QR code. It's fully automatic.
- `zapi` uses [Z-API](https://z-api.io), a paid hosted service. It's also fully automatic.

The last two are unofficial and WhatsApp can ban numbers that look like spam. If you use them, use a dedicated number and keep the volume reasonable.

To post automatically to a **WhatsApp Channel**, follow [docs/WHATSAPP.md](docs/WHATSAPP.md): a dedicated chip, a free Google Cloud VM and the ready-made server in `deploy/evolution/`.

## X / Twitter
X dropped its free API in 2026. It's now pay-per-use, and **posts with a link cost a lot more** than plain text posts.
- `X_MODE=share` (default) is free. After you approve, tap **🐦 Postar no X**: a page opens with the post (joke, product, price and tracked link) and buttons to **copy it** or **open it in the X app**. You post it yourself.
- X posts end with `#publi` plus **one brand/product hashtag** suggested by the AI (e.g. `#Kindle`), only when it fits in 280 characters. Generic tags like `#promoção` are never used.
- `X_MODE=no-link` posts the joke, product and price plus "🔗 Link na bio". This is the cheap option.
- `X_MODE=link` puts the tracked link in the post. It's more expensive per post.
- `X_MODE=off` disables X.

Check current prices in the X developer console.

## Sale days (11.11, Black Friday)

Set `CAMPAIGN_TAG` (e.g. `11.11 A maior liquida do ano`), `CAMPAIGN_HASHTAG` (`1111`) and `CAMPAIGN_UNTIL` (`2026-11-11`). Until the end of that day, every post and the site carry the slogan, the bot searches every hour inside `POSTING_HOURS`, and the Top 10 of the day is proposed at 12h and 19h. For more volume, raise `POSTS_PER_RUN`, lower `QUEUE_INTERVAL_MINUTES` and set `AUTO_APPROVE_MIN_DISCOUNT`; put them back the next day. Fake discounts (cheaper in the last 30 days) are still skipped.

## Search engines and AI assistants

Every published deal gets its own page (`/oferta/123-nome-do-produto`) with the price history and Product structured data, each category its own page (`/categoria/ssd`, `/categoria/monitores`…, rules in `src/categories.ts`), plus `sitemap.xml`, an RSS feed (`/feed.xml`), `llms.txt`, an MCP server for AI agents (`/mcp`) and a JSON API (`/api/ofertas`, `/openapi.json`). Set `INDEXNOW_KEY` so new deals reach Bing (and ChatGPT search) within minutes. The one-time steps (Search Console, Bing, MCP registry, ChatGPT GPT) are in [docs/AI-DISCOVERY.md](docs/AI-DISCOVERY.md).

## What we track
- Every channel and every group gets its **own** `/go/<code>` link, so you can compare Telegram group A, group B, WhatsApp and X.
- Clicks from link-preview robots (Telegram, WhatsApp and X fetch the link to draw the preview) are flagged and **left out** of `/admin`. People using the X or Telegram in-app browser are not robots; `/admin` also recounts older clicks that were flagged that way.
- Shopee links carry the post's `ref` as a **sub-id**, so Shopee's own conversion report shows which post made each sale. Amazon links stay exactly as Amazon returns them, because changing them can break attribution, so for Amazon we only see clicks.
- `price_snapshots` keeps every price we've seen. The preview uses it to warn you about fake "discounts".

Want to dig deeper? Open the Neon SQL editor and query `clicks`, `links`, `posts` and `products`.

## Local development
Requires Node 22.18+ (it runs TypeScript directly; there's no build step).

```bash
npm install
cp .env.example .env          # fill it in (a Neon "dev" branch is perfect for DATABASE_URL)
npm run migrate
npm run collect:dry           # fetch deals + AI text and print the previews, sends nothing
npm run collect               # real run: sends previews to your bot
npm test                      # unit tests; end-to-end tests run too if TEST_DATABASE_URL is set
npm run typecheck
```

## Changing the schema
Add a new file such as `migrations/002_something.sql`. Never edit or delete an applied file, and only use `ADD`/`CREATE` (a test rejects `DROP`, `TRUNCATE` and `DELETE`). It's applied automatically on the next deploy.

## Restoring a backup
Keep `BACKUP_PASSPHRASE` in your password manager too: GitHub never shows a secret again, and without it the backups can't be opened.

Easiest: **Actions → Restore database → Run workflow** with the artifact name (e.g. `db-backup-21`, from **Actions → Backup database → a run → Artifacts**). It only runs when the database has no tables, so it can't overwrite live data; then run **Deploy**.

By hand: download `backup.dump.gpg` from **Actions → Backup database → a run → Artifacts**, then run:
```bash
gpg -o backup.dump -d backup.dump.gpg   # asks for BACKUP_PASSPHRASE
pg_restore --no-owner --no-acl -d "$DATABASE_URL" backup.dump
```
Neon also lets you restore to any point in the last 6 hours (free plan).

## Files
```
src/
  collect.ts        pick deals → affiliate link → AI text → preview      (GitHub Actions)
  bot.ts            buttons, replies and commands                         (Worker)
  publish.ts        approve → Telegram groups, WhatsApp, X                (Worker)
  http.ts           /go, /wa, /telegram/webhook routes; worker.ts wires Neon
  providers/        store APIs: amazon, amazon-scrape, shopee, aliexpress, mercadolivre
  channels/         one adapter per channel: telegram.ts, whatsapp.ts, x.ts (Worker)
  publishers/       API clients the adapters use: whatsapp.ts, x.ts
  manual.ts         links you send to the bot -> product -> preview       (Worker)
  coupon.ts         /cupom: parse, how-to-use steps, validity             (Worker)
  schedule.ts       publishing queue timing; pricecheck.ts re-reads prices
  site.ts           public pages (home, deal, category); roundup.ts Top 10 (Worker)
  polls.ts          weekly polls for the groups and for X                 (Worker)
  categories.ts     category shelves and categoryOf(title)                (Worker)
  seo.ts mcp.ts     sitemap, feed, llms.txt; MCP server and JSON API      (Worker)
  ai/               chat client, AI tasks and their prompts, image models
  central.ts settings.ts   the central's clocks and what it can change
  instagram.ts      what goes to Instagram and when (jobs/instagram.ts posts it)
  ai.ts review.ts   captions; the second AI that checks them and the channel's theme
  images.ts         photo check and AI scenes; quality.ts what's worth posting
  mlbatch.ts        daily Mercado Livre picks; video.ts short videos      (GitHub Actions)
  render.ts preview.ts share.ts repo.ts telegram.ts config.ts
  jobs/             CLI entry points used by npm scripts and workflows
migrations/         SQL, applied once each, never rolled back
.github/workflows/  deploy (push to main), ci (PRs), backup (daily), restore (by hand), ai-check (by hand);
                    started by the Worker: collect (cron), heal, image, instagram, links, video
deploy/evolution/   WhatsApp gateway server (docs/WHATSAPP.md)
test/fixtures/golden/  what each channel and AI model is sent today (UPDATE_GOLDEN=1 npm test rewrites it)
```

## License

The code is released under the [MIT License](LICENSE). The **Dev das Promos** name, logo, mascot and artwork (the images in `public/` and `src/jobs/assets/logo.png`) are not covered by it: they belong to the project owner and may not be reused without permission.
