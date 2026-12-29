import type { AiTracker } from "./ai/client.ts";
import { parseTaskOverrides, type TaskOverrides } from "./ai/overrides.ts";
import type { AmazonScrapeConfig } from "./providers/amazon-scrape.ts";
import { DEFAULT_TOPICS, type QualityRules } from "./quality.ts";
import { parsePostingHours, type QueueSettings } from "./schedule.ts";

/**
 * All settings come from environment variables (GitHub secrets/vars for the
 * cron job, Worker secrets/vars for the Cloudflare Worker, `.env` locally).
 * See `.env.example` for what each one does.
 */
export type Env = Record<string, string | undefined>;

export type WhatsAppMode = "share" | "evolution" | "zapi" | "off";
export type XMode = "share" | "off" | "link" | "no-link" | "thread";

export interface Config {
  databaseUrl: string;
  /** /admin dashboard login (ADMIN_USER, ADMIN_PASSWORD); off unless both are set. */
  admin?: { user: string; password: string; secret: string };
  /** Public URL of the Cloudflare Worker, e.g. https://das-promos.you.workers.dev */
  publicBaseUrl: string;
  telegram: {
    botToken: string;
    /** Where previews are sent (your private chat with the bot, or a private admin group). */
    adminChatId: string;
    /** Telegram user ids allowed to tap Approve/Decline. Defaults to adminChatId. */
    adminUserIds: string[];
    webhookSecret: string;
    /** Public groups/channels that receive approved posts. */
    groupChatIds: string[];
  };
  whatsapp: {
    mode: WhatsAppMode;
    groupIds: string[];
    evolution?: { baseUrl: string; apiKey: string; instance: string; channelPhotos?: boolean };
    zapi?: { instanceId: string; token: string; clientToken: string };
  };
  x: {
    mode: XMode;
    credentials?: { apiKey: string; apiSecret: string; accessToken: string; accessTokenSecret: string };
    /** Shown instead of the link when mode is "no-link" (and in "thread" when there's no link reply). */
    noLinkText: string;
    /** "thread": at most this many X posts a day. */
    dailyPosts: number;
    /** "thread": hard cap per calendar month (Brasília), spread evenly over the days. */
    monthlyBudgetUsd: number;
    /** X's per-request prices (pay-per-use); update if X changes them. */
    postCostUsd: number;
    linkPostCostUsd: number;
    /** Reading a post back (the weekly poll's result). */
    readCostUsd: number;
    /** "thread": Shopee products get extra slots only when the title has one of these. */
    shopeeExtraWords: string[];
  };
  amazon?: {
    clientId: string;
    clientSecret: string;
    partnerTag: string;
    keywords: string[];
    tokenUrl: string;
  };
  /** Opt-in reading of public Amazon search pages (AMAZON_SCRAPE=on), see providers/amazon-scrape.ts. */
  amazonScrape?: AmazonScrapeConfig;
  shopee?: {
    appId: string;
    appSecret: string;
    keywords: string[];
    sortType: number;
  };
  /** AliExpress Affiliate API: name, photo and BRL price for AliExpress links the admin sends. */
  aliexpress?: { appKey: string; appSecret: string; trackingId?: string };
  /** `models` are tried in order: free models are often busy (HTTP 429). */
  ai: AiConfig;
  selection: {
    postsPerRun: number;
    minDiscountPct: number;
    cooldownDays: number;
    pendingTtlHours: number;
    /** Offers whose title has any of these words are skipped (BLOCKED_WORDS). */
    blockedWords: string[];
    /** Skip offers that were cheaper in the last 30 days: the "discount" isn't real. */
    skipFakeDiscounts: boolean;
    /** At most this many products of the same kind ("fone", "perfume"...) in 24 hours (MAX_SAME_KIND_PER_DAY). */
    maxSameKindPerDay: number;
    /** ...and per search run, so two of one kind never go out back to back (MAX_SAME_KIND_PER_RUN). */
    maxSameKindPerRun: number;
    /** Toys/collectibles and books/manga a day. */
    maxToysPerDay: number;
    maxBooksPerDay: number;
    /** Home decoration and appliances a day (MAX_DECOR_PER_DAY, MAX_APPLIANCES_PER_DAY). */
    maxDecorPerDay: number;
    maxAppliancesPerDay: number;
    /** Shopee offers per search while other stores have enough; it gets more only to fill a short batch (SHOPEE_MAX_PER_RUN). */
    shopeeMaxPerRun: number;
    /** Price floor, audio brands/price, Shopee rating and sales (see quality.ts). */
    quality: QualityRules;
    /** Broad topics; each run searches `topicsPerRun` of them per store (COLLECT_TOPICS, TOPICS_PER_RUN). */
    topics: string[];
    topicsPerRun: number;
  };
  /** Approved posts are spaced out inside a posting window (see schedule.ts). */
  queue: QueueSettings;
  /** Previews with at least this discount (and real AI text, no fake discount) are approved automatically. 0 = off. */
  autoApproveMinDiscountPct: number;
  /** Mercado Livre developer app: a daily batch of products for the admin to make affiliate links. */
  mercadolivre?: { appId: string; clientSecret: string; picks: number; categories: string[] };
  /** Public deals page (GET /). */
  site: { name: string; telegramUrl?: string; whatsappUrl?: string; xUrl?: string; tiktokUrl?: string; googleVerification?: string; bingVerification?: string };
  /** IndexNow key (8-128 letters, digits, "-"): new deal pages are announced to Bing & co. Off when empty. */
  indexNowKey?: string;
  /** Product photos: AI scenes instead of white backgrounds / text-heavy store photos (src/images.ts). */
  images: ImageConfig;
  /** Your Associates tag: links the admin sends without it get a tagged link (works without the API). */
  amazonPartnerTag?: string;
  footer: string;
  /** Sale-day campaign (e.g. 11.11): slogan on posts and the site, hourly searches, "Top do dia". Off after `until`. */
  campaign?: Campaign;
  githubDispatch?: { token: string; repo: string; workflow: string; ref: string };
  /** Weekly polls (src/polls.ts): one for the groups (Telegram + WhatsApp), one for X, each on its own schedule. */
  polls: PollSettings;
  /** What /admin/ajustes changes (src/settings.ts); these are the values until the admin saves others. */
  control: Control;
  instagram: InstagramConfig;
}

export interface Hours {
  /** Brasília hours, e.g. 8 to 23 = from 08:00 until 22:59. */
  startHour: number;
  endHour: number;
}

export interface Control {
  /** Nothing goes out by itself until the admin resumes; approved posts wait in the queue. */
  paused: boolean;
  /** Telegram posts in these hours arrive without a sound. */
  quiet: Hours & { on: boolean };
  /** The day's numbers, sent to the admin. */
  summary: { on: boolean; hour: number };
  /** Stores the search skips (SEARCH_STORES). */
  storesOff: string[];
  whatsappOn: boolean;
  /** Automatic X posts (API modes): on/off, minutes between two, and the hours. */
  x: Hours & { on: boolean; gapMinutes: number };
}

export type InstagramKind = "story" | "feed" | "reel" | "carousel";

export interface InstagramConfig extends Hours {
  /** There's a token (INSTAGRAM_ACCESS_TOKEN). The Worker only knows that there is one: the jobs post. */
  ready: boolean;
  /** Only in the GitHub jobs. */
  token?: string;
  on: boolean;
  perDay: Record<Exclude<InstagramKind, "carousel">, number>;
  /** The day's best deals in one post, once a day. */
  carousel: boolean;
  carouselHour: number;
}

export type PollAudience = "groups" | "x";

export interface PollSchedule {
  /** When the preview goes to the admin (Brasília); undefined = this poll is off. */
  at?: { day: number; hour: number };
  /** How long the poll stays open once sent. */
  hours: number;
}

export interface PollSettings {
  groups: PollSchedule;
  x: PollSchedule;
  /** How long an applied winner steers the searches (groups) or X's slots (x). */
  winnerDays: number;
}

const WEEKDAYS: Record<string, number> = {
  sun: 0, dom: 0, mon: 1, seg: 1, tue: 2, ter: 2, wed: 3, qua: 3, thu: 4, qui: 4, fri: 5, sex: 5, sat: 6, sab: 6,
};

/** POLL_GROUPS_AT / POLL_X_AT: "WED 19" or "qua 19h" (Brasília); "off" turns that poll off; empty = `fallback`. */
export function parsePollAt(name: string, raw: string | undefined, fallback: string): PollSchedule["at"] {
  const value = (raw?.trim() || fallback).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  if (["off", "no", "0", "false", "nao"].includes(value)) return undefined;
  const m = value.match(/^([a-z]{3})[a-z-]*\s+(\d{1,2})(?:h|:00)?$/);
  const day = m ? WEEKDAYS[m[1]!] : undefined;
  const hour = m ? Number(m[2]) : NaN;
  if (day === undefined || !(hour >= 0 && hour <= 23)) {
    throw new Error(`${name} must look like "WED 19" or "qua 19h" (Brasília), or "off" (got "${raw}")`);
  }
  return { day, hour };
}

export interface ImageConfig {
  /**
   * Image models that make the scene, tried in order (comma separated):
   * "cloudflare:<model>" (free daily allowance), "gemini:<model>" (paid) or
   * "openrouter:<model>". Empty = no AI scenes (the branded background still applies).
   */
  model?: string;
  /** Vision models that look at the store photo (white background? lots of text?), AI_MODEL-style, tried in order. */
  checkModels: string[];
  /** At most this many AI images a day. */
  dailyLimit: number;
  /** Money a month for paid image models (Gemini, paid OpenRouter); 0 = never use them. */
  paidMonthlyUsd: number;
  paidCostUsd: number;
  /** Workers AI (the free first choice), run by our own Worker (src/ai/images/route.ts): no API token to expire. */
  worker?: { baseUrl: string; secret: string };
  /** Workers AI through Cloudflare's API, tried when the Worker can't. */
  cloudflare?: { accountId: string; token: string };
  /** A separate billed Gemini key for images, so the text calls stay on the free tier. */
  geminiKey?: string;
}

/** An OpenAI-compatible chat API. Free tiers are per provider, so several of them don't run out together. */
export interface AiProvider {
  baseUrl: string;
  apiKey?: string;
}

export interface AiConfig {
  /** Where unprefixed AI_MODEL entries go (AI_BASE_URL, OpenRouter by default). */
  baseUrl: string;
  apiKey?: string;
  /**
   * Tried in order. "groq:<model>", "gemini:<model>", "cerebras:<model>" or
   * "openrouter:<model>" use that provider's key; anything else uses AI_BASE_URL.
   */
  models: string[];
  providers: Record<string, AiProvider>;
  /** Who the group is for (NICHE): only the public page uses it; captions are about the product. */
  niche?: string;
  /** Models and parameters changed per AI task (AI_TASKS). */
  tasks?: TaskOverrides;
  /** Where AI calls are measured (src/ai/track.ts); not a setting. */
  tracker?: AiTracker;
}

const OPENROUTER_URL = "https://openrouter.ai/api/v1";

/** Only the AI settings (the AI check job runs with just these). */
export function loadAiConfig(env: Env): AiConfig {
  const key = (name: string) => env[name]?.trim() || undefined;
  return {
    baseUrl: (key("AI_BASE_URL") || OPENROUTER_URL).replace(/\/+$/, ""),
    apiKey: key("AI_API_KEY") || key("OPENROUTER_API_KEY"),
    models: list(env.AI_MODEL || env.OPENROUTER_MODEL),
    providers: {
      openrouter: { baseUrl: OPENROUTER_URL, apiKey: key("OPENROUTER_API_KEY") || key("AI_API_KEY") },
      groq: { baseUrl: "https://api.groq.com/openai/v1", apiKey: key("GROQ_API_KEY") },
      gemini: { baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", apiKey: key("GEMINI_API_KEY") },
      cerebras: { baseUrl: "https://api.cerebras.ai/v1", apiKey: key("CEREBRAS_API_KEY") },
    },
    niche: key("NICHE"),
    tasks: parseTaskOverrides(env.AI_TASKS),
  };
}

/** Gemini's free tier reads images well; without a Gemini key, the first AI_MODEL entry is tried. */
export function loadImageCheckModels(env: Env): string[] {
  const chosen = list(env.IMAGE_CHECK_MODEL);
  if (chosen.length) return chosen;
  // The "latest" one alone was busy or silent for most photos of a search; the light one answers.
  return env.GEMINI_API_KEY?.trim() ? ["gemini:gemini-3.5-flash-lite", "gemini:gemini-flash-latest"] : list(env.AI_MODEL || env.OPENROUTER_MODEL).slice(0, 1);
}

export function list(value: string | undefined): string[] {
  return (value ?? "")
    .split(/[,\n;]/)
    .map((v) => v.trim())
    .filter(Boolean);
}

function num(value: string | undefined, fallback: number): number {
  const n = Number.parseFloat((value ?? "").replace(",", "."));
  return Number.isFinite(n) ? n : fallback;
}

function int(value: string | undefined, fallback: number): number {
  const n = Number.parseInt(value ?? "", 10);
  return Number.isFinite(n) ? n : fallback;
}

function bool(value: string | undefined, fallback: boolean): boolean {
  const v = value?.trim().toLowerCase();
  if (!v) return fallback;
  return !["false", "0", "no", "nao", "não", "off"].includes(v);
}

/** Only https links end up on the public page. */
function httpsUrl(value: string | undefined): string | undefined {
  const v = value?.trim();
  return v && /^https:\/\/\S+$/.test(v) ? v : undefined;
}

function req(env: Env, name: string): string {
  const v = env[name]?.trim();
  if (!v) throw new Error(`Missing required setting ${name} (see .env.example)`);
  return v;
}

export const MIN_ADMIN_PASSWORD = 12;

const DEFAULT_KEYWORDS = "fone bluetooth,air fryer,smartwatch,cafeteira,mouse gamer";

export function loadConfig(env: Env): Config {
  const botToken = req(env, "TELEGRAM_BOT_TOKEN");
  const adminChatId = req(env, "TELEGRAM_ADMIN_CHAT_ID");
  const adminUserIds = list(env.TELEGRAM_ADMIN_USER_IDS);

  const waMode = (env.WHATSAPP_MODE?.trim() || "share") as WhatsAppMode;
  if (!["share", "evolution", "zapi", "off"].includes(waMode)) {
    throw new Error(`WHATSAPP_MODE must be share | evolution | zapi | off (got "${waMode}")`);
  }
  const xMode = (env.X_MODE?.trim() || "share") as XMode;
  if (!["share", "off", "link", "no-link", "thread"].includes(xMode)) {
    throw new Error(`X_MODE must be share | off | link | no-link | thread (got "${xMode}")`);
  }

  const config: Config = {
    databaseUrl: req(env, "DATABASE_URL"),
    publicBaseUrl: req(env, "PUBLIC_BASE_URL").replace(/\/+$/, ""),
    telegram: {
      botToken,
      adminChatId,
      adminUserIds: adminUserIds.length ? adminUserIds : [adminChatId],
      webhookSecret: env.TELEGRAM_WEBHOOK_SECRET?.trim() ?? "",
      groupChatIds: list(env.TELEGRAM_GROUP_IDS),
    },
    whatsapp: { mode: waMode, groupIds: list(env.WHATSAPP_GROUP_IDS) },
    x: {
      mode: xMode,
      noLinkText: env.X_NO_LINK_TEXT?.trim() || "🔗 Link na bio",
      dailyPosts: Math.max(0, int(env.X_DAILY_POSTS, 3)),
      monthlyBudgetUsd: Math.max(0, num(env.X_MONTHLY_BUDGET_USD, 10)),
      postCostUsd: num(env.X_POST_COST_USD, 0.015),
      linkPostCostUsd: num(env.X_LINK_POST_COST_USD, 0.2),
      readCostUsd: num(env.X_READ_COST_USD, 0.005),
      shopeeExtraWords: list(
        env.X_SHOPEE_EXTRA_WORDS ||
          "placa de vídeo,placa de video,placa-mãe,placa mae,processador,memória ram,memoria ram,ssd nvme,fonte de alimentação,water cooler",
      ),
    },
    ai: loadAiConfig(env),
    selection: {
      postsPerRun: int(env.POSTS_PER_RUN, 2),
      minDiscountPct: int(env.MIN_DISCOUNT_PCT, 20),
      cooldownDays: int(env.REPOST_COOLDOWN_DAYS, 14),
      pendingTtlHours: int(env.PENDING_TTL_HOURS, 12),
      blockedWords: list(env.BLOCKED_WORDS),
      skipFakeDiscounts: bool(env.SKIP_FAKE_DISCOUNTS, true),
      maxSameKindPerDay: Math.max(1, int(env.MAX_SAME_KIND_PER_DAY, 2)),
      maxSameKindPerRun: Math.max(1, int(env.MAX_SAME_KIND_PER_RUN, 1)),
      maxToysPerDay: Math.max(0, int(env.MAX_TOYS_PER_DAY, 1)),
      maxBooksPerDay: Math.max(0, int(env.MAX_BOOKS_PER_DAY, 1)),
      maxDecorPerDay: Math.max(0, int(env.MAX_DECOR_PER_DAY, 3)),
      maxAppliancesPerDay: Math.max(0, int(env.MAX_APPLIANCES_PER_DAY, 2)),
      shopeeMaxPerRun: Math.max(0, int(env.SHOPEE_MAX_PER_RUN, 2)),
      quality: {
        minPriceCents: Math.round(Math.max(0, num(env.MIN_PRICE, 25)) * 100),
        audioMinCents: Math.round(Math.max(0, num(env.AUDIO_MIN_PRICE, 250)) * 100),
        shopeeMinRating: num(env.SHOPEE_MIN_RATING, 4.6),
        shopeeMinSales: Math.max(0, int(env.SHOPEE_MIN_SALES, 50)),
      },
      topics: list(env.COLLECT_TOPICS).length ? list(env.COLLECT_TOPICS) : DEFAULT_TOPICS,
      topicsPerRun: Math.max(1, int(env.TOPICS_PER_RUN, 4)),
    },
    queue: { intervalMinutes: Math.max(0, int(env.QUEUE_INTERVAL_MINUTES, 20)), ...parsePostingHours(env.POSTING_HOURS) },
    autoApproveMinDiscountPct: Math.max(0, int(env.AUTO_APPROVE_MIN_DISCOUNT, 0)),
    site: {
      name: env.SITE_NAME?.trim() || "Promoções do dia",
      telegramUrl: httpsUrl(env.SITE_TELEGRAM_URL),
      whatsappUrl: httpsUrl(env.SITE_WHATSAPP_URL),
      xUrl: httpsUrl(env.SITE_X_URL),
      tiktokUrl: httpsUrl(env.SITE_TIKTOK_URL),
      // Search Console / Bing Webmaster Tools "HTML tag" verification codes (content="..." only).
      googleVerification: verificationCode(env.GOOGLE_SITE_VERIFICATION),
      bingVerification: verificationCode(env.BING_SITE_VERIFICATION),
    },
    indexNowKey: /^[A-Za-z0-9-]{8,128}$/.test(env.INDEXNOW_KEY?.trim() ?? "") ? env.INDEXNOW_KEY!.trim() : undefined,
    images: {
      model: env.IMAGE_MODEL?.trim() || undefined,
      checkModels: loadImageCheckModels(env),
      dailyLimit: Math.max(0, int(env.IMAGE_DAILY_LIMIT, 20)),
      paidMonthlyUsd: Math.max(0, num(env.IMAGE_PAID_MONTHLY_USD, 5)),
      paidCostUsd: Math.max(0, num(env.IMAGE_PAID_COST_USD, 0.034)),
      worker: env.TELEGRAM_WEBHOOK_SECRET?.trim() ? { baseUrl: req(env, "PUBLIC_BASE_URL").replace(/\/+$/, ""), secret: env.TELEGRAM_WEBHOOK_SECRET.trim() } : undefined,
      cloudflare: cloudflareAi(env),
      geminiKey: env.GEMINI_IMAGE_API_KEY?.trim() || env.GEMINI_API_KEY?.trim() || undefined,
    },
    amazonPartnerTag: env.AMAZON_PARTNER_TAG?.trim() || undefined,
    // Off by default (the owner's choice); POST_FOOTER="#publi · link de afiliado" turns it back on.
    footer: env.POST_FOOTER?.trim() ?? "",
    campaign: parseCampaign(env.CAMPAIGN_TAG, env.CAMPAIGN_HASHTAG, env.CAMPAIGN_UNTIL),
    polls: {
      groups: { at: parsePollAt("POLL_GROUPS_AT", env.POLL_GROUPS_AT, "WED 19"), hours: Math.min(168, Math.max(1, int(env.POLL_GROUPS_HOURS, 48))) },
      // X closes its polls by itself, at most 7 days after posting.
      x: { at: parsePollAt("POLL_X_AT", env.POLL_X_AT, "THU 12"), hours: Math.min(168, Math.max(1, int(env.POLL_X_HOURS, 24))) },
      winnerDays: Math.min(30, Math.max(1, int(env.POLL_WINNER_DAYS, 7))),
    },
    control: {
      paused: false,
      quiet: { on: false, startHour: 0, endHour: 7 },
      summary: { on: true, hour: 22 },
      storesOff: [],
      whatsappOn: true,
      x: { on: true, gapMinutes: 0, startHour: 0, endHour: 24 },
    },
    instagram: {
      ready: Boolean(env.INSTAGRAM_ACCESS_TOKEN?.trim()) || env.INSTAGRAM_READY === "1",
      token: env.INSTAGRAM_ACCESS_TOKEN?.trim() || undefined,
      on: true,
      perDay: { story: 8, feed: 2, reel: 1 },
      carousel: true,
      carouselHour: 19,
      startHour: 8,
      endHour: 23,
    },
  };

  // Never throws: a bad admin setting must not take the bot and the site down with it.
  const adminUser = env.ADMIN_USER?.trim();
  const adminPassword = env.ADMIN_PASSWORD?.trim() ?? "";
  if (adminUser && adminPassword.length >= MIN_ADMIN_PASSWORD && config.telegram.webhookSecret) {
    config.admin = { user: adminUser, password: adminPassword, secret: config.telegram.webhookSecret };
  }

  if (env.AMAZON_CLIENT_ID && env.AMAZON_CLIENT_SECRET) {
    config.amazon = {
      clientId: env.AMAZON_CLIENT_ID.trim(),
      clientSecret: req(env, "AMAZON_CLIENT_SECRET"),
      partnerTag: req(env, "AMAZON_PARTNER_TAG"),
      keywords: list(env.AMAZON_KEYWORDS || DEFAULT_KEYWORDS),
      tokenUrl: env.AMAZON_TOKEN_URL?.trim() || "https://api.amazon.com/auth/o2/token",
    };
  }
  if (bool(env.AMAZON_SCRAPE, false)) {
    config.amazonScrape = {
      partnerTag: req(env, "AMAZON_PARTNER_TAG"),
      queries: list(env.AMAZON_SCRAPE_QUERIES || env.AMAZON_KEYWORDS || DEFAULT_KEYWORDS),
      minDiscountPct: Math.max(0, int(env.AMAZON_SCRAPE_MIN_DISCOUNT, 0)),
      maxPages: Math.min(3, Math.max(1, int(env.AMAZON_SCRAPE_MAX_PAGES, 1))),
      delayMs: Math.max(500, int(env.AMAZON_SCRAPE_DELAY_MS, 2000)),
    };
  }
  if (env.SHOPEE_APP_ID && env.SHOPEE_APP_SECRET) {
    config.shopee = {
      appId: env.SHOPEE_APP_ID.trim(),
      appSecret: env.SHOPEE_APP_SECRET.trim(),
      keywords: list(env.SHOPEE_KEYWORDS || DEFAULT_KEYWORDS),
      sortType: int(env.SHOPEE_SORT_TYPE, 2),
    };
  }

  if (env.ML_APP_ID?.trim() && env.ML_CLIENT_SECRET?.trim()) {
    config.mercadolivre = {
      appId: env.ML_APP_ID.trim(),
      clientSecret: env.ML_CLIENT_SECRET.trim(),
      picks: Math.min(20, Math.max(1, int(env.ML_DAILY_PICKS, 6))),
      categories: list(env.ML_CATEGORIES || "MLB1648,MLB1144,MLB1000,MLB1051,MLB1574,MLB5726"),
    };
  }

  if (env.ALIEXPRESS_APP_KEY?.trim() && env.ALIEXPRESS_APP_SECRET?.trim()) {
    config.aliexpress = {
      appKey: env.ALIEXPRESS_APP_KEY.trim(),
      appSecret: env.ALIEXPRESS_APP_SECRET.trim(),
      trackingId: env.ALIEXPRESS_TRACKING_ID?.trim() || undefined,
    };
  }

  if (waMode === "evolution") {
    config.whatsapp.evolution = {
      baseUrl: req(env, "EVOLUTION_API_URL").replace(/\/+$/, ""),
      apiKey: req(env, "EVOLUTION_API_KEY"),
      instance: req(env, "EVOLUTION_INSTANCE"),
      // Only once the server has deploy/evolution/patches (else channel photos vanish).
      channelPhotos: env.EVOLUTION_CHANNEL_PHOTOS?.trim().toLowerCase() === "on",
    };
  }
  if (waMode === "zapi") {
    config.whatsapp.zapi = {
      instanceId: req(env, "ZAPI_INSTANCE_ID"),
      token: req(env, "ZAPI_TOKEN"),
      clientToken: req(env, "ZAPI_CLIENT_TOKEN"),
    };
  }
  if (xMode === "link" || xMode === "no-link" || xMode === "thread") {
    config.x.credentials = {
      apiKey: req(env, "X_API_KEY"),
      apiSecret: req(env, "X_API_SECRET"),
      accessToken: req(env, "X_ACCESS_TOKEN"),
      accessTokenSecret: req(env, "X_ACCESS_TOKEN_SECRET"),
    };
  }
  if (env.GH_DISPATCH_TOKEN && env.GH_REPO) {
    config.githubDispatch = {
      token: env.GH_DISPATCH_TOKEN.trim(),
      repo: env.GH_REPO.trim(),
      workflow: env.GH_COLLECT_WORKFLOW?.trim() || "collect.yml",
      ref: env.GH_REF?.trim() || "main",
    };
  }
  return config;
}

function cloudflareAi(env: Record<string, string | undefined>): ImageConfig["cloudflare"] {
  const accountId = env.CLOUDFLARE_ACCOUNT_ID?.trim();
  const token = (env.CLOUDFLARE_AI_TOKEN || env.CLOUDFLARE_API_TOKEN)?.trim();
  return accountId && token ? { accountId, token } : undefined;
}

/** A site-verification code, or a whole <meta ... content="CODE"> tag pasted by mistake -> just the code. */
function verificationCode(raw: string | undefined): string | undefined {
  const value = raw?.trim().match(/content=["']([^"']+)["']/)?.[1] ?? raw?.trim();
  return value && /^[A-Za-z0-9_-]{8,128}$/.test(value) ? value : undefined;
}

export interface Campaign {
  /** Slogan shown on every post and on the site, e.g. "11.11 A maior liquida do ano". */
  tag: string;
  /** Extra X hashtag without "#", e.g. "1111". */
  hashtag?: string;
  /** The campaign switches itself off at this moment. */
  until: Date;
}

/**
 * CAMPAIGN_UNTIL is "2026-11-11" (the end of that day in Brasília) or a full
 * ISO time. Without a tag or a valid end, there's no campaign.
 */
export function parseCampaign(tag: string | undefined, hashtag: string | undefined, until: string | undefined): Campaign | undefined {
  const text = tag?.trim();
  const raw = until?.trim() ?? "";
  if (!text || !raw) return undefined;
  const end = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? new Date(`${raw}T23:59:59-03:00`) : new Date(raw);
  if (Number.isNaN(end.getTime())) throw new Error(`CAMPAIGN_UNTIL must look like 2026-11-11 or an ISO time (got "${raw}")`);
  const tagWord = hashtag?.trim().replace(/^#/, "").replace(/[^\p{L}\p{N}_]/gu, "");
  return { tag: text.slice(0, 80), hashtag: tagWord || undefined, until: end };
}

/** The campaign, while it's on. */
export function activeCampaign(cfg: Pick<Config, "campaign">, now = new Date()): Campaign | undefined {
  return cfg.campaign && now < cfg.campaign.until ? cfg.campaign : undefined;
}
