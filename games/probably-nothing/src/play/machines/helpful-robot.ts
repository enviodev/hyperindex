import * as THREE from "three";
import { WELCOMES } from "../../collapse/smash/smashes.ts";
import { clamp, smoothstep } from "../../engine/math.ts";
import { markMoving } from "../../engine/raytrace-surface.ts";
import { posed } from "../../life/bodies.ts";
import { loadToyModel } from "../../world/toys.ts";
import { board, cord, PAINT, plain, put, turned as lathed, Workbench } from "../../world/workshop.ts";
import type { Socket } from "../hands.ts";
import { besideTheWagon } from "./flood.ts";
import { Machine, type MachineSounds } from "./machine.ts";
import { type Notice, Notices } from "./notices.ts";

/** All of it stands on a stage, or the wagon would hide it. Its origin is on top of that. */
export const STAGE = 0.42;
const ROBOT = { x: 0.06, z: -0.1 };
const NECK = 0.99;
const SHOULDER = new THREE.Vector3(ROBOT.x + 0.21, 0.78, ROBOT.z + 0.04);
/** Beside him, and a little nearer: what comes out of it is for him. */
const PIPE = { x: 0.6, z: 0.1, mouth: 0.92 };
const MOUTH = new THREE.Vector3(PIPE.x - 0.04, PIPE.mouth, PIPE.z + 0.06);
/** What belongs to whoever is driving hangs on a post of its own, next to the track. */
const POST = { x: -0.46, z: 0.2, hook: 1.2, shelf: 0.7 };
/** Next to the key, or nobody would know that there was one. */
const LEMON_AT = new THREE.Vector3(POST.x + 0.19, POST.shelf + 0.06, POST.z + 0.06);
const KEY = { size: 0.68, hangs: 0.31 };
const HOOK = { y: 0.76, z: ROBOT.z + 0.2 };

const paper = (paperColor: string, ink: string, width: number, height: number, ...lines: Notice["lines"]): Notice => ({ lines, width, height, paper: paperColor, ink, frame: ink });
const OFFER = paper("#fff4d8", "#31508a", 1.0, 0.34, { text: "I CAN HOLD", size: 150 }, { text: "THAT FOR YOU", size: 150 });
const WELCOME = paper("#fff4d8", "#31508a", 1.0, 0.34, { text: "YOU'RE WELCOME", size: 200 });
const HERE = paper("#fff4d8", "#31508a", 1.0, 0.34, { text: "HERE YOU ARE", size: 200 });
const YOURS = paper("#fff4d8", "#c4302a", 0.3, 0.12, { text: "YOURS", size: 120 });
const TAP = paper("#efb52f", "#3a2f28", 0.52, 0.24, { text: "TAP TAP", size: 160 });
const LEMON = paper("#efb52f", "#3a2f28", 0.52, 0.26, { text: "LEMON,", size: 125 }, { text: "PLEASE", size: 125 });
const EVERYTHING = paper("#efb52f", "#3a2f28", 0.52, 0.26, { text: "EVERYTHING,", size: 125 }, { text: "PLEASE", size: 125 });

export type Posted = "lemon" | "lamp" | "wheel" | "rails" | "peg";
interface Delivery {
  what: Posted;
  /** Seconds at which the arm sets off, has hold of it, and lets go of it in the pipe. */
  reaches: number;
  has: number;
  posts: number;
}
const FIRST: Delivery = { what: "lemon", reaches: 0.75, has: 1.15, posts: 1.75 };
const SECOND: readonly Delivery[] = [
  { what: "lamp", reaches: 0.5, has: 0.75, posts: 1.15 },
  { what: "wheel", reaches: 1.15, has: 1.4, posts: 1.75 },
  { what: "rails", reaches: 1.75, has: 1.98, posts: 2.32 },
  // He has a look round for what else there is.
  { what: "peg", reaches: 2.85, has: 3.1, posts: 3.5 },
];
const ASKS = 0.25;
/** Now he is the peg. Then something much larger asks him, and he is made of tin. */
const HOLDS = { reaches: 3.6, has: 3.85 } as const;
export const TAKEN = { looks: 4.6, leaves: 5.58, arrives: 5.8 } as const;
/** From between the ends of the magnet to where he stands: it has him by the back. */
const HANGS = new THREE.Vector3(-ROBOT.x, -0.86, 0.75 - ROBOT.z);
/** What is written about him, on a stake: it falls out of all that he holds, and stands there. From the middle of the line at the wagon. */
const STAKE = { at: new THREE.Vector3(0.25, 0.04, -5.1), high: 1.15, size: 2.5, from: 3.4 } as const;
/** Seconds that he keeps the key for after somebody has been warned, if nobody takes it back. */
const KEEPS = 4;
const TAPS_EVERY = 2.4;

/** A tin robot with very good manners. He does what anybody asks, and a pipe beside him has begun to ask. */
export class HelpfulRobot extends Machine {
  goes = 0;
  since: number | null = null;
  isOpen = false;
  /** Somebody has the key in their hand. */
  isInHand = false;
  /** All of him. Everything else stays on the stage. */
  private readonly figure = new THREE.Group();
  momentAt = (since: number): number => since;
  /** Between the ends of whatever has come for him, in the scene. */
  magnet: THREE.Matrix4 | null = null;
  /** Where each of the things is that he can get hold of, in the space of this machine. */
  whereIs: (what: Exclude<Posted, "lemon">) => THREE.Vector3 = () => new THREE.Vector3();
  private readonly head: THREE.Group;
  private readonly rod: THREE.Group;
  private readonly claw: THREE.Group;
  private readonly things: Record<Posted, THREE.Object3D>;
  private readonly key: THREE.Group;
  private readonly stake: THREE.Group;
  private frame = new THREE.Matrix4();
  private readonly home: Socket;
  private readonly chest: Socket;
  private keyIsWith: "driver" | "robot" = "driver";
  private readonly notices = new Notices([OFFER, WELCOME, HERE, YOURS, TAP, LEMON, EVERYTHING]);
  private readonly isStill: boolean;
  private time = 0;
  /** Seconds since the key was hung on him, and seconds that he has kept it for since the warning. */
  private hung = 99;
  private kept = 0;
  private gaveBack = 99;
  private readonly from = new THREE.Vector3();
  private readonly hand = new THREE.Vector3();
  private readonly matrix = new THREE.Matrix4();

  /** `lamp` and `wheel` are copies of those on the wagon. */
  static async load(sounds: MachineSounds, isStill: boolean, { lamp, wheel }: { lamp: THREE.Object3D; wheel: THREE.Object3D }): Promise<HelpfulRobot> {
    const [stand, body, head, rod, claw, key, stake, rails, peg, lemon] = await Promise.all([standShape(), bodyShape(), headShape(), rodShape(), clawShape(), keyShape(), stakeShape(), railShape(), pegShape(), lemonShape()]);
    return new HelpfulRobot(sounds, isStill, { stand, body, head, rod, claw, key, stake }, { lemon, lamp, wheel, rails, peg });
  }
  private constructor(sounds: MachineSounds, isStill: boolean, { stand, body, head, rod, claw, key, stake }: Record<"stand" | "body" | "head" | "rod" | "claw" | "key" | "stake", THREE.Group>, things: Record<Posted, THREE.Object3D>) {
    super(sounds);
    [this.isStill, this.things] = [isStill, things];
    markMoving(stand);
    this.group.add(stand, this.figure, this.notices.group);
    this.head = this.moving(head, ROBOT.x, NECK, ROBOT.z);
    this.rod = this.moving(rod);
    this.claw = this.moving(claw);
    this.figure.add(this.moving(body), this.head, this.rod, this.claw);
    this.stake = this.moving(stake);
    this.stake.matrixAutoUpdate = this.stake.visible = false;
    this.key = this.moving(key, POST.x, POST.hook - KEY.hangs, POST.z + 0.05);
    for (const [what, thing] of Object.entries(things)) this.moving(thing).visible = what === "lemon";
    things.lemon.position.copy(LEMON_AT);
    this.home = { id: "own-hook", on: this.group, at: this.key.position.clone(), accepts: () => this.keyIsWith === "robot" };
    this.chest = { id: "robot-hook", on: this.group, at: new THREE.Vector3(ROBOT.x, HOOK.y - KEY.hangs, HOOK.z + 0.05), accepts: () => this.keyIsWith === "driver" };
    this.sockets.push(this.home, this.chest);
    this.grips.push({ id: "own-key", on: this.group, object: this.key, radius: 0.17, enabled: false, verb: "carry", mass: 0.3, madeOf: "brass", sockets: this.sockets, onDrop: (socket) => void (socket && this.hang(socket)) });
    this.arrange();
  }

  private hang(socket: Socket): void {
    this.sounds.bell(0.35);
    if (socket === this.home) return void (this.keyIsWith = "driver");
    this.keyIsWith = "robot";
    this.goes++;
    this.hung = this.kept = 0;
    if (this.goes < 2) return;
    this.since = 0;
    this.figure.add(this.key);
  }
  /** The wagon is here, and doesn't move any more. */
  standBefore(z: number): void {
    this.frame = besideTheWagon(this.group, z);
  }
  /** Whether he has taken hold of it yet. */
  hasTaken(what: Posted): boolean {
    return what === "lemon" ? this.goes > 0 && (this.goes > 1 || this.hung >= FIRST.has) : this.since !== null && this.since >= SECOND.find((one) => one.what === what)!.has;
  }

  override update(dt: number): void {
    super.update(dt);
    const before = { hung: this.hung, tap: Math.floor(this.time / TAPS_EVERY) };
    this.time += dt;
    this.hung += dt;
    this.gaveBack += dt;
    if (this.since !== null) this.since += dt;
    if (this.keyIsWith === "robot" && this.isOpen && this.since === null) this.kept = this.isInHand ? 0 : this.kept + dt;
    if (this.kept > KEEPS) this.giveBack();
    this.grips[0]!.enabled = this.isOpen && this.since === null && !this.isMoving(this.key);
    if (this.goes === 0 && Math.floor(this.time / TAPS_EVERY) !== before.tap) this.sounds.rattle(3, 0.4, "brass");
    this.hear((moment) => before.hung < moment && this.hung >= moment);
    this.arrange();
  }
  /** Nobody has asked him to, but it is only polite. */
  private giveBack(): void {
    this.kept = this.gaveBack = 0;
    this.send(this.key, this.home.at, { seconds: 0.7, hop: 0.25, then: () => (this.keyIsWith = "driver") });
    this.sounds.squeak(1.1);
  }
  private get deliveries(): readonly Delivery[] {
    return this.goes === 0 ? [] : this.goes === 1 ? [FIRST] : SECOND;
  }
  private hear(at: (moment: number) => boolean): void {
    const { sounds } = this;
    if (this.goes === 0) return;
    if (at(ASKS)) sounds.rattle(5, 0.35, "brass");
    for (const { reaches, has, posts, what } of this.deliveries) {
      if (at(reaches)) sounds.squeak(1.25);
      if (at(has)) sounds.pop(0.8);
      if (at(posts)) sounds.rattle(what === "rails" ? 9 : 4, 0.4, "brass");
      if (at(posts + 0.08)) sounds.boing();
    }
  }

  private arrange(): void {
    const { hung, deliveries, things, head, isStill, time } = this;
    const now = deliveries.findLast(({ reaches }) => hung >= reaches);
    const last = deliveries.findLast(({ posts }) => hung >= posts);
    this.moveArm(now);
    for (const { what, has, posts } of deliveries) {
      const thing = things[what];
      thing.visible = hung < posts + 0.12 && (what === "lemon" || hung >= has);
      if (hung < has) continue;
      thing.position.copy(this.hand);
      // Whatever it is, it goes in.
      const squeezed = 1 - smoothstep(posts - 0.1, posts + 0.12, hung);
      thing.scale.setScalar(Math.max(0.02, squeezed) * thing.userData["size"]);
      if (what === "rails") thing.rotation.z = smoothstep(has, posts, hung) * 1.2;
    }
    const busy = now && hung < now.posts ? this.hand : null;
    const looksRound = this.since !== null && hung > SECOND[2]!.posts + 0.12 && hung < SECOND[3]!.reaches;
    const looks = looksRound ? Math.sin((hung - SECOND[2]!.posts) * 9) * 0.8 : busy ? Math.atan2(busy.x - ROBOT.x, Math.max(0.1, busy.z - ROBOT.z + 0.4)) : -0.35;
    const proud = last ? clamp(1 - (hung - last.posts) / 0.5, 0, 1) : 0;
    head.rotation.y = looks * 0.8;
    head.rotation.x = busy ? clamp((NECK + 0.2 - busy.y) * 0.5, -0.6, 0.5) : this.keyIsWith === "driver" && !isStill ? Math.max(0, Math.sin(time * 1.6)) ** 6 * 0.25 : 0;
    head.position.y = NECK + (isStill ? 0 : Math.sin(proud * Math.PI) * 0.09);

    const { notices } = this;
    notices.begin();
    if (this.since !== null && this.since > HOLDS.reaches) {
      this.beTaken(this.momentAt(this.since));
      return notices.end();
    }
    notices.show(last && hung - last.posts < 3 ? WELCOME : this.gaveBack < 2 ? HERE : OFFER, posed(this.matrix, ROBOT.x, 1.68 + (isStill ? 0 : Math.sin(proud * Math.PI) * 0.07), ROBOT.z - 0.12));
    notices.show(YOURS, posed(this.matrix, POST.x, POST.shelf - 0.09, POST.z + 0.125, { lean: this.keyIsWith === "robot" ? 0.3 : 0 }));
    const asks = this.goes === 0 || hung < ASKS || (this.goes === 1 && hung > FIRST.posts + 2) ? TAP : this.goes === 1 ? LEMON : EVERYTHING;
    notices.show(asks, posed(this.matrix, PIPE.x + 0.02, PIPE.mouth + 0.32, PIPE.z - 0.02));
    notices.end();
  }
  /** One hand holds up the cloth, for he said he would. The rest of him goes wherever he is asked to. */
  private beTaken(moment: number): void {
    const { head, figure, group, magnet, notices, isStill } = this;
    const flies = clamp((moment - TAKEN.leaves) / (TAKEN.arrives - TAKEN.leaves), 0, 1) ** 2;
    // At it, at himself, and at us.
    const [sees, down] = [smoothstep(TAKEN.looks, TAKEN.looks + 0.25, moment) * (1 - flies), smoothstep(5.1, 5.25, moment) * (1 - smoothstep(5.4, 5.5, moment))];
    head.rotation.set(-0.15 * sees + 0.6 * down, 2.4 * sees * (1 - down), 0);
    const holds = smoothstep(HOLDS.reaches, HOLDS.has, moment);
    const free = smoothstep(TAKEN.arrives + 0.7, TAKEN.arrives + 1.1, moment);
    // Up with it, as if he had thought of this himself.
    const waves = isStill ? 0 : Math.sin(moment * 5) * 0.05;
    this.hand.lerpVectors(new THREE.Vector3(SHOULDER.x + 0.08, 0.5, SHOULDER.z + 0.12), this.whereIs("peg"), holds * (1 - flies)).lerp(new THREE.Vector3(SHOULDER.x + 0.3 + waves, 1.32, SHOULDER.z + 0.2), Math.max(flies * 0.5, free));
    this.stretch();
    figure.position.set(0, 0, 0);
    figure.quaternion.identity();
    if (flies > 0 && magnet) {
      group.updateWorldMatrix(true, false);
      const there = new THREE.Matrix4().multiplyMatrices(this.matrix.copy(group.matrixWorld).invert(), magnet).multiply(new THREE.Matrix4().makeTranslation(HANGS));
      const turn = new THREE.Quaternion().setFromRotationMatrix(there);
      figure.position.setFromMatrixPosition(there).multiplyScalar(flies);
      figure.position.y += Math.sin(flies * Math.PI) * 0.35;
      figure.quaternion.slerp(turn, flies);
    }
    if (moment < TAKEN.leaves) notices.show(OFFER, posed(this.matrix, ROBOT.x, 1.68, ROBOT.z - 0.12));
    this.fallAlone(moment);
  }
  /** He is gone, and this is what he would have said. */
  private fallAlone(moment: number): void {
    const { stake, notices, isStill } = this;
    stake.visible = moment >= WELCOMES.lets;
    if (!stake.visible) return;
    const falls = clamp((moment - WELCOMES.lets) / (WELCOMES.stands - WELCOMES.lets), 0, 1) ** 2;
    const since = Math.max(0, moment - WELCOMES.stands);
    const sways = isStill ? 0 : 0.13 * Math.sin(since * 6) * Math.exp(-since * 3.2);
    const { at, high, size, from } = STAKE;
    stake.matrix.multiplyMatrices(this.frame, posed(new THREE.Matrix4(), at.x, at.y + from * (1 - falls), at.z, { lean: 0.05 + sways - 0.3 * (1 - falls), turn: 0.06 }));
    notices.show(WELCOME, stake.matrix.clone().multiply(posed(this.matrix, 0, high, 0.05, { size })));
  }
  /** Out to whatever it is, as far as that takes, and back to the pipe with it. */
  private moveArm(now: Delivery | undefined): void {
    const { hung, hand, from } = this;
    const rest = new THREE.Vector3(SHOULDER.x + 0.08, 0.5, SHOULDER.z + 0.12);
    if (now) {
      const { what, reaches, has, posts } = now;
      if (hung < has || from.lengthSq() === 0) from.copy(what === "lemon" ? LEMON_AT : this.whereIs(what));
      if (hung < has) hand.lerpVectors(reaches > 1 && this.goes === 2 && what !== "peg" ? MOUTH : rest, from, smoothstep(reaches, has, hung));
      else if (hung < posts) {
        const t = smoothstep(has, posts, hung);
        hand.lerpVectors(from, MOUTH, t).y += Math.sin(t * Math.PI) * 0.3;
      } else hand.lerpVectors(MOUTH, rest, smoothstep(posts + 0.12, posts + 0.4, hung));
    } else hand.copy(rest);
    this.stretch();
  }
  /** His arm is as long as it has to be. */
  private stretch(): void {
    const { hand, rod, claw } = this;
    const along = hand.clone().sub(SHOULDER);
    const length = along.length();
    rod.position.copy(SHOULDER);
    rod.quaternion.setFromUnitVectors(UP, along.divideScalar(length));
    rod.scale.set(1, length, 1);
    claw.position.copy(hand);
    claw.quaternion.copy(rod.quaternion);
  }
  override dispose(): void {
    this.notices.dispose();
    super.dispose();
  }
}
const UP = new THREE.Vector3(0, 1, 0);
const [TIN, DARK_TIN, INK] = ["#9db8c4", "#6f8d9c", "#2a2522"] as const;
const ball = (radius: number, x: number, y: number, z: number, deep = 1) => put(plain(new THREE.SphereGeometry(radius, 18, 12).scale(1, 1, deep)), x, y, z);
const sized = <T extends THREE.Object3D>(thing: T, size = 1): T => {
  thing.userData["size"] = size;
  thing.scale.setScalar(size);
  return thing;
};

/** All that stays where it is: the stage, the pipe, and the post. */
async function standShape(): Promise<THREE.Group> {
  const bench = new Workbench("helpful robot");
  for (let i = 0; i < 8; i++) bench.add("paint", put(board(0.196, STAGE, 0.76, 0.012), (i - 3.5) * 0.2 + 0.06, -STAGE / 2, 0.02), i % 2 ? PAINT.cream : PAINT.blue, 0.6);
  bench.add("gloss", cord([[PIPE.x + 0.1, 0.02, PIPE.z - 0.5], [PIPE.x + 0.05, 0.1, PIPE.z - 0.2], [PIPE.x, 0.35, PIPE.z - 0.06], [PIPE.x, PIPE.mouth - 0.16, PIPE.z]], 0.07, 26), PAINT.orange);
  bench.add("gloss", put(lathed(0.2, 0.08, 0.2, 24, 0.012), PIPE.x, PIPE.mouth - 0.07, PIPE.z), PAINT.orange).add("gloss", put(lathed(0.165, 0.165, 0.01, 24, 0.002), PIPE.x, PIPE.mouth + 0.03, PIPE.z), INK);
  // What his two signs are on.
  bench.add("wood", put(lathed(0.018, 0.018, 1.72, 10), ROBOT.x, 0.86, ROBOT.z - 0.16));
  for (const side of [-1, 1]) bench.add("gloss", put(lathed(0.012, 0.012, 0.36, 8), PIPE.x + side * 0.18, PIPE.mouth + 0.18, PIPE.z - 0.045), PAINT.orange);
  bench.add("wood", put(lathed(0.025, 0.03, POST.hook + 0.1, 12), POST.x, (POST.hook + 0.1) / 2, POST.z - 0.05)).add("wood", put(lathed(0.14, 0.16, 0.05, 18), POST.x, 0.03, POST.z - 0.05));
  bench.add("wood", put(board(0.5, 0.03, 0.24, 0.01), POST.x + 0.09, POST.shelf - 0.015, POST.z)).add("gold", cord([[POST.x, POST.hook + 0.04, POST.z - 0.05], [POST.x, POST.hook + 0.03, POST.z + 0.03], [POST.x, POST.hook - 0.03, POST.z + 0.05], [POST.x, POST.hook, POST.z + 0.085]], 0.012, 12), PAINT.yellow);
  return bench.glue();
}
/** His boots and his tin, and whatever hangs on that. */
function bodyShape(): Promise<THREE.Group> {
  const bench = new Workbench("helpful robot's body");
  const { x, z } = ROBOT;
  bench.add("gloss", put(board(0.4, 0.5, 0.28, 0.05), x, 0.7, z), TIN).add("gloss", put(board(0.34, 0.06, 0.02, 0.008), x, 0.56, z + 0.14), DARK_TIN);
  bench.add("gloss", put(lathed(0.06, 0.06, 0.08, 12), x, NECK - 0.02, z), INK);
  for (const side of [-1, 1]) {
    bench.add("gloss", put(lathed(0.045, 0.045, 0.4, 12), x + side * 0.1, 0.3, z), DARK_TIN).add("gloss", put(board(0.15, 0.1, 0.24, 0.03), x + side * 0.1, 0.05, z + 0.03), PAINT.red);
    bench.add("gloss", ball(0.07, x + side * 0.21, SHOULDER.y, SHOULDER.z), PAINT.red);
    bench.add("gloss", ball(0.014, x + side * 0.16, 0.9, z + 0.14, 0.5), INK).add("gloss", ball(0.014, x + side * 0.16, 0.5, z + 0.14, 0.5), INK);
  }
  // The other arm is behind his back, as it should be.
  bench.add("gloss", cord([[x - 0.21, SHOULDER.y, SHOULDER.z], [x - 0.33, 0.62, z - 0.02], [x - 0.2, 0.52, z - 0.17]], 0.032, 14), DARK_TIN);
  bench.add("gold", cord([[x, HOOK.y + 0.05, HOOK.z - 0.08], [x, HOOK.y + 0.04, HOOK.z + 0.02], [x, HOOK.y - 0.02, HOOK.z + 0.05], [x, HOOK.y + 0.01, HOOK.z + 0.085]], 0.013, 12), PAINT.yellow);
  bench.add("gloss", put(lathed(0.075, 0.075, 0.02, 20, 0.005), x, HOOK.y + 0.03, z + 0.145, { tilt: Math.PI / 2 }), PAINT.yellow);
  return bench.glue();
}
/** Pointed at the bottom, and as long as it takes to be read over a wagon. */
const stakeShape = (): Promise<THREE.Group> => new Workbench("a stake").add("wood", put(lathed(0.045, 0.02, STAKE.high + 0.4, 12), 0, (STAKE.high + 0.4) / 2 - 0.4, 0)).glue();
/** It stands on his neck, and has a light on top for when he has had an idea. */
function headShape(): Promise<THREE.Group> {
  const bench = new Workbench("helpful robot's head");
  bench.add("gloss", put(board(0.36, 0.3, 0.27, 0.045), 0, 0.17, 0), TIN);
  for (const side of [-1, 1]) {
    bench.add("gloss", put(lathed(0.065, 0.065, 0.02, 20, 0.004), side * 0.085, 0.2, 0.136, { tilt: Math.PI / 2 }), "#fff7d6").add("gloss", ball(0.028, side * 0.08, 0.2, 0.148, 0.5), INK);
    bench.add("gloss", put(lathed(0.045, 0.045, 0.04, 14), side * 0.195, 0.17, 0, { lean: Math.PI / 2 }), PAINT.red);
  }
  const smile = [-1, -0.5, 0, 0.5, 1].map((t): [number, number, number] => [t * 0.09, 0.075 + t * t * 0.03, 0.14]);
  return bench.add("gloss", cord(smile, 0.011, 12), INK).add("gloss", put(lathed(0.01, 0.01, 0.1, 8), 0, 0.36, 0), INK).add("gloss", ball(0.035, 0, 0.42, 0), PAINT.yellow).glue();
}
/** A metre of it, from his shoulder along y. */
const rodShape = (): Promise<THREE.Group> => new Workbench("long arm").add("gloss", put(lathed(0.024, 0.034, 1, 12, 0.004), 0, 0.5, 0), DARK_TIN).glue();
function clawShape(): Promise<THREE.Group> {
  const bench = new Workbench("claw").add("gloss", ball(0.05, 0, -0.03, 0), PAINT.red);
  for (const side of [-1, 1]) bench.add("gloss", cord([[side * 0.02, -0.02, 0], [side * 0.075, 0.03, 0], [side * 0.03, 0.095, 0]], 0.016, 10), PAINT.red);
  return bench.glue();
}
/** Its middle is halfway along. The ring is at the top. */
async function keyShape(): Promise<THREE.Group> {
  const bench = new Workbench("own key");
  const { size } = KEY;
  bench.add("gloss", plain(new THREE.TorusGeometry(0.13 * size, 0.036 * size, 10, 22).translate(0, 0.34 * size, 0)), "#f0bd3c").add("gloss", put(lathed(0.036 * size, 0.036 * size, 0.56 * size, 10), 0, -0.05 * size, 0), "#f0bd3c");
  for (const [y, width] of [[-0.27, 0.17], [-0.15, 0.12]] as const) bench.add("gloss", put(board(width * size, 0.07 * size, 0.045 * size, 0.004), (width * size) / 2, y * size, 0), "#f0bd3c");
  return bench.glue();
}
async function railShape(): Promise<THREE.Group> {
  const bench = new Workbench("a piece of track");
  for (const side of [-1, 1]) bench.add("wood", put(board(0.06, 0.05, 1.5, 0.012), side * 0.3, 0.05, 0));
  for (let i = 0; i < 4; i++) bench.add("wood", put(board(0.8, 0.04, 0.12, 0.012), 0, 0, (i - 1.5) * 0.4));
  return sized(await bench.glue(), 0.8);
}
/** The kind that has a spring in it, and is much too big for a shirt. */
export async function pegShape(): Promise<THREE.Group> {
  const bench = new Workbench("the last peg");
  for (const side of [-1, 1]) bench.add("wood", put(board(0.06, 0.4, 0.09, 0.014), side * 0.045, 0, 0, { lean: side * 0.1 }));
  return sized(await bench.add("gloss", put(lathed(0.05, 0.05, 0.13, 14, 0.01), 0, 0.03, 0, { tilt: Math.PI / 2 }), "#8b94a6").glue());
}
async function lemonShape(): Promise<THREE.Object3D> {
  const { parts } = await loadToyModel("lemon");
  const lemon = new THREE.Group();
  for (const { geometry, material } of parts) lemon.add(new THREE.Mesh(geometry, material));
  return sized(lemon, 1.6);
}
