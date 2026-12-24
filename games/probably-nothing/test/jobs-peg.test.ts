import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { MachineSounds } from "../src/play/machines/machine.ts";
import { COINS_PROMISED, COINS_THERE, PromiseCupboard } from "../src/play/machines/promise-cupboard.ts";

const DT = 1 / 30;
const silent = new Proxy({}, { get: () => () => {} }) as MachineSounds;
/** A canvas on which nothing is seen. */
const pen = new Proxy({}, { get: () => () => ({ width: 1 }), set: () => true });
beforeEach(() => vi.stubGlobal("document", { fonts: { load: () => Promise.resolve() }, createElement: () => ({ getContext: () => pen }) }));
afterEach(() => vi.unstubAllGlobals());

const run = (cupboard: PromiseCupboard, seconds: number) => {
  for (let time = 0; time < seconds; time += DT) cupboard.update(DT);
};
const pull = (cupboard: PromiseCupboard) => {
  const [door] = cupboard.grips;
  if (!door?.enabled || door.verb !== "pull") return;
  door.onMove?.(1);
  door.onDone?.();
};

test("the door can be pulled once the tray hangs still, stays open, and shows far less than was promised", async () => {
  const cupboard = await PromiseCupboard.load(silent);
  pull(cupboard);
  const tooEarly = cupboard.isOpen;
  cupboard.open();
  pull(cupboard);
  run(cupboard, 3);
  cupboard.open();
  expect({ tooEarly, isOpen: cupboard.isOpen, shown: cupboard.shown, mayPullAgain: cupboard.grips[0]!.enabled, coins: [COINS_THERE, COINS_PROMISED] }).toEqual({ tooEarly: false, isOpen: true, shown: 1, mayPullAgain: false, coins: [3, 15] });
});

test("the ball stays on the door all the way round", async () => {
  const cupboard = await PromiseCupboard.load(silent);
  const [door] = cupboard.grips;
  if (door?.verb !== "pull") throw new Error("There is no door.");
  const ends = [0, 1].map((t) => door.path(t).distanceTo(new THREE.Vector3(...door.object.parent!.position)));
  expect(ends[1]).toBeCloseTo(ends[0]!);
});
