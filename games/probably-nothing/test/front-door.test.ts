// What somebody sees before the game: the pages of a build, and what they say to a chat that draws a preview.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as THREE from "three";
import { build } from "vite";
import { afterAll, describe, expect, it, vi } from "vitest";
import { OutOfGlass, viewAt } from "../src/cabin/out-of-glass.ts";
import { CARDS } from "../src/collapse/cards.ts";
import { layoutOf, makerSpot, type Spot } from "../src/desktop/layout.ts";
import { type Page, settingsPage, settingsSize, startAgainPage } from "../src/desktop/pages.ts";
import { type Settings, USUAL } from "../src/settings.ts";
import { countOf, DESKTOP, ENTRANCES, SETTINGS, SLOW, START_AGAIN, STEP_WORDS, STEPS, welcomeBack } from "../src/story/desktop-words.ts";
import { entranceFrom } from "../src/together/front-door.ts";
import { FOUND } from "../src/toys/masks.ts";
import { linkToToday } from "../src/together/todays-link.ts";
import { lastTime, SAVE_KEY } from "../src/together/last-time.ts";
import { pageHead } from "../src/together/page-head.ts";
import type { Screen } from "../src/world/screen.ts";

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
  picture: html.match(/og:image" content="([^"]*)"/)?.[1]?.replace(/(cards\/[\w-]+\.png|cover\.jpg)$/, "(picture)"),
  baseComesFirst: !html.includes("<base") || html.indexOf("<base") < html.search(/ (src|href)="(?!\/probably-nothing\/")/),
});
const inHtml = (text: string) => text.replaceAll('"', "&#34;");

describe("the pages of a build", () => {
  const found = FOUND.filter(({ isOn }) => isOn);
  it("are one for the front door, one for today's box, one for the wooden machine and one for every card, toy and mask, and find their files with or without a slash at the end", async () => {
    const built = await pages("https://envio.dev/probably-nothing/");
    const front = "Probably Nothing: a blockchain history game, by toy train";
    const page = (address: string, title: string, headline: string) => ({ base: "/probably-nothing/", title, canonical: address, url: address, headline, picture: "https://envio.dev/probably-nothing/(picture)", baseComesFirst: true });
    expect(Object.fromEntries(Object.entries(built).map(([name, html]) => [name, about(html)]))).toEqual({
      "index.html": page("https://envio.dev/probably-nothing", front, front),
      "machine.html": page("https://envio.dev/probably-nothing/machine", "How many kittens were born? Ask a wooden machine. Probably Nothing", "How many kittens were born? Ask a wooden machine"),
      "today.html": page("https://envio.dev/probably-nothing/today", "Today's box: one question, three goes. Probably Nothing", "Today's box: one question, three goes"),
      ...Object.fromEntries(CARDS.map(({ id, joke }) => [`${id}.html`, page(`https://envio.dev/probably-nothing/${id}`, inHtml(`${joke} Probably Nothing`), inHtml(joke))])),
      ...Object.fromEntries(found.map(({ id, card: { title } }) => [`${id}.html`, page(`https://envio.dev/probably-nothing/${id}`, inHtml(`Toy: ${title} Probably Nothing`), inHtml(`Toy: ${title}`))])),
    });
  });

  it("know nothing of where they are without an address, so that they work in any folder", async () => {
    const built = await pages("");
    expect(Object.values(built).map((html) => [html.includes("<base"), html.includes('src="./assets/'), /og:url|canonical|https?:/.test(html)])).toEqual(Array.from({ length: CARDS.length + found.length + 3 }, () => [false, true, false]));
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
      card: at("tin"), toy: at("horse"), toyInTheRoom: at("cube"), ride: at("?ride=kitties"), spoils: at("?ride=locks"), beenThere: at("?ride=locks", ["locks"]), nonsense: at("#lamp=!"),
    }).toEqual({ front: null, today: "today", todaysPage: "today", day: "day", noSuchDay: null, card: "card", toy: "ride", toyInTheRoom: null, ride: "ride", spoils: null, beenThere: "ride", nonsense: null });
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
    const told = [null, "{", "null", JSON.stringify({ heard: ["first-card"] }), JSON.stringify({ heard: ["wake"] }), JSON.stringify({ completed: ["genesis", "dao"], cards: ["tin"], boxes: ["2026-12-24"] })].map(after);
    vi.unstubAllGlobals();
    expect(told).toEqual([null, null, null, null, "Welcome back. It's all where you left it.", "Welcome back. 2 rides, 1 card, 1 box."]);
  });

  it("has a big button in a window of any shape, with nothing in its way", () => {
    const touch = (a: Spot, b: Spot) => a.x < b.x + b.width - 0.01 && b.x < a.x + a.width - 0.01 && a.y < b.y + b.height && b.y < a.y + a.height;
    const bad = [[1280, 720], [800, 500], [844, 390], [390, 844], [360, 640]].flatMap(([width, height]) =>
      [{ hasObject: true }, { isBack: true }, {}].flatMap((kind) => {
        const layout = layoutOf(width!, height!, kind);
        const { start, again, object, tape, train } = layout;
        const others = [...(again ? [again] : []), makerSpot(layout), { x: 0, y: 0, width: width!, height: tape }, { x: 0, y: train.y, width: width!, height: height! - train.y }, ...(object ? [{ ...object, width: object.size, height: object.size }] : [])];
        const faults = {
          small: start.height < 64,
          outside: start.x < 0 || start.x + start.width > width!,
          covered: others.some((other) => touch(start, other)),
          againIsCovered: again !== null && (again.height < 44 || others.some((other) => other !== again && touch(again, other))),
        };
        return Object.entries(faults).filter(([, isSo]) => isSo).map(([fault]) => `${width}x${height}${JSON.stringify(kind)}: ${fault}`);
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
      return !isFine(settingsPage(whole, settings, () => {}, ways), whole.width, whole.height) || !isFine(startAgainPage(size, () => {}, () => {}), width!, height!);
    });
    // What isn't a page of its own can't scroll.
    const glass = { width: 640, height: 480 };
    const chosen = () => settingsPage({ width: 640, height: 480 }, settings, (change) => Object.assign(settings, change), []).presses;
    for (const name of ["Music: off", "Voices: 5 of 5", "Picture: Best", "Less movement: Yes", "Blur far things: No", "Subtitles: No"]) chosen().find((press) => press.name === name)!.press();
    const on = chosen().filter(({ look, isOn }) => look === "choice" && isOn).map(({ name }) => name);
    vi.unstubAllGlobals();
    expect({ shapes, glass: settingsSize(glass), settings, on }).toEqual({
      shapes: [],
      glass,
      settings: { music: 0, effects: 0.8, voices: 1, quality: "high", isStill: true, hasSoftBackground: false, cueCard: false },
      on: ["Music: off", "Picture: Best", "Less movement: Yes", "Blur far things: No", "Subtitles: No"],
    });
  });

  it("is on the glass just where it was on the page, for a window of any shape", () => {
    const size = { width: 0.4454, height: 0.3349 };
    const glass = { center: new THREE.Vector3(-0.08, 1.11, -0.977), turn: new THREE.Quaternion(), size };
    const rest = { position: new THREE.Vector3(0, 1.5, 0.95), quaternion: new THREE.Quaternion(), fov: 70 };
    const off = [[1280, 720], [800, 500], [844, 390], [390, 844], [360, 640], [1000, 1000]].map(([width, height]) => {
      const { picture } = layoutOf(width!, height!);
      const { position, quaternion, fov } = viewAt(0, glass, width! / height!, rest);
      const camera = new THREE.PerspectiveCamera(fov, width! / height!, 0.03, 10);
      camera.position.copy(position);
      camera.quaternion.copy(quaternion);
      camera.updateMatrixWorld();
      const corner = glass.center.clone().add(new THREE.Vector3(size.width / 2, size.height / 2, 0)).project(camera);
      return Math.max(Math.abs((corner.x * width!) / picture.width - 1), Math.abs((corner.y * height!) / picture.height - 1));
    });
    // The glass is not quite 4 to 3.
    expect(off.filter((share) => share > 0.004)).toEqual([]);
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
      ...Object.values(DESKTOP).flat(), ...Object.values(ENTRANCES).flatMap((words) => Object.values(words)), ...Object.values(SETTINGS).flatMap((words) => (typeof words === "string" ? [words] : Object.values(words))), ...Object.values(START_AGAIN).flat(),
      ...STEPS.flatMap((step) => [STEP_WORDS[step], countOf(step)]), ...SLOW.map(([, words]) => words),
    ];
    // It says itself that it asks for none of that.
    expect(texts.filter((text) => text !== DESKTOP.promise).filter((text) => text.length > 100 || /[\u2013\u2014]|wallet|password|connect|warning|error/i.test(text))).toEqual([]);
  });
});
