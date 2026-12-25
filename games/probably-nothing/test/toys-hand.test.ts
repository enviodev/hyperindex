// A toy in the hand, the tray it lies in, the test about secrets, and what happens once all of them are found.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { CARD_SIZES } from "../src/collapse/draw-card.ts";
import { FEELS, facing, Turning } from "../src/toys/feel.ts";
import { hasThemAll, rowsFor } from "../src/toys/full-set.ts";
import { MASKS } from "../src/toys/masks.ts";
import { Mane } from "../src/toys/mane.ts";
import { linesFor, type TagPlace } from "../src/toys/paper-tags.ts";
import { secretsLayout, SecretsRun, wrapped } from "../src/toys/secrets-in-hand.ts";
import { FIRST_WORDS, HONEST_ONE, SITUATIONS } from "../src/toys/secrets-test.ts";
import { handLayout } from "../src/toys/toy-in-hand.ts";
import { TOYS } from "../src/toys/toys.ts";
import { trayLayout } from "../src/toys/tray.ts";
import { readFileSync, readdirSync } from "node:fs";
import * as THREE from "three";
import { paperOnly } from "./paper-only.ts";

beforeEach(paperOnly);
afterEach(() => vi.unstubAllGlobals());

/** Width by height in the pixels a finger is measured in: a computer, a small one, a tablet, a phone both ways, and the smallest. */
const SCREENS = [[1280, 720], [1024, 768], [820, 1180], [390, 844], [844, 390], [320, 568]] as const;
const FRAME = 1 / 60;
const turnsAfter = (id: keyof typeof FEELS, seconds: number): number => {
  const turning = new Turning(FEELS[id], false);
  // As a hand flicks it: a third of the picture in a fifth of a second.
  for (let t = 0; t < 0.2; t += FRAME) {
    turning.drag(0.33 / 12, 0, FRAME);
    turning.update(FRAME, true);
  }
  for (let t = 0; t < seconds; t += FRAME) turning.update(FRAME, false);
  return turning.yaw;
};
const isOff = ({ x, y, width, height }: { x: number; y: number; width: number; height: number }, aspect: number) => Math.abs(x) + width / 2 > aspect / 2 + 1e-6 || Math.abs(y) + height / 2 > 0.5 + 1e-6;
const overlap = (one: TagPlace, other: TagPlace) => Math.abs(one.x - other.x) < (one.width + other.width) / 2 - 1e-6 && Math.abs(one.y - other.y) < (one.height + other.height) / 2 - 1e-6;
/** What is wrong with these on that screen: off the picture, too small for a finger, or one on another. */
const wrongWith = (tags: readonly TagPlace[], [width, height]: readonly [number, number]): string[] => tags.flatMap((tag, i) => [
  ...(isOff(tag, width / height) ? [`${width}x${height}: ${i} is off the picture`] : []),
  // 24 is the least that WCAG 2.5.8 asks for.
  ...(tag.height * height < 24 ? [`${width}x${height}: ${i} is ${Math.round(tag.height * height)} high`] : []),
  ...tags.slice(i + 1).flatMap((other) => (overlap(tag, other) ? [`${width}x${height}: ${i} is on another`] : [])),
]);

test("a flick turns a sock most of the way round, and the cube hardly", () => {
  expect([turnsAfter("sock", 2) > 3, Math.abs(turnsAfter("cube", 2)) < 0.7]).toEqual([true, true]);
});

test("turned round, every toy shows its secret within two seconds, and no toy shows it before", () => {
  const wrong = TOYS.flatMap(({ id, secret }) => {
    const seenAfter = (turns: boolean) => {
      const turning = new Turning(FEELS[id], false);
      const { yaw, tilt } = facing(secret.faces);
      for (let t = 0; t < 2.4; t += FRAME) {
        if (turns) turning.turnTo(yaw, tilt);
        turning.update(FRAME, false);
        if (turning.hasShown(secret.faces, FRAME)) return true;
      }
      return false;
    };
    return [...(seenAfter(true) ? [] : [`${id} hides it`]), ...(seenAfter(false) ? [`${id} shows it at once`] : [])];
  });
  expect(wrong).toEqual([]);
});

test("with less motion a toy is where it is turned to at once, and never runs on", () => {
  const turning = new Turning(FEELS.sock, true);
  turning.drag(0.2, 0, FRAME);
  turning.update(FRAME, true);
  const at = turning.yaw;
  for (let i = 0; i < 60; i++) turning.update(FRAME, false);
  expect([at, turning.yaw]).toEqual([1, 1]);
});

test("whatever is pressed is on the picture, big enough and by itself on every screen, and the card with it", () => {
  const wrong = SCREENS.flatMap((screen) => {
    const aspect = screen[0] / screen[1];
    const { tagsAlone, tagsBeside, card, shape } = handLayout(aspect);
    const paper = { ...card, height: (card.width * CARD_SIZES[shape].height) / CARD_SIZES[shape].width, letters: 0 };
    const test = secretsLayout(aspect);
    return [
      ...wrongWith(tagsAlone, screen), ...wrongWith([paper, ...tagsBeside], screen), ...wrongWith([test.words, ...test.choices, test.notNow], screen), ...wrongWith([test.words, ...test.hiding.tags, test.notNow], screen),
      ...[1, 5, TOYS.length].flatMap((count) => {
        const { places, words, tags } = trayLayout(aspect, count);
        return wrongWith([...places.map(({ x, y, size }) => ({ x, y, width: size, height: size, letters: 0 })), words, ...tags], screen);
      }),
    ];
  });
  expect(wrong).toEqual([]);
});

test("a tag breaks its words in two only when they get much bigger that way", () => {
  const at = { width: 0.29, height: 0.09, letters: 0.04 };
  expect([linesFor("Hang up", at).lines, linesFor("Put one in the biscuit tin", at).lines]).toEqual([["Hang up"], ["Put one in the", "biscuit tin"]]);
});

test("the test is over after each right choice, wrong ones change nothing, and none can be done twice", () => {
  const run = new SecretsRun();
  const told: unknown[] = [[run.step, run.choose("hang-up")]];
  const choose = (id: string) => {
    const outcome = run.choose(id);
    told.push([run.step, id, outcome && outcome.isOver]);
    if (outcome?.isOver) run.goOn();
  };
  run.goOn();
  for (const id of ["read", "read", "hang-up", "post", "shut", "telephone", "tin", "tin", "window-sill", "grandma"]) choose(id);
  told.push(run.step);
  expect(told).toEqual([
    ["first-words", null],
    ["situation", "read", false], ["situation", "read", false], ["situation", "hang-up", true],
    ["situation", "post", false], ["situation", "shut", true],
    ["situation", "telephone", false], ["situation", "tin", false], ["situation", "tin", null], ["situation", "window-sill", false], ["situation", "grandma", true],
    "honest-one",
  ]);
});

test("everything the test says can be read on a phone, and is over in a minute", () => {
  const { words } = secretsLayout(390 / 844);
  const said = [FIRST_WORDS, ...SITUATIONS.flatMap(({ asks, learnt, choices }) => [asks, learnt, ...choices.map(({ then }) => then)]), ...Object.values(HONEST_ONE)];
  const seconds = [FIRST_WORDS, ...SITUATIONS.flatMap(({ asks, learnt, choices }) => [asks, learnt, ...choices.filter(({ isRight }) => isRight).map(({ then }) => then)]), ...Object.values(HONEST_ONE)].reduce((sum, text) => sum + Math.max(2, text.length / 19), 0);
  expect({ tooSmall: said.filter((text) => wrapped(text, words.width, words.height, words.letters).size * 844 < 18), isUnderAMinute: seconds < 60 }).toEqual({ tooSmall: [], isUnderAMinute: true });
});

test("nothing among the toys can be typed or spoken into", () => {
  const folder = new URL("../src/toys/", import.meta.url);
  const asks = /createElement\("(input|textarea|select|form)"|contentEditable|<input|getUserMedia|SpeechRecognition|clipboard\.read|prompt\(/;
  expect(readdirSync(folder).filter((file) => file.endsWith(".ts") && asks.test(readFileSync(new URL(file, folder), "utf8")))).toEqual([]);
});

test("a tray has a place for each toy that is there, and none for one that isn't", () => {
  expect(SCREENS.flatMap(([width, height]) => [0, 1, 7, 15].map((count) => trayLayout(width / height, count).places.length))).toEqual(SCREENS.flatMap(() => [0, 1, 7, 15]));
});

test("everybody rides once every toy is found, with or without the masks, and everybody is on the photograph", () => {
  const ids = TOYS.map(({ id }) => id);
  expect([hasThemAll(new Set(ids)), hasThemAll(new Set([...ids.slice(1), ...MASKS.map(({ id }) => id)])), rowsFor(16, false), rowsFor(16, true)]).toEqual([true, false, [6, 5, 5], [4, 4, 4, 4]]);
});

test("hair goes with the comb, falls back, and is tidier afterwards", () => {
  const mane = new Mane([{ root: [0, 0.1, 0], out: [1, 0.4, 0], long: 0.1, thick: 0.01, color: "#b5553a" }], [{ at: [0, 0.04, 0], radius: 0.04 }], "test");
  const tip = () => new THREE.Vector3().fromBufferAttribute(mane.mesh.geometry.getAttribute("position"), mane.mesh.geometry.getAttribute("position").count - 1);
  for (let i = 0; i < 120; i++) mane.update(FRAME);
  const [rest, by] = [tip(), new THREE.Vector3(0.004, -0.001, 0)];
  let went = 0;
  for (let i = 0; i < 12; i++) went += mane.stroke(tip(), by);
  mane.update(FRAME);
  const pulled = tip().distanceTo(rest);
  for (let i = 0; i < 240; i++) mane.update(FRAME);
  expect({ went, isPulled: pulled > 0.02, isBack: tip().distanceTo(rest) < pulled, isTidier: mane.tidiness > 0.1 }).toEqual({ went: 12, isPulled: true, isBack: true, isTidier: true });
});
