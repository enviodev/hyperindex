import * as THREE from "three";
import { expect, test } from "vitest";
import { SHELF_TOPS } from "../src/world/hall-plan.ts";
import { JOKE_THINGS } from "../src/world/joke-things.ts";
import { JOKE_TOYS, type JokeToy } from "../src/world/joke-toys.ts";
import { HIDDEN_GEMS } from "../src/story/hidden-gems.ts";
import { SHELF_DEEP, SHELF_THICK } from "../src/world/toys.ts";

const SHELF_WIDE = 1.3;

test("what a joke hangs on stands on its board, under the next one, and none is there for nothing", () => {
  const roomAbove = SHELF_TOPS[3] - SHELF_TOPS[2] - SHELF_THICK;
  const wrong = Object.entries(JOKE_TOYS).flatMap(([name, make]) => {
    const { scale } = JOKE_THINGS[name as JokeToy];
    const box = new THREE.Box3().setFromBufferAttribute(make().getAttribute("position") as THREE.BufferAttribute);
    const size = box.getSize(new THREE.Vector3()).multiplyScalar(scale);
    const faults = [box.min.y < -0.012 && "is under its board", box.min.y > 0.012 && "floats", size.y > roomAbove && `is ${size.y.toFixed(2)} m tall`, size.x > SHELF_WIDE && "is too wide", size.z > SHELF_DEEP && "is too deep"];
    return faults.filter(Boolean).map((fault) => `${name} ${fault}`);
  });
  const hungOn = new Set<string>(Object.values(HIDDEN_GEMS).flat().map(({ on }) => on));
  expect({ wrong, unused: Object.keys(JOKE_THINGS).filter((name) => !hungOn.has(name)) }).toEqual({ wrong: [], unused: [] });
});
