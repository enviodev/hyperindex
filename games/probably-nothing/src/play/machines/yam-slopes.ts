import * as THREE from "three";
import { lerp, Random, smoothstep } from "../../engine/math.ts";
import { markMoving } from "../../engine/raytrace-surface.ts";
import { posed } from "../../life/bodies.ts";
import type { Crowd } from "../../world/assets.ts";
import { plain, scrap, Workbench } from "../../world/workshop.ts";
import { crowdOf } from "./sum-checkers.ts";
import { yamShape } from "./yam-button.ts";

/** One slope on each side of the line, as long as it is dull, in metres from the wagon. Between them the line is clear. */
const SLOPE = { from: 1.35, wide: 1.75, high: 1.5, near: -1.6, long: 7.4 } as const;
/** What is left of each once it has given way: further out, wider, and rounded. */
const HEAP = { from: 2.3, wide: 3.6, high: 0.95 } as const;
/** Corners across each and along it. */
const GRID = { across: 12, along: 26 } as const;
const YAMS = { across: 6, along: 19, size: [1.75, 2.15] } as const;
/** Darker than any of them, as it is only seen between two. */
const BETWEEN = "#b0623c";

/** The surface: `u` from the line outwards, `v` away from the wagon, `gone` from slope to heap. */
function surfaceAt(side: number, u: number, v: number, gone: number, into: THREE.Vector3): THREE.Vector3 {
  const end = Math.min(1, Math.min(v, 1 - v) * 7 + 0.25);
  const wave = 1 + 0.12 * Math.sin(v * 11 + side) * (0.4 + gone);
  const y = lerp(SLOPE.high * smoothstep(0, 1, u), HEAP.high * Math.sin(Math.PI * Math.min(1, u * 0.96 + 0.02)) ** 0.8, gone);
  return into.set(side * lerp(SLOPE.from + SLOPE.wide * u, HEAP.from + HEAP.wide * u, gone), y * end * wave, SLOPE.near - SLOPE.long * v);
}

/** Yams up to both walls. There are far too many to be anybody in particular, so none of them has a face. */
export class YamSlopes {
  readonly group = new THREE.Group();
  private readonly crowd: Crowd;
  private readonly mounds: readonly { side: number; geometry: THREE.BufferGeometry }[];
  private readonly yams: readonly { side: number; u: number; v: number; turn: number; tilt: number; lean: number; size: number; late: number; color: THREE.Color }[];
  private shaped = -1;

  static async load(skins: readonly THREE.Color[]): Promise<YamSlopes> {
    const [yam, ...mounds] = await Promise.all([yamShape(undefined, false), ...[-1, 1].map(mound)]);
    return new YamSlopes(yam, mounds, skins);
  }
  private constructor(yam: THREE.Group, mounds: readonly THREE.Group[], skins: readonly THREE.Color[]) {
    const random = new Random("a million yams each");
    this.yams = [-1, 1].flatMap((side) => Array.from({ length: YAMS.across * YAMS.along }, (_, i) => ({
      side, u: ((i % YAMS.across) + 0.5 + random.range(-0.25, 0.25)) / YAMS.across, v: (Math.floor(i / YAMS.across) + 0.5 + random.range(-0.3, 0.3)) / YAMS.along,
      turn: random.range(-1.5, 1.5), tilt: random.range(-0.2, 0.2), lean: random.range(-0.4, 0.4), size: random.range(...YAMS.size), late: random.range(0, 0.25), color: random.pick([...skins]),
    })));
    this.crowd = crowdOf(yam, this.yams.length);
    this.mounds = mounds.map((group, i) => ({ side: i ? 1 : -1, geometry: (group.children[0] as THREE.Mesh).geometry }));
    this.group.add(this.crowd.group, ...mounds);
    this.group.matrixAutoUpdate = false;
    this.group.visible = false;
    markMoving(this.group);
  }
  /** `frame` takes the wagon's place on the line to that of the machine. `below` is how far down it still is, and `gone` is 1 once it has given way. */
  show(frame: THREE.Matrix4, below: number, gone: number, hop: number): void {
    const { group, crowd, mounds, yams } = this;
    group.visible = below > -1.7;
    if (!group.visible) return;
    group.matrix.copy(frame).multiply(new THREE.Matrix4().makeTranslation(0, below + 0.06, 0));
    group.matrixWorldNeedsUpdate = true;
    if (gone === this.shaped) return;
    this.shaped = gone;
    const at = new THREE.Vector3();
    for (const { side, geometry } of mounds) {
      const [position, places] = [geometry.getAttribute("position"), geometry.userData["places"] as readonly (readonly [number, number])[]];
      for (const [i, [u, v]] of places.entries()) {
        const { x, y, z } = surfaceAt(side, u, v, gone, at);
        position.setXYZ(i, x, y - 0.1, z);
      }
      position.needsUpdate = true;
      geometry.computeVertexNormals();
      geometry.computeBoundingSphere();
    }
    crowd.begin();
    for (const { side, u, v, turn, tilt, lean, size, late, color } of yams) {
      const own = smoothstep(late * 0.6, 1, gone);
      const { x, y, z } = surfaceAt(side, u, v, own, at);
      crowd.add(posed(new THREE.Matrix4(), x, y + hop * (0.4 + late * 3), z, { turn, tilt: tilt + own * late * 12, lean: lean + side * 0.5 * Math.cos(u * Math.PI) * own, size }), color);
    }
    crowd.end();
  }
  dispose(): void {
    this.crowd.dispose();
    this.group.removeFromParent();
    scrap(this.group);
  }
}
async function mound(side: number): Promise<THREE.Group> {
  const { across, along } = GRID;
  const sheet = new THREE.PlaneGeometry(1, 1, across, along);
  const uv = sheet.getAttribute("uv");
  const group = await new Workbench(`yams ${side}`).add("felt", plain(sheet.clone(), 3), BETWEEN).glue();
  const mesh = group.children[0] as THREE.Mesh;
  const index = sheet.index!;
  // The workbench has given every triangle corners of its own.
  mesh.geometry.userData["places"] = Array.from({ length: index.count }, (_, i) => [side > 0 ? uv.getX(index.getX(i)) : 1 - uv.getX(index.getX(i)), uv.getY(index.getX(i))] as const);
  return group;
}
