// Run by GitHub Actions on a schedule (.github/workflows/collect.yml).
// Locally: `npm run collect` (or `npm run collect:dry` to only print).
import { trackAiCalls } from "../ai/track.ts";
import { collectFailed, runCollect } from "../collect.ts";
import { loadConfig } from "../config.ts";
import { createNodeDb } from "../db-node.ts";
import { withSettings } from "../settings.ts";
import { imageTools } from "./image-tools.ts";

const dryRun = process.argv.includes("--dry-run");
const settings = loadConfig(process.env);
const db = createNodeDb(settings.databaseUrl);
const { cfg, flush } = trackAiCalls(dryRun ? settings : await withSettings(settings, db), dryRun ? undefined : db, "jobs");
try {
  const result = await runCollect(cfg, db, { imageTools }, { dryRun });
  console.log(JSON.stringify(result, null, 2));
  // Fail the GitHub run only when nothing worked, so you get an email.
  if (collectFailed(result)) process.exitCode = 1;
} finally {
  await flush();
  await db.close();
}
