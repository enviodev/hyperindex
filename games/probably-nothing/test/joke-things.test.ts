import * as THREE from "three";
import { expect, test } from "vitest";
import { SHELF_TOPS } from "../src/world/hall-plan.ts";
import { JOKE_THINGS } from "../src/world/joke-things.ts";
import { JOKE_TOYS, type JokeToy } from "../src/world/joke-toys.ts";
import { HIDDEN_GEMS, ODD_TAGS } from "../src/story/hidden-gems.ts";
import { SHELF_STOCK } from "../src/story/shelf-stock.ts";
import { SHELF_DEEP, SHELF_THICK } from "../src/world/toys.ts";

const SHELF_WIDE = 1.3;
/** Metres between two looks at a toy from the front, and as many of them as a colour needs to be seen from the line: 2.5 cm2. */
const STEP = 0.005;
const LEAST_DOTS = 10;

test("what a joke hangs on stands on its board, under the next one, and none is made for nothing", () => {
  const roomAbove = SHELF_TOPS[3] - SHELF_TOPS[2] - SHELF_THICK;
  const wrong = Object.entries(JOKE_TOYS).flatMap(([name, make]) => {
    const { scale } = JOKE_THINGS[name as JokeToy];
    const box = new THREE.Box3().setFromBufferAttribute(make().getAttribute("position") as THREE.BufferAttribute);
    const size = box.getSize(new THREE.Vector3()).multiplyScalar(scale);
    const faults = [box.min.y < -0.012 && "is under its board", box.min.y > 0.012 && "floats", size.y > roomAbove && `is ${size.y.toFixed(2)} m tall`, size.x > SHELF_WIDE && "is too wide", size.z > SHELF_DEEP && "is too deep"];
    return faults.filter(Boolean).map((fault) => `${name} ${fault}`);
  });
  const hungOn = new Set<string>([...Object.values(HIDDEN_GEMS).flat().map(({ on }) => on), ...Object.values(ODD_TAGS).map(({ on }) => on), ...Object.values(SHELF_STOCK).flat()]);
  expect({ wrong, unused: Object.keys(JOKE_THINGS).filter((name) => !hungOn.has(name)) }).toEqual({ wrong: [], unused: [] });
});

/** As many as these may have, each, so that a shelf stays cheap. Older ones have up to 3,500. */
const NEW_TOYS = ["alpacaSocks", "crown", "hamsterWheel", "newspaper", "yellowPad"] as const satisfies readonly JokeToy[];
const MOST_TRIANGLES = 1200;

test("the five that stand for true stories are cheap, and have their story in front, where whoever rides by sees it", () => {
  const wrong = NEW_TOYS.flatMap((name) => {
    const geometry = JOKE_TOYS[name]();
    const [position, own] = [geometry.getAttribute("position"), geometry.getAttribute("aOwn")];
    const triangles = position.count / 3;
    // How many colours can be seen straight from the front, on a grid of 5 mm.
    const nearest = new Map<string, { z: number; color: string }>();
    const [a, b, c, at] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
    for (let i = 0; i < position.count; i += 3) {
      for (const [k, corner] of [a, b, c].entries()) corner.fromBufferAttribute(position, i + k);
      const color = [own.getX(i), own.getY(i), own.getZ(i)].map((part) => part.toFixed(2)).join();
      const [low, high] = [a.clone().min(b).min(c), a.clone().max(b).max(c)];
      for (let x = Math.ceil(low.x / STEP); x * STEP <= high.x; x++) {
        for (let y = Math.ceil(low.y / STEP); y * STEP <= high.y; y++) {
          const parts = THREE.Triangle.getBarycoord(at.set(x * STEP, y * STEP, 0), a.clone().setZ(0), b.clone().setZ(0), c.clone().setZ(0), new THREE.Vector3());
          if (!parts || Math.min(...parts.toArray()) < 0) continue;
          const z = a.z * parts.x + b.z * parts.y + c.z * parts.z;
          if (z > (nearest.get(`${x} ${y}`)?.z ?? -Infinity)) nearest.set(`${x} ${y}`, { z, color });
        }
      }
    }
    const dots = [...nearest.values()].map(({ color }) => color);
    const colors = [...new Set(dots)].filter((color) => dots.filter((other) => other === color).length >= LEAST_DOTS).length;
    return [...(triangles > MOST_TRIANGLES ? [`${name} has ${triangles} triangles`] : []), ...(colors < 4 ? [`${name} shows ${colors} colours`] : [])];
  });
  expect(wrong).toEqual([]);
});
