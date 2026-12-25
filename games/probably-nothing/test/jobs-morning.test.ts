import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Socket } from "../src/play/hands.ts";
import type { MachineSounds } from "../src/play/machines/machine.ts";
import { NextBox } from "../src/play/machines/next-box.ts";
import { paperOnly } from "./paper-only.ts";

vi.mock("../src/world/assets.ts", async (original) => ({ ...(await original<object>()), place: async () => new THREE.Group() }));

const DT = 1 / 30;
const silent = new Proxy({}, { get: () => () => {} }) as MachineSounds;
beforeEach(paperOnly);
afterEach(() => vi.unstubAllGlobals());

const run = (row: NextBox, seconds: number) => {
  for (let time = 0; time < seconds; time += DT) row.update(DT);
};
/** What `Hands` asks before it lets anything catch. */
const takes = ({ sockets: [box], grips }: NextBox) => grips.map((grip) => (box as Socket).accepts(grip));

test("one thing goes in the empty box, and then there is another empty one, until somebody else goes, and another", async () => {
  const row = new NextBox(silent, await NextBox.make(), 100);
  run(row, 1);
  const closed = takes(row);
  row.open();
  const open = takes(row);
  const [first, key] = row.grips;
  first!.onDrop(row.sockets[0]!, new THREE.Vector3());
  const after = { takes: takes(row), keyIsStill: !key!.enabled };
  const seen = [0.1, 0.5, 3, 5, 4, 10].map((seconds) => (run(row, seconds), { ...row.row, isFilled: row.isFilled, hasNext: row.hasNext, isHoleBigger: row.isHoleBigger }));
  expect({ closed, open, after, seen }).toEqual({
    closed: [false, false, false],
    open: [true, true, true],
    after: { takes: [false, false, false], keyIsStill: true },
    seen: [
      { full: 2, frontIsEmpty: true, isFilled: false, hasNext: false, isHoleBigger: false },
      { full: 3, frontIsEmpty: false, isFilled: true, hasNext: false, isHoleBigger: false },
      { full: 3, frontIsEmpty: true, isFilled: true, hasNext: true, isHoleBigger: false },
      { full: 4, frontIsEmpty: false, isFilled: true, hasNext: true, isHoleBigger: true },
      { full: 4, frontIsEmpty: true, isFilled: true, hasNext: true, isHoleBigger: true },
      { full: 4, frontIsEmpty: true, isFilled: true, hasNext: true, isHoleBigger: true },
    ],
  });
});

test("a key comes back out and hangs on its hook, and something else goes in", async () => {
  const row = new NextBox(silent, await NextBox.make(), 100);
  row.open();
  const [marble, key] = row.grips;
  key!.onDrop(row.sockets[0]!, new THREE.Vector3());
  run(row, 5);
  const after = { isFilled: row.isFilled, takes: takes(row), enabled: row.grips.map(({ enabled }) => enabled), isOutside: key!.object.parent === row.group && key!.object.position.x > -0.1 };
  marble!.onDrop(row.sockets[0]!, new THREE.Vector3());
  run(row, 1);
  expect({ after, isFilled: row.isFilled }).toEqual({ after: { isFilled: false, takes: [true, true, true], enabled: [true, false, true], isOutside: true }, isFilled: true });
});
