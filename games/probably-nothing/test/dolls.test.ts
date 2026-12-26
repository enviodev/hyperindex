// Who has what on in the scenes beside the line: one thing that says a trade, for one doll at a time, on the same body for everybody.
import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { type BodyId, Troupe } from "../src/life/bodies.ts";
import type { Grip } from "../src/play/hands.ts";
import { TouchedDucks } from "../src/ride/touched-ducks.ts";
import { DUCK_WORDS } from "../src/story/duck-words.ts";
import { WORN } from "../src/life/worn.ts";
import { People } from "../src/ride/rooms/people.ts";
import { loadPeople, loadSights, sightHalls } from "../src/ride/sights/index.ts";
import { COATS } from "../src/ride/sights/scene.ts";
import type { SightHost } from "../src/ride/sights/sight.ts";
import { type RideId, RIDES } from "../src/together/rides.ts";
import { paperOnly } from "./paper-only.ts";

vi.mock("../src/world/toys.ts", async (original) => ({ ...(await original<object>()), loadToyModel: async () => ({ parts: [] }) }));
beforeEach(paperOnly);
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function along(look: RideId) {
  const people = await loadPeople(look, "low");
  const ride = { people, brakes: new Map<string, number>(), scene: new THREE.Scene(), z: 0, fast: false, isNarrow: false, glanceAt: null, tunnel: { falls: null }, hands: { add: () => {}, remove: () => {} }, services: { input: { held: new Set() }, audio: new Proxy({}, { get: () => () => {} }), talk: { busy: false }, gfx: { quality: "low", reducedMotion: false } } };
  const sights = await loadSights(look, ride as unknown as SightHost);
  return { people, ride, sights: sights.map((sight) => ({ sight, group: (sight as unknown as { group: THREE.Group }).group })) };
}

/** The scenes in the order of their halls, and in each the dolls, by what is on them. A dash is somebody with nothing but a coat. */
const WHO_WEARS_WHAT: Record<RideId, string> = {
  genesis: "3 -, 5 minersHelmet, 7, 27",
  dao: "3 - -, 8, 14 whiteHat, 21, 23 -, 23, 34 whiteHat -",
  kitties: "2 catCap, 15 -, 38 catCap",
  defi: "3 strawHat, 20, 35 nightcap nightcap, 40 -, 42",
  jpegs: "2 -, 4 -, 6 - -, 9 - - -, 30 diamondMitten, 36",
  // The quiet ones: ordinary people with ordinary things.
  peg: "4 -, 13 gown, 30 -, 38 gown -",
  halt: "1 -, 4 - -, 23, 41 - -",
  weekend: "4 - -, 8, 34 - -, 41 - -",
  morning: "2 -, 6, 9 - -",
  merge: "4 minersHelmet, 16 - guardsHelmet, 27 - hood -, 36, 40 hood - -",
  // In the second somebody holds binoculars, which are as large as a head.
  letters: "3 magnifier, 19 -, 36",
  head: "3 dogCap, 14 - -, 25 pencil, 29 pencil, 34",
  locks: "6 - - hood, 10 -, 14 whiteHat -, 26 - -",
};
/** Half of a pair, that is told by the other half. */
const NOT_BY_ITSELF: ReadonlySet<BodyId> = new Set(["hoodCords"]);

test("a doll in a scene has at most one thing that says a trade, one doll in each and nobody in a quiet ride", async () => {
  const dolls: Set<BodyId>[] = [];
  const missing = new Set<BodyId>();
  const add = Troupe.prototype.add;
  vi.spyOn(Troupe.prototype, "add").mockImplementation(function (this: Troupe, id, matrix, color) {
    if (!this.group.children.length || !(this as unknown as { crowds: Map<BodyId, unknown> }).crowds.has(id)) missing.add(id);
    add.call(this, id, matrix, color);
  });
  const draw = People.prototype.draw;
  vi.spyOn(People.prototype, "draw").mockImplementation(function (this: People, person) {
    dolls.push(new Set());
    return draw.call(this, person);
  });
  const wear = People.prototype.wear;
  vi.spyOn(People.prototype, "wear").mockImplementation(function (this: People, id, matrix, color) {
    if (!NOT_BY_ITSELF.has(id)) dolls.at(-1)!.add(id);
    wear.call(this, id, matrix, color);
  });
  const worn: Record<string, string> = {};
  for (const look of RIDES.filter((ride) => sightHalls(ride).length > 0)) {
    const { ride, sights } = await along(look);
    const scenes = sights.map(({ sight, group }) => {
      ride.z = group.position.z + 5.5;
      dolls.length = 0;
      sight.update(1 / 30);
      return [sight.hall, ...dolls.map((things) => [...things].join("+") || "-")].join(" ");
    });
    worn[look] = scenes.join(", ");
  }
  expect({ worn, missing: [...missing] }).toEqual({ worn: WHO_WEARS_WHAT, missing: [] });
});

test("a duck is dressed as what its coat says, a hat goes on instead of the hood, and nobody is dressed up where it is serious", async () => {
  const drawn = async (look: RideId) => {
    const people = await loadPeople(look, "low");
    const seen = new Set<string>();
    const add = Troupe.prototype.add;
    const spy = vi.spyOn(Troupe.prototype, "add").mockImplementation(function (this: Troupe, id, matrix, color) {
      if (/^(costume|outfit|head|scarf)/.test(id)) seen.add(id);
      add.call(this, id, matrix, color);
    });
    people.begin();
    people.draw({ x: 0, z: 0, size: 1, color: COATS.whale });
    const head = people.draw({ x: 0, z: 0, size: 1, color: COATS.bear });
    people.wear("minersHelmet", head);
    people.end();
    spy.mockRestore();
    return { seen: [...seen].toSorted(), are: people.drawn.map(({ dressedAs }) => dressedAs) };
  };
  expect([await drawn("genesis"), await drawn("peg")]).toEqual([
    { seen: ["costume:whale", "head:bear", "head:whale", "outfit:bear", "outfit:whale"], are: ["whale", "bear"] },
    { seen: ["head:plain", "scarf"], are: ["plain", "plain"] },
  ]);
});

test("whoever touches a duck hears it squeak and once what it is dressed up as, and it is pressed flat for a moment", async () => {
  const people = await loadPeople("genesis", "low");
  const [grips, heard]: [Grip[], unknown[]] = [[], []];
  const ducks = new TouchedDucks({ z: 5, scene: new THREE.Scene(), people, isStill: false, audio: { squeak: () => heard.push("squeak") }, answer: (line) => heard.push(line), hands: { add: (grip) => void grips.push(grip), remove: () => {} } });
  const draw = () => {
    people.begin();
    people.draw({ x: 0, z: 0, size: 1, color: COATS.turtle });
    people.draw({ x: 0, z: -20, size: 1, color: COATS.egg });
    people.end();
    ducks.update(0.1);
  };
  draw();
  const [near, far] = grips as Extract<Grip, { verb: "press" }>[];
  near!.onPress();
  draw();
  const isFlat = people.squash.map((squash) => squash < 0);
  near!.onPress();
  expect({ heard, canBeTouched: [near!.enabled, far!.enabled], isFlat }).toEqual({ heard: ["squeak", DUCK_WORDS.turtle, "squeak"], canBeTouched: [true, false], isFlat: [true, false] });
});

/** What of the wagon is in the picture, in pixels, as it was photographed: the whistle's post, the duck, the screen, the robot and the torch. The ends of its floor are below them. */
type Box = readonly [left: number, top: number, right: number, bottom: number];
const SIZES = [
  { name: "1280x720", width: 1280, height: 720, fov: 62, wagon: () => [[325, 404, 410, 590], [640, 478, 705, 560], [545, 545, 755, 720], [765, 480, 890, 720], [830, 460, 945, 590]] },
  // Held upright the driver looks round at the scene, so the wagon is somewhere else on each side.
  { name: "390x844", width: 390, height: 844, fov: 78, wagon: (side: number) => (side > 0 ? [[145, 565, 225, 690], [245, 515, 320, 640]] : [[145, 450, 195, 560], [180, 560, 370, 690]]) },
] as const satisfies readonly { name: string; width: number; height: number; fov: number; wagon: (side: number) => readonly Box[] }[];
const STOPS_BEFORE = 5.5;
const MOST_COVERED = 1 / 3;
/** For the one thing that says a trade. */
const MOST_OF_A_THING_COVERED = 1 / 4;
const STEP = 8;

/** The boxes in the picture of everything in a scene, each piece by itself. */
function boxesOf(roots: readonly THREE.Object3D[], camera: THREE.Camera, width: number, height: number): Box[] {
  const [box, corner, matrix] = [new THREE.Box3(), new THREE.Vector3(), new THREE.Matrix4()];
  const boxes: Box[] = [];
  const add = (geometry: THREE.BufferGeometry, at: THREE.Matrix4) => {
    geometry.computeBoundingBox();
    box.copy(geometry.boundingBox!);
    const corners = Array.from({ length: 8 }, (_, i) => corner.set(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z).applyMatrix4(at).project(camera).clone());
    const [xs, ys] = [corners.map(({ x }) => ((x + 1) / 2) * width), corners.map(({ y }) => ((1 - y) / 2) * height)];
    const wide: Box = [Math.max(0, Math.min(...xs)), Math.max(0, Math.min(...ys)), Math.min(width, Math.max(...xs)), Math.min(height, Math.max(...ys))];
    if (wide[2] - wide[0] > 1 && wide[3] - wide[1] > 1) boxes.push(wide);
  };
  for (const root of roots) {
    root.updateMatrixWorld(true);
    root.traverseVisible((node) => {
      if (node instanceof THREE.InstancedMesh)
        for (let i = 0; i < node.count; i++) {
          node.getMatrixAt(i, matrix);
          add(node.geometry, matrix.premultiply(node.matrixWorld));
        }
      else if (node instanceof THREE.Mesh) add(node.geometry, node.matrixWorld);
    });
  }
  return boxes;
}
const isIn = (x: number, y: number) => ([left, top, right, bottom]: Box) => x >= left && x <= right && y >= top && y <= bottom;
/** The share of what these boxes cover that is behind the wagon. */
function coveredBy(wagon: readonly Box[], boxes: readonly Box[], width: number, height: number): number {
  let [all, hidden] = [0, 0];
  for (let x = STEP / 2; x < width; x += STEP) for (let y = STEP / 2; y < height; y += STEP) if (boxes.some(isIn(x, y))) {
    all += 1;
    if (wagon.some(isIn(x, y))) hidden += 1;
  }
  return hidden / Math.max(1, all);
}

test("the wagon is before less than a third of each scene, and hardly before what says a trade, lying down and upright", async () => {
  const covered: string[] = [];
  let scenes = 0;
  for (const look of RIDES.filter((ride) => sightHalls(ride).length > 0)) {
    const { people, ride, sights } = await along(look);
    for (const { sight, group } of sights) {
      ride.z = group.position.z + STOPS_BEFORE;
      people.begin();
      sight.update(1 / 30);
      people.end();
      scenes += 1;
      const side = Math.sign(group.position.x);
      for (const { name, width, height, fov, wagon } of SIZES) {
        const camera = new THREE.PerspectiveCamera(fov, width / height, 0.1, 60);
        camera.position.set(0, 1.72, ride.z + 0.55);
        camera.rotation.set(-0.09, 0, 0, "YXZ");
        if (width < height) {
          const to = new THREE.Vector3(group.position.x * 0.75, 1.24, group.position.z).sub(camera.position);
          camera.rotation.set(Math.atan2(to.y, Math.hypot(to.x, to.z)) - 0.01, Math.atan2(-to.x, -to.z), 0, "YXZ");
        }
        camera.updateMatrixWorld();
        const share = coveredBy(wagon(side), boxesOf([group, people.group], camera, width, height), width, height);
        if (share > MOST_COVERED) covered.push(`${look} ${sight.hall} at ${name}: ${Math.round(share * 100)} in a hundred`);
        for (const id of Object.keys(WORN) as BodyId[]) {
          const shape = (people as unknown as { troupe: { crowds: Map<BodyId, { group: THREE.Group }> } }).troupe.crowds.get(id);
          if (shape && !NOT_BY_ITSELF.has(id) && coveredBy(wagon(side), boxesOf([shape.group], camera, width, height), width, height) > MOST_OF_A_THING_COVERED) covered.push(`${id} in ${look} ${sight.hall} at ${name}`);
        }
      }
    }
  }
  expect({ covered, scenes }).toEqual({ covered: [], scenes: 57 });
});
