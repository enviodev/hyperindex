import * as THREE from "three";
import { approach, clamp, smoothstep } from "../../engine/math.ts";
import { FONTS, type TextLine } from "../../engine/text.ts";
import { board, cutOut, Label, PAINT, plain, put, turned as lathed, Workbench } from "../../world/workshop.ts";
import type { Grip } from "../hands.ts";
import { Hatch } from "./hatch.ts";
import { Machine, type MachineSounds } from "./machine.ts";

const hand = (text: string, size: number): TextLine => ({ text, size, font: FONTS.hand, weight: 400 });

const DAYS = ["SATURDAY", "SUNDAY", "MONDAY"] as const;
const BANK = new THREE.Vector3(-0.42, 0, -0.04);
/** The round foot that it rolls on, and the coin that stands on it. */
const COIN = { x: 0.5, z: 0.06, foot: 0.17, middle: 0.36, radius: 0.215, thick: 0.07 };
/** How far it leans on each day, to the right: a little less every time somebody has helped. */
const LEANS = [1.12, 0.78, 0.42] as const;
/** Seconds that it stands after somebody has let go, and that it takes to lean again. */
const STANDS = 0.7;
const SINKS = 1.5;
/** Seconds after the last of that until the day is over. */
const NIGHT = 0.35;
/** How fast it goes back when somebody lets go halfway. Slowly: it is heavy below. */
const LEANS_BACK = 2.2;
const PRICE = { x: 0.56, y: 0.92, z: -0.17 };
const SAVER = new THREE.Vector3(1.08, 0, -0.2);
/** What happens on the Monday, in seconds. */
const MONDAY = { opens: 0.5, rises: 1.5, stands: 2.4, over: 4 };

/** A dollar with a round, heavy foot. The middle of the foot is the origin, and that is what it turns round. */
function coinShape(): Promise<THREE.Group> {
  const { foot, middle, radius, thick } = COIN;
  const bench = new Workbench("roly-poly");
  bench.add("paint", plain(new THREE.SphereGeometry(foot, 34, 22)), PAINT.navy, 0.4).add("paint", put(plain(new THREE.TorusGeometry(foot * 0.99, 0.018, 10, 40)), 0, 0.015, 0, { tilt: Math.PI / 2 }), PAINT.cream, 0.2);
  bench.add("paint", put(lathed(radius, radius, thick, 52, 0.02), 0, middle - foot, 0, { tilt: Math.PI / 2 }), PAINT.yellow, 0.3);
  const [y, front] = [middle - foot, thick / 2];
  bench.add("paint", put(plain(new THREE.TorusGeometry(radius * 0.8, 0.011, 8, 52)), 0, y, front), PAINT.orange, 0);
  // The figure one.
  bench.add("matt", put(board(0.048, 0.19, 0.016, 0.006), 0.012, y, front), "#8a4a1c").add("matt", put(board(0.085, 0.036, 0.016, 0.006), -0.026, y + 0.074, front, { lean: 0.65 }), "#8a4a1c").add("matt", put(board(0.13, 0.036, 0.016, 0.006), 0.012, y - 0.09, front), "#8a4a1c");
  return bench.glue();
}

/** A small round person, standing on y = 0 and looking along +z. */
function person(coat: string, hat: string | null): Promise<THREE.Group> {
  const bench = new Workbench(`person ${coat}`);
  bench.add("paint", put(lathed(0.07, 0.105, 0.17, 28, 0.02), 0, 0.085, 0), coat, 0.4).add("wood", put(plain(new THREE.SphereGeometry(0.115, 26, 18)), 0, 0.26, 0), "#ffe2bd");
  for (const side of [-1, 1]) bench.add("gloss", put(plain(new THREE.SphereGeometry(0.018, 12, 8).scale(1, 1.2, 0.5)), side * 0.05, 0.25, 0.102), "#2a1a1c");
  if (hat) bench.add("felt", put(plain(new THREE.SphereGeometry(0.12, 22, 8, 0, Math.PI * 2, 0, Math.PI * 0.42)), 0, 0.275, -0.006), hat).add("felt", put(plain(new THREE.SphereGeometry(0.026, 12, 8)), 0, 0.4, -0.006), PAINT.cream);
  return bench.glue();
}
async function house(): Promise<THREE.Group> {
  const bench = new Workbench("bank house");
  // Two columns and a gable, so that anybody knows it for a bank.
  for (const side of [-1, 1]) {
    const x = side * 0.53;
    bench.add("paint", put(lathed(0.055, 0.062, 0.6, 24, 0.008), x, 0.5, -0.05), PAINT.cream, 0.5);
    for (const y of [0.2, 0.8]) bench.add("paint", put(board(0.16, 0.045, 0.13, 0.012), x, y, -0.05), PAINT.cream, 0.5);
  }
  const gable = new THREE.Shape().moveTo(-0.7, 0).lineTo(0.7, 0).lineTo(0, 0.27).lineTo(-0.7, 0);
  bench.add("paint", put(cutOut(gable, 0.05, 0.008), 0, 0.92, -0.13), PAINT.cream, 0.6);
  return bench.glue();
}
/** A heap of dollars, on the shelf behind the blind. They were there all along. */
function dollars(): Promise<THREE.Group> {
  const bench = new Workbench("heap of dollars");
  for (const [x, count] of [[-0.24, 3], [-0.14, 5], [0.12, 6], [0.22, 4]] as const) for (let i = 0; i < count; i++) bench.add("paint", put(lathed(0.047, 0.047, 0.026, 26, 0.006), x + Math.sin(i * 4 + x * 30) * 0.004, 0.235 + i * 0.028, -0.25), PAINT.yellow, 0.2);
  return bench.glue();
}

/** A dollar that stands up by itself, as long as there is something in the bank. On a weekend nobody can look. */
export class RolyPoly extends Machine {
  /** How many times somebody has stood it up. */
  stoodUp = 0;
  isOver = false;
  private readonly hatch: Hatch;
  /** The middle of its foot, which is what it turns round. */
  private readonly foot: THREE.Object3D;
  private readonly inside: THREE.Object3D;
  private readonly saver: THREE.Object3D;
  private readonly name: Label;
  private readonly price: Label;
  private day = 0;
  /** 1 is upright, 0 leans as far as it does on this day. */
  private up = 0;
  private pulled = 0;
  /** Seconds since it was stood up, or since the Monday began. Null: it leans there, and can be taken hold of. */
  private since: number | null = null;
  private isSinking = false;
  private wobble = { size: 0, time: 0 };
  private isReady = false;
  private readonly sway: number;

  static async load(sounds: MachineSounds, isCalm = false): Promise<RolyPoly> {
    const stick = new Workbench("price on a stick").add("wood", put(board(0.028, PRICE.y, 0.018, 0.006), PRICE.x, PRICE.y / 2, PRICE.z - 0.012)).add("card", put(board(0.64, 0.19, 0.014, 0.005), PRICE.x, PRICE.y, PRICE.z));
    const [hatch, front, coin, footing, clerk, saver, heap] = await Promise.all([Hatch.load(sounds, PAINT.green, dayOf(0)), house(), coinShape(), stick.glue(), person(PAINT.navy, null), person(PAINT.red, PAINT.blue), dollars()]);
    return new RolyPoly(sounds, isCalm, hatch, { front, coin, footing, clerk, saver, heap });
  }
  private constructor(sounds: MachineSounds, isCalm: boolean, hatch: Hatch, { front, coin, footing, clerk, saver, heap }: Record<"front" | "coin" | "footing" | "clerk" | "saver" | "heap", THREE.Group>) {
    super(sounds);
    this.sway = isCalm ? 0 : 1;
    this.hatch = hatch;
    hatch.lift(0);
    hatch.group.position.copy(BANK);
    this.name = new Label([hand("BANK", 130)], 0.42, 0.13, { background: PAINT.cream, ink: "#2f4a80" }, 0.12);
    this.name.mesh.position.set(0, 1.0, -0.078);
    clerk.position.set(-0.01, 0.17, -0.25);
    this.inside = new THREE.Group().add(heap, clerk);
    this.inside.visible = false;
    hatch.group.add(front, this.name.mesh, this.inside);
    this.group.add(hatch.group, footing);
    this.saver = this.moving(saver, ...SAVER.toArray());
    this.saver.rotation.y = -0.6;
    this.price = new Label([hand("83.6 CENTS", 150)], 0.61, 0.165, { background: "#f6ecd2", ink: "#a8322a" }, 0.18);
    this.price.mesh.position.set(PRICE.x, PRICE.y, PRICE.z + 0.009);
    this.group.add(this.price.mesh);
    this.foot = this.moving(new THREE.Group().add(coin), COIN.x, COIN.foot, COIN.z);
    this.grips.push({
      id: "coin", on: this.group, object: coin, radius: 0.2, enabled: false, verb: "pull", madeOf: "brass", springsBack: true, isTrack: true, byItself: 1,
      path: (t) => this.middleAt(LEANS[this.day]! * (1 - t)),
      onMove: (t) => (this.pulled = t),
      onDone: () => this.stand(),
    });
    this.lean();
  }
  /** Where the middle of the coin is when it leans this far. The foot rolls along with it. */
  private middleAt(lean: number): THREE.Vector3 {
    const long = COIN.middle - COIN.foot;
    return new THREE.Vector3(COIN.x + lean * COIN.foot * 0.5 + Math.sin(lean) * long, COIN.foot + Math.cos(lean) * long, COIN.z);
  }
  private lean(): void {
    const { foot, up, wobble } = this;
    const lean = LEANS[this.day]! * (1 - up) + this.sway * wobble.size * Math.sin(wobble.time * 7) * Math.exp(-wobble.time * 2.4);
    foot.position.x = COIN.x + lean * COIN.foot * 0.5;
    foot.rotation.z = -lean;
  }

  /** It can be stood up. */
  open(): void {
    this.isReady = true;
  }
  private stand(): void {
    this.stoodUp++;
    this.isSinking = true;
    this.since = 0;
    this.up = 1;
    this.wobble = { size: 0.1, time: 0 };
    this.sounds.tock();
  }
  /** Monday, and it stands. */
  finish(): void {
    this.stoodUp = DAYS.length - 1;
    this.day = DAYS.length - 1;
    this.hatch.say(dayOf(this.day));
    this.hatch.open(0.01);
    this.inside.visible = true;
    this.since = MONDAY.over;
    this.up = 1;
    this.isSinking = false;
    this.isOver = true;
    this.price.write(WHOLE);
    this.grips[0]!.enabled = false;
  }

  override update(dt: number): void {
    super.update(dt);
    this.hatch.update(dt);
    this.wobble.time += dt;
    const before = this.since;
    if (before === null) this.up = this.pulled > this.up ? this.pulled : approach(this.up, this.pulled, LEANS_BACK, dt);
    else {
      this.since = before + dt;
      const at = (moment: number) => before < moment && this.since! >= moment;
      if (this.isSinking) this.sink(this.since, at);
      else this.beMonday(this.since, at);
    }
    (this.grips[0] as Grip).enabled = this.isReady && this.since === null;
    this.lean();
    const joy = !this.isSinking && this.since !== null ? clamp((this.since - MONDAY.stands) / 0.9, 0, 1) : 0;
    this.saver.position.y = Math.abs(Math.sin(joy * Math.PI * 2)) * 0.05 * this.sway;
  }
  /** Nobody holds it, and nobody can look in the bank. */
  private sink(since: number, at: (moment: number) => boolean): void {
    const lies = STANDS + SINKS;
    if (at(STANDS)) {
      this.sounds.creak(1.1);
      // It won't go down quite as far as last time.
      this.day++;
      this.hatch.say(dayOf(this.day));
    }
    this.up = 1 - smoothstep(STANDS, lies, since);
    if (!at(lies + NIGHT)) return;
    this.isSinking = false;
    this.since = this.day === DAYS.length - 1 ? 0 : null;
    this.pulled = 0;
  }
  private beMonday(since: number, at: (moment: number) => boolean): void {
    if (at(MONDAY.opens)) {
      this.inside.visible = true;
      this.hatch.open(0.6);
    }
    this.up = smoothstep(MONDAY.rises, MONDAY.stands, since);
    if (at(MONDAY.stands)) {
      this.wobble = { size: 0.16, time: 0 };
      this.price.write(WHOLE);
      this.sounds.tock(4);
    }
    this.isOver ||= since >= MONDAY.over;
  }
  override dispose(): void {
    super.dispose();
    this.hatch.dispose();
    this.name.dispose();
    this.price.dispose();
  }
}
const dayOf = (day: number) => [hand(DAYS[day]!, 120)];
const WHOLE = [{ ...hand("ONE DOLLAR", 140), color: "#2f6b3a" }];
