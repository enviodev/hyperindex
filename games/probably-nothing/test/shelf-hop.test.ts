import * as THREE from "three";
import { expect, test } from "vitest";
import type { Hands } from "../src/play/hands.ts";
import { Shelves } from "../src/play/shelf.ts";
import type { ThingRecord, Tunnel } from "../src/world/tunnel.ts";

test("a thing hops when it has been read, and lands exactly where it stood", () => {
  const home = new THREE.Matrix4().makeRotationY(1.2).setPosition(2, 1.304, -4);
  const record = { hall: 0, bay: { side: 1, bay: 0 }, thing: { shape: { part: "cube" } }, data: { label: "" }, matrix: home.clone() } as unknown as ThingRecord;
  const shelves = new Shelves({ scene: new THREE.Scene(), tunnel: { halls: [{ records: [record] }], shapesOf: () => [new THREE.BoxGeometry(0.2, 0.2, 0.2)] } as unknown as Tunnel, hands: { add: () => {}, held: null, isMoving: () => false } as unknown as Hands, isQuiet: false });
  shelves.update(0, 0.05);
  shelves.hop(record);
  const heights = Array.from({ length: 30 }, () => (shelves.update(0, 0.05), record.matrix.elements[13]!));
  const off = Math.max(...record.matrix.elements.map((value, i) => Math.abs(value - home.elements[i]!)));
  expect({ hops: Math.max(...heights) >= 1.39 && Math.max(...heights) < 1.42, neverSinks: Math.min(...heights) > 1.303, isHome: off < 1e-5 }).toEqual({ hops: true, neverSinks: true, isHome: true });
});
