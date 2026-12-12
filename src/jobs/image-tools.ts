// Pixel work on product photos, for the GitHub Actions jobs only: `sharp` is a
// native library, so nothing reachable from the Worker may import this file.
// images.ts takes it as `ImageTools`.
//
// brand() is the free fallback that always works: the REAL product, cut out of
// its white background (cutout.ts), in the channel's picture (brand-art.ts).
// The product is never redrawn. When the cut-out can't be made or looks wrong, the whole photo goes
// on a rounded white card instead: never a product with pieces missing.
import sharp from "sharp";
import type { Branded, ImageTools, Offer } from "../images.ts";
import type { UploadedImage } from "../telegram.ts";
import { errorMessage } from "../util.ts";
import { brandArt, sceneArt } from "./brand-art.ts";
import { type Segment, segment } from "./cutout.ts";

/** A pixel this light and this grey counts as studio background. */
const WHITE_MIN = 236;
const WHITE_SPREAD = 14;

/** A good mask is nearly all yes or no; one with more doubt than this has blurry holes. */
const MAX_UNSURE = 0.2;
/** Share of the clearly coloured or dark pixels the mask may leave out (deep shadows). */
const MAX_LOST = 0.05;
/** Grey area missing inside the product, compared to what was kept. Thin products (hooks, cables) reach 0.15 with a shadow behind them. */
const MAX_HOLES = 0.25;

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

/** How much of the photo's border is white (0 to 1), and whether the picture is empty. */
async function look(photo: UploadedImage): Promise<{ whiteEdge: number; blank: boolean }> {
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
  return { whiteEdge: edgeWhite / edge, blank: spread < 5 };
}

async function analyze(photo: UploadedImage): Promise<{ whiteBackground: boolean; blank: boolean }> {
  const { whiteEdge, blank } = await look(photo);
  return { whiteBackground: whiteEdge >= 0.8, blank };
}

/** A pixel no studio light or soft shadow on white could make: certainly product. */
const isProduct = (r: number, g: number, b: number) => Math.max(r, g, b) < 70 || Math.max(r, g, b) - Math.min(r, g, b) > 50;

/**
 * Pixels the mask left out that aren't white and have product to the left, to the right and
 * above: the front of a white bag, say. A shadow on the floor is outside or below the product.
 */
function holes(data: Buffer, mask: Uint8Array, width: number, height: number): number {
  const above = new Uint8Array(width);
  let count = 0;
  for (let y = 0; y < height; y++) {
    const row = mask.subarray(y * width, (y + 1) * width);
    const first = row.findIndex((a) => a >= 128);
    if (first < 0) continue;
    const last = row.findLastIndex((a) => a >= 128);
    for (let x = first; x <= last; x++) {
      const i = (y * width + x) * 3;
      if (row[x]! >= 128) above[x] = 1;
      else if (above[x] && Math.min(data[i]!, data[i + 1]!, data[i + 2]!) < 235) count++;
    }
  }
  return count;
}

/** The product without its background, cropped to its edges; undefined when the mask can't be trusted. */
async function cutOut(photo: UploadedImage, segment: Segment): Promise<Buffer | undefined> {
  const { data, width, height } = await rgb(photo, 1400);
  const mask = await segment(data, width, height);
  const rgba = Buffer.alloc(width * height * 4);
  let [left, top, right, bottom] = [width, height, -1, -1];
  let solid = 0;
  let unsure = 0;
  let certain = 0;
  let lost = 0;
  for (let p = 0; p < width * height; p++) {
    const alpha = mask[p]!;
    if (alpha >= 128) solid++;
    if (alpha > 50 && alpha < 205) unsure++;
    if (isProduct(data[p * 3]!, data[p * 3 + 1]!, data[p * 3 + 2]!)) {
      certain++;
      if (alpha < 128) lost++;
    }
    if (alpha < 8) continue;
    // An edge pixel is part product, part white: take the white out, so no halo is left.
    for (let c = 0; c < 3; c++) rgba[p * 4 + c] = Math.max(0, Math.round(255 - ((255 - data[p * 3 + c]!) * 255) / alpha));
    rgba[p * 4 + 3] = alpha;
    if (alpha < 128) continue;
    const x = p % width;
    const y = (p - x) / width;
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  if (solid < width * height * 0.01) return undefined;
  if (unsure > solid * MAX_UNSURE || lost > certain * MAX_LOST || holes(data, mask, width, height) > solid * MAX_HOLES) return undefined;
  return sharp(rgba, { raw: { width, height, channels: 4 } })
    .extract({ left, top, width: right - left + 1, height: bottom - top + 1 })
    .png()
    .toBuffer();
}

/** For the white card, which has its own margin: without the photo's. */
async function wholePhoto(photo: UploadedImage): Promise<Buffer> {
  const flat = await sharp(photo.bytes).rotate().flatten({ background: "#ffffff" }).png().toBuffer();
  return sharp(flat).trim({ background: "#ffffff", threshold: 3 }).png().toBuffer().catch(() => flat);
}

async function brand(photo: UploadedImage, segment: Segment, offer?: Offer): Promise<Branded> {
  let product: Buffer | undefined;
  // Only studio photos. Less white than analyze() asks for: a product that fills the frame covers most of the border.
  if ((await look(photo)).whiteEdge >= 0.25) {
    product = await cutOut(photo, segment).catch((error) => {
      console.log(`cut-out failed, using the white card: ${errorMessage(error)}`);
      return undefined;
    });
  }
  const source = product ?? (await wholePhoto(photo));
  return bothVersions((o) => brandArt(source, Boolean(product), o), offer);
}

async function bothVersions(art: (offer?: Offer) => Promise<Uint8Array>, offer?: Offer): Promise<Branded> {
  const draw = async (o?: Offer): Promise<UploadedImage> => ({ bytes: await art(o), mime: "image/jpeg" });
  return offer ? { image: await draw(offer), plain: await draw() } : { image: await draw() };
}

const frame = (scene: UploadedImage, offer?: Offer) => bothVersions((o) => sceneArt(scene.bytes, o), offer);

/** Smaller than `max` pixels on each side (FLUX.2 wants reference images under 512). */
async function shrink(photo: UploadedImage, max: number): Promise<UploadedImage> {
  const out = await sharp(photo.bytes).rotate().flatten({ background: "#ffffff" }).resize(max, max, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 92 }).toBuffer();
  return { bytes: new Uint8Array(out), mime: "image/jpeg" };
}

/** `segment` is replaced in tests: the real one downloads a model. */
export const createImageTools = (find: Segment = segment): ImageTools => ({ analyze, brand: (photo, offer) => brand(photo, find, offer), frame, shrink });

export const imageTools: ImageTools = createImageTools();
