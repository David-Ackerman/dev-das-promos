import type { ImageConfig } from "../../config.ts";
import type { UploadedImage } from "../../telegram.ts";
import { errorMessage } from "../../util.ts";
import { fromBase64 } from "../base64.ts";
import { imageRouteKey } from "./route.ts";

async function ask(url: string, token: string, form: FormData): Promise<UploadedImage> {
  const res = await fetch(url, {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
    body: form,
    signal: AbortSignal.timeout(120_000),
  });
  const body = (await res.json().catch(() => ({}))) as { result?: { image?: string }; image?: string; errors?: { message?: string }[] };
  const data = body.result?.image ?? body.image;
  if (!res.ok || !data) throw new Error(`HTTP ${res.status} ${body.errors?.[0]?.message ?? "no image"}`.trim());
  const bytes = fromBase64(data);
  return { bytes, mime: bytes[0] === 0x89 ? "image/png" : "image/jpeg" };
}

/**
 * Cloudflare Workers AI, FLUX.2: the reference photo goes in as multipart (under 512x512).
 * Through our Worker first (route.ts), then Cloudflare's API with the account's token.
 */
export async function generate(cfg: Pick<ImageConfig, "worker" | "cloudflare">, model: string, photo: UploadedImage, prompt: string): Promise<UploadedImage> {
  const form = new FormData();
  form.append("prompt", prompt);
  form.append("input_image_0", new Blob([photo.bytes as Uint8Array<ArrayBuffer>], { type: photo.mime }), "product.jpg");
  form.append("width", "1024");
  form.append("height", "1024");
  const { worker, cloudflare } = cfg;
  const ways: [string, () => Promise<UploadedImage>][] = [];
  if (worker) ways.push(["Worker", async () => ask(`${worker.baseUrl}/internal/image?model=${encodeURIComponent(model)}`, await imageRouteKey(worker.secret), form)]);
  if (cloudflare) ways.push(["API", () => ask(`https://api.cloudflare.com/client/v4/accounts/${cloudflare.accountId}/ai/run/${model}`, cloudflare.token, form)]);
  if (!ways.length) throw new Error("TELEGRAM_WEBHOOK_SECRET (our Worker) or CLOUDFLARE_ACCOUNT_ID / CLOUDFLARE_AI_TOKEN are not set");
  const errors: string[] = [];
  for (const [name, way] of ways) {
    try {
      return await way();
    } catch (error) {
      errors.push(`${name}: ${errorMessage(error)}`);
    }
  }
  throw new Error(errors.join("; "));
}
