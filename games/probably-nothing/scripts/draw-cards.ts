/**
 * Draws every card as the picture that a link to it shows: public/cards/<id>.png, 1200 by 630, without anybody's score.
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
const PRINTED = "envio.dev/play-blockchain";
const address = process.argv[2] ?? "http://localhost:5199";

const browser = await chromium.launch(process.env["BROWSER"] ? { executablePath: process.env["BROWSER"] } : { channel: "chrome" });
try {
  const page = await browser.newPage();
  await page.goto(`${address}/src/collapse/gallery.html?quiet`);
  await page.waitForFunction("document.body.dataset.ready");
  const ids = await page.evaluate(() => window.gallery.CARDS.map(({ id }) => id));
  await mkdir(FOLDER, { recursive: true });
  for (const id of ids) {
    const drawn = await page.evaluate(([card, printed]) => window.gallery.drawCard(card, "wide", { score: null, address: printed }).toDataURL("image/png"), [id, PRINTED] as const);
    const picture = Buffer.from(drawn.slice(drawn.indexOf(",") + 1), "base64");
    // Crayon is all grain, which only gets smaller with fewer colours.
    let colors = 32;
    let file: Buffer;
    do file = await sharp(picture).removeAlpha().png({ palette: true, colors, effort: 10, dither: 0 }).toBuffer();
    while (file.length > MOST_BYTES && --colors >= 12);
    if (file.length > MOST_BYTES) throw new Error(`${id}.png is ${file.length} bytes with 12 colours, more than ${MOST_BYTES}. Draw it with less in it.`);
    await writeFile(new URL(`${id}.png`, FOLDER), file);
    console.log(`${id}.png  ${Math.round(file.length / 1000)} kB, ${colors} colours`);
  }
} finally {
  await browser.close();
}
