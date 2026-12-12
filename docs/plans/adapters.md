# Plan: guardrails, AI tasks and channel adapters

Status: proposal · Each phase is one PR, merged and deployed before the next.
Every phase must keep `npm test`, `npm run typecheck` and `npm run collect:dry`
green, and must not change what goes out to the channels unless the phase says so.

## Why

1. **Docs drift** (ARCHITECTURE/README disagree with `wrangler.toml`), and the
   Worker/Node boundary is a rule in CLAUDE.md only, not a test.
2. **AI code is three copies of one HTTP client**, each with its own fallback
   rules and hard-coded parameters:

   | Task | Where | Prompt | Params | Fallback |
   |---|---|---|---|---|
   | Deal caption | `askModel`/`generateCaption`, `src/ai.ts` | `SYSTEM_PROMPT` | temp 0.9, 1500 tok | every model, then busy retries 2/6/15 s, then template |
   | Coupon caption | same | `COUPON_PROMPT` | same | same |
   | Caption review | `askJson`, `src/review.ts` | `REVIEW_PROMPT` | temp 0.2, 1500 tok | every model once, no busy retries |
   | Niche fit | `askJson`, `src/review.ts` | `NICHE_PROMPT` | temp 0.2 | same |
   | Photo check | `checkPhoto`, `src/images.ts` | `CHECK_PROMPT` | temp 0, 800 tok, 45 s | one model, no fallback |
   | Scene image | `geminiImage`/`openRouterImage`/`cloudflareImage`, `src/images.ts` | `scenePrompt()` | per backend | Workers AI → Gemini → branded background |

   Changing a prompt or a temperature means editing code. The models are one
   global list (`AI_MODEL`) for every task, apart from the photo check.
3. **Channels are hard-coded `if` blocks** in `publishEverywhere`
   (`src/publish.ts:137`), and channel knowledge is spread over `render.ts`,
   `share.ts`, `roundup.ts`, `flagEndedDeals`, `preview.ts`, `bot.ts`. Adding
   Instagram today touches all of them.

## Constraints (from CLAUDE.md, apply to every phase)

- Erasable TypeScript only: string unions and `as const` objects, no `enum`,
  no `namespace`, no parameter properties. Imports use `.ts`.
- Everything under `src/ai/` and `src/channels/` is Worker-safe: `fetch` +
  WebCrypto only, no `node:*`, no `sharp`, no `db-node.ts`. Anything needing
  those stays in `src/jobs/`.
- No file reads at runtime (the Worker has no filesystem): prompts are TS modules.
- New settings: `src/config.ts` + `.env.example` + `WORKER_KEYS` in
  `src/jobs/worker-secrets.ts` (+ `secret-keys.ts` and the workflows' "Load
  settings" step if secret).
- The AI never writes prices, links or coupon numbers; `render.ts` adds them.
- `publications` keys stay `channel:target` exactly as today (`telegram:<id>`,
  `whatsapp:<id>`, `whatsapp:`, `x:`), so retries of posts published before the
  refactor still skip what was sent.
- Approve/retry still go through `transition()`; adapters never change post status.
- Update `docs/ARCHITECTURE.md` in the same PR.

---

## Phase 0: Guardrails and doc fixes (small, do first)

**Goal:** make the later refactors safe and stop the docs drifting again.

1. **Worker import-boundary test** (`test/boundary.test.ts`): starting at
   `src/worker.ts`, follow relative `import`/`export … from` statements (regex
   over the source is enough, no TS compiler needed) and fail if any reachable
   file imports `node:*`, `postgres`, `sharp`, `src/db-node.ts` or
   `src/jobs/image-tools.ts`.
2. **Docs-drift test** (`test/docs.test.ts`): `docs/ARCHITECTURE.md` must
   mention every `.github/workflows/*.yml`, every cron string in
   `wrangler.toml`, and every table created in `migrations/`. Phase 3 adds
   "every registered channel" and Phase 2 "every AI task".
3. **Characterization tests** to protect phases 1 to 4:
   - The exact request body (`model`, `temperature`, `max_tokens`, system
     prompt) sent by caption, coupon, review, niche and photo-check calls,
     captured with `mockFetch`.
   - The exact text sent to Telegram, WhatsApp (share URL and Evolution body)
     and X (each `X_MODE`) by `publishEverywhere` for a deal and a coupon
     fixture, plus the `publications` rows written and the retry `done` behaviour.
4. **Fix the docs**: search schedule is 3×/day (6h, 12h, 18h) in README and
   ARCHITECTURE §4.1; add `image.yml`, the campaign cron `37 * * * *`,
   `releaseUncaptioned` in the 5-min cron, the Evolution VM, and the
   `image_usage` / `ml_suggestions` tables; refresh README "Files".

**Done when:** tests pass on `main` as is, and fail if you add `import "node:fs"`
to `src/render.ts` or delete `image.yml` from ARCHITECTURE.

---

## Phase 1: One AI client (internal, no behaviour change)

**Goal:** a single place that talks to chat-completion providers.

New `src/ai/client.ts` (move `resolveModel`, `BusyError`, `contentText`,
think-stripping from `src/ai.ts`):

```ts
export type ChatPart = { type: "text"; text: string } | { type: "image"; mime: string; base64: string };

export type ChatRequest = {
  task: string;                 // for logs and errors: "caption", "review"...
  models: string[];             // "groq:openai/gpt-oss-20b", ...
  system: string;
  user: string | ChatPart[];
  temperature: number;
  maxTokens: number;
  budgetMs: number;             // whole call, every model and retry
  perModelMs: number;
  busyRetries: number[];        // e.g. [2000, 6000, 15000]; [] = none
  accept: (text: string) => boolean; // reply usable? else next model
};

export type ChatResult =
  | { ok: true; text: string; model: string; ms: number }
  | { ok: false; errors: string[] };

export async function chat(ai: AiConfig, req: ChatRequest): Promise<ChatResult>;
```

- Handles: key lookup per provider, the `X-Title` header, timeouts, 429/502/503
  as busy, reading `content` / `reasoning` / `reasoning_content`, `<think>` blocks,
  image parts as `image_url` data URLs.
- `askModel`, `askJson` and `checkPhoto` become thin wrappers over `chat()` with
  **today's exact parameters** (the photo check keeps one model and no busy
  retries, so its behaviour doesn't change in this phase).
- `src/ai.ts` keeps its public functions (`generateCaption`, `parseAiReply`,
  `templateCaption`…) so no caller changes yet.

### 1.1 Timing: measure before optimizing

Nothing records today how long each AI call, store search or publish takes, so
any speed work would be a guess. Add measurement here, because `chat()` is now
the one place every AI call passes through.

- **Per AI call:** `chat()` emits one structured log line per attempt and per
  call: `{ task, model, ms, outcome: "ok" | "busy" | "timeout" | "http_<n>" |
  "unusable", attempt, runtime: "worker" | "jobs" }`. Visible in Cloudflare
  observability (already enabled in `wrangler.toml`) and the Actions logs.
- **Kept for analysis:** migration `015_ai_calls.sql` with table `ai_calls`
  (`id bigserial`, `at timestamptz`, `task`, `model`, `ms int`, `outcome`,
  `runtime`, `post_id int null`). One row per call, not per attempt (tens of rows a
  day, a few KB). Written with `ctx.waitUntil` in the Worker so it never delays a
  reply; a failed insert is only logged. Rows are never deleted (CLAUDE.md), so
  keep them small. If it ever matters, a later migration can add a monthly
  rollup table and stop writing raw rows.
  (Phase 2's `prompt_version` migration becomes `016`.)
- **Per collect run:** `runCollect` times its steps (housekeeping, store
  searches per store, ranking, niche filter, and per pick: photo check, caption,
  review, preview) and prints a one-line breakdown at the end, also added to the
  admin's search summary as a compact line, e.g.
  `⏱️ 3m12s · lojas 41s · IA 2m05s · prévias 9s`.
- **Actions startup:** the `collect.yml` log already shows each step's time; note
  the `npm install` share across a week of runs. No code needed, just look.
- **Read it:** `/stats` gains an "IA" block over the chosen days: per task and
  model, calls, success rate, median and p90 ms. Query in `src/repo.ts`.

After about a week of real runs, these numbers decide Phase 5.

**Done when:** the Phase 0 request-body tests pass unchanged, `ai:check` gives
the same hit rate as before, `ai_calls` gets rows from both a collect run and a
link pasted in the Worker, and the search summary shows the time breakdown.

---

## Phase 2: AI tasks (the "AI adapters"): prompts and parameters in one place

**Goal:** change a prompt, model list, temperature, timeout or fallback for one
task without touching the code that uses it, and parameters without any code change.

### 2.1 Layout

```
src/ai/
  client.ts            Phase 1
  tasks.ts             registry + runTask()
  overrides.ts         parses AI_TASKS (env) and merges it over the defaults
  prompts/
    caption.ts         SYSTEM_PROMPT today
    coupon.ts          COUPON_PROMPT
    review.ts          REVIEW_PROMPT
    niche.ts           NICHE_PROMPT ({NICHE})
    photo-check.ts     CHECK_PROMPT
    scene.ts           scenePrompt()
```

### 2.2 A task is data plus two functions

```ts
export type AiTask<In, Out> = {
  name: "caption" | "coupon" | "review" | "niche" | "photo-check";
  prompt: { version: string; system: (vars: PromptVars) => string };
  buildUser: (input: In) => string | ChatPart[];
  parse: (text: string) => Out | undefined;   // undefined = try the next model
  fallback?: (input: In) => Out;              // e.g. templateCaption
  defaults: {
    models: "default" | string[];             // "default" = AI_MODEL
    temperature: number;
    maxTokens: number;
    budgetMs: { worker: number; jobs: number };   // Worker 22 s vs Actions 90 s today
    perModelMs: number;
    busyRetries: number[];
  };
};

export async function runTask<In, Out>(cfg: Config, task: AiTask<In, Out>, input: In, where: "worker" | "jobs"):
  Promise<{ out: Out; model: string; promptVersion: string } | { out?: Out; error: string }>;
```

- Prompts are plain template strings in TS modules (works in both runtimes, no
  build step) with a `version` (e.g. `"caption@2026-12-11"`) bumped whenever the text changes.
- `PromptVars`: `niche`, `campaign`, `recent` captions, `feedback`. Each prompt
  only uses what it needs; nothing about prices or links is ever a variable
  the model is asked to write back.
- Callers become one line, e.g. `runTask(cfg, CAPTION, candidate, "jobs")`, and
  the existing helpers (`generateCaption`, `reviewCaption`, `nicheFit`,
  `checkPhoto`) are kept as wrappers so `collect.ts`, `bot.ts` and `manual.ts`
  don't change.

### 2.3 Changing parameters without code: `AI_TASKS`

One optional repo Variable holding JSON, merged over the defaults:

```json
{
  "caption":     { "temperature": 0.8, "models": ["groq:openai/gpt-oss-120b", "gemini:gemini-flash-latest"] },
  "review":      { "models": ["gemini:gemini-flash-latest"], "maxTokens": 600 },
  "photo-check": { "models": ["gemini:gemini-flash-latest", "groq:meta-llama/llama-4-scout"] },
  "niche":       { "off": true }
}
```

- Validated in `overrides.ts`: unknown task or key → warning in the logs and the
  default is used (a typo must never stop a collect run). `off: true` skips the
  task where that's safe (niche, review, photo-check); it is refused for
  caption, which falls back to the template instead.
- Add `AI_TASKS` to `WORKER_KEYS` and `.env.example`. Jobs see a change on the
  next run; the Worker on the next deploy (same as every other setting).
- Existing `AI_MODEL` and `IMAGE_CHECK_MODEL` keep working as defaults.

### 2.4 Image generation backends

`src/ai/images/{cloudflare,gemini,openrouter}.ts`, each
`generate(photo, prompt, model) → UploadedImage`, chosen by prefix as today
(`IMAGE_MODEL`). `decideImage`, the budget in `image_usage` and the branded
background fallback (`src/jobs/image-tools.ts`) stay as they are. The scene
prompt moves to `prompts/scene.ts` and gets the "same product, no text" rule
from CLAUDE.md as a test.

### 2.5 Record what was used

Migration `016_ai_prompt_version.sql`: `ALTER TABLE posts ADD COLUMN IF NOT
EXISTS prompt_version text;` (append-only). Store it next to `ai_model` when a
caption is written. `/stats` can then show clicks per prompt version, so a
prompt change can be judged by results, not by feel.

### 2.6 Trying a change before shipping it

Extend `src/jobs/ai-check.ts` into a small lab:

```bash
npm run ai:check -- --task caption --rounds 1 --products 10            # current setup
npm run ai:check -- --task caption --set '{"temperature":0.6}'         # one-off override
npm run ai:check -- --task review --model groq:openai/gpt-oss-120b
```

It prints each product, the output, the model, the time and the hit rate, side by
side when `--set` is given. Same via `ai-check.yml` inputs with production keys.

**Done when:** every AI call goes through `runTask`; `AI_TASKS` changes
temperature/models in a dry run; Phase 0 request-body tests pass with no
override; the docs test checks every task is in ARCHITECTURE.

*Optional later:* prompt A/B variants (`prompt.variants` picked by post id) and
editing a prompt from Telegram (`/prompt caption` stored in a new table). Both
are easy on top of this structure; leave them until `prompt_version` stats
show that tuning pays off.

---

## Phase 3: Channel adapters (Telegram, X, WhatsApp)

**Goal:** `publishEverywhere` becomes a loop; each channel lives in one folder.

### 3.1 Interface

```ts
// src/channels/types.ts
export type ChannelKey = "telegram" | "whatsapp" | "x" | "instagram";

export type ChannelAdapter = {
  key: ChannelKey;
  /** "auto": the bot sends; "manual": a share button for the admin; "off". */
  mode(cfg: Config): "auto" | "manual" | "off";
  /** Group/chat ids, or [""] for one-account channels (X, share mode). */
  targets(cfg: Config): string[];
  /** Text for this channel; `link` is this target's /go URL. */
  render(cfg: Config, post: PostRow, link: string): string;
  /** auto mode: sends and returns the external id (message / tweet id). */
  send?(ctx: SendContext, target: string, post: PostRow, link: string): Promise<string>;
  /** manual mode: the button shown on the admin's preview. */
  shareButton?(cfg: Config, code: string): Button;
  /** Optional abilities, checked by the caller instead of `if (channel === …)`. */
  canPublish?(ctx: SendContext, post: PostRow): Promise<true | string>; // X budget / daily limit
  markEnded?(cfg: Config, externalId: string, target: string, banner: string, post: PostRow): Promise<void>;
  renderRoundup?(cfg: Config, posts: PostRow[], linkFor: (p: PostRow) => string): string;
  healthCheck?(cfg: Config): Promise<string | undefined>; // Evolution session
};
```

`SendContext = { cfg, db, log }`. Adapters never call `transition()`.

### 3.2 Generic loop (in `src/publish.ts`)

```ts
for (const ch of enabledChannels(cfg)) {
  const mode = ch.mode(cfg);
  if (mode === "off") continue;
  for (const target of ch.targets(cfg)) {
    const key = `${ch.key}:${target}`;
    const code = await getOrCreateLink(db, post.id, ch.key, target);
    if (mode === "manual") { /* record 'manual' once, push ch.shareButton */ continue; }
    if (done.has(key)) { result.ok.push(label); continue; }
    const allowed = ch.canPublish ? await ch.canPublish(ctx, post) : true;
    if (allowed !== true) { result.skipped.push(`${label}: ${allowed}`); continue; }
    try { const id = await ch.send!(ctx, target, post, goUrl(cfg, code)); /* record 'sent' */ }
    catch (e) { /* record 'failed' */ }
  }
}
```

### 3.3 Steps (one PR each, or one PR with three commits)

1. `src/channels/telegram.ts`: wraps `sendPost`, `renderTelegram`,
   `editAnyMessage` (markEnded), `roundupTelegram`. Registry
   `src/channels/index.ts` with `[telegram]` + the old X/WhatsApp blocks still inline.
2. `src/channels/x.ts`: all four `X_MODE`s; `publishXThread` and the budget/daily
   limit move into `send` + `canPublish`. `share` mode → `mode() = "manual"`.
3. `src/channels/whatsapp.ts`: share / Evolution / Z-API; `ensureWhatsAppConnected`
   becomes `healthCheck`, called by `collect.ts` for every adapter that has one.
4. Switch `flagEndedDeals` and `sendRoundup` to loop over adapters with
   `markEnded` / `renderRoundup`. `/stats` and `preview.ts` read the registry for
   labels and buttons instead of naming channels.
5. Delete the old inline blocks. `src/publishers/*` stay as the low-level API
   clients the adapters call (or move into `src/channels/<key>/api.ts`).

**Done when:** Phase 0 characterization tests pass unchanged (same texts, same
`publications` rows, same retry skips), and `grep -n '"telegram"\|"whatsapp"\|"x"'`
outside `src/channels/`, `types.ts`, `repo.ts` and `config.ts` finds nothing new.

---

## Phase 4: Instagram adapter

Only after Phase 3. Facts to design around:

- **API:** Instagram Graph API (Content Publishing) needs an Instagram
  professional account linked to a Facebook Page and a Meta app; long-lived
  tokens last 60 days → store a refresh step (a job or the 5-min cron once a week).
- **Flow:** create a media container with a public `image_url` (our
  `/img/<id>.jpg` or the store photo), poll its status, then `media_publish`.
  Fits in the Worker (fetch only) if the image is ready.
- **Images:** feed photos must be JPEG with an aspect ratio between 4:5 and
  1.91:1. Store photos that don't fit need resizing/padding → done with `sharp`
  in `src/jobs/` at collect/image time and stored in Telegram like AI scenes,
  never in the Worker.
- **Links:** captions don't make links clickable → the adapter renders
  "🔗 link na bio" and the bio points at the site with `?src=ig` (already tracked
  in `site_views`); no per-post `/go` click data for Instagram.
- **Limits:** a daily publishing cap per account → `canPublish`.
- **Mode:** start with `INSTAGRAM_MODE=manual` (a button that opens the post
  text and image for copy), then `auto` once the Meta app is approved.
- New settings in `config.ts`, `.env.example`, `WORKER_KEYS`, `secret-keys.ts`.

Stories/Reels can come later through `video.yml` (it already builds vertical videos).

---

## Phase 5: Performance, driven by the Phase 1 numbers

Pick only the items the data supports; skip the rest. Candidates, roughly from
most to least likely to matter (estimates from reading the code, not measured):

| If the numbers show… | Then |
|---|---|
| AI is most of a collect run | Use `AI_TASKS` to give review/niche/photo-check a fast small model first (no code). If still slow, process 2–3 picks at a time in `runCollect` (bounded concurrency, e.g. a tiny `mapLimit` in `util.ts`), keeping captions in order so the "don't repeat recent lines" rule still sees the batch's earlier lines. Watch `busy` outcomes in `ai_calls`: more 429s means back off. |
| One model is often busy or slow | Reorder or drop it in `AI_TASKS` for that task, using its success rate and p90 from `/stats`. |
| Links pasted in the Worker often fall back to `heal.yml` | Give the Worker's caption task a model list of only the fastest models (`budgetMs.worker` stays within the Worker limit). |
| `npm install` is a large share of each Actions run | Add npm caching to the workflows (`actions/setup-node` with `cache`), or cache `node_modules` keyed on `pnpm-lock.yaml`/`package-lock`. Keep `--omit=dev` on job workflows. |
| Store searches are slow | Run the per-store searches in parallel (they're independent); keep Amazon scraping sequential and polite as CLAUDE.md requires. |
| Publishing to many groups is slow | Only then send to Telegram groups in small parallel batches, staying under Telegram's per-bot limits. Not expected with a handful of groups. |

Each item is its own small PR with a before/after from `ai_calls` or the run
summary line.

---

## Order and size

| Phase | Risk | Size | Depends on |
|---|---|---|---|
| 0 Guardrails + docs | none | S | — |
| 1 AI client + timing | low | M | 0 |
| 2 AI tasks + `AI_TASKS` + lab | low–medium | M | 1 |
| 3 Channel adapters | medium (touches publishing) | M–L | 0 |
| 4 Instagram | medium (new external API, Meta approval) | M | 3 |
| 5 Performance | low per item | S each | 1 + a week of data |

Phases 1–2 and 3 are independent after Phase 0 and can be done in either order.
Phase 5 starts once Phase 1 has collected about a week of numbers.
Deploy each phase and watch one real collect run plus one publish before the next.
