/**
 * What a link to the game looks like once somebody has posted it: on X, in a chat and on LinkedIn, all on one sheet. The words and the
 * picture are read out of the page that a build would have, so what is wrong there is wrong here. The three frames are drawn by hand after
 * what those showed in December 2026, and they change: after an upload, post one for real.
 *
 *   pnpm show:links                       every link
 *   pnpm show:links tin sock --to a.png   these, into a file of your choice. Without it, .cache/links.png
 *
 * `BROWSER` is a Chromium, if Chrome isn't installed.
 */
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { chromium } from "playwright-core";
import { PAGES, withHead } from "../src/together/page-head.ts";

const ADDRESS = process.env["VITE_PLAY_URL"] ?? "https://envio.dev/probably-nothing";
const { values, positionals } = parseArgs({ allowPositionals: true, options: { to: { type: "string", default: new URL("../.cache/links.png", import.meta.url).pathname } } });
const unknown = positionals.filter((name) => !PAGES.some(({ id }) => id === name));
if (unknown.length > 0) throw new Error(`There is no link called ${unknown.join(", ")}. There are: ${PAGES.map(({ id }) => id).join(", ")}`);
const shown = PAGES.filter(({ id }) => positionals.length === 0 || positionals.includes(id));

const posts = shown.map((page) => {
  const html = withHead("<title></title>", page, `${ADDRESS.replace(/\/$/, "")}/`);
  const told = (property: string) => html.match(new RegExp(`property="${property}" content="([^"]*)"`))?.[1] ?? `<b>no ${property}</b>`;
  const file = new URL(told("og:image")).pathname.split("/").at(-1)!;
  const picture = `<img src="data:image/jpeg;base64,${readFileSync(new URL(`../public/cards/${file}`, import.meta.url)).toString("base64")}">`;
  const [title, description, host] = [told("og:title"), told("og:description"), new URL(ADDRESS).host];
  return `<section>
    <div class="x"><div class="frame">${picture}<span>${title}</span></div><small>From ${host}</small></div>
    <div class="chat"><div class="frame">${picture}<h2>${title}</h2><p>${description}</p><small>${host}</small></div><a>${told("og:url")}</a></div>
    <div class="linkedin">${picture}<h2>${title}</h2><small>${host}</small></div>
  </section>`;
});

const browser = await chromium.launch(process.env["BROWSER"] ? { executablePath: process.env["BROWSER"] } : { channel: "chrome" });
try {
  const page = await browser.newPage({ viewport: { width: 1390, height: 800 } });
  await page.setContent(`<!DOCTYPE html><meta charset="utf-8"><style>
    body { margin: 0; padding: 20px; background: #d9dee3; font: 14px/1.35 "Helvetica Neue", Arial, "Liberation Sans", sans-serif; }
    section { display: flex; gap: 20px; align-items: flex-start; margin-bottom: 26px; }
    img { display: block; width: 100%; } h2, p { margin: 0; } small { font-size: 13px; }
    h2 { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
    .x { width: 516px; padding: 12px; box-sizing: border-box; background: #fff; border-radius: 6px; color: #536471; }
    .x .frame { position: relative; overflow: hidden; border: 1px solid #cfd9de; border-radius: 16px; margin-bottom: 4px; }
    .x span { position: absolute; left: 12px; bottom: 12px; max-width: calc(100% - 24px); box-sizing: border-box; padding: 0 4px; border-radius: 4px; background: #000000c4; color: #fff; font-size: 13px; line-height: 20px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .chat { width: 330px; padding: 5px; box-sizing: border-box; background: #d9fdd3; border-radius: 9px; color: #111b21; }
    .chat .frame { overflow: hidden; border-radius: 7px; background: #cbeec5; padding-bottom: 7px; } .chat .frame > :not(img) { margin: 0 10px; } .chat h2 { font-size: 14px; padding-top: 7px; }
    .chat p { font-size: 12.5px; color: #54656f; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; } .chat small { color: #667781; font-size: 12px; }
    .chat a { display: block; padding: 6px 7px 3px; color: #027eb5; word-break: break-all; }
    .linkedin { width: 464px; background: #edf3f8; border-radius: 6px; overflow: hidden; color: #000000e6; } .linkedin h2 { margin: 10px 12px 2px; font-size: 14px; } .linkedin small { display: block; margin: 0 12px 10px; color: #0009; font-size: 12px; }
  </style>${posts.join("")}`);
  const to = resolve(values.to);
  mkdirSync(dirname(to), { recursive: true });
  await page.screenshot({ path: to, fullPage: true });
  console.log(`${shown.length} links: ${to}`);
} finally {
  await browser.close();
}
