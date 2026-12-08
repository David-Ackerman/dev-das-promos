// Pixel work on product photos, for the GitHub Actions jobs only: `sharp` is a
// native library, so nothing reachable from the Worker may import this file.
// images.ts takes it as `ImageTools`.
//
// brand() is the free fallback that always works: the REAL product, cut out of
// its white background, on the channel's colours. No AI, no text, nothing
// redrawn. When the cut-out looks risky (a white product would lose pieces),
// the whole photo goes on a rounded card instead.
import sharp from "sharp";
import type { ImageTools } from "../images.ts";
import type { UploadedImage } from "../telegram.ts";

const SIZE = 1080;
/** A pixel this light and this grey counts as studio background. */
const WHITE_MIN = 236;
const WHITE_SPREAD = 14;

const isWhite = (r: number, g: number, b: number) => Math.min(r, g, b) >= WHITE_MIN && Math.max(r, g, b) - Math.min(r, g, b) <= WHITE_SPREAD;

async function rgb(photo: UploadedImage, max: number): Promise<{ data: Buffer; width: number; height: number }> {
  const { data, info } = await sharp(photo.bytes)
    .rotate()
    .flatten({ background: "#ffffff" })
    .resize(max, max, { fit: "inside", withoutEnlargement: true })
    .toColourspace("srgb")
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

async function analyze(photo: UploadedImage): Promise<{ whiteBackground: boolean; blank: boolean }> {
  const { data, width, height } = await rgb(photo, 200);
  const ring = Math.max(2, Math.round(Math.min(width, height) * 0.03));
  let edge = 0;
  let edgeWhite = 0;
  let sum = 0;
  let squares = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3;
      const [r, g, b] = [data[i]!, data[i + 1]!, data[i + 2]!];
      const light = (r + g + b) / 3;
      sum += light;
      squares += light * light;
      if (x < ring || y < ring || x >= width - ring || y >= height - ring) {
        edge++;
        if (isWhite(r, g, b)) edgeWhite++;
      }
    }
  }
  const n = width * height;
  const spread = Math.sqrt(Math.max(0, squares / n - (sum / n) ** 2));
  return { whiteBackground: edgeWhite / edge >= 0.8, blank: spread < 5 };
}

/** Marks the white pixels connected to the border (the background, not white details inside). */
function floodBackground(data: Buffer, width: number, height: number): Uint8Array {
  const bg = new Uint8Array(width * height);
  const stack: number[] = [];
  const visit = (p: number) => {
    if (bg[p] || !isWhite(data[p * 3]!, data[p * 3 + 1]!, data[p * 3 + 2]!)) return;
    bg[p] = 1;
    stack.push(p);
  };
  for (let x = 0; x < width; x++) (visit(x), visit((height - 1) * width + x));
  for (let y = 0; y < height; y++) (visit(y * width), visit(y * width + width - 1));
  while (stack.length) {
    const p = stack.pop()!;
    const x = p % width;
    if (x > 0) visit(p - 1);
    if (x < width - 1) visit(p + 1);
    if (p >= width) visit(p - width);
    if (p < width * (height - 1)) visit(p + width);
  }
  return bg;
}

/** The product without its background, cropped to its edges; undefined when cutting it isn't safe. */
async function cutOut(photo: UploadedImage): Promise<Buffer | undefined> {
  const { data, width, height } = await rgb(photo, 1400);
  const bg = floodBackground(data, width, height);
  // One pixel in from the background is shaved off too, so no white halo is left.
  const solid = new Uint8Array(width * height);
  let count = 0;
  let [left, top, right, bottom] = [width, height, -1, -1];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = y * width + x;
      if (bg[p] || (x > 0 && bg[p - 1]) || (x < width - 1 && bg[p + 1]) || (y > 0 && bg[p - width]) || (y < height - 1 && bg[p + width])) continue;
      solid[p] = 1;
      count++;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
  }
  const share = count / (width * height);
  // Almost nothing removed (no white background) or almost everything (a white product).
  if (share > 0.85 || share < 0.04) return undefined;
  // A product full of holes means the flood ate into it.
  if (count / ((right - left + 1) * (bottom - top + 1)) < 0.3) return undefined;

  const rgba = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = y * width + x;
      rgba[p * 4] = data[p * 3]!;
      rgba[p * 4 + 1] = data[p * 3 + 1]!;
      rgba[p * 4 + 2] = data[p * 3 + 2]!;
      // 3x3 average of the mask: a soft edge instead of a jagged one.
      let near = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (x + dx >= 0 && x + dx < width && y + dy >= 0 && y + dy < height) near += solid[p + dy * width + dx]!;
        }
      }
      rgba[p * 4 + 3] = Math.round((near / 9) * 255);
    }
  }
  return sharp(rgba, { raw: { width, height, channels: 4 } })
    .extract({ left, top, width: right - left + 1, height: bottom - top + 1 })
    .png()
    .toBuffer();
}

/** The channel's backdrop: deep blue with a warm orange glow, plus the layer the product sits on. */
function backdrop(extra: string): Buffer {
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#16306b"/><stop offset="1" stop-color="#07102a"/>
    </linearGradient>
    <radialGradient id="glow" cx="0.5" cy="0.45" r="0.55">
      <stop offset="0" stop-color="#ffb27a" stop-opacity="0.85"/><stop offset="0.55" stop-color="#e8590c" stop-opacity="0.35"/><stop offset="1" stop-color="#e8590c" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="floor" cx="0.5" cy="0.5" r="0.5">
      <stop offset="0" stop-color="#000" stop-opacity="0.55"/><stop offset="1" stop-color="#000" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="${SIZE}" height="${SIZE}" fill="url(#bg)"/>
  <rect width="${SIZE}" height="${SIZE}" fill="url(#glow)"/>
  ${extra}
</svg>`);
}

async function brand(photo: UploadedImage): Promise<UploadedImage> {
  const product = await cutOut(photo);
  let out: Buffer;
  if (product) {
    const { data, info } = await sharp(product).resize(900, 860, { fit: "inside" }).toBuffer({ resolveWithObject: true });
    const left = Math.round((SIZE - info.width) / 2);
    const top = Math.round((SIZE - info.height) / 2);
    const floor = `<ellipse cx="${SIZE / 2}" cy="${top + info.height}" rx="${Math.round(info.width * 0.55)}" ry="34" fill="url(#floor)"/>`;
    out = await sharp(backdrop(floor)).composite([{ input: data, left, top }]).jpeg({ quality: 90 }).toBuffer();
  } else {
    const inner = await sharp(photo.bytes).rotate().flatten({ background: "#ffffff" }).resize(840, 840, { fit: "contain", background: "#ffffff" }).png().toBuffer();
    const card = `<rect x="84" y="84" width="912" height="912" rx="48" fill="#ffffff"/>`;
    out = await sharp(backdrop(card)).composite([{ input: inner, left: 120, top: 120 }]).jpeg({ quality: 90 }).toBuffer();
  }
  return { bytes: new Uint8Array(out), mime: "image/jpeg" };
}

/** Smaller than `max` pixels on each side (FLUX.2 wants reference images under 512). */
async function shrink(photo: UploadedImage, max: number): Promise<UploadedImage> {
  const out = await sharp(photo.bytes).rotate().flatten({ background: "#ffffff" }).resize(max, max, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 92 }).toBuffer();
  return { bytes: new Uint8Array(out), mime: "image/jpeg" };
}

export const imageTools: ImageTools = { analyze, brand, shrink };
