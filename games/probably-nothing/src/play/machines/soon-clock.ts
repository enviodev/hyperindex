import * as THREE from "three";
import { clamp, smoothstep } from "../../engine/math.ts";
import { markMoving } from "../../engine/raytrace-surface.ts";
import { posed } from "../../life/bodies.ts";
import { board, PAINT, plain, put, turned as lathed, Workbench } from "../../world/workshop.ts";
import { Machine, type MachineSounds } from "./machine.ts";
import { type Notice, Notices } from "./notices.ts";

const STAND = 0.78;
const ROUND = 0.25;
/** The middle of its face, over its feet. */
const MIDDLE = 0.33;
const SIGN_AT = 1.88;
/** Right over the button: any lower, and the wagon would be in front of it. */
const BUTTON_SAYS_AT = 1.61;
const RING_EVERY = 1.7;
const RINGS_FOR = 1.1;
/** Seconds that it is quiet for after the first go. */
const SLEEPS = 5.6;
/** Seconds from the second go on until it rings once more, whatever has become of everything else. */
const RINGS_AGAIN = 4;

const sign = (text: string, second: string): Notice => ({ lines: [{ text, size: 138 }, { text: second, size: 170 }], width: 0.94, height: 0.36, paper: "#fff4d8", ink: "#c4302a", frame: "#efb52f" });
const SNORE: Notice = { lines: [{ text: "Z Z Z", size: 90 }], width: 0.3, height: 0.15, paper: "#d5e4f7", ink: "#31508a" };
const BUTTON: Notice = { lines: [{ text: "5 MORE MINUTES", size: 72 }], width: 0.6, height: 0.13, paper: "#efb52f", ink: "#3a2f28" };

/** An alarm clock for something that has to be done one day, with a button for another time. */
export class SoonClock extends Machine {
  goes = 0;
  since: number | null = null;
  isOpen = false;
  private readonly clock: THREE.Group;
  private readonly lids: THREE.Group;
  private readonly hammer: THREE.Group;
  private readonly signs: { soon: Notice; later: Notice; now: Notice };
  private readonly notices: Notices;
  private readonly isStill: boolean;
  /** How often it can be put off before it is once too often. */
  private readonly most: number;
  private time = 0;
  private pressed = 99;
  private readonly matrix = new THREE.Matrix4();

  static async load(sounds: MachineSounds, isStill: boolean, { what, most }: { what: string; most: number }): Promise<SoonClock> {
    const [stand, clock, lids, hammer] = await Promise.all([standShape(), clockShape(), lidShape(), hammerShape()]);
    return new SoonClock(sounds, isStill, { what, most }, { stand, clock, lids, hammer });
  }
  private constructor(sounds: MachineSounds, isStill: boolean, { what, most }: { what: string; most: number }, { stand, clock, lids, hammer }: Record<"stand" | "clock" | "lids" | "hammer", THREE.Group>) {
    super(sounds);
    [this.isStill, this.most] = [isStill, most];
    this.signs = { soon: sign(what, "SOON"), later: sign(what, "LATER"), now: sign(what, "NOW") };
    this.notices = new Notices([...Object.values(this.signs), SNORE, BUTTON]);
    markMoving(stand);
    this.group.add(stand, this.notices.group);
    this.clock = this.moving(clock, 0, STAND, 0);
    for (const part of [lids, hammer]) markMoving(part);
    [this.lids, this.hammer] = [lids, hammer];
    this.clock.add(lids, hammer);
    this.grips.push({ id: "five-more-minutes", on: this.group, object: this.clock, radius: 0.32, enabled: false, verb: "press", onPress: () => this.putOff() });
    this.arrange();
  }
  private putOff(): void {
    this.goes++;
    this.pressed = 0;
    this.sounds.thump();
    this.sounds.squeak(0.7);
    if (this.goes === this.most) this.since = 0;
  }
  get isOver(): boolean {
    return this.since !== null && this.since >= RINGS_AGAIN + 0.9;
  }
  /** It has started again, and there is nobody left to put it off. */
  get ringsAgain(): boolean {
    return this.since !== null && this.since >= RINGS_AGAIN;
  }
  private get isRinging(): boolean {
    if (this.since !== null) return this.ringsAgain;
    return (this.goes === 0 || this.pressed > SLEEPS) && this.time % RING_EVERY < RINGS_FOR;
  }

  override update(dt: number): void {
    super.update(dt);
    const wasRinging = this.isRinging;
    this.time += dt;
    this.pressed += dt;
    if (this.since !== null) this.since += dt;
    if (this.isRinging && !wasRinging) this.sounds.ring();
    this.grips[0]!.enabled = this.isOpen && this.goes < this.most && (this.goes === 0 || this.pressed > SLEEPS);
    this.arrange();
  }
  private arrange(): void {
    const { clock, isRinging, isStill, time, pressed, goes, notices } = this;
    const isAsleep = goes > 0 && !isRinging && (this.since !== null || pressed < SLEEPS);
    // Down when it is hit, up again, and then to one side.
    const squash = pressed < 0.35 ? Math.sin((pressed / 0.35) * Math.PI) * 0.3 : 0;
    const nods = isAsleep ? smoothstep(0.3, 1.1, pressed) : 0;
    const breath = isAsleep && !isStill ? Math.sin(time * 2.2) * 0.02 : 0;
    const shake = isRinging && !isStill ? Math.sin(time * 46) : 0;
    const hop = isRinging && !isStill ? Math.abs(Math.sin(time * 11)) * 0.035 : 0;
    clock.position.set(shake * 0.008, STAND + hop, 0);
    clock.rotation.set(nods * 0.1, 0, nods * 0.16 + shake * 0.05);
    clock.scale.set(1 + squash * 0.5, 1 - squash + breath, 1 + squash * 0.5);
    this.lids.scale.y = clamp(nods, 0.001, 1);
    this.hammer.rotation.z = shake * 0.4;
    notices.begin();
    notices.show(this.since !== null ? this.signs.now : goes > 0 && pressed < SLEEPS ? this.signs.later : this.signs.soon, posed(this.matrix, 0, SIGN_AT, -0.2));
    if (goes < this.most) notices.show(BUTTON, posed(this.matrix, 0, BUTTON_SAYS_AT, 0.03));
    if (isAsleep && pressed > 0.7) {
      const drifts = isStill ? 0.4 : (time * 0.45) % 1;
      notices.show(SNORE, posed(this.matrix, -0.3 - drifts * 0.12, STAND + 0.55 + drifts * 0.22, 0.12, { lean: 0.2, size: 0.4 + drifts * 0.6 }));
    }
    notices.end();
  }
  override dispose(): void {
    this.notices.dispose();
    super.dispose();
  }
}

const ball = (radius: number, x: number, y: number, z: number, deep = 1) => put(plain(new THREE.SphereGeometry(radius, 20, 14).scale(1, 1, deep)), x, y, z);
const FACE = 0.105;

/** A block to stand on, and what the sign hangs from. */
async function standShape(): Promise<THREE.Group> {
  const bench = new Workbench("soon clock stand");
  bench.add("paint", put(board(0.5, STAND, 0.5, 0.03), 0, STAND / 2, 0), PAINT.teal, 0.6);
  for (const side of [-1, 1]) bench.add("paint", put(lathed(0.018, 0.018, SIGN_AT + 0.1, 10), side * 0.38, (SIGN_AT + 0.1) / 2, -0.24), PAINT.cream, 0.4);
  return bench.glue();
}
async function clockShape(): Promise<THREE.Group> {
  const bench = new Workbench("soon clock");
  bench.add("gloss", put(lathed(ROUND, ROUND, 0.2, 32, 0.03), 0, MIDDLE, 0, { tilt: Math.PI / 2 }), PAINT.red);
  bench.add("gloss", put(lathed(ROUND - 0.03, ROUND - 0.03, 0.02, 32, 0.004), 0, MIDDLE, FACE - 0.005, { tilt: Math.PI / 2 }), "#fff6df");
  for (const side of [-1, 1]) {
    bench.add("gloss", put(lathed(0.03, 0.045, 0.14, 12), side * 0.14, 0.06, 0, { lean: side * 0.35 }), PAINT.yellow);
    bench.add("gloss", put(plain(new THREE.SphereGeometry(0.115, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2)), side * 0.15, MIDDLE + 0.22, 0, { lean: -side * 0.5 }), PAINT.yellow);
    bench.add("gloss", ball(0.042, side * 0.085, MIDDLE + 0.06, FACE + 0.008, 0.4), "#ffffff").add("gloss", ball(0.02, side * 0.078, MIDDLE + 0.055, FACE + 0.026, 0.4), "#1b1512");
  }
  // Its moustache is the hands: ten to two, as in a shop window.
  for (const side of [-1, 1]) bench.add("gloss", put(board(0.12, 0.024, 0.012, 0.005), side * 0.052, MIDDLE - 0.045, FACE + 0.012, { lean: side * 0.5 }), "#3a2f28");
  bench.add("gloss", ball(0.022, 0, MIDDLE - 0.07, FACE + 0.012, 0.5), "#3a2f28");
  for (let hour = 0; hour < 12; hour++) bench.add("gloss", put(board(0.014, 0.034, 0.008, 0.003), Math.sin((hour * Math.PI) / 6) * 0.19, MIDDLE + Math.cos((hour * Math.PI) / 6) * 0.19, FACE + 0.008, { lean: (-hour * Math.PI) / 6 }), "#3a2f28");
  return bench.glue();
}
/** They come down from the top of its eyes. */
async function lidShape(): Promise<THREE.Group> {
  const bench = new Workbench("soon clock lids");
  for (const side of [-1, 1]) bench.add("gloss", put(plain(new THREE.SphereGeometry(0.052, 18, 12).scale(1, 1, 0.8)), side * 0.085, -0.043, 0), "#e6c79c").add("gloss", put(board(0.09, 0.012, 0.012, 0.004), side * 0.085, -0.06, 0.038), "#3a2f28");
  const lids = await bench.glue();
  lids.position.set(0, MIDDLE + 0.103, FACE + 0.01);
  return lids;
}
/** The button is on the end of it. */
async function hammerShape(): Promise<THREE.Group> {
  const bench = new Workbench("soon clock hammer");
  bench.add("gloss", put(lathed(0.012, 0.012, 0.12, 10), 0, 0.05, 0), "#3a2f28").add("gloss", put(lathed(0.075, 0.085, 0.05, 20), 0, 0.12, 0), PAINT.blue);
  const hammer = await bench.glue();
  hammer.position.set(0, MIDDLE + ROUND - 0.01, 0);
  return hammer;
}
