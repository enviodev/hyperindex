import * as THREE from "three";
import { beforeAll, describe, expect, test } from "vitest";
import { countCosts } from "../src/engine/count-costs.ts";
import { type Page, megabytesOf, shadowMap, targetsOf } from "../src/engine/graphics-memory.ts";
import type { Quality } from "../src/settings.ts";
import { type RideId, RIDES } from "../src/together/rides.ts";
import { dearestDesk, deskTooDear, overPromised, tooDear } from "./budget/judge.ts";
import { KNOWN_LEFT } from "./budget/known-left.ts";
import { type MeasuredRide, measureRide, watchFiles } from "./budget/measure.ts";
import { timesWorkedOut } from "./budget/dots.ts";
import { type Column, type Desk, deskLimits, limitsOf, MOST_MEMORY, POT, promisedTo, SCREENS_HELD } from "./budgets.ts";
import { openWorld, PICTURE, SCREENS, type World } from "./model/world.ts";
import { BOOKED, type Booked, type Cost } from "./shared/booked.ts";

// Every ride has a price, and a pot that new things are paid from: ./budgets.ts. All of them are built here, a hall at a time, without a graphics card.

const NOTHING_LEFT = { things: [], hall: 0 };
let world: World;
const measured = new Map<RideId, MeasuredRide>();
/** The rides up to this one, in their order, for a file counts for the first of them that asks for it. */
async function measuredTo(last: RideId): Promise<MeasuredRide[]> {
  const rides = RIDES.slice(0, RIDES.indexOf(last) + 1);
  for (const ride of rides) if (!measured.has(ride)) measured.set(ride, await measureRide(world, ride));
  return rides.map((ride) => measured.get(ride)!);
}
const allMeasured = (): Promise<MeasuredRide[]> => measuredTo(RIDES.at(-1)!);
beforeAll(async () => {
  world = await openWorld({ size: SCREENS.phone });
  watchFiles();
}, 60_000);

describe.each(RIDES)("%s", (ride) => {
  test("costs no more than it may, and leaves nothing behind", async () => {
    const now = (await measuredTo(ride)).at(-1)!;
    expect({ tooDear: tooDear(ride, now, BOOKED), left: now.left.filter((name) => !KNOWN_LEFT.includes(name)) }).toEqual({ tooDear: [], left: [] });
  }, 120_000);
});
test("the wagon costs no more than it may", async () => {
  expect(deskTooDear(dearestDesk(await allMeasured()))).toEqual([]);
}, 120_000);
test("no ride has been promised more than there is in its pot", () => {
  expect(overPromised(RIDES, BOOKED)).toEqual([]);
});

test("nothing is known to be left behind that isn't any more", async () => {
  const left = new Set((await allMeasured()).flatMap((ride) => ride.left));
  expect(KNOWN_LEFT.filter((name) => !left.has(name))).toEqual([]);
}, 120_000);

describe("the book itself", () => {
  const limits = limitsOf("defi", promisedTo("defi", {})), columns = Object.keys(limits) as Column[];
  const judge = (costs: typeof limits, booked: Readonly<Record<string, Booked>> = {}) => tooDear("defi", { costs, dearest: NOTHING_LEFT }, booked).map((line) => line.split(":")[0]);
  test("each column holds at its limit, and fails at one more", () => {
    const told = columns.map((column) => [column, judge(limits), judge({ ...limits, [column]: limits[column] + 1 })]);
    expect(told).toEqual(columns.map((column) => [column, [], [`defi, ${column}`]]));
  });
  test("so does the wagon", () => {
    const desk = deskLimits(), names = Object.keys(desk) as (keyof Desk)[];
    expect(names.map((column) => [deskTooDear(desk), deskTooDear({ ...desk, [column]: desk[column] + 1 }).length])).toEqual(names.map(() => [[], 1]));
  });
  test("whoever books more triangles may have them until the pot is empty, and shadows of them", () => {
    const booking = (cost: Cost, value: number): Record<string, Booked> => ({ "a new thing": { costs: [{ ride: "defi", [cost]: value }] } });
    const more = { ...limits, triangles: limits.triangles + 5000, sunTriangles: limits.sunTriangles + 5000 };
    const costs = Object.keys(POT) as Cost[];
    expect({ unbooked: judge(more), booked: judge(more, booking("triangles", 5000)), full: costs.map((cost) => overPromised(["defi"], booking(cost, POT[cost])).length), overfull: costs.map((cost) => overPromised(["defi"], booking(cost, POT[cost] + 1)).length) })
      .toEqual({ unbooked: ["defi, triangles", "defi, sunTriangles"], booked: [], full: costs.map(() => 0), overfull: costs.map(() => 1) });
  });
  test("what is too dear is told with what is dear in it, and what is left", () => {
    const [told] = tooDear("locks", { costs: { ...limitsOf("locks", promisedTo("locks", {})), draws: 300 }, dearest: { hall: 1, things: [{ name: "padlock", many: 113, triangles: 928 }] } }, { gulls: { costs: [{ ride: "locks", draws: 3 }] } });
    expect(told).toBe(`locks, draws: 300, and ${limitsOf("locks", promisedTo("locks", {})).draws + 3} is the most. The dearest are in hall 1: padlock 113 times 928 = 105k. Left in the pot: 60k triangles, 9 draws, 4 programs, 6 bodies, 24 movingThings, 512 geometryKb, 80 filesKb`);
  });
});

describe("the counter", () => {
  const wall = (z: number, material: THREE.Material) => {
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(9, 9), material);
    mesh.position.z = z;
    mesh.updateMatrixWorld();
    return mesh;
  };
  test("counts many as many, their shapes once, and what is hidden not at all", () => {
    const material = new THREE.MeshStandardMaterial(), many = new THREE.InstancedMesh(new THREE.BoxGeometry(), material, 10);
    many.count = 7;
    many.castShadow = true;
    many.onBeforeShadow = (_renderer, _object, _camera, light) => void (many.count = light instanceof THREE.PerspectiveCamera ? 2 : 0);
    many.onAfterShadow = () => void (many.count = 7);
    const hidden = wall(0, material);
    hidden.visible = false;
    const { draws, triangles, casters, torchTriangles, sunTriangles, lights, programs, geometries, geometryBytes } = countCosts(new THREE.Group().add(many, wall(0, material), hidden, new THREE.PointLight()));
    // A box has 24 corners of 8 numbers and 36 places in its index, a wall 4 and 6. A place of its own is 16 numbers.
    expect({ draws, triangles, casters, torchTriangles, sunTriangles, lights, programs: programs.size, geometries: geometries.size, geometryBytes }).toEqual({ draws: 2, triangles: 86, casters: 1, torchTriangles: 24, sunTriangles: 0, lights: 1, programs: 2, geometries: 2, geometryBytes: 24 * 32 + 72 + 4 * 32 + 12 + 640 });
  });
  test("a dot behind something that is there already costs nothing", () => {
    const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 50);
    camera.updateMatrixWorld();
    // The older material is drawn first.
    const [first, second] = [new THREE.MeshBasicMaterial(), new THREE.MeshBasicMaterial()];
    expect([timesWorkedOut(new THREE.Group().add(wall(-2, first), wall(-3, second)), camera), timesWorkedOut(new THREE.Group().add(wall(-3, first), wall(-2, second)), camera)]).toEqual([1, 2]);
  });
});

/** Of the shadow of the sun, which src/world/daylight.ts makes for each quality. */
const SUN: Record<Quality, { x: number; y: number }> = { low: { x: 0, y: 0 }, medium: { x: 2048, y: 512 }, high: { x: 4096, y: 1024 } };
const takes = (quality: Quality, page: Page): number => megabytesOf([...targetsOf(quality, page), shadowMap("shadow of the sun", SUN[quality])]);
test("pictures that others are made from fit on the card of a phone", () => {
  const all = Object.keys(MOST_MEMORY) as Quality[];
  const tooMuch = all.flatMap((quality) => SCREENS_HELD.filter((page) => takes(quality, page) > MOST_MEMORY[quality]).map((page) => `${quality}, ${page.width} by ${page.height}: ${takes(quality, page).toFixed(0)} MB`));
  // The next larger picture that somebody could think of: another colour of half the size.
  const grown = takes("medium", SCREENS_HELD[2]) + megabytesOf([{ ...targetsOf("medium", SCREENS_HELD[2]).find(({ name }) => name === "rays, traced")! }]);
  expect({ tooMuch, isNoticed: grown > MOST_MEMORY.medium }).toEqual({ tooMuch: [], isNoticed: true });
});
test("the shadow of the sun has the size that it is counted with", async () => {
  world.startAgain({ size: SCREENS.phone });
  const { gfx } = world.services, ride = await world.ride("genesis"), { sun } = ride.daylight, sizes: Record<string, { x: number; y: number }> = {};
  for (const quality of Object.keys(SUN) as Quality[]) {
    gfx.quality = quality;
    await world.step(ride, PICTURE);
    sizes[quality] = sun.castShadow ? { x: sun.shadow.mapSize.x, y: sun.shadow.mapSize.y } : { x: 0, y: 0 };
  }
  ride.dispose();
  expect(sizes).toEqual(SUN);
}, 60_000);
