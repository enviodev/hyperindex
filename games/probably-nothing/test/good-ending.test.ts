// The end of all of it: something enormous comes to see whether the row of boxes stands, and it does.
import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { boxAt, BOXES, NextBox, PLAYERS_BOX, pushedAt } from "../src/play/machines.ts";
import type { MachineSounds } from "../src/play/machines/machine.ts";
import { FRIENDS } from "../src/ride/den-people.ts";
import { GiantVisit } from "../src/ride/good-ending/giant-visit.ts";
import { ASKS_AT, GONE_AT, momentAt, STANDS_AT } from "../src/ride/good-ending/visit-film.ts";
import type { Ride } from "../src/ride/ride.ts";
import { HALF_WIDTH } from "../src/world/surfaces.ts";
import { MORNING } from "../src/story/script.ts";
import { paperOnly } from "./paper-only.ts";

vi.mock("../src/world/assets.ts", async (original) => ({ ...(await original<object>()), place: async () => new THREE.Group() }));
beforeEach(paperOnly);
afterEach(() => vi.unstubAllGlobals());

const DT = 1 / 10;
const silent = new Proxy({}, { get: () => () => {} });
const every = (from: number, to: number, step = 0.05) => Array.from({ length: Math.round((to - from) / step) + 1 }, (_, i) => from + i * step);

test("nothing in the picture jumps, the finger waits, no box goes through the next, and the row stands in the end", () => {
  const numbers = (now: number) => {
    const { near, shade, lid, holds, fingers, head, aside, leansIn, stoops, crooked, lampsUp, leans } = momentAt(now);
    return [near, shade, lid, holds, ...fingers, head, aside, leansIn, stoops, crooked * 5, lampsUp, leans(0) / 26, leans(8) / 26];
  };
  const jumps = every(-1, GONE_AT).filter((now) => numbers(now).some((value, i) => Math.abs(value - numbers(now - 0.05)[i]!) > 0.12));
  const through = every(ASKS_AT, STANDS_AT).filter((now) => every(0, 7, 1).some((along) => momentAt(now).leans(along) - momentAt(now).leans(along + 1) < -26));
  const [asks, most, stands, gone] = [ASKS_AT, 30, STANDS_AT, GONE_AT].map((now) => {
    const { hand, tenth, head, shade, holds, leans } = momentAt(now!);
    return { finger: hand.to, tenth, sees: head * (1 - momentAt(now!).aside), shade, holds, leans: Math.round(leans(0)) };
  });
  expect({ jumps, through, asks, most, stands, gone }).toEqual({
    jumps: [],
    through: [],
    asks: { finger: "beside", tenth: "nowhere", sees: 1, shade: 1, holds: 1, leans: 0 },
    most: { finger: "beside", tenth: "nowhere", sees: 1, shade: 1, holds: 1, leans: 26 },
    stands: { finger: "beside", tenth: "nowhere", sees: 1, shade: 1, holds: 1, leans: 0 },
    gone: { finger: "away", tenth: "stands", sees: 0, shade: 0, holds: 0, leans: 0 },
  });
});

test("nobody sits in the row of boxes, and there is room for one more", () => {
  const row = every(0, BOXES, 1).map((i) => boxAt(i).x + 1.9);
  expect({ inTheRow: FRIENDS.filter(({ at: [x, , z] }) => Math.abs(z + 20) < 0.6 && row.some((box) => Math.abs(box - x) < 0.7)), boxes: BOXES, last: PLAYERS_BOX, pushed: pushedAt(0).x > 0.3 }).toEqual({ inTheRow: [], boxes: 9, last: 8, pushed: true });
});

interface Player {
  /** Seconds after the finger begins to wait that they hold the lamp on the row. */
  shinesAfter?: number;
  /** Seconds at which they pull the lever. */
  levers?: readonly number[];
  reducedMotion?: boolean;
  isUpright?: boolean;
  /** After every frame. */
  frame?(now: number, scene: THREE.Scene, visit: GiantVisit, ride: Ride): void;
}
/** What somebody hears and does, until it has gone. */
async function played({ shinesAfter = Infinity, levers = [], reducedMotion = false, isUpright = false, frame }: Player) {
  const row = new NextBox(silent as MachineSounds, await NextBox.make());
  row.group.position.set(1.9, 0, -20);
  const visit = await GiantVisit.load();
  const said: string[] = [];
  /** The last that was said stays up until somebody goes on. */
  let isCardUp = false;
  const steps: number[] = [];
  const audio = new Proxy({}, { get: (_, sound) => (sound === "giantStep" ? (near: number) => steps.push(near) : () => {}) });
  const aim = { x: 0, y: 0 };
  const [body, duck] = [new THREE.Group(), new THREE.Group()];
  const perch = new THREE.Object3D();
  const ride = {
    scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(62, isUpright ? 9 / 19 : 16 / 9), duck: { object: duck },
    cart: { lights: () => (aim.x ? 1 : 0), wagon: { body, anchors: { perch }, gm9: { group: new THREE.Group() } } },
    services: { audio, talk: { busy: false, say: async (lines: readonly (readonly [string, string])[]) => void ((isCardUp = true), said.push(...lines.map(([, text]) => text))), goOn: () => void (isCardUp = false) }, input: { finger: aim }, gfx: { reducedMotion, fadeTo: async () => {} } },
  } as unknown as Ride;
  visit.addTo(ride, 0, row);
  let [stoodAt, waited, mostLean, isOver, seconds] = [-1, 0, 0, false, 0];
  visit.onStands = () => (stoodAt = visit.now);
  void visit.play(ride).then(() => (isOver = true));
  let [duckLow, duckHigh] = [0, 0];
  const boxes = () => row.group.children.filter(({ rotation }) => rotation.z !== 0).map(({ rotation }) => rotation.z);
  const pulls = [...levers];
  for (; !isOver && seconds < 200; seconds += DT) {
    for (let i = 0; i < 8; i++) await Promise.resolve();
    if (seconds >= (pulls[0] ?? Infinity)) (pulls.shift(), void visit.skip(ride));
    waited = visit.now === ASKS_AT ? waited + DT : waited;
    if (waited >= shinesAfter) aim.x = 0.5;
    visit.update(ride, DT);
    row.update(DT);
    frame?.(visit.now, ride.scene, visit, ride);
    [duckLow, duckHigh] = [Math.min(duckLow, duck.position.y), Math.max(duckHigh, duck.position.y)];
    mostLean = Math.max(mostLean, ...boxes());
  }
  const sizes = new Set<number>();
  for (const part of ride.scene.children) part.updateMatrixWorld(true);
  ride.scene.traverse((object) => /1$|wrist|hand|head/.test(object.name) && sizes.add(Math.round(object.getWorldScale(new THREE.Vector3()).x * 100) / 100));
  const { visible, position } = row.tenth;
  visit.dispose();
  row.dispose();
  return { said, isCardUp, steps: steps.length, seconds: Math.round(seconds), leant: Math.round(THREE.MathUtils.radToDeg(mostLean)), stands: boxes().length === 0, tenth: visible && Math.abs(position.x - boxAt(BOXES).x) < 0.001, hasBeenSaved: stoodAt >= STANDS_AT, sizes: [...sizes], duckBobs: Number.isNaN(duckLow) ? NaN : Math.round((duckHigh - duckLow) * 1000) };
}
const [nothing, lamp] = [MORNING.itsNothing[0]![1], MORNING.lampOnBoxes[0]![1]];
const ends = { isCardUp: false, leant: 26, stands: true, tenth: true, hasBeenSaved: true, sizes: [1], duckBobs: 14 };

test("it pushes the row, which stays up, and adds a box: with a lamp on the row, without one, by the lever, and in still pictures", async () => {
  const [shone, waited, once, twice, still] = [await played({ shinesAfter: 1 }), await played({}), await played({ shinesAfter: 1, levers: [3] }), await played({ levers: [3, 6] }), await played({ shinesAfter: 1, reducedMotion: true })];
  expect({ shone, waited, once, twice, still }).toEqual({
    shone: { said: [nothing], steps: 7, seconds: 57, ...ends },
    waited: { said: [nothing, lamp], steps: 7, seconds: 62, ...ends },
    once: { said: [], steps: 4, seconds: 32, ...ends, duckBobs: 8 },
    twice: { said: [], steps: 1, seconds: 6, ...ends, leant: 0, duckBobs: 8 },
    still: { said: [nothing], steps: 3, seconds: 20, ...ends, duckBobs: 0 },
  });
}, 120_000);

/** At the end of the hall, up to a metre under its top: it leans over that, and its own chin hides where it lies on it. */
const WALL = new THREE.Box3(new THREE.Vector3(-HALF_WIDTH, 0, -25.2), new THREE.Vector3(HALF_WIDTH, 3.55, -24.8));
test.each([["wide", false], ["upright", true]] as const)("its head comes and goes behind the wall, and never through it, in a picture that is %s", async (_, isUpright) => {
  const through = new Set<number>();
  const at = new THREE.Vector3();
  await played({
    shinesAfter: 0.5, isUpright,
    frame(now, scene) {
      scene.updateMatrixWorld();
      scene.traverseVisible((part) => {
        // Its hands may come in, and they are of other bark.
        if (!(part instanceof THREE.Mesh) || !part.userData["unbent"]) return;
        const corners = part.geometry.getAttribute("position");
        for (let i = 0; i < corners.count; i++) if (WALL.containsPoint(at.fromBufferAttribute(corners, i).applyMatrix4(part.matrixWorld))) return void through.add(Math.round(now * 10) / 10);
      });
    },
  });
  expect([...through]).toEqual([]);
}, 120_000);

/** Metres of the den: the eyes of whoever drives, while the wagon stands there. */
const EYES = new THREE.Vector3(0, 1.72, -13.45);
/** In the joint of its neck, and the middle of a box over the den. */
const [UNDER_BROW, ROW_AT] = [new THREE.Vector3(0, 2.12, 3.4), new THREE.Vector3(1.9, 1.25, -20)];
/** Shares of half the picture's height: under the card with what is said, over what stands on the wagon. */
const CLEAR = { top: 0.43, bottom: -0.35 };
test.each([["wide", false], ["upright", true]] as const)("while it waits for the lamp, the shade under its brow and the row of boxes are both in a picture that is %s", async (_, isUpright) => {
  const camera = new THREE.PerspectiveCamera(isUpright ? 78 : 62, isUpright ? 9 / 19 : 16 / 9);
  const brow = new THREE.Vector3();
  const looksAt = new THREE.Vector3();
  const seen = { brow: 9, row: 9 };
  await played({
    shinesAfter: 0.5, isUpright,
    frame(now, scene, visit, ride) {
      if (now !== ASKS_AT) return;
      scene.updateMatrixWorld();
      const neck = scene.getObjectByProperty("name", "neck")!;
      camera.position.copy(EYES);
      camera.lookAt(visit.lookAt(ride, looksAt));
      camera.updateMatrixWorld();
      [seen.brow, seen.row] = [neck.localToWorld(brow.copy(UNDER_BROW)).project(camera).y, boxAt(4).add(ROW_AT).project(camera).y];
    },
  });
  expect({ brow: seen.brow < CLEAR.top || seen.brow, row: seen.row > CLEAR.bottom || seen.row }).toEqual({ brow: true, row: true });
}, 120_000);
