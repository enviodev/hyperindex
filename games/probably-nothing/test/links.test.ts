// What a chat shows beside a link to the game, for everything that has one.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import sharp from "sharp";
import { expect, test } from "vitest";
import { UPRIGHT, WIDE } from "../src/cards/front.ts";
import { altOf, LINK_IDS, LINKS } from "../src/cards/words.ts";
import { PAGES, withHead } from "../src/together/page-head.ts";

const FOLDER = new URL("../public/cards/", import.meta.url);
const ADDRESS = "https://envio.dev/probably-nothing/";
/** X cuts a title off after 70 bytes, a chat a description after about 80 letters, and X an alt after 420. */
const MOST = { title: 70, description: 80, alt: 420 };

test("each says what it is in words that fit, and in no others that are said elsewhere", () => {
  const wrong = LINK_IDS.flatMap((id) => {
    const { title, description } = LINKS[id];
    const others = LINK_IDS.filter((other) => other !== id);
    const says = (what: string, isRight: boolean) => (isRight ? [] : [`${id}: ${what}`]);
    return [
      ...says("the title", title !== "" && Buffer.byteLength(title) <= MOST.title && others.every((other) => LINKS[other].title !== title)),
      ...says("the description", description !== "" && description.length <= MOST.description && others.every((other) => LINKS[other].description !== description)),
      ...says("the alt", altOf(id) !== "" && altOf(id).length <= MOST.alt && others.every((other) => altOf(other) !== altOf(id))),
    ];
  });
  expect(wrong).toEqual([]);
});

test("each has a picture that every chat takes, a front of its card, and what shines on that", async () => {
  const files = await Promise.all(LINK_IDS.map(async (id) => {
    const about = async (name: string, most: number) => {
      if (!existsSync(new URL(name, FOLDER))) return `${name} isn't there`;
      const file = readFileSync(new URL(name, FOLDER));
      const { format, width, height } = await sharp(file).metadata();
      return [format, width, height, file.length <= most];
    };
    return [id, await about(`${id}.jpg`, 300_000), await about(`${id}-card.jpg`, 400_000), await about(`${id}-shine.webp`, 40_000)];
  }));
  expect(files).toEqual(LINK_IDS.map((id) => [id, ["jpeg", WIDE.width, WIDE.height, true], ["jpeg", UPRIGHT.width, UPRIGHT.height, true], ["webp", UPRIGHT.width / 2, UPRIGHT.height / 2, true]]));
});

test("no picture is there that nobody asks for", () => {
  const wanted = LINK_IDS.flatMap((id) => [`${id}.jpg`, `${id}-card.jpg`, `${id}-shine.webp`, ...(LINKS[id].kind === "ending" ? [`${id}-small.webp`] : [])]);
  expect(readdirSync(FOLDER).sort()).toEqual(wanted.sort());
});

test("each page tells a chat all that it asks for, and has a new address for a new picture", () => {
  const told = PAGES.map(({ id, path }) => {
    const html = withHead("<title>x</title>", { id, path }, ADDRESS);
    return Object.fromEntries([...html.matchAll(/<meta (?:name|property)="([^"]*)" content="([^"]*)">/g)].map(([, name, content]) => [name, content!.replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))]));
  });
  expect(told).toEqual(PAGES.map(({ id, path }) => {
    const { title, description } = LINKS[id];
    const hash = createHash("sha256").update(readFileSync(new URL(`${id}.jpg`, FOLDER))).digest("hex").slice(0, 8);
    return {
      description, "twitter:card": "summary_large_image", "twitter:image:alt": altOf(id),
      "og:type": "website", "og:site_name": "Probably Nothing", "og:title": title, "og:description": description, "og:url": `${ADDRESS}${path}`.replace(/\/$/, ""),
      "og:image": `${ADDRESS}cards/${id}.jpg?v=${hash}`, "og:image:type": "image/jpeg", "og:image:width": "1200", "og:image:height": "630", "og:image:alt": altOf(id),
    };
  }));
});
