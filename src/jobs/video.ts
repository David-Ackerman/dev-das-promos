// `node src/jobs/video.ts --post 123` — run by .github/workflows/video.yml when
// the admin taps 🎬 on a published deal (or sends /video 123). Builds the short
// vertical video and sends it to the admin chat with a caption ready to paste.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../config.ts";
import { createNodeDb } from "../db-node.ts";
import { getPost } from "../repo.ts";
import { sendText, sendVideoFile } from "../telegram.ts";
import { errorMessage, escapeHtml } from "../util.ts";
import { buildVideo, socialCaption } from "../video.ts";
import { socialLayers } from "./social-art.ts";
import { specOf, subjectFor, textOf } from "./social-source.ts";

const i = process.argv.indexOf("--post");
const postId = Number(i >= 0 ? process.argv[i + 1] : process.env.POST_ID);
if (!Number.isInteger(postId) || postId <= 0) throw new Error("Usage: node src/jobs/video.ts --post <id>");

const cfg = loadConfig(process.env);
const db = createNodeDb(cfg.databaseUrl);
const dir = mkdtempSync(join(tmpdir(), "video-"));
try {
  const post = await getPost(db, postId);
  if (!post) throw new Error(`Post #${postId} not found`);
  const out = join(dir, `oferta-${post.id}.mp4`);
  await buildVideo(await socialLayers(await subjectFor(cfg, post), specOf(post), "tall"), out, dir);
  const caption =
    `🎬 <b>Vídeo do post #${post.id}</b> para Reels / TikTok / Shorts\n` +
    "Antes de postar: escolha um som em alta no app e marque como conteúdo pago/parceria se aparecer a opção. " +
    "Bio: o link do site com <code>?src=ig</code> / <code>?src=tt</code>.\n\nLegenda pronta 👇";
  await sendVideoFile(cfg.telegram.botToken, cfg.telegram.adminChatId, readFileSync(out), `oferta-${post.id}.mp4`, caption);
  await sendText(cfg.telegram.botToken, cfg.telegram.adminChatId, `<pre>${escapeHtml(socialCaption(textOf(post), post.hashtag))}</pre>`);
  console.log(`video for #${post.id} sent`);
} catch (error) {
  await sendText(cfg.telegram.botToken, cfg.telegram.adminChatId, `⚠️ Não consegui gerar o vídeo do #${postId}: ${escapeHtml(errorMessage(error))}`).catch(() => {});
  throw error;
} finally {
  rmSync(dir, { recursive: true, force: true });
  await db.close();
}
