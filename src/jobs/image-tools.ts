// Pixel work on product photos, for the GitHub Actions jobs only: `sharp` is a
// native library, so nothing reachable from the Worker may import this file.
// images.ts takes it as `ImageTools`.
//
// brand() is the free fallback that always works: the store's photo as it is, white background
// included, on a white card in the channel's picture (brand-art.ts). The background is never
// removed: that tore pieces off white products and off texts in the photo.
import sharp from "sharp";
import type { Branded, ImageTools, Offer } from "../images.ts";
import type { UploadedImage } from "../telegram.ts";
import { brandArt, sceneArt } from "./brand-art.ts";
import type { Subject } from "./social-art.ts";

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

/** Pure studio white, and how much of the photo it has to fill, joined to the border, to count as a background. */
const STUDIO_MIN = 250;
const STUDIO_SPREAD = 8;
/** Store photos cropped tight to the product have 0.03 to 0.6; real scenes and our own pictures have 0. */
const STUDIO_AREA = 0.02;

/** Share of the photo that is pure white and reachable from its border: white inside a product doesn't count. */
function studioArea(data: Buffer, width: number, height: number): number {
  const seen = new Uint8Array(width * height);
  const queue: number[] = [];
  const visit = (p: number) => {
    if (seen[p]) return;
    const [r, g, b] = [data[p * 3]!, data[p * 3 + 1]!, data[p * 3 + 2]!];
    if (Math.min(r, g, b) < STUDIO_MIN || Math.max(r, g, b) - Math.min(r, g, b) > STUDIO_SPREAD) return;
    seen[p] = 1;
    queue.push(p);
  };
  for (let x = 0; x < width; x++) {
    visit(x);
    visit((height - 1) * width + x);
  }
  for (let y = 0; y < height; y++) {
    visit(y * width);
    visit(y * width + width - 1);
  }
  let area = 0;
  while (queue.length) {
    const p = queue.pop()!;
    area++;
    const x = p % width;
    if (x > 0) visit(p - 1);
    if (x < width - 1) visit(p + 1);
    if (p >= width) visit(p - width);
    if (p < width * (height - 1)) visit(p + width);
  }
  return area / (width * height);
}

/** How much of the photo's border is white (0 to 1), how much studio white it has, and whether the picture is empty. */
async function look(photo: UploadedImage): Promise<{ whiteEdge: number; studio: number; blank: boolean }> {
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
  return { whiteEdge: edgeWhite / edge, studio: studioArea(data, width, height), blank: spread < 5 };
}

async function analyze(photo: UploadedImage): Promise<{ whiteBackground: boolean; whiteFrame: boolean; blank: boolean }> {
  const { whiteEdge, studio, blank } = await look(photo);
  const whiteFrame = whiteEdge >= 0.8;
  // Amazon crops its photos to the product, so most of the border isn't white: the area tells.
  return { whiteBackground: whiteFrame || studio >= STUDIO_AREA, whiteFrame, blank };
}

/** For the white card, which has its own margin: without the photo's. */
async function wholePhoto(photo: UploadedImage): Promise<Buffer> {
  const flat = await sharp(photo.bytes).rotate().flatten({ background: "#ffffff" }).png().toBuffer();
  return sharp(flat).trim({ background: "#ffffff", threshold: 3 }).png().toBuffer().catch(() => flat);
}

const brand = async (photo: UploadedImage, offer?: Offer): Promise<Branded> => {
  const image = await wholePhoto(photo);
  return bothVersions((o) => brandArt(image, o), offer);
};

/** The product for a picture of another shape (social-art.ts): on a white card, or a photo that is already a scene. */
export async function subjectOf(photo: UploadedImage): Promise<Subject> {
  if ((await analyze(photo)).whiteBackground) return { image: await wholePhoto(photo), look: "card" };
  return { image: await sharp(photo.bytes).rotate().png().toBuffer(), look: "scene" };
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

export const imageTools: ImageTools = { analyze, brand, frame, shrink };
