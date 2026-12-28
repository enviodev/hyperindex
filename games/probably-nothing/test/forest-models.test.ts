import { readdirSync, readFileSync } from "node:fs";
import sharp from "sharp";
import * as THREE from "three";
import { MeshBVH } from "three-mesh-bvh";
import { beforeAll, describe, expect, test } from "vitest";
import type { LevelBlock } from "../shared/types.ts";
import { type Garden, type Growth, groundOutside, type Hole, plantAround, spotToLine, type Things, trianglesOf } from "../src/world/forest-plants.ts";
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

/** Whether a look ends in the undergrowth of the pictures, five steps behind the wall. It has no gaps from a little under the eyes on: see daylight-shaders.ts. */
function endsInUndergrowth({ origin, direction }: THREE.Ray): boolean {
  const high = direction.y / Math.hypot(direction.x, direction.z);
  return 2.2 * (high + (origin.y - 1.6) / 5.5) * 0.62 < -0.17;
}

/** From the wagon, wherever it is while a hole is in view, leaned to both sides, through all of the hole. What a look ends at, or nothing where it goes on between the trunks into the haze. */
function looksThrough(hole: Hole, gardens: Map<Hole, Garden>): ("model" | "undergrowth" | "haze")[] {
  const inReach = [...gardens].filter(([{ z }]) => Math.abs(z - hole.z) < 13);
  const look = lookInto(inReach.flatMap(([other, { always, near }]) => [[always.leaves, true], [always.solids, false], ...(other === hole ? [[near.leaves, true], [near.solids, false]] as const : [])] as const));
  const reached: ("model" | "undergrowth" | "haze")[] = [];
  for (let from = 9; from >= -3; from -= 2) for (const lean of [-0.3, 0, 0.3]) for (let i = 0; i < 5; i++) for (let j = 0; j < 4; j++) {
    const eye = new THREE.Vector3(lean, 1.72, hole.z + from);
    const through = spotToLine(hole)([((i + 0.5) / 5 - 0.5) * hole.width, hole.y + ((j + 0.5) / 4 - 0.5) * hole.height, 0], new THREE.Vector3());
    const way = through.clone().sub(eye).normalize();
    const ray = new THREE.Ray(through, way);
    reached.push(look(ray) <= 4 ? "model" : endsInUndergrowth(ray) ? "undergrowth" : "haze");
  }
  return reached;
}

const STYLES_SEEN = ["nursery", "courthouse", "wool", "market", "bank"] as const satisfies readonly StyleId[];
describe("the forest outside", { timeout: 120_000 }, () => {
  test("ends most looks out at a tree, a leaf or the undergrowth", () => {
    // What is measured moves by about 0.01 with every new draw of the holes.
    const looks = STYLES_SEEN.flatMap((style) => {
      const gardens = plantAll(holesOf(style, 6));
      return [...gardens.keys()].filter(({ side }) => side === 1 || side === -1).map((hole) => {
        const reached = looksThrough(hole, gardens);
        const share = (of: (typeof reached)[number]) => reached.filter((one) => one === of).length / reached.length;
        return { model: share("model"), haze: share("haze") };
      });
    });
    const mean = (of: "model" | "haze") => looks.reduce((sum, look) => sum + look[of], 0) / looks.length;
    expect({ standsClose: mean("model") > 0.5, seldomFar: mean("haze") < 0.47 }).toEqual({ standsClose: true, seldomFar: true });
  });

  test("leaves no place where every hole looks far away, whatever the place is built of", () => {
    /** The most that was measured: 0.52 for all holes of a place, in the cut-outs, and 0.84 for one hole, in the bank. */
    const FAR = { place: 0.55, hole: 0.87 };
    const tooFar = (Object.keys(STYLES) as StyleId[]).flatMap((style) => {
      const gardens = plantAll(holesOf(style, 6));
      const far = [...gardens.keys()].filter(({ side }) => side === 1 || side === -1).map((hole) => {
        const reached = looksThrough(hole, gardens);
        return { hole, share: reached.filter((one) => one === "haze").length / reached.length };
      });
      const mean = far.reduce((sum, { share }) => sum + share, 0) / far.length;
      return [
        ...(mean > FAR.place ? [`${style}: ${Math.round(mean * 100)}% of the looks out go on into the haze`] : []),
        ...far.filter(({ share }) => share > FAR.hole).map(({ hole, share }) => `${style}: ${Math.round(share * 100)}% of the looks through the hole at ${hole.x.toFixed(1)}, ${hole.y.toFixed(1)}, ${hole.z.toFixed(1)}`),
      ];
    });
    expect(tooFar).toEqual([]);
  });

  test("leaves the middle of the light free", () => {
    const blocked = STYLES_SEEN.flatMap((style) => {
      const gardens = plantAll(holesOf(style, 6));
      return [...gardens].filter(([{ side }]) => side === 1).map(([hole, { always, near }]) => {
        const look = lookInto([[always.leaves, true], [always.solids, false], [near.leaves, true], [near.solids, false]]);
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
    const sizes = [PICTURES, "public/assets/daylight"].flatMap((folder) => readdirSync(folder).map((name) => ({ name, isFirst: folder !== PICTURES && !name.includes("-sharp"), bytes: readFileSync(`${folder}/${name}`).length })));
    const sum = (some: typeof sizes) => some.reduce((total, { bytes }) => total + bytes, 0) / 1024;
    expect({ all: sum(sizes) <= 900, first: sum(sizes.filter(({ isFirst }) => isFirst)) <= 120 }).toEqual({ all: true, first: true });
  });
});
