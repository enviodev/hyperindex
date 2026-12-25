import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Socket } from "../src/play/hands.ts";
import type { MachineSounds } from "../src/play/machines/machine.ts";
import { NextBox } from "../src/play/machines/next-box.ts";
import { paperOnly } from "./paper-only.ts";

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
  const row = new NextBox(silent, await NextBox.make(["genesis", "dao", "weekend"]), 100);
  run(row, 1);
  const closed = takes(row);
  row.open();
  const open = takes(row);
  const [first, second] = row.grips;
  first!.onDrop(row.sockets[0]!, new THREE.Vector3());
  const after = { takes: takes(row), secondIsStill: !second!.enabled };
  const seen = [0.1, 3, 3, 4, 10].map((seconds) => (run(row, seconds), { ...row.row, isFilled: row.isFilled, hasNext: row.hasNext }));
  expect({ closed, open, after, seen }).toEqual({
    closed: [false, false, false],
    open: [true, true, true],
    after: { takes: [false, false, false], secondIsStill: true },
    seen: [
      { full: 3, frontIsEmpty: false, isFilled: true, hasNext: false },
      { full: 3, frontIsEmpty: true, isFilled: true, hasNext: true },
      { full: 4, frontIsEmpty: false, isFilled: true, hasNext: true },
      { full: 4, frontIsEmpty: true, isFilled: true, hasNext: true },
      { full: 4, frontIsEmpty: true, isFilled: true, hasNext: true },
    ],
  });
});
