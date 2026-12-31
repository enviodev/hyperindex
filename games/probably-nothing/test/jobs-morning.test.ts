import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Socket } from "../src/play/hands.ts";
import type { MachineSounds } from "../src/play/machines/machine.ts";
import { NextBox } from "../src/play/machines/next-box.ts";
import { ARM, ROW, STOPS_AT } from "../src/ride/outside.ts";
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
const takes = ({ sockets: [box], offers }: NextBox) => offers.map((grip) => (box as Socket).accepts(grip));

test("one thing goes in the empty box and leans over with it, and nothing goes in after that", async () => {
  const row = new NextBox(silent, await NextBox.make());
  run(row, 1);
  const closed = takes(row);
  row.open();
  const open = takes(row);
  const [first] = row.offers;
  first!.onDrop(row.sockets[0]!, new THREE.Vector3());
  const goesIn = { takes: takes(row), isFilled: row.isFilled };
  run(row, 1);
  const place = () => {
    row.group.updateMatrixWorld(true);
    return first!.object.getWorldPosition(new THREE.Vector3()).toArray().map((metres) => Math.round(metres * 100) / 100);
  };
  const stands = place();
  row.lean(() => 26);
  expect({ closed, open, goesIn, after: { isFilled: row.isFilled, stands, leans: place() } }).toEqual({
    closed: [false, false, false],
    open: [true, true, true],
    goesIn: { takes: [false, false, false], isFilled: false },
    after: { isFilled: true, stands: [0, 1.03, 0.05], leans: [-0.08, 1.17, 0.05] },
  });
});

test("whoever goes on without putting anything in finds it full, whatever they held", async () => {
  const row = new NextBox(silent, await NextBox.make());
  row.open();
  row.fill();
  row.fill();
  run(row, 1);
  expect({ isFilled: row.isFilled, takes: takes(row), isInside: row.offers.map(({ object }) => object.parent !== row.group) }).toEqual({ isFilled: true, takes: [false, false, false], isInside: [true, false, false] });
});

test("the wagon stops where its things and its hole can be reached", async () => {
  const row = new NextBox(silent, await NextBox.make());
  const eye = new THREE.Vector3(0, 1.72, 0.55).add(new THREE.Vector3(-ROW.x, 0, STOPS_AT - ROW.z));
  row.group.updateMatrixWorld(true);
  const isInReach = (at: THREE.Vector3) => at.distanceTo(eye) < ARM;
  const hole = row.sockets.map(({ on, at }) => on.localToWorld(at.clone()));
  const things = [...row.offers, ...row.labels];
  // A hand goes up to half a metre further to put something down.
  expect({ things: things.map(({ object }) => isInReach(object.getWorldPosition(new THREE.Vector3()))), holes: hole.map((at) => at.distanceTo(eye) < ARM + 0.5) }).toEqual({ things: [true, true, true, true, true], holes: [true, true] });
});
