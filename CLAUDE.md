# CLAUDE.md

Small affiliate-deals bot. Full overview and setup in [README.md](./README.md);
how the parts fit together in [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) (keep it
up to date when you add a route, cron, workflow, table or provider).

## Shape
- **No build step.** Node 22.18+ runs `.ts` directly (type stripping). Use only
  erasable TypeScript: no `enum`, no `namespace`, no constructor parameter
  properties. Relative imports use the real `.ts` extension.
- **Two runtimes, one codebase:**
  - GitHub Actions runs `src/jobs/*.ts` (collect, migrate, set-webhook) with
    a TCP Postgres connection (`src/db-node.ts`, `postgres` package).
  - The Cloudflare Worker (`src/worker.ts` → `src/http.ts`) talks to Neon over
    HTTP (`@neondatabase/serverless`). Code reachable from `http.ts` must not
    import `node:*` modules or `db-node.ts`; use `fetch` and WebCrypto.
- All SQL lives in `src/repo.ts` behind the tiny `Db` interface (`src/db.ts`).
- Settings come only from env vars (`src/config.ts`, documented in
  `.env.example`). In GitHub, every repo Variable is exported
  automatically by `src/jobs/gh-export-env.ts`, but Secrets only when listed in
  `src/jobs/secret-keys.ts` and in each workflow's "Load settings" step (never
  `toJSON(secrets)`: in a public repo GitHub holds those runs as possibly
  malicious, which silently stopped collect and deploy). Worker settings are the
  `WORKER_KEYS` list in `src/jobs/worker-secrets.ts`, so add new Worker
  settings there.

## Rules
- Database: migrations in `migrations/` are append-only and never rolled
  back. Never DROP/TRUNCATE/DELETE (enforced by `test/unit.test.ts`).
- Money is integer cents.
- The AI never writes prices or links; `src/render.ts` adds them.
- Every chat-model call is a task in `src/ai/tasks.ts` run with `runTask`. Prompts are in
  `src/ai/prompts/`; bump `version` when the text changes. Everything in `src/ai/` must run in the Worker.
- Channels are adapters in `src/channels/` (interface in `types.ts`): publishing code loops over
  `CHANNELS` and asks what one can do, never which one it is. Adapters never change a post's status,
  and a channel's `key` is never renamed (retries skip by `key:target`).
- `test/fixtures/golden/` pins what each channel and model is sent. If a change there is
  intended, rewrite it with `UPDATE_GOLDEN=1 npm test` and read the diff.
- Links the admin sends (`src/manual.ts`) are stored as `affiliate_url`
  byte for byte: never rewrite them, or the affiliate tag can be lost. The two
  exceptions carry no affiliate tracking at all: an Amazon link without the
  admin's `AMAZON_PARTNER_TAG` (`affiliateLinkFor`) becomes
  `amazon.com.br/dp/<ASIN>?tag=<tag>`, and a plain `shopee.com.br` product page
  (`shopeeLinkFor`) becomes the admin's Shopee short link (sub-id = post ref).
  Links can be from any store; its key comes from the address (`marketplaceOf`).
- Amazon product data comes from links the admin sends, the official API, or
  the opt-in search-page reader (`src/providers/amazon-scrape.ts`, only with
  `AMAZON_SCRAPE=on`, which the owner chose knowing it can conflict with the
  Associates agreement). Keep it off by default and polite (few requests,
  pauses, stop at the first captcha); never crawl Amazon anywhere else.
- Photos: a post's own photo (AI scene, or one the admin sent: `image_source = 'admin'`,
  used as sent, never auto-replaced) lives in Telegram (`posts.image_file_id`)
  and is served at `/img/<id>.jpg`; `posts.image_url` points there and
  `POST_SELECT` returns it as `image_url` (else the store photo). The image
  model must keep the product identical and add no text (`src/images.ts`). A
  white-background photo never goes out from the jobs: the last fallback is the
  branded background (`src/jobs/image-tools.ts`, uses `sharp`, never import it
  from Worker code). The product is cut out by a model (`src/jobs/cutout.ts`),
  never by colour: white products lose pieces. In doubt, use the white card.
  Our pictures show the price (`src/jobs/brand-art.ts`; AI scenes in a strip below,
  never over the scene), so each is kept twice, with and without:
  `postImageFileId` serves the one without when the price changed.
  Mercado Livre is read only through its official API.
- The admin's photo (`image_source = 'admin'`) is also kept in `posts.admin_file_id`:
  it is the image job's input and what "↩️ Minha foto" brings back, never our
  branded picture. An `auto` image job never replaces it.
- Weekly polls (`src/polls.ts`) go out only after the admin's ✅, and a winner counts
  only after a second ✅ (for `POLL_WINNER_DAYS`). Say exactly what a winner does:
  the groups' adds a search topic; X's only opens X's extra slots (soft, never
  holds a slot, only in `X_MODE=thread`).
- `/admin/ajustes` saves to `settings` (`src/settings.ts`): the environment gives defaults, a saved
  value wins. New entry points must use `withSettings`, and never rename a setting's key.
- Instagram (`src/instagram.ts`) isn't a channel: the Worker picks and dispatches, only
  `src/jobs/instagram.ts` posts. Never retry one automatically (it may have gone out), never give the
  Worker the token, and draw its pictures from the product, never from a post's finished picture.
- Coupons (`/cupom`, `src/coupon.ts`) are posts with `kind = 'coupon'`,
  `price_cents = 0` and their details in `posts.coupon` (jsonb). Product-only
  queries (site cards, deal pages, sitemap, roundup, price re-checks) must
  filter `p.kind = 'deal'`. Coupon numbers come from the admin, never the AI.
- Approve must stay idempotent: it wins `transition(db, id, "pending", ...)`
  once (to `publishing`, or to `queued` when the queue is on); a queued post is
  published only through `transition(db, id, "queued", "publishing")`. Retry
  goes through the same gate from `failed`/`partial` and skips every
  destination already in `publications` as sent, so nothing is posted twice.

## Commands
```bash
npm test          # node:test; flow tests need TEST_DATABASE_URL (real Postgres)
npm run typecheck
npm run collect:dry
```
