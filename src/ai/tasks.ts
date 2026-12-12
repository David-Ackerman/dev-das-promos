import type { AiConfig } from "../config.ts";
import type { UploadedImage } from "../telegram.ts";
import type { Candidate } from "../types.ts";
import { brl, truncate } from "../util.ts";
import { toBase64 } from "./base64.ts";
import { chat, type ChatPart, type ReplySource, resolveModel } from "./client.ts";
import type { PerRuntime, TaskName } from "./overrides.ts";
import { CAPTION_PROMPT } from "./prompts/caption.ts";
import { COUPON_PROMPT } from "./prompts/coupon.ts";
import { NICHE_PROMPT } from "./prompts/niche.ts";
import { PHOTO_CHECK_PROMPT } from "./prompts/photo-check.ts";
import { REVIEW_PROMPT } from "./prompts/review.ts";
import type { Prompt } from "./prompts/types.ts";
import { type CaptionText, facts, feedbackBlock, lastJsonObject, parsePhotoCheck, type PhotoCheck, readCaption, recentBlock } from "./text.ts";

/**
 * Every question the app asks a chat model: its prompt, how the input is written, how the
 * answer is read, and the default parameters. AI_TASKS (src/ai/overrides.ts) changes models and
 * parameters per task without code. Adding a task: here, TASK_NAMES, and docs/ARCHITECTURE.md.
 */
export interface AiTask<In, Out> {
  name: TaskName;
  prompt: Prompt;
  buildUser: (input: In) => string | ChatPart[];
  /** undefined, or throwing with the reason = not usable, try the next model. */
  parse: (text: string, source: ReplySource) => Out | undefined;
  /** Models come from the caller, else AI_MODEL. */
  defaults: {
    temperature: number;
    maxTokens: number;
    budgetMs: PerRuntime;
    perModelMs: PerRuntime;
    busyRetries: number[];
  };
}

/** The Worker is cut off ~30s after answering Telegram; no setting may go past this. */
const WORKER_MAX_MS = 22_000;

export interface RunOptions {
  where: "worker" | "jobs";
  /** Instead of AI_MODEL (AI_TASKS still wins). */
  models?: string[];
  /** Less time than the task's own budget, never more. */
  budgetMs?: number;
  postId?: number;
}

export type TaskResult<Out> =
  | { ok: true; out: Out; model: string; promptVersion: string }
  /** `skipped`: nothing was asked, because the task is off or no model has an API key. */
  | { ok: false; error: string; skipped?: boolean };

export async function runTask<In, Out>(ai: AiConfig, task: AiTask<In, Out>, input: In, opts: RunOptions): Promise<TaskResult<Out>> {
  const { where } = opts;
  const override = ai.tasks?.[task.name] ?? {};
  if (override.off) return { ok: false, error: `${task.name} is off (AI_TASKS)`, skipped: true };
  const hasKey = (m: string) => Boolean(resolveModel(ai, m).apiKey);
  let models = opts.models ?? ai.models;
  if (override.models?.some(hasKey)) models = override.models;
  else if (override.models) console.warn(`AI_TASKS: no API key for any of ${task.name}'s models, using the default ones`);
  if (!models.some(hasKey)) return { ok: false, error: `no API key for ${models.join(", ") || "any model"}`, skipped: true };

  const { defaults } = task;
  let budgetMs = override.budgetMs?.[where] ?? defaults.budgetMs[where];
  if (where === "worker") budgetMs = Math.min(budgetMs, WORKER_MAX_MS);
  const result = await chat(ai, {
    task: task.name,
    models,
    system: task.prompt.system({ niche: ai.niche }),
    user: task.buildUser(input),
    temperature: override.temperature ?? defaults.temperature,
    maxTokens: override.maxTokens ?? defaults.maxTokens,
    budgetMs: Math.min(budgetMs, opts.budgetMs ?? budgetMs),
    perModelMs: override.perModelMs?.[where] ?? defaults.perModelMs[where],
    busyRetries: override.busyRetries ?? defaults.busyRetries,
    parse: task.parse,
    postId: opts.postId,
  });
  return result.ok
    ? { ok: true, out: result.out, model: result.model, promptVersion: task.prompt.version }
    : { ok: false, error: result.errors.join(" | ") };
}

export interface CaptionInput {
  candidate: Candidate;
  recent?: string[];
  feedback?: { text: string; reason: string };
}

const WRITING = {
  buildUser: ({ candidate, recent, feedback }: CaptionInput) => facts(candidate) + recentBlock(recent ?? []) + feedbackBlock(feedback),
  parse: readCaption,
  defaults: {
    temperature: 0.9,
    // Room for reasoning models to think *and* answer; without it some return an empty reply.
    maxTokens: 1500,
    budgetMs: { worker: WORKER_MAX_MS, jobs: 90_000 },
    perModelMs: { worker: 12_000, jobs: 25_000 },
    busyRetries: [2_000, 6_000, 15_000],
  },
};
export const CAPTION: AiTask<CaptionInput, CaptionText> = { name: "caption", prompt: CAPTION_PROMPT, ...WRITING };
export const COUPON: AiTask<CaptionInput, CaptionText> = { name: "coupon", prompt: COUPON_PROMPT, ...WRITING };

export interface Review {
  ok: boolean;
  reason: string;
}

function priceFacts(c: Candidate): string {
  return c.originalPriceCents && c.discountPct > 0 ? `de ${brl(c.originalPriceCents)} por ${brl(c.priceCents)}` : brl(c.priceCents);
}

export const REVIEW: AiTask<{ candidate: Candidate; caption: string }, Review> = {
  name: "review",
  prompt: REVIEW_PROMPT,
  buildUser: ({ candidate: c, caption }) => `Produto: ${c.title}\nPreço: ${priceFacts(c)}\nChamada: "${caption}"`,
  parse: (text) => {
    const obj = lastJsonObject(text);
    if (typeof obj?.ok !== "boolean") return undefined;
    const reason = typeof obj.motivo === "string" ? truncate(obj.motivo.trim(), 160) : "";
    return obj.ok ? { ok: true, reason: "" } : { ok: false, reason: reason || "não soou natural" };
  },
  defaults: {
    temperature: 0.2,
    maxTokens: 800,
    budgetMs: { worker: WORKER_MAX_MS, jobs: 40_000 },
    perModelMs: { worker: 12_000, jobs: 20_000 },
    busyRetries: [],
  },
};

export interface NicheVerdict {
  ok: boolean;
  theme: string;
}

/** The whole shortlist in one request; verdicts by item number (1 = the first). */
export const NICHE: AiTask<Candidate[], Map<number, NicheVerdict>> = {
  name: "niche",
  prompt: NICHE_PROMPT,
  buildUser: (items) => items.map((c, i) => `${i + 1}. ${truncate(c.title, 120)} — ${brl(c.priceCents)}`).join("\n"),
  parse: (text) => {
    const items = lastJsonObject(text)?.itens;
    if (!Array.isArray(items)) return undefined;
    const out = new Map<number, NicheVerdict>();
    for (const it of items as { n?: unknown; ok?: unknown; tema?: unknown }[]) {
      const theme = typeof it?.tema === "string" ? it.tema.trim().toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "") : "";
      out.set(Number(it?.n), { ok: it?.ok !== false, theme });
    }
    return out;
  },
  defaults: {
    temperature: 0.2,
    maxTokens: 4000,
    budgetMs: { worker: WORKER_MAX_MS, jobs: 90_000 },
    perModelMs: { worker: 12_000, jobs: 40_000 },
    busyRetries: [],
  },
};

/** One vision model, asked once: without an answer the photo's pixels decide (src/images.ts). */
export const PHOTO_CHECK: AiTask<{ photo: UploadedImage; title: string }, PhotoCheck> = {
  name: "photo-check",
  prompt: PHOTO_CHECK_PROMPT,
  buildUser: ({ photo, title }) => [
    { type: "text", text: `Product: ${title}` },
    { type: "image", mime: photo.mime, base64: toBase64(photo.bytes) },
  ],
  parse: (text, source) => (source === "content" ? parsePhotoCheck(text) : undefined),
  defaults: {
    temperature: 0,
    maxTokens: 800,
    budgetMs: { worker: WORKER_MAX_MS, jobs: 45_000 },
    perModelMs: { worker: WORKER_MAX_MS, jobs: 45_000 },
    busyRetries: [],
  },
};

export const ALL_TASKS = [CAPTION, COUPON, REVIEW, NICHE, PHOTO_CHECK] as const;
