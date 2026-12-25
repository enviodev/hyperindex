import * as THREE from "three";
import { ONE_MORE } from "../../collapse/smash/smashes.ts";
import { clamp, lerp, Random } from "../../engine/math.ts";
import { markMoving } from "../../engine/raytrace-surface.ts";
import { posed } from "../../life/bodies.ts";
import type { Crowd } from "../../world/assets.ts";
import { scrap } from "../../world/workshop.ts";
import { crowdOf } from "./sum-checkers.ts";
import { yamShape } from "./yam-button.ts";

/** The only one of its colour, or nobody would know which it was. */
const SKIN = "#ff9fc4";
const SIZE = 2.7;
const GRAVITY = 9.82;
/** On the inside of a right hand, in metres from its wrist: how far below its middle the palm is, and where the little finger ends. */
const PALM = { y: -0.78, from: [-1.15, 0.7], to: [1.05, 3.4], edge: 1.75 } as const;
const LITTLE_FINGER = new THREE.Vector3(-1.75, -0.62, 3.35);
/** How many it brings, and the slope beside the line on which each half lands. */
const BRINGS = { many: 26, slides: 0.45, lands: { x: 2.35, y: 1.1 }, apart: 0.035 } as const;

/** What a whole hand has brought: yams that run off it to both sides, and one that had been stuck to it. */
export class OneMoreYam {
  readonly group = new THREE.Group();
  private readonly last = new THREE.Group();
  private readonly crowd: Crowd;
  private readonly yams: readonly { at: THREE.Vector3; side: number; leaves: number; lands: THREE.Vector3; turn: number; size: number }[];

  static async load(): Promise<OneMoreYam> {
    const [last, other] = await Promise.all([yamShape(SKIN), yamShape(undefined, false)]);
    return new OneMoreYam(last, other);
  }
  private constructor(last: THREE.Group, other: THREE.Group) {
    const random = new Random("one more");
    this.yams = Array.from({ length: BRINGS.many }, (_, i) => {
      const [x, z] = [random.range(PALM.from[0], PALM.to[0]), random.range(PALM.from[1], PALM.to[1])];
      // The hand lies on its back, so its left is on the right.
      const side = x < 0 ? -1 : 1;
      return { at: new THREE.Vector3(x, PALM.y - (i % 2) * 0.24, z), side, leaves: (side < 0 ? ONE_MORE.left : ONE_MORE.right) + (1 - Math.abs(x)) * 0.12 + i * 0.006, lands: new THREE.Vector3(-side * (BRINGS.lands.x + random.range(-0.3, 0.4)), BRINGS.lands.y + random.range(-0.2, 0.1), random.range(-0.8, 0.8)), turn: random.range(-1, 1), size: random.range(2, 2.4) };
    });
    this.crowd = crowdOf(other, BRINGS.many);
    this.last.add(last);
    this.group.add(this.last, this.crowd.group);
    this.group.visible = false;
    markMoving(this.group);
  }
  /** `hand` carries them, and `onLunch` is the top of the sandwich. All of it is in line space. */
  show(moment: number, hand: THREE.Matrix4, onLunch: THREE.Vector3): void {
    this.group.visible = moment >= 3.7;
    if (!this.group.visible) return;
    this.pour(moment, hand);
    const { last } = this;
    const before = LITTLE_FINGER.clone().applyMatrix4(hand);
    const falls = clamp((moment - ONE_MORE.falls) / (ONE_MORE.lands - ONE_MORE.falls), 0, 1);
    last.position.set(lerp(before.x, onLunch.x, falls), before.y + (onLunch.y - before.y) * falls ** 2, lerp(before.z, onLunch.z, falls));
    const landed = clamp((moment - ONE_MORE.lands) / 0.4, 0, 1);
    const flat = Math.sin(landed * Math.PI) * 0.3 * (1 - landed);
    last.scale.set(1 + flat * 0.5, 1 - flat, 1 + flat * 0.5).multiplyScalar(SIZE);
    last.rotation.set(falls * Math.PI * 2, -0.25, 0.1 * landed, "YZX");
  }
  private pour(moment: number, hand: THREE.Matrix4): void {
    const { crowd, yams } = this;
    crowd.begin();
    const [at, turned] = [new THREE.Vector3(), new THREE.Quaternion().setFromRotationMatrix(hand)];
    for (const { at: rests, side, leaves, lands, turn, size } of yams) {
      const slides = clamp((moment - leaves + BRINGS.slides) / BRINGS.slides, 0, 1) ** 2;
      at.set(lerp(rests.x, side * PALM.edge, slides), rests.y, rests.z).applyMatrix4(hand);
      const wrist = hand.elements[14]!;
      const down = at.y - lands.y;
      const seconds = Math.sqrt((2 * Math.max(0.1, down)) / GRAVITY);
      const falls = clamp((moment - leaves) / seconds, 0, 1);
      if (falls > 0) at.set(lerp(at.x, lands.x, falls), at.y - down * falls ** 2, lerp(at.z, wrist + 2.4 + lands.z, falls));
      // From there on it is one of a million.
      if (falls < 1) crowd.add(posed(new THREE.Matrix4(), at.x, at.y, at.z, { turn: turn + 1.4, tilt: falls * 3, lean: new THREE.Euler().setFromQuaternion(turned).z + Math.PI, size }));
    }
    crowd.end();
  }
  dispose(): void {
    this.group.removeFromParent();
    this.crowd.dispose();
    scrap(this.group);
  }
}
