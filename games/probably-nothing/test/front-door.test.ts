// What somebody sees before the game: the pages of a build, and what they say to a chat that draws a preview.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "vite";
import { afterAll, describe, expect, it } from "vitest";
import { CARDS } from "../src/collapse/cards.ts";
import { pageHead } from "../src/together/page-head.ts";

const folder = mkdtempSync(join(tmpdir(), "front-door-"));
afterAll(() => rmSync(folder, { recursive: true }));
writeFileSync(join(folder, "index.html"), '<!DOCTYPE html>\n<html>\n<head>\n<title>x</title>\n</head>\n<body><script type="module" src="./main.js"></script></body>\n</html>\n');
writeFileSync(join(folder, "main.js"), "document.title;\n");

async function pages(address: string): Promise<Record<string, string>> {
  const { output } = (await build({ root: folder, base: "./", configFile: false, logLevel: "silent", plugins: [pageHead(address)], build: { write: false } })) as { output: { fileName: string; type: string; source?: unknown }[] };
  return Object.fromEntries(output.filter(({ fileName }) => fileName.endsWith(".html")).map(({ fileName, source }) => [fileName, String(source)]));
}
/** The names, and the parts that differ from page to page. */
const about = (html: string) => ({
  base: html.match(/<base href="([^"]*)">/)?.[1],
  title: html.match(/<title>(.*)<\/title>/)?.[1],
  canonical: html.match(/rel="canonical" href="([^"]*)"/)?.[1],
  url: html.match(/og:url" content="([^"]*)"/)?.[1],
  headline: html.match(/og:title" content="([^"]*)"/)?.[1],
  picture: html.match(/og:image" content="([^"]*)"/)?.[1]?.replace(/(cards\/[\w-]+\.png|cover\.jpg)$/, "(picture)"),
  baseComesFirst: !html.includes("<base") || html.indexOf("<base") < html.search(/ (src|href)="(?!\/play-blockchain\/")/),
});
const inHtml = (text: string) => text.replaceAll('"', "&#34;");

describe("the pages of a build", () => {
  it("are one for the front door, one for today's box and one for every card, and find their files with or without a slash at the end", async () => {
    const built = await pages("https://envio.dev/play-blockchain/");
    const front = "Probably Nothing: learn how a blockchain works, by toy train";
    const page = (address: string, title: string, headline: string) => ({ base: "/play-blockchain/", title, canonical: address, url: address, headline, picture: "https://envio.dev/play-blockchain/(picture)", baseComesFirst: true });
    expect(Object.fromEntries(Object.entries(built).map(([name, html]) => [name, about(html)]))).toEqual({
      "index.html": page("https://envio.dev/play-blockchain", front, front),
      "today.html": page("https://envio.dev/play-blockchain/today", "Today's box: one question, three goes. Probably Nothing", "Today's box: one question, three goes"),
      ...Object.fromEntries(CARDS.map(({ id, joke }) => [`${id}.html`, page(`https://envio.dev/play-blockchain/${id}`, inHtml(`${joke} Probably Nothing`), inHtml(joke))])),
    });
  });

  it("know nothing of where they are without an address, so that they work in any folder", async () => {
    const built = await pages("");
    expect(Object.values(built).map((html) => [html.includes("<base"), html.includes('src="./assets/'), /og:url|canonical|https?:/.test(html)])).toEqual(Array.from({ length: CARDS.length + 2 }, () => [false, true, false]));
  });

  it("aren't made for half an address", () => {
    expect(() => pageHead("envio.dev/play-blockchain")).toThrow('VITE_PLAY_URL is "envio.dev/play-blockchain". Give the whole address of the game, such as VITE_PLAY_URL=https://envio.dev/play-blockchain');
  });
});
