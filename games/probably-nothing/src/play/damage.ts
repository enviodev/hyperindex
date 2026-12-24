import * as THREE from "three";
import type { ChapterId } from "../../shared/chapters.ts";
import { clamp, lerp, smoothstep } from "../engine/math.ts";
import { markMoving } from "../engine/raytrace-surface.ts";
import type { Line } from "../story/script.ts";
import type { Cart } from "../world/cart.ts";
import type { PartId, PartState } from "../world/wagon.ts";
import { crumb, scrap, Workbench } from "../world/workshop.ts";
import type { Grip, Hands, Socket } from "./hands.ts";
import type { Step } from "./quest.ts";

export type { PartId, PartState } from "../world/wagon.ts";

type Mend = "bun" | "croissant";
/** What has happened to the wagon by the time each of these rides starts. */
const SO_FAR: { from: ChapterId; part: PartId; state: PartState }[] = [
  { from: "kitties", part: "bumper", state: "croissant" },
  { from: "jpegs", part: "wheel", state: "bun" },
  { from: "letters", part: "wheel", state: "perfect" },
];
const ORDER: ChapterId[] = ["genesis", "dao", "kitties", "defi", "jpegs", "peg", "merge", "halt", "weekend", "letters", "head", "locks"];
/** The wagon as a ride finds it. Worked out from the story and never saved, so no two saves disagree. */
export function wagonFor(chapter: ChapterId): Record<PartId, PartState> {
  const wagon: Record<PartId, PartState> = { wheel: "fine", bumper: "fine" };
  for (const { from, part, state } of SO_FAR) if (ORDER.indexOf(from) <= ORDER.indexOf(chapter)) wagon[part] = state;
  return wagon;
}

const WHAT_FITS: Record<PartId, Mend> = { wheel: "bun", bumper: "croissant" };
export const MENDING_HINTS: Record<PartId, Line> = {
  wheel: ["gm9", "Pick up the bun and put it on the axle. It's round. That's all a wheel is."],
  bumper: ["gm9", "Pick up the croissant and hang it on the front. Mind, it flakes."],
};

const TIPPING_SECONDS = 0.35;
/** Radians, at the worst of it: five degrees. */
const TIP: Record<PartId, { forward: number; left: number }> = { wheel: { forward: 0.035, left: 0.08 }, bumper: { forward: 0.06, left: 0.02 } };
/** How far the wagon has gone over, `seconds` after it lost something: quickly, and then one small bounce. */
export function tipping(seconds: number): number {
  if (seconds < TIPPING_SECONDS) return (seconds / TIPPING_SECONDS) ** 2;
  return 1 - 0.18 * Math.sin(clamp((seconds - TIPPING_SECONDS) / 0.24, 0, 1) * Math.PI);
}
/** Seconds until the mend lies still and can be picked up. */
const ARRIVED = 1.75;
/** When things happen, in seconds after the mend is let go over its place. */
const MENDING = { on: 0.45, up: 0.7, level: 1.6, plaster: 1.9, done: 2.6 };

/** Metres ahead of the wagon and to the right, where the lost part comes to rest and where its mend waits. */
const LOST: Record<PartId, { x: number; ahead: number }> = { wheel: { x: -1.55, ahead: 4.1 }, bumper: { x: -0.98, ahead: 4.5 } };
const WAITING = { x: 0.62, ahead: 3.4 };
/** How big each mend is to pick, and how high its middle is when it lies on the floor. */
const LYING: Record<Mend, { radius: number; y: number; lean: number }> = { bun: { radius: 0.36, y: 0.2, lean: Math.PI / 2 }, croissant: { radius: 0.4, y: 0.2, lean: 0 } };
/** Where the mend is let go, above what it goes on, so that it can be seen over the front of the wagon. */
const ABOVE: Record<PartId, THREE.Vector3> = { wheel: new THREE.Vector3(0, 0.22, 0), bumper: new THREE.Vector3(0, 0.1, 0) };

interface Break {
  part: PartId;
  lost: THREE.Object3D;
  mend: Mend;
  spare: THREE.Object3D;
  grip: Grip;
  /** Where the wagon stands, or will. */
  z: number;
  seconds: number;
  /** Since it was put on. */
  mending: { seconds: number; from: THREE.Vector3; turn: THREE.Quaternion; lean: number } | null;
}
interface Parts {
  cart: Cart;
  scene: THREE.Scene;
  hands: Pick<Hands, "add" | "remove" | "held">;
  sounds: { thump(): void; squeak(): void; pop(): void };
}

/** What the wagon has lost, and what somebody found to put in its place. */
export class Damage {
  private readonly parts: Parts;
  private readonly copies = new Map<PartState | PartId, THREE.Object3D>();
  private readonly puffs: THREE.Group;
  private readonly crumbs: THREE.Group;
  private readonly socket: Socket;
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
    const { wagon, group, body } = parts.cart;
    this.puffs = new THREE.Group().add(...puffs);
    this.puffs.visible = false;
    this.crumbs = new THREE.Group().add(...crumbs);
    this.crumbs.visible = false;
    group.add(this.crumbs);
    // Copies, since the one that rolls away isn't the one that is put on.
    const copy = (id: PartState | PartId, part: PartId, state: PartState) => {
      const holder = new THREE.Group().add(wagon.model(part, state).clone());
      holder.children[0]!.visible = true;
      holder.visible = false;
      this.copies.set(id, holder);
    };
    copy("wheel", "wheel", "fine");
    copy("perfect", "wheel", "perfect");
    copy("bun", "wheel", "bun");
    copy("bumper", "bumper", "fine");
    copy("croissant", "bumper", "croissant");
    for (const thing of [this.puffs, ...this.copies.values()]) {
      markMoving(thing);
      parts.scene.add(thing);
    }
    this.socket = { id: "mend", on: body, at: new THREE.Vector3(), accepts: (grip) => grip === this.current?.grip };
  }

  set(part: PartId, state: PartState): void {
    this.parts.cart.wagon.show(part, state);
  }

  /** A part comes off now. `standsAt` is where the wagon will have stopped, if it is still rolling: the part stops in view of there. */
  lose(part: PartId, standsAt = this.parts.cart.group.position.z): void {
    if (this.current?.part === part) return;
    const { cart, sounds } = this.parts;
    const before = cart.wagon.state(part);
    const mend = WHAT_FITS[part];
    const spare = this.copies.get(mend)!;
    const grip: Grip = {
      id: `mend-${part}`, on: this.parts.scene, object: spare, radius: LYING[mend].radius, enabled: false, verb: "carry", mass: 0.5, sockets: [this.socket],
      onDrop: (socket) => {
        if (socket) this.putOn();
      },
    };
    this.socket.at.copy(cart.wagon.anchors[part].position).add(ABOVE[part]);
    const lost = this.copies.get(before === "fine" ? part : before)!;
    this.current = { part, lost, mend, spare, grip, z: standsAt, seconds: 0, mending: null };
    this.set(part, "off");
    lost.visible = true;
    this.puffSeconds = 0;
    sounds.thump();
    this.parts.hands.add(grip);
  }
  /** Takes the mend from wherever it is and puts it on, whoever does it. */
  putOn(): void {
    const { current } = this;
    if (!current || current.mending) return;
    current.grip.enabled = false;
    this.parts.hands.remove(current.grip);
    // Landing made it a part of the wagon.
    this.parts.scene.attach(current.spare);
    current.mending = { seconds: 0, from: current.spare.position.clone(), turn: current.spare.quaternion.clone(), lean: current.spare.children[0]!.rotation.z };
  }

  /** The whole of it as a step of a job: it comes off, and it is done when the wagon stands straight again. */
  breakOff(part: PartId, hint: Line = MENDING_HINTS[part]): Step {
    let begun = false;
    return {
      id: `mend-${part}`,
      hint,
      begin: () => {
        begun = true;
        this.lose(part);
      },
      isDone: () => begun && this.current === null,
      act: () => (this.current && !this.current.mending ? { do: "carry", grip: this.current.grip, to: this.socket } : { do: "wait" }),
    };
  }

  update(dt: number, speed: number): void {
    this.puff(dt);
    this.shedCrumbs(dt, speed);
    const { current } = this;
    const { cart, hands, sounds } = this.parts;
    if (!current) return;
    const { part, lost, spare, grip, mending } = current;
    current.seconds += dt;
    rollAway(lost, part, current.seconds, current.z);
    let down = tipping(current.seconds);
    if (mending) {
      const before = mending.seconds;
      mending.seconds += dt;
      const now = (moment: number) => before < moment && mending.seconds >= moment;
      if (mending.seconds < MENDING.on) this.hop(current, mending.seconds / MENDING.on);
      if (now(MENDING.on)) {
        spare.visible = false;
        this.set(part, current.mend);
        sounds.squeak();
      }
      if (now(MENDING.plaster)) sounds.pop();
      cart.wagon.plaster(part, smoothstep(MENDING.plaster - 0.2, MENDING.plaster, mending.seconds));
      const up = clamp((mending.seconds - MENDING.up) / (MENDING.level - MENDING.up), 0, 1);
      // It goes up with a push, a little too far, and sits down.
      down = 1 - smoothstep(0, 0.8, up) - 0.12 * Math.sin(up * Math.PI) * up;
      if (mending.seconds >= MENDING.done) this.current = null;
    } else {
      grip.enabled = current.seconds > ARRIVED;
      if (current.seconds - dt <= ARRIVED) rollIn(current);
      this.stand(current, dt, hands.held === grip);
    }
    cart.wagon.axleGlow = lerp(cart.wagon.axleGlow, part === "wheel" && hands.held === grip ? 1 : 0, 1 - Math.exp(-8 * dt));
    cart.tip.forward = TIP[part].forward * down;
    cart.tip.left = TIP[part].left * down;
  }

  /** Held like a wheel, to be put on like one. It lies down again if it is dropped anywhere else. */
  private stand({ spare, mend, seconds }: Break, dt: number, isHeld: boolean): void {
    if (seconds <= ARRIVED) return;
    const { rotation } = spare.children[0]!;
    rotation.z = lerp(rotation.z, isHeld ? 0 : LYING[mend].lean, 1 - Math.exp(-7 * dt));
  }
  private hop({ part, spare, mending }: Break, t: number): void {
    const { anchors } = this.parts.cart.wagon;
    const goal = anchors[part].getWorldPosition(new THREE.Vector3());
    spare.position.lerpVectors(mending!.from, goal, smoothstep(0, 1, t)).y += Math.sin(t * Math.PI) * 0.16;
    spare.quaternion.slerpQuaternions(mending!.turn, new THREE.Quaternion(), t);
    spare.children[0]!.rotation.z = mending!.lean * (1 - t);
  }

  /** Cotton wool, for dust. */
  private puff(dt: number): void {
    this.puffSeconds += dt;
    const since = this.puffSeconds - TIPPING_SECONDS;
    this.puffs.visible = since > 0 && since < 1.1 && this.current !== null;
    if (!this.puffs.visible) return;
    const { anchors } = this.parts.cart.wagon;
    const from = anchors[this.current!.part].getWorldPosition(this.puffs.position);
    from.y = 0.22;
    for (const [i, puff] of this.puffs.children.entries()) {
      const angle = i * 2.4;
      const out = (1 - (1 - Math.min(since, 1)) ** 3) * (0.35 + (i % 3) * 0.16);
      puff.position.set(Math.cos(angle) * out, out * 0.55 * (0.6 + (i % 4) * 0.35), Math.sin(angle) * out * 0.8);
      puff.scale.setScalar(smoothstep(0, 0.12, since) * (1 - smoothstep(0.35, 1.05, since)) + 1e-4);
      puff.rotation.set(angle + since, angle * 2, 0);
    }
  }
  /** A bun leaves crumbs, and a croissant leaves flakes. */
  private shedCrumbs(dt: number, speed: number): void {
    const { wagon } = this.parts.cart;
    const from = wagon.state("wheel") === "bun" ? wagon.anchors.wheel.position : wagon.state("bumper") === "croissant" ? wagon.anchors.bumper.position : null;
    this.crumbs.visible = from !== null && speed > 1;
    if (!from || !this.crumbs.visible) return;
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
    for (const thing of [this.puffs, this.crumbs, ...this.copies.values()]) {
      thing.removeFromParent();
      scrap(thing);
    }
  }
}

/** The mend rolls in from the side, and falls over. */
function rollIn({ spare, mend, z, seconds }: Break): void {
  const { y, lean } = LYING[mend];
  const arrived = clamp((seconds - 0.6) / (ARRIVED - 0.65), 0, 1);
  const rolled = 1 - (1 - arrived) ** 2;
  const fallen = smoothstep(0.72, 1, arrived);
  spare.visible = seconds > 0.6;
  spare.position.set(WAITING.x + (1 - rolled) * 1.5, lerp(lean ? 0.42 : y + 0.08 * Math.abs(Math.sin(rolled * 9)), y, fallen), z - WAITING.ahead);
  spare.quaternion.identity();
  // Turned on its axle first, then laid down, then faced the way it rolls.
  spare.children[0]!.rotation.set(-(1 - rolled) * 5, (1 - fallen) * (lean ? Math.PI / 2 : 0), lean * fallen, "YZX");
}
/** A wheel rolls on by itself, turns away and falls over like a coin. A bumper bounces once and lies down. */
function rollAway(object: THREE.Object3D, part: PartId, seconds: number, z: number): void {
  const { x, ahead } = LOST[part];
  const t = clamp(seconds / 1.3, 0, 1);
  const gone = 1 - (1 - t) ** 2;
  const start = part === "wheel" ? { x: -0.45, y: 0.51, ahead: 1.42 } : { x: 0, y: 0.6, ahead: 1.88 };
  object.position.set(lerp(start.x, x, gone * gone), 0, z - lerp(start.ahead, ahead, gone));
  if (part === "bumper") {
    object.position.y = Math.max(0.14, start.y * (1 - t * 2.4) + Math.abs(Math.sin(t * 7)) * 0.25 * (1 - t));
    object.rotation.set(gone * 5, gone * 0.9, 0);
    return;
  }
  const fall = clamp((seconds - 1) / 1.1, 0, 1);
  // Round and round, flatter each time.
  const wobble = (1 - fall) * Math.sin(fall * 26) * 0.35 * smoothstep(0, 0.2, fall);
  const lean = smoothstep(0, 0.7, fall) * (Math.PI / 2 - 0.04) + wobble;
  object.rotation.set(0, gone * 0.7 + fall * 0.8, lean, "YXZ");
  object.children[0]!.rotation.x = -gone * 7;
  object.position.y = Math.max(0.07, 0.34 * Math.cos(lean)) + 0.05;
}
