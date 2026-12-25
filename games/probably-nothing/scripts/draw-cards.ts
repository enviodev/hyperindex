/**
 * Paints everything that has a link: public/cards/<id>.jpg for the link itself, <id>-card.jpg for the front of the card, <id>-shine.webp
 * for the light on it, and <id>-small.webp for the string that endings hang on. The words are in src/cards/words.ts, and what is drawn in
 * src/cards/painter/things.ts. It takes a few seconds for each.
 *
 *   pnpm draw:cards              all of them, and whatever nobody needs any more is deleted
 *   pnpm draw:cards tin sock     only these
 *
 * `BROWSER` is a Chromium, if Chrome isn't installed. `VITE_PLAY_URL` is the address on the foot of a card, if it isn't envio.dev/probably-nothing.
 */
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { chromium } from "playwright-core";
import sharp from "sharp";
import { createServer } from "vite";
import { SMALL } from "../src/cards/front.ts";
import { LINK_IDS, LINKS, type LinkId } from "../src/cards/words.ts";
import type { studio } from "../src/cards/painter/studio.ts";

declare const window: { studio: typeof studio };

const FOLDER = new URL("../public/cards/", import.meta.url);
/** Some chats leave out the picture of a link that is bigger, and nobody should wait for the front of a card. */
export const MOST_BYTES = { wide: 300_000, front: 400_000, shine: 40_000, small: 40_000 };
const address = (process.env["VITE_PLAY_URL"] ?? "envio.dev/probably-nothing").replace(/^https?:\/\//, "").replace(/\/$/, "");
const asked = process.argv.slice(2);
const unknown = asked.filter((id) => !LINK_IDS.includes(id as LinkId));
if (unknown.length > 0) throw new Error(`There is no link called ${unknown.join(", ")}. There are: ${LINK_IDS.join(", ")}`);

async function save(name: string, picture: Buffer, most: number): Promise<number> {
  if (picture.length > most) throw new Error(`${name} is ${picture.length} bytes, more than ${most}. Draw it with less in it.`);
  await writeFile(new URL(name, FOLDER), picture);
  return picture.length;
}
const bytesOf = (url: string) => Buffer.from(url.slice(url.indexOf(",") + 1), "base64");
/** As good as it can be for its size: crayon is all grain, and that takes bytes. */
async function asJpeg(picture: Buffer, most: number): Promise<Buffer> {
  for (let quality = 88; ; quality -= 2) {
    const file = await sharp(picture).flatten({ background: "#ffffff" }).jpeg({ quality, chromaSubsampling: "4:4:4", mozjpeg: true }).toBuffer();
    if (file.length <= most || quality <= 76) return file;
  }
}

const server = await createServer({ root: new URL("..", import.meta.url).pathname, configFile: false, logLevel: "error", server: { port: 0, host: "127.0.0.1", hmr: false, watch: null }, optimizeDeps: { noDiscovery: true } });
await server.listen();
const browser = await chromium.launch(process.env["BROWSER"] ? { executablePath: process.env["BROWSER"] } : { channel: "chrome" });
try {
  const { port } = server.httpServer!.address() as { port: number };
  const page = await browser.newPage();
  page.on("pageerror", (error) => console.error(error));
  await page.goto(`http://127.0.0.1:${port}/src/cards/painter/studio.html`);
  await page.waitForFunction("document.body.dataset.ready");
  await mkdir(FOLDER, { recursive: true });
  const written = new Set<string>();
  for (const id of (asked.length > 0 ? asked : LINK_IDS) as LinkId[]) {
    const lying = await page.evaluate((card) => window.studio.wide(card), id);
    const standing = await page.evaluate(([card, printed]) => window.studio.upright(card as LinkId, printed!), [id, address]);
    const front = bytesOf(standing.picture);
    const files: [name: string, picture: Buffer, most: number][] = [
      [`${id}.jpg`, await asJpeg(bytesOf(lying), MOST_BYTES.wide), MOST_BYTES.wide],
      [`${id}-card.jpg`, await asJpeg(front, MOST_BYTES.front), MOST_BYTES.front],
      [`${id}-shine.webp`, await sharp(bytesOf(standing.shine)).webp({ quality: 40, alphaQuality: 60 }).toBuffer(), MOST_BYTES.shine],
    ];
    if (LINKS[id].kind === "ending") files.push([`${id}-small.webp`, await sharp(front).resize(SMALL).webp({ quality: 82 }).toBuffer(), MOST_BYTES.small]);
    const sizes: string[] = [];
    for (const [name, picture, most] of files) {
      sizes.push(`${Math.round((await save(name, picture, most)) / 1000)} kB`);
      written.add(name);
    }
    console.log(`${id.padEnd(10)} ${sizes.join(", ")}`);
  }
  if (asked.length === 0) for (const name of await readdir(FOLDER)) if (!written.has(name)) await rm(new URL(name, FOLDER));
} finally {
  await browser.close();
  await server.close();
}
