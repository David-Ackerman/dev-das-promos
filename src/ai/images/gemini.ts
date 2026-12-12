import type { UploadedImage } from "../../telegram.ts";
import { truncate } from "../../util.ts";
import { fromBase64, toBase64 } from "../base64.ts";

interface InlineData {
  mimeType?: string;
  mime_type?: string;
  data?: string;
}

/** Google's Gemini API (generateContent with an image in and an image out). Needs GEMINI_API_KEY with billing. */
export async function generate(apiKey: string, model: string, photo: UploadedImage, prompt: string): Promise<UploadedImage> {
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: prompt }, { inline_data: { mime_type: photo.mime, data: toBase64(photo.bytes) } }] }],
      generationConfig: { responseModalities: ["IMAGE", "TEXT"], imageConfig: { aspectRatio: "1:1" } },
    }),
    signal: AbortSignal.timeout(120_000),
  });
  const body = (await res.json().catch(() => ({}))) as {
    candidates?: { content?: { parts?: { inlineData?: InlineData; inline_data?: InlineData; text?: string }[] }; finishReason?: string }[];
    promptFeedback?: { blockReason?: string };
    error?: { message?: string };
  };
  if (!res.ok) throw new Error(`HTTP ${res.status} ${body.error?.message ?? ""}`.trim());
  const parts = body.candidates?.[0]?.content?.parts ?? [];
  const data = parts.map((p) => p.inlineData ?? p.inline_data).find((d) => d?.data);
  if (!data?.data) {
    const why = body.promptFeedback?.blockReason ?? body.candidates?.[0]?.finishReason ?? parts.find((p) => p.text)?.text ?? "no image";
    throw new Error(`no image in reply (${truncate(String(why), 80)})`);
  }
  return { bytes: fromBase64(data.data), mime: data.mimeType ?? data.mime_type ?? "image/png" };
}
