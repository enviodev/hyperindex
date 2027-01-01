import * as THREE from "three";
import { expect, test } from "vitest";
import { TAG } from "../../src/world/hall-plan.ts";
import { line } from "../../src/world/line.ts";
import { ACT, isInPicture, OUT } from "../../src/world/tag-swing.ts";
import { hasTwoFaces } from "../../src/world/tag-label.ts";
import type { ThingRecord } from "../../src/world/tunnel.ts";
import { play } from "./play.ts";
import { openWorld, PICTURE, SCREENS, type World } from "./world.ts";

const opening = openWorld();
const CORNERS = [-1, 1].flatMap((x) => [-1, 1].map((y) => new THREE.Vector3((x * TAG.width) / 2, (y * TAG.height) / 2, 0)));

/** What the tags do on a piece of a ride, picture by picture. */
async function watched(world: World, id: string, reducedMotion: boolean) {
  world.startAgain({ size: { ...SCREENS.computer, isStill: reducedMotion } });
  const ride = await world.ride(id), homes = new Map<ThingRecord, THREE.Matrix4>();
  for (const { records } of ride.tunnel.halls) for (const record of records) if (hasTwoFaces(record.data)) homes.set(record, record.tag.clone());
  const begun = new Map<ThingRecord, number>(), rests: number[] = [], sizes = new Set<number>();
  const { onPunchline } = ride.tagSwings;
  ride.tagSwings.onPunchline = (record) => {
    rests.push(world.second - begun.get(record)!);
    onPunchline!(record);
  };
  const moved = new Set<ThingRecord>(), hop = ride.shelves.hop.bind(ride.shelves);
  ride.shelves.hop = (record) => (moved.add(record), hop(record));
  let nearest = Infinity, last: ThingRecord | null = null;
  await play(world, ride, "does it", { seconds: 90, each: () => {
    const { out } = ride.tagSwings;
    if (out && out !== last) begun.set(out, world.second);
    last = out;
    for (const [{ tag, bay: { side } }] of homes) {
      const size = tag.getMaxScaleOnAxis();
      sizes.add(Math.round(size * 100) / 100);
      if (size > 1.001) nearest = Math.min(nearest, ...CORNERS.map((corner) => corner.clone().applyMatrix4(tag).x * side));
    }
  } });
  const areHome = [...homes].filter(([record, home]) => record !== ride.tagSwings.out && record.tag.equals(home)).length >= homes.size - 2;
  const missed = [...homes.keys()].filter((record) => record.read && record.thing && record.position.z > ride.z && !moved.has(record)).map(({ data }) => data.tag!.title);
  ride.dispose();
  return { missed, rests, nearest, sizes: [...sizes].sort(), areHome };
}

test("on a ride tags swing out clear of the wagon, wait for the eyes, turn over, and go home, and whatever has been read does its trick", { timeout: 120_000 }, async () => {
  const { missed, rests, nearest, sizes, areHome } = await watched(await opening, "jpegs", false);
  // A picture early or late.
  const shortest = Math.min(...rests), longest = Math.max(...rests);
  expect({ turned: rests.length >= 3, waits: shortest > ACT.out + ACT.flip / 2, isOverSoon: longest <= 2.5, isClear: nearest > OUT.clearOf - 1e-6, swings: sizes.length > 5, areHome, missed }).toEqual({ turned: true, waits: true, isOverSoon: true, isClear: true, swings: true, areHome: true, missed: [] });
});
test("with less motion they are out or at home, and still turn over", { timeout: 120_000 }, async () => {
  const { rests, sizes } = await watched(await opening, "head", true);
  expect({ turned: rests.length >= 3, sizes }).toEqual({ turned: true, sizes: [1, OUT.size] });
});
test("whoever leans in to a tag has all of it before their eyes, on its string and turned over, at a desk and on a phone", { timeout: 120_000 }, async () => {
  const world = await opening, seen: Record<string, unknown> = {};
  for (const screen of ["computer", "phone"] as const) {
    world.startAgain({ size: SCREENS[screen] });
    const ride = await world.ride("head"), { input, gfx } = world.services;
    const record = ride.tunnel.halls.flatMap(({ records }) => records).find(({ data }) => hasTwoFaces(data))!;
    const whole = { title: 0, punchline: 0 };
    const watch = () => {
      if (record.tag.getMaxScaleOnAxis() < OUT.size - 0.01 || !isInPicture(record.tag, gfx.camera)) return;
      if (record.face === 0) whole.title += PICTURE;
      else if (ride.hands.leaningTo?.id === record.tag) whole.punchline += PICTURE;
    };
    while (ride.z - record.position.z > 9) await world.step(ride, PICTURE, watch);
    const { x, y } = line.toWorld(new THREE.Vector3().setFromMatrixPosition(record.tag)).project(gfx.camera);
    world.point(x, y);
    input.press("press");
    await world.step(ride, PICTURE * 2, watch);
    input.release("press");
    await world.step(ride, 6, watch);
    seen[screen] = { title: whole.title > 0.8, punchline: whole.punchline > 1 };
    ride.dispose();
  }
  expect(seen).toEqual({ computer: { title: true, punchline: true }, phone: { title: true, punchline: true } });
});
test("what is drawn follows: each tag that is away hangs on a string from its bulb to its corner, and shows another side once it has turned", { timeout: 120_000 }, async () => {
  const world = await opening;
  world.startAgain({ size: SCREENS.computer });
  const ride = await world.ride("head"), wrong = new Set<string>(), sides = new Map<ThingRecord, Set<string>>();
  const drawn = ride.scene.getObjectByName("tags")!.children[0] as THREE.InstancedMesh, matrix = new THREE.Matrix4();
  const records = ride.tunnel.halls.flatMap(({ records: all }) => all).filter(({ data }) => hasTwoFaces(data));
  const homes = new Map(records.map((record) => [record, record.tag.clone()]));
  const end = (of: THREE.Matrix4, x: number, y: number) => new THREE.Vector3(x * TAG.width, y * TAG.height, 0).applyMatrix4(of);
  let away = 0;
  await play(world, ride, "only looks", { seconds: 45, each: () => {
    const cells = drawn.geometry.getAttribute("aExtra"), all = Array.from({ length: drawn.count }, (_, i) => {
      drawn.getMatrixAt(i, matrix);
      return { matrix: matrix.clone(), at: new THREE.Vector3().setFromMatrixPosition(matrix), cell: [cells.getX(i), cells.getY(i)].join(), isString: cells.getW(i) === 0 };
    });
    const swinging = records.filter((record) => !record.tag.equals(homes.get(record)!)), strings = all.filter(({ isString }) => isString);
    away = Math.max(away, swinging.length);
    if (strings.length !== swinging.length) wrong.add(`${strings.length} strings for ${swinging.length} tags`);
    for (const record of swinging) {
      const paper = all.find(({ at }) => at.distanceTo(new THREE.Vector3().setFromMatrixPosition(record.tag)) < 1e-4);
      if (paper) sides.set(record, (sides.get(record) ?? new Set()).add(`${record.face} ${paper.cell}`));
      else wrong.add("a tag is drawn where it isn't");
      const [bulb, corner] = [end(record.bulb, 0, 0), end(record.tag, record.bay.side / 2, 0.5)];
      if (!strings.some((string) => end(string.matrix, -0.5, 0).distanceTo(bulb) < 1e-3 && end(string.matrix, 0.5, 0).distanceTo(corner) < 1e-3)) wrong.add("a string hangs somewhere else");
    }
  } });
  ride.dispose();
  const turned = [...sides].filter(([{ face }]) => face === 1).map(([, seen]) => new Set([...seen].map((one) => one.split(" ")[1])).size);
  expect({ wrong: [...wrong], isAway: away > 0, hasTurned: turned.length > 1, sidesShown: Math.min(...turned) }).toEqual({ wrong: [], isAway: true, hasTurned: true, sidesShown: 2 });
});
