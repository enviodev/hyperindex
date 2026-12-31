// Who has what on in the scenes beside the line: one thing that says a trade, for one doll at a time, on the same body for everybody.
import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Crowd } from "../src/world/assets.ts";
import type { DuckId } from "../src/life/ducks.ts";
import type { Grip } from "../src/play/hands.ts";
import { TouchedDucks } from "../src/ride/touched-ducks.ts";
import { sayOnlyOnce } from "../src/ride/told-when-seen.ts";
import { DUCK_WORDS } from "../src/story/duck-words.ts";
import { loadPeople, loadSights, sightHalls } from "../src/ride/sights/index.ts";
import { DUCKS } from "../src/ride/sights/scene.ts";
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
  const ride = { people, brakes: new Map<string, number>(), scene: new THREE.Scene(), z: 0, fast: false, isNarrow: false, glanceAt: null, speaksOf: null, tunnel: { falls: null }, hands: { add: () => {}, remove: () => {} }, services: { input: { held: new Set() }, audio: new Proxy({}, { get: () => () => {} }), talk: { busy: false }, gfx: { quality: "low", reducedMotion: false } } };
  const sights = await loadSights(look, ride as unknown as SightHost);
  return { people, ride, sights: sights.map((sight) => ({ sight, group: (sight as unknown as { group: THREE.Group }).group })) };
}

test("every duck takes the colour that its paint comes nearest to, from its bill to its tail, and where it is serious all of them are yellow", async () => {
  const drawn = async (look: RideId) => {
    const people = await loadPeople(look, "low");
    const seen = new Set<string>();
    const add = Crowd.prototype.add;
    const spy = vi.spyOn(Crowd.prototype, "add").mockImplementation(function (this: Crowd, matrix, color) {
      if (color) seen.add(color.getHexString());
      add.call(this, matrix, color);
    });
    people.begin();
    people.draw({ x: 0, z: 0, size: 1, color: DUCKS.whale });
    people.draw({ x: 0, z: 0, size: 1, color: new THREE.Color("#d2452f") });
    people.end();
    spy.mockRestore();
    return { seen: [...seen].toSorted(), are: people.drawn.map(({ duck }) => duck) };
  };
  const paint = (id: DuckId) => DUCKS[id].getHexString();
  expect([await drawn("genesis"), await drawn("peg")]).toEqual([
    { seen: [paint("bear"), paint("whale")].toSorted(), are: ["whale", "bear"] },
    { seen: [paint("newcomer")], are: ["plain", "plain"] },
  ]);
});

test("whoever touches a duck hears it squeak and once who it is, and it is pressed flat for a moment", async () => {
  const people = await loadPeople("genesis", "low");
  const [grips, heard]: [Grip[], unknown[]] = [[], []];
  const told = { data: { told: {}, played: 0 }, write: () => {} };
  const ducks = new TouchedDucks({ z: 5, scene: new THREE.Scene(), people, isStill: false, audio: { squeak: () => heard.push("squeak") }, answer: (line) => sayOnlyOnce(told, line, (one) => heard.push(one) > 0), hands: { add: (grip) => void grips.push(grip), remove: () => {} } });
  const draw = () => {
    people.begin();
    people.draw({ x: 0, z: 0, size: 1, color: DUCKS.hodler });
    people.draw({ x: 0, z: -20, size: 1, color: DUCKS.newcomer });
    people.end();
    ducks.update(0.1);
  };
  draw();
  const [near, far] = grips as Extract<Grip, { verb: "press" }>[];
  near!.onPress();
  draw();
  const isFlat = people.drawn.map(({ key }) => people.layer.of(key).stretch < 0);
  near!.onPress();
  expect({ heard, canBeTouched: [near!.enabled, far!.enabled], isFlat }).toEqual({ heard: ["squeak", DUCK_WORDS.hodler, "squeak"], canBeTouched: [true, false], isFlat: [true, false] });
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

test("the wagon is before less than a third of each scene, lying down and upright", async () => {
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
      }
    }
  }
  expect({ covered, scenes }).toEqual({ covered: [], scenes: 57 });
});
