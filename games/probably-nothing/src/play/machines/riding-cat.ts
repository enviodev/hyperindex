import * as THREE from "three";
import { clamp, smoothstep } from "../../engine/math.ts";
import { markMoving } from "../../engine/raytrace-surface.ts";
import { plain, put, scrap, Workbench } from "../../world/workshop.ts";
import { catShape } from "./cat-box.ts";

const COAT = "#f0913f";
const SIZE = 3.6;
/** Seconds of the smash. It is thrown up from here, comes down on the foot, and stays for whatever that does. */
const WHEN = { thrown: 5.5, lands: 6.75, toe: 7.35, pats: [7.98, 8.32], holdsOn: 8.72, rides: 9.05 } as const;
/** From the middle of the line at the wagon. */
const FROM = new THREE.Vector3(-1.7, 0.5, -4.4);
const HIGH = 2.6;
/** On the foot, in metres of the leg: beside the hole, where the wool is thick. */
const SEAT = new THREE.Vector3(-0.62, 1.02, 3.75);
/** On top of the blanket that hangs there, from the hook. */
const ON_TOP = new THREE.Vector3(-0.05, 0.55, 0.35);
/** Towards the toe. */
const TO_THE_TOE = 1.05;
const SHOULDER = new THREE.Vector3(0.045, 0.1, 0.05);

/** One cat that the foot comes down beside. It ends up on it, pats the toe that looks out, and is taken along. */
export class RidingCat {
  readonly group = new THREE.Group();
  private readonly paw: THREE.Object3D;

  static async load(): Promise<RidingCat> {
    const [cat, paw] = await Promise.all([
      catShape(COAT),
      new Workbench("a paw").add("paint", put(plain(new THREE.CapsuleGeometry(0.02, 0.075, 4, 10)), 0, 0, 0.045, { tilt: Math.PI / 2 }), COAT, 0).add("paint", put(plain(new THREE.SphereGeometry(0.027, 10, 8)), 0, 0, 0.1), "#ffffff", 0).glue(),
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
  /** `foot` is the leg's own matrix, and `hook` where the blanket hangs. Both are in line space, as `wagonZ` is. */
  show(moment: number, wagonZ: number, foot: THREE.Matrix4, hook: THREE.Vector3): void {
    const { group, paw } = this;
    group.visible = moment >= WHEN.thrown;
    if (!group.visible) return;
    const seat = SEAT.clone().applyMatrix4(foot);
    const flies = clamp((moment - WHEN.thrown) / (WHEN.lands - WHEN.thrown), 0, 1);
    group.position.copy(FROM).setZ(wagonZ + FROM.z).lerp(seat, flies).y += 4 * HIGH * flies * (1 - flies);
    const landed = clamp((moment - WHEN.lands) / 0.35, 0, 1);
    const flat = Math.sin(landed * Math.PI) * 0.35 * (1 - landed);
    // It hadn't expected a toe.
    const starts = Math.sin(clamp((moment - WHEN.toe) / 0.3, 0, 1) * Math.PI);
    const looks = smoothstep(WHEN.toe, WHEN.toe + 0.3, moment);
    const pat = WHEN.pats.reduce((most, at) => Math.max(most, Math.sin(clamp((moment - at + 0.14) / 0.28, 0, 1) * Math.PI)), 0);
    const holds = smoothstep(WHEN.holdsOn, WHEN.rides, moment);
    group.position.lerp(seat.copy(hook).add(ON_TOP), holds).y += starts * 0.22 + Math.sin(holds * Math.PI) * 0.5;
    group.rotation.set(-0.12 * starts + 0.16 * pat, looks * TO_THE_TOE * (1 - holds), flies < 1 ? (1 - flies) * Math.PI * 2 : 0, "YZX");
    group.scale.set(1 + flat * 0.5, 1 - flat, 1 + flat * 0.5).multiplyScalar(SIZE);
    // Up before it goes down, or nobody would see it. On the way up it holds on with it.
    paw.rotation.x = 1.1 - 1.9 * smoothstep(WHEN.pats[0] - 0.4, WHEN.pats[0] - 0.15, moment) * (1 - holds) + 1.1 * pat;
  }
  dispose(): void {
    this.group.removeFromParent();
    scrap(this.group);
  }
}
