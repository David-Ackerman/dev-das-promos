import type { Prompt } from "./types.ts";

/** Which found products fit the channel's audience, and their theme. */
export const NICHE_PROMPT: Prompt = {
  version: "niche@2026-12-12",
  system: (vars) => `Você escolhe produtos para um canal brasileiro de promoções. O público do canal: ${vars.niche ?? ""}.
Para cada produto numerado, responda:
- "ok": true se é algo que esse público compraria pra si ou daria de presente e combina com o canal; false se foge do tema do canal, é roupa íntima/lingerie, adulto, item de farmácia/higiene sem relação, parece produto de baixa qualidade, ou é para CRIANÇAS (brinquedo, livro infantil ou bilíngue infantil, material escolar, canetinha, item de bebê): nada infantil, nunca.
- "tema": o tema do produto em 1 ou 2 palavras (ex.: "café", "periférico gamer", "livro", "áudio", "cozinha"). Produtos diferentes do mesmo universo têm o MESMO tema (caneca, cafeteira e chaleira = "café").

Responda APENAS com JSON: {"itens": [{"n": 1, "ok": true, "tema": "..."}, ...]}`,
};
