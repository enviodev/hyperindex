import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { MachineSounds } from "../src/play/machines/machine.ts";
import { PictureCopier } from "../src/play/machines/picture-copier.ts";

const DT = 1 / 30;
const silent = new Proxy({}, { get: () => () => {} }) as MachineSounds;
/** A canvas on which nothing is seen. */
const pen = new Proxy({}, { get: () => () => ({ width: 1 }), set: () => true });
beforeEach(() => vi.stubGlobal("document", { fonts: { load: () => Promise.resolve() }, createElement: () => ({ getContext: () => pen }) }));
afterEach(() => vi.unstubAllGlobals());

const run = (copier: PictureCopier, seconds: number) => {
  for (let time = 0; time < seconds; time += DT) copier.update(DT);
};
const press = (copier: PictureCopier) => {
  const grip = copier.next?.grip;
  if (grip?.verb === "press") grip.onPress();
};

test("three presses make three copies, a fourth makes none, and then it shows who had the first one", async () => {
  const copier = await PictureCopier.load(silent, false);
  press(copier);
  const goes = [copier.goes];
  copier.open();
  for (let i = 0; i < 4; i++) {
    press(copier);
    run(copier, 0.6);
    goes.push(copier.goes);
  }
  const wasSettled = copier.isSettled;
  run(copier, 3);
  expect({ goes, wasSettled, isSettled: copier.isSettled, next: copier.next }).toEqual({ goes: [0, 1, 2, 3, 3], wasSettled: false, isSettled: true, next: null });
});

test("whoever leaves halfway finds every copy where whoever stayed has them", async () => {
  const [stayed, left] = [await PictureCopier.load(silent, true), await PictureCopier.load(silent, true)];
  for (const copier of [stayed, left]) {
    copier.open();
    press(copier);
    run(copier, 0.6);
  }
  for (let i = 0; i < 2; i++) {
    press(stayed);
    run(stayed, 0.6);
  }
  left.finish();
  for (const copier of [stayed, left]) run(copier, 5);
  const copiesOf = (copier: PictureCopier) => [0, 1, 2].map((i) => {
    const { visible, position, scale } = copier.give(i);
    return { visible, at: [...position.toArray(), scale.y].map((value) => Math.round(value * 1000) / 1000) };
  });
  expect(copiesOf(left)).toEqual(copiesOf(stayed));
});
