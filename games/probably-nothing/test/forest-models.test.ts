import { readFileSync } from "node:fs";
import sharp from "sharp";
import * as THREE from "three";
import { MeshBVH } from "three-mesh-bvh";
import { beforeAll, describe, expect, test } from "vitest";
import type { LevelBlock } from "../shared/types.ts";
import { ENDLESS, type Garden, type Growth, groundOutside, type Hole, plantAround, spotToLine, type Things, trianglesOf } from "../src/world/forest-plants.ts";
import { HallPlan } from "../src/world/hall-plan.ts";
import { STYLES, type StyleId } from "../src/world/looks.ts";

const PICTURES = "public/assets/forest";
/** Stands in for what was scanned: as large, and closed. */
const box = (x: number, y: number, z: number) => new THREE.BoxGeometry(x, y, z);
const things: Things = { stone: box(2.6, 1.3, 3.2), otherStone: box(2.1, 1.2, 2.7), log: box(3, 0.28, 0.26) };
const SUN = new THREE.Vector3(-Math.sin(1.05) * Math.cos(0.5), -Math.sin(0.5), Math.cos(1.05) * Math.cos(0.5));

const block = (number: number): LevelBlock => ({ number, hash: `0x${(number * 7919).toString(16)}`, time: 1438269973, fullness: 0.6, baseFee: 0, graffiti: "", transactions: 9, logs: 9, targets: [] });
function holesOf(styleId: StyleId, halls: number): Hole[] {
  const style = STYLES[styleId];
  return Array.from({ length: halls }, (_, index) => {
    const plan = new HallPlan({ data: block(46147 + index), index, along: index / 40, open: false, quiet: false, claimed: false, walked: false, sunny: 1, shelved: [{ side: 1, bay: 0 }], kept: style.keptBays(index), taken: [] }, style);
    style.build(plan);
    return plan.openings;
  }).flat();
}
function plantAll(holes: readonly Hole[]): Map<Hole, Garden> {
  return new Map(holes.map((hole) => {
    const neighbours = holes.filter(({ side }) => side === hole.side);
    return [hole, plantAround(hole, { neighbours, sunWay: hole.side === -1 ? null : SUN, number: neighbours.indexOf(hole), seed: `${hole.side} ${hole.z}`, things })];
  }));
}

let opacity: { data: Buffer; size: number };
beforeAll(async () => {
  const { data, info } = await sharp(`${PICTURES}/leaves.webp`).ensureAlpha().extractChannel(3).raw().toBuffer({ resolveWithObject: true });
  opacity = { data, size: info.width };
});
const trees = new WeakMap<Growth, { tree: MeshBVH; geometry: THREE.BufferGeometry }>();
function treeOf(growth: Growth): { tree: MeshBVH; geometry: THREE.BufferGeometry } {
  let found = trees.get(growth);
  if (!found) {
    const geometry = new THREE.BufferGeometry().setIndex([...growth.indices]);
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(growth.positions, 3)).setAttribute("uv", new THREE.Float32BufferAttribute(growth.uvs, 2));
    trees.set(growth, (found = { tree: new MeshBVH(geometry), geometry }));
  }
  return found;
}
/** What stops somebody's look: leaves only where their picture has some. */
function lookInto(growths: readonly (readonly [Growth, isCutOut: boolean])[]): (ray: THREE.Ray) => number {
  const inTheWay = growths.filter(([{ indices }]) => indices.length > 0).map(([growth, isCutOut]) => ({ ...treeOf(growth), isCutOut }));
  const [a, b, c, weights] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  return (ray) => {
    let nearest = Infinity;
    for (const { tree, geometry, isCutOut } of inTheWay) for (const { distance, point, face } of tree.raycast(ray, THREE.DoubleSide)) {
      if (distance >= nearest) continue;
      if (isCutOut) {
        const [position, uv] = [geometry.getAttribute("position") as THREE.BufferAttribute, geometry.getAttribute("uv") as THREE.BufferAttribute];
        THREE.Triangle.getBarycoord(point, a.fromBufferAttribute(position, face!.a), b.fromBufferAttribute(position, face!.b), c.fromBufferAttribute(position, face!.c), weights);
        const [u, v] = [uv.getX(face!.a) * weights.x + uv.getX(face!.b) * weights.y + uv.getX(face!.c) * weights.z, uv.getY(face!.a) * weights.x + uv.getY(face!.b) * weights.y + uv.getY(face!.c) * weights.z];
        if (opacity.data[Math.floor(v * opacity.size) * opacity.size + Math.floor(u * opacity.size)]! < 128) continue;
      }
      nearest = distance;
    }
    return nearest;
  };
}

/** Without the leaves at the back, which the light comes through. */
const shading = (growth: Growth): Growth => ({ ...growth, indices: growth.indices.filter((_, i) => growth.traits[growth.indices[i - (i % 3)]! * 4 + 1] !== ENDLESS) });

/** From the wagon, wherever it is while a hole is in view, leaned to both sides, through all of the hole. Metres behind the wall. */
function looksThrough(hole: Hole, gardens: Map<Hole, Garden>): number[] {
  const inReach = [...gardens].filter(([{ z }]) => Math.abs(z - hole.z) < 13);
  const look = lookInto(inReach.flatMap(([other, { always, near }]) => [[always.leaves, true], [always.solids, false], ...(other === hole ? [[near.leaves, true], [near.solids, false]] as const : [])] as const));
  const reached: number[] = [];
  for (let from = 9; from >= -3; from -= 2) for (const lean of [-0.3, 0, 0.3]) for (let i = 0; i < 5; i++) for (let j = 0; j < 4; j++) {
    const eye = new THREE.Vector3(lean, 1.72, hole.z + from);
    const through = spotToLine(hole)([((i + 0.5) / 5 - 0.5) * hole.width, hole.y + ((j + 0.5) / 4 - 0.5) * hole.height, 0], new THREE.Vector3());
    const way = through.clone().sub(eye).normalize();
    reached.push(look(new THREE.Ray(through, way)));
  }
  return reached;
}

const STYLES_SEEN = ["nursery", "courthouse", "wool", "market", "bank"] as const satisfies readonly StyleId[];
describe("the forest outside", { timeout: 120_000 }, () => {
  test("lets nobody look far, from any place of the wagon", () => {
    const looks = STYLES_SEEN.flatMap((style) => {
      const gardens = plantAll(holesOf(style, 6));
      return [...gardens.keys()].filter(({ side }) => side === 1 || side === -1).map((hole) => {
        const reached = looksThrough(hole, gardens);
        const within = (metres: number) => reached.filter((far) => far <= metres).length / reached.length;
        return { style, hole, within4: within(4), within8: within(8) };
      });
    });
    const mean = (of: "within4" | "within8") => looks.reduce((sum, look) => sum + look[of], 0) / looks.length;
    expect({ mostWithin4: mean("within4") > 0.9, nearlyAllWithin8: mean("within8") > 0.99, open: looks.filter(({ within8 }) => within8 < 0.9) }).toEqual({ mostWithin4: true, nearlyAllWithin8: true, open: [] });
  });

  test("leaves the middle of the light free", () => {
    const blocked = STYLES_SEEN.flatMap((style) => {
      const gardens = plantAll(holesOf(style, 6));
      return [...gardens].filter(([{ side }]) => side === 1).map(([hole, { always, near }]) => {
        const look = lookInto([[always.leaves, true], [shading(always.solids), false], [near.leaves, true], [near.solids, false]]);
        const spots = [-0.4, -0.2, 0, 0.2, 0.4].flatMap((across) => [-0.4, -0.2, 0, 0.2, 0.4].map((up) => new THREE.Vector3(hole.x, hole.y + up * hole.height, hole.z + across * hole.width)));
        return spots.filter((spot) => look(new THREE.Ray(spot, SUN.clone().negate())) < 6).length / spots.length;
      });
    });
    const mean = blocked.reduce((sum, share) => sum + share, 0) / blocked.length;
    expect({ mostlyFree: mean < 0.3, dark: blocked.filter((share) => share > 0.75).length }).toEqual({ mostlyFree: true, dark: 0 });
  });

  test("is planted the same way again, never the same way next door, and stays inside its budget", () => {
    const holes = holesOf("nursery", 12);
    const [first, second] = [plantAll(holes), plantAll(holes)];
    const sizes = [...first.values()].map(({ always, near }) => [trianglesOf(always), trianglesOf(near)] as const);
    const lines = ([1, -1] as const).map((side) => [...first].filter(([hole]) => hole.side === side).map(([, { near }]) => near.leaves.positions.length + near.solids.positions.length));
    expect({ same: JSON.stringify([...first.values()]) === JSON.stringify([...second.values()]), twins: lines.map((line) => line.filter((size, i) => size === line[i + 1]).length), tooMany: sizes.filter(([always, near]) => always > 1600 || near > 1000) }).toEqual({ same: true, twins: [0, 0], tooMany: [] });
  });

  test("stands on the ground, and only what is light comes in", () => {
    const holes = holesOf("market", 12);
    const wrong = [...plantAll(holes)].filter(([{ side }]) => side !== 0).flatMap(([hole, { always, near }]) => {
      const wall = Math.abs(hole.x);
      const inwards = (growth: Growth) => growth.positions.filter((_, i) => i % 3 === 0).map((x) => Math.abs(x) - wall);
      return [
        ...(Math.min(...inwards(always.solids)) < -0.02 ? ["a trunk is in the room"] : []),
        ...(Math.min(...inwards(near.leaves)) < -0.75 ? ["a leaf is far in the room"] : []),
        ...(near.leaves.positions.some((y, i, all) => i % 3 === 1 && y < -0.02 && Math.abs(all[i - 1]!) < wall) ? ["a leaf is under the floor"] : []),
      ];
    });
    const [hole] = holes.filter(({ side }) => side === 1);
    const ground = groundOutside(hole!, holes.filter(({ side }) => side === 1));
    expect({ wrong, underTheSill: ground(0, 0.15) < hole!.y - hole!.height / 2, rises: ground(0, 3.6) > ground(0, 0.4) }).toEqual({ wrong: [], underTheSill: true, rises: true });
  });

  test("is small to send", () => {
    const bytes = ["leaves.webp", "solids.webp", "solids-normal.webp", "things.glb"].map((name) => readFileSync(`${PICTURES}/${name}`).length).reduce((sum, size) => sum + size);
    expect(bytes).toBeLessThan(700 * 1024);
  });
});
