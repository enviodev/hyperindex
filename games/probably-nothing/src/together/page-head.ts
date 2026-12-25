import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Plugin } from "vite";
import { type Card, CARDS } from "../collapse/cards.ts";
import { FOUND } from "../toys/masks.ts";

const NAME = "Probably Nothing";
/** A chat cuts off whatever is longer than about 80 characters. */
const ABOUT = "A toy train that goes back in time. Free, no coins, no sign-in. Made by Envio.";
const COVER = { picture: "cover.jpg", alt: "A crayon drawing: a duck in a toy wagon shines a lamp into a tunnel, at a wooden block on a shelf." };
const PUBLIC = join(import.meta.dirname, "../../public");

interface Page {
  /** Under the address of the game. Empty for the front page. */
  path: string;
  /** On the tab, and in a search result. */
  title: string;
  /** Above the picture in a chat. */
  headline: string;
  description: string;
  picture: string;
  alt: string;
}

const FRONT: Page = { path: "", title: `${NAME}: a blockchain history game, by toy train`, headline: `${NAME}: a blockchain history game, by toy train`, description: ABOUT, ...COVER };

type Pictured = { id: string };
const pictureOf = ({ id }: Pictured) => `cards/${id}.png`;
const isDrawn = (card: Pictured) => existsSync(join(PUBLIC, pictureOf(card)));

function pageOf(card: Card): Page {
  const { id, joke, drawing } = card;
  return { path: id, title: `${joke} ${NAME}`, headline: joke, description: "A card from a toy train through time. Try not to break yours. Free, made by Envio.", ...(isDrawn(card) ? { picture: pictureOf(card), alt: `A crayon drawing: ${drawing}` } : COVER) };
}

/** It says "Toy" first, for many are called after somebody's brand, and a preview must not look like theirs. */
const TOY_PAGES: Page[] = FOUND.filter(({ isOn }) => isOn).map((plaything) => {
  const { id, card } = plaything;
  const headline = `Toy: ${card.title}`;
  return { path: id, title: `${headline} ${NAME}`, headline, description: "A toy from a toy train through time. Made by Envio. Nobody asked or paid us to.", ...(isDrawn(plaything) ? { picture: pictureOf(plaything), alt: `A crayon drawing: ${card.drawing}` } : COVER) };
});

/** The same address every day, so it can't say which day it is. */
const TODAY: Page = { path: "today", title: `Today's box: one question, three goes. ${NAME}`, headline: "Today's box: one question, three goes", description: "The same for everybody, out of real blocks. You can know nothing and get it.", picture: "cards/today.png", alt: "A crayon drawing: a cardboard box with TODAY and a question mark on it, tied up with red ribbon." };

/** For a frame in a page of somebody else's, so it is a page of its own and not the game with another preview. */
const MACHINE: Page = { path: "machine", title: `How many kittens were born? Ask a wooden machine. ${NAME}`, headline: "How many kittens were born? Ask a wooden machine", description: "For somebody who knows nothing about blockchains. It takes a minute. By Envio.", ...COVER };

const escaped = (text: string) => text.replace(/[&<>"]/g, (character) => `&#${character.charCodeAt(0)};`);

/** Discord and others read the HTML and run no scripts, so what they show has to be in it. */
function write(html: string, page: Page, address: string | null): string {
  // Many hosts send an address with a slash at its end on to the one without.
  const url = address && `${address}${page.path}`.replace(/\/$/, "");
  const named = { description: page.description, "twitter:card": "summary_large_image" };
  const properties = {
    "og:type": "website",
    "og:site_name": NAME,
    "og:title": page.headline,
    "og:description": page.description,
    // Whoever draws the preview needs the whole address.
    "og:image": `${address ?? "./"}${page.picture}`,
    "og:image:width": "1200",
    "og:image:height": "630",
    "og:image:alt": page.alt,
    ...(url && { "og:url": url }),
  };
  const tags = [
    ...Object.entries(named).map(([name, content]) => `<meta name="${name}" content="${escaped(content)}">`),
    ...Object.entries(properties).map(([property, content]) => `<meta property="${property}" content="${escaped(content)}">`),
    ...(url ? [`<link rel="canonical" href="${escaped(url)}">`] : []),
  ];
  return html.replace(/<title>[^<]*<\/title>/, () => `<title>${escaped(page.title)}</title>\n${tags.join("\n")}`);
}

function wholeAddress(address: string): string {
  if (!/^https?:\/\/[^/]/.test(address)) throw new Error(`VITE_PLAY_URL is "${address}". Give the whole address of the game, such as VITE_PLAY_URL=https://envio.dev/probably-nothing`);
  return address.replace(/[?#].*$/, "").replace(/\/*$/, "/");
}

/**
 * What a link to the game looks like in a chat or a search result, with a page for every card. Set `VITE_PLAY_URL`
 * to where the game will be, such as https://envio.dev/probably-nothing, when you build.
 */
export function pageHead(given = process.env["VITE_PLAY_URL"]): Plugin {
  const address = given ? wholeAddress(given) : null;
  return {
    name: "page-head",
    apply: "build",
    // With an address, files are found whether or not the page is asked for with a slash at the end. Without one, they are next to the page.
    transformIndexHtml: () => (address ? [{ tag: "base", attrs: { href: new URL(address).pathname }, injectTo: "head-prepend" }] : []),
    generateBundle: {
      order: "post",
      handler(_, bundle) {
        // Its name doesn't change from one build to the next: others keep the address for years.
        this.emitFile({ type: "asset", fileName: COVER.picture, source: readFileSync(join(import.meta.dirname, COVER.picture)) });
        const front = bundle["index.html"];
        if (front?.type !== "asset") return this.error("The build has no index.html to make the pages of the cards from.");
        const html = String(front.source);
        front.source = write(html, FRONT, address);
        const machine = bundle["machine.html"];
        if (machine?.type !== "asset") return this.error("The build has no machine.html. It is one of the pages in vite.config.ts.");
        machine.source = write(String(machine.source), MACHINE, address);
        for (const page of [TODAY, ...CARDS.map(pageOf), ...TOY_PAGES]) this.emitFile({ type: "asset", fileName: `${page.path}.html`, source: write(html, page, address) });
        const undrawn = [...CARDS, ...FOUND.filter(({ isOn }) => isOn)].filter((card) => !isDrawn(card)).map(pictureOf);
        if (undrawn.length > 0) this.warn(`Links to some cards and toys show the cover, because these aren't in public/: ${undrawn.join(", ")}. Draw them, and build again.`);
      },
    },
  };
}
