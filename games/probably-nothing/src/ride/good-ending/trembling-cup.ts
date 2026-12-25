import * as THREE from "three";
import { clamp, smoothstep } from "../../engine/math.ts";
import { markMoving } from "../../engine/raytrace-surface.ts";
import { PAINT, plain, put, turned, Workbench } from "../../world/workshop.ts";
import type { Ride } from "../ride.ts";

/** Metres. It stands beside the duck. */
const CUP = { radius: 0.036, high: 0.062, tea: 0.054 } as const;
const BESIDE_DUCK = new THREE.Vector3(-0.135, -0.012, 0.015);
/** Seconds that a ring takes from the middle to the edge, how many there are, and how far each is behind the last. */
const RING = { goes: 1.15, count: 2, apart: 0.34 } as const;
/** Metres that the duck goes up. */
const BOBS = 0.016;
/** Degrees of the picture from top to bottom, for whoever looks into the cup. */
const CLOSE = 17;

/** A cup of tea on the television. It knows first. */
export class TremblingCup {
  readonly group: THREE.Group;
  private readonly rings: THREE.Mesh[];
  private readonly foam = new THREE.MeshStandardMaterial({ color: "#e8b98a", roughness: 0.5, transparent: true });

  static async load(): Promise<TremblingCup> {
    const { radius, high, tea } = CUP;
    const wall = new THREE.LatheGeometry([[radius * 0.7, 0], [radius * 0.92, 0.006], [radius, 0.02], [radius, high], [radius - 0.0045, high], [radius - 0.0045, tea - 0.004]].map(([x, y]) => new THREE.Vector2(x, y)), 40);
    return new TremblingCup(await new Workbench("a cup of tea").add("gloss", plain(wall), PAINT.cream)
      .add("gloss", put(plain(new THREE.TorusGeometry(0.018, 0.005, 10, 24)), -radius - 0.012, high * 0.5, 0), PAINT.cream)
      .add("gloss", put(turned(radius - 0.003, radius - 0.003, 0.004, 36, 0.001), 0, tea - 0.002, 0), "#8a4a22").glue());
  }
  private constructor(group: THREE.Group) {
    this.group = group;
    this.rings = Array.from({ length: RING.count }, () => {
      const ring = new THREE.Mesh(new THREE.TorusGeometry(1, 0.07, 6, 48).rotateX(Math.PI / 2), this.foam);
      ring.position.y = CUP.tea + 0.0006;
      markMoving(ring);
      group.add(ring);
      return ring;
    });
    group.visible = false;
  }
  /** `since` is how long ago the ground last shook, and `near` how much. Nothing trembles for whoever wants no motion, but there is a ring. */
  show(ride: Ride, { since, near }: { since: number; near: number }): void {
    const { anchors: { perch }, body } = ride.cart.wagon;
    if (this.group.parent !== body) body.add(this.group);
    this.group.visible = true;
    this.group.position.copy(perch.position).add(BESIDE_DUCK);
    const isStill = ride.services.gfx.reducedMotion;
    this.group.rotation.z = isStill ? 0 : 0.05 * near * Math.sin(since * 24) * Math.exp(-since * 5);
    for (const [i, ring] of this.rings.entries()) {
      const share = clamp((since - 0.1 - i * RING.apart) / RING.goes, 0, 1);
      ring.visible = share > 0 && share < 1;
      ring.scale.set((0.1 + share * 0.86) * (CUP.radius - 0.006), 0.05 * (1 - share) + 0.012, (0.1 + share * 0.86) * (CUP.radius - 0.006));
    }
    const { object } = ride.duck;
    object.position.copy(perch.position);
    if (!isStill) object.position.y += BOBS * (0.4 + near) * Math.sin(clamp((since - 0.2) / 0.5, 0, 1) * Math.PI);
  }
  /** Comes closer than a driver can, by `near` from 0 to 1. */
  lookInto({ camera }: Ride, near: number): void {
    if (near < 0.002) return;
    camera.fov += (CLOSE * Math.max(1, 1.1 / camera.aspect) - camera.fov) * smoothstep(0, 1, near);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
  }
  /** Between the duck and the cup, in line space. */
  middle(into: THREE.Vector3): THREE.Vector3 {
    return this.group.localToWorld(into.set(0.06, CUP.high * 0.8, 0));
  }
  dispose(): void {
    this.group.removeFromParent();
    this.foam.dispose();
    for (const { geometry } of this.rings) geometry.dispose();
  }
}
