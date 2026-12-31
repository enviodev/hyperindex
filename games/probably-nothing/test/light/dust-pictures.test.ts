import * as THREE from "three";
import { expect, test } from "vitest";
import { NEAR_HOLES } from "../../src/world/daylight-shaders.ts";
import { DUST_VERTEX } from "../../src/world/dust.ts";
import { DRAWING, DUST_PICTURES, drawnAt, dustPicture, type DustPicture, placesOf, secondsOf } from "../../src/world/dust-pictures.ts";
import { BEATS, type DaylightChapter } from "../../src/world/daylight-hours.ts";
import { HALL_LENGTH } from "../../src/world/hall-light.ts";
import { FALLS_APART } from "../../src/ride/extras/dust-pictures.ts";
import type { Ride } from "../../src/ride/ride.ts";
import { openWorld, SCREENS } from "../model/world.ts";
import { givenBy, LightOnPaper, lightOf, lstarOf } from "./lens-on-paper.ts";
import { readShader } from "./run-shader.ts";

// What the dust draws: whole, in the sun, and large enough to be made out. How many meet it, and that nobody speaks then, is in test/model/dust-pictures.late.ts.

/** Pixels of the picture's height on an upright phone, and between two specks of a line, from where it still is one. */
const PIXELS = { tall: 85, apart: 2.2 };
/** The least share of the light of its beam that a speck has, and metres to the floor and to the walls. */
const LIT = 0.35;
const OFF = 0.1;

const names = DUST_PICTURES.map((picture) => ({ name: `${picture.what} of ${picture.ride}`, picture }));
const middleOf = ({ hall, at: { x, y, into } }: DustPicture): THREE.Vector3 => new THREE.Vector3(x, y, -hall * HALL_LENGTH - into);

/** The wagon stands so many metres before it. */
async function standBefore(picture: DustPicture, away: number, size: Parameters<typeof openWorld>[0] = {}): Promise<{ ride: Ride; height: number; hole: number; camera: THREE.PerspectiveCamera }> {
  const world = await openWorld(size);
  world.startAgain(size);
  const ride = await world.ride(picture.ride), { z } = middleOf(picture);
  ride.skipTo(picture.hall - 1);
  ride.z = z + away;
  ride.brakes.set("the test", 0);
  await world.step(ride, 3);
  const { uHoles } = (ride as unknown as { dust: { shared: { uHoles: { value: THREE.Vector4[] } } } }).dust.shared;
  const opening = ride.tunnel.openings.filter(({ hall, side }) => hall === picture.hall && side === picture.side).sort((one, other) => Math.abs(one.z - z) - Math.abs(other.z - z))[0]!;
  const hole = uHoles.value.findIndex((one) => one.w > 0 && Math.abs(one.x - opening.x) + Math.abs(one.z - opening.z) < 1e-3);
  return { ride, height: size?.size?.height ?? SCREENS.computer.height, hole, camera: world.services.gfx.camera as THREE.PerspectiveCamera };
}
/** It is written for dots, which are told what a corner tells them. */
const shader = readShader(`out vec4 cornerAt;\nout float cornerSize;\n${DUST_VERTEX.replaceAll("gl_Position", "cornerAt").replaceAll("gl_PointSize", "cornerSize").replaceAll("varying", "out")}`, { IN_BEAMS: "" });
/** What the card makes of the specks that draw. */
function specks(ride: Ride, hole: number, camera: THREE.PerspectiveCamera, height: number, count = DRAWING): { x: number; y: number; light: number[]; size: number }[] {
  const [beams] = (ride as unknown as { dust: { layers: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>[] } }).dust.layers;
  const { geometry, material: { uniforms } } = beams!, [position, seed] = [geometry.getAttribute("position"), geometry.getAttribute("aSeed")];
  const given = { ...givenBy({ ...uniforms, uHeight: { value: height } }), viewMatrix: rows(camera.matrixWorldInverse), projectionMatrix: rows(camera.projectionMatrix), cameraPosition: camera.position.toArray(), modelMatrix: rows(new THREE.Matrix4()) };
  return Array.from({ length: count }, (_, which) => {
    const id = which * NEAR_HOLES + hole;
    const { cornerAt, cornerSize, vLight } = shader.run({ ...given, gl_VertexID: id, position: [position.getX(id), position.getY(id), position.getZ(id)], aSeed: [seed.getX(id), seed.getY(id), seed.getZ(id), seed.getW(id)] }) as { cornerAt: number[]; cornerSize: number; vLight: number[] };
    return { x: cornerAt[0]! / cornerAt[3]!, y: cornerAt[1]! / cornerAt[3]!, light: vLight, size: cornerSize };
  });
}
const rows = ({ elements }: THREE.Matrix4): number[][] => [0, 1, 2, 3].map((i) => elements.slice(i * 4, i * 4 + 4));

test("each of them is a line without a gap, and as tall as it says", () => {
  const wrong = DUST_PICTURES.flatMap((picture) => {
    const places = placesOf(picture), ys = places.map(({ y }) => y), xs = places.map(({ x }) => x);
    const gaps = places.map((place, i) => Math.min(...places.filter((_, j) => j !== i).map((other) => other.distanceTo(place))));
    const [tall, wide] = [Math.max(...ys) - Math.min(...ys), Math.max(...xs) - Math.min(...xs)];
    return places.length === DRAWING && Math.max(...gaps) < 0.025 && tall > picture.metres * 0.94 && tall <= picture.metres && wide <= picture.metres ? [] : [{ what: picture.what, tall, wide, gap: Math.max(...gaps) }];
  });
  expect(wrong).toEqual([]);
});
test.for(names)("$name is whole and in the sun, for every hour of its hall, on a phone and on a computer", { timeout: 60_000 }, async ({ picture }) => {
  const told = [];
  for (const screen of ["phone", "computer"] as const) {
    // From here on it may fall apart, and from nearer it is larger still.
    const size = SCREENS[screen], { ride, hole, camera, height } = await standBefore(picture, FALLS_APART.to, { size });
    const at = middleOf(picture), places = placesOf(picture);
    const { uHoles, uHoleSizes, uHoleWays } = (ride as unknown as { dust: { shared: Record<"uHoles" | "uHoleSizes" | "uHoleWays", { value: (THREE.Vector4 & THREE.Vector3)[] }> } }).dust.shared;
    // A hall has the hours of the beat that it is in, and those of the one before it while the light is on its way.
    const beats = BEATS[picture.ride as DaylightChapter], now = beats.findLastIndex(({ hall }) => hall <= picture.hall);
    const isOneHour = beats[now]!.hall < picture.hall || now === 0;
    const from = uHoles.value[hole]!, halfs = uHoleSizes.value[hole]!, way = uHoleWays.value[hole]!;
    const lit = places.map(({ x, y }) => {
      const point = at.clone().add(new THREE.Vector3(x, y, 0)).sub(from), along = point.x / way.x, beside = point.addScaledVector(way, -along);
      const place = [beside.z, beside.y];
      const share = shader.call("behindHole", [[place[0]! / halfs.x, place[1]! / halfs.y], [halfs.x, halfs.y], along]) as number;
      return along > 0.6 && along < from.w - 0.3 ? share : 0;
    });
    dustPicture.choose(picture);
    dustPicture.show(hole, at, 1, 1);
    const seen = specks(ride, hole, camera, height);
    dustPicture.clear();
    const pixels = seen.map(({ x, y }) => new THREE.Vector2((x * size.width) / 2, (y * height) / 2));
    const [low, high] = [Math.min(...pixels.map(({ y }) => y)), Math.max(...pixels.map(({ y }) => y))];
    const gaps = pixels.map((pixel, i) => Math.min(...pixels.filter((_, j) => j !== i).map((other) => other.distanceTo(pixel))));
    told.push({
      screen, isOneHour,
      isLit: Math.min(...lit) > LIT,
      isOff: places.every(({ x, y }) => at.y + y > OFF && Math.abs(at.x + x) < ride.tunnel.style.wall - OFF),
      isInside: seen.every(({ x, y }) => Math.abs(x) < 1 && Math.abs(y) < 1),
      isLarge: screen === "computer" || (high - low >= PIXELS.tall && Math.max(...gaps) <= PIXELS.apart),
    });
    ride.dispose();
  }
  const right = { isOneHour: true, isLit: true, isOff: true, isInside: true, isLarge: true };
  expect(told).toEqual([{ screen: "phone", ...right }, { screen: "computer", ...right }]);
});
/** How much brighter a line of it is than the wall behind it, from 0 to 100. */
const STANDS_OUT = 10;
test.for(names)("$name can be told from the wall behind it", { timeout: 60_000 }, async ({ picture }) => {
  const { ride, hole, camera, height } = await standBefore(picture, FALLS_APART.to, { size: SCREENS.phone }), at = middleOf(picture);
  const eye = new THREE.Vector3(0, 1.55, ride.z), light = LightOnPaper.of(ride, new THREE.Vector3(0, -1, 0));
  const behind = light.drawn({ paint: lightOf(ride.tunnel.style.bounce.walls), at: new THREE.Vector3(-ride.tunnel.style.wall * picture.side * -1, 1.2, at.z - 2), normal: new THREE.Vector3(picture.side * -1, 0, 0), eye });
  dustPicture.choose(picture);
  dustPicture.show(hole, at, 1, 1);
  const seen = specks(ride, hole, camera, height);
  dustPicture.clear();
  // A speck shines over about a third of its square, and there is one for so many pixels of the line, which is as wide as the specks are.
  const step = Math.hypot(((seen[1]!.x - seen[0]!.x) * SCREENS.phone.width) / 2, ((seen[1]!.y - seen[0]!.y) * height) / 2);
  const mean = [0, 1, 2].map((part) => seen.reduce((sum, speck) => sum + (speck.light[part]! * speck.size * 0.35) / Math.max(step, 1), 0) / seen.length);
  const { lens } = await import("./lens-on-paper.ts");
  const [wall, drawn] = [lstarOf(lens(behind)), lstarOf(lens(behind.map((part, i) => part + mean[i]!) as unknown as typeof behind))];
  ride.dispose();
  expect({ standsOut: drawn - wall > STANDS_OUT, wall, drawn }).toMatchObject({ standsOut: true });
});

test("the specks come together, stay and scatter, and nobody who wants less motion sees one of them fly", () => {
  const step = 1 / 60, all = [false, true].map((isStill) => Array.from({ length: Math.ceil(secondsOf(isStill) / step) + 1 }, (_, i) => drawnAt(i * step, isStill)));
  const told = all.map((drawn) => {
    const moves = drawn.slice(1).map(({ amount, sunk }, i) => Math.abs(amount - drawn[i]!.amount) + Math.abs(sunk - drawn[i]!.sunk));
    return {
      begins: drawn[0]!.amount, ends: [drawn.at(-1)!.amount, Math.round(drawn.at(-1)!.light * 1e6) / 1e6],
      stands: Math.round((drawn.filter(({ amount, light }) => amount === 1 && light === 1).length * step) * 10) / 10,
      // Between two pictures nothing goes anywhere unless its light is out.
      isSeenToMove: moves.some((move, i) => move > 0 && drawn[i]!.light > 0.05 && drawn[i + 1]!.light > 0.05),
    };
  });
  expect(told).toEqual([{ begins: 0, ends: [0, 1], stands: 1.7, isSeenToMove: true }, { begins: 0, ends: [0, 1], stands: 1.7, isSeenToMove: false }]);
});
