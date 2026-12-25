import * as THREE from "three";
import { TOE } from "../../collapse/smash/smashes.ts";
import { clamp, smoothstep } from "../../engine/math.ts";
import { markMoving } from "../../engine/raytrace-surface.ts";
import { plain, put, scrap, Workbench } from "../../world/workshop.ts";
import { catShape, GINGER } from "./cat-box.ts";

/** Seconds of the smash: when it is this cat and not one of the box's, and when the foot comes down beside it. */
const WHEN = { looksUp: 3, stomp: TOE.lands, washes: 9.2, eachWash: 1.05 } as const;
const HOPS = 3;
/** Up the toe, from the top of it: where it lands on the way. */
const BEFORE_THE_TOE = new THREE.Vector3(-0.1, 0, 1.75);
const ON_THE_NAIL = new THREE.Vector3(-0.05, -0.42, 0.72);
const SHOULDER = new THREE.Vector3(0.045, 0.1, 0.05);

/** One cat goes up the big toe that has just come down, turns round once, and washes. After that nobody can move the foot. */
export class RidingCat {
  readonly group = new THREE.Group();
  private readonly paw: THREE.Object3D;

  static async load(): Promise<RidingCat> {
    const [cat, paw] = await Promise.all([
      catShape(GINGER.coat),
      new Workbench("a paw").add("paint", put(plain(new THREE.CapsuleGeometry(0.02, 0.075, 4, 10)), 0, 0, 0.045, { tilt: Math.PI / 2 }), GINGER.coat, 0).add("paint", put(plain(new THREE.SphereGeometry(0.027, 10, 8)), 0, 0, 0.1), "#ffffff", 0).glue(),
    ]);
    return new RidingCat(cat, paw);
  }
  private constructor(cat: THREE.Group, paw: THREE.Group) {
    this.paw = paw;
    paw.position.copy(SHOULDER);
    this.group.add(cat, paw);
    this.group.visible = false;
    markMoving(this.group);
  }
  /** `toe` is the top of the toe, in line space, as `wagonZ` is. */
  show(moment: number, wagonZ: number, toe: THREE.Vector3): void {
    const { group, paw } = this;
    group.visible = moment >= WHEN.looksUp;
    if (!group.visible) return;
    const ground = new THREE.Vector3(GINGER.x, 0.08, wagonZ + GINGER.z);
    const stops = [ground, toe.clone().add(BEFORE_THE_TOE).setY(0.08), toe.clone().add(ON_THE_NAIL), toe];
    const goes = clamp((moment - TOE.climbs) / (TOE.up - TOE.climbs), 0, 1) * HOPS;
    const hop = Math.min(HOPS - 1, Math.floor(goes));
    const share = goes - hop;
    const jumps = clamp((moment - WHEN.stomp) / 0.42, 0, 1);
    group.position.lerpVectors(stops[hop]!, stops[hop + 1]!, smoothstep(0, 1, share)).y += (0.25 + hop * 0.2) * 4 * share * (1 - share) + 0.3 * 4 * jumps * (1 - jumps);
    // It looks at the foot, goes there, turns round once, and sits as if it had been here first.
    const looksAt = smoothstep(WHEN.looksUp, WHEN.looksUp + 0.3, moment) * (Math.PI - 0.3);
    const round = smoothstep(TOE.up, TOE.turned, moment) * (Math.PI + 0.25);
    const looksUp = smoothstep(WHEN.looksUp, WHEN.looksUp + 0.3, moment) * (1 - smoothstep(WHEN.stomp, WHEN.stomp + 0.2, moment));
    const washes = smoothstep(WHEN.washes, WHEN.washes + 0.3, moment);
    const stroke = 0.5 - 0.5 * Math.cos((Math.max(0, moment - WHEN.washes) / WHEN.eachWash) * Math.PI * 2);
    group.rotation.set(-0.46 * looksUp + 0.14 * washes * stroke, 0.3 + looksAt + round, 0.08 * washes * stroke, "YZX");
    group.scale.setScalar(GINGER.size);
    paw.rotation.x = 1.1 - washes * (1.7 + 0.45 * stroke);
  }
  dispose(): void {
    this.group.removeFromParent();
    scrap(this.group);
  }
}
