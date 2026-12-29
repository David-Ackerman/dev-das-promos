import { normalizeWords } from "./util.ts";

/**
 * Category pages (/categoria/:slug): a few niche shelves people search for
 * ("ofertas de SSD", "monitor gamer barato"), each deal in at most one of them.
 * Mapped from the product title by whole-word rules, no AI and no column: the
 * same function answers for the category page, the deal page's breadcrumb and
 * the sitemap. Worker-safe.
 *
 * Which category wins: the one whose word shows up first in the title (titles
 * start with what the product is: "Notebook Asus Ryzen 5 SSD 512GB" is a
 * notebook, "Fone com microfone" is audio). At the same spot the longer phrase
 * wins ("suporte para monitor" over "monitor"), then the order below.
 */
export interface Category {
  slug: string;
  /** Short label for links: "SSD e armazenamento". */
  name: string;
  /** In front of the name in poll options. */
  emoji: string;
  /** The page's title and h1: "Ofertas de SSD e armazenamento". */
  title: string;
  /** Meta description and intro, written by hand (never by the AI). */
  intro: string;
  /** Whole words/phrases, accents and case ignored. */
  words: string[];
  /** Never this category when the title has any of these. */
  unless?: string[];
}

const VIDEOGAMES = ["nintendo switch", "switch oled", "switch lite", "switch 2", "ps4", "ps5", "playstation", "xbox"];

export const CATEGORIES: Category[] = [
  {
    slug: "ssd",
    emoji: "💾",
    name: "SSD e armazenamento",
    title: "Ofertas de SSD e armazenamento",
    intro: "SSD NVMe e SATA, HD externo, pendrive e cartão de memória em promoção, com o preço conferido no histórico antes de postar.",
    words: ["ssd", "nvme", "m 2", "hd externo", "hd interno", "hd sata", "hdd", "pendrive", "pen drive", "cartao de memoria", "cartao micro sd", "micro sd", "microsd", "cartao sd"],
  },
  {
    slug: "perifericos",
    emoji: "🖱️",
    name: "Periféricos",
    title: "Ofertas de teclado, mouse e periféricos",
    intro: "Teclado mecânico, mouse, mousepad, webcam e microfone em promoção, com o preço conferido no histórico antes de postar.",
    words: ["teclado", "teclado mecanico", "mouse", "mouse gamer", "mousepad", "mouse pad", "webcam", "microfone", "mesa digitalizadora", "keycaps", "switches"],
  },
  {
    slug: "monitores",
    emoji: "🖥️",
    name: "Monitores",
    title: "Ofertas de monitor",
    intro: "Monitor gamer, ultrawide e para trabalho em promoção, com o preço conferido no histórico antes de postar.",
    words: ["monitor", "monitor gamer", "monitores", "ultrawide"],
  },
  {
    slug: "games",
    emoji: "🎮",
    name: "Games",
    title: "Ofertas de games e consoles",
    intro: "Jogos e consoles de PS5, Xbox e Nintendo Switch, controles e acessórios em promoção, com o preço conferido no histórico antes de postar.",
    words: [...VIDEOGAMES, "console", "controle", "joystick", "gamepad", "dualsense", "dualshock", "steam deck", "jogo ps5", "jogo ps4", "jogo xbox", "game pass"],
    unless: ["controle remoto", "ar condicionado"],
  },
  {
    slug: "audio",
    emoji: "🎧",
    name: "Áudio",
    title: "Ofertas de fone, headset e caixa de som",
    intro: "Fone de ouvido, headset e caixa de som de marcas conhecidas em promoção, com o preço conferido no histórico antes de postar.",
    words: [
      "fone", "fones", "fone de ouvido", "headset", "headphone", "headphones", "earbuds", "earbud", "airpods", "galaxy buds", "tws",
      "caixa de som", "caixa som", "speaker", "soundbar", "boombox", "partybox", "amplificador",
    ],
  },
  {
    slug: "setup",
    emoji: "🪑",
    name: "Setup e mesa",
    title: "Ofertas para setup: cadeira, mesa e acessórios",
    intro: "Cadeira gamer e de escritório, mesa, suporte de monitor, iluminação e organização do setup em promoção, com o preço conferido no histórico antes de postar.",
    words: [
      "cadeira", "cadeira gamer", "cadeira de escritorio", "mesa", "mesa gamer", "escrivaninha", "suporte para monitor", "suporte de monitor",
      "suporte monitor", "braco articulado", "suporte para notebook", "fita led", "luminaria", "barra de luz", "hub usb", "dock station",
      "filtro de linha", "apoio de pulso", "apoio para os pes",
    ],
  },
  {
    slug: "hardware",
    emoji: "🔧",
    name: "Hardware de PC",
    title: "Ofertas de hardware: placa de vídeo, memória e mais",
    intro: "Placa de vídeo, processador, memória RAM, placa-mãe, fonte, gabinete e cooler em promoção, com o preço conferido no histórico antes de postar.",
    words: [
      "placa de video", "placa mae", "processador", "memoria ram", "memoria ddr4", "memoria ddr5", "ddr4", "ddr5", "fonte atx", "fonte gamer",
      "fonte de alimentacao", "gabinete", "gabinete gamer", "water cooler", "cooler", "air cooler", "pasta termica", "geforce", "radeon", "rtx",
    ],
  },
  {
    slug: "gadgets",
    emoji: "⌚",
    name: "Gadgets",
    title: "Ofertas de gadgets: smartwatch, notebook, tablet e mais",
    intro: "Notebook, tablet, smartwatch, power bank, carregador, Echo e roteador em promoção, com o preço conferido no histórico antes de postar.",
    words: [
      "notebook", "laptop", "macbook", "chromebook", "tablet", "ipad", "celular", "smartphone", "iphone", "smartwatch", "relogio inteligente",
      "smartband", "power bank", "powerbank", "carregador", "cabo usb", "cabo usb c", "echo dot", "echo show", "echo pop", "alexa", "roteador",
      "repetidor", "mesh", "fire tv", "chromecast", "kit chaves", "chave de precisao", "camera de seguranca", "lampada inteligente", "tomada inteligente",
    ],
  },
  {
    slug: "colecionaveis",
    emoji: "🧸",
    name: "Colecionáveis",
    title: "Ofertas de LEGO, Pokémon TCG e colecionáveis",
    intro: "LEGO, cartas Pokémon, Funko e action figures em promoção, com o preço conferido no histórico antes de postar.",
    words: ["lego", "funko", "action figure", "figura de acao", "pokemon", "tcg", "booster", "blister", "colecionavel", "miniatura", "hot wheels", "estatua"],
    unless: VIDEOGAMES,
  },
  {
    slug: "leitura",
    emoji: "📚",
    name: "Kindle e livros",
    title: "Ofertas de Kindle, livros e mangás",
    intro: "Kindle, livros de programação e fantasia, mangás e HQs em promoção, com o preço conferido no histórico antes de postar.",
    words: ["kindle", "livro", "livros", "manga", "mangas", "hq", "graphic novel", "box de livros", "e reader", "ereader"],
  },
  {
    slug: "casa",
    emoji: "🪴",
    name: "Casa e decoração",
    title: "Ofertas de casa e decoração",
    intro: "Decoração de sala, quadros, vasos, suportes para plantas, luminárias e organização da casa em promoção, com o preço conferido no histórico antes de postar.",
    words: [
      "decoracao", "decorativo", "decorativa", "quadro decorativo", "vaso", "vasos", "cachepot", "suporte para plantas", "suporte para planta",
      "suporte de planta", "suporte de plantas", "planta artificial", "jardineira", "tapete", "almofada", "cortina", "espelho", "abajur",
      "luminaria de chao", "prateleira", "estante", "painel para tv", "mesa de centro", "mesa lateral", "aparador", "sofa", "poltrona",
      "puff", "rack para sala", "rack para tv", "papel de parede", "relogio de parede", "difusor de aromas", "vela aromatica", "velas aromaticas", "manta para sofa",
    ],
  },
  {
    slug: "eletrodomesticos",
    emoji: "🧺",
    name: "Eletrodomésticos",
    title: "Ofertas de eletrodomésticos",
    intro: "Máquina de lavar, geladeira, fogão, air fryer, cafeteira, aspirador e outros eletrodomésticos em promoção, com o preço conferido no histórico antes de postar.",
    words: [
      "maquina de lavar", "lavadora", "lava e seca", "secadora", "lava loucas", "lava louca", "geladeira", "refrigerador", "freezer",
      "frigobar", "fogao", "cooktop", "forno", "micro ondas", "microondas", "air fryer", "airfryer", "fritadeira", "cafeteira",
      "liquidificador", "batedeira", "processador de alimentos", "aspirador", "robo aspirador", "aspirador robo", "ventilador",
      "ar condicionado", "climatizador", "umidificador", "purificador", "ferro de passar", "panela eletrica", "panela de pressao eletrica",
      "sanduicheira", "chaleira eletrica", "adega climatizada", "depurador", "coifa",
    ],
    // PC fans and car accessories aren't home appliances.
    unless: ["cooler", "gabinete", "rgb", "automotivo"],
  },
];

const BY_SLUG = new Map(CATEGORIES.map((c) => [c.slug, c]));

export function categoryBySlug(slug: string): Category | undefined {
  return BY_SLUG.get(slug);
}

/** "💾 SSD e armazenamento": a poll option (X allows 25 characters; every one fits). */
export function categoryLabel(c: Category): string {
  return `${c.emoji} ${c.name}`;
}

/** What to search for when a category should show up more (the groups' poll winner): its first word. */
export function categorySearchTerm(c: Category): string {
  return c.words[0]!;
}

export function categoryPath(c: Category): string {
  return `/categoria/${c.slug}`;
}

/** A word or phrase of a category, folded and split once. */
interface Phrase {
  tokens: string[];
  /** Folded length: at the same spot, the longer phrase wins. */
  len: number;
  /** Index in CATEGORIES: the tie-break after that. */
  order: number;
  /** An `unless` phrase: rules its category out instead of in. */
  veto: boolean;
}

/**
 * Every phrase of every category, by its first word. Built once: categoryOf runs for
 * each deal in the sitemap and the category pages, inside the Worker's CPU budget,
 * so a title costs one normalizeWords and a map lookup per word.
 */
const BY_FIRST_WORD = (() => {
  const index = new Map<string, Phrase[]>();
  CATEGORIES.forEach((c, order) => {
    const add = (raw: string, veto: boolean) => {
      const folded = normalizeWords(raw);
      if (!folded) return;
      const tokens = folded.split(" ");
      const list = index.get(tokens[0]!) ?? [];
      list.push({ tokens, len: folded.length, order, veto });
      index.set(tokens[0]!, list);
    };
    for (const w of c.words) add(w, false);
    for (const w of c.unless ?? []) add(w, true);
  });
  return index;
})();

/**
 * The same phrases for Postgres (repo.ts categorizes whole periods there), as JSON: each folded, with
 * a space at both ends so it only matches whole words.
 */
export const CATEGORY_PHRASES = JSON.stringify(
  [...BY_FIRST_WORD.values()].flat().map((p) => ({
    phrase: ` ${p.tokens.join(" ")} `,
    slug: CATEGORIES[p.order]!.slug,
    ord: p.order,
    veto: p.veto,
  })),
);

/** The one category a product title belongs to, or undefined. */
export function categoryOf(title: string): Category | undefined {
  // "Camiseta manga longa" is clothing, not a mangá.
  const tokens = normalizeWords(title).replace(/\bmanga (longa|curta)\b/g, " ").split(" ").filter(Boolean);
  const vetoed = new Set<number>();
  let best: { order: number; at: number; len: number } | undefined;
  for (let at = 0; at < tokens.length; at++) {
    for (const p of BY_FIRST_WORD.get(tokens[at]!) ?? []) {
      if (!p.tokens.every((t, k) => tokens[at + k] === t)) continue;
      if (p.veto) vetoed.add(p.order);
      else if (!best || at < best.at || (at === best.at && (p.len > best.len || (p.len === best.len && p.order < best.order)))) {
        best = { order: p.order, at, len: p.len };
      }
    }
  }
  // A vetoed category steps aside for the next best match, as if it had no words at all.
  if (best && vetoed.has(best.order)) {
    best = undefined;
    for (let at = 0; at < tokens.length && !best; at++) {
      for (const p of BY_FIRST_WORD.get(tokens[at]!) ?? []) {
        if (p.veto || vetoed.has(p.order) || !p.tokens.every((t, k) => tokens[at + k] === t)) continue;
        if (!best || p.len > best.len || (p.len === best.len && p.order < best.order)) best = { order: p.order, at, len: p.len };
      }
    }
  }
  return best ? CATEGORIES[best.order] : undefined;
}
