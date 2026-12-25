import * as THREE from "three";
import { clamp, Random, smoothstep } from "../../engine/math.ts";
import { PAINT, plain, put, Workbench } from "../../world/workshop.ts";
import { hinged, PosedModel } from "./giant.ts";
import { paced } from "./pace.ts";
import { type Poses, STRIKE } from "./smashes.ts";

// Ten fat skittles. Nine of them fly, and one comes all the way back and lands on its foot.
// Where they are depends only on how long ago the ball came: see `burst.ts`, which does the same for the halls.

/** Metres. Everything of a pin is measured from the middle of its foot. */
const PIN = { foot: 0.27, high: 2.1, middle: 0.84, belly: 0.47, head: 0.43 };
/** From one to the next in a row, and from row to row. */
const APART = { across: 1.02, along: 0.86 };
const GRAVITY = 9.82;
/** The one in the middle, that comes back. */
const LAST = 4;
/** Where it lands, from the first pin: beside the middle, and in front of the wagon. */
const LANDS = { x: 0.35, z: 3.9 };
/** Seconds of the pieces that it is in the air. */
const COMES_BACK = 1.2;
/** Leans of the last one, in radians to the right and towards us, at seconds after it has landed. It nearly goes, and then it doesn't. */
const WOBBLES = [[0, -0.2, 0], [0.2, 0.24, 0.06], [0.52, -0.3, 0.05], [0.9, 0.48, -0.05], [1.4, 0.55, -0.05], [1.68, -0.13, 0], [1.84, 0.05, 0], [1.95, 0, 0]] as const;

const from = Array.from({ length: 4 }, (_, row) => Array.from({ length: row + 1 }, (_, i) => new THREE.Vector3((i - row / 2) * APART.across, 0, -row * APART.along))).flat();
const COLORS = [PAINT.red, PAINT.teal, PAINT.orange, PAINT.pink, PAINT.red, PAINT.blue, PAINT.yellow, PAINT.green, PAINT.orange, PAINT.teal];

type Spin = { axis: THREE.Vector3; angle: number };
interface Flies {
  leaves: number;
  velocity: THREE.Vector3;
  spin: Spin;
  /** Seconds after it has left at which it comes down, and comes down again. */
  lands: readonly [number, number, number];
}
/** Outwards and away from us, high, and head over heels until it lies. */
function flightOf(at: THREE.Vector3, i: number): Flies {
  const random = new Random(i * 31 + 5);
  const out = Math.sign(at.x || random.range(-1, 1));
  const velocity = new THREE.Vector3(at.x * 1.9 + out * random.range(0.4, 1.6), random.range(5.6, 9.2), -random.range(1.5, 5));
  const drop = PIN.middle - PIN.belly;
  const speed = Math.sqrt(velocity.y ** 2 + 2 * GRAVITY * drop);
  const first = (velocity.y + speed) / GRAVITY;
  const second = first + (2 * speed * 0.34) / GRAVITY;
  const axis = new THREE.Vector3(velocity.z, 0, -velocity.x).normalize();
  return { leaves: at.distanceTo(from[0]!) / 16, velocity, spin: { axis, angle: (random.int(1, 3) * 2 + 0.5) * Math.PI }, lands: [first, second, second + (2 * speed * 0.12) / GRAVITY] };
}

/** All ten in one, so that one entry can send them off. `struck` is every moment since the ball came, one after the other. */
class Pins extends PosedModel<Poses["pins"]> {
  private readonly pins: readonly THREE.Group[];
  private readonly flights = from.map(flightOf);
  private readonly turn = new THREE.Quaternion();
  private readonly middle = new THREE.Vector3();

  constructor(object: THREE.Group, pins: readonly THREE.Group[]) {
    super({ object, carries: hinged(object, new THREE.Group(), 0, 0, 0), joints: {}, poses: { stand: {}, struck: {} } });
    this.pins = pins;
    this.show(0);
  }
  override blend(before: Poses["pins"], after: Poses["pins"], share: number): void {
    // Before its own parts are there, it is only being made.
    if (this.pins) this.show(after === "stand" ? 0 : before === "struck" ? STRIKE.seconds : share * STRIKE.seconds);
  }
  private show(since: number): void {
    const t = paced(since, [{ ...STRIKE, at: 0 }]);
    for (const [i, pin] of this.pins.entries()) {
      if (i === LAST) this.comeBack(pin, t, since);
      else this.fly(pin, i, t);
    }
  }
  private place(pin: THREE.Group, middle: THREE.Vector3): void {
    pin.quaternion.copy(this.turn);
    pin.position.set(0, -PIN.middle, 0).applyQuaternion(this.turn).add(middle);
  }
  private fly(pin: THREE.Group, i: number, time: number): void {
    const { leaves, velocity, spin, lands } = this.flights[i]!;
    const t = clamp(time - leaves, 0, lands[2]);
    const along = Math.min(t, lands[0]) + clamp(t - lands[0], 0, lands[1] - lands[0]) * 0.45 + Math.max(0, t - lands[1]) * 0.2;
    const all = lands[0] + (lands[1] - lands[0]) * 0.45 + (lands[2] - lands[1]) * 0.2;
    this.middle.copy(from[i]!).addScaledVector(velocity, along);
    this.middle.y = t < lands[0] ? PIN.middle + velocity.y * t - (GRAVITY / 2) * t * t : PIN.belly + (GRAVITY / 2) * (t < lands[1] ? (t - lands[0]) * (lands[1] - t) : (t - lands[1]) * (lands[2] - t));
    this.turn.setFromAxisAngle(spin.axis, (spin.angle * along) / all);
    this.place(pin, this.middle);
  }
  private comeBack(pin: THREE.Group, t: number, since: number): void {
    const start = from[LAST]!;
    const wakes = STRIKE.wakes - STRIKE.at;
    const isAwake = since > wakes;
    if (t < COMES_BACK) {
      const share = t / COMES_BACK;
      this.middle.set(start.x + (LANDS.x - start.x) * share, PIN.middle + (GRAVITY / 2) * t * (COMES_BACK - t), start.z + (LANDS.z - start.z) * share);
      this.turn.setFromAxisAngle(ACROSS, share * Math.PI * 4);
      return this.place(pin, this.middle);
    }
    const [lean, tilt] = this.leansAt(t - COMES_BACK);
    // It rocks on the rim of its foot, not about its middle.
    pin.quaternion.setFromEuler(new THREE.Euler(tilt, 0, -lean));
    pin.position.set(LANDS.x + Math.sign(lean) * PIN.foot * (1 - Math.cos(lean)), Math.sin(Math.abs(lean)) * PIN.foot, LANDS.z);
    if (!isAwake) return;
    // One small jump, and over it goes, towards us.
    const age = since - wakes;
    const jump = clamp((age - 0.05) / 0.26, 0, 1);
    const over = clamp((age - STRIKE.looks) / STRIKE.goesOver, 0, 1) ** 2.4;
    const back = clamp((age - STRIKE.looks - STRIKE.goesOver) / 0.26, 0, 1);
    const angle = (Math.PI / 2) * (over - 0.05 * 4 * back * (1 - back));
    pin.quaternion.setFromAxisAngle(AHEAD, angle);
    pin.position.set(LANDS.x + over * PIN.foot, 0.2 * 4 * jump * (1 - jump) + smoothstep(0, 1, over) * (PIN.belly - 0.02), LANDS.z);
  }
  private leansAt(t: number): readonly [lean: number, tilt: number] {
    const next = WOBBLES.findIndex(([at]) => at > t);
    if (next < 0) return [0, 0];
    const [before, after] = [WOBBLES[next - 1]!, WOBBLES[next]!];
    const share = smoothstep(before[0], after[0], t);
    return [before[1] + (after[1] - before[1]) * share, before[2] + (after[2] - before[2]) * share];
  }
}
const ACROSS = new THREE.Vector3(1, 0, 0);
const AHEAD = new THREE.Vector3(0, 0, 1);

/** From the foot up. The head is as wide as the belly: it is a toy. */
const OUTLINE = [[0, 0], [0.23, 0], [PIN.foot, 0.05], [0.33, 0.24], [0.43, 0.48], [PIN.belly, 0.72], [0.42, 0.96], [0.31, 1.14], [0.285, 1.24], [0.34, 1.36], [0.42, 1.52], [PIN.head, 1.7], [0.38, 1.89], [0.25, 2.03], [0.1, 2.09], [0, PIN.high]] as const;
const radiusAt = (y: number): number => {
  const i = OUTLINE.findIndex(([, high], j) => j > 1 && high >= y);
  const [[r0, y0], [r1, y1]] = [OUTLINE[i - 1]!, OUTLINE[i]!];
  return r0 + ((r1 - r0) * (y - y0)) / (y1 - y0);
};
function pinShape(color: string): Workbench {
  const bench = new Workbench("skittle").add("gloss", plain(new THREE.LatheGeometry(OUTLINE.map(([x, y]) => new THREE.Vector2(x, y)), 16)), "#fff1d6");
  for (const y of [1.13, 1.27]) bench.add("gloss", put(plain(new THREE.CylinderGeometry(radiusAt(y + 0.045) + 0.012, radiusAt(y - 0.045) + 0.012, 0.09, 16, 1, true)), 0, y, 0), color);
  return bench;
}
/** They stand in a triangle, the first one nearest. Its foot is their origin. */
export async function pins(): Promise<PosedModel<Poses["pins"]>> {
  const made = await Promise.all(COLORS.map((color) => pinShape(color).glue()));
  return new Pins(new THREE.Group().add(...made), made);
}
