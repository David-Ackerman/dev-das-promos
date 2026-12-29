// The channel's picture around a product: logo, slogan and, when there's an
// offer, its price, discount and store. Uses `sharp`, so jobs only.
// Every number comes from the offer, written by render.ts's own functions.
import { fileURLToPath } from "node:url";
import sharp, { type OverlayOptions } from "sharp";
import { brlPost, inStore, storeName } from "../render.ts";
import type { Offer } from "../images.ts";
import { escapeHtml, truncate } from "../util.ts";

const SIZE = 1080;
const MARGIN = 48;
// The colours of public/banner.webp. The logo has this navy around it, so the top of the picture must be NAVY.
export const NAVY = "#00173d";
export const CYAN = "#19d3f5";
export const ORANGE = "#ffa31a";
const SLOGAN = "Bug no preço. Commit no carrinho.";

const asset = (name: string) => fileURLToPath(new URL(`./assets/${name}`, import.meta.url));
export const LOGO = asset("logo.png");
/** Bundled: which fonts the machine has doesn't matter. */
const FONTS = { ExtraBold: asset("Poppins-ExtraBold.ttf"), SemiBold: asset("Poppins-SemiBold.ttf") };

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}
/** Where the product goes: lower and taller when there's no price under it. */
const AREA = {
  offer: { left: 60, top: 206, width: 960, height: 584 },
  plain: { left: 60, top: 206, width: 960, height: 764 },
} satisfies Record<string, Box>;
const PANEL: Box = { left: MARGIN, top: 826, width: SIZE - 2 * MARGIN, height: 168 };

/** `struck` is added after `value`, crossed out. With `width`, long texts break into centred lines. */
export async function text(value: string, px: number, color: string, weight: keyof typeof FONTS, struck = "", width?: number) {
  const markup = `<span foreground="${color}">${escapeHtml(value)}${struck && `<s>${escapeHtml(struck)}</s>`}</span>`;
  const { data, info } = await sharp({ text: { text: markup, font: `Poppins ${weight} ${px}`, fontfile: FONTS[weight], rgba: true, dpi: 72, ...(width ? { width, align: "centre" as const, wrap: "word" as const } : {}) } })
    .png()
    .toBuffer({ resolveWithObject: true });
  return { input: data, width: info.width, height: info.height };
}

export const rect = (b: Box, rx: number, attrs: string) => `<rect x="${b.left}" y="${b.top}" width="${b.width}" height="${b.height}" rx="${rx}" ${attrs}/>`;

function backdrop(area: Box, extra: string): Buffer {
  const cy = area.top + area.height / 2;
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}">
  <defs>
    <radialGradient id="glow" gradientUnits="userSpaceOnUse" cx="${SIZE / 2}" cy="${cy}" r="${area.height * 0.72}">
      <stop offset="0" stop-color="#5fb4ff" stop-opacity="0.95"/><stop offset="0.5" stop-color="#1f6fd6" stop-opacity="0.6"/><stop offset="1" stop-color="#1f6fd6" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="floor"><stop offset="0" stop-color="#000" stop-opacity="0.5"/><stop offset="1" stop-color="#000" stop-opacity="0"/></radialGradient>
  </defs>
  <rect width="${SIZE}" height="${SIZE}" fill="${NAVY}"/>
  <rect width="${SIZE}" height="${SIZE}" fill="url(#glow)"/>
  ${extra}
</svg>`);
}

/** "De R$ 1.899" (or "Por") and the price under it. */
export async function priceTexts(offer: Offer, small: number, big: number) {
  const discounted = Boolean(offer.originalPriceCents && offer.discountPct > 0);
  const before = discounted
    ? await text("De ", small, "#b9c9e6", "SemiBold", brlPost(offer.originalPriceCents!))
    : await text("Por", small, "#b9c9e6", "SemiBold");
  return { before, price: await text(brlPost(offer.priceCents), big, ORANGE, "ExtraBold"), discounted };
}

/** "na Amazon", smaller when a long price leaves less than it needs. */
export async function storeText(offer: Offer, px: number, room: number) {
  const name = inStore(truncate(storeName(offer.marketplace), 18));
  const store = await text(name, px, "#ffffff", "SemiBold");
  return store.width > room ? text(name, Math.floor((px * room) / store.width), "#ffffff", "SemiBold") : store;
}

/** The price panel and the discount tag: shapes for the SVG, and the texts on top. */
async function offerParts(offer: Offer): Promise<{ shapes: string; layers: OverlayOptions[] }> {
  const { before, price, discounted } = await priceTexts(offer, 36, 88);
  const store = await storeText(offer, 42, PANEL.width - 2 * 40 - price.width - 40);
  const left = PANEL.left + 40;
  const gap = 16;
  const top = PANEL.top + Math.round((PANEL.height - before.height - gap - price.height) / 2);
  let shapes = rect(PANEL, 36, `fill="#000f2b" fill-opacity="0.92" stroke="${CYAN}" stroke-width="4"`);
  const layers: OverlayOptions[] = [
    { input: before.input, left, top },
    { input: price.input, left, top: top + before.height + gap },
    { input: store.input, left: PANEL.left + PANEL.width - 40 - store.width, top: PANEL.top + Math.round((PANEL.height - store.height) / 2) },
  ];
  if (discounted) {
    const label = await text(`${offer.discountPct}% OFF`, 60, NAVY, "ExtraBold");
    const tag: Box = { left: SIZE - MARGIN - label.width - 64, top: 62, width: label.width + 64, height: 104 };
    shapes += rect(tag, 28, `fill="${ORANGE}"`);
    layers.push({ input: label.input, left: tag.left + 32, top: tag.top + Math.round((tag.height - label.height) / 2) });
  }
  return { shapes, layers };
}

/** `product` is a cut-out (transparent around it), or a whole photo that goes on a white card. */
export async function brandArt(product: Buffer, cutOut: boolean, offer?: Offer): Promise<Uint8Array> {
  const area = offer ? AREA.offer : AREA.plain;
  const pad = cutOut ? 0 : 32;
  const { data, info } = await sharp(product)
    .resize(area.width - 2 * pad, area.height - 2 * pad, { fit: "inside" })
    .png()
    .toBuffer({ resolveWithObject: true });
  const left = Math.round((SIZE - info.width) / 2);
  const top = area.top + Math.round((area.height - info.height) / 2);
  const under = cutOut
    ? `<ellipse cx="${SIZE / 2}" cy="${top + info.height}" rx="${Math.round(info.width * 0.55)}" ry="26" fill="url(#floor)"/>`
    : rect(area, 40, 'fill="#ffffff"');
  const { shapes, layers } = offer ? await offerParts(offer) : { shapes: "", layers: [] };
  const slogan = await text(SLOGAN, 28, CYAN, "SemiBold");
  const out = await sharp(backdrop(area, under + shapes))
    .composite([
      { input: LOGO, left: MARGIN - 12, top: 28 },
      { input: data, left, top },
      ...layers,
      { input: slogan.input, left: Math.round((SIZE - slogan.width) / 2), top: 1016 },
    ])
    .jpeg({ quality: 90 })
    .toBuffer();
  return new Uint8Array(out);
}

/** Height of the strip under an AI scene. */
const STRIP = 156;

/**
 * An AI scene with the logo and the offer in a strip BELOW it: the scene stays whole, nothing
 * is drawn over it, because where the product is differs from scene to scene.
 */
export async function sceneArt(scene: Uint8Array, offer?: Offer): Promise<Uint8Array> {
  const { data, info } = await sharp(scene).rotate().resize({ width: SIZE }).toBuffer({ resolveWithObject: true });
  const top = info.height;
  const middle = (height: number) => top + Math.round((STRIP - height) / 2) + 2;
  const right = (width: number) => SIZE - 36 - width;
  const logo = await sharp(LOGO).resize({ height: 116 }).png().toBuffer({ resolveWithObject: true });
  const layers: OverlayOptions[] = [
    { input: data, left: 0, top: 0 },
    { input: logo.data, left: 24, top: middle(logo.info.height) },
  ];
  let shapes = `<rect y="${top}" width="${SIZE}" height="4" fill="${CYAN}"/>`;
  if (offer) {
    const left = 24 + logo.info.width + 36;
    const { before, price, discounted } = await priceTexts(offer, 30, 66);
    const priceTop = middle(before.height + 12 + price.height);
    layers.push({ input: before.input, left, top: priceTop }, { input: price.input, left, top: priceTop + before.height + 12 });
    const store = await storeText(offer, 34, right(0) - left - price.width - 32);
    if (discounted) {
      const label = await text(`${offer.discountPct}% OFF`, 38, NAVY, "ExtraBold");
      const tag: Box = { left: right(label.width + 40), top: top + 28, width: label.width + 40, height: 60 };
      shapes += rect(tag, 18, `fill="${ORANGE}"`);
      layers.push({ input: label.input, left: tag.left + 20, top: tag.top + Math.round((tag.height - label.height) / 2) });
      layers.push({ input: store.input, left: right(store.width), top: top + 102 });
    } else {
      layers.push({ input: store.input, left: right(store.width), top: middle(store.height) });
    }
  } else {
    const slogan = await text(SLOGAN, 34, CYAN, "SemiBold");
    layers.push({ input: slogan.input, left: right(slogan.width), top: middle(slogan.height) });
  }
  const canvas = `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${top + STRIP}"><rect width="100%" height="100%" fill="${NAVY}"/>${shapes}</svg>`;
  return new Uint8Array(await sharp(Buffer.from(canvas)).composite(layers).jpeg({ quality: 90 }).toBuffer());
}
