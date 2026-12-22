// `node src/jobs/image.ts --post 123 [--mode force|auto]` — run by
// .github/workflows/image.yml when the admin taps 🖼️ Nova imagem (force) or
// sends a product link to the bot (auto: only white-background / text-heavy
// photos are replaced). Swaps the preview's photo for an AI scene.
import { trackAiCalls } from "../ai/track.ts";
import { loadConfig } from "../config.ts";
import { createNodeDb } from "../db-node.ts";
import { decideImage, type ImageReport } from "../images.ts";
import { adminPhotoUrl, postImageUrl, swapPreviewImage } from "../preview.ts";
import { generatedImagesToday, getPost, paidImageSpendThisMonth, recordImageRun, recordImageUsage, setPostImage } from "../repo.ts";
import { sendText } from "../telegram.ts";
import { imageTools } from "./image-tools.ts";
import type { PostRow } from "../types.ts";
import { errorMessage, escapeHtml } from "../util.ts";

const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const postId = Number(arg("--post") ?? process.env.POST_ID);
const mode = (arg("--mode") ?? process.env.IMAGE_JOB_MODE ?? "force") === "auto" ? "auto" : "force";
if (!Number.isInteger(postId) || postId <= 0) throw new Error("Usage: node src/jobs/image.ts --post <id> [--mode force|auto]");

const settings = loadConfig(process.env);
const db = createNodeDb(settings.databaseUrl);
const { cfg, flush } = trackAiCalls(settings, db, "jobs");
const tell = (html: string) => sendText(cfg.telegram.botToken, cfg.telegram.adminChatId, html).catch(() => {});
let report: ImageReport | undefined;
let found: PostRow | undefined;
let failure: string | undefined;
try {
  const post = await getPost(db, postId);
  found = post;
  if (!post) throw new Error(`Post #${postId} not found`);
  if (post.status !== "pending" && post.status !== "queued") {
    await tell(`O post #${postId} já foi publicado: a imagem não muda mais.`);
  } else {
    const decision = await decideImage(
      cfg.ai,
      cfg.images,
      {
        title: post.title,
        // The admin's photo is the product's real look (often the only one, when the store page was blocked),
        // also under a scene made from it: a scene is never the input, it has our branding on it.
        imageUrl: post.has_admin_photo ? adminPhotoUrl(cfg, post.id) : (post.store_image_url ?? post.image_url),
        marketplace: post.marketplace,
        // A coupon has no price of its own.
        offer:
          post.kind === "deal"
            ? { marketplace: post.marketplace, priceCents: post.price_cents, originalPriceCents: post.original_price_cents, discountPct: post.discount_pct }
            : undefined,
      },
      {
        generatedToday: () => generatedImagesToday(db),
        paidThisMonth: () => paidImageSpendThisMonth(db),
        record: (model, costUsd) => recordImageUsage(db, model, costUsd),
        tools: imageTools,
        report: (r) => void (report = r),
        log: console.log,
      },
      { force: mode === "force" },
    );
    // The admin may have sent their own photo while this ran (about a minute): "auto" never replaces it.
    const latest = mode === "auto" ? await getPost(db, postId) : post;
    if (latest && latest.image_source === "admin" && post.image_source !== "admin") {
      console.log(`#${post.id}: the admin sent a photo meanwhile, kept it`);
    } else if (decision.kind === "generated") {
      const updated: PostRow = { ...post, image_source: "generated", image_note: decision.note, image_url: postImageUrl(cfg, post.id) };
      const files = await swapPreviewImage(cfg, db, updated, decision);
      await setPostImage(db, post.id, { url: postImageUrl(cfg, post.id), ...files, source: "generated", note: decision.note });
      console.log(`#${post.id}: new image (${decision.model})`);
    } else if (decision.note) {
      // Keep a photo of the post's own (AI scene or the admin's); otherwise just record why the store photo stayed.
      if (!post.image_source) await setPostImage(db, post.id, null, decision.note);
      // Only bother the admin when they asked (force) or something is wrong with the photo.
      await tell(`🖼️ #${post.id}: ${escapeHtml(decision.note)}`);
      console.log(`#${post.id}: kept the photo (${decision.note})`);
    } else {
      console.log(`#${post.id}: the store photo is fine`);
    }
  }
} catch (error) {
  failure = errorMessage(error);
  await tell(`⚠️ Não consegui trocar a imagem do #${postId}: ${escapeHtml(errorMessage(error))}`);
  throw error;
} finally {
  if (found && (report || failure)) {
    // A picture that was made but never reached the preview is an error, whatever the decision was.
    const run: ImageReport = failure ? { ...report, attempts: report?.attempts ?? [], outcome: "error", detail: failure } : report!;
    await recordImageRun(db, { ...run, source: "job", postId: found.id, title: found.title }).catch((e) => console.warn(`image_runs: ${errorMessage(e)}`));
  }
  await flush();
  await db.close();
}
