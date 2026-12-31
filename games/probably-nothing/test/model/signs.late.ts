// What hangs on the walls of every ride, from the seat of the wagon, with the real shelves, notes, scenes and toys around it: is it in plain sight, can it be read, is there too much of it, and does what was mended show.
import * as THREE from "three";
import { afterAll, beforeAll, expect, test } from "vitest";
import { mendedHalls } from "../../src/collapse/mended.ts";
import type { Ride } from "../../src/ride/ride.ts";
import { LOOKS } from "../../src/ride/looks-of-rides.ts";
import { RIDES, type RideId } from "../../src/together/rides.ts";
import type { HallPlan } from "../../src/world/hall-plan.ts";
import { line } from "../../src/world/line.ts";
import { STYLES } from "../../src/world/looks.ts";
import { decalAtlas, decalCell, type Decal } from "../../src/world/prints.ts";
import { tagOf } from "../../src/world/tag-label.ts";
import { FROM_GRANDAD, type Hanging, HANGS } from "../../src/world/what-hangs.ts";
import { isWritten } from "../shared/prints.ts";
import { nameOf, Picture } from "./eye.ts";
import { paperOf } from "./recording-canvas.ts";
import { openWorld, type World } from "./world.ts";

/** From the eye to the middle of it, in metres. A drawing is only looked at, and Grandad's are to be read. */
const FROM = { print: [8, 6, 4], card: [8.5, 6] };
/** Metres of its edge that something may be before: there is nothing on it there. */
const EDGE = 0.05;
const EYES = 1.62;
/** How a phone sees it that is held upright. */
const PHONE = { width: 390, height: 844, view: 78 };
/** Pixels of a phone. */
const LEAST = { letters: 12, plaster: 60 };
const MOST_TO_READ = 3;
/** Halls with more than that. Nothing is to be added there, and whoever takes something away takes it out of here. The tags are in src/story/hidden-gems.ts. */
const MORE_TO_READ: Readonly<Record<string, number>> = { "genesis 6": 4, "dao 5": 4, "defi 0": 5, "defi 1": 4, "halt 3": 4, "weekend 2": 4, "letters 2": 4, "locks 0": 4 };
/** Metres before an entrance, at one of which all of a mended post is in the picture of a phone. */
const BEFORE_THE_ARCH = Array.from({ length: 16 }, (_, i) => 7 + i / 10);
/** Of the nine points of a plaster: a toy on a shelf may be before one end of it. */
const ENOUGH_OF_NINE = 7;
/** Metres that a plaster may be before what it sticks on. */
const ON_THE_WOOD = [0.001, 0.012] as const;

const at = (z: number, target: THREE.Vector3): THREE.PerspectiveCamera => {
  const camera = new THREE.PerspectiveCamera(16, 1.6, 0.03, 60);
  line.toWorld(new THREE.Vector3(0, EYES, z), camera.position);
  camera.lookAt(line.toWorld(target));
  camera.updateMatrixWorld();
  return camera;
};
const sizeOf = (matrix: THREE.Matrix4) => new THREE.Vector3().setFromMatrixScale(matrix);
/** Nine points of a print, from edge to edge. */
const pointsOf = (matrix: THREE.Matrix4, edge = EDGE): THREE.Vector3[] => {
  const { x: width, y: height } = sizeOf(matrix);
  return [-1, 0, 1].flatMap((right) => [-1, 0, 1].map((up) => new THREE.Vector3(right * (0.5 - edge / width), up * (0.5 - edge / height), 0).applyMatrix4(matrix)));
};
/** What is before a print, from each of some places on the way to it. */
function before({ scene, tunnel }: { scene: THREE.Scene; tunnel: Pick<Ride["tunnel"], "update"> }, matrix: THREE.Matrix4, from: readonly number[]): string[] {
  const middle = new THREE.Vector3().setFromMatrixPosition(matrix);
  return from.flatMap((metres) => {
    tunnel.update(0, middle.z + metres);
    const picture = new Picture(scene, at(middle.z + metres, middle), { height: 180 });
    return hiddenBy(picture, matrix).map((what) => `${metres} m: ${what}`);
  });
}
const hiddenBy = (picture: Picture, matrix: THREE.Matrix4): string[] => {
  const hidden = pointsOf(matrix).filter((point) => !picture.sees(point));
  return [...new Set(hidden.map((point) => {
    const spot = picture.spotOf(point);
    const seen = spot && picture.at(spot.x, spot.y);
    return seen ? nameOf(seen.mesh) : "not in the picture";
  }))];
};
/** The camera of a phone in the wagon, which looks along the line. */
function phoneAt(z: number): THREE.PerspectiveCamera {
  const seat = new THREE.PerspectiveCamera(PHONE.view, PHONE.width / PHONE.height, 0.03, 60);
  seat.position.set(0, EYES, z);
  const camera = seat.clone();
  line.seeThrough(seat, camera);
  return camera;
}
const isInPicture = (camera: THREE.PerspectiveCamera, point: THREE.Vector3): boolean => {
  const { x, y, z } = line.toWorld(point.clone()).project(camera);
  return Math.abs(x) <= 1 && Math.abs(y) <= 1 && z < 1;
};
/** How large the smallest line of a card is on a phone, where the whole card is in the picture for the last time of somebody who looks ahead. A scene across from it turns the picture away: then it takes a slide of the finger to read the card. */
function lettersOf(card: Decal, matrix: THREE.Matrix4): number {
  const canvas = decalAtlas().image as HTMLCanvasElement;
  const [left, bottom, width, high] = decalCell(card);
  const [from, to] = [{ x: left * canvas.width, y: (1 - bottom - high) * canvas.height }, { x: (left + width) * canvas.width, y: (1 - bottom) * canvas.height }];
  const lines = paperOf(canvas)!.letterings.filter(({ x, y }) => x > from.x && x < to.x && y > from.y && y < to.y);
  // His name is under every one of them, and nobody has to read that again.
  const least = Math.min(...lines.filter(({ text }) => !/Grandad/.test(text)).map(({ pixels }) => pixels)) / (to.y - from.y);
  const middle = new THREE.Vector3().setFromMatrixPosition(matrix);
  let last = 0;
  for (let metres = 14; metres > 2; metres -= 0.1) {
    const camera = phoneAt(middle.z + metres);
    if (!pointsOf(matrix, 0).every((point) => isInPicture(camera, point))) continue;
    const [foot, head] = [-least / 2, least / 2].map((up) => line.toWorld(new THREE.Vector3(0, up, 0).applyMatrix4(matrix)).project(camera).y) as [number, number];
    last = ((head - foot) / 2) * PHONE.height;
  }
  return last;
}

const built = (ride: Ride): HallPlan[] => {
  const { tunnel } = ride as unknown as { tunnel: { halls: readonly unknown[]; build(hall: unknown): HallPlan } };
  return tunnel.halls.map((hall) => tunnel.build(hall));
};
const placeOf = ({ placed }: HallPlan, print: Decal): THREE.Matrix4 | undefined => placed.find(({ extra }) => String(extra) === String(decalCell(print)))?.matrix;
const isTooMuch = (place: string, count: number): boolean => count > (MORE_TO_READ[place] ?? MOST_TO_READ);

/** How long a plaster is on a phone, and how far its corners are before what is right behind them. */
function plasters(ride: Ride, { placed, start }: HallPlan, metres: number) {
  const camera = phoneAt(start + metres);
  ride.tunnel.update(0, start + metres);
  const picture = new Picture(ride.scene, camera, { height: PHONE.height });
  const cells = [decalCell("plaster"), decalCell("bluePlaster")].map(String);
  return placed.filter(({ extra, matrix }) => cells.includes(String(extra)) && Math.abs(matrix.elements[14]! - start) < 1.6 && sizeOf(matrix).y > 0.25).map(({ matrix }) => {
    const [left, right] = [picture.spotOf(new THREE.Vector3(-0.5, 0, 0).applyMatrix4(matrix))!, picture.spotOf(new THREE.Vector3(0.5, 0, 0).applyMatrix4(matrix))!];
    const others = placed.filter(({ part }) => /^(arch|shelf)$/.test(part)).flatMap(({ part, matrix: place }) => (crowdOf(ride, part) ?? []).map((geometry) => {
      const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
      mesh.matrixWorld.copy(place);
      return mesh;
    }));
    const off = [[-0.48, -0.2], [-0.48, 0.2], [0.48, -0.2], [0.48, 0.2]].map(([x, y]) => {
      const corner = new THREE.Vector3(x, y, 0).applyMatrix4(matrix);
      const [hit] = new THREE.Raycaster(corner, new THREE.Vector3(0, 0, -1).transformDirection(matrix), 0, 1).intersectObjects(others);
      return hit?.distance ?? Infinity;
    });
    return { metres, pixels: Math.hypot(left.x - right.x, left.y - right.y), free: pointsOf(matrix).filter((point) => picture.sees(point)).length, hidden: hiddenBy(picture, matrix), off };
  });
}
const showsMend = (two: ReturnType<typeof plasters>): boolean => two.length === 2 && two.every(({ pixels, free, off }) => free >= ENOUGH_OF_NINE && pixels >= LEAST.plaster && off.every((metres) => metres >= ON_THE_WOOD[0] && metres <= ON_THE_WOOD[1]));
/** The shapes that a part of the halls is drawn with. */
const crowdOf = (ride: Ride, part: string): THREE.BufferGeometry[] | undefined =>
  (ride.tunnel as unknown as { crowds: Map<string, { meshes: readonly THREE.InstancedMesh[] }> }).crowds.get(part)?.meshes.map(({ geometry }) => geometry);

test("a board before a print is noticed as soon as it hides more than its edge, one text too many is counted, and nothing is said of less", () => {
  const print = new THREE.Matrix4().makeRotationY(Math.PI / 2).setPosition(-3, 1.85, 0).scale(new THREE.Vector3(1.3, 0.98, 1));
  // Its lower edge is at 1.36, and the board is before that much of it.
  const boardOver = (metres: number) => {
    const board = new THREE.Mesh(new THREE.BoxGeometry(0.01, 2, 4), new THREE.MeshStandardMaterial());
    board.position.set(-2.95, 1.36 + metres - 1, 0);
    const scene = new THREE.Scene().add(board);
    scene.updateMatrixWorld();
    return before({ scene, tunnel: { update() {} } }, print, FROM.print).length;
  };
  expect({ hidden: [2, 0.07, 0.03].map(boardOver), tooMuch: [9, 4, 3].map((count) => isTooMuch("jpegs 2", count)), known: isTooMuch("defi 0", 6) }).toEqual({ hidden: [3, 3, 0], tooMuch: [true, true, false], known: true });
});

let world: World;
const usual = new Map(Object.entries(STYLES).map(([id, style]) => [id, style.build]));
beforeAll(async () => {
  world = await openWorld();
});
const measured: string[] = [];
afterAll(() => {
  for (const [id, build] of usual) STYLES[id as keyof typeof STYLES].build = build!;
  console.log(measured.join("\n"));
});

const ALL_THAT_FELL = ["cats", "yams", "twins", "doorman", "robot", "snooze"] as const;
test.each(RIDES)("%s: every print and every card of Grandad is in plain sight, no hall has too much to read, and what fell down is mended", async (id: RideId) => {
  const styleId = LOOKS[id].style;
  const mended = mendedHalls(id, ALL_THAT_FELL);
  STYLES[styleId].build = (plan) => {
    (plan.site as { isMended?: boolean }).isMended = mended.includes(plan.site.index);
    usual.get(styleId)!(plan);
  };
  const ride = await world.ride(id);
  const plans = built(ride);
  const table = (hung: Readonly<Record<number, Hanging>> | undefined) => Object.entries(hung ?? {}).map(([hall, { print }]) => ({ hall: Number(hall), print, matrix: placeOf(plans[Number(hall)]!, print) }));
  const [prints, cards] = [table(HANGS[styleId]), table(FROM_GRANDAD[styleId])];
  const letters = cards.map(({ print, matrix }) => (matrix ? lettersOf(print, matrix) : 0));
  const texts = plans.map(({ placed }, hall) => ({ place: `${id} ${hall}`, count: placed.filter(({ extra }) => isWritten(extra)).length + ride.tunnel.halls[hall]!.records.filter(({ data }) => tagOf(data)).length }));
  const mends = mended.map((hall) => {
    const views = BEFORE_THE_ARCH.map((metres) => plasters(ride, plans[hall]!, metres));
    return { shown: views.find(showsMend), views };
  });
  const wrong = {
    notThere: [...prints, ...cards].filter(({ matrix }) => !matrix).map(({ print }) => print),
    hidden: [...prints.map((it) => ({ ...it, from: FROM.print })), ...cards.map((it) => ({ ...it, from: FROM.card }))].flatMap(({ hall, print, matrix, from }) => (matrix ? before(ride, matrix, from).map((what) => `${hall} ${print} from ${what}`) : [])),
    tooSmall: letters.filter((pixels) => pixels < LEAST.letters),
    tooMuch: texts.filter(({ place, count }) => isTooMuch(place, count)).map(({ place, count }) => `${place}: ${count}`),
    notMended: mends.flatMap(({ shown, views }, i) => (shown ? [] : views.map((two) => `${mended[i]} from ${two.map(({ metres, pixels, hidden, off }) => `${metres.toFixed(1)} m: ${pixels.toFixed(0)} px, ${Math.max(...off).toFixed(3)} m off, behind ${hidden.join(" and ") || "nothing"}`).join("; ")}`))),
  };
  measured.push(`${id}: ${texts.map(({ count }) => count).join(" ")} to read, ${cards.map(({ print }, i) => `${print} ${letters[i]!.toFixed(1)} px`).join()} ${mends.flatMap(({ shown }) => shown ?? []).map(({ metres, pixels, off }) => `from ${metres.toFixed(1)} m plaster ${pixels.toFixed(0)} px, ${off.map((metres) => (metres * 1000).toFixed(1)).join("/")} mm`).join()}`);
  ride.dispose();
  expect(wrong).toEqual({ notThere: [], hidden: [], tooSmall: [], tooMuch: [], notMended: [] });
});
