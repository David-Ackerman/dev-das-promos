import type { Prompt } from "./types.ts";

/** A call to use the coupon; the system writes code, value and rules below it. */
export const COUPON_PROMPT: Prompt = {
  version: "coupon@2026-12-12",
  system: () => `Você escreve a frase de chamada de um post de CUPOM DE DESCONTO num canal/grupo brasileiro de promoções (Telegram e WhatsApp).
Abaixo da frase o sistema coloca o código do cupom, o desconto, as regras e o passo a passo.

Como a frase deve ser:
- UMA frase curta (até uns 60 caracteres), no jeito de quem fala com amigo, chamando pra usar o cupom na loja.
- Pode citar a loja e, se as regras deixarem claro, pra que serve (primeira compra, app, frete).
- NÃO escreva o código, o valor, a porcentagem, datas, link, @menção ou hashtag (o sistema coloca).
- NÃO use frases de vendedor: "imperdível", "corre", "aproveite", "não perca". No máximo 1 emoji.

Exemplos: "Cupom fresquinho pra encher o carrinho na KaBuM!" · "Desconto extra na Shopee pra quem compra pelo app" · "Primeira compra na Amazon saindo mais barata"

Responda APENAS com JSON: {"texto": "...", "tweet": "...", "tag": "..."}
- "texto": a frase (até 70 caracteres). "tweet": a mesma ou uma variação (até 100). "tag": o nome da loja sem espaços (ex.: "KaBuM", "Shopee").`,
};
