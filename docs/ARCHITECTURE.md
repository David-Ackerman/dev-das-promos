# Architecture

How **Dev das Promos** is put together: which service runs where, what each
part does, and how they talk to each other. Everything runs on free plans
except the optional pay-per-use X API.

- [1. The big picture](#1-the-big-picture)
- [2. Where each part runs](#2-where-each-part-runs)
- [3. Deploying](#3-deploying)
- [4. Main flows](#4-main-flows)
- [5. Life of a post](#5-life-of-a-post)
- [6. Data model](#6-data-model)
- [7. Reference](#7-reference)

## 1. The big picture

Three hosted services and a handful of external APIs:

```mermaid
flowchart TB
  subgraph people["People"]
    direction LR
    admin["👤 Admin"]
    members["👥 Group members"]
    visitors["🌐 Site visitors"]
  end

  subgraph channels["Channels"]
    direction LR
    telegram["Telegram Bot API"]
    xapi["X API v2"]
    wa["WhatsApp<br/>share / Evolution / Z-API"]
    ig["Instagram API"]
  end

  subgraph compute["Compute"]
    direction LR
    subgraph cloudflare["Cloudflare (free)"]
      worker["Worker <b>das-promos</b><br/>bot · /go · site · queue · roundup<br/>+ cron triggers + static assets"]
    end
    subgraph github["GitHub (free)"]
      gha["GitHub Actions<br/>collect · heal · deploy · backup"]
    end
  end

  subgraph neon["Neon (free, São Paulo)"]
    db[("Postgres")]
  end

  subgraph external["External APIs"]
    direction LR
    stores["Stores<br/>Shopee API · Amazon · Mercado Livre"]
    ai["AI<br/>Groq → Gemini → OpenRouter"]
  end

  admin <-->|"previews, ✅ ❌ 🔄 ✏️, links"| telegram
  members -->|"read posts"| channels
  members -->|"click /go/code"| worker
  visitors -->|"GET /"| worker
  telegram <-->|"webhook / replies"| worker
  worker -->|"posts"| xapi & wa
  worker -->|"workflow_dispatch"| gha
  gha -->|"previews, alerts"| telegram
  gha -->|"stories, feed, reels, carousel"| ig
  worker -->|"HTTP"| db
  gha -->|"TCP"| db
  worker & gha --> stores
  worker & gha --> ai
```

**In one sentence:** GitHub Actions does the heavy, slow work (searching stores,
writing captions with time to spare), the Cloudflare Worker does everything that
must answer instantly or on a clock (the bot, tracked links, the public page, the
publishing queue), and Neon Postgres is the single source of truth both share.

## 2. Where each part runs

| Provider | Part | What it does | Code |
|---|---|---|---|
| **Cloudflare Workers** | Worker `das-promos` | Telegram webhook (buttons, commands, links sent by the admin), tracked redirects `/go`, WhatsApp/X share pages, public deals page, publishing to the channels | `src/worker.ts` → `src/http.ts` |
| | Cron triggers | Start the deal search (hourly during a campaign), publish the queue, propose the weekly Top 10 and the weekly polls | `wrangler.toml`, `scheduled()` in `src/http.ts` |
| | Static assets | Banner and link-preview image of the site | `public/` |
| **GitHub Actions** | `collect.yml` | Deal search: stores → ranking → AI caption → preview to the admin | `src/jobs/collect.ts` → `src/collect.ts` |
| | `heal.yml` | Rewrites captions that fell back to a template when the Worker ran out of time | `src/jobs/heal.ts` |
| | `image.yml` | New AI photo for a preview (🖼️ button), or the photo check for a link the admin sent | `src/jobs/image.ts` → `src/images.ts` |
| | `deploy.yml` | Tests, backup, migrations, Worker deploy, Worker settings, Telegram webhook | see [Deploying](#3-deploying) |
| | `backup.yml` | Daily `pg_dump`, encrypted (`BACKUP_PASSPHRASE`), kept 90 days as an artifact | — |
| | `restore.yml` | By hand: puts a `db-backup-N` artifact back, only into an empty database | — |
| | `ai-check.yml` | Tries an AI task with the production keys, side by side with changed settings (manual) | `src/jobs/ai-check.ts` |
| | `video.yml` | 9 s vertical video of a deal for Reels / TikTok / Shorts, sent to the admin | `src/jobs/video.ts` → `src/video.ts` |
| | `instagram.yml` | Draws one story, feed post, reel or carousel and publishes it, or only sends a sample to the admin | `src/jobs/instagram.ts` → `src/publishers/instagram.ts` |
| | `links.yml` | More than 3 product links in one admin message (e.g. a batch of `meli.la` links): each becomes a preview, no 30 s limit | `src/jobs/links.ts` → `postFromLink` in `src/bot.ts` |
| | `ci.yml` | Typecheck + tests on pull requests (and inside `deploy.yml`) | `test/` |
| **Neon** | Postgres | Products, price history, posts, links, clicks, deliveries, roundups, polls, X spend | `migrations/`, all SQL in `src/repo.ts` |
| **Shopee** | Affiliate Open API (GraphQL) | Offer search, affiliate short links (post ref as sub-id), price check by item | `src/providers/shopee.ts` |
| **AliExpress** (optional) | Affiliate API (`api-sg.aliexpress.com/sync`, MD5-signed) | Name, photo, BRL price and commission for AliExpress links the admin sends, and their price check | `src/providers/aliexpress.ts` |
| **Amazon** | Creators API · product pages | Search (needs an eligible account); pages read for links the admin sends and price checks | `src/providers/amazon.ts`, `src/manual.ts` |
| **Mercado Livre** | Product / showcase pages | `meli.la` affiliate links open the showcase; the featured card gives name, photo, price | `src/manual.ts` |
| **Groq · Gemini · OpenRouter** | Chat completions | One-joke captions + brand hashtag; tried in order, each with its own free quota | `src/ai/client.ts` |
| **Hugging Face** | File download, no key | Weights of the model that cuts products out, only when they aren't cached yet | `src/jobs/cutout.ts` |
| **Telegram** | Bot API | Previews and buttons for the admin, posts in the groups, banners on ended deals | `src/telegram.ts`, `src/bot.ts` |
| **X** | API v2 (pay-per-use) | Post without link + product photo, reply with the link, within the budget | `src/channels/x.ts`, `src/publishers/x.ts` |
| **Instagram** | API with Instagram Login (`graph.instagram.com`) | Stories, feed, reels and the daily carousel on the professional account; 60-day token renewed weekly | `src/instagram.ts`, `src/publishers/instagram.ts`, `src/instagram-token.ts` |
| **Cloudflare Workers AI** | `AI` binding | Product scenes (FLUX.2) for the jobs, through the Worker | `src/ai/images/route.ts` |
| **WhatsApp** | Share link · Evolution · Z-API | One-tap share for the admin, or automatic sending through a gateway | `src/channels/whatsapp.ts`, `src/publishers/whatsapp.ts`, `src/share.ts` |
| **Google Cloud VM** (only with `WHATSAPP_MODE=evolution`) | Evolution API in Docker (e2-micro, free) | Stays logged in to a dedicated WhatsApp number and sends the posts; each search run checks its session | `deploy/evolution/`, [WHATSAPP.md](./WHATSAPP.md) |
| **GitHub API** | `workflow_dispatch` | Lets the Worker (cron, `/buscar`, AI retry) start Actions workflows | `triggerCollect` in `src/bot.ts` |

**Two runtimes, one codebase.** The same TypeScript runs in both places (Node
22.18+ runs `.ts` directly, no build step). Code the Worker reaches must use only
`fetch` and WebCrypto, never `node:*` modules or the TCP database driver:

```mermaid
flowchart TB
  subgraph node["GitHub Actions — Node"]
    jobs["src/jobs/*.ts"] --> dbnode["db-node.ts<br/>(postgres, TCP)"]
  end
  subgraph edge["Cloudflare Worker"]
    w["worker.ts"] --> neonhttp["@neondatabase/serverless<br/>(HTTP)"]
  end
  shared["Shared, fetch-only modules<br/>collect · publish · channels · ai · manual · pricecheck<br/>render · preview · telegram · providers · publishers"]
  repo["repo.ts — all SQL, behind the tiny Db interface (db.ts)"]
  jobs --> shared
  w --> shared
  shared --> repo
  dbnode --> pg[("Neon Postgres")]
  neonhttp --> pg
  repo -. "Db.query" .-> dbnode & neonhttp
```

## 3. Deploying

A push to `main` runs `deploy.yml`. Each step stops the deploy if it fails.

```mermaid
flowchart LR
  push["git push main"] --> test["ci.yml<br/>typecheck + tests<br/>(real Postgres)"]
  test --> env["Load every repo<br/>Variable/Secret<br/>(gh-export-env.ts)"]
  env --> backup["pg_dump backup, encrypted<br/>(artifact, 30 days)"]
  backup --> migrate["Apply new<br/>migrations<br/>(additive only)"]
  migrate --> wrangler["wrangler deploy<br/>Worker + crons + assets"]
  wrangler --> secrets["Upload Worker settings<br/>(worker-secrets.ts)"]
  secrets --> hook["Point the Telegram<br/>webhook at the Worker"]
  hook --> smoke["GET /health"]
```

Settings live only in GitHub (**Settings → Environments → production**); the
deploy hands the Worker the subset it needs (`WORKER_KEYS` in
`src/jobs/worker-secrets.ts`). A Worker setting changes only on the next deploy;
Actions jobs read settings fresh on every run.

## 4. Main flows

### 4.1 Deal search (3× a day)

GitHub's own scheduler runs late or skips runs, so a Worker cron starts the
search on time through the GitHub API.

```mermaid
sequenceDiagram
  autonumber
  participant Cron as Worker cron<br/>(6h, 12h, 18h)
  participant GH as GitHub Actions<br/>collect.yml
  participant DB as Neon
  participant Shopee
  participant AI as Groq → Gemini → OpenRouter
  participant TG as Telegram
  participant Admin

  Cron->>GH: workflow_dispatch (GitHub API)
  GH->>DB: expire stale previews, unstick "publishing", retry template captions
  GH->>Shopee: re-check deals of the last 3 days
  GH->>TG: sold out / pricier → banner on the group messages
  GH->>Shopee: search each keyword (SHOPEE_KEYWORDS)
  opt AMAZON_SCRAPE=on
    GH->>GH: read Amazon search pages (stops at a captcha)
  end
  GH->>DB: save products + price snapshot
  Note over GH: rank by discount + commission + sales + rating<br/>skip cooldown, BLOCKED_WORDS, fake discounts
  loop each pick (POSTS_PER_RUN)
    GH->>Shopee: affiliate short link (sub-id = post ref)
    GH->>AI: one-line caption about the product + hashtag (90 s budget)
    opt IMAGE_MODEL
      GH->>AI: photo check (white background? text?) → AI scene of the same product
    end
    GH->>DB: create post (pending)
    GH->>TG: preview with ✅ ❌ 🔄 ✏️
    TG->>Admin: preview
    opt AUTO_APPROVE_MIN_DISCOUNT
      GH->>DB: approve → queue
    end
  end
```

### 4.2 Approval, queue and publishing

```mermaid
sequenceDiagram
  autonumber
  participant Admin
  participant TG as Telegram
  participant W as Worker
  participant DB as Neon
  participant Store as Store (price)
  participant X as X API
  participant Groups as Telegram groups

  Admin->>TG: ✅ Aprovar
  TG->>W: webhook (callback a:id)
  W->>DB: pending → queued, slot spread until the next search (spreadSlot), ≥ QUEUE_INTERVAL_MINUTES apart
  W->>TG: preview "🕒 Agendado para 14:40" + ⚡ ↩️ ✏️
  Note over W: Every 5 min (cron), inside POSTING_HOURS,<br/>spacing kept even for overdue posts
  W->>DB: queued → publishing (only one caller wins)
  W->>Store: current price
  alt price went up
    W->>DB: back to pending, new price
    W->>TG: "💸 O preço subiu" + ✅ to publish anyway
  else sold out
    W->>DB: expired
  else same or lower
    loop each group (TELEGRAM_GROUP_IDS)
      W->>Groups: post with its own /go link
    end
    opt X_MODE=thread, within daily limit, store rule and budget
      W->>X: upload product photo
      W->>X: post without link
      W->>X: reply with /go link (if today's budget allows)
    end
    W->>DB: deliveries, X spend, status published / partial / failed
    W->>TG: preview "✅ Publicado" (+ 📲 WhatsApp, 🔁 retry if something failed)
  end
```

`⚡ Publicar agora` skips the wait; `↩️ Desagendar` puts the post back to a
preview; `🔁 Tentar de novo` re-sends only to the channels that failed.

### 4.3 Clicks

Every channel and group gets its own short code, so the dashboard can compare them.

```mermaid
sequenceDiagram
  participant User as Person in a group / site / X
  participant W as Worker /go/:code
  participant DB as Neon
  participant Store as Store (affiliate link)

  User->>W: GET /go/aB3dE7x
  W->>DB: resolve code → post's affiliate link
  W-->>User: 302 redirect (answered before logging)
  User->>Store: lands on the product (commission tracked by the store)
  W->>DB: click: is_bot (preview robots), country, hashed IP
```

### 4.4 Links the admin sends (Amazon, Mercado Livre)

```mermaid
sequenceDiagram
  participant Admin
  participant W as Worker
  participant Page as Store page
  participant AI as AI providers
  participant GH as heal.yml

  Admin->>W: "https://meli.la/… 129,90" (private chat)
  W->>Page: follow the link, read name / photo / price
  Note over W: typed prices win<br/>Mercado Livre showcase: the featured card only
  opt Amazon blocked the page (common from Cloudflare)
    W->>Admin: "preço [antigo] Nome" question with the reply box open (as the admin's photo, if one came with the link)
    Admin->>W: one reply, e.g. 349,90 499,90 Echo Dot (optionally a photo with that as its caption)
  end
  Note over W: the admin's photo (with the link, the reply, or later as a reply to the preview)<br/>is the post's picture: image_source = 'admin', served at /img/<id>.jpg, no automatic AI scene
  W->>AI: caption (15 s, the Worker's window)
  alt every model busy
    W->>GH: start "AI texts retry"
    GH->>W: (via DB + Telegram) preview updated in 1–2 min
  end
  Note over W: Amazon link without the admin's tag (shared from the app)<br/>becomes amazon.com.br/dp/ASIN?tag=AMAZON_PARTNER_TAG
  W->>Admin: preview with ✅ ❌ 🔄 ✏️ — otherwise the link is kept byte for byte
```

### 4.5 Scheduled jobs

| When (Brasília) | Who | What |
|---|---|---|
| Every 5 min | Worker cron `*/5 * * * *` | Send on previews whose line the admin didn't write in 1 h, with name and price only (`releaseUncaptioned`); then publish the next queued post whose time has come (`publishDue`, nothing while paused), start at most one Instagram post (`instagramTick`) and leave a sign of life (`heartbeat`, what "Robô no ar" reads) |
| 6h, 12h, 18h | Worker cron `7 9,15,21 * * *` | Start `collect.yml` (deal search). Its approved posts are spread until the next search (`COLLECT_HOURS`, `spreadSlot` in `src/schedule.ts`). 🔎 / `/buscar` runs one any time |
| Every hour at :37 | Worker cron `37 * * * *` | Weekly polls (`pollTick`, `src/polls.ts`): the groups' preview at `POLL_GROUPS_AT` (default Wed 19h), X's at `POLL_X_AT` (default Thu 12h), and closing the due ones. The day's summary to the admin from the chosen hour on, once (`summaryTick`). Only during a campaign (`CAMPAIGN_TAG` + `CAMPAIGN_UNTIL`): extra deal search inside `POSTING_HOURS`; "Top do dia" preview at 12h and 19h. The polls share this cron because Cloudflare's free plan allows few triggers |
| Sundays 18h | Worker cron `0 21 * * SUN` | Weekly Top 10 preview for the admin |
| Daily ~3h | GitHub schedule (`backup.yml`) | `pg_dump` backup |
| On demand | Worker → `heal.yml` | Rewrite captions that fell back to a template |
| On demand | Worker → `image.yml` (🖼️, or a link the admin sends with `IMAGE_MODEL` set) | Make an AI photo of the product and swap it into the preview |
| On demand | Worker → `video.yml` (🎬 / `/video id`) | Build a 9 s vertical video with ffmpeg and send it to the admin chat |
| On demand | Worker → `instagram.yml` (`instagramTick`, or the buttons on `/admin`) | Publish one row of `instagram_posts`, or send a sample |
| On demand | Worker → `links.yml` (4+ links in one message) | Turn each link into a preview |

**Settings the admin changes** (`/admin/ajustes`, `src/settings.ts`) are rows of `settings`
on top of the environment's values. `withSettings` applies them in the Worker's crons, in the
webhook and in the jobs; an invalid or missing row leaves the environment's value.

### 4.6 Instagram

```mermaid
sequenceDiagram
  participant W as Worker (every 5 min)
  participant DB as Postgres
  participant J as instagram.yml
  participant T as Telegram (files)
  participant I as Instagram
  W->>DB: limits, hours, spacing: what is due? best discount of the last 24 h
  W->>DB: insert instagram_posts (queued), once per deal and format
  W->>J: workflow_dispatch(id)
  J->>DB: queued → running
  J->>J: price check, draw the picture or the reel (social-art.ts, video.ts)
  J->>T: pictures as files (silent)
  J->>I: container with /ig/:id-:n.jpg, or the reel's bytes
  I->>W: GET /ig/:id-:n.jpg
  J->>I: publish
  J->>DB: published + link, or failed + why
```

It isn't a channel in `src/channels/`: not every deal goes there, and it has its own rhythm.
A failed one is only tried again by the admin, because a lost answer may still have been a
post. The Worker knows that a token exists (`INSTAGRAM_READY`), never the token; the renewed
one is kept in `settings`, encrypted with a key made from `TELEGRAM_WEBHOOK_SECRET`. The API has no
link stickers, so pictures say "link na bio".

Cloudflare numbers weekdays 1–7 or `SUN`–`SAT`; a rejected cron throws out every
schedule of the deploy, so `test/unit.test.ts` checks them.

## 5. Life of a post

```mermaid
stateDiagram-v2
  [*] --> pending: search / link sent by admin
  pending --> queued: ✅ (queue on)
  pending --> publishing: ✅ (queue off) / slot is now
  pending --> declined: ❌
  pending --> expired: no answer in PENDING_TTL_HOURS
  pending --> failed: preview could not be sent
  queued --> publishing: cron at its slot / ⚡
  queued --> pending: ↩️
  publishing --> published: every channel OK
  publishing --> partial: some channels failed
  publishing --> failed: all failed / stuck > 15 min
  publishing --> pending: price went up
  publishing --> expired: sold out
  partial --> publishing: 🔁
  failed --> publishing: 🔁
  published --> [*]
```

Moving a post between states is always one SQL `UPDATE … WHERE status = <from>`
(`transition()` in `src/repo.ts`): if two taps or a tap and the cron race, only
one wins, so nothing is ever posted twice. Published deals can later get
`deal_ended_at` (sold out / pricier banner) without changing their status.

## 6. Data model

```mermaid
erDiagram
  products ||--o{ price_snapshots : "price history"
  products ||--o{ posts : "suggested as"
  posts ||--o{ links : "one per channel + group"
  links ||--o{ clicks : "tracked"
  posts ||--o{ publications : "delivery attempts"
  posts |o--o{ x_usage : "paid X calls (polls have no post)"
  polls ||--o{ poll_messages : "one per channel + target"
  posts |o--o{ ai_calls : "measured AI calls"

  products {
    int id PK
    text marketplace "amazon | shopee | mercadolivre"
    text external_id "ASIN / itemId / MLB…"
    text title
    text image_url
    text product_url
  }
  price_snapshots {
    bigint id PK
    int product_id FK
    int price_cents
    int original_price_cents
    timestamptz captured_at
  }
  posts {
    int id PK
    int product_id FK
    text ref "Shopee sub-id"
    text status "see 'Life of a post'"
    int price_cents
    int discount_pct
    int lowest_seen_cents "30-day history"
    text affiliate_url "kept byte for byte"
    text caption
    text caption_short "X"
    text short_title "short product name shown in posts"
    text hashtag "X"
    text ai_model "model | template | manual"
    text prompt_version "caption@date; null = no AI"
    timestamptz scheduled_at "queue"
    boolean price_from_admin
    timestamptz deal_ended_at
    text kind "deal | coupon"
    jsonb coupon "code, discount, min, cap, rules"
    timestamptz valid_until "coupon expiry"
    text image_source "generated (AI scene / branded) | admin (photo the admin sent) | null = store photo"
    int image_price_cents "price drawn on the picture"
    text image_plain_file_id "same picture without it, served when the price changed"
    text admin_file_id "the admin's own photo, kept under an AI scene made from it"
  }
  links {
    text code PK "short code in /go"
    int post_id FK
    text channel "telegram | whatsapp | x | web"
    text target "group id"
  }
  clicks {
    bigint id PK
    text code FK
    boolean is_bot
    text country
    text ip_hash
    timestamptz clicked_at
  }
  publications {
    int id PK
    int post_id FK
    text channel
    text target
    text status "sent | failed | manual"
    text external_id "message / tweet id"
  }
  x_usage {
    int id PK
    int post_id FK
    text kind "post | reply | poll | read"
    numeric cost_usd
  }
  roundups {
    int id PK
    int_array post_ids
    text status "pending | sent | declined"
  }
  polls {
    int id PK
    text audience "groups | x"
    jsonb options "category slug + label, in order"
    int hours "open for"
    text status "pending > sending > open > closing > closed > applied | ignored"
    timestamptz status_at "stuck in sending/closing 10+ min: picked up again"
    int close_attempts "failed counts retried hourly, 3 at most"
    jsonb votes "totals per option"
    text winner "category slug"
    timestamptz applied_until "winner steers searches (groups) / X slots (x)"
  }
  poll_messages {
    int poll_id FK
    text channel
    text target
    text external_id "message / tweet id"
    jsonb votes "this place's count, if it has one"
  }
  member_joins {
    bigint id PK
    text chat_id
    text user_hash "salted hash, never the raw id"
    text link_name "invite link name"
    timestamptz joined_at
    timestamptz left_at
  }
  site_views {
    date day PK
    text source PK "x | ig | share | '' = direct"
    int views
  }
  image_usage {
    int id PK
    text model
    numeric cost_usd "0 = free"
    timestamptz created_at
  }
  ai_calls {
    bigint id PK
    timestamptz at
    text task "caption | coupon | review | niche | photo-check"
    text model "the one that answered"
    int ms
    text outcome "ok | busy | timeout | unusable | error | http_N"
    text runtime "worker | jobs"
    int post_id FK
    jsonb attempts "every model tried"
  }
  admin_login_attempts {
    text address_hash PK "salted hash of the IPv4 / IPv6 /64"
    int attempts "in the current 15 minutes"
    timestamptz window_start
  }
  collect_runs {
    int id PK
    timestamptz started_at
    timestamptz finished_at
    text status "running | ok | warnings | failed"
    int found
    int previews
    jsonb sources "per store: found, ms, error"
    jsonb skipped "blocked, fake, weak, photo"
    jsonb errors "cleaned by safeError"
  }
  image_runs {
    bigint id PK
    timestamptz at
    text source "collect | job"
    int post_id FK "null when the product got no post"
    text outcome "store | ai | branded | kept | skipped | error"
    text problem "white | text | forced"
    text fallback "failed | daily_limit | budget | no_model"
    jsonb attempts "every image model tried"
  }
  settings {
    text key PK "src/settings.ts, plus the clocks' state"
    jsonb value
    timestamptz updated_at
  }
  instagram_posts {
    int id PK
    text kind "story | feed | reel | carousel"
    int post_id FK "null for a carousel"
    int_array post_ids
    date day "Brasília; one carousel a day"
    text status "queued | running | published | failed"
    jsonb files "Telegram file ids served at /ig"
    text permalink
    text error
  }
  ml_suggestions {
    text external_id PK
    date day PK "one batch a day"
    text title
  }
```

**What `/admin` counts:** a click is a person's when it wasn't saved as a robot, or
when it was but its user-agent isn't a robot for today's `BOT_UA` (`src/util.ts`):
clicks from before the dashboard existed had X's and Telegram's in-app browsers saved as robots.
Nothing is updated, so the Top 10 keeps the saved flag
for those older clicks. "Zero clicks" = deals posted in the period, over 24 h ago,
never clicked by a person. People = distinct IP hashes. The AI channel = `web` links
with target `ai`. Costs are only what `x_usage` and `image_usage` record, in US dollars.

**Poll options and categories:** `pollRanking` (`src/polls.ts`) is what both the poll and
`/admin/enquetes` use. Titles are categorized inside Postgres with the words of
`CATEGORIES` (`categoriesOfTitles` and friends in `src/repo.ts`), because a busy period
wouldn't fit the Worker's CPU; a test checks it answers like `categoryOf`. The 20-click
minimum counts only products with a category, and clicks are counted like `/admin`
(`BOT_UA` recount), unlike the Top 10. Stores are context, never an option.

**Health records:** each search run writes `collect_runs` (a row stuck in `running` for
25 minutes shows as interrupted) and each photo decision writes `image_runs`, including
products that were skipped. Error texts go through `safeError` first. Saving either never
stops the work. Nothing before this release was recorded.

**Data safety:** migrations are append-only and never roll back; `DROP`,
`TRUNCATE` and `DELETE` are rejected by a test. Every deploy and every night
saves a `pg_dump`, and Neon can restore any point of the last hours. Money is
always integer cents.

## 7. Reference

### Worker routes

| Route | Purpose |
|---|---|
| `GET /`, `/ofertas` | Public page with the live deals of the last 7 days. `?src=x\|ig\|tt\|yt\|tg\|wa\|share\|google` (bio and share links) gives each source its own "web" links and visit count (`site_views`); links to our other pages keep it (`withSource`) |
| `GET /go/:code` | Tracked redirect to the affiliate link (`HEAD` doesn't count as a click) |
| `GET /wa/:code` | Opens WhatsApp with the post written |
| `GET /x/:code` | Page to copy the X post or open it in the X app (share mode) |
| `GET /wr/:id` | Opens WhatsApp with the weekly Top 10 written |
| `GET /img/:id.jpg` | A post's own photo (AI scene, or a photo the admin sent), streamed from Telegram's file storage (the bot token never leaves the Worker). `:id-plain.jpg` = the picture without the price; `:id-admin.jpg` = the admin's photo, also under a scene made from it (the image job's input, "↩️ Minha foto") |
| `POST /telegram/webhook` | Bot updates: messages, buttons, channel posts (`/id`) and group joins/leaves (`chat_member`, for per-link join stats); checked with `TELEGRAM_WEBHOOK_SECRET` |
| `GET /oferta/:id-:slug` | One deal's own page: photo, price, status (live / maybe changed / ended), 90-day price history chart from `price_snapshots`, Product + Breadcrumb JSON-LD (an `Offer` only while live), join CTA, similar products (live deals sharing the most title keywords, then same store). Wrong slugs 301 to the current one. Accepts `?src=` like `/`. Breadcrumb and top link go to its category |
| `GET /categoria/:slug` | One category (`ssd`, `perifericos`, `monitores`, `games`, `audio`, `setup`, `hardware`, `gadgets`, `colecionaveis`, `leitura`, `casa`, `eletrodomesticos`): its live deals as cards, the other deals of the last 90 days as links to their price history (one per product), hand-written title and intro, CollectionPage + Breadcrumb JSON-LD. A deal's category comes from its title (`categoryOf` in `src/categories.ts`: whole-word rules, the word that comes first in the title wins), no column and no AI. Empty = `noindex`. Unknown slugs 404, other casing 301s. Accepts `?src=` like `/` |
| `GET /sitemap.xml` | Home, the categories with a deal in the last 180 days, deal pages of the last 180 days |
| `GET /feed.xml` (`/rss.xml`) | RSS of the last 14 days (links carry `?src=rss`) |
| `GET /llms.txt` | Markdown summary for AI assistants: what the site is, the MCP/API endpoints, the live deals |
| `POST /mcp` | MCP server (Streamable HTTP, stateless, JSON replies, no login): `search_deals`, `latest_deals`, `get_deal`, `community_links`. Buy links are "web" links with target `ai` (the AI channel on the dashboard). `src/mcp.ts` |
| `GET /api/ofertas`, `/api/ofertas/:id`, `/openapi.json` | Same search as JSON (`q`, `preco_max`, `loja`, `limite`) for ChatGPT GPT actions and other agents; CORS open |
| `GET /privacidade` | Privacy notice (needed to publish a GPT with actions) |
| `GET /admin`, `/admin/criar`, `/admin/ajustes` | The admin's central (`src/admin/`): **Hoje** (what needs attention, today's numbers, queue, previews to approve, networks, stores, latest posts), **Criar** (links, coupon, search, Top 10, polls, media, invite links), **Ajustes** (settings saved in `settings`). 404 unless `ADMIN_USER` + `ADMIN_PASSWORD` are set; never cached, indexed or framed |
| `GET /admin/resultados`, `/admin/ofertas`, `/admin/canais`, `/admin/categorias`, `/admin/enquetes`, `/admin/saude` | **Resultados**: overview, deals, channels and sources, categories and stores, polls (next options, votes, winners), health (last search, failed posts, photo fallbacks). `?periodo=hoje\|7\|30\|90\|custom&de=&ate=` in Brasília days |
| `POST /admin/acao`, `/admin/criar`, `/admin/ajustes` | The central's buttons and forms (`src/admin/actions.ts`): signed in and same origin only; the work finishes in the background (`waitUntil`), then back to the page with a message (`das_flash` cookie) |
| `GET /ig/:id-:n.jpg` | A picture on its way to Instagram (Instagram fetches pictures from a public address); 404 except while its `instagram_posts` row is `running` |
| `POST /internal/image?model=` | Runs a FLUX.2 model through the Worker's own AI binding for the GitHub jobs, so no API token can expire (`src/ai/images/route.ts`); bearer key derived from `TELEGRAM_WEBHOOK_SECRET` |
| `GET /admin/login`, `POST /admin/login`, `POST /admin/logout` | Signed cookie for 7 days (`Path=/admin`, HttpOnly, SameSite=Lax); forms only from the same origin; 5 tries per address every 15 minutes (`admin_login_attempts`) |
| `GET /<INDEXNOW_KEY>.txt` | IndexNow key file. With `INDEXNOW_KEY` set, every published deal page is pinged to IndexNow (Bing, which feeds ChatGPT search; Yandex…) from `finishPublishing` |
| `GET /robots.txt`, `/health` | Search engines and AI crawlers (named explicitly, same rules), sitemap link; deploy smoke test |
| `/banner*.webp`, `/og.jpg` | Static assets from `public/` |

### Bot

| Command / button | Effect |
|---|---|
| `/pendentes`, `/fila` | Previews waiting; posts waiting for their slot |
| `/buscar` | Search now (starts `collect.yml`) |
| `/resumo` | Weekly Top 10 preview |
| `/enquete`, `/enquete x` | The groups' (or X's) weekly poll preview now; ✅ sends it, ✅ on its result applies the winner |
| 🎬 / `/video id` | Short vertical video of a published deal (Reels / TikTok / Shorts) + caption, built in Actions (`src/video.ts`) |
| `/link nome` | Named invite link in each group; joins through it show on the dashboard (retention after 7 days) |
| `/id` | Chat id (for setting up groups); also answered in channels (`channel_post`) |
| 🖼️ / ↩️ | New AI photo for a preview (starts `image.yml`); back to the store photo |
| Link in the private chat | Preview from a link of any store (Shopee via its API, AliExpress, KaBuM!…); asks for price/name in one reply when the page is blocked. A photo sent with the link (as its caption) or with the reply becomes the post's picture |
| Photo replying to a preview | Swaps the post's picture for that photo (before publishing); a caption on it also replaces the text |
| `/cupom` | Coupon post (`src/coupon.ts`): code, discount, rules and step-by-step use, same ✅ / queue flow; expired coupons are never published and get a "CUPOM VENCIDO" banner |
| ✅ ❌ 🔄 ✏️ | Approve, decline, new AI text, write your own text |
| ⚡ ↩️ | Publish a queued post now; back to preview |
| 🔁 | Retry only the channels that failed |

### Channels

A post goes to every adapter in `src/channels/index.ts`, in order. `links` and `publications` store
`channel` + `target`; a retry skips every `channel:target` already sent.

| Channel | Mode | Targets | Extras |
|---|---|---|---|
| `telegram` | Automatic | Each `TELEGRAM_GROUP_IDS` | Banner on ended deals; weekly Top 10; groups' weekly poll (sent, stopped and counted by the bot) |
| `whatsapp` | `share`: button for the admin. `evolution`, `zapi`: automatic | Each `WHATSAPP_GROUP_IDS` | Session check every search run (Evolution); Top 10 by button only, in `share` mode; groups' weekly poll with a gateway (sent only: votes aren't read back) |
| `x` | `share`: button. `link`, `no-link`, `thread`: automatic | One account | `thread`: daily limit and budget (`planXPost`), link in a reply. X's own weekly poll (API modes; X closes it, the bot reads the votes once) |

### AI tasks

Every chat-model call goes through `runTask` (`src/ai/tasks.ts`). Defaults below; `AI_TASKS` changes them per task.

| Task | Asks | Models | When no model answers |
|---|---|---|---|
| `caption` | The call line of a deal, short name, hashtag | `AI_MODEL`, busy ones again after 2, 6 and 15 s | Template line; `heal.yml` or the next search tries again |
| `coupon` | The call line of a coupon | same | Template line |
| `review` | Is the line natural and right for the product? | `AI_MODEL`, each once | The line passes |
| `niche` | Which products fit `NICHE`, and their theme | `AI_MODEL`, each once | Every product fits |
| `photo-check` | White background? Too much text? Which scene? | `IMAGE_CHECK_MODEL` only | The photo's pixels decide |

### Source map

| File | Responsibility |
|---|---|
| `src/collect.ts` | Search run: ranking, cooldowns, fake-discount filter, auto-approve, healing |
| `src/collect.ts` (store mix) | `pickCandidates` takes Amazon and others first: Shopee gets `SHOPEE_MAX_PER_RUN` slots a search, more only to fill a short batch. Daily caps per kind of product: `MAX_TOYS/BOOKS/DECOR/APPLIANCES_PER_DAY` |
| `src/review.ts` | Second AI: reviews each call line (rewrite once with the reason, then the admin is asked; after 1 h the Worker's 5-minute cron sends it with name and price only, `releaseUncaptioned`), and checks the shortlist against `NICHE` (off-theme out, at most 2 per theme) |
| `src/quality.ts` | Which topics a run searches (a rotating few of `COLLECT_TOPICS`), quality rules (price floor, brand-name audio, Shopee rating/sales) and the "same kind" per-day limit |
| `src/publish.ts` | Approve / queue / publish, price check gate, ended deals. Sends by looping over the channels, never by name |
| `src/channels/*` | One adapter per channel (table above): mode, targets, text, sending, budget, banner, Top 10, health check. `index.ts` lists them in sending order |
| `src/bot.ts` | Telegram commands and buttons, links sent by the admin |
| `src/http.ts` | Worker routes and cron dispatch |
| `src/central.ts`, `src/settings.ts` | Sign of life and daily summary; what the admin changes on `/admin/ajustes` |
| `src/instagram.ts`, `src/instagram-token.ts` | When and what goes to Instagram; the renewed token, sealed |
| `src/jobs/social-art.ts`, `src/jobs/social-source.ts`, `src/video.ts` | Story, feed and carousel pictures, and the reel made of the same pieces moved by ffmpeg. Jobs only |
| `src/admin/*` | `/admin` central: `routes.ts` (login, headers), `auth.ts`, `period.ts`, `actions.ts` (every button), one file per screen (`today.ts`, `create.ts`, `adjust.ts`, `overview.ts`, `deals.ts`, `channels.ts`, `categories.ts`, `polls.ts`, `health.ts`), server-drawn SVG (`charts.ts`), inlined CSS and script (`assets.ts`). No library |
| `src/ai/client.ts` | The only code that calls chat models: fallback across providers, busy retries, timeouts, reading replies |
| `src/ai/track.ts` | Measures every AI call: a log line per attempt, a row per call in `ai_calls` (read by `/admin/saude`) |
| `src/ai/tasks.ts` | The AI tasks (table below): default parameters, `runTask` |
| `src/ai/prompts/*` | One prompt per file, each with a version saved in `posts.prompt_version` |
| `src/ai/overrides.ts` | `AI_TASKS`: models and parameters per task without code |
| `src/ai/text.ts` | What the models are told about a product, reading and cleaning replies, template lines |
| `src/ai/images/*` | Image backends: Cloudflare Workers AI, Gemini, OpenRouter |
| `src/ai.ts` | `generateCaption`: the caption task, or a template line when no model answers |
| `src/timing.ts` | Time per step of a search run (log line and the ⏱️ line of the summary) |
| `src/images.ts` | Photo check and the fallback chain: Cloudflare Workers AI (free) → Gemini (paid, `IMAGE_PAID_MONTHLY_USD`) → branded background; spend in `image_usage` |
| `src/jobs/image-tools.ts` | Pixel work with `sharp` (white/blank detection, branded background; a white card when the cut-out isn't safe). Jobs only: never import it from Worker code |
| `src/jobs/brand-art.ts`, `src/jobs/assets/` | The channel's picture around the product, and the strip under an AI scene: logo, slogan, price, discount tag and store; bundled fonts (Poppins, OFL). Jobs only |
| `src/jobs/cutout.ts` | Finds the product in a white-background photo with BiRefNet lite (MIT) through `onnxruntime-node`. Weights pinned by hash, downloaded from Hugging Face to `.cache/models` (kept by `actions/cache`); needs ~7 GB of free memory. Jobs only |
| `src/mlbatch.ts`, `src/providers/mercadolivre.ts` | Once a day, Mercado Livre best sellers (official API) sent to the admin to make affiliate links; table `ml_suggestions` |
| `src/providers/amazon-scrape.ts` | Opt-in reader of public Amazon search pages (`AMAZON_SCRAPE=on`) |
| `src/manual.ts` | Reading store pages for links the admin sends |
| `src/pricecheck.ts` | Current price (Shopee API / store page) |
| `src/schedule.ts` | Queue slots and posting window |
| `src/render.ts`, `src/preview.ts` | Post text per channel; admin preview |
| `src/site.ts`, `src/roundup.ts`, `src/share.ts` | Public pages, weekly Top 10, share links |
| `src/polls.ts` | Weekly polls, one per audience (groups: Telegram + WhatsApp; X): options from that audience's clicks per category, approval, sending through the channels' `poll` ability, closing, result. An applied winner adds a topic of its category to every search (`nudgeTopics` in `src/quality.ts`) or, for X, lets its Shopee deals take X's extra slots (`planXPost`, soft: no slot is held; `X_MODE=thread` only). Polls cut off halfway (`status_at`) are picked up by the next tick; a failed count is retried hourly up to 3 times |
| `src/categories.ts` | The site's categories and `categoryOf(title)` (Worker-safe, used by the category pages, deal breadcrumbs and the sitemap) |
| `src/providers/*`, `src/publishers/*` | Store APIs; X / WhatsApp senders |
| `src/repo.ts` | All SQL |
| `src/config.ts` | Every setting (documented in `.env.example`) |
| `src/jobs/*` | Entry points for GitHub Actions and npm scripts |
