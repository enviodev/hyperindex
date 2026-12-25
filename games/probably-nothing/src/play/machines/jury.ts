import * as THREE from "three";
import { approach, clamp, lerp } from "../../engine/math.ts";
import { type BodyId, HEAD, HEAD_TALL, NECK, posed, Troupe, WOODS } from "../../life/bodies.ts";
import { PAINT } from "../../world/workshop.ts";

/** Of a toy that is a metre tall. */
const SMALL = 0.29;
/** From the feet to the top of a bare head, on the tray. */
export const JUROR_TALL = (NECK + HEAD_TALL) * SMALL;
/** Of somebody a metre tall: how wide the ball of the head is, and its middle from the neck and from the floor. */
export const HEAD_BALL = { radius: HEAD.radius, middle: HEAD.y, high: NECK + HEAD.y } as const;
const COATS = [PAINT.navy, PAINT.red, PAINT.teal, PAINT.pink].map((color) => new THREE.Color(color));
const HAT = new THREE.Color(PAINT.navy);
const CLAPS = { seconds: 2.4, each: 0.21, high: 0.3 };

/**
 * Peg people who have come to see somebody do something easy, and take it very seriously. Their arms are too short,
 * so they clap with their heads. The second one is in charge, and wears the cap.
 */
export class Jury {
  readonly group: THREE.Group;
  /** What they look at, in the space they stand in. Null: whoever is in the wagon. */
  watching: THREE.Vector3 | null = null;
  /** They have never seen anything like it. */
  isPuzzled = false;
  /** Where the hat of the second one is when it isn't on a head: `out` is 1 once it has got there. */
  hat: { to: THREE.Vector3; out: number } | null = null;
  /** Where each head is, for what is stuck on it. */
  readonly heads: readonly THREE.Matrix4[];
  private readonly troupe: Troupe;
  private readonly seats: { at: THREE.Vector3; turn: number; nod: number; lean: number }[];
  private readonly isCalm: boolean;
  private readonly size: number;
  private readonly root = new THREE.Matrix4();
  private readonly part = new THREE.Matrix4();
  private readonly spare = new THREE.Matrix4();
  private time = 0;
  private clapping = Infinity;
  private jumped = Infinity;

  static async load(places: readonly THREE.Vector3[], isCalm: boolean, size = SMALL): Promise<Jury> {
    return new Jury(await Troupe.load(["body", "head", "cap"] satisfies BodyId[], false), places, isCalm, size);
  }
  private constructor(troupe: Troupe, places: readonly THREE.Vector3[], isCalm: boolean, size: number) {
    [this.troupe, this.group, this.isCalm, this.size] = [troupe, troupe.group, isCalm, size];
    this.heads = places.map(() => new THREE.Matrix4());
    this.seats = places.map((at) => ({ at, turn: 0, nod: 0, lean: 0 }));
    this.update(0);
  }
  clap(): void {
    this.clapping = 0;
  }
  /** What they stand on has been hit. */
  jump(): void {
    this.jumped = 0;
  }
  update(dt: number): void {
    const { troupe, seats, watching, isCalm, size, hat } = this;
    this.time += dt;
    this.clapping += dt;
    this.jumped += dt;
    troupe.begin();
    for (const [i, seat] of seats.entries()) {
      const { at } = seat;
      const eyes = at.y + (NECK + HEAD_TALL) * size * 0.7;
      const [x, y, z] = watching ? [watching.x - at.x, watching.y - eyes, watching.z - at.z] : [-at.x * 0.6, 0.35, 2.6];
      const isClapping = this.clapping < CLAPS.seconds;
      seat.turn = approach(seat.turn, clamp(Math.atan2(x, Math.max(0.05, z)), -1.5, 1.5), 9, dt);
      seat.nod = approach(seat.nod, clamp(-Math.atan2(y, Math.hypot(x, z)), -0.55, 0.75), 9, dt);
      // One after the other, all of them the same way.
      seat.lean = approach(seat.lean, this.isPuzzled ? 0.5 : 0, 7 - i, dt);
      const beat = (this.clapping + i * 0.07) / CLAPS.each;
      const pops = isClapping && !isCalm ? Math.abs(Math.sin(beat * Math.PI)) * CLAPS.high : 0;
      const hop = isCalm || this.jumped > 0.22 ? 0 : Math.sin((this.jumped / 0.22) * Math.PI) * (0.03 + i * 0.008);
      const breath = isCalm ? 0 : Math.sin(this.time * 1.7 + i * 2) * 0.012;
      posed(this.root, at.x, at.y + hop, at.z, { size: [size, size * (1 + breath), size] });
      troupe.add("body", this.root, COATS[i % COATS.length]);
      this.root.multiply(posed(this.spare, 0, NECK + pops, 0, { tilt: seat.nod, turn: seat.turn, lean: seat.lean }));
      this.heads[i]!.copy(this.root);
      troupe.add("head", this.root, WOOD[(i * 2 + 1) % WOOD.length]);
      if (i !== 1) continue;
      this.part.multiplyMatrices(this.root, posed(this.spare, 0, pops * 0.5, 0));
      if (hat) for (const [k, to] of hat.to.toArray().entries()) this.part.elements[12 + k] = lerp(this.part.elements[12 + k]!, to, hat.out) + (k === 1 ? Math.sin(hat.out * Math.PI) * size * 0.5 : 0);
      troupe.add("cap", this.part, HAT);
    }
    troupe.end();
  }
  dispose(): void {
    this.troupe.dispose();
  }
}
const WOOD = WOODS.map((color) => new THREE.Color(color));
