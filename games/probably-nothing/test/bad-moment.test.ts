// What the game does when something breaks, or somebody leaves in the middle of it.
import { expect, test, vi } from "vitest";
import type { Game as GameClass } from "../src/game.ts";

const element: unknown = new Proxy({}, { get: (_, name) => (name === "then" ? undefined : () => element), set: () => true });
vi.stubGlobal("location", Object.assign(new URL("http://localhost/"), { reload() {} }));
vi.stubGlobal("document", { querySelector: () => element, createElement: () => element, addEventListener() {}, hidden: false });
vi.stubGlobal("matchMedia", () => ({ matches: false }));
vi.stubGlobal("addEventListener", () => {});
vi.stubGlobal("window", globalThis);
const { Game } = await import("../src/game.ts");
const { Ride } = await import("../src/ride/ride.ts");

type Inside = Record<string, unknown> & { frame(now: number): void; fallDown(next: unknown): Promise<unknown>; falls(card: string, back: unknown): void; keepWay(): void; endWay(): void; visitCabin(way: unknown): Promise<unknown> };
const gameWith = (parts: object) => Object.assign(Object.create((Game as unknown as typeof GameClass).prototype) as Inside, parts);

test("what breaks in a place takes neither the picture nor the way out with it", () => {
  const complaints = vi.spyOn(console, "error").mockImplementation(() => {});
  const frames: ((now: number) => void)[] = [];
  vi.stubGlobal("requestAnimationFrame", (frame: (now: number) => void) => frames.push(frame));
  let [pictures, wentHome] = [0, 0];
  const game = gameWith({
    last: 0, tempo: 1, unseen: 0, brokenFor: 0, place: {}, curtain: { covers: false, render() {} }, leaveBroken: () => wentHome++,
    step: () => {
      throw new TypeError("One thing in the hall broke.");
    },
    services: { input: { endFrame() {} }, gfx: { render: () => pictures++ } },
  });
  frames.push((now) => game.frame(now));
  for (let index = 1; index <= 100; index++) frames.shift()!(index * 16);
  expect({ pictures, wentHome, complaints: complaints.mock.calls.length }).toEqual({ pictures: 100, wentHome: 1, complaints: 1 });
  complaints.mockRestore();
});

test("a card is never shown for another fall that somebody walked away from", async () => {
  const shown: string[] = [];
  const data = { cards: [] as string[], heard: [], showing: null, completed: [] };
  const game = gameWith({
    hasBegun: true, nextCard: null, curtain: { covers: true }, place: null, desktop: null, openCard: null, onCloth: null,
    services: { save: { data, write() {} }, audio: { play() {}, gateMusic() {}, setWind() {}, creak() {} }, talk: { hush() {} }, voices: { prepare() {} } },
    pageOf: (card: string) => ({ open: async () => (shown.push(card), "home"), remove() {} }),
  });
  game.falls("yams", { to: "ride", ride: "defi", hall: 5 });
  await game.fallDown({ card: "stayed-up", back: { to: "room", beside: null } });
  expect(shown).toEqual(["stayed-up"]);
});

test("a ride of the story is kept at every hall, until it ends", () => {
  let writes = 0;
  const data = { onTheWay: null as unknown };
  const place = Object.create(Ride.prototype) as object;
  let hall = 3;
  Object.defineProperty(place, "hallIndex", { get: () => hall });
  const game = gameWith({ place, way: "defi", services: { save: { data, write: () => writes++ } } });
  const kept = [3, 3, 4].map((index) => ((hall = index), game.keepWay(), structuredClone(data.onTheWay)));
  game.endWay();
  game.keepWay();
  expect({ kept, after: data.onTheWay, writes }).toEqual({ kept: [3, 3, 4].map((hall) => ({ to: "ride", ride: "defi", hall })), after: null, writes: 3 });
});
