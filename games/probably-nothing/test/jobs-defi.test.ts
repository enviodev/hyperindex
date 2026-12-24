import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Grip } from "../src/play/hands.ts";
import { LemonPool, lemonsFor } from "../src/play/machines/lemon-pool.ts";
import type { MachineSounds } from "../src/play/machines/machine.ts";
import { paperOnly } from "./paper-only.ts";

const DT = 1 / 30;
const silent = new Proxy({}, { get: () => () => {} }) as MachineSounds;
beforeEach(paperOnly);
afterEach(() => vi.unstubAllGlobals());

const run = (pool: LemonPool, seconds: number) => {
  for (let time = 0; time < seconds; time += DT) pool.update(DT);
};
/** What hands do with a yam that is let go over the pan. */
const drop = (grip: Grip) => {
  if (grip.verb !== "carry") return;
  const [pan] = grip.sockets;
  pan!.on.attach(grip.object);
  grip.object.position.copy(pan!.at);
  grip.onDrop(pan!, new THREE.Vector3());
};
const placesOf = (pool: LemonPool) => pool.group.children.map(({ position }) => position.toArray().map((value) => Math.round(value * 100) / 100 + 0));

test("the same yam buys fewer lemons every time", () => {
  expect([0, 1, 2].map(lemonsFor)).toEqual([4, 2, 1]);
});

test("nothing can be bought while it is paying, and it is over by itself", async () => {
  const pool = await LemonPool.load(silent, false);
  const log: { mayBuy: boolean; whileItPays: boolean; seconds: number }[] = [];
  pool.open();
  for (let go = 0; go < 3; go++) {
    const task = pool.next;
    if (task) drop(task.grip);
    const whileItPays = pool.next !== null;
    let seconds = 0;
    while (!pool.next && !pool.isSettled && seconds < 20) {
      run(pool, DT / 2);
      seconds += DT;
    }
    log.push({ mayBuy: task !== null, whileItPays, seconds: Math.round(seconds) });
  }
  expect({ log, goes: pool.goes, isSettled: pool.isSettled }).toEqual({
    log: [{ mayBuy: true, whileItPays: false, seconds: 1 }, { mayBuy: true, whileItPays: false, seconds: 1 }, { mayBuy: true, whileItPays: false, seconds: 4 }],
    goes: 3,
    isSettled: true,
  });
});

test("whoever leaves halfway, and whoever doesn't wait for a lemon to land, finds as many of each in every place as whoever took their time", async () => {
  const [patient, quick, left] = [await LemonPool.load(silent, true), await LemonPool.load(silent, true), await LemonPool.load(silent, true)];
  for (const pool of [patient, quick, left]) pool.open();
  for (let go = 0; go < 3; go++) {
    drop(patient.next!.grip);
    run(patient, 5);
    drop(quick.next!.grip);
    while (!quick.next && !quick.isSettled) quick.update(DT);
  }
  drop(left.next!.grip);
  run(left, 1.2);
  left.finish();
  run(left, 3);
  const sorted = (pool: LemonPool) => placesOf(pool).map(String).sort();
  expect([sorted(quick), sorted(left)]).toEqual([sorted(patient), sorted(patient)]);
});
