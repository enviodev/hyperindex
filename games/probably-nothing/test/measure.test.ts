// The rulers of test/whole/ measure what they say: each is held to a picture that is known.
import sharp from "sharp";
import * as THREE from "three";
import { expect, test } from "vitest";
import { whereTheyAreNow } from "./shared/misplaced.ts";
import { flashesIn, inkOf, largestPatch, measure, stairsIn } from "./whole/measure.ts";

const drawn = (shapes: string) => sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect width="400" height="300" fill="#fff6e4"/>${shapes}</svg>`)).png().toBuffer();
const star = (rendering: string) => `<g shape-rendering="${rendering}" fill="#2a1a1c"><path d="M40 260 L150 20 L190 250 Z M210 40 L390 90 L330 280 Z"/><circle cx="180" cy="150" r="40"/></g>`;

test("tells smooth edges from stairs", async () => {
  const [smooth, jagged] = await Promise.all(["geometricPrecision", "crispEdges"].map(async (rendering) => stairsIn(await drawn(star(rendering!)))));
  expect({ smooth: smooth!.share < 0.05, jagged: jagged!.share > 0.6 }).toEqual({ smooth: true, jagged: true });
});

test("tells a flat wall and a burnt one from a drawn one", async () => {
  const [flat, white] = await Promise.all([drawn(`<rect y="100" width="400" height="200" fill="#e09040"/>`), drawn(`<rect width="200" height="300" fill="#ffffff"/>`)]);
  expect({ isFlat: (await largestPatch(flat!)) > 0.6, burntOut: Math.round((await measure(white!)).burntOut * 100) }).toEqual({ isFlat: true, burntOut: 50 });
});

test("tells a hall with a sunbeam from one that is lit evenly", async () => {
  const [even, sunny] = await Promise.all([drawn(`<rect width="400" height="300" fill="#a07060"/>`), drawn(`<rect width="400" height="300" fill="#a07060"/><path d="M300 0 L400 0 L200 300 L60 300 Z" fill="#ffe0a0"/>`)]);
  expect([(await measure(even!)).sunniness, (await measure(sunny!)).sunniness]).toEqual([0, 101]);
});

test("holds ink against its own paper, and not against the dark edge of a tag or what is behind it", async () => {
  const line = [{ x: 110, y: 122 }, { x: 290, y: 122 }, { x: 290, y: 150 }, { x: 110, y: 150 }];
  const tag = (ink: string) => drawn(`<rect width="400" height="300" fill="#401818"/><rect x="100" y="116" width="200" height="40" fill="#fbf0d6" stroke="#1a0c10" stroke-width="4"/><g fill="${ink}">${Array.from({ length: 9 }, (_, i) => `<rect x="${116 + i * 20}" y="125" width="4" height="22"/>`).join("")}</g>`);
  const [bleached, dark] = await Promise.all(["#d8b890", "#3a2f28"].map(async (ink) => inkOf(await tag(ink), line)));
  expect({ bleached: bleached! < 2, dark: dark! > 8 }).toEqual({ bleached: true, dark: true });
});

test("counts flashes, and one that swells once in two seconds as no more than one", () => {
  const seconds = Array.from({ length: 40 }, (_, i) => i / 10);
  const wave = (times: number, strong: number) => seconds.map((at) => 0.4 + strong * Math.sin(at * times * Math.PI * 2));
  expect({ still: flashesIn(wave(0, 0.2), 0.1), slow: flashesIn(wave(0.4, 0.2), 0.1), weak: flashesIn(wave(3, 0.04), 0.1), fast: flashesIn(wave(3, 0.2), 0.1), flickers: flashesIn(wave(3, 0.04), 0.1, 0.01) }).toEqual({ still: 0, slow: 1, weak: 0, fast: 3, flickers: 3 });
});

test("a ray meets a duck that has gone somewhere else since the last one", () => {
  const ducks = new THREE.InstancedMesh(new THREE.SphereGeometry(1), new THREE.MeshBasicMaterial(), 1);
  const meets = (x: number): boolean => new THREE.Raycaster(new THREE.Vector3(x, 0, 5), new THREE.Vector3(0, 0, -1)).intersectObject(ducks).length > 0;
  ducks.setMatrixAt(0, new THREE.Matrix4());
  const before = meets(0);
  ducks.setMatrixAt(0, new THREE.Matrix4().makeTranslation(40, 0, 0));
  const byItself = meets(40);
  whereTheyAreNow([ducks]);
  expect({ before, byItself, now: meets(40) }).toEqual({ before: true, byItself: false, now: true });
});
