import * as THREE from "three";
import { expect, test } from "vitest";
import type { Hands } from "../src/play/hands.ts";
import { Shelves } from "../src/play/shelf.ts";
import type { ThingRecord, Tunnel } from "../src/world/tunnel.ts";

test("a thing hops when it has been read, and lands exactly where it stood", () => {
  const home = new THREE.Matrix4().makeRotationY(1.2).setPosition(2, 1.5, -4);
  const record = { hall: 0, bay: { side: 1, bay: 0 }, thing: {}, data: { label: "" }, matrix: home.clone() } as unknown as ThingRecord;
  const crowd = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial(), 1);
  crowd.setMatrixAt(0, home);
  const shelves = new Shelves({ scene: new THREE.Scene(), tunnel: { halls: [{ records: [record] }], group: new THREE.Group().add(crowd) } as unknown as Tunnel, hands: { add: () => {}, held: null, isMoving: () => false } as unknown as Hands });
  shelves.update(0, 0.05);
  shelves.hop(record);
  const shown = new THREE.Matrix4();
  const heights = Array.from({ length: 30 }, () => (shelves.update(0, 0.05), crowd.getMatrixAt(0, shown), shown.elements[13]!));
  const off = Math.max(...shown.elements.map((value, i) => Math.abs(value - home.elements[i]!)));
  expect({ hops: Math.max(...heights) > 1.55 && Math.max(...heights) < 1.7, neverSinks: Math.min(...heights) > 1.499, isHome: off < 1e-5 }).toEqual({ hops: true, neverSinks: true, isHome: true });
});
