/**
 * Draws every card, and today's box, as the picture that a link to it shows: public/cards/<id>.png, 1200 by 630, without anybody's score.
 * Run it again when something in src/collapse/ or a card's words change.
 *
 *   pnpm dev                (in another window)
 *   pnpm draw:cards [address of the game, http://localhost:5199 if left out]
 */
import { mkdir, writeFile } from "node:fs/promises";
import { chromium } from "playwright-core";
import sharp from "sharp";
import type { gallery } from "../src/collapse/gallery.ts";

declare const window: { gallery: typeof gallery };

const FOLDER = new URL("../public/cards/", import.meta.url);
/** Some places that show links leave out a picture that is bigger. */
const MOST_BYTES = 150_000;
/** How near a pixel has to be to a crayon, and how many make it one that was used. */
const CLOSE = 14;
const LEAST_PIXELS = 500;
const PATCH = 90;
const PRINTED = "envio.dev/play-blockchain";
const address = process.argv[2] ?? "http://localhost:5199";

const browser = await chromium.launch(process.env["BROWSER"] ? { executablePath: process.env["BROWSER"] } : { channel: "chrome" });
try {
  const page = await browser.newPage();
  await page.goto(`${address}/src/collapse/gallery.html?quiet`);
  await page.waitForFunction("document.body.dataset.ready");
  const crayons = Object.values(await page.evaluate(() => window.gallery.WAX));
  const ids = await page.evaluate(() => window.gallery.CARDS.map(({ id }) => id));
  await mkdir(FOLDER, { recursive: true });
  const pictures = [
    ...ids.map((id) => ({ id: id as string, draw: () => page.evaluate(([card, printed]) => window.gallery.drawCard(card, "wide", { score: null, address: printed }).toDataURL("image/png"), [id, PRINTED] as const) })),
    { id: "today", draw: () => page.evaluate((printed) => window.gallery.drawTodaysBox({ today: null, marks: [], address: printed }).toDataURL("image/png"), PRINTED) },
  ];
  for (const { id, draw } of pictures) {
    const drawn = await draw();
    const picture = Buffer.from(drawn.slice(drawn.indexOf(",") + 1), "base64");
    const file = await inFewColors(picture, crayons);
    if (file.length > MOST_BYTES) throw new Error(`${id}.png is ${file.length} bytes, more than ${MOST_BYTES}. Draw it with less in it.`);
    await writeFile(new URL(`${id}.png`, FOLDER), file);
    console.log(`${id}.png  ${Math.round(file.length / 1000)} kB`);
  }
} finally {
  await browser.close();
}

/**
 * Crayon is all grain, and with more than 16 colours a picture takes twice the bytes. The most common 16 are all paper,
 * ink and in between, so every crayon that was used first gets a patch of its own beside the picture, to be counted.
 */
async function inFewColors(picture: Buffer, crayons: readonly string[]): Promise<Buffer> {
  const { data, info } = await sharp(picture).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width, height } = info;
  const used = crayons
    .map((crayon) => [1, 3, 5].map((at) => parseInt(crayon.slice(at, at + 2), 16)))
    .filter((crayon) => {
      let pixels = 0;
      for (let at = 0; at < data.length; at += 3) if (crayon.every((value, i) => Math.abs(value - data[at + i]!) < CLOSE)) pixels++;
      return pixels > LEAST_PIXELS;
    });
  const patches = used.map(([r, g, b], i) => ({ input: { create: { width: Math.ceil(width / used.length), height: PATCH, channels: 3 as const, background: { r: r!, g: g!, b: b! } } }, left: Math.floor((i * width) / used.length), top: height }));
  const whole = await sharp({ create: { width: width + PATCH, height: height + PATCH, channels: 3, background: "#ffffff" } }).composite([{ input: picture, left: 0, top: 0 }, ...patches]).png().toBuffer();
  const few = await sharp(whole).png({ palette: true, colours: 16, effort: 10, dither: 0 }).toBuffer();
  return sharp(await sharp(few).extract({ left: 0, top: 0, width, height }).png().toBuffer()).png({ palette: true, colours: 16, effort: 10, dither: 0 }).toBuffer();
}
