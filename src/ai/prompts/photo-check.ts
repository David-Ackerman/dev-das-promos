import type { Prompt } from "./types.ts";

/** What does the store photo look like, and where is the product used? */
export const PHOTO_CHECK_PROMPT: Prompt = {
  version: "photo-check@2026-12-12",
  system: () => `You review the product photo of an online deal before it is posted.
Answer ONLY with JSON: {"white_background": boolean, "too_much_text": boolean, "scene": string}
- "white_background": true if the product sits on a plain white / very light solid studio background (typical marketplace photo).
- "too_much_text": true if big text, banners, badges, prices, stickers or an infographic/collage cover a noticeable part of the image (a small brand logo on the product itself does not count).
- "scene": a short English description of the realistic place where this product is typically used, e.g. "modern kitchen countertop", "home office desk", "gamer desk setup with RGB lights", "living room sofa", "bathroom sink", "city street".`,
};
