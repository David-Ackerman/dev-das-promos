// Finds the product in a white-background store photo with a small AI model
// (BiRefNet lite, MIT) that runs inside the GitHub job: no API, no key, no cost.
// Needs a native library and ~6 GB of memory, so nothing reachable from the
// Worker may import this file.
//
// The weights (224 MB) are downloaded on first use to .cache/models, which the
// workflows keep between runs. Colour alone can't do this job: the white parts
// of a product are the same colour as the studio around it.
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { freemem } from "node:os";
import sharp from "sharp";

/** How much of each pixel is product (0 to 255), for a raw RGB photo on white. Throws when it can't tell. */
export type Segment = (rgb: Buffer, width: number, height: number) => Promise<Uint8Array>;

/** Pinned: the file is only used when its hash matches. A new model needs a new FILE name. */
const FILE = "birefnet-lite-de15b22b.onnx";
const SOURCE = "https://huggingface.co/onnx-community/BiRefNet_lite-ONNX/resolve/de15b22ba131738a16dff04aab8bdf8dc32e3ac1/onnx/model.onnx";
const SHA256 = "5600024376f572a557870a5eb0afb1e5961636bef4e1e22132025467d0f03333";
const CACHE = new URL("../../.cache/models/", import.meta.url);

/** Running out of memory kills the whole job, so don't start without room. */
const NEEDS_BYTES = 7e9;

const SIDE = 1024;
/** White space kept around the product: one that touches the frame is taken for background. */
const PAD = 0.12;
/** Darkens light greys a lot and pure white not at all, so a white product stands out from its background. */
const GAMMA = 4;
const MEAN = [0.485, 0.456, 0.406];
const STD = [0.229, 0.224, 0.225];

const hashOf = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

async function weights(): Promise<Uint8Array> {
  const path = new URL(FILE, CACHE);
  const saved = await readFile(path).catch(() => undefined);
  if (saved && hashOf(saved) === SHA256) return saved;
  const res = await fetch(SOURCE, { signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw new Error(`cut-out model download: HTTP ${res.status}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (hashOf(bytes) !== SHA256) throw new Error("cut-out model download: wrong hash");
  await mkdir(CACHE, { recursive: true });
  // Renamed into place, so a job stopped halfway never leaves half a model behind.
  const part = new URL(`${FILE}.${process.pid}.part`, CACHE);
  await writeFile(part, bytes);
  await rename(part, path);
  return bytes;
}

async function load() {
  const ort = await import("onnxruntime-node");
  // Without the arena the memory goes back after each photo instead of staying taken.
  const session = await ort.InferenceSession.create(await weights(), { enableCpuMemArena: false, enableMemPattern: false });
  return { ort, session };
}
/** Loaded once per job. A failure is kept too: the other photos don't wait for the same download again. */
let model: ReturnType<typeof load> | undefined;

/** The area that isn't pure background, so a small product fills the model's view. */
function contentBox(rgb: Buffer, width: number, height: number) {
  let [left, top, right, bottom] = [width, height, -1, -1];
  for (let p = 0; p < width * height; p++) {
    if (Math.min(rgb[p * 3]!, rgb[p * 3 + 1]!, rgb[p * 3 + 2]!) >= 245) continue;
    const x = p % width;
    const y = (p - x) / width;
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  return right < 0 ? { left: 0, top: 0, width, height } : { left, top, width: right - left + 1, height: bottom - top + 1 };
}

export const segment: Segment = async (rgb, width, height) => {
  if (freemem() < NEEDS_BYTES) throw new Error(`cut-out model needs ${NEEDS_BYTES / 1e9} GB of free memory, there are ${(freemem() / 1e9).toFixed(1)}`);
  const { ort, session } = await (model ??= load());

  const box = contentBox(rgb, width, height);
  const scale = (SIDE * (1 - 2 * PAD)) / Math.max(box.width, box.height);
  const w = Math.max(1, Math.round(box.width * scale));
  const h = Math.max(1, Math.round(box.height * scale));
  const left = Math.floor((SIDE - w) / 2);
  const top = Math.floor((SIDE - h) / 2);
  const small = await sharp(rgb, { raw: { width, height, channels: 3 } }).extract(box).resize(w, h, { fit: "fill" }).raw().toBuffer();

  const plane = SIDE * SIDE;
  const input = new Float32Array(3 * plane);
  for (let c = 0; c < 3; c++) {
    input.fill((1 - MEAN[c]!) / STD[c]!, c * plane, (c + 1) * plane); // white
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        input[c * plane + (top + y) * SIDE + left + x] = ((small[(y * w + x) * 3 + c]! / 255) ** GAMMA - MEAN[c]!) / STD[c]!;
      }
    }
  }
  const result = await session.run({ [session.inputNames[0]!]: new ort.Tensor("float32", input, [1, 3, SIDE, SIDE]) });
  const scores = result[session.outputNames.at(-1)!]!.data as Float32Array;

  const mask = Buffer.alloc(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) mask[y * w + x] = Math.round(255 / (1 + Math.exp(-scores[(top + y) * SIDE + left + x]!)));
  }
  const full = await sharp(mask, { raw: { width: w, height: h, channels: 1 } }).resize(box.width, box.height, { fit: "fill" }).toColourspace("b-w").raw().toBuffer();
  const out = new Uint8Array(width * height);
  for (let y = 0; y < box.height; y++) out.set(full.subarray(y * box.width, (y + 1) * box.width), (box.top + y) * width + box.left);
  return out;
};
