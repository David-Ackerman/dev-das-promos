/** For the image models: the same product, in the place it's used, with no text added. */
export function scenePrompt(title: string, scene: string): string {
  return [
    `Product: ${title}.`,
    "Create a photorealistic lifestyle product photo using the EXACT product from the attached image:",
    "keep its shape, colors, materials, logo and every detail identical; do not redesign, recolor or replace it.",
    `Place it naturally in this setting: ${scene || "the realistic place where this product is typically used"}.`,
    "The scene must fill the whole frame edge to edge (no white or plain studio background, no borders).",
    "The product is the clear hero: large, in focus, centered or on the rule of thirds, realistic scale.",
    "Soft natural light, shallow depth of field, high-end advertising look, square 1:1.",
    "Remove any text, banners, badges, prices, stickers or watermarks from the original photo.",
    "Do NOT add any text, letters, numbers, logos or people's faces.",
  ].join(" ");
}
