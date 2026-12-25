import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Troupe } from "../src/life/bodies.ts";
import { KINDS, type Kind, type PropId, type Work } from "../src/life/kinds.ts";
import { Toy } from "../src/life/moves.ts";
import { crew, LIFE } from "../src/life/postings.ts";
import type { StyleId } from "../src/world/looks.ts";
import { paperOnly } from "./paper-only.ts";

/** Toys rock and lean, so an edge may touch the floor boards, which are this thick. */
const INTO_THE_FLOOR = 0.03;
beforeEach(paperOnly);
afterEach(() => vi.unstubAllGlobals());

/** Whoever does something with something in their hands, once each. */
function everybodyHolding(): { kind: Kind; prop: PropId; as: Work }[] {
  const seen = new Map<string, { kind: Kind; prop: PropId; as: Work }>();
  for (const look of Object.keys(LIFE) as StyleId[]) {
    for (let hall = 0; hall < 44; hall++) {
      for (const { posting, loop } of crew({ look, hall, hash: `0x${hall}`, fullness: 1, isClaimed: () => false, doors: [{ side: 1, into: 6 }] })) {
        const { kind, extra } = posting;
        let prop = posting.prop === undefined ? KINDS[kind].prop : posting.prop;
        for (const beat of [...loop, ...loop]) {
          if (beat.do === "carry") prop = beat.prop;
          const as = beat.do === "work" || beat.do === "wait" ? (beat.as ?? "stand") : null;
          for (const held of [prop, extra]) if (held && as && KINDS[kind].body === "peg") seen.set(`${kind} ${held} ${as}`, { kind, prop: held, as });
        }
      }
    }
  }
  return [...seen.values()];
}

/** How low the lowest corner of everything that is drawn gets. */
function lowest(group: THREE.Object3D): number {
  let low = Infinity;
  const matrix = new THREE.Matrix4();
  const corner = new THREE.Vector3();
  group.traverse((node) => {
    if (!(node instanceof THREE.InstancedMesh)) return;
    const corners = node.geometry.getAttribute("position");
    for (let i = 0; i < node.count; i++) {
      node.getMatrixAt(i, matrix);
      for (let at = 0; at < corners.count; at++) low = Math.min(low, corner.fromBufferAttribute(corners, at).applyMatrix4(matrix).y);
    }
  });
  return low;
}

test("nobody loses what they hold, and it never goes through the floor", async () => {
  const everybody = everybodyHolding();
  // Without the body and the head, which are not held.
  const troupe = await Troupe.load(everybody.map(({ prop }) => prop), true);
  const looks = { color: new THREE.Color(), wood: new THREE.Color(), hat: null, hatColor: new THREE.Color(), propColor: new THREE.Color(), size: 1 };
  const sunk = everybody.flatMap(({ kind, prop, as }) => {
    const toy = new Toy({ data: KINDS[kind], side: 1, z: 0, behindDoor: 3, prop });
    toy.orders = { goal: null, pace: "trot", as, look: null };
    const low = Math.min(...[0, 0.3, 0.7, 1.1, 1.6, 2.2, 3].map((time) => {
      Object.assign(toy, { time });
      troupe.begin();
      troupe.draw(toy, looks, { gazeAt: { x: 0, y: 1.7, z: 4 }, attention: 0, dt: 0 });
      troupe.end();
      return lowest(troupe.group);
    }));
    return low >= -INTO_THE_FLOOR ? [] : [`${kind} ${prop} ${as}: ${low.toFixed(2)}`];
  });
  expect({ sunk, held: everybody.length > 20 }).toEqual({ sunk: [], held: true });
});
