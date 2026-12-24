import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { SixPlaces } from "../src/play/machines.ts";
import { paperOnly } from "./paper-only.ts";

const DT = 1 / 30;
beforeEach(paperOnly);
afterEach(() => vi.unstubAllGlobals());

async function machine() {
  const sounds = new Proxy({}, { get: () => () => {} }) as Parameters<typeof SixPlaces.load>[0];
  const made = await SixPlaces.load(sounds, 4_680_024);
  const wait = (seconds: number) => {
    for (let i = 0; i < seconds / DT; i++) made.update(DT);
  };
  /** Puts the next button under the envelope, as hands would. */
  const pay = () => {
    const { grip, to } = made.next!;
    if (grip.verb !== "carry" || !to.accepts(grip)) return;
    to.on.attach(grip.object);
    grip.object.position.copy(to.at);
    grip.onDrop(to, new THREE.Vector3());
  };
  const now = () => ({ bid: made.bid, aboard: made.aboard, canPay: made.next !== null });
  return { made, wait, pay, now };
}

test("the envelope gets the last place once it pays more than the cat in it, and not when it pays as much", async () => {
  const { made, wait, pay, now } = await machine();
  const seen = [now()];
  made.open();
  wait(3);
  seen.push(now());
  pay();
  wait(2);
  seen.push(now());
  pay();
  wait(2);
  seen.push(now());
  wait(4);
  expect({ seen, isOver: made.isOver }).toEqual({
    seen: [
      { bid: 1, aboard: ["cat 5", "cat 4", "cat 4", "cat 3", "cat 3"], canPay: false },
      { bid: 1, aboard: ["cat 5", "cat 4", "cat 4", "cat 3", "cat 3", "cat 2"], canPay: true },
      { bid: 2, aboard: ["cat 5", "cat 4", "cat 4", "cat 3", "cat 3", "cat 2"], canPay: true },
      { bid: 3, aboard: ["cat 5", "cat 4", "cat 4", "cat 3", "cat 3", "envelope 3"], canPay: false },
    ],
    isOver: true,
  });
});

test("somebody who goes on without it leaves the box gone, whatever was in the air", async () => {
  const left = async (after: number) => {
    const { made, wait, now } = await machine();
    made.open();
    wait(after);
    made.finish();
    wait(1);
    return { ...now(), isOver: made.isOver };
  };
  const gone = { bid: 3, aboard: ["cat 5", "cat 4", "cat 4", "cat 3", "cat 3", "envelope 3"], canPay: false, isOver: true };
  expect([await left(0.4), await left(1.2), await left(3)]).toEqual([gone, gone, gone]);
});
