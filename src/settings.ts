import type { Config } from "./config.ts";
import type { Db } from "./db.ts";
import { readSettings } from "./repo.ts";
import { errorMessage } from "./util.ts";

/**
 * What the admin can change on /admin without a deploy. The environment (config.ts) gives every
 * default; a saved value wins over it, in the Worker and in the jobs alike (`withSettings`).
 * Keys here are saved in the `settings` table: never rename one.
 */
export type SettingValue = boolean | number | string[];

interface Toggle {
  type: "toggle";
  read(cfg: Config): boolean;
}
interface Whole {
  type: "number";
  min: number;
  max: number;
  read(cfg: Config): number;
}
interface Choices {
  type: "choices";
  options: readonly string[];
  read(cfg: Config): string[];
}
type Setting = (Toggle | Whole | Choices) & { write(cfg: Config, value: never): void };

const toggle = (read: (c: Config) => boolean, write: (c: Config, v: boolean) => void) => ({ type: "toggle" as const, read, write });
const whole = (min: number, max: number, read: (c: Config) => number, write: (c: Config, v: number) => void) => ({ type: "number" as const, min, max, read, write });

/** Stores the search can skip. */
export const SEARCH_STORES = ["amazon", "shopee", "mercadolivre"] as const;

export const SETTINGS = {
  paused: toggle((c) => c.control.paused, (c, v) => void (c.control.paused = v)),
  queue_interval: whole(0, 240, (c) => c.queue.intervalMinutes, (c, v) => void (c.queue.intervalMinutes = v)),
  queue_start: whole(0, 23, (c) => c.queue.startHour, (c, v) => void (c.queue.startHour = v)),
  queue_end: whole(1, 24, (c) => c.queue.endHour, (c, v) => void (c.queue.endHour = v)),
  quiet_on: toggle((c) => c.control.quiet.on, (c, v) => void (c.control.quiet.on = v)),
  quiet_start: whole(0, 23, (c) => c.control.quiet.startHour, (c, v) => void (c.control.quiet.startHour = v)),
  quiet_end: whole(1, 24, (c) => c.control.quiet.endHour, (c, v) => void (c.control.quiet.endHour = v)),
  summary_on: toggle((c) => c.control.summary.on, (c, v) => void (c.control.summary.on = v)),
  summary_hour: whole(0, 23, (c) => c.control.summary.hour, (c, v) => void (c.control.summary.hour = v)),
  stores_off: {
    type: "choices" as const,
    options: SEARCH_STORES,
    read: (c: Config) => c.control.storesOff,
    write: (c: Config, v: string[]) => void (c.control.storesOff = v),
  },
  whatsapp_on: toggle((c) => c.control.whatsappOn, (c, v) => void (c.control.whatsappOn = v)),
  x_on: toggle((c) => c.control.x.on, (c, v) => void (c.control.x.on = v)),
  x_daily: whole(0, 50, (c) => c.x.dailyPosts, (c, v) => void (c.x.dailyPosts = v)),
  x_gap: whole(0, 720, (c) => c.control.x.gapMinutes, (c, v) => void (c.control.x.gapMinutes = v)),
  x_start: whole(0, 23, (c) => c.control.x.startHour, (c, v) => void (c.control.x.startHour = v)),
  x_end: whole(1, 24, (c) => c.control.x.endHour, (c, v) => void (c.control.x.endHour = v)),
  ig_on: toggle((c) => c.instagram.on, (c, v) => void (c.instagram.on = v)),
  ig_stories: whole(0, 30, (c) => c.instagram.perDay.story, (c, v) => void (c.instagram.perDay.story = v)),
  ig_feed: whole(0, 10, (c) => c.instagram.perDay.feed, (c, v) => void (c.instagram.perDay.feed = v)),
  ig_reels: whole(0, 5, (c) => c.instagram.perDay.reel, (c, v) => void (c.instagram.perDay.reel = v)),
  ig_carousel: toggle((c) => c.instagram.carousel, (c, v) => void (c.instagram.carousel = v)),
  ig_carousel_hour: whole(0, 23, (c) => c.instagram.carouselHour, (c, v) => void (c.instagram.carouselHour = v)),
  ig_start: whole(0, 23, (c) => c.instagram.startHour, (c, v) => void (c.instagram.startHour = v)),
  ig_end: whole(1, 24, (c) => c.instagram.endHour, (c, v) => void (c.instagram.endHour = v)),
} satisfies Record<string, Setting>;

export type SettingKey = keyof typeof SETTINGS;

/** Hours that only make sense together: the first before the second. The quiet ones may go over midnight. */
const WINDOWS: [SettingKey, SettingKey, string][] = [
  ["queue_start", "queue_end", "O horário de postagem"],
  ["x_start", "x_end", "O horário do X"],
  ["ig_start", "ig_end", "O horário do Instagram"],
];

const isKey = (key: string): key is SettingKey => Object.hasOwn(SETTINGS, key);

/** The value when it's one this setting takes, else undefined. */
export function validSetting(key: string, value: unknown): SettingValue | undefined {
  if (!isKey(key)) return undefined;
  const s = SETTINGS[key];
  if (s.type === "toggle") return typeof value === "boolean" ? value : undefined;
  if (s.type === "number") return typeof value === "number" && Number.isInteger(value) && value >= s.min && value <= s.max ? value : undefined;
  return Array.isArray(value) && value.every((v) => (s.options as readonly unknown[]).includes(v)) ? (value as string[]) : undefined;
}

export const readSetting = (cfg: Config, key: SettingKey): SettingValue => SETTINGS[key].read(cfg);

/** A copy of the config with the saved values on top. Anything invalid is ignored: the default stays. */
export function applySettings(cfg: Config, saved: Record<string, unknown>): Config {
  const out: Config = {
    ...cfg,
    queue: { ...cfg.queue },
    x: { ...cfg.x },
    control: { ...cfg.control, quiet: { ...cfg.control.quiet }, summary: { ...cfg.control.summary }, x: { ...cfg.control.x } },
    instagram: { ...cfg.instagram, perDay: { ...cfg.instagram.perDay } },
  };
  for (const [key, raw] of Object.entries(saved)) {
    const value = validSetting(key, raw);
    if (value !== undefined) (SETTINGS[key as SettingKey].write as (c: Config, v: SettingValue) => void)(out, value);
  }
  // A window saved half-way (or whose default moved) must not close the queue for good.
  for (const [from, to] of WINDOWS) {
    if ((readSetting(out, from) as number) >= (readSetting(out, to) as number)) {
      for (const key of [from, to]) (SETTINGS[key].write as (c: Config, v: SettingValue) => void)(out, readSetting(cfg, key));
    }
  }
  return out;
}

/** The saved settings on top of the environment's. The bot goes on with the environment's if they can't be read. */
export async function withSettings(cfg: Config, db: Db): Promise<Config> {
  try {
    return applySettings(cfg, await readSettings(db));
  } catch (error) {
    console.warn(`settings not read, using the environment's: ${errorMessage(error)}`);
    return cfg;
  }
}

/**
 * A form of /admin/ajustes -> values to save, or what's wrong in words. `fields` are the keys that
 * form shows: an unchecked box sends nothing, so without them "off" would look like "not in this form".
 */
export function parseSettingsForm(cfg: Config, form: URLSearchParams, fields: SettingKey[]): { values: Record<string, SettingValue> } | { error: string } {
  const values: Record<string, SettingValue> = {};
  for (const key of fields) {
    const s = SETTINGS[key];
    if (s.type === "toggle") values[key] = form.get(key) === "on";
    else if (s.type === "choices") values[key] = form.getAll(key).filter((v) => (s.options as readonly string[]).includes(v));
    else {
      const raw = (form.get(key) ?? "").trim();
      const value = validSetting(key, /^\d{1,4}$/.test(raw) ? Number(raw) : undefined);
      if (value === undefined) return { error: `Use um número inteiro de ${s.min} a ${s.max}.` };
      values[key] = value;
    }
  }
  for (const [from, to, label] of WINDOWS) {
    const hour = (key: SettingKey) => (values[key] ?? readSetting(cfg, key)) as number;
    if ((from in values || to in values) && hour(from) >= hour(to)) return { error: `${label} precisa começar antes de terminar.` };
  }
  return { values };
}
