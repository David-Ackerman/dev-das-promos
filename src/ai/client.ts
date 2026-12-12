import type { AiConfig } from "../config.ts";
import { errorMessage, sleep } from "../util.ts";

/**
 * The only place that talks to chat-completion providers (any OpenAI-compatible API:
 * Groq, Gemini's OpenAI endpoint, OpenRouter, Cerebras…). What to ask and how to read the
 * answer belongs to the caller; models, fallback, timeouts and measuring belong here.
 */
export type ChatPart = { type: "text"; text: string } | { type: "image"; mime: string; base64: string };

/** Reasoning models may leave the answer in their reasoning and the content empty. */
export type ReplySource = "content" | "reasoning";

export interface ChatRequest<T> {
  /** For logs and the ai_calls table: "caption", "review"… */
  task: string;
  /** AI_MODEL-style entries, tried in order. Those without an API key are skipped. */
  models: string[];
  system: string;
  user: string | ChatPart[];
  temperature: number;
  maxTokens: number;
  /** The whole call: every model and every retry. */
  budgetMs: number;
  /** Cap per request, so one slow model can't eat the whole budget. */
  perModelMs: number;
  /** Waits before each extra round with the models that were busy; [] = no extra rounds. */
  busyRetries: number[];
  /** Reads a reply. Returning undefined or throwing (with the reason) moves on to the next model. */
  parse: (text: string, source: ReplySource) => T | undefined;
  /** The post this call is about, when it already exists. */
  postId?: number;
}

/** `errors` has one line per failed try, each naming its model, so the admin sees which ones were tried. */
export type ChatResult<T> = { ok: true; out: T; model: string; ms: number } | { ok: false; errors: string[] };

/** busy = HTTP 429 / 502 / 503; unusable = answered, but not with what was asked; error = network. */
export type AiOutcome = "ok" | "busy" | "timeout" | "unusable" | "error" | `http_${number}`;

export interface AiAttempt {
  model: string;
  ms: number;
  outcome: AiOutcome;
}

/** One chat() call: the model that answered (or the last one tried) and every attempt behind it. */
export interface AiCall extends AiAttempt {
  task: string;
  postId?: number;
  attempts: AiAttempt[];
}

/** Where measurements go (src/ai/track.ts). Must not throw. */
export interface AiTracker {
  attempt(info: AiAttempt & { task: string; attempt: number }): void;
  call(info: AiCall): void;
}

export interface ModelEntry {
  /** As written in AI_MODEL, e.g. "groq:openai/gpt-oss-20b". */
  label: string;
  model: string;
  baseUrl: string;
  apiKey?: string;
}

/** "groq:x" -> Groq's x; "google/gemma:free" (no known prefix) -> the AI_BASE_URL provider. */
export function resolveModel(ai: AiConfig, entry: string): ModelEntry {
  const at = entry.indexOf(":");
  const prefix = at > 0 ? entry.slice(0, at).toLowerCase() : "";
  const provider = ai.providers[prefix];
  if (provider) return { label: entry, model: entry.slice(at + 1), ...provider };
  return { label: entry, model: entry, baseUrl: ai.baseUrl, apiKey: ai.apiKey };
}

class AttemptError extends Error {
  readonly outcome: AiOutcome;
  constructor(outcome: AiOutcome, message: string) {
    super(message);
    this.outcome = outcome;
  }
}

type MessageContent = string | { type?: string; text?: string }[] | null | undefined;

interface ChatBody {
  choices?: { message?: { content?: MessageContent; reasoning?: string | null; reasoning_content?: string | null } }[];
  error?: { message?: string };
}

/** The text of a reply, without the <think>…</think> some models wrap around their answer. */
function replyText(content: MessageContent): string {
  const text = Array.isArray(content) ? content.map((part) => part.text ?? "").join("") : (content ?? "");
  return text.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
}

function wireContent(user: string | ChatPart[]): unknown {
  if (typeof user === "string") return user;
  return user.map((p) => (p.type === "text" ? p : { type: "image_url", image_url: { url: `data:${p.mime};base64,${p.base64}` } }));
}

/** One HTTP request to one model. */
async function ask<T>(entry: ModelEntry, req: ChatRequest<T>, timeoutMs: number): Promise<T> {
  const signal = AbortSignal.timeout(timeoutMs);
  const late = () => new AttemptError("timeout", `no answer in ${Math.round(timeoutMs / 1000)}s`);
  let res: Response;
  try {
    res = await fetch(`${entry.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${entry.apiKey}`, "X-Title": "das-promos" },
      body: JSON.stringify({
        model: entry.model,
        temperature: req.temperature,
        max_tokens: req.maxTokens,
        messages: [
          { role: "system", content: req.system },
          { role: "user", content: wireContent(req.user) },
        ],
      }),
      signal,
    });
  } catch (error) {
    throw signal.aborted ? late() : new AttemptError("error", errorMessage(error));
  }
  const body = (await res.json().catch(() => {
    if (signal.aborted) throw late(); // the headers came in time, the answer didn't
    return {};
  })) as ChatBody;
  if (!res.ok) {
    const busy = [429, 502, 503].includes(res.status);
    throw new AttemptError(busy ? "busy" : `http_${res.status}`, `HTTP ${res.status} ${body.error?.message ?? ""}`.trim());
  }
  const message = body.choices?.[0]?.message;
  const replies: [string, ReplySource][] = [
    [replyText(message?.content), "content"],
    [replyText(message?.reasoning), "reasoning"],
    [replyText(message?.reasoning_content), "reasoning"],
  ];
  let why = "";
  for (const [text, source] of replies) {
    if (!text) continue;
    try {
      const out = req.parse(text, source);
      if (out !== undefined) return out;
    } catch (error) {
      why ||= errorMessage(error);
    }
  }
  throw new AttemptError("unusable", why || (replies.some(([text]) => text) ? "unusable reply" : "empty reply"));
}

/**
 * Tries every model once, in order; then, while time is left, gives the busy ones
 * more rounds (`busyRetries`), waiting longer each time. Never throws.
 */
export async function chat<T>(ai: AiConfig, req: ChatRequest<T>): Promise<ChatResult<T>> {
  const all = req.models.map((m) => resolveModel(ai, m));
  const entries = all.filter((e) => e.apiKey);
  if (!entries.length) return { ok: false, errors: all.map((e) => `${e.label}: no API key for this provider`) };
  const startedAt = Date.now();
  const deadline = startedAt + req.budgetMs;
  const errors: string[] = [];
  const attempts: AiAttempt[] = [];
  let busy: ModelEntry[] = [];

  const finish = () => {
    const last = attempts.at(-1);
    if (last) ai.tracker?.call({ ...last, task: req.task, postId: req.postId, ms: Date.now() - startedAt, attempts });
  };
  const attempt = async (entry: ModelEntry): Promise<{ out: T } | undefined> => {
    const left = deadline - Date.now();
    if (left < 2_000) {
      errors.push(`${entry.label}: not tried (out of time)`);
      return undefined;
    }
    const t = Date.now();
    const measured = (outcome: AiOutcome) => {
      const info: AiAttempt = { model: entry.label, ms: Date.now() - t, outcome };
      attempts.push(info);
      ai.tracker?.attempt({ task: req.task, ...info, attempt: attempts.length });
    };
    try {
      const out = await ask(entry, req, Math.min(left, req.perModelMs));
      measured("ok");
      return { out };
    } catch (error) {
      const outcome = error instanceof AttemptError ? error.outcome : "error";
      measured(outcome);
      errors.push(`${entry.label}: ${errorMessage(error)}`);
      if (outcome === "busy") busy.push(entry);
      return undefined;
    }
  };
  const round = async (models: ModelEntry[]): Promise<ChatResult<T> | undefined> => {
    for (const entry of models) {
      const got = await attempt(entry);
      if (got) return { ok: true, out: got.out, model: entry.label, ms: Date.now() - startedAt };
    }
    return undefined;
  };

  let result = await round(entries);
  for (const wait of result ? [] : req.busyRetries) {
    if (!busy.length || deadline - Date.now() < wait + 3_000) break;
    await sleep(wait);
    const again = busy;
    busy = [];
    result = await round(again);
    if (result) break;
  }
  finish();
  return result ?? { ok: false, errors };
}
