import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { MarbleTower } from "../src/play/machines.ts";
import { paperOnly } from "./paper-only.ts";

const DT = 1 / 30;
beforeEach(paperOnly);
afterEach(() => vi.unstubAllGlobals());

async function machine() {
  const sounds = new Proxy({}, { get: () => () => {} }) as Parameters<typeof MarbleTower.load>[0];
  const made = await MarbleTower.load(sounds);
  const wait = (seconds: number) => {
    for (let i = 0; i < seconds / DT; i++) made.update(DT);
  };
  /** Lets go of it over a place, as hands would. */
  const drop = (id: string, socket: string) => {
    const grip = made.grips.find((grip) => grip.id === id)!;
    const to = made.sockets.find(({ id }) => id === socket)!;
    if (grip.verb !== "carry" || !grip.enabled || !to.accepts(grip)) return false;
    to.on.attach(grip.object);
    grip.object.position.copy(to.at);
    grip.onDrop(to, new THREE.Vector3());
    return true;
  };
  /** Bells, marbles that can be seen, and what it says it has paid. */
  const books = () => ({ rung: made.rung, out: made.out, paid: made.paid });
  return { made, wait, drop, books };
}

test("one ball rings three bells and gets three marbles before one is written down", async () => {
  const { made, wait, drop, books } = await machine();
  made.open();
  drop("ball", "funnel");
  const seen = [books()];
  for (let i = 0; i < 14 / DT; i++) {
    wait(DT);
    const now = books();
    if (JSON.stringify(now) !== JSON.stringify(seen.at(-1))) seen.push(now);
  }
  expect({ seen, isOver: made.isOver, canTake: made.grips[0]!.enabled }).toEqual({
    seen: [{ rung: 0, out: 0, paid: 0 }, { rung: 1, out: 0, paid: 0 }, { rung: 1, out: 1, paid: 0 }, { rung: 2, out: 1, paid: 0 }, { rung: 2, out: 2, paid: 0 }, { rung: 3, out: 2, paid: 0 }, { rung: 3, out: 3, paid: 0 }, { rung: 3, out: 3, paid: 1 }],
    isOver: true,
    canTake: false,
  });
});

test("a ball in the mouth or in the cup comes back, and nothing has been paid for it", async () => {
  const played = async (where: string) => {
    const { made, wait, drop, books } = await machine();
    const before = drop("ball", where);
    made.open();
    drop("ball", where);
    wait(0.5);
    const canTake = made.grips[0]!.enabled;
    wait(3);
    return { before, canTake, back: made.grips[0]!.enabled, isSeen: made.grips[0]!.object.visible, ...books() };
  };
  const back = { before: false, canTake: false, back: true, isSeen: true, rung: 0, out: 0, paid: 0 };
  expect([await played("mouth"), await played("cup")]).toEqual([back, back]);
});

test("somebody who goes on without it leaves it as it would have ended, on the third lap or in the mouth too", async () => {
  const left = async (where: string, after: number) => {
    const { made, wait, drop, books } = await machine();
    made.open();
    drop("ball", where);
    wait(after);
    made.finish();
    wait(1);
    return { ...books(), isSeen: made.grips[0]!.object.visible, canTake: made.grips[0]!.enabled, isOver: made.isOver };
  };
  const done = { rung: 3, out: 3, paid: 1, isSeen: true, canTake: false, isOver: true };
  expect([await left("funnel", 3), await left("mouth", 0.3)]).toEqual([done, done]);
});
