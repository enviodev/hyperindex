import { readFileSync } from "node:fs";
import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { RecordedRun } from "../shared/recording.ts";
import type { MachineSounds } from "../src/play/machines/machine.ts";
import { PatientReader, readBy, RECORDED } from "../src/play/machines/patient-reader.ts";
import { paperOnly } from "./paper-only.ts";

const DT = 1 / 30;
const silent = new Proxy({}, { get: () => () => {} }) as MachineSounds;
beforeEach(paperOnly);
afterEach(() => vi.unstubAllGlobals());

const ask = ({ next }: PatientReader) => {
  if (next?.do !== "carry" || next.grip.verb !== "carry") return;
  next.to.on.attach(next.grip.object);
  next.grip.object.position.copy(next.to.at);
  next.grip.onDrop(next.to, new THREE.Vector3());
};
const until = (reader: PatientReader, isTrue: () => boolean) => {
  let seconds = 0;
  for (; !isTrue() && seconds < 60; seconds += DT) reader.update(DT);
  return Math.round(seconds * 10) / 10;
};

test("what it counts is what the recorded indexer counted", () => {
  const { frames } = (JSON.parse(readFileSync(new URL("../public/data/indexers.json", import.meta.url), "utf8")) as Record<string, RecordedRun>)["letters-101"]!;
  const recorded = frames.slice(1).map(([at, , block, letters]) => [at, block, Number(letters)]);
  expect({ recorded, start: readBy(0), end: readBy(1) }).toEqual({ recorded: RECORDED, start: { boxes: 0, letters: 0 }, end: { boxes: 14_230_000, letters: 25_771 } });
});

test("one pile is asked once, and then everybody has an answer at once", async () => {
  const reader = await PatientReader.load(silent, false);
  ask(reader);
  const tooEarly = reader.isAsked;
  reader.open();
  const refused = until(reader, () => reader.next !== null);
  ask(reader);
  const mayAskAgain = reader.next !== null;
  const reads = until(reader, () => reader.knows);
  const first = until(reader, () => reader.answered === 1);
  const others = until(reader, () => reader.answered === 3);
  until(reader, () => reader.isOver);
  expect({ tooEarly, mayAskAgain, refused: refused < 5, isSlowOnce: reads > 5, first: first < 1, othersAtOnce: others < 1, answered: reader.answered }).toEqual({ tooEarly: false, mayAskAgain: false, refused: true, isSlowOnce: true, first: true, othersAtOnce: true, answered: 3 });
});

test("whoever goes on without asking leaves everybody with an answer", async () => {
  const left = async (after: number) => {
    const reader = await PatientReader.load(silent, true);
    let said = 0;
    reader.onLonely = () => said++;
    reader.open();
    for (let time = 0; time < after; time += DT) reader.update(DT);
    reader.finish();
    for (let time = 0; time < 1; time += DT) reader.update(DT);
    return { answered: reader.answered, next: reader.next, isOver: reader.isOver, said };
  };
  const done = { answered: 3, next: null, isOver: true, said: 0 };
  expect([await left(0.5), await left(3.6), await left(8)]).toEqual([done, done, done]);
});
