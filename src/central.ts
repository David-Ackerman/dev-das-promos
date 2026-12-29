import type { Config } from "./config.ts";
import type { Db } from "./db.ts";
import { storeName } from "./render.ts";
import { claimOnce, listQueued, saveSetting, todayNumbers } from "./repo.ts";
import { brtHour } from "./schedule.ts";
import { sendText } from "./telegram.ts";
import { escapeHtml } from "./util.ts";

/** Clocks of the admin's central (/admin) that aren't publishing: the sign of life and the day's summary. */
export const CHANNEL_NAMES: Record<string, string> = { telegram: "Telegram", whatsapp: "WhatsApp", x: "X", web: "Site", ai: "Assistentes de IA" };

/** Every 5 minutes; /admin says the robot isn't answering when this stops. */
export async function heartbeat(db: Db): Promise<void> {
  await saveSetting(db, "heartbeat", new Date().toISOString());
}
export const HEARTBEAT_LATE_SECONDS = 15 * 60;

const brtDay = (now: Date) => new Date(now.getTime() - 3 * 3_600_000).toISOString().slice(0, 10);

/** Hourly: the day's numbers to the admin, once a day from the chosen hour on. */
export async function summaryTick(cfg: Config, db: Db, now = new Date()): Promise<boolean> {
  const { on, hour } = cfg.control.summary;
  if (!on || brtHour(now) < hour) return false;
  if (!(await claimOnce(db, "summary_day", brtDay(now)))) return false;
  const [t, queue] = await Promise.all([todayNumbers(db), listQueued(db)]);
  const sum = (rows: { n: number }[]) => rows.reduce((n, r) => n + r.n, 0);
  const list = <T extends { n: number }>(rows: T[], name: (r: T) => string) => (rows.length ? ` (${rows.map((r) => `${escapeHtml(name(r))} ${r.n}`).join(" · ")})` : "");
  await sendText(
    cfg.telegram.botToken,
    cfg.telegram.adminChatId,
    [
      "📊 <b>Resumo do dia</b>",
      `Publicadas: ${sum(t.published)}${list(t.published, (r) => storeName(r.store))}`,
      `Cliques: ${sum(t.clicks)}${list(t.clicks, (r) => CHANNEL_NAMES[r.channel] ?? r.channel)}`,
      `Telegram: +${t.joins} entraram · ${t.leaves} saíram`,
      `Na fila: ${queue.length}`,
      ...(t.failed ? [`⚠️ Com falha em algum canal: ${t.failed}`] : []),
      ...(cfg.control.paused ? ["⏸️ As publicações estão pausadas."] : []),
      ...(cfg.admin ? [`<a href="${cfg.publicBaseUrl}/admin">Abrir a central</a>`] : []),
    ].join("\n"),
  );
  return true;
}
