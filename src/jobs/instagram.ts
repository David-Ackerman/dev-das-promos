// `node src/jobs/instagram.ts --id 12` — run by .github/workflows/instagram.yml, which the Worker
// starts (src/instagram.ts): draws one row of `instagram_posts` and puts it on Instagram.
// `--preview 123` only sends post 123's story and feed pictures to the admin; nothing is published.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../config.ts";
import { createNodeDb } from "../db-node.ts";
import { KIND_NAMES } from "../instagram.ts";
import { instagramAccess } from "../instagram-token.ts";
import { checkPrice } from "../pricecheck.ts";
import { type InstagramMedia, prepareContainer, publishContainer } from "../publishers/instagram.ts";
import { getInstagramPost, getPostsByIds, type InstagramRow, setInstagramFiles, setInstagramMedia, transitionInstagram } from "../repo.ts";
import { withSettings } from "../settings.ts";
import { sendDocumentFile, sendPhotoFile, sendText, tg, type UploadedImage } from "../telegram.ts";
import type { PostRow } from "../types.ts";
import { errorMessage, escapeHtml } from "../util.ts";
import { buildVideo, carouselCaption, COVER_AT_MS, socialCaption } from "../video.ts";
import { carouselCover, socialArt, socialLayers } from "./social-art.ts";
import { specOf, subjectFor, textOf } from "./social-source.ts";

const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  const n = Number(i >= 0 ? process.argv[i + 1] : undefined);
  return Number.isInteger(n) && n > 0 ? n : undefined;
};
const id = arg("--id");
const preview = arg("--preview");
if (!id === !preview) throw new Error("Usage: node src/jobs/instagram.ts --id <instagram post> | --preview <post>");

const settings = loadConfig(process.env);
const db = createNodeDb(settings.databaseUrl);
const cfg = await withSettings(settings, db);
const { botToken, adminChatId } = cfg.telegram;
const tell = (html: string) => sendText(botToken, adminChatId, html).catch(() => {});

/** The posts behind the row, in its order, without the deals that ended meanwhile. */
async function deals(ids: number[]): Promise<PostRow[]> {
  const found = new Map((await getPostsByIds(db, ids)).map((p) => [p.id, p]));
  const good: PostRow[] = [];
  for (const postId of ids) {
    const post = found.get(postId);
    if (!post) continue;
    const { verdict } = await checkPrice(cfg, post);
    if (verdict === "gone" || verdict === "higher") console.log(`#${postId}: ${verdict === "gone" ? "sold out" : "the price went up"}, left out`);
    else good.push(post);
  }
  return good;
}

const today = () => new Intl.DateTimeFormat("pt-BR", { day: "numeric", month: "long", timeZone: "America/Sao_Paulo" }).format(new Date());

/** Pictures wait in Telegram for Instagram to fetch them at /ig/<id>-<n>.jpg; as files, since Telegram shrinks photos. */
async function host(row: InstagramRow, images: UploadedImage[], messages: number[]): Promise<string[]> {
  const files: string[] = [];
  for (const [n, image] of images.entries()) {
    const sent = await sendDocumentFile(botToken, adminChatId, image, `instagram-${row.id}-${n}.jpg`);
    messages.push(sent.messageId);
    files.push(sent.fileId);
  }
  await setInstagramFiles(db, row.id, files);
  // The run's time keeps a retry's pictures apart from the first try's, which Instagram may have cached.
  return files.map((_, n) => `${cfg.publicBaseUrl}/ig/${row.id}-${n}.jpg?v=${Date.now()}`);
}

async function mediaOf(row: InstagramRow, posts: PostRow[], messages: number[]): Promise<InstagramMedia> {
  const post = posts[0]!;
  if (row.kind === "carousel") {
    const shown: PostRow[] = [];
    const images: UploadedImage[] = [];
    for (const p of posts) {
      try {
        images.push(await socialArt(await subjectFor(cfg, p), specOf(p), "feed"));
        shown.push(p);
      } catch (error) {
        console.log(`left out of the carousel: ${errorMessage(error)}`);
      }
    }
    if (shown.length < 2) throw new Error("sobraram menos de 2 ofertas com foto para o carrossel");
    const cover = await carouselCover(shown.length, today(), Math.max(...shown.map((p) => p.discount_pct)));
    return { kind: "carousel", imageUrls: await host(row, [cover, ...images], messages), caption: carouselCaption(shown.map(textOf)) };
  }
  const subject = await subjectFor(cfg, post);
  const caption = socialCaption(textOf(post), post.hashtag);
  if (row.kind === "reel") {
    const dir = mkdtempSync(join(tmpdir(), "reel-"));
    try {
      const out = join(dir, "reel.mp4");
      await buildVideo(await socialLayers(subject, specOf(post), "tall"), out, dir);
      return { kind: "reel", video: readFileSync(out), caption, coverAtMs: COVER_AT_MS };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  const [imageUrl] = await host(row, [await socialArt(subject, specOf(post), row.kind === "story" ? "tall" : "feed")], messages);
  return row.kind === "story" ? { kind: "story", imageUrl: imageUrl! } : { kind: "feed", imageUrl: imageUrl!, caption, altText: post.title };
}

async function publish(rowId: number): Promise<void> {
  if (!(await transitionInstagram(db, rowId, "queued", "running"))) {
    console.log(`instagram #${rowId}: not queued, nothing to do`);
    return;
  }
  const row = (await getInstagramPost(db, rowId))!;
  const messages: number[] = [];
  let sending = false;
  try {
    const { token, account } = await instagramAccess(cfg, db);
    const posts = await deals(row.post_ids);
    if (!posts.length) throw new Error("a oferta acabou ou ficou mais cara");
    const media = await mediaOf(row, posts, messages);
    const container = await prepareContainer(token, account.id, media);
    sending = true;
    const { mediaId, permalink } = await publishContainer(token, account.id, container);
    await setInstagramMedia(db, rowId, mediaId, permalink);
    await transitionInstagram(db, rowId, "running", "published");
    console.log(`instagram #${rowId}: ${row.kind} published ${permalink ?? mediaId}`);
  } catch (error) {
    const why = `${errorMessage(error)}${sending ? " (confira no Instagram se saiu antes de tentar de novo)" : ""}`;
    await transitionInstagram(db, rowId, "running", "failed", why);
    await tell(`⚠️ Instagram, ${KIND_NAMES[row.kind]}${row.post_id ? ` do #${row.post_id}` : ""}: ${escapeHtml(why)}`);
    throw error;
  } finally {
    // Instagram already has its copy.
    for (const message_id of messages) await tg(botToken, "deleteMessage", { chat_id: adminChatId, message_id }).catch(() => {});
  }
}

async function showPreview(postId: number): Promise<void> {
  try {
    const [post] = await getPostsByIds(db, [postId]);
    if (!post || post.kind === "coupon") throw new Error("não achei essa oferta");
    const subject = await subjectFor(cfg, post);
    await sendPhotoFile(botToken, adminChatId, await socialArt(subject, specOf(post), "tall"), `📸 <b>Story do #${postId}</b> (amostra: não foi publicado)`);
    await sendPhotoFile(botToken, adminChatId, await socialArt(subject, specOf(post), "feed"), `📸 <b>Feed do #${postId}</b> (amostra: não foi publicado). Legenda 👇`);
    await sendText(botToken, adminChatId, `<pre>${escapeHtml(socialCaption(textOf(post), post.hashtag))}</pre>`);
  } catch (error) {
    await tell(`⚠️ Não consegui montar a amostra do #${postId}: ${escapeHtml(errorMessage(error))}`);
    throw error;
  }
}

try {
  await (id ? publish(id) : showPreview(preview!));
} finally {
  await db.close();
}
