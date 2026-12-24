import * as THREE from "three";
import { approach, clamp } from "../../engine/math.ts";
import { FONTS } from "../../engine/text.ts";
import { board, cord, cutOut, glassMaterial, Label, PAINT, plain, put, roundedShape, turned as lathed, Workbench } from "../../world/workshop.ts";
import type { Grip, Socket, Task } from "../hands.ts";
import { Machine, type MachineSounds, turned } from "./machine.ts";

/** What it has to begin with. The two numbers multiplied together never shrink, and that is its only rule. */
const START = { yams: 2, lemons: 12 };
const GOES = 3;
const lemonsWith = (yams: number) => Math.ceil((START.yams * START.lemons) / yams);
/** How many lemons it gives for one more yam, when this many have been put in already. */
export const lemonsFor = (yamsPutIn: number): number => lemonsWith(START.yams + yamsPutIn) - lemonsWith(START.yams + yamsPutIn + 1);
const BOUGHT = Array.from({ length: GOES }, (_, i) => lemonsFor(i));

const LEMON = { across: 0.06, long: 0.178, pitch: 0.112 };
const YAM = { across: 0.061, long: 0.3, pitch: 0.116 };
const CASE = { z: -0.13, bottom: 0.22, height: 0.71, depth: 0.16 };
const YAMS = { x: -0.34, width: 0.345 };
const LEMONS = { x: 0.05, width: 0.39, apart: 0.186 };
const PAN = { x: -0.34, y: 0.2, z: 0.14, radius: 0.19 };
const SPOUT = new THREE.Vector3(0.32, 0.3, -0.07);
/** Where the lemons go that each yam has bought: one heap for each, side by side, so that they can be told apart from across the room. */
const HEAPS = { x: 0.555, apart: 0.225, z: 0.02, bottom: 0.115 };
/** On a box, or the slip would hide what is in it. */
const CRATE = { x: -0.86, y: 0.1, z: 0.08 };
const LOOSE = [[-0.95, CRATE.y + 0.08, 0.14], [-0.79, CRATE.y + 0.08, 0.02], [-0.86, CRATE.y + 0.178, 0.09]] as const;

/** Seconds after a yam has landed on the pan. */
const WHEN = { yamHops: 0.2, firstLemon: 0.76, nextLemon: 0.17 };
const SHOW = { first: 0.5, next: 0.42, over: 2.6 };

const heapX = (go: number) => HEAPS.x + go * HEAPS.apart;
const heapPlace = (go: number, i: number) => new THREE.Vector3(heapX(go), HEAPS.bottom + (i + 0.5) * LEMON.pitch, HEAPS.z);
const lemonPlace = (i: number) => new THREE.Vector3(LEMONS.x + ((i % 2) - 0.5) * LEMONS.apart, CASE.bottom + (Math.floor(i / 2) + 0.5) * LEMON.pitch, CASE.z);
const yamPlace = (i: number) => new THREE.Vector3(YAMS.x, CASE.bottom + (i + 0.5) * YAM.pitch, CASE.z);
/** Nothing in a heap lies quite straight. */
const askew = (i: number) => turned(0, 0, Math.sin(i * 2.4) * 0.09);

/** Its long side is x. */
function lemonShape(): Promise<THREE.Group> {
  const { across, long } = LEMON;
  const outline = [[0, -0.5], [0.13, -0.49], [0.2, -0.44], [0.46, -0.37], [0.8, -0.24], [1, 0], [0.8, 0.24], [0.46, 0.37], [0.2, 0.44], [0.13, 0.49], [0, 0.5]].map(([out, along]) => new THREE.Vector2(out! * across, along! * long));
  return new Workbench("lemon").add("paint", put(plain(new THREE.LatheGeometry(new THREE.SplineCurve(outline).getPoints(26).map(({ x, y }) => new THREE.Vector2(Math.max(0, x), y)), 22)), 0, 0, 0, { lean: Math.PI / 2 }), "#f7cf2e", 0).glue();
}
/** Its long side is x, and it faces +z. It hasn't got much to say. */
export function yamShape(i: number): Promise<THREE.Group> {
  const { across, long } = YAM;
  const body = new THREE.SphereGeometry(1, 26, 18);
  const position = body.getAttribute("position");
  for (let v = 0; v < position.count; v++) {
    const along = position.getX(v);
    // Fat at one end, a point at the other, and bent.
    const thick = across * (1 - 0.22 * along - 0.2 * along ** 4);
    position.setXYZ(v, (along * long) / 2, position.getY(v) * thick + 0.012 * along ** 2, position.getZ(v) * thick);
  }
  body.computeVertexNormals();
  const bench = new Workbench(`yam${i}`).add("paint", plain(body), "#d9713c", 0);
  for (const side of [-1, 1]) bench.add("gloss", put(plain(new THREE.SphereGeometry(0.0085, 12, 8).scale(1, 1.25, 0.6)), -0.02 + side * 0.024, 0.012, across * 0.985), "#1b1210");
  bench.add("matt", cord([[-0.034, -0.012, across * 0.985], [-0.02, -0.015, across], [-0.006, -0.012, across * 0.985]], 0.0032, 8), "#6b2716");
  for (const [x, y] of [[0.055, 0.018], [0.078, -0.014], [-0.082, -0.012]] as const) bench.add("matt", cord([[x - 0.012, y, across * 0.86], [x, y - 0.002, across * 0.9], [x + 0.012, y, across * 0.82]], 0.0028, 6), "#9c4420");
  return bench.glue();
}
async function frameShape(): Promise<THREE.Group> {
  const bench = new Workbench("lemon pool");
  const { bottom, height, z, depth } = CASE;
  bench.add("paint", put(board(0.84, bottom - 0.03, 0.27, 0.018), -0.13, (bottom - 0.03) / 2, z), PAINT.teal, 0.5);
  for (const [{ x, width }, color] of [[YAMS, PAINT.red], [LEMONS, PAINT.green]] as const) {
    bench.add("paint", put(board(width + 0.03, 0.035, depth + 0.05, 0.01), x, bottom - 0.018, z), color, 0.4);
    bench.add("paint", put(board(width, height, 0.014, 0.004), x, bottom + height / 2, z - depth / 2), PAINT.cream, 0.3);
    for (const side of [-1, 1]) for (const front of [-1, 1]) bench.add("paint", put(board(0.02, height, 0.02, 0.005), x + (side * width) / 2, bottom + height / 2, z + (front * depth) / 2), color, 0.4);
    // Open at the top, with an edge all round.
    for (const front of [-1, 1]) bench.add("paint", put(board(width + 0.03, 0.026, 0.026, 0.008), x, bottom + height, z + (front * depth) / 2), color, 0.4);
    for (const side of [-1, 1]) bench.add("paint", put(board(0.026, 0.026, depth, 0.008), x + (side * width) / 2, bottom + height, z), color, 0.4);
  }
  // A trumpet, for lemons.
  bench.add("gold", put(plain(new THREE.LatheGeometry([[0.045, 0], [0.047, 0.04], [0.056, 0.075], [0.083, 0.1], [0.088, 0.1], [0.06, 0.068], [0.05, 0.0]].map(([x, y]) => new THREE.Vector2(x, y)), 28)), LEMONS.x + LEMONS.width / 2, SPOUT.y, SPOUT.z - 0.03, { lean: -Math.PI / 2 }), "#e0ad45");
  // Heaps, each with a picture of what it cost.
  const wide = GOES * HEAPS.apart;
  const middle = heapX((GOES - 1) / 2);
  const high = BOUGHT[0]! * LEMON.pitch + 0.03;
  bench.add("paint", put(board(wide + 0.03, HEAPS.bottom, 0.2, 0.014), middle, HEAPS.bottom / 2, HEAPS.z), PAINT.navy, 0.5);
  bench.add("paint", put(board(wide + 0.03, high, 0.02, 0.006), middle, HEAPS.bottom + high / 2, HEAPS.z - 0.09), PAINT.navy, 0.4);
  for (let i = 0; i <= GOES; i++) bench.add("paint", put(board(0.016, high, 0.14, 0.005), heapX(i - 0.5), HEAPS.bottom + high / 2, HEAPS.z - 0.025), PAINT.blue, 0.4);
  for (let go = 0; go < GOES; go++) {
    bench.add("paint", put(cutOut(roundedShape(0.185, 0.086, 0.02), 0.01, 0.003), heapX(go), HEAPS.bottom / 2 + 0.002, HEAPS.z + 0.1), PAINT.cream, 0.1);
    bench.add("paint", put(plain(new THREE.SphereGeometry(1, 20, 12).scale(0.066, 0.025, 0.008)), heapX(go), HEAPS.bottom / 2 + 0.002, HEAPS.z + 0.111, { lean: 0.12 }), "#d9713c", 0);
  }
  // The stalk of the pan stands in a pot.
  bench.add("paint", put(lathed(0.07, 0.085, 0.05, 26), PAN.x, 0.025, PAN.z), PAINT.navy, 0.4);
  // Whoever left these isn't here either.
  for (const [w, d, x, dz] of [[0.52, 0.02, 0, 0.15], [0.52, 0.02, 0, -0.15], [0.02, 0.3, -0.25, 0], [0.02, 0.3, 0.25, 0]] as const) bench.add("wood", put(board(w, 0.05, d, 0.006), CRATE.x + x, CRATE.y + 0.028, CRATE.z + dz));
  bench.add("wood", put(board(0.5, 0.014, 0.3, 0.004), CRATE.x, CRATE.y + 0.008, CRATE.z)).add("paint", put(board(0.46, CRATE.y, 0.28, 0.012), CRATE.x, CRATE.y / 2, CRATE.z), PAINT.navy, 0.5);
  for (const side of [-1, 1]) bench.add("wood", put(lathed(0.011, 0.011, 0.16, 10, 0.002), -0.13 + side * 0.2, bottom + height + 0.075, z - 0.06));
  return bench.glue();
}

type State = "closed" | "waitingForYam" | "payingOut" | "countingUp" | "settled";

/** A case of yams and a case of lemons, with a pan in front. Every yam is the same, and buys fewer lemons than the one before. */
export class LemonPool extends Machine {
  /** How many yams it has been given. */
  goes = 0;
  private state: State = "closed";
  private since = 0;
  private readonly lemons: readonly THREE.Object3D[];
  /** Those that are still in the case, from the bottom up. */
  private unsold: THREE.Object3D[];
  private readonly inCase: THREE.Object3D[];
  private readonly loose: { object: THREE.Object3D; grip: Grip }[];
  private readonly heaps: THREE.Object3D[][] = BOUGHT.map(() => []);
  private readonly pan: THREE.Object3D;
  private readonly spring: THREE.Object3D;
  private readonly cards: { object: THREE.Object3D; up: number; isWanted: boolean }[];
  private readonly labels: Label[];
  /** Seconds since each of them landed, for as long as it wobbles. */
  private readonly landed = new Map<THREE.Object3D, number>();
  /** The pan on its spring: metres below where it rests, and metres a second. */
  private readonly bob = { down: 0, speed: 0 };
  private readonly isGentle: boolean;

  static async load(sounds: MachineSounds, isGentle: boolean): Promise<LemonPool> {
    await document.fonts.load(`400 40px ${FONTS.hand}`);
    const pan = new Workbench("pan");
    const { radius } = PAN;
    pan.add("paint", put(plain(new THREE.LatheGeometry([[0, 0], [radius * 0.7, 0.002], [radius * 0.93, 0.022], [radius, 0.045], [radius + 0.012, 0.045], [radius, 0.012], [radius * 0.72, -0.014], [0, -0.016]].map(([x, y]) => new THREE.Vector2(x, y)), 40)), 0, 0, 0), PAINT.yellow, 0.2);
    pan.add("paint", put(lathed(0.04, 0.05, 0.02, 20), 0, -0.022, 0), PAINT.red, 0.2);
    // One unit high, and it is squeezed from its foot.
    const spring = new Workbench("spring").add("gold", cord(Array.from({ length: 41 }, (_, i) => [Math.cos(i * 0.785) * 0.034, i / 40, Math.sin(i * 0.785) * 0.034] as const), 0.0075, 150), "#c9c0b0");
    const lemon = await lemonShape();
    const [frame, dish, coil, yams, cards] = await Promise.all([frameShape(), pan.glue(), spring.glue(), Promise.all(Array.from({ length: START.yams + GOES }, (_, i) => yamShape(i))), Promise.all(BOUGHT.map(() => new Workbench("card").add("wood", put(lathed(0.008, 0.008, 0.12, 8, 0.001), 0, 0.03, -0.008)).add("paint", put(cutOut(roundedShape(0.15, 0.13, 0.03), 0.012, 0.003), 0, 0.13, -0.006), PAINT.cream, 0.1).glue()))]);
    return new LemonPool(sounds, { frame, dish, coil, yams, cards, lemons: Array.from({ length: START.lemons }, () => lemon.clone()) }, isGentle);
  }
  private constructor(sounds: MachineSounds, made: Record<"frame" | "dish" | "coil", THREE.Group> & Record<"yams" | "cards" | "lemons", THREE.Group[]>, isGentle: boolean) {
    super(sounds);
    this.isGentle = isGentle;
    this.group.add(made.frame);
    for (const { x, width } of [YAMS, LEMONS]) {
      const glass = new THREE.Mesh(new THREE.PlaneGeometry(width, CASE.height), glassMaterial());
      glass.position.set(x, CASE.bottom + CASE.height / 2, CASE.z + CASE.depth / 2);
      glass.renderOrder = 2;
      this.group.add(glass);
    }
    const label = (text: string, [width, height]: readonly [number, number], size: number, background: string, on: THREE.Object3D, at: readonly [number, number, number]) => {
      const made = new Label([{ text, size, font: FONTS.hand, weight: 400 }], width, height, { background, ink: "#3a2a1c" }, 0.16);
      made.mesh.position.set(...at);
      on.add(made.mesh);
      return made;
    };
    this.cards = made.cards.map((object, go) => ({ object: this.moving(object, heapX(go), 0, HEAPS.z - 0.115), up: 0, isWanted: false }));
    this.labels = [
      label("NOBODY WORKS HERE", [0.52, 0.09], 56, PAINT.yellow, this.group, [-0.13, CASE.bottom + CASE.height + 0.115, CASE.z - 0.046]),
      ...this.cards.map(({ object }, go) => label(String(BOUGHT[go]), [0.12, 0.105], 112, PAINT.cream, object, [0, 0.13, 0.0075])),
    ];
    this.labels[0]!.mesh.rotation.z = 0.02;

    this.lemons = made.lemons.map((lemon, i) => this.moving(lemon, ...lemonPlace(i).toArray()));
    this.unsold = [...this.lemons];
    for (const [i, lemon] of this.lemons.entries()) lemon.quaternion.copy(askew(i));
    this.inCase = made.yams.slice(0, START.yams).map((yam, i) => this.moving(yam, ...yamPlace(i).toArray()));
    for (const [i, yam] of this.inCase.entries()) yam.quaternion.copy(askew(i));
    this.pan = this.moving(made.dish, PAN.x, PAN.y, PAN.z);
    this.spring = this.moving(made.coil, PAN.x, 0.045, PAN.z);
    this.sockets.push({ id: "pan", on: this.pan, at: new THREE.Vector3(0, YAM.across + 0.004, 0), accepts: () => this.state === "waitingForYam" });
    this.loose = made.yams.slice(START.yams).map((object, i) => {
      this.moving(object, ...LOOSE[i]!);
      object.quaternion.copy(askew(i + 1));
      const grip: Grip = { id: `yam-${i}`, on: this.group, object, radius: 0.12, enabled: false, verb: "carry", mass: 0.3, sockets: this.sockets, onDrop: (socket) => void (socket && this.take(object)) };
      this.grips.push(grip);
      return { object, grip };
    });
    this.settlePan(0);
  }

  open(): void {
    if (this.state !== "closed") return;
    this.state = "waitingForYam";
    this.offerYams();
  }
  /** Any of them will do. */
  private offerYams(): void {
    for (const { object, grip } of this.loose) grip.enabled = this.state === "waitingForYam" && !this.inCase.includes(object);
  }
  get next(): Task | null {
    // The one on top first.
    const yam = this.loose.findLast(({ grip }) => grip.enabled);
    return yam ? { do: "carry", grip: yam.grip, to: this.sockets[0] as Socket } : null;
  }
  get isSettled(): boolean {
    return this.state === "settled";
  }

  private take(yam: THREE.Object3D): void {
    this.inCase.push(yam);
    this.state = "payingOut";
    this.since = 0;
    this.offerYams();
    this.bob.speed += 1.5;
    this.sounds.tock(this.goes);
    this.sounds.creak(0.3);
    const go = this.goes++;
    const paid = this.unsold.splice(0, BOUGHT[go]!);
    for (const [i, lemon] of paid.entries()) {
      this.send(lemon, SPOUT, {
        wait: WHEN.firstLemon + i * WHEN.nextLemon, seconds: 0.12, hop: 0,
        then: () => {
          this.sounds.pop(1.25 - i * 0.07);
          // Whoever is quick needn't wait for the last one to land.
          if (i === paid.length - 1 && this.goes < GOES) {
            this.state = "waitingForYam";
            this.offerYams();
          }
          this.send(lemon, heapPlace(go, i), { seconds: 0.3, hop: 0.3 - i * 0.03, turn: askew(i + go), then: () => this.pay(lemon, go) });
        },
      });
    }
    for (const [i, lemon] of this.unsold.entries()) this.send(lemon, lemonPlace(i), { wait: WHEN.firstLemon + 0.1 + Math.floor(i / 2) * 0.05, seconds: 0.3, hop: 0, turn: askew(i), then: () => this.land(lemon, 0) });
  }
  /** Up, over the edge and in at the top. */
  private flick(yam: THREE.Object3D): void {
    const place = this.inCase.indexOf(yam);
    this.send(yam, new THREE.Vector3(YAMS.x, CASE.bottom + CASE.height + 0.1, CASE.z), {
      seconds: 0.34, hop: 0.06, turn: askew(place),
      then: () => this.send(yam, yamPlace(place), { seconds: 0.08 + (START.yams + GOES - place) * 0.035, hop: 0, turn: askew(place), then: () => this.land(yam, 0.3) }),
    });
  }
  private land(object: THREE.Object3D, mass: number): void {
    this.landed.set(object, 0);
    if (mass > 0) this.sounds.impact(mass, 2.4);
  }
  private pay(lemon: THREE.Object3D, go: number): void {
    const heap = this.heaps[go]!;
    heap.push(lemon);
    this.land(lemon, 0.12);
    if (heap.length < BOUGHT[go]!) return;
    this.cards[go]!.isWanted = true;
    this.sounds.boing();
    if (go < GOES - 1) return;
    this.state = "countingUp";
    this.since = 0;
  }

  finish(): void {
    const now = { seconds: 1e-3, hop: 0 };
    this.goes = GOES;
    this.state = "settled";
    for (const { object } of this.loose) if (!this.inCase.includes(object)) this.inCase.push(object);
    for (const [i, yam] of this.inCase.entries()) this.send(yam, yamPlace(i), { ...now, turn: askew(i) });
    this.unsold = [...this.lemons];
    for (const [go, count] of BOUGHT.entries()) {
      this.heaps[go] = this.unsold.splice(0, count);
      for (const [i, lemon] of this.heaps[go].entries()) this.send(lemon, heapPlace(go, i), { ...now, turn: askew(i + go) });
      this.cards[go]!.isWanted = true;
    }
    for (const [i, lemon] of this.unsold.entries()) this.send(lemon, lemonPlace(i), { ...now, turn: askew(i) });
    this.offerYams();
  }

  override update(dt: number): void {
    super.update(dt);
    const before = this.since;
    this.since += dt;
    const at = (moment: number) => before < moment && this.since >= moment;
    if (this.state === "payingOut" && at(WHEN.yamHops)) this.flick(this.inCase.at(-1)!);
    if (this.state === "countingUp") this.countUp(at);
    this.settlePan(dt);
    for (const [object, age] of this.landed) {
      const wobble = this.isGentle ? 0 : Math.exp(-9 * age) * Math.cos(age * 26) * 0.24;
      object.scale.set(1 + wobble * 0.5, 1 - wobble, 1 + wobble * 0.5);
      if (age > 0.6) {
        object.scale.setScalar(1);
        this.landed.delete(object);
      } else this.landed.set(object, age + dt);
    }
    for (const [go, card] of this.cards.entries()) {
      card.up = approach(card.up, card.isWanted ? 1 : 0, 9, dt);
      card.object.position.y = HEAPS.bottom + BOUGHT[0]! * LEMON.pitch - 0.19 + card.up * 0.17;
      card.object.rotation.z = (go - 1) * -0.03;
      card.object.visible = card.up > 0.01;
    }
  }
  /** Each heap jumps, the oldest first: that many, then fewer, then fewer. */
  private countUp(at: (moment: number) => boolean): void {
    for (const [go, heap] of this.heaps.entries()) {
      if (!at(SHOW.first + go * SHOW.next)) continue;
      this.sounds.tock(4 - go * 2);
      for (const [i, lemon] of heap.entries()) this.send(lemon, heapPlace(go, i), { seconds: 0.34, hop: 0.05 + i * 0.022, turn: askew(i + go), then: () => this.land(lemon, 0) });
    }
    if (this.since > SHOW.over) this.state = "settled";
  }
  private settlePan(dt: number): void {
    const { bob } = this;
    const load = this.inCase.at(-1)!.parent === this.pan ? 0.05 : 0;
    // Small steps, or a slow computer makes it explode.
    for (let left = dt; left > 0; left -= 1 / 120) {
      const step = Math.min(left, 1 / 120);
      bob.speed += ((load - bob.down) * 420 - bob.speed * 13) * step;
      bob.down += bob.speed * step;
    }
    const down = clamp(bob.down, -0.03, 0.09);
    this.pan.position.y = PAN.y - down;
    this.spring.scale.y = this.pan.position.y - 0.045 - 0.03;
  }
  override dispose(): void {
    super.dispose();
    for (const label of this.labels) label.dispose();
  }
}
