import { errorMessage, sleep } from "../util.ts";

/**
 * Instagram API with Instagram Login (a professional account, permissions instagram_business_basic and
 * instagram_business_content_publish). Pictures are fetched by Instagram from a public URL, videos are
 * uploaded. Each post is a "container" that has to be ready before it's published.
 */
const VERSION = "v27.0";
const GRAPH = `https://graph.instagram.com/${VERSION}`;

/** Waits between checks of a container. An object, so tests don't have to wait. */
export const CONTAINER_POLL = { imageMs: 3_000, videoMs: 10_000, maxMs: 300_000 };

interface GraphError {
  error?: { message?: string; error_user_msg?: string; code?: number };
}

async function answer<T>(res: Response, what: string): Promise<T> {
  const body = (await res.json().catch(() => ({}))) as T & GraphError;
  if (!res.ok || body.error) throw new Error(`Instagram ${what}: ${body.error?.error_user_msg || body.error?.message || `HTTP ${res.status}`}`);
  return body;
}

// The token goes in the header, never in the address: addresses end up in logs.
const get = async <T>(token: string, path: string, what: string) =>
  answer<T>(await fetch(`${GRAPH}/${path}`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000) }), what);
const post = async <T>(token: string, path: string, body: Record<string, unknown>, what: string) =>
  answer<T>(
    await fetch(`${GRAPH}/${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    }),
    what,
  );

export interface InstagramAccount {
  id: string;
  username: string;
}

export async function instagramAccount(token: string): Promise<InstagramAccount> {
  type Me = { user_id?: string | number; username?: string };
  const body = await get<Me & { data?: Me[] }>(token, "me?fields=user_id,username", "conta");
  const me = body.data?.[0] ?? body;
  if (!me.user_id) throw new Error("Instagram conta: resposta sem user_id");
  return { id: String(me.user_id), username: me.username ?? "" };
}

/** Another 60 days for a long-lived token at least 24 hours old. */
export async function refreshInstagramToken(token: string): Promise<{ token: string; expiresInSeconds: number }> {
  // This endpoint only takes the token as a parameter.
  const query = new URLSearchParams({ grant_type: "ig_refresh_token", access_token: token });
  const res = await fetch(`https://graph.instagram.com/refresh_access_token?${query}`, { signal: AbortSignal.timeout(30_000) });
  const body = await answer<{ access_token?: string; expires_in?: number }>(res, "renovar acesso");
  if (!body.access_token) throw new Error("Instagram renovar acesso: resposta sem token");
  return { token: body.access_token, expiresInSeconds: body.expires_in ?? 0 };
}

async function ready(token: string, container: string, everyMs: number): Promise<void> {
  const deadline = Date.now() + CONTAINER_POLL.maxMs;
  for (;;) {
    const { status_code, status } = await get<{ status_code?: string; status?: string }>(token, `${container}?fields=status_code,status`, "processamento");
    if (status_code === "FINISHED") return;
    if (status_code === "ERROR" || status_code === "EXPIRED") throw new Error(`Instagram recusou a mídia: ${status ?? status_code}`);
    if (Date.now() + everyMs > deadline) throw new Error("Instagram demorou demais para processar a mídia");
    await sleep(everyMs);
  }
}

export type InstagramMedia =
  | { kind: "story"; imageUrl: string }
  | { kind: "feed"; imageUrl: string; caption: string; altText?: string }
  | { kind: "carousel"; imageUrls: string[]; caption: string }
  | { kind: "reel"; video: Uint8Array; caption: string; coverAtMs?: number };

/** Uploads and prepares the post; nothing is public until `publishContainer`. */
export async function prepareContainer(token: string, account: string, media: InstagramMedia): Promise<string> {
  const create = async (body: Record<string, unknown>) => (await post<{ id: string; uri?: string }>(token, `${account}/media`, body, "criar mídia"));
  if (media.kind === "reel") {
    const { id, uri } = await create({ media_type: "REELS", upload_type: "resumable", caption: media.caption, share_to_feed: true, thumb_offset: media.coverAtMs });
    const target = uri ?? `https://rupload.facebook.com/ig-api-upload/${VERSION}/${id}`;
    // The token is only ever sent to Meta's upload host.
    if (new URL(target).host !== "rupload.facebook.com") throw new Error("Instagram enviar vídeo: endereço inesperado");
    const res = await fetch(target, {
      method: "POST",
      headers: { authorization: `OAuth ${token}`, offset: "0", file_size: String(media.video.length) },
      body: media.video as Uint8Array<ArrayBuffer>,
      signal: AbortSignal.timeout(180_000),
    });
    await answer(res, "enviar vídeo");
    await ready(token, id, CONTAINER_POLL.videoMs);
    return id;
  }
  if (media.kind === "carousel") {
    const children: string[] = [];
    for (const image_url of media.imageUrls) {
      const { id } = await create({ image_url, is_carousel_item: true });
      await ready(token, id, CONTAINER_POLL.imageMs);
      children.push(id);
    }
    const { id } = await create({ media_type: "CAROUSEL", children: children.join(","), caption: media.caption });
    await ready(token, id, CONTAINER_POLL.imageMs);
    return id;
  }
  const { id } = await create(
    media.kind === "story" ? { media_type: "STORIES", image_url: media.imageUrl } : { image_url: media.imageUrl, caption: media.caption, alt_text: media.altText },
  );
  await ready(token, id, CONTAINER_POLL.imageMs);
  return id;
}

/** Makes it public. Never tried again by itself: a lost answer may still have been a post. */
export async function publishContainer(token: string, account: string, container: string): Promise<{ mediaId: string; permalink?: string }> {
  const { id } = await post<{ id: string }>(token, `${account}/media_publish`, { creation_id: container }, "publicar");
  const permalink = await get<{ permalink?: string }>(token, `${id}?fields=permalink`, "link").then(
    (m) => m.permalink,
    (e: unknown) => (console.warn(errorMessage(e)), undefined),
  );
  return { mediaId: id, permalink };
}
