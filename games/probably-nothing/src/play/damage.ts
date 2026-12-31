import * as THREE from "three";
import type { ChapterId } from "../../shared/chapters.ts";
import { clamp, lerp, smoothstep } from "../engine/math.ts";
import { markMoving } from "../engine/raytrace-surface.ts";
import type { Cart } from "../world/cart.ts";
import type { WheelState } from "../world/wagon.ts";
import { crumb, scrap, Workbench } from "../world/workshop.ts";

/** What the left front wheel is by the time each of these rides starts. */
const SO_FAR: { from: ChapterId; state: WheelState }[] = [
  { from: "jpegs", state: "bun" },
  { from: "letters", state: "perfect" },
];
const ORDER: ChapterId[] = ["genesis", "dao", "kitties", "defi", "jpegs", "peg", "merge", "halt", "weekend", "letters", "head", "locks"];
/** The wheel as a ride finds it. Worked out from the story and never saved, so no two saves disagree. */
export function wheelFor(chapter: ChapterId): WheelState {
  return SO_FAR.findLast(({ from }) => ORDER.indexOf(from) <= ORDER.indexOf(chapter))?.state ?? "fine";
}

const TIPPING_SECONDS = 0.35;
/** Radians, at the worst of it: five degrees. */
const TIP = { forward: 0.035, left: 0.08 };
/** How far the wagon has gone over, `seconds` after it lost its wheel: quickly, and then one small bounce. */
export function tipping(seconds: number): number {
  if (seconds < TIPPING_SECONDS) return (seconds / TIPPING_SECONDS) ** 2;
  return 1 - 0.18 * Math.sin(clamp((seconds - TIPPING_SECONDS) / 0.24, 0, 1) * Math.PI);
}
/** A bun that nobody has to send for sets off this long after the wheel has gone, and lies still this long after that. */
const BUN = { setsOff: 0.6, rolls: 1.15 };
/** When things happen, in seconds after it is put on. */
const MENDING = { on: 0.45, up: 0.7, level: 1.6, plaster: 1.9, done: 2.6 };

/** Metres to the right and ahead of the wagon: where the wheel comes to rest, and where the bun waits. */
const LOST = { x: -1.55, ahead: 4.1 };
const WAITING = { x: 0.62, y: 0.2, ahead: 3.4 };

interface Break {
  lost: THREE.Object3D;
  /** Where the wagon stands, or will. */
  z: number;
  seconds: number;
  /** The bun comes from the front, down the line. Otherwise it comes from the side. */
  isMendAhead: boolean;
  /** Since the bun set off. Null: somebody has to send for it. */
  coming: number | null;
  /** Since it was put on. */
  mending: { seconds: number; from: THREE.Vector3; turn: THREE.Quaternion; lean: number } | null;
}
interface Parts {
  cart: Cart;
  scene: THREE.Scene;
  sounds: { thump(): void; squeak(): void; pop(): void; wheelIs(state: WheelState): void };
}

/** The wheel that the wagon loses, and the bun that somebody finds to put in its place. It is watched: nobody has to do anything. */
export class Damage {
  private readonly parts: Parts;
  /** The one that rolls away isn't the one that is put on. */
  private readonly copies: Record<Exclude<WheelState, "off">, THREE.Object3D>;
  private readonly puffs: THREE.Group;
  private readonly crumbs: THREE.Group;
  private current: Break | null = null;
  private puffSeconds = 9;
  private crumbSeconds = 0;

  /** Makes everything, so that nothing has to be made when a wheel comes off. */
  static async load(parts: Parts): Promise<Damage> {
    const wool = Array.from({ length: 9 }, (_, i) => new Workbench(`puff ${i}`).add("matt", crumb(0.17, i), i % 2 ? "#e9dcc4" : "#cdbfa8").glue());
    const flakes = Array.from({ length: 7 }, (_, i) => new Workbench(`flake ${i}`).add("matt", crumb(0.017 + (i % 3) * 0.006, i), ["#d9a25c", "#c58a45", "#e8bd7c"][i % 3]).glue());
    return new Damage(parts, await Promise.all(wool), await Promise.all(flakes));
  }
  private constructor(parts: Parts, puffs: THREE.Group[], crumbs: THREE.Group[]) {
    this.parts = parts;
    const { wagon, group } = parts.cart;
    this.puffs = new THREE.Group().add(...puffs);
    this.puffs.visible = false;
    this.crumbs = new THREE.Group().add(...crumbs);
    this.crumbs.visible = false;
    group.add(this.crumbs);
    const copy = (state: Exclude<WheelState, "off">) => {
      const holder = new THREE.Group().add(wagon.wheelModel(state).clone());
      holder.children[0]!.visible = true;
      holder.visible = false;
      return holder;
    };
    this.copies = { fine: copy("fine"), bun: copy("bun"), perfect: copy("perfect") };
    for (const thing of [this.puffs, ...Object.values(this.copies)]) {
      markMoving(thing);
      parts.scene.add(thing);
    }
  }

  set(state: WheelState): void {
    this.parts.cart.wagon.wheel = state;
    this.parts.sounds.wheelIs(state);
  }
  /** The wagon lies on its axle. */
  get isBroken(): boolean {
    return this.current !== null;
  }

  /**
   * The wheel comes off now. `standsAt` is where the wagon will have stopped, if it is still rolling: the wheel
   * stops in view of there. With `waits`, no bun comes before `sendMend`, and then it comes from the front.
   */
  lose({ standsAt = this.parts.cart.group.position.z, waits = false }: { standsAt?: number; waits?: boolean } = {}): void {
    const { cart, sounds } = this.parts;
    const before = cart.wagon.wheel;
    if (this.current || before === "off") return;
    this.current = { lost: this.copies[before], z: standsAt, seconds: 0, isMendAhead: waits, coming: waits ? null : -BUN.setsOff, mending: null };
    this.set("off");
    this.copies[before].visible = true;
    this.puffSeconds = 0;
    sounds.thump();
  }
  /** The bun rolls in, and lies in front of the wagon. */
  sendMend(): void {
    if (this.current) this.current.coming ??= 0;
  }
  /** Whether the bun lies there. */
  get isMendHere(): boolean {
    return (this.current?.coming ?? 0) >= BUN.rolls;
  }
  /** Puts the bun on, from wherever it is, and lifts the wagon. */
  putOn(): void {
    const { current } = this;
    if (!current || current.mending) return;
    const { bun } = this.copies;
    if (!bun.visible) rollIn(bun, current, BUN.rolls);
    current.mending = { seconds: 0, from: bun.position.clone(), turn: bun.quaternion.clone(), lean: bun.children[0]!.rotation.z };
  }

  update(dt: number, speed: number): void {
    this.puff(dt);
    this.shedCrumbs(dt, speed);
    const { current } = this;
    const { cart, sounds } = this.parts;
    if (!current) return;
    const { lost, mending } = current;
    const { bun } = this.copies;
    current.seconds += dt;
    rollAway(lost, current.seconds, current.z);
    let down = tipping(current.seconds);
    if (mending) {
      const before = mending.seconds;
      mending.seconds += dt;
      const now = (moment: number) => before < moment && mending.seconds >= moment;
      if (mending.seconds < MENDING.on) this.hop(mending, mending.seconds / MENDING.on);
      if (now(MENDING.on)) {
        bun.visible = false;
        this.set("bun");
        sounds.squeak();
      }
      if (now(MENDING.plaster)) sounds.pop();
      cart.wagon.plaster(smoothstep(MENDING.plaster - 0.2, MENDING.plaster, mending.seconds));
      const up = clamp((mending.seconds - MENDING.up) / (MENDING.level - MENDING.up), 0, 1);
      // It goes up with a push, a little too far, and sits down.
      down = 1 - smoothstep(0, 0.8, up) - 0.12 * Math.sin(up * Math.PI) * up;
      if (mending.seconds >= MENDING.done) this.current = null;
    } else if (current.coming !== null) {
      const before = current.coming;
      current.coming += dt;
      if (current.coming > 0 && before < BUN.rolls) rollIn(bun, current, Math.min(current.coming, BUN.rolls));
    }
    cart.tip.forward = TIP.forward * down;
    cart.tip.left = TIP.left * down;
  }

  private hop({ from, turn, lean }: NonNullable<Break["mending"]>, t: number): void {
    const { bun } = this.copies;
    const goal = this.parts.cart.wagon.anchors.wheel.getWorldPosition(new THREE.Vector3());
    bun.position.lerpVectors(from, goal, smoothstep(0, 1, t)).y += Math.sin(t * Math.PI) * 0.5;
    bun.quaternion.slerpQuaternions(turn, new THREE.Quaternion(), t);
    bun.children[0]!.rotation.z = lean * (1 - t);
  }

  /** Cotton wool, for dust. */
  private puff(dt: number): void {
    this.puffSeconds += dt;
    const since = this.puffSeconds - TIPPING_SECONDS;
    this.puffs.visible = since > 0 && since < 1.1;
    if (!this.puffs.visible) return;
    this.parts.cart.wagon.anchors.wheel.getWorldPosition(this.puffs.position).y = 0.22;
    for (const [i, puff] of this.puffs.children.entries()) {
      const angle = i * 2.4;
      const out = (1 - (1 - Math.min(since, 1)) ** 3) * (0.35 + (i % 3) * 0.16);
      puff.position.set(Math.cos(angle) * out, out * 0.55 * (0.6 + (i % 4) * 0.35), Math.sin(angle) * out * 0.8);
      puff.scale.setScalar(smoothstep(0, 0.12, since) * (1 - smoothstep(0.35, 1.05, since)) + 1e-4);
      puff.rotation.set(angle + since, angle * 2, 0);
    }
  }
  /** A bun leaves crumbs. */
  private shedCrumbs(dt: number, speed: number): void {
    const { wagon } = this.parts.cart;
    this.crumbs.visible = wagon.wheel === "bun" && speed > 1;
    if (!this.crumbs.visible) return;
    const from = wagon.anchors.wheel.position;
    this.crumbSeconds += dt;
    for (const [i, flake] of this.crumbs.children.entries()) {
      const life = 0.75;
      const t = (this.crumbSeconds + (i / this.crumbs.children.length) * life) % life;
      const lap = Math.floor((this.crumbSeconds + (i / this.crumbs.children.length) * life) / life);
      const aside = Math.sin(i * 5.1 + lap * 2.7);
      flake.position.set(from.x + aside * (0.05 + t * 0.35), from.y + 0.3 + t * 1.5 - t * t * 4.2, from.z + t * 0.5);
      flake.rotation.set(t * 9 + i, t * 7, 0);
    }
  }

  dispose(): void {
    for (const thing of [this.puffs, this.crumbs, ...Object.values(this.copies)]) {
      thing.removeFromParent();
      scrap(thing);
    }
  }
}

/** The bun rolls in, and falls over. */
function rollIn(bun: THREE.Object3D, { z, isMendAhead }: Break, seconds: number): void {
  const arrived = seconds / BUN.rolls;
  const rolled = 1 - (1 - arrived) ** 2;
  const fallen = smoothstep(0.72, 1, arrived);
  bun.visible = true;
  const far = (1 - rolled) * 1.5;
  bun.position.set(isMendAhead ? WAITING.x * rolled : WAITING.x + far, lerp(0.42, WAITING.y, fallen), z - WAITING.ahead - (isMendAhead ? far * 2.2 : 0));
  bun.quaternion.identity();
  // Turned on its axle first, then laid down, then faced the way it rolls.
  bun.children[0]!.rotation.set((isMendAhead ? -2.2 : -1) * (1 - rolled) * 5, isMendAhead ? 0 : ((1 - fallen) * Math.PI) / 2, (fallen * Math.PI) / 2, "YZX");
}
/** A wheel rolls on by itself, turns away and falls over like a coin. */
function rollAway(wheel: THREE.Object3D, seconds: number, z: number): void {
  const t = clamp(seconds / 1.3, 0, 1);
  const gone = 1 - (1 - t) ** 2;
  const fall = clamp((seconds - 1) / 1.1, 0, 1);
  // Round and round, flatter each time.
  const wobble = (1 - fall) * Math.sin(fall * 26) * 0.35 * smoothstep(0, 0.2, fall);
  const lean = smoothstep(0, 0.7, fall) * (Math.PI / 2 - 0.04) + wobble;
  wheel.position.set(lerp(-0.45, LOST.x, gone * gone), Math.max(0.07, 0.34 * Math.cos(lean)) + 0.05, z - lerp(1.42, LOST.ahead, gone));
  wheel.rotation.set(0, gone * 0.7 + fall * 0.8, lean, "YXZ");
  wheel.children[0]!.rotation.x = -gone * 7;
}
