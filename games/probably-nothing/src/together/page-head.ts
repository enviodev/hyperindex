import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Plugin } from "vite";

const TITLE = "Probably Nothing";
const DESCRIPTION = "A toy railway through things that people really did. Bring a lamp. Free, with no coins and no sign-in.";
const PICTURE = "cover.jpg";

/**
 * What a link to the game looks like in a chat or a search result. Those who draw it need whole addresses:
 * set `VITE_PLAY_URL` to where the game will be, such as https://envio.dev/play/, when you build.
 */
export function pageHead(address = process.env["VITE_PLAY_URL"]): Plugin {
  const base = address?.replace(/\/?$/, "/");
  return {
    name: "page-head",
    apply: "build",
    // Its name doesn't change from one build to the next: others keep the address for years.
    generateBundle() {
      this.emitFile({ type: "asset", fileName: PICTURE, source: readFileSync(join(import.meta.dirname, PICTURE)) });
    },
    transformIndexHtml: () => {
      const named = { description: DESCRIPTION, "twitter:card": "summary_large_image" };
      const properties = {
        "og:type": "website",
        "og:title": TITLE,
        "og:description": DESCRIPTION,
        "og:image": `${base ?? "./"}${PICTURE}`,
        "og:image:width": "1200",
        "og:image:height": "630",
        "og:image:alt": "A crayon drawing: a duck in a toy wagon shines a lamp into a tunnel, at a wooden block on a shelf.",
        ...(base && { "og:url": base }),
      };
      return [
        ...Object.entries(named).map(([name, content]) => ({ tag: "meta", attrs: { name, content }, injectTo: "head" as const })),
        ...Object.entries(properties).map(([property, content]) => ({ tag: "meta", attrs: { property, content }, injectTo: "head" as const })),
        ...(base ? [{ tag: "link", attrs: { rel: "canonical", href: base }, injectTo: "head" as const }] : []),
      ];
    },
  };
}
