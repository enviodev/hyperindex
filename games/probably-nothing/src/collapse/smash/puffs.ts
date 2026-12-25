import * as THREE from "three";
import { clamp, Random, smoothstep } from "../../engine/math.ts";
import { movingMaterial } from "../../engine/raytrace-surface.ts";
import { Crowd } from "../../world/assets.ts";
import { Workbench } from "../../world/workshop.ts";

/** Something that raises dust, in line space. */
export interface Cloud {
  /** Seconds of the scene: dust goes on drifting while everything else stands still. */
  at: number;
  from: THREE.Vector3;
  puffs: number;
}
const MOST = 24;
const SECONDS = 1.7;
/** Higher than this it comes off the roof, and sinks. */
const FROM_THE_ROOF = 2.5;
const LUMPS = [[0, 0, 0, 0.46], [0.4, -0.1, 0.14, 0.33], [-0.38, -0.06, 0.08, 0.35], [0.1, 0.3, -0.04, 0.33], [-0.12, -0.04, 0.36, 0.3], [0.14, -0.08, -0.34, 0.3]] as const;
/** Brighter than paint can be, or it is grey in the shade of whatever has landed. */
const SHADES = ["#ffe6b0", "#ffd691", "#fff0cc"].map((color) => new THREE.Color(color).multiplyScalar(1.7));

/** Dust, of cotton wool: solid, so that it has ink round it like everything else. */
export class Puffs {
  readonly group: THREE.Group;
  private readonly crowd: Crowd;
  private readonly matrix = new THREE.Matrix4();
  private readonly at = new THREE.Vector3();
  private readonly turn = new THREE.Quaternion();
  private readonly size = new THREE.Vector3();

  static async load(): Promise<Puffs> {
    const bench = new Workbench("puffs");
    // Round, and grown into one another, or it is a stone.
    for (const [x, y, z, radius] of LUMPS) bench.add("matt", new THREE.SphereGeometry(radius, 14, 10).translate(x, y, z), "#ffffff");
    return new Puffs(await bench.glue());
  }
  private constructor(shape: THREE.Group) {
    this.crowd = new Crowd({ parts: (shape.children as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[]).map(({ geometry, material }) => ({ geometry, material: movingMaterial(material) })) }, MOST, false);
    this.group = this.crowd.group;
  }
  /** All of it, as it is at this moment. */
  show(clouds: readonly Cloud[], since: number): void {
    const { crowd, matrix, at, turn, size } = this;
    crowd.begin();
    for (const cloud of clouds) {
      const age = since - cloud.at;
      if (age <= 0 || age >= SECONDS) continue;
      const random = new Random(Math.round(cloud.at * 100) + cloud.puffs);
      const isRoof = cloud.from.y > FROM_THE_ROOF;
      for (let i = 0; i < cloud.puffs && crowd.count < MOST; i++) {
        const angle = (i / cloud.puffs) * Math.PI * 2 + random.range(-0.25, 0.25);
        const [far, high, large, late] = [random.range(0.9, 1.7), random.range(0.1, 0.9), random.range(0.5, 1), random.range(0, 0.12)];
        const t = clamp((age - late) / (SECONDS - 0.12), 0, 1);
        const out = 1 - (1 - t) ** 3;
        at.set(Math.cos(angle) * far * (isRoof ? 0.9 : 1 + out), isRoof ? -out * 0.8 - t * t * 1.6 : 0.2 + out * high, Math.sin(angle) * far * (isRoof ? 0.9 : 1 + out)).add(cloud.from);
        size.setScalar(large * (isRoof ? 0.45 : 1) * smoothstep(0, 0.1, t) * (1 - smoothstep(0.35, 1, t)) + 1e-4);
        crowd.add(matrix.compose(at, turn.setFromAxisAngle(LEANING, angle + t * 0.9), size), SHADES[i % SHADES.length]);
      }
    }
    crowd.end();
  }
  dispose(): void {
    this.group.removeFromParent();
    for (const { geometry } of this.crowd.meshes) geometry.dispose();
    this.crowd.dispose();
  }
}
const LEANING = new THREE.Vector3(0.3, 1, 0.2).normalize();
