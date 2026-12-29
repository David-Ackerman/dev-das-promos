// Short vertical video (1080×1920, 9 s) for Reels / TikTok / Shorts: the pieces drawn by
// src/jobs/social-art.ts, moved by ffmpeg. Node only (the GitHub jobs); never imported by the Worker.
// No music on purpose: the apps favour a trending sound picked when posting.
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SocialLayers } from "./jobs/social-art.ts";
import { inStore, storeName } from "./render.ts";
import type { Marketplace } from "./types.ts";
import { brl } from "./util.ts";

const SECONDS = 9;
const FPS = 30;
/** Everything is on screen by now: the reel's cover is taken here. */
export const COVER_AT_MS = 4_000;

/** The bundled font has no emoji; they'd show as boxes. */
export function stripEmoji(text: string): string {
  return text
    .replace(/[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{1F3FB}-\u{1F3FF}\uFE0F\u200D]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Inputs 0 background, 1 product, 2 hook, 3 info, 4 discount tag (only when there is one).
 * The product and the hook are there from the first frame (that's what people see while
 * scrolling), the price slides in, the tag drops, and the product keeps floating.
 */
export function videoFilter(layers: SocialLayers): string {
  const { product, hook, info, tag } = layers;
  const cx = product.left + product.width / 2;
  const cy = product.top + product.height / 2;
  /** 0 to 1 from `at`, over `length` seconds, slowing down at the end. */
  const ease = (at: number, length: number) => `(1-pow(1-clip((t-${at})/${length},0,1),3))`;
  const zoom = `(0.86+0.14*${ease(0, 0.7)}+0.02*sin(t*1.7))`;
  const steps = [
    `[1:v]format=rgba,scale=w='trunc(${product.width}*${zoom}/2)*2':h='trunc(${product.height}*${zoom}/2)*2':eval=frame[product]`,
    `[2:v]format=rgba[hook]`,
    `[3:v]format=rgba,fade=t=in:st=0.7:d=0.4:alpha=1[info]`,
    `[0:v][product]overlay=x='${cx}-w/2':y='${cy}-h/2+8*sin(t*2.2)':eval=frame[a]`,
    `[a][hook]overlay=x=${hook.left}:y='${hook.top}+40*(1-${ease(0, 0.5)})':eval=frame[b]`,
    `[b][info]overlay=x=${info.left}:y='${info.top}+160*(1-${ease(0.7, 0.7)})':eval=frame[c]`,
  ];
  if (tag) {
    steps.push(`[4:v]format=rgba,fade=t=in:st=1.4:d=0.2:alpha=1[tag]`, `[c][tag]overlay=x=${tag.left}:y='${tag.top}-120*(1-${ease(1.4, 0.4)})':eval=frame[d]`);
  }
  steps.push(`[${tag ? "d" : "c"}]format=yuv420p[v]`);
  return steps.join(";");
}

function run(cmd: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (d) => {
      stderr = (stderr + d).slice(-4000);
    });
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} exited ${code}: ${stderr}`))));
  });
}

/** Renders the video to `outPath` (MP4, H.264 + silent AAC, index first: what Instagram asks for). */
export async function buildVideo(layers: SocialLayers, outPath: string, dir: string): Promise<void> {
  const pieces = [layers.background, layers.product.input, layers.hook.input, layers.info.input, ...(layers.tag ? [layers.tag.input] : [])];
  const inputs = pieces.flatMap((png, i) => {
    const file = join(dir, `layer${i}.png`);
    writeFileSync(file, png);
    return ["-loop", "1", "-framerate", String(FPS), "-t", String(SECONDS), "-i", file];
  });
  await run("ffmpeg", [
    "-y",
    "-loglevel", "error",
    ...inputs,
    "-f", "lavfi", "-i", "anullsrc=channel_layout=stereo:sample_rate=44100",
    "-filter_complex", videoFilter(layers),
    "-map", "[v]", "-map", `${pieces.length}:a`,
    "-t", String(SECONDS),
    "-r", String(FPS),
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-g", String(FPS * 2),
    "-c:a", "aac", "-b:a", "96k",
    "-movflags", "+faststart",
    outPath,
  ]);
}

export interface SocialText {
  hook: string;
  title: string;
  marketplace: Marketplace;
  priceCents: number;
  discountPct: number;
}

const HASHTAGS = "#publi #achadinhos #promoção #tech #setup";
/** Instagram's limit for a caption. */
const CAPTION_MAX = 2200;

/** Caption for Instagram / TikTok (links aren't clickable there: "link na bio"). */
export function socialCaption(spec: SocialText, hashtag: string | null): string {
  const price = spec.discountPct > 0 ? `${brl(spec.priceCents)} (-${spec.discountPct}%)` : brl(spec.priceCents);
  const tags = `${HASHTAGS}${hashtag ? ` #${hashtag}` : ""}`;
  return `${spec.hook}\n\n${spec.title} por ${price} ${inStore(storeName(spec.marketplace))} 🔥\n🔗 Link na bio\n\n${tags}`.trim().slice(0, CAPTION_MAX);
}

/** Caption of the day's carousel: one line per deal, in the pictures' order. */
export function carouselCaption(deals: SocialText[]): string {
  const lines = deals.map((d, i) => `${i + 1}. ${d.title} por ${brl(d.priceCents)}${d.discountPct > 0 ? ` (-${d.discountPct}%)` : ""} ${inStore(storeName(d.marketplace))}`);
  return `Achados do dia 🔥 Qual foi pro carrinho?\n\n${lines.join("\n")}\n\n🔗 Todos no link da bio. Preços de agora, podem mudar.\n\n${HASHTAGS}`.slice(0, CAPTION_MAX);
}
