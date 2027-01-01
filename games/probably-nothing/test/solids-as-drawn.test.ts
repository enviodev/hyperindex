// The boxes that toys bounce off are where something is drawn, and nowhere else.
import * as THREE from "three";
import { MeshBVH } from "three-mesh-bvh";
import { expect, test } from "vitest";
import { A_TURN, readingOf, type SolidPiece, solidsOf } from "../src/play/solids-of.ts";
import { isSeen, meshesIn } from "../src/play/standing.ts";
import { eachScene } from "./every-scene.ts";
import { nameOf } from "./scenes-at-moments.ts";

/** Places in the box round a thing that are looked at. */
const PLACES = 2500;
/** Metres that nobody sees a toy off something, or in it. */
const NOBODY_SEES = 0.02;
/** Of all that is a box or is drawn, the share at most that is only one of the two. */
const WRONG = 0.25;
/** Bent, and thinner than what a scene is looked at in, so that some air is in with them. */
const HOLLOW: Readonly<Record<string, string>> = {
  "tucked blanket": "the computer that it is tucked round",
  bathtub: "the water and the foam",
  "umbrella #5fb0ae": "a roof that is a millimetre thick, over somebody's head",
  "umbrella #ffc83d": "a roof that is a millimetre thick, over somebody's head",
  "glass of a jar": "the coins in it",
  "what the radio says": "three arcs in the air, as one draws what is heard",
  "light of peg 7 right": "two panes that stand at a corner, behind a wall",
};
/** Halton's numbers: spread evenly, and the same each time. */
function between0And1(i: number, base: number): number {
  let [part, share] = [0, 1 / base];
  for (let left = i + 1; left > 0; left = Math.floor(left / base), share /= base) part += (left % base) * share;
  return part;
}
/** Up, down and aside, and along no edge that somebody would draw. */
const WAYS = [[0.031, 1, 0.047], [0.053, -1, 0.029], [0.913, 0.043, 0.402]].map((way) => new THREE.Vector3(...way).normalize());
const ray = new THREE.Ray();
/** A jar without a lid has an inside too, but whoever looks straight up out of it sees the sky. */
const isIn = (skin: MeshBVH, at: THREE.Vector3): boolean =>
  WAYS.every((way) => {
    ray.set(at, way);
    return skin.raycast(ray, THREE.DoubleSide).reduce((round, { face }) => round + Math.sign(face!.normal.dot(way)), 0) !== 0;
  });
const near = { point: new THREE.Vector3(), distance: 0, faceIndex: 0 };
const skinOf = (geometry: THREE.BufferGeometry): MeshBVH => {
  const { array } = (geometry.index ? geometry.toNonIndexed() : geometry).getAttribute("position");
  return new MeshBVH(new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(Float32Array.from(array), 3)));
};
/** Metres that a place is outside of a box or a ball. Below 0 it is in it. */
function offOf({ half, at, turn, isBall }: SolidPiece, place: THREE.Vector3): number {
  const own = place.clone().sub(at).applyQuaternion(turn.clone().invert());
  return isBall ? own.length() - half.x : Math.max(Math.abs(own.x) - half.x, Math.abs(own.y) - half.y, Math.abs(own.z) - half.z);
}
const corners = [-1, 1].flatMap((x) => [-1, 1].flatMap((y) => [-1, 1].map((z) => new THREE.Vector3(x, y, z))));
/** The share of it that is air in a box, or drawn and in no box. */
function wrongIn(meshes: readonly THREE.Mesh[]): number {
  const skins = meshes.map(({ geometry }) => skinOf(geometry));
  const solids = meshes.flatMap(({ geometry }) => solidsOf(geometry));
  const box = meshes.reduce((all, { geometry }) => (geometry.computeBoundingBox(), all.union(geometry.boundingBox!)), new THREE.Box3());
  for (const { half, at, turn } of solids) for (const corner of corners) box.expandByPoint(corner.clone().multiply(half).applyQuaternion(turn).add(at));
  const size = box.getSize(new THREE.Vector3());
  let [all, wrong] = [0, 0];
  for (let i = 0; i < PLACES; i++) {
    const place = new THREE.Vector3(between0And1(i, 2), between0And1(i, 3), between0And1(i, 5)).multiply(size).add(box.min);
    const off = Math.min(...solids.map((solid) => offOf(solid, place)));
    const isDrawn = skins.some((skin) => isIn(skin, place));
    all += Number(isDrawn || off < 0);
    if (isDrawn ? off > NOBODY_SEES : off < 0 && skins.every((skin) => skin.closestPointToPoint(place, near)!.distance > NOBODY_SEES)) wrong++;
  }
  return all ? wrong / all : 0;
}

test("what a toy bounces off is what is drawn: of each thing in each scene, no more than a quarter is only one of the two", { timeout: 110_000 }, async () => {
  const known = new Set<string>();
  const wrong: string[] = [];
  const hollow = new Set<string>();
  let many = 0;
  await eachScene((scene) => {
    scene.goTo(scene.still);
    const things = new Map<string, THREE.Mesh[]>();
    for (const mesh of meshesIn(scene.group)) {
      if (!isSeen(mesh) || !solidsOf(mesh.geometry).length) continue;
      const name = (mesh.material as THREE.Material).transparent ? "glass of a jar" : mesh.name || mesh.parent!.name || `light of ${nameOf(scene)}`;
      things.set(name, [...(things.get(name) ?? []).filter((other) => mesh.parent !== scene.group && other.parent === mesh.parent), mesh]);
    }
    for (const [name, meshes] of things) {
      const same = `${name} ${meshes.reduce((sum, { geometry }) => sum + solidsOf(geometry).length, 0)}`;
      if (known.has(same)) continue;
      known.add(same);
      many++;
      const share = wrongIn(meshes);
      if (share <= WRONG) continue;
      if (HOLLOW[name]) hollow.add(name);
      else wrong.push(`${nameOf(scene)}: ${Math.round(share * 100)}% of ${name}`);
    }
  });
  expect({ areMany: many > 150, wrong, hollow: [...hollow].sort() }).toEqual({ areMany: true, wrong: [], hollow: Object.keys(HOLLOW).sort() });
});

test("no scene is looked at for longer in one go than a picture has to spare, and all of it is counted", async () => {
  const wrong = new Set<string>();
  let corners = 0, looked = 0, longest = 0;
  const read = new Set<THREE.BufferGeometry>();
  await eachScene(({ sight: { group } }) => {
    for (const { geometry, name, parent } of meshesIn(group)) {
      if (read.has(geometry)) continue;
      read.add(geometry);
      corners += geometry.index?.count ?? geometry.getAttribute("position").count;
      for (const turn of readingOf(geometry.clone())) {
        looked += turn;
        longest = Math.max(longest, turn);
        if (!(turn <= A_TURN * 2)) wrong.add(`${name || parent?.name}: ${turn}`);
      }
    }
  });
  expect({ wrong: [...wrong], isCounted: looked > corners, isCut: longest >= A_TURN }).toEqual({ wrong: [], isCounted: true, isCut: true });
});
