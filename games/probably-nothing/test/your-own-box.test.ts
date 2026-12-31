// What somebody has brought home goes into the box that is still empty, and is there when they come back.
import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Grip } from "../src/play/hands.ts";
import type { MachineSounds } from "../src/play/machines/machine.ts";
import { NextBox, type Player, STORY_RIDES, type StoryRide, TAG, tagLines, thingsFor } from "../src/play/machines/next-box.ts";
import { PAGES } from "../src/story/pages.ts";
import { widthOf } from "./model/font-widths.ts";
import { paperOnly } from "./paper-only.ts";

vi.mock("../src/world/assets.ts", async (original) => ({ ...(await original<object>()), place: async () => new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.09, 0.09).translate(0, 0.045, 0)) }));
beforeEach(paperOnly);
afterEach(() => vi.unstubAllGlobals());

const silent = new Proxy({}, { get: () => () => {} }) as MachineSounds;
const nobody: Player = { keepsakes: [], read: 0, put: null, verdict: null };
const run = (row: NextBox, seconds: number) => {
  for (let time = 0; time < seconds; time += 1 / 30) row.update(1 / 30);
};
const SETS = Array.from({ length: 2 ** STORY_RIDES.length }, (_, bits) => STORY_RIDES.filter((_, i) => bits & (1 << i)));

test("whatever anybody has brought home, they are offered one thing from each part of the story, their own where they have any, and none of it is in a box already", () => {
  const wrong: string[] = [];
  for (const keepsakes of SETS) for (let seed = 0; seed < 12; seed++) for (const put of [null, ...keepsakes.slice(0, 1)]) {
    const { offered, before } = thingsFor(keepsakes, seed, put);
    const own = [0, 4, 8].map((from) => STORY_RIDES.slice(from, from + 4).filter((ride) => keepsakes.includes(ride)));
    const isRight = offered.every((ride, i) => Math.floor(STORY_RIDES.indexOf(ride) / 4) === i && (own[i]!.length === 0 || own[i]!.includes(ride)));
    if (!isRight || (put && !offered.includes(put)) || new Set([...offered, ...before]).size !== 11) wrong.push(`${keepsakes.join()} ${seed} ${put}`);
  }
  expect(wrong).toEqual([]);
});

test("friends who have all twelve seldom have the same three", () => {
  const all = new Set(Array.from({ length: 12 }, (_, seed) => thingsFor(STORY_RIDES, seed, null).offered.join()));
  expect(all.size).toBeGreaterThanOrEqual(4);
});

const inTheBox = (row: NextBox): string[] => row.offers.filter(({ object }) => object.parent !== row.group).map(({ id }) => id);
test("each of the twelve is still in the box for somebody who comes back, whichever of the three it was", async () => {
  const there: Record<string, string[]> = {};
  for (const ride of STORY_RIDES) {
    let put: StoryRide | null = null;
    const first = new NextBox(silent, await NextBox.make(), { ...nobody, keepsakes: [ride] });
    first.onPut = (thing) => (put = thing);
    first.open();
    first.offers.find(({ id }) => id === `first-${ride}`)!.onDrop(first.sockets[0]!, new THREE.Vector3());
    run(first, 1.5);
    // They have brought home a few more since then.
    const later = new NextBox(silent, await NextBox.make(), { ...nobody, keepsakes: STORY_RIDES, read: 5, put });
    later.fill();
    there[ride] = [...inTheBox(first), ...inTheBox(later)];
    first.dispose();
    later.dispose();
  }
  expect(there).toEqual(Object.fromEntries(STORY_RIDES.map((ride) => [ride, [`first-${ride}`, `first-${ride}`]])));
}, 60_000);

test("all twelve go through the hole, and what each of them showed is written on its card in letters that fit", async () => {
  const wrong: string[] = [];
  for (const keepsakes of [STORY_RIDES, ...STORY_RIDES.map((ride) => [ride])]) {
    const row = new NextBox(silent, await NextBox.make(), { ...nobody, keepsakes });
    for (const { id, object } of row.offers) {
      const { x, y } = new THREE.Box3().setFromObject(object).getSize(new THREE.Vector3());
      if (Math.max(x, y) > 0.29 || Math.max(x, y) < 0.08) wrong.push(`${id} is ${x.toFixed(2)} by ${y.toFixed(2)} m`);
    }
    row.dispose();
  }
  for (const ride of STORY_RIDES) {
    const lines = tagLines(PAGES[ride]!.found!);
    const widest = Math.max(...lines.map((text) => widthOf(text, `400 ${TAG.letters}px "Patrick Hand"`))) / 1000;
    if (lines.length > TAG.lines || widest > TAG.width - 0.01) wrong.push(`"${lines.join(" / ")}" is ${widest.toFixed(3)} m wide`);
  }
  expect(wrong).toEqual([]);
}, 60_000);

test("a box answers whoever touches it: what is in it hops, and it has a sound of its own", async () => {
  const heard: string[] = [];
  const sounds = new Proxy({}, { get: (_, name) => (...given: unknown[]) => void heard.push(`${String(name)} ${given.join()}`) }) as MachineSounds;
  const row = new NextBox(sounds, await NextBox.make(), nobody);
  row.fill();
  const boxes = row.grips.filter((grip): grip is Extract<Grip, { verb: "press" }> => grip.verb === "press");
  const hops = boxes.map((grip) => {
    grip.onPress();
    const things = () => boxes.map(({ object }) => object.children.map(({ position: { y } }) => y));
    const before = things();
    run(row, 0.2);
    const moved = things().flatMap((box, i) => (box.some((y, j) => y - before[i]![j]! > 0.05) ? [i] : []));
    run(row, 1);
    return moved;
  });
  expect({ hops, different: new Set(heard).size }).toEqual({ hops: boxes.map((_, i) => [i]), different: 9 });
});

test("whoever comes back without having said what it was finds nothing before the two labels, whichever of the three they put in", async () => {
  const seen: Record<string, boolean> = {};
  for (const put of ["genesis", "peg", "locks"] as const) {
    const row = new NextBox(silent, await NextBox.make(), { ...nobody, keepsakes: ["genesis", "peg", "locks"], put });
    row.fill();
    row.hangAsBefore();
    // As far to the right as the labels go, nothing stands on the stool any more.
    seen[put] = row.offers.every(({ object }) => object.parent !== row.group || object.position.x < -0.8);
    row.dispose();
  }
  expect(seen).toEqual({ genesis: true, peg: true, locks: true });
});
