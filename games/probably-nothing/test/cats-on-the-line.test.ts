// The cats of a ride multiply where no lamp is, and leave the line when they are seen. They do both as cats do: out from behind another, and on their feet.
import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Random } from "../src/engine/math.ts";
import type { Ride } from "../src/ride/ride.ts";
import { Cats } from "../src/ride/set-pieces-early.ts";
import { HALL_LENGTH } from "../src/world/hall-light.ts";
import { paperOnly } from "./paper-only.ts";

const DT = 1 / 60;
/** Along the floor: metres a second, and more in each second. Up and down it bounds, and steps off the bed of the track. */
const MOST = { speed: 2.6, faster: 20, bounds: 3 };
/** Of a cat's height in its first picture, and the share of it that is behind the one it comes from. */
const NEW = { tall: 0.6, hidden: 0.6 };
beforeEach(paperOnly);
afterEach(() => vi.unstubAllGlobals());

interface Seen {
  at: THREE.Vector3;
  tall: number;
  box: THREE.Box3;
}
/** A cat a metre tall and as wide as this, as it is drawn. */
const CAT = new THREE.Box3(new THREE.Vector3(-0.09, 0, -0.12), new THREE.Vector3(0.09, 0.3, 0.12));
function watched({ cats, crowd }: { cats: { position: THREE.Vector3 }[]; crowd: { add: (matrix: THREE.Matrix4) => void } }, isNear: (cat: { position: THREE.Vector3 }) => boolean) {
  let drawn: THREE.Matrix4[] = [];
  crowd.add = (matrix) => void drawn.push(matrix.clone());
  return () => {
    const near = cats.filter(isNear);
    const seen = new Map(near.map((cat, i): [object, Seen] => [cat, { at: cat.position.clone(), tall: new THREE.Vector3().setFromMatrixScale(drawn[i]!).y / 1.75, box: CAT.clone().applyMatrix4(drawn[i]!) }]));
    drawn = [];
    return seen;
  };
}
/** The share of what one sees of a thing from the wagon that is before or behind another. */
function hiddenBy(thing: THREE.Box3, other: THREE.Box3): number {
  const both = thing.clone().intersect(other.clone().setFromPoints([new THREE.Vector3(other.min.x, other.min.y, -Infinity), new THREE.Vector3(other.max.x, other.max.y, Infinity)]));
  const wide = (box: THREE.Box3) => Math.max(0, box.max.x - box.min.x) * Math.max(0, box.max.y - box.min.y);
  return wide(both) / wide(thing);
}

test("a new cat comes out from behind another, and none of them ever goes faster than a cat can", () => {
  const cats = new Cats({ parts: [] } as unknown as ConstructorParameters<typeof Cats>[0]);
  const lamp = new Random("a lamp that wanders");
  let lit = 1;
  const ride = { z: 0, scene: new THREE.Scene(), brakes: new Map(), services: { audio: { read() {}, meow() {}, scrape() {} }, gfx: { reducedMotion: false } }, cart: { lights: ({ x }: THREE.Vector3) => Number(lit * x > 0 && lit !== 0) }, isClaimed: () => false };
  cats.start(ride as unknown as Ride);
  const isNear = ({ position: { z } }: { position: THREE.Vector3 }) => z < ride.z + 3 && z > ride.z - 45;
  const look = watched(cats as unknown as Parameters<typeof watched>[0], isNear);
  const wrong = new Set<string>();
  let [before, speeds, born, off]: [Map<object, Seen>, Map<object, THREE.Vector3>, number, number] = [new Map(), new Map(), 0, 0];
  for (let i = 0; i < 120 / DT; i++) {
    // Now and then it is on the left of the line, on the right, or nowhere.
    if (i % 90 === 0) lit = lamp.pick([-1, 0, 0, 1]);
    cats.update(ride as unknown as Ride, DT);
    const now = look();
    const going = new Map<object, THREE.Vector3>();
    for (const [cat, one] of now) {
      const last = before.get(cat);
      if (!last) {
        if (i === 0 || one.at.z < ride.z - 44) continue;
        born++;
        const hidden = Math.max(...[...before.values()].map(({ box }) => hiddenBy(one.box, box)));
        if (one.tall >= NEW.tall || hidden < NEW.hidden) wrong.add(`one is ${one.tall.toFixed(2)} tall when it comes, and ${hidden.toFixed(2)} of it is hidden`);
        continue;
      }
      const speed = one.at.clone().sub(last.at).divideScalar(DT);
      if (Math.abs(speed.y) > MOST.bounds) wrong.add(`one goes up or down at ${speed.y.toFixed(1)} m/s`);
      speed.setY(0);
      going.set(cat, speed);
      if (speed.length() > MOST.speed) wrong.add(`one goes ${speed.length().toFixed(1)} m/s`);
      if (last.tall > 0.99 && speed.length() > 1) off++;
      const faster = speed.clone().sub(speeds.get(cat) ?? new THREE.Vector3()).length() / DT;
      if (speeds.has(cat) && faster > MOST.faster) wrong.add(`one gets faster by ${faster.toFixed(0)} m/s in a second`);
    }
    [before, speeds] = [now, going];
    ride.z -= (8 * HALL_LENGTH * DT) / 120;
  }
  expect({ wrong: [...wrong].slice(0, 10), someWereBorn: born > 10, someWereOff: off > 100 }).toEqual({ wrong: [], someWereBorn: true, someWereOff: true });
});
