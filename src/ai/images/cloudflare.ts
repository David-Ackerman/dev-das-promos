import type { UploadedImage } from "../../telegram.ts";
import { fromBase64 } from "../base64.ts";

/** Cloudflare Workers AI, FLUX.2: the reference photo goes in as multipart (under 512x512). */
export async function generate(cf: { accountId: string; token: string }, model: string, photo: UploadedImage, prompt: string): Promise<UploadedImage> {
  const form = new FormData();
  form.append("prompt", prompt);
  form.append("input_image_0", new Blob([photo.bytes as Uint8Array<ArrayBuffer>], { type: photo.mime }), "product.jpg");
  form.append("width", "1024");
  form.append("height", "1024");
  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${cf.accountId}/ai/run/${model}`, {
    method: "POST",
    headers: { authorization: `Bearer ${cf.token}` },
    body: form,
    signal: AbortSignal.timeout(120_000),
  });
  const body = (await res.json().catch(() => ({}))) as { result?: { image?: string }; image?: string; errors?: { message?: string }[] };
  const data = body.result?.image ?? body.image;
  if (!res.ok || !data) throw new Error(`HTTP ${res.status} ${body.errors?.[0]?.message ?? "no image"}`.trim());
  const bytes = fromBase64(data);
  return { bytes, mime: bytes[0] === 0x89 ? "image/png" : "image/jpeg" };
}
