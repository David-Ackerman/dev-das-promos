// What a post gives to an Instagram picture or a short video: the product to show and the texts.
import sharp from "sharp";
import type { Config } from "../config.ts";
import { AI_SCENE_NOTE, downloadPhoto } from "../images.ts";
import { adminPhotoUrl } from "../preview.ts";
import type { PostRow } from "../types.ts";
import type { SocialText } from "../video.ts";
import { subjectOf } from "./image-tools.ts";
import type { SocialSpec, Subject } from "./social-art.ts";

/** The AI scene alone: our strip (logo, slogan) is under it, and the scene is square. */
export async function sceneOnly(picture: Uint8Array): Promise<Buffer> {
  const { data, info } = await sharp(picture).rotate().png().toBuffer({ resolveWithObject: true });
  if (info.height <= info.width) return data;
  return sharp(data).extract({ left: 0, top: 0, width: info.width, height: info.width }).png().toBuffer();
}

/** The admin's photo, else the AI scene, else the store's photo: never a finished picture with its own price and logo. */
export async function subjectFor(cfg: Config, post: PostRow): Promise<Subject> {
  if (post.image_source === "generated" && post.image_note?.startsWith(AI_SCENE_NOTE)) {
    const scene = await downloadPhoto(`${cfg.publicBaseUrl}/img/${post.id}-plain.jpg`);
    if (scene) return { image: await sceneOnly(scene.bytes), look: "scene" };
  }
  const url = post.has_admin_photo ? adminPhotoUrl(cfg, post.id) : post.store_image_url;
  const photo = url ? await downloadPhoto(url) : undefined;
  if (!photo) throw new Error(`o post #${post.id} não tem uma foto que dê para usar`);
  return subjectOf(photo);
}

export function specOf(post: PostRow): SocialSpec {
  return {
    hook: post.caption,
    title: post.short_title || post.title,
    offer: { marketplace: post.marketplace, priceCents: post.price_cents, originalPriceCents: post.original_price_cents, discountPct: post.discount_pct },
  };
}

export function textOf(post: PostRow): SocialText {
  return { hook: post.caption, title: post.short_title || post.title, marketplace: post.marketplace, priceCents: post.price_cents, discountPct: post.discount_pct };
}
