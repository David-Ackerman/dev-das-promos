import type { Config } from "../config.ts";
import type { Db } from "../db.ts";
import { recordAiCall } from "../repo.ts";
import { errorMessage } from "../util.ts";
import type { AiTracker } from "./client.ts";

/**
 * Measures every AI call made with the returned config: one log line per attempt and
 * per call (Cloudflare observability, the Actions logs), and one row per call in
 * `ai_calls` (what /admin's health tab reads). Without `db` (dry runs) it only logs.
 *
 * Saving never delays or breaks the work: the Worker passes `ctx.waitUntil` as `keep`;
 * jobs call `flush()` before closing the database.
 */
export function trackAiCalls(
  cfg: Config,
  db: Db | undefined,
  runtime: "worker" | "jobs",
  keep: (saving: Promise<unknown>) => void = () => {},
): { cfg: Config; flush: () => Promise<void> } {
  const saving: Promise<void>[] = [];
  const tracker: AiTracker = {
    attempt: (a) => console.log(JSON.stringify({ ai: "attempt", ...a, runtime })),
    call: ({ attempts, ...c }) => {
      console.log(JSON.stringify({ ai: "call", ...c, attempts: attempts.length, runtime }));
      if (!db) return;
      const row = recordAiCall(db, { ...c, attempts, runtime }).catch((e) => console.warn(`ai_calls: ${errorMessage(e)}`));
      saving.push(row);
      keep(row);
    },
  };
  return {
    cfg: { ...cfg, ai: { ...cfg.ai, tracker } },
    flush: async () => void (await Promise.all(saving)),
  };
}
