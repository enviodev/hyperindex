import * as THREE from "three";
import { cord, PAINT, Workbench } from "../world/workshop.ts";

/** Metres. Red and shining, and hardly there while it is out. */
const CLIP = { radius: 0.055, long: 0.085, out: new THREE.Color("#5a1f18").multiplyScalar(0.35), lit: new THREE.Color(3, 0.25, 0.12) };

/** Metres along the wire to the first, from one to the next, and how many there are. */
export interface Clips {
  from: number;
  apart: number;
  count: number;
  /** How much larger than usual, where they are seen from far away. */
  larger?: number;
}
type Points = readonly (readonly [number, number, number])[];

/** The Helpline's own wire: navy, with red clips on it that can shine one by one. */
export class LitWire {
  readonly group = new THREE.Group();
  private readonly clips: THREE.InstancedMesh;
  private readonly shares: number[];

  static async load(points: Points, radius: number, clips: Clips): Promise<LitWire> {
    const wire = await new Workbench("the wire").add("paint", cord(points, radius, points.length * 8), PAINT.navy, 0).glue();
    return new LitWire(wire, new THREE.CatmullRomCurve3(points.map((point) => new THREE.Vector3(...point))), radius, clips);
  }
  private constructor(wire: THREE.Group, way: THREE.CatmullRomCurve3, radius: number, { from, apart, count, larger = 1 }: Clips) {
    const geometry = new THREE.CapsuleGeometry(CLIP.radius, CLIP.long, 4, 12).translate(0, radius * 0.4, 0).rotateX(Math.PI / 2);
    this.clips = new THREE.InstancedMesh(geometry, new THREE.MeshBasicMaterial(), count);
    this.clips.name = "clips on the wire";
    this.clips.frustumCulled = false;
    this.shares = Array.from({ length: count }, () => 0);
    const long = way.getLength();
    const [at, ahead] = [new THREE.Object3D(), new THREE.Vector3()];
    for (let i = 0; i < count; i++) {
      const along = Math.min(1, (from + i * apart) / long);
      way.getPointAt(along, at.position);
      at.lookAt(ahead.copy(at.position).add(way.getTangentAt(along)));
      at.scale.setScalar(larger);
      at.updateMatrix();
      this.clips.setMatrixAt(i, at.matrix);
      this.clips.setColorAt(i, CLIP.out);
    }
    this.group.add(wire, this.clips);
  }
  /** 0 to 1 each: how brightly they shine. */
  get lit(): readonly number[] {
    return this.shares;
  }
  light(shares: readonly number[]): void {
    const color = new THREE.Color();
    for (const [i, share] of shares.entries()) {
      this.shares[i] = share;
      this.clips.setColorAt(i, color.lerpColors(CLIP.out, CLIP.lit, share));
    }
    this.clips.instanceColor!.needsUpdate = true;
  }
}
