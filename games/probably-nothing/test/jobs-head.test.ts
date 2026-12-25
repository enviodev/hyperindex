import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { RecordedRun } from "../shared/recording.ts";
import { boxesBy, JackInTheBox, RECORDED } from "../src/play/machines/jack-in-the-box.ts";
import type { MachineSounds } from "../src/play/machines/machine.ts";
import { paperOnly } from "./paper-only.ts";

const DT = 1 / 30;
const silent = new Proxy({}, { get: () => () => {} }) as MachineSounds;
beforeEach(paperOnly);
afterEach(() => vi.unstubAllGlobals());

const run = (box: JackInTheBox, seconds: number) => {
  for (let time = 0; time < seconds; time += DT) box.update(DT);
};
const crank = ({ grips: [grip] }: JackInTheBox) => {
  if (grip?.verb !== "pull") throw new Error("nothing to turn");
  return grip;
};
const turnRound = (box: JackInTheBox) => {
  crank(box).onMove!(1);
  crank(box).onDone();
};

test("what it counts is what the recorded indexer counted", () => {
  const { frames } = (JSON.parse(readFileSync(new URL("../public/data/indexers.json", import.meta.url), "utf8")) as Record<string, RecordedRun>)["letters-101"]!;
  const recorded = frames.slice(1).map(([at, , block]) => [at, block]);
  expect({ recorded, start: boxesBy(0), end: boxesBy(1) }).toEqual({ recorded: RECORDED, start: 0, end: 14_230_000 });
});

test("one round, and out it comes with an answer for everybody, and again when somebody shuts the lid", async () => {
  const heard: number[] = [];
  const sounds = new Proxy({}, { get: (_, name) => (note: number) => name === "tock" && heard.push(note) }) as MachineSounds;
  const box = await JackInTheBox.load(sounds, false);
  let said = 0;
  box.onLonely = () => said++;
  const tooEarly = box.next;
  box.open();
  for (const t of [0.1, 0.2, 0.3, 0.2, 0.1]) crank(box).onMove!(t);
  const tune = [...heard];
  turnRound(box);
  run(box, 2.6);
  const [answered, popped] = [box.answered, box.popped];
  const lid = box.grips[1]!;
  if (lid.enabled && lid.verb === "press") lid.onPress();
  run(box, 2.5);
  expect({ tooEarly, tune, answered, popped, afterTheLid: box.popped, isOver: box.isOver, next: box.next === null || !box.isWound, said }).toEqual({ tooEarly: null, tune: [2, 4, 2, 4, 2], answered: 3, popped: 1, afterTheLid: 2, isOver: true, next: false, said: 1 });
});

test("whoever goes on without turning leaves everybody with an answer", async () => {
  const left = async (after: number) => {
    const box = await JackInTheBox.load(silent, true);
    box.open();
    if (after > 1) turnRound(box);
    run(box, after);
    box.finish();
    run(box, 1);
    return { answered: box.answered, next: box.next, isOver: box.isOver };
  };
  const done = { answered: 3, next: null, isOver: true };
  expect([await left(0.5), await left(1.2), await left(3)]).toEqual([done, done, done]);
});
