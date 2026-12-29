/**
 * The dashboard's period: whole Brasília days (always UTC−3), today included. The previous period has
 * the same length and is cut at the same time of day, so a morning isn't compared with a full day.
 */
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const MAX_DAYS = 366;
/** Past this, a point is a week: a year of days is a pixel a bar, and too much SVG for the Worker's 10 ms. */
const MAX_DAILY_POINTS = 92;

export const PRESETS = [
  { key: "hoje", label: "Hoje", days: 1 },
  { key: "7", label: "7 dias", days: 7 },
  { key: "30", label: "30 dias", days: 30 },
  { key: "90", label: "90 dias", days: 90 },
] as const;
const DEFAULT_PRESET = PRESETS[1];

export interface Period {
  key: string;
  /** First and last day, "YYYY-MM-DD". */
  from: string;
  to: string;
  today: string;
  start: Date;
  /** Exclusive: the midnight after `to`. */
  end: Date;
  prevStart: Date;
  prevEnd: Date;
  /** How the queries group: one day by the hour, longer periods by the day. */
  unit: "hour" | "day";
  /** What one point of the charts is: past 92 days, a week counted from `from`. */
  step: "hour" | "day" | "week";
  /** Every point of the charts, by where it starts: "YYYY-MM-DD", or "YYYY-MM-DD HH" by the hour (none in the future). */
  buckets: string[];
  /** Why the dates asked for weren't used. */
  error?: string;
}

function brtDay(at: number): string {
  return new Date(at - 3 * HOUR).toISOString().slice(0, 10);
}

function midnight(day: string): number {
  return Date.parse(`${day}T00:00:00-03:00`);
}

function validDay(value: string): boolean {
  // From 2000 on: Postgres has no year 0, which the previous period of year 1 would reach.
  if (!/^2\d{3}-\d{2}-\d{2}$/.test(value)) return false;
  const at = midnight(value);
  // The round trip catches dates like February 30th.
  return Number.isFinite(at) && brtDay(at) === value;
}

export function parsePeriod(params: URLSearchParams, now = new Date()): Period {
  const today = brtDay(now.getTime());
  const asked = params.get("periodo");
  const preset = PRESETS.find((p) => p.key === asked) ?? DEFAULT_PRESET;
  let key: string = preset.key;
  let to = today;
  let from = brtDay(midnight(today) - (preset.days - 1) * DAY);
  let error: string | undefined;

  if (asked === "custom") {
    const first = params.get("de") ?? "";
    const asTo = params.get("ate") ?? "";
    const last = asTo > today ? today : asTo;
    if (!validDay(first) || !validDay(asTo)) error = "Datas inválidas.";
    else if (first > last) error = "A data inicial precisa ser até a final e não pode ser no futuro.";
    else if ((midnight(last) - midnight(first)) / DAY >= MAX_DAYS) error = `Escolha no máximo ${MAX_DAYS} dias.`;
    else [key, from, to] = ["custom", first, last];
    if (error) error += " Mostrando os últimos 7 dias.";
  }

  const start = midnight(from);
  const end = midnight(to) + DAY;
  const days = Math.round((end - start) / DAY);
  const prevStart = start - days * DAY;
  const unit = days === 1 ? "hour" : "day";
  const step = unit === "hour" ? "hour" : days > MAX_DAILY_POINTS ? "week" : "day";
  const buckets: string[] = [];
  if (unit === "hour") {
    for (let h = 0; h < 24 && start + h * HOUR <= now.getTime(); h++) buckets.push(`${from} ${String(h).padStart(2, "0")}`);
  } else {
    const size = step === "week" ? 7 * DAY : DAY;
    for (let at = start; at < end; at += size) buckets.push(brtDay(at));
  }

  return {
    key,
    from,
    to,
    today,
    start: new Date(start),
    end: new Date(end),
    prevStart: new Date(prevStart),
    prevEnd: new Date(prevStart + Math.min(end, now.getTime()) - start),
    unit,
    step,
    buckets,
    error,
  };
}

/** The query string that shows this period again (tabs, login). */
export function periodQuery(p: Period): string {
  const query = new URLSearchParams({ periodo: p.key });
  if (p.key === "custom") {
    query.set("de", p.from);
    query.set("ate", p.to);
  }
  return `?${query}`;
}
