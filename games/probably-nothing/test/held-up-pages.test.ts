// The pages that are pressed in the room: Envio OS on the television, and the telephone book.
import { PerspectiveCamera } from "three";
import { beforeAll, expect, test, vi } from "vitest";
import { PRESETS } from "../shared/presets.ts";
import { Console, type ConsoleEvents } from "../src/cabin/console.ts";
import { PhoneBook } from "../src/cabin/phone-book.ts";
import type { Services } from "../src/services.ts";
import { USUAL } from "../src/settings.ts";
import { PHONE_BOOK } from "../src/story/phone-book-words.ts";
import { paperOnly } from "./paper-only.ts";

// Nobody looks at the drawings here, and there are hundreds.
vi.mock("../src/desktop/picture.ts", async (actual) => ({ ...(await actual<object>()), paintPage() {}, paintOnGlass() {}, paintSheet() {} }));

beforeAll(() => {
  paperOnly();
  Object.assign(document, { documentElement: { classList: { toggle() {} } } });
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
});

/** A television, and what came of pressing it at a place. */
function television(events: Partial<ConsoleEvents>) {
  const done: string[] = [];
  const data = { ...USUAL };
  const services = { save: { data, started: true, write: () => done.push("kept"), forgetEverything: () => done.push("forgotten") }, audio: { key() {}, setVolume: (...volumes: number[]) => done.push(volumes.join(" ")) }, gfx: { choose() {} }, cueCard: {}, input: {} } as unknown as Services;
  const canvas = { width: 1024, height: 768 };
  const context = new Proxy({ canvas } as Record<string, unknown>, { get: (target, name) => (name in target ? target[name as string] : name === "measureText" ? () => ({ width: 10 }) : () => context), set: () => true }) as unknown as CanvasRenderingContext2D;
  const tv = new Console(services, { context, canvas, commit() {} } as never, { leave: () => done.push("away"), ...events });
  const at = (x: number, y: number) => {
    tv.update(0.1);
    const isThere = tv.point({ x, y } as never);
    tv.press();
    return isThere;
  };
  return { tv, done, data, at };
}

test("the television in the room starts the game, has the settings, and begins again only after asking", () => {
  const { tv, done, data, at } = television({ startAgain: () => done.push("from the start") });
  const spots = new Set<string>();
  // Everywhere on the first page, as somebody would who tries it all. What is kept is whether there is sound.
  for (let y = 0.02; y < 1; y += 0.04) {
    for (let x = 0.02; x < 1; x += 0.04) {
      vi.stubGlobal("window", { open: (link: string) => spots.add(link) });
      tv.open("menu");
      done.length = 0;
      if (at(x, y) && (done[0] || tv.page !== "menu")) spots.add(done[0] ?? tv.page);
    }
  }
  data.isSilent = false;
  tv.open("settings", "menu");
  done.length = 0;
  // The row of the music, at its left end: off.
  for (let x = 0.3; x < 0.5 && data.music > 0; x += 0.02) at(x, 0.84);
  const kept = [...done];
  tv.back();
  expect({ spots: [...spots].sort(), music: data.music, kept, page: tv.page }).toEqual({
    spots: ["away", "https://envio.dev", "kept", "settings", "startAgain"], music: 0, kept: ["kept", "0 0.8 0.9"], page: "menu",
  });
});

test("everything is only forgotten after asking, and whoever says no is back in the settings, and from there in the menu", () => {
  const { tv, done } = television({});
  vi.stubGlobal("location", { reload: () => done.push("a new page") });
  const small = () => {
    tv.open("settings", "menu");
    for (let y = 0.02; y < 0.4 && tv.page === "settings"; y += 0.04) at(0.88, y);
    return tv.page;
  };
  const at = (x: number, y: number) => {
    tv.update(0.1);
    tv.point({ x, y } as never);
    tv.press();
  };
  const asks = small();
  tv.back();
  const after = tv.page;
  tv.back();
  const last = tv.page;
  small();
  done.length = 0;
  for (let y = 0.1; y < 0.5 && done.length === 0; y += 0.04) at(0.3, y);
  expect({ asks, after, last, done }).toEqual({ asks: "forget", after: "settings", last: "menu", done: ["forgotten", "a new page"] });
});

test("a setting can be changed, and the telephone book asked, by keys alone, and the name of each press is said", async () => {
  const said: string[] = [];
  Object.assign(document, { querySelector: () => ({ append: ({ textContent }: { textContent: string }) => said.push(textContent) }) });
  const type = (key: string, shiftKey = false) => ({ key, shiftKey, preventDefault() {} }) as KeyboardEvent;
  const { tv, done, data } = television({ goHome: () => done.push("to the room") });
  tv.open("settings");
  tv.update(0.1);
  const isPressedTooSoon = (tv.key(type("Enter")), done.length > 0);
  // The mouse lies where it lay: only one that moves takes over.
  const still = () => tv.point(null);
  still();
  for (const key of [type("Tab"), type("Enter"), type("Tab", true), type("Enter")]) {
    tv.key(key);
    tv.update(0.1);
    still();
  }
  const book = await PhoneBook.load({ audio: new Proxy({}, { get: () => () => {} }), backend: { research: async (_: number, address: string) => done.push(address) }, save: {} } as never, () => {});
  book.open();
  book.update(1, new PerspectiveCamera());
  for (const key of ["Tab", "Enter"]) book.key(type(key));
  expect({ isPressedTooSoon, music: data.music, done, said }).toEqual({
    isPressedTooSoon: false, music: 0, done: ["kept", "0 0.8 0.9", "to the room", PRESETS[0]!.address], said: ["Music: off", "Back to the room", PRESETS[0]!.label],
  });
});

test("the telephone book finds a machine by its name or its address, asks it one thing, and says what is wrong", async () => {
  const asked: string[] = [];
  const found = { chainId: 1, address: "0x1", name: "Pepe", events: [{ signature: "Transfer(address,address,uint256)" }] };
  const backend = {
    research: async (_: number, address: string) => {
      asked.push(address);
      if (address.endsWith("0")) throw new Error("Nobody answers there.");
      return found;
    },
    deploy: async () => "run",
  };
  const rides: unknown[] = [];
  const data = { indexers: 0 };
  const sounds = new Proxy({}, { get: () => () => {} });
  const book = await PhoneBook.load({ audio: sounds, backend, save: { data, write() {} } } as never, (what, run) => rides.push([what, run]));
  const press = async (name: string) => {
    book.content.presses.find((one) => one.name === name)!.press();
    await vi.waitFor(() => expect(book.content.words.some(({ text }) => text === PHONE_BOOK.looking)).toBe(false));
  };
  const says = () => book.content.words.at(-1)!.text;
  book.open();
  await press(PHONE_BOOK.lookUp);
  const withoutOne = says();
  for (const key of `0x${"a".repeat(39)}0`) book.key({ key } as KeyboardEvent);
  await press(PHONE_BOOK.lookUp);
  const withoutAnswer = says();
  await press(book.content.presses[0]!.name);
  const aboutIt = says();
  await press(book.content.presses[0]!.name);
  book.back();
  const isStillOpen = book.isOpen;
  book.back();
  expect({ withoutOne, withoutAnswer, aboutIt, typed: asked[0], times: asked.length, rides, indexers: data.indexers, isStillOpen, isOpen: book.isOpen }).toEqual({
    withoutOne: PHONE_BOOK.notAnAddress, withoutAnswer: "Nobody answers there.", aboutIt: PHONE_BOOK.whatToCount("Pepe"), typed: `0x${"a".repeat(39)}0`, times: 2, rides: [[found, "run"]], indexers: 1, isStillOpen: true, isOpen: false,
  });
});
