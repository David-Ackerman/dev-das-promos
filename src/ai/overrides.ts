/**
 * AI_TASKS: one optional setting (JSON) that changes the models and parameters of a
 * single AI task without touching code. See `.env.example`. A typo must never stop a
 * run: whatever doesn't make sense is reported in the logs and the default is used.
 */
export const TASK_NAMES = ["caption", "coupon", "review", "niche", "photo-check"] as const;
export type TaskName = (typeof TASK_NAMES)[number];

/** Skipping these only means "don't check"; a post without a caption task would have no line. */
const CAN_BE_OFF: readonly TaskName[] = ["review", "niche", "photo-check"];

export interface PerRuntime {
  worker: number;
  jobs: number;
}

export interface TaskOverride {
  /** AI_MODEL-style entries, tried in order. */
  models?: string[];
  temperature?: number;
  maxTokens?: number;
  /** Whole call, in ms. */
  budgetMs?: Partial<PerRuntime>;
  /** Each request, in ms. */
  perModelMs?: Partial<PerRuntime>;
  /** Waits in ms before each extra round with the busy models; [] = none. */
  busyRetries?: number[];
  /** Skip the task (review, niche, photo-check). */
  off?: boolean;
}

export type TaskOverrides = Partial<Record<TaskName, TaskOverride>>;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isNumber = (v: unknown, min: number, max: number): v is number => typeof v === "number" && v >= min && v <= max;

/** 8000 = both runtimes; {"worker": 8000} = only that one. */
function perRuntime(v: unknown): Partial<PerRuntime> | undefined {
  const ok = (n: unknown) => isNumber(n, 2_000, 600_000);
  if (ok(v)) return { worker: v as number, jobs: v as number };
  if (!isObject(v) || !Object.keys(v).length) return undefined;
  return Object.entries(v).every(([k, n]) => (k === "worker" || k === "jobs") && ok(n)) ? (v as Partial<PerRuntime>) : undefined;
}

/** How each key is read; undefined = not a valid value. */
const READ: { [K in keyof Required<TaskOverride>]: (v: unknown) => TaskOverride[K] } = {
  models: (v) => (Array.isArray(v) && v.length && v.every((m) => typeof m === "string" && m.trim()) ? v.map((m: string) => m.trim()) : undefined),
  temperature: (v) => (isNumber(v, 0, 2) ? v : undefined),
  maxTokens: (v) => (isNumber(v, 1, 100_000) && Number.isInteger(v) ? v : undefined),
  budgetMs: perRuntime,
  perModelMs: perRuntime,
  busyRetries: (v) => (Array.isArray(v) && v.every((n) => isNumber(n, 0, 120_000)) ? (v as number[]) : undefined),
  off: (v) => (typeof v === "boolean" ? v : undefined),
};

export function parseTaskOverrides(raw: string | undefined, warn: (msg: string) => void = console.warn): TaskOverrides {
  if (!raw?.trim()) return {};
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch (error) {
    warn(`AI_TASKS ignored, not valid JSON: ${(error as Error).message}`);
    return {};
  }
  if (!isObject(json)) {
    warn('AI_TASKS ignored: it must look like {"caption": {"temperature": 0.8}}');
    return {};
  }
  const out: TaskOverrides = {};
  for (const [name, settings] of Object.entries(json)) {
    if (!TASK_NAMES.includes(name as TaskName) || !isObject(settings)) {
      warn(`AI_TASKS: "${name}" ignored (tasks: ${TASK_NAMES.join(", ")})`);
      continue;
    }
    const task = name as TaskName;
    const override: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(settings)) {
      const read = Object.hasOwn(READ, key) ? READ[key as keyof TaskOverride](value) : undefined;
      if (read === undefined) warn(`AI_TASKS: ${task}.${key} ignored (unknown key or bad value)`);
      else if (key === "off" && read === true && !CAN_BE_OFF.includes(task)) warn(`AI_TASKS: ${task} can't be off`);
      else override[key] = read;
    }
    out[task] = override as TaskOverride;
  }
  return out;
}
