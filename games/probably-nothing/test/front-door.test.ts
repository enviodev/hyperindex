// What somebody sees before the game: the pages of a build, and what they say to a chat that draws a preview.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as THREE from "three";
import { build } from "vite";
import { afterAll, describe, expect, it, vi } from "vitest";
import { OutOfGlass, viewAt } from "../src/cabin/out-of-glass.ts";
import { LINKS, type LinkId } from "../src/cards/words.ts";
import { glassIn, glassOfSet, type Opening } from "../src/desktop/casing.ts";
import { cornerAt, layoutOf, makerSpot, type Spot } from "../src/desktop/layout.ts";
import { type Page, askingPage, settingsPage, settingsSize } from "../src/desktop/pages.ts";
import { type Settings, USUAL } from "../src/settings.ts";
import { countOf, DESKTOP, ENTRANCES, FORGET, SETTINGS, SLOW, START_AGAIN, STEP_WORDS, STEPS, welcomeBack } from "../src/story/desktop-words.ts";
import { entranceFrom } from "../src/together/front-door.ts";
import { linkToToday } from "../src/together/todays-link.ts";
import { lastTime, SAVE_KEY } from "../src/together/last-time.ts";
import { PAGES, pageHead } from "../src/together/page-head.ts";
import type { Screen } from "../src/world/screen.ts";
import { OPENING, TUBE } from "../src/world/television-size.ts";

const folder = mkdtempSync(join(tmpdir(), "front-door-"));
afterAll(() => rmSync(folder, { recursive: true }));
for (const page of ["index.html", "machine.html"]) writeFileSync(join(folder, page), '<!DOCTYPE html>\n<html>\n<head>\n<title>x</title>\n</head>\n<body><script type="module" src="./main.js"></script></body>\n</html>\n');
writeFileSync(join(folder, "main.js"), "document.title;\n");

async function pages(address: string): Promise<Record<string, string>> {
  const { output } = (await build({ root: folder, base: "./", configFile: false, logLevel: "silent", plugins: [pageHead(address)], build: { write: false, rolldownOptions: { input: ["index.html", "machine.html"].map((page) => join(folder, page)) } } })) as { output: { fileName: string; type: string; source?: unknown }[] };
  return Object.fromEntries(output.filter(({ fileName }) => fileName.endsWith(".html")).map(({ fileName, source }) => [fileName, String(source)]));
}
/** The names, and the parts that differ from page to page. */
const about = (html: string) => ({
  base: html.match(/<base href="([^"]*)">/)?.[1],
  title: html.match(/<title>(.*)<\/title>/)?.[1],
  canonical: html.match(/rel="canonical" href="([^"]*)"/)?.[1],
  url: html.match(/og:url" content="([^"]*)"/)?.[1],
  headline: html.match(/og:title" content="([^"]*)"/)?.[1],
  picture: html.match(/og:image" content="([^"]*)"/)?.[1]?.replace(/\?v=[0-9a-f]{8}$/, "?v=(hash)"),
  baseComesFirst: !html.includes("<base") || html.indexOf("<base") < html.search(/ (src|href)="(?!\/probably-nothing\/")/),
});
const inHtml = (text: string) => text.replace(/[&<>"]/g, (character) => `&#${character.charCodeAt(0)};`);

describe("the pages of a build", () => {
  it("are one for everything that has a link, and find their files with or without a slash at the end", async () => {
    const built = await pages("https://envio.dev/probably-nothing/");
    const page = (id: LinkId) => {
      const address = `https://envio.dev/probably-nothing${id === "front" ? "" : `/${id}`}`;
      const { title } = LINKS[id];
      return { base: "/probably-nothing/", title: inHtml(`${title} | Probably Nothing`), canonical: address, url: address, headline: inHtml(title), picture: `https://envio.dev/probably-nothing/cards/${id}.jpg?v=(hash)`, baseComesFirst: true };
    };
    expect(Object.fromEntries(Object.entries(built).map(([name, html]) => [name, about(html)]))).toEqual(Object.fromEntries(PAGES.map(({ id }) => [`${id === "front" ? "index" : id}.html`, page(id)])));
  });

  it("know nothing of where they are without an address, so that they work in any folder", async () => {
    const built = await pages("");
    expect(Object.values(built).map((html) => [html.includes("<base"), html.includes('src="./assets/'), /og:url|canonical|https?:/.test(html)])).toEqual(PAGES.map(() => [false, true, false]));
  });

  it("aren't made for half an address", () => {
    expect(() => pageHead("envio.dev/probably-nothing")).toThrow('VITE_PLAY_URL is "envio.dev/probably-nothing". Give the whole address of the game, such as VITE_PLAY_URL=https://envio.dev/probably-nothing');
  });
});

describe("the desktop", () => {
  it("knows by the address who has been sent, and by what", () => {
    const at = (address: string, completed: string[] = []) => {
      const { search, hash, pathname } = new URL(address, "https://envio.dev/probably-nothing/");
      return entranceFrom({ search, hash, pathname }, completed);
    };
    expect({
      front: at(""), today: at("?today"), todaysPage: at(linkToToday("https://envio.dev/probably-nothing", true)), day: at("?day=2021-05-12"), noSuchDay: at("?day=2021-02-31"),
      card: at("tin"), toy: at("horse"), otherToy: at("cube"), ride: at("?ride=kitties"), spoils: at("?ride=locks"), beenThere: at("?ride=locks", ["locks"]), nonsense: at("#lamp=!"),
    }).toEqual({ front: null, today: "today", todaysPage: "today", day: "day", noSuchDay: null, card: "card", toy: "ride", otherToy: "ride", ride: "ride", spoils: null, beenThere: "ride", nonsense: null });
  });

  it("says how far somebody got, and never how many days in a row", () => {
    const drawer = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (key: string) => drawer.get(key) ?? null });
    const after = (stored: string | null) => {
      if (stored === null) drawer.clear();
      else drawer.set(SAVE_KEY, stored);
      const last = lastTime();
      return last && welcomeBack({ rides: last.completed.length, cards: last.cards, boxes: last.boxes });
    };
    const told = [null, "{", "null", JSON.stringify({ heard: ["first-card"] }), JSON.stringify({ heard: ["wake"] }), JSON.stringify({ completed: ["genesis", "dao"], cards: ["tin"], boxes: ["2026-12-24"] }), JSON.stringify({ completed: ["genesis", "genesis", "nowhere"] })].map(after);
    vi.unstubAllGlobals();
    expect(told).toEqual([null, null, null, null, "Welcome back. It's all where you left it.", "Welcome back. 2 rides, 1 card, 1 box.", "Welcome back. 1 ride."]);
  });

  it("has a big button in a window of any shape, with nothing in its way and nothing cut off by the round corners", () => {
    const touch = (a: Spot, b: Spot) => a.x < b.x + b.width - 0.01 && b.x < a.x + a.width - 0.01 && a.y < b.y + b.height && b.y < a.y + a.height;
    /** Inside of the glass, and clear of its round corners. */
    const isOnGlass = ({ x, y, width, height }: Spot, { width: wide, height: tall, radius }: Opening) => {
      const inset = Math.max(cornerAt(radius, Math.max(0, y)), cornerAt(radius, Math.max(0, tall - y - height)));
      return x >= inset && y >= 0 && x + width <= wide - inset && y + height <= tall;
    };
    const bad = [[360, 640], [390, 844], [640, 360], [844, 390], [768, 1024], [800, 500], [1000, 1000], [1280, 720], [1920, 1080], [2560, 1440]].flatMap(([width, height]) =>
      [{ hasObject: true }, { isBack: true }, {}].flatMap((kind) => {
        const glass = glassIn({ width: width!, height: height! });
        const layout = layoutOf(glass.width, glass.height, { ...kind, corner: glass.radius });
        const { start, again, object, tape, train, sound, settings, small, status, isLow } = layout;
        const things: Record<string, Spot> = {
          start, tape, sound, settings, maker: makerSpot(layout), ...(again && { again }), ...(object && { object: { ...object, width: object.size, height: object.size } }),
          says: { x: glass.width * 0.15, y: status, width: glass.width * 0.7, height: small * (isLow ? 1.2 : 2.4) }, train: { ...train, width: layout.pitch * 6.2, height: layout.pitch },
        };
        const named = Object.entries(things);
        return [
          ...(start.height < 64 ? ["the button is small"] : []),
          ...named.filter(([, spot]) => !isOnGlass(spot, glass)).map(([name]) => `${name} is cut off`),
          ...named.flatMap(([name, spot], i) => named.slice(i + 1).filter(([other, there]) => touch(spot, there) && !(name === "tape" && (other === "sound" || other === "settings"))).map(([other]) => `${name} lies on ${other}`)),
        ].map((fault) => `${width}x${height}${JSON.stringify(kind)}: ${fault}`);
      }));
    expect(bad).toEqual([]);
  });

  it("has settings that say what is chosen, in a window of any shape and on the glass of a television", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    const settings: Settings = { ...USUAL };
    const isFine = ({ presses }: Page, width: number, height: number) =>
      presses.every(({ x, y, width: wide, height: tall }) => tall >= 44 && wide >= 44 && x >= 0 && y >= 0 && x + wide <= width && y + tall <= height) &&
      presses.every((one, i) => presses.slice(i + 1).every((other) => one.x + one.width <= other.x + 0.01 || other.x + other.width <= one.x + 0.01 || one.y + one.height <= other.y + 0.01 || other.y + other.height <= one.y + 0.01));
    const shapes = [[1280, 720], [800, 500], [844, 390], [932, 320], [740, 373], [740, 340], [740, 331], [640, 360], [568, 320], [390, 844], [360, 640], [320, 568], [640, 480]].filter(([width, height]) => {
      const size = { width: width!, height: height! };
      const [whole, ways] = [settingsSize(size), [{ text: "a", press() {} }, { text: "b", press() {} }]];
      return !isFine(settingsPage(whole, settings, () => {}, ways, () => {}), whole.width, whole.height) || [START_AGAIN, FORGET].some((question) => !isFine(askingPage(size, question, () => {}, () => {}), width!, height!));
    });
    // What isn't a page of its own can't scroll.
    const glass = { width: 640, height: 480 };
    const chosen = () => settingsPage({ width: 640, height: 480 }, settings, (change) => Object.assign(settings, change), [], null).presses;
    for (const name of ["Music: off", "Voices: 5 of 5", "Picture: Best", "Less movement: Yes", "Blur far things: No", "Subtitles: No"]) chosen().find((press) => press.name === name)!.press();
    const on = chosen().filter(({ look, isOn }) => look === "choice" && isOn).map(({ name }) => name);
    vi.unstubAllGlobals();
    expect({ shapes, glass: settingsSize(glass), settings, on }).toEqual({
      shapes: [],
      glass,
      settings: { music: 0, effects: 0.8, voices: 1, isSilent: false, quality: "high", isStill: true, hasSoftBackground: false, cueCard: false },
      on: ["Music: off", "Picture: Best", "Less movement: Yes", "Blur far things: No", "Subtitles: No"],
    });
  });

  it("is on the glass just where it was on the page, for a window of any shape", () => {
    const size = { width: TUBE.width * 2, height: TUBE.height * 2 };
    const glass = { center: new THREE.Vector3(-0.08, 1.11, -0.977), turn: new THREE.Quaternion(), size };
    const rest = { position: new THREE.Vector3(0, 1.5, 0.95), quaternion: new THREE.Quaternion(), fov: 70 };
    const off = [[1280, 720], [800, 500], [844, 390], [390, 844], [360, 640], [1000, 1000]].flatMap(([width, height]) => {
      const seen = glassOfSet(glassIn({ width: width!, height: height! }));
      const { position, quaternion, fov } = viewAt(0, glass, rest);
      const camera = new THREE.PerspectiveCamera(fov, width! / height!, 0.03, 10);
      camera.position.copy(position);
      camera.quaternion.copy(quaternion);
      camera.updateMatrixWorld();
      // From the middle of the glass to the top right corner of what the frame leaves free of it.
      const at = (x: number, y: number) => {
        const { x: across, y: up } = glass.center.clone().add(new THREE.Vector3(x, y, 0)).project(camera);
        return [((across + 1) / 2) * width!, ((1 - up) / 2) * height!] as const;
      };
      const scale = size.height / TUBE.height;
      const there = [at((-OPENING.width / 2) * scale, (OPENING.height / 2) * scale), at((OPENING.width / 2) * scale, (-OPENING.height / 2) * scale)].flat();
      return there.map((pixel, i) => Math.abs(pixel - [seen.x, seen.y, seen.x + seen.width, seen.y + seen.height][i]!));
    });
    expect(off.filter((pixels) => pixels > 0.5)).toEqual([]);
  });

  it("goes out of the glass in time, and a machine that stops to think doesn't lose the way", () => {
    vi.stubGlobal("innerWidth", 1280).stubGlobal("innerHeight", 720);
    const clock = vi.spyOn(performance, "now");
    const screen = { flat: 0, mesh: new THREE.Mesh() };
    const wayOf = (moments: number[]) => {
      const opacities: number[] = [];
      const out = new OutOfGlass(screen as unknown as Screen, { width: 0.4454, height: 0.3349 });
      void out.go(2.6, (_, opacity) => opacities.push(opacity));
      const shares = moments.map((moment) => {
        clock.mockReturnValue(moment * 1000);
        out.move(new THREE.PerspectiveCamera(70, 1280 / 720, 0.03, 10), { position: new THREE.Vector3(0, 0.4, 2), quaternion: new THREE.Quaternion(), fov: 70 });
        return Math.round(out.share * 100) / 100;
      });
      return { shares, opacities: opacities.map((opacity) => Math.round(opacity * 100) / 100), flat: screen.flat };
    };
    const ways = { quick: wayOf(Array.from({ length: 28 }, (_, i) => 5 + i / 10)), stuck: wayOf([5, 9, 9.1]) };
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    expect({ starts: ways.quick.shares[0], covers: ways.quick.opacities[0], isGoneAt: ways.quick.opacities.indexOf(0), ends: ways.quick.shares.at(-1), flat: ways.quick.flat, stuck: ways.stuck.shares }).toEqual({ starts: 0, covers: 1, isGoneAt: 6, ends: 1, flat: 0, stuck: [0, 0.1, 0.13] });
  });

  it("is written short and plain, and asks for nothing", () => {
    const texts = [
      ...Object.values(DESKTOP).flat(), ...Object.values(ENTRANCES).flatMap((words) => Object.values(words)), ...Object.values(SETTINGS).flatMap((words) => (typeof words === "string" ? [words] : Object.values(words))), ...[START_AGAIN, FORGET].flatMap((question) => Object.values(question).flat()),
      ...STEPS.flatMap((step) => [STEP_WORDS[step], countOf(step)]), ...SLOW.map(([, words]) => words),
    ];
    // It says itself that it asks for none of that.
    expect(texts.filter((text) => text !== DESKTOP.promise).filter((text) => text.length > 100 || /[\u2013\u2014]|wallet|password|connect|warning|error/i.test(text))).toEqual([]);
  });
});
