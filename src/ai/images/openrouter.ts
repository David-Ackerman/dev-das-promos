import type { UploadedImage } from "../../telegram.ts";
import { fromBase64, toBase64 } from "../base64.ts";

/** OpenRouter image models (chat completions with modalities ["image","text"]). */
export async function generate(baseUrl: string, apiKey: string, model: string, photo: UploadedImage, prompt: string): Promise<UploadedImage> {
  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}`, "X-Title": "das-promos" },
    body: JSON.stringify({
      model,
      modalities: ["image", "text"],
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: prompt },
            { type: "image_url", image_url: { url: `data:${photo.mime};base64,${toBase64(photo.bytes)}` } },
          ],
        },
      ],
    }),
    signal: AbortSignal.timeout(120_000),
  });
  const body = (await res.json().catch(() => ({}))) as {
    choices?: { message?: { images?: { image_url?: { url?: string } }[] } }[];
    error?: { message?: string };
  };
  if (!res.ok) throw new Error(`HTTP ${res.status} ${body.error?.message ?? ""}`.trim());
  const url = body.choices?.[0]?.message?.images?.[0]?.image_url?.url ?? "";
  const m = url.match(/^data:([^;]+);base64,(.+)$/);
  if (!m) throw new Error("no image in reply");
  return { bytes: fromBase64(m[2] as string), mime: m[1] as string };
}
