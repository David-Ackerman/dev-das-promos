import { errorMessage } from "../../util.ts";

/**
 * POST /internal/image?model=@cf/…: runs a Workers AI image model for the GitHub jobs, through the
 * Worker's own AI binding (wrangler.toml). A binding needs no API token, so there's none to expire
 * or to give the wrong permission (that kept every AI picture failing with HTTP 401).
 * The multipart form goes through as it came. Worker-safe; the jobs only use `imageRouteKey`.
 */
export interface AiBinding {
  run(model: string, input: { multipart: { body: ReadableStream; contentType: string } }): Promise<unknown>;
}

/** Only these: the route must not become a way to run anything on the account. */
const MODELS = /^@cf\/black-forest-labs\/flux-2-[a-z0-9-]+$/;
const MAX_BYTES = 2 * 1024 * 1024;

const encoder = new TextEncoder();

/** What the jobs send as a bearer token: made from the webhook secret, which both sides already have. */
export async function imageRouteKey(secret: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const bytes = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode("internal-image-route")));
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

const failed = (status: number, message: string) => Response.json({ errors: [{ message }] }, { status, headers: { "cache-control": "no-store" } });

export async function handleImageRoute(secret: string, ai: AiBinding | undefined, request: Request, url: URL): Promise<Response> {
  const given = request.headers.get("authorization") ?? "";
  if (!secret || !sameText(given, `Bearer ${await imageRouteKey(secret)}`)) return new Response("Not found", { status: 404 });
  const model = url.searchParams.get("model") ?? "";
  const contentType = request.headers.get("content-type") ?? "";
  if (!MODELS.test(model)) return failed(400, "model not allowed");
  if (!request.body || !contentType.startsWith("multipart/form-data")) return failed(400, "expected a multipart form");
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BYTES) return failed(413, "photo too big");
  if (!ai) return failed(503, "the Worker has no AI binding");
  try {
    const out = await ai.run(model, { multipart: { body: request.body, contentType } });
    return out instanceof Response ? out : Response.json(out, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    console.error("image model failed", errorMessage(error));
    return failed(502, errorMessage(error));
  }
}
