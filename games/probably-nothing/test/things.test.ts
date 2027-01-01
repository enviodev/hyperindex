import * as THREE from "three";
import { afterEach, expect, test, vi } from "vitest";
import { tipping, wheelFor } from "../src/play/damage.ts";
import { gravityAt, type Loose, Physics, type Surroundings } from "../src/play/physics.ts";
import { SolidScene } from "../src/play/standing.ts";
import { line } from "../src/world/line.ts";
import { handlesAt } from "../src/world/wagon.ts";
import { Workbench } from "../src/world/workshop.ts";

const toy = (x: number, y: number, z: number) => {
  const object = new THREE.Object3D();
  object.userData["box"] = new THREE.Box3(new THREE.Vector3(-0.2, 0, -0.2), new THREE.Vector3(0.2, 0.4, 0.2));
  object.position.set(x, y, z);
  return object;
};
const run = (physics: Physics, seconds: number, wagonZ: (time: number) => number) => {
  for (let i = 1; i <= seconds * 60; i++) physics.update(1 / 60, wagonZ(i / 60));
};
afterEach(() => line.off());

test("a dropped toy comes to rest on the floor", () => {
  const physics = new Physics({ floorY: 0.1, halfWidth: 2.5, limit: 24 });
  const object = toy(1.5, 1.4, -6);
  physics.add(object, "box", 0.3);
  run(physics, 3, () => 0);
  expect(object.position.toArray().map((value) => Number(value.toFixed(1)))).toEqual([1.5, 0.1, -6]);
});

test("the wagon pushes a toy off the track, and one that is 20 m behind is let go", () => {
  const physics = new Physics({ floorY: 0, halfWidth: 2.5, limit: 12 });
  const [pushed, passed] = [toy(0.2, 0, -6), toy(1.6, 0, 1)];
  const loose = [physics.add(pushed, "box", 0.3), physics.add(passed, "box", 0.3)];
  run(physics, 4, (time) => -6 * time);
  expect({ isBesideTheTrack: Math.abs(pushed.position.x) > 0.8, held: loose.map((one) => physics.has(one)), passed: passed.visible }).toEqual({ isBesideTheTrack: true, held: [true, false], passed: false });
});

test("a thrown toy glides on every screen: no frame stands still, and none jumps", () => {
  const speeds = [60, 90, 120, 144].map((frames) => {
    const physics = new Physics({ floorY: 0, halfWidth: 2.5, limit: 12 });
    const object = toy(1.5, 1.4, -6);
    // It tumbles about where it is measured.
    object.userData["box"] = new THREE.Box3().setFromCenterAndSize(new THREE.Vector3(), new THREE.Vector3(0.4, 0.4, 0.4));
    physics.add(object, "box", 0.3, new THREE.Vector3(0, 0, -3));
    const seen = Array.from({ length: frames / 5 }, () => {
      const before = object.position.z;
      physics.update(1 / frames, 0);
      return (before - object.position.z) * frames;
    }).slice(3);
    return [frames, ...[Math.min(...seen), Math.max(...seen)].map((speed) => Number(speed.toFixed(1)))];
  });
  expect(speeds).toEqual([60, 90, 120, 144].map((frames) => [frames, 2.9, 3]));
});

test("only as many bodies as it was given room for", () => {
  const physics = new Physics({ floorY: 0, halfWidth: 2.5, limit: 12 });
  const loose = Array.from({ length: 14 }, (_, i) => physics.add(toy(1.5, 0, -2 - i), "ball", 0.2));
  expect(loose.map((one) => physics.has(one))).toEqual([false, false, ...Array.from({ length: 12 }, () => true)]);
});

test("where the line goes downhill, down is a little ahead", () => {
  line.lay([{ halls: 6, climb: -12, steady: true }], { banks: false });
  const { y, z } = gravityAt(-39);
  expect([Number((Math.atan2(-z, -y) * (180 / Math.PI)).toFixed(1)), Number(Math.hypot(y, z).toFixed(2))]).toEqual([8.7, 9.82]);
});

test("the wagon carries its mended wheel from ride to ride", () => {
  expect((["dao", "defi", "jpegs", "weekend", "letters", "locks"] as const).map(wheelFor)).toEqual(["fine", "fine", "bun", "bun", "perfect", "perfect"]);
});

test("a wagon that loses a wheel goes over at once, and bounces once", () => {
  expect([0, 0.175, 0.35, 0.47, 0.6, 3].map((seconds) => Number(tipping(seconds).toFixed(2)))).toEqual([0, 0.25, 1, 0.82, 1, 1]);
});

test("on an upright phone the whistle is in the picture at a stop, wherever the finger is", () => {
  const eye = new THREE.PerspectiveCamera(78, 390 / 844, 0.03, 900);
  eye.position.set(0, 1.72, 0.55);
  const furthest = [-1, 0, 1].flatMap((aim) => {
    eye.rotation.set(-0.09, -aim * 0.42 * 0.12, 0, "YXZ");
    eye.updateMatrixWorld();
    return Math.abs(new THREE.Vector3(...handlesAt(true).whistle).project(eye).x);
  });
  expect(furthest.filter((x) => x > 0.95)).toEqual([]);
});

const blockAt = (x: number, y: number, z: number) => {
  const block = toy(x, y, z);
  block.userData["box"] = new THREE.Box3().setFromCenterAndSize(new THREE.Vector3(), new THREE.Vector3().setScalar(0.2));
  return block;
};
const throwAt = (surroundings: Partial<Surroundings>) => {
  const physics = new Physics({ floorY: 0, halfWidth: 3, limit: 12 }, { solidsNear: () => [], scenes: () => [], ducks: () => [], onDuck: () => {}, aboard: () => [], ...surroundings });
  const object = blockAt(1, 1, -6);
  physics.add(object, "ball", 0.2, new THREE.Vector3(6, 2, 0));
  let furthest = 0;
  for (let i = 0; i < 90; i++) {
    physics.update(1 / 60, 0);
    furthest = Math.max(furthest, object.position.x);
  }
  return Math.round(furthest * 10) / 10;
};
test("a thrown toy bounces off a shelf, off a duck, which hears of it once, and off whatever else a scene is made of", () => {
  let [knocks, squeaks] = [0, 0];
  const at = new THREE.Vector3(2, 1.2, -6);
  const shelf = throwAt({ solidsNear: () => [{ half: new THREE.Vector3(0.1, 1, 1), at, turn: new THREE.Quaternion(), onKnock: () => void knocks++ }] });
  const duck = throwAt({ ducks: () => [{ id: 7, key: "she", root: new THREE.Matrix4().setPosition(at), balls: [{ at: new THREE.Vector3(), radius: 0.5 }] }], onDuck: (id, _at, { x }) => void (squeaks += Number(id === 7 && x > 5)) });
  const wall = new THREE.Mesh(new THREE.BoxGeometry(0.2, 2, 2), new THREE.MeshStandardMaterial());
  wall.position.copy(at);
  const scene = throwAt({ scenes: () => [new THREE.Group().add(wall)] });
  expect({ nothing: throwAt({}), shelf, duck, scene, knocks, squeaks }).toEqual({ nothing: 2.9, shelf: 1.8, duck: 1.4, scene: 1.8, knocks: 1, squeaks: 1 });
});

test("a toy that is thrown as hard as anybody can stays on this side of a sheet a millimetre thick", () => {
  const sheet = new THREE.Mesh(new THREE.BoxGeometry(0.001, 2, 2), new THREE.MeshStandardMaterial());
  sheet.position.set(2, 1.2, -6);
  const scene = new THREE.Group().add(sheet);
  const furthest = Array.from({ length: 12 }, (_, i) => {
    const physics = new Physics({ floorY: 0, halfWidth: 6, limit: 12 }, { solidsNear: () => [], scenes: () => [scene], ducks: () => [], onDuck: () => {}, aboard: () => [] });
    const ball = blockAt(1 + i * 0.012, 1, -6);
    physics.add(ball, i % 2 ? "ball" : "box", 0.2, new THREE.Vector3(9, 1, 0));
    let x = 0;
    for (let picture = 0; picture < 60; picture++) {
      physics.update(1 / 60, 40);
      x = Math.max(x, ball.position.x);
    }
    return x;
  });
  expect(Math.max(...furthest)).toBeLessThan(2);
});
test("a toy that lies on another one falls once that is taken away", () => {
  const physics = new Physics({ floorY: 0, halfWidth: 6, limit: 12 });
  const [low, high] = [0.1, 0.31].map((y) => {
    const block = blockAt(2, y, -6);
    return { block, loose: physics.add(block, "box", 0.2) };
  }) as [{ block: THREE.Object3D; loose: Loose }, { block: THREE.Object3D; loose: Loose }];
  const after3 = () => {
    for (let i = 0; i < 180; i++) physics.update(1 / 60, 40);
    return Math.round(high.block.position.y * 10) / 10;
  };
  const before = after3();
  physics.remove(low.loose);
  expect([before, after3()]).toEqual([0.3, 0.1]);
});
test("what stands about is looked for again when something is thrown, not only when the wagon has gone on", () => {
  let isThere = true;
  const physics = new Physics({ floorY: 0, halfWidth: 3, limit: 12 }, { solidsNear: () => (isThere ? [{ half: new THREE.Vector3(0.1, 1, 1), at: new THREE.Vector3(2, 1.2, -6), turn: new THREE.Quaternion() }] : []), scenes: () => [], ducks: () => [], onDuck: () => {}, aboard: () => [] });
  const furthest = () => {
    const ball = toy(1, 1, -6);
    physics.add(ball, "ball", 0.2, new THREE.Vector3(6, 2, 0));
    let x = 0;
    for (let i = 0; i < 60; i++) {
      physics.update(1 / 60, 40);
      x = Math.max(x, ball.position.x);
    }
    return x > 2;
  };
  const before = furthest();
  isThere = false;
  expect([before, furthest()]).toEqual([false, true]);
});
test("what the scenes are made of is read a little in each picture, and not all at once", () => {
  let clock = 0;
  const now = vi.spyOn(performance, "now").mockImplementation(() => clock++);
  const readOn = vi.spyOn(SolidScene.prototype, "readOn");
  const scenes = [0, 1].map((nth) => {
    const thing = new THREE.Mesh(new THREE.TorusGeometry(0.5, 0.2, 60, 60), new THREE.MeshStandardMaterial());
    thing.position.z = -6 * nth;
    return new THREE.Group().add(thing);
  });
  const physics = new Physics({ floorY: 0, halfWidth: 3, limit: 12 }, { solidsNear: () => [], scenes: () => scenes, ducks: () => [], onDuck: () => {}, aboard: () => [] });
  const inEach = Array.from({ length: 180 }, () => {
    readOn.mockClear();
    physics.update(1 / 60, 0);
    return readOn.mock.calls.length;
  });
  now.mockRestore();
  readOn.mockRestore();
  expect({ most: Math.max(...inEach) <= 4, isSpread: inEach.filter((many) => many > 0).length > 8, isOver: inEach.at(-1) }).toEqual({ most: true, isSpread: true, isOver: 0 });
});

/** A table in a scene, and a ball that has been dropped on it. `moves` says where the table is at a second. */
const onTable = (moves: (table: THREE.Object3D, second: number) => void, seconds: number) => {
  const table = new Workbench("table").add("gold", new THREE.BoxGeometry(1, 0.2, 1), "#ffffff").glue();
  return table.then((thing) => {
    thing.position.set(2, 1, -6);
    const physics = new Physics({ floorY: 0, halfWidth: 6, limit: 12 }, { solidsNear: () => [], scenes: () => [scene], ducks: () => [], onDuck: () => {}, aboard: () => [] });
    const scene = new THREE.Group().add(thing);
    const heard = new Set<string>();
    physics.onImpact = (_, speed, { is, madeOf }) => void (speed > 1 && heard.add(`${is} ${madeOf}`));
    const ball = toy(2, 1.4, -6);
    physics.add(ball, "ball", 0.2);
    for (let i = 0; i < seconds * 60; i++) {
      moves(thing, i / 60);
      physics.update(1 / 60, 40);
    }
    return { goes: Math.round(thing.position.x - 2), isOnIt: Math.abs(ball.position.x - thing.position.x) < 0.5 && Math.abs(ball.position.y - 1.1) < 0.01, isOnTheFloor: ball.position.y < 0.01, heard: [...heard] };
  });
};
test("what lies on a thing of a scene lies there, goes along with it, and falls once it is gone, and whoever hears it land is told on what", async () => {
  const [still, along, gone] = await Promise.all([onTable(() => {}, 6), onTable((table, second) => table.position.setX(2 + Math.max(0, Math.min(1, second - 2))), 8), onTable((table, second) => (table.visible = second < 6), 9)]);
  const lies = { goes: 0, isOnIt: true, isOnTheFloor: false, heard: ["thing brass"] };
  expect({ still, along, gone }).toEqual({ still: lies, along: { ...lies, goes: 1 }, gone: { goes: 0, isOnIt: false, isOnTheFloor: true, heard: ["thing brass", "floor null"] } });
});
