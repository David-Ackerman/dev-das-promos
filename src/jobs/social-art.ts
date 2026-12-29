// Pictures for Instagram: story and reel (1080×1920), feed (1080×1350) and the carousel's cover.
// Drawn from the product itself, never from a post's finished picture (that one has its own price
// strip). Uses `sharp`, so jobs only. Every number comes from the offer, like in brand-art.ts.
import sharp, { type OverlayOptions } from "sharp";
import type { Offer } from "../images.ts";
import type { UploadedImage } from "../telegram.ts";
import { stripEmoji } from "../video.ts";
import { type Box, CYAN, LOGO, NAVY, ORANGE, priceTexts, rect, storeText, text } from "./brand-art.ts";

const W = 1080;

/** The product to show: cut out of its white background, or a whole photo. */
export interface Subject {
  image: Buffer;
  /** cut = transparent around it; card = on a white card; scene = a photo with its own background. */
  look: "cut" | "card" | "scene";
}

export interface SocialSpec {
  /** The post's joke. */
  hook: string;
  title: string;
  offer: Offer;
}

interface Layout {
  height: number;
  logoTop: number;
  hook: Box;
  product: Box;
  title: Box;
  panel: Box;
  cta: number;
  /** Small print under the button. */
  note: number;
}

const wide = (top: number, height: number): Box => ({ left: 64, top, width: W - 128, height });

/**
 * Instagram draws its own buttons over the top (~200 px) and the bottom (~320 px) of a story or
 * reel, and over a reel's right edge: everything that matters stays between them.
 */
const LAYOUTS = {
  tall: { height: 1920, logoTop: 190, hook: wide(364, 136), product: wide(520, 560), title: wide(1104, 100), panel: { ...wide(1226, 176), left: 90, width: 900 }, cta: 1428, note: 1538 },
  feed: { height: 1350, logoTop: 28, hook: wide(200, 130), product: wide(346, 510), title: wide(880, 96), panel: { ...wide(996, 172), left: 90, width: 900 }, cta: 1192, note: 1296 },
} satisfies Record<string, Layout>;
export type Shape = keyof typeof LAYOUTS;

/** One piece of the picture, placed: the reel moves them one by one. */
export interface Layer {
  input: Buffer;
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface SocialLayers {
  width: number;
  height: number;
  /** Full canvas. */
  background: Buffer;
  hook: Layer;
  product: Layer;
  /** Title, price panel, button and small print: a full-width band, transparent around them. */
  info: Layer;
  tag?: Layer;
}

/** Text centred in a box, smaller until it fits. */
async function fitted(value: string, box: Box, px: number, color: string, weight: "ExtraBold" | "SemiBold"): Promise<Layer> {
  const clean = stripEmoji(value);
  for (let size = px; ; size -= 4) {
    const t = await text(clean, size, color, weight, "", box.width);
    if ((t.height <= box.height && t.width <= box.width) || size <= 24) {
      // Still too tall at the smallest size (a huge title): the first lines are enough.
      const height = Math.min(t.height, box.height);
      const input = height < t.height ? await sharp(t.input).extract({ left: 0, top: 0, width: t.width, height }).png().toBuffer() : t.input;
      return { input, width: t.width, height, left: Math.round((W - t.width) / 2), top: box.top + Math.round((box.height - height) / 2) };
    }
  }
}

function background(l: Layout): Promise<Buffer> {
  const cy = l.product.top + l.product.height / 2;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${l.height}">
  <defs><radialGradient id="glow" gradientUnits="userSpaceOnUse" cx="${W / 2}" cy="${cy}" r="${l.product.height * 0.95}">
    <stop offset="0" stop-color="#5fb4ff" stop-opacity="0.9"/><stop offset="0.5" stop-color="#1f6fd6" stop-opacity="0.5"/><stop offset="1" stop-color="#1f6fd6" stop-opacity="0"/>
  </radialGradient></defs>
  <rect width="100%" height="100%" fill="${NAVY}"/><rect width="100%" height="100%" fill="url(#glow)"/>
</svg>`;
  return sharp(Buffer.from(svg)).composite([{ input: LOGO, left: Math.round((W - 330) / 2), top: l.logoTop }]).png().toBuffer();
}

async function productLayer({ image, look }: Subject, area: Box): Promise<Layer> {
  const place = (input: Buffer, width: number, height: number): Layer => ({
    input,
    width,
    height,
    left: Math.round((W - width) / 2),
    top: area.top + Math.round((area.height - height) / 2),
  });
  if (look === "cut") {
    const { data, info } = await sharp(image).resize(area.width, area.height, { fit: "inside" }).png().toBuffer({ resolveWithObject: true });
    return place(data, info.width, info.height);
  }
  const pad = look === "card" ? 32 : 0;
  const { data, info } = await sharp(image)
    .flatten({ background: "#ffffff" })
    .resize(area.width - 2 * pad, area.height - 2 * pad, { fit: "inside" })
    .png()
    .toBuffer({ resolveWithObject: true });
  const [width, height] = [info.width + 2 * pad, info.height + 2 * pad];
  const round = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" rx="40" fill="#fff"/></svg>`);
  const card = await sharp({ create: { width, height, channels: 4, background: "#ffffff" } })
    .composite([{ input: data, left: pad, top: pad }])
    .png()
    .toBuffer();
  return place(await sharp(card).composite([{ input: round, blend: "dest-in" }]).png().toBuffer(), width, height);
}

async function infoLayer(spec: SocialSpec, l: Layout): Promise<Layer> {
  const { panel } = l;
  const title = await fitted(spec.title, l.title, 42, "#ffffff", "SemiBold");
  const { before, price } = await priceTexts(spec.offer, 36, 88);
  const store = await storeText(spec.offer, 42, panel.width - 2 * 40 - price.width - 40);
  const cta = await text("LINK NA BIO", 44, NAVY, "ExtraBold");
  const note = await text("#publi · link de afiliado", 26, "#b9c9e6", "SemiBold");
  const button: Box = { left: Math.round((W - cta.width - 96) / 2), top: l.cta, width: cta.width + 96, height: 86 };
  const left = panel.left + 40;
  const priceTop = panel.top + Math.round((panel.height - before.height - 16 - price.height) / 2);
  const top = l.title.top;
  const height = l.note + note.height + 4 - top;
  const shapes = rect(panel, 36, `fill="#000f2b" fill-opacity="0.92" stroke="${CYAN}" stroke-width="4"`) + rect(button, 43, `fill="${ORANGE}"`);
  const canvas = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${height}" viewBox="0 ${top} ${W} ${height}">${shapes}</svg>`;
  const at = (input: Buffer, x: number, y: number): OverlayOptions => ({ input, left: x, top: y - top });
  const input = await sharp(Buffer.from(canvas))
    .composite([
      at(title.input, title.left, title.top),
      at(before.input, left, priceTop),
      at(price.input, left, priceTop + before.height + 16),
      at(store.input, panel.left + panel.width - 40 - store.width, panel.top + Math.round((panel.height - store.height) / 2)),
      at(cta.input, button.left + 48, button.top + Math.round((button.height - cta.height) / 2)),
      at(note.input, Math.round((W - note.width) / 2), l.note),
    ])
    .png()
    .toBuffer();
  return { input, left: 0, top, width: W, height };
}

/** "32% OFF", on the product's top right corner; nothing without a real discount. */
async function tagLayer(offer: Offer, area: Box): Promise<Layer | undefined> {
  if (!offer.originalPriceCents || offer.discountPct <= 0) return undefined;
  const label = await text(`${offer.discountPct}% OFF`, 56, NAVY, "ExtraBold");
  const [width, height] = [label.width + 60, 100];
  const input = await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" rx="28" fill="${ORANGE}"/></svg>`))
    .composite([{ input: label.input, left: 30, top: Math.round((height - label.height) / 2) }])
    .png()
    .toBuffer();
  return { input, width, height, left: W - 64 - width, top: area.top - 12 };
}

export async function socialLayers(subject: Subject, spec: SocialSpec, shape: Shape): Promise<SocialLayers> {
  const l = LAYOUTS[shape];
  return {
    width: W,
    height: l.height,
    background: await background(l),
    hook: await fitted(spec.hook, l.hook, 54, "#ffffff", "ExtraBold"),
    product: await productLayer(subject, l.product),
    info: await infoLayer(spec, l),
    tag: await tagLayer(spec.offer, l.product),
  };
}

const jpeg = async (image: sharp.Sharp): Promise<UploadedImage> => ({
  // Instagram takes JPEG only, sRGB.
  bytes: new Uint8Array(await image.flatten({ background: NAVY }).toColourspace("srgb").jpeg({ quality: 90 }).toBuffer()),
  mime: "image/jpeg",
});

export async function socialArt(subject: Subject, spec: SocialSpec, shape: Shape): Promise<UploadedImage> {
  const { background, hook, product, info, tag } = await socialLayers(subject, spec, shape);
  const layers = [hook, product, info, ...(tag ? [tag] : [])];
  return jpeg(sharp(background).composite(layers.map(({ input, left, top }) => ({ input, left, top }))));
}

/** First picture of the day's carousel. */
export async function carouselCover(count: number, day: string, biggest: number): Promise<UploadedImage> {
  const l = LAYOUTS.feed;
  const lines: [string, number, number, string, "ExtraBold" | "SemiBold"][] = [
    [day, 330, 40, CYAN, "SemiBold"],
    ["ACHADOS", 410, 150, "#ffffff", "ExtraBold"],
    ["DO DIA", 550, 150, ORANGE, "ExtraBold"],
    [`${count} ofertas escolhidas hoje`, 760, 48, "#ffffff", "SemiBold"],
    ["Arraste para o lado", 1110, 46, CYAN, "SemiBold"],
    ["Bug no preço. Commit no carrinho.", 1260, 30, "#b9c9e6", "SemiBold"],
  ];
  const layers: OverlayOptions[] = [];
  for (const [value, top, px, color, weight] of lines) {
    const t = await text(value, px, color, weight);
    layers.push({ input: t.input, left: Math.round((W - t.width) / 2), top });
  }
  if (biggest > 0) {
    const label = await text(`até ${biggest}% OFF`, 76, NAVY, "ExtraBold");
    const pill = { width: label.width + 100, height: 140 };
    const left = Math.round((W - pill.width) / 2);
    layers.push({ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${pill.width}" height="${pill.height}"><rect width="100%" height="100%" rx="40" fill="${ORANGE}"/></svg>`), left, top: 880 });
    layers.push({ input: label.input, left: left + 50, top: 880 + Math.round((pill.height - label.height) / 2) });
  }
  return jpeg(sharp(await background(l)).composite(layers));
}
