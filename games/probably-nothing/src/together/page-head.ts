import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Plugin } from "vite";
import { frontOf, UPRIGHT, WIDE, wideOf } from "../cards/front.ts";
import { altOf, LINK_IDS, LINKS, type LinkId } from "../cards/words.ts";
import { WARES } from "../ride/street-shops.ts";
import { FOUND } from "../toys/masks.ts";

const NAME = "Probably Nothing";
const PUBLIC = join(import.meta.dirname, "../../public");

interface Page {
  id: LinkId;
  /** The file, and the front page aside also the end of the address. */
  path: string;
}
/** Everything that has a link. A toy that is off has none. */
export const PAGES: readonly Page[] = LINK_IDS.filter((id) => [...FOUND, ...WARES].find((plaything) => plaything.id === id)?.isOn !== false).map((id) => ({ id, path: id === "front" ? "" : id }));

/** With a part of what is in the file, for chats keep a picture by its address, for weeks. */
function pictureOf(id: LinkId): string {
  const file = join(PUBLIC, wideOf(id));
  if (!existsSync(file)) throw new Error(`The link to "${id}" has no picture: ${wideOf(id)} isn't in public/. Run pnpm draw:cards ${id}, and build again.`);
  return `${wideOf(id)}?v=${createHash("sha256").update(readFileSync(file)).digest("hex").slice(0, 8)}`;
}

const escaped = (text: string) => text.replace(/[&<>"]/g, (character) => `&#${character.charCodeAt(0)};`);

/** Discord and others read the HTML and run no scripts, so what they show has to be in it. */
export function withHead(html: string, { id, path }: Page, address: string | null): string {
  const { title, description } = LINKS[id];
  // Many hosts send an address with a slash at its end on to the one without.
  const url = address && `${address}${path}`.replace(/\/$/, "");
  const named = { description, "twitter:card": "summary_large_image", "twitter:image:alt": altOf(id) };
  const properties = {
    "og:type": "website",
    "og:site_name": NAME,
    "og:title": title,
    "og:description": description,
    // Whoever draws the preview needs the whole address.
    "og:image": `${address ?? "./"}${pictureOf(id)}`,
    "og:image:type": "image/jpeg",
    "og:image:width": String(WIDE.width),
    "og:image:height": String(WIDE.height),
    "og:image:alt": altOf(id),
    ...(url && { "og:url": url }),
  };
  const tags = [
    ...Object.entries(named).map(([name, content]) => `<meta name="${name}" content="${escaped(content)}">`),
    ...Object.entries(properties).map(([property, content]) => `<meta property="${property}" content="${escaped(content)}">`),
    ...(url ? [`<link rel="canonical" href="${escaped(url)}">`] : []),
  ];
  return html.replace(/<title>[^<]*<\/title>/, () => `<title>${escaped(`${title} | ${NAME}`)}</title>\n${tags.join("\n")}`);
}

/** The card itself, for whoever opens the link: it is there before any script is, and `front-door.ts` lays the one that moves in its place. The sizes are those of `card.css`. */
export function withCard(html: string, id: LinkId): string {
  const style = `#card-before-scripts { position: fixed; inset: 0; z-index: 3; display: grid; place-items: center; padding-bottom: 264px; background: ${LINKS[id].ground}; }
#card-before-scripts img { width: min(480px, 100vw - 40px, (100dvh - 268px) * .8); height: auto; border-radius: 3%; }
@media (min-aspect-ratio: 6 / 5) { #card-before-scripts { padding: 0 calc(clamp(20px, 4vw, 56px) + clamp(310px, 32vw, 380px)) 0 0; } #card-before-scripts img { width: min(480px, (100dvh - 28px) * .8, 100vw - 390px); } }`;
  return html.replace(/<body[^>]*>/, (body) => `${body}\n<div id="card-before-scripts"><style>${style}</style><img src="${frontOf(id)}" width="${UPRIGHT.width}" height="${UPRIGHT.height}" alt="${escaped(altOf(id))}"></div>`);
}

function wholeAddress(address: string): string {
  if (!/^https?:\/\/[^/]/.test(address)) throw new Error(`VITE_PLAY_URL is "${address}". Give the whole address of the game, such as VITE_PLAY_URL=https://envio.dev/probably-nothing`);
  return address.replace(/[?#].*$/, "").replace(/\/*$/, "/");
}

/**
 * What a link to the game looks like in a chat or a search result, with a page for everything that has a link. Set `VITE_PLAY_URL`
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
        const front = bundle["index.html"];
        if (front?.type !== "asset") return this.error("The build has no index.html to make the pages of the cards from.");
        const html = String(front.source);
        const machine = bundle["machine.html"];
        if (machine?.type !== "asset") return this.error("The build has no machine.html. It is one of the pages in vite.config.ts.");
        for (const page of PAGES) {
          if (page.id === "front") front.source = withHead(html, page, address);
          // For a frame in a page of somebody else's, so it is a page of its own and not the game with another preview.
          else if (page.id === "machine") machine.source = withHead(String(machine.source), page, address);
          else this.emitFile({ type: "asset", fileName: `${page.path}.html`, source: withCard(withHead(html, page, address), page.id) });
        }
      },
    },
  };
}
