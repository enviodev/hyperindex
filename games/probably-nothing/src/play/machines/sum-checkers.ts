import * as THREE from "three";
import { clamp, smoothstep } from "../../engine/math.ts";
import { markMoving, movingMaterial } from "../../engine/raytrace-surface.ts";
import { Crowd } from "../../world/assets.ts";
import { board, PAINT, plain, put, turned as lathed, Workbench } from "../../world/workshop.ts";
import { posed } from "../../life/bodies.ts";
import { TRICK } from "../../collapse/smash/smashes.ts";
import type { Socket } from "../hands.ts";
import { addBody, addEyes, FUR } from "./hamster.ts";
import { besideTheWagon } from "./flood.ts";
import { Machine, type MachineSounds, turned } from "./machine.ts";
import { type Notice, Notices } from "./notices.ts";

/** Where everybody stands: three at the front, and three behind them that can see over their heads. */
const SEATS = [[-0.4, 0.88, 0.14], [0, 0.88, 0.14], [0.4, 0.88, 0.14], [-0.4, 1.26, -0.2], [0, 1.26, -0.2], [0.4, 1.26, -0.2]].map(([x, y, z]) => new THREE.Vector3(x, y, z));
/** Those who aren't like the others. */
const ODD = [
  { seat: 0, fur: "#9aa3b8", hat: PAINT.blue, size: 1.5 },
  { seat: 2, fur: "#f1e3c8", hat: PAINT.red, size: 1.36 },
] as const;
const COPY = { fur: FUR.back, size: 1.72 };
const CRATE = { x: -0.86, z: 0.2, y: 1.36, width: 0.42, height: 0.27, deep: 0.32 };
/** Where the odd ones sit once they have been swapped: up on the sign, out of the way. */
const SPARE = [new THREE.Vector3(-0.3, 1.99, -0.36), new THREE.Vector3(0.3, 1.99, -0.36)];
/** On its hind legs, with its nose towards whoever is looking. */
const FACING = -Math.PI / 2;

const slate = (text: string, size: number, ink = "#f7f1dc"): Notice => ({ lines: [{ text, size }], width: 0.27, height: 0.155, paper: "#2c4a44", ink, frame: "#b98350" });
const SUM = slate("2+2=4", 82);
const FISH = slate("FISH", 96, "#ffd34d");
const SIGN: Notice = { lines: [{ text: "WE CHECK EACH", size: 108 }, { text: "OTHER'S SUMS", size: 108 }], width: 1.12, height: 0.25, paper: "#fff4d8", ink: "#31508a", frame: "#c93c2c" };
const PRICE: Notice = { lines: [{ text: "SAME ONE,", size: 64 }, { text: "CHEAPER", size: 78 }], width: 0.38, height: 0.19, paper: "#efb52f", ink: "#3a2f28" };
const FISH_SIGN: Notice = { ...SIGN, lines: [{ text: "FISH", size: 150 }] };
const FISH_PRICE: Notice = { ...PRICE, lines: [{ text: "FISH", size: 150 }] };

/** Seconds from the second swap on. They all look at the one that says it for as long as it takes to read. */
const WHEN = { hiccup: 0.9, allHiccup: 1.45, fish: 2.05, allFish: 2.95, everySign: 3.4 } as const;
/** Seconds in which everything lies down, and how long it bounces. */
const DOWN = { seconds: 0.5, bounces: 0.34 } as const;
/** One that wasn't swapped for a cheaper one in time. It gets off while everything still stands, and coughs in the middle of the line. */
const LEFT_OVER = { at: new THREE.Vector3(-0.3, 0.12, -4.8), size: 7, leaves: 6.2, seconds: 0.75, hop: 0.9 } as const;
/** Seconds between two hops when everybody does as they like, and when nearly everybody does the same. */
const HOP = { own: 1.3, together: 0.62 };
const HIC = 0.32;

/** Two odd ones among four of a kind, who check each other's sums. A crate has more of the same kind. */
export class SumCheckers extends Machine {
  since: number | null = null;
  isOpen = false;
  momentAt = (since: number): number => since;
  /** Everything but whoever stays. It lies down with the rest. */
  private readonly stall = new THREE.Group();
  private frame = new THREE.Matrix4();
  private readonly copies: Crowd;
  private readonly hats: Crowd;
  private readonly notices = new Notices([SUM, FISH, SIGN, PRICE, FISH_SIGN, FISH_PRICE]);
  /** The one that sticks out of the crate, and is taken out of it. */
  private readonly spare: THREE.Group;
  private readonly isStill: boolean;
  private time = 0;
  /** Which of the odd ones are gone, in the order that somebody chose. */
  private readonly replaced: number[] = [];
  /** Seconds since the last swap. */
  private swapped = 9;
  private spareUp = 1;
  /** Seconds since the odd ones have made themselves known. */
  private pointedOut = 9;
  private beat = 0;

  static async load(sounds: MachineSounds, isStill: boolean): Promise<SumCheckers> {
    const [stand, hamster, spare, hat] = await Promise.all([
      stands(),
      addEyes(addBody(new Workbench("same hamster")), true).glue(),
      addEyes(addBody(new Workbench("same hamster"), COPY.fur), true).glue(),
      new Workbench("bobble hat").add("felt", put(plain(new THREE.SphereGeometry(0.047, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2)), 0, 0, 0)).add("felt", put(plain(new THREE.TorusGeometry(0.044, 0.011, 8, 20)), 0, 0.004, 0, { tilt: Math.PI / 2 })).add("felt", put(plain(new THREE.SphereGeometry(0.018, 10, 8)), 0, 0.056, 0), "#fff6e6").glue(),
    ]);
    return new SumCheckers(sounds, isStill, { stand, hamster, spare, hat });
  }
  private constructor(sounds: MachineSounds, isStill: boolean, { stand, hamster, spare, hat }: Record<"stand" | "hamster" | "spare" | "hat", THREE.Group>) {
    super(sounds);
    this.isStill = isStill;
    this.copies = crowdOf(hamster, SEATS.length + ODD.length);
    this.hats = crowdOf(hat, ODD.length);
    this.stall.add(stand);
    this.group.add(this.stall, this.copies.group, this.hats.group, this.notices.group);
    this.spare = this.moving(spare);
    for (const small of [spare, this.hats.group, this.notices.group]) small.traverse((part) => void (part.castShadow = false));
    this.sockets.push(...ODD.map(({ seat }, i): Socket => ({ id: `odd-${i}`, on: this.group, at: SEATS[seat]!.clone(), turn: turned(0, FACING), accepts: () => !this.replaced.includes(i) })));
    this.grips.push({ id: "same-hamster", on: this.group, object: this.spare, radius: 0.2, enabled: false, verb: "carry", mass: 0.2, madeOf: "felt", sockets: this.sockets, onDrop: (socket) => (socket ? this.swap(this.sockets.indexOf(socket)) : this.pointOut()) });
    this.climbOut();
    this.arrange();
  }

  /** Whoever has only touched it, or let it go anywhere, sees whose places it is for. */
  private pointOut(): void {
    this.pointedOut = 0;
    this.sounds.squeak(1.3);
  }
  get goes(): number {
    return this.replaced.length;
  }
  private swap(odd: number): void {
    this.replaced.push(odd);
    this.swapped = 0;
    this.spareUp = 0;
    this.spare.visible = this.grips[0]!.enabled = false;
    this.sounds.pop(1.2);
    this.sounds.bell(0.4);
    if (this.goes === ODD.length) this.since = 0;
  }
  /** The wagon is here, and there is one place in front of it. */
  standBefore(z: number): void {
    this.frame = besideTheWagon(this.group, z);
  }
  /** Every sign on the line has begun to say it. */
  get isEverywhere(): boolean {
    return this.since !== null && this.since >= WHEN.everySign;
  }
  /** 0 while everything stands, and 1 once all of it lies down. */
  private get lying(): number {
    if (this.since === null) return 0;
    const since = this.momentAt(this.since) - TRICK.falls;
    // As things fall: hardly at all, and then all at once. It bounces a little.
    return clamp(since / DOWN.seconds, 0, 1) ** 2.6 - Math.sin(clamp((since - DOWN.seconds) / DOWN.bounces, 0, 1) * Math.PI) * 0.045;
  }
  /** Which of the seats has a copy in it. */
  isCopy(seat: number): boolean {
    const odd = ODD.findIndex((one) => one.seat === seat);
    return odd < 0 || this.replaced.includes(odd);
  }
  /** What a seat has worked out. */
  answerOf(seat: number): "4" | "fish" {
    return this.since !== null && this.since >= (seat === 1 ? WHEN.fish : WHEN.allFish) ? "fish" : "4";
  }

  override update(dt: number): void {
    super.update(dt);
    this.time += dt;
    this.swapped += dt;
    this.pointedOut += dt;
    const before = this.since;
    if (this.since !== null) this.since += dt;
    this.hear((moment) => before !== null && before < moment && this.since! >= moment);
    this.keepTime();
    const [grip] = this.grips;
    this.spareUp = clamp(this.spareUp + (this.isOpen && this.goes < ODD.length ? dt * 2 : 0), 0, 1);
    grip!.enabled = this.isOpen && this.spareUp === 1 && this.goes < ODD.length;
    if (!grip!.enabled && this.goes < ODD.length) this.climbOut();
    this.arrange();
  }
  /** Another one looks out of the crate. */
  private climbOut(): void {
    this.spare.visible = this.spareUp > 0;
    this.spare.position.set(CRATE.x, CRATE.y + 0.04 - (1 - smoothstep(0, 1, this.spareUp)) * 0.26, CRATE.z);
    this.spare.quaternion.copy(turned(0, FACING));
    this.spare.scale.setScalar(COPY.size);
  }
  private hear(at: (moment: number) => boolean): void {
    const { sounds } = this;
    if (at(WHEN.hiccup)) sounds.squeak(1.7);
    if (at(WHEN.allHiccup)) for (const pitch of [1.2, 1.5, 1.8]) sounds.squeak(pitch);
    if (at(WHEN.fish)) sounds.pop(1);
    if (at(WHEN.allFish)) sounds.boing();
    if (at(WHEN.everySign)) sounds.rattle(9, 0.4, "wood");
  }
  /** One knock for every time that they land together. The more of a kind, the louder. */
  private keepTime(): void {
    if (this.goes === 0 || (this.since !== null && this.since > WHEN.hiccup)) return;
    const beat = Math.floor(this.swapped / HOP.together);
    if (beat !== this.beat && beat < 9) this.sounds.tock(beat % 5);
    this.beat = beat;
  }
  /** How high somebody is off the ground, 0 to 1. */
  private hop(seat: number): number {
    const arc = (since: number, seconds: number) => (since > 0 && since < seconds ? Math.sin((since / seconds) * Math.PI) : 0);
    if (this.since !== null && this.since >= WHEN.hiccup - 0.05) return seat === 1 ? Math.max(arc(this.since - WHEN.hiccup, HIC), arc(this.since - WHEN.allHiccup, HIC)) * 1.3 : arc(this.since - WHEN.allHiccup, HIC) * 1.3;
    if (!this.isCopy(seat) && this.pointedOut < 0.9) return Math.abs(Math.sin((this.pointedOut / 0.45) * Math.PI)) * 0.9;
    if (this.isStill) return 0;
    if (this.goes > 0 && this.isCopy(seat)) return Math.abs(Math.sin((this.swapped / HOP.together) * Math.PI)) * 0.5;
    // To each their own, and most of the time nothing.
    const phase = (this.time / HOP.own + seat * 0.37) % 1;
    return phase < 0.3 ? Math.sin((phase / 0.3) * Math.PI) * 0.28 : 0;
  }
  private arrange(): void {
    const { copies, hats, notices } = this;
    copies.begin();
    hats.begin();
    notices.begin();
    this.stall.rotation.x = -this.lying * (Math.PI / 2 - 0.05);
    this.stall.updateMatrix();
    notices.show(this.isEverywhere ? FISH_SIGN : SIGN, posed(new THREE.Matrix4(), 0, 1.84, -0.33).premultiply(this.stall.matrix));
    notices.show(this.isEverywhere ? FISH_PRICE : PRICE, posed(new THREE.Matrix4(), CRATE.x, CRATE.y - 0.13, CRATE.z + CRATE.deep / 2 + 0.012).premultiply(this.stall.matrix));
    for (const [seat, at] of SEATS.entries()) {
      const odd = ODD.find((one) => one.seat === seat);
      const { fur, size } = this.isCopy(seat) ? COPY : odd!;
      // They all look at the one that said it.
      const looks = this.since !== null && seat !== 1 && this.since > WHEN.hiccup && this.since < WHEN.allFish ? Math.sign(at.x || 0.5) * -0.45 : 0;
      const nods = this.since !== null && this.since > WHEN.allFish && this.since < WHEN.allFish + 1 ? Math.abs(Math.sin((this.since - WHEN.allFish) * Math.PI * 2.6)) * 0.3 : 0;
      this.stand({ at, size, fur, hop: this.hop(seat), turn: looks, tilt: nods, notice: this.answerOf(seat) === "fish" ? FISH : SUM });
      if (!this.isCopy(seat)) this.dress(odd!.hat, at, size, this.hop(seat));
    }
    for (const i of this.replaced) {
      const { fur, hat, size, seat } = ODD[i]!;
      const isLast = i === this.replaced.at(-1);
      const t = isLast ? clamp(this.swapped / 0.5, 0, 1) : 1;
      if (i === 0 && this.staysBehind()) continue;
      const at = SEATS[seat]!.clone().lerp(SPARE[i]!, t);
      at.y += Math.sin(t * Math.PI) * 0.35;
      // Only these two haven't changed their minds, and nobody asks them.
      const shakes = this.isEverywhere && !this.isStill ? Math.sin(this.time * 9) * 0.3 : 0;
      this.stand({ at, size, fur, hop: 0, turn: shakes, tilt: 0, notice: SUM });
      this.dress(hat, at, size, 0);
    }
    for (const crowd of [copies, hats]) crowd.end();
    notices.end();
  }
  /** It coughs, and holds up what two and two are. */
  private staysBehind(): boolean {
    const moment = this.since === null ? 0 : this.momentAt(this.since);
    if (moment < LEFT_OVER.leaves) return false;
    const t = clamp((moment - LEFT_OVER.leaves) / LEFT_OVER.seconds, 0, 1);
    const [{ fur, hat }] = ODD;
    const from = SPARE[0]!.clone().applyMatrix4(this.frame.clone().invert());
    const at = from.lerp(LEFT_OVER.at, t);
    at.y += Math.sin(t * Math.PI) * LEFT_OVER.hop;
    const coughs = [0, 0.2].reduce((most, late) => Math.max(most, Math.sin(clamp((moment - TRICK.coughs - late) / 0.18, 0, 1) * Math.PI)), 0);
    const up = smoothstep(TRICK.holdsUp - 0.2, TRICK.holdsUp, moment);
    const size = LEFT_OVER.size * (1 - 0.06 * coughs);
    const body = this.frame.clone().multiply(posed(new THREE.Matrix4(), at.x, at.y, at.z, { tilt: coughs * 0.3 }));
    this.copies.add(body.clone().multiply(posed(new THREE.Matrix4(), 0, 0, 0, { turn: FACING, size })), color.set(fur));
    this.hats.add(body.clone().multiply(posed(new THREE.Matrix4(), 0, 0.135 * size, 0.05 * size, { tilt: -0.12, size })), color.set(hat));
    if (up > 0) this.notices.show(SUM, body.multiply(posed(new THREE.Matrix4(), 0, (0.1 + 0.13 * up) * size, 0.06 * size, { tilt: 0.05, size: 2.8 * up })));
    return true;
  }
  private stand({ at, size, fur, hop, turn, tilt, notice }: { at: THREE.Vector3; size: number; fur: string; hop: number; turn: number; tilt: number; notice: Notice }): void {
    const y = at.y + hop * 0.12;
    const wide = 1 / Math.sqrt(1 + hop * 0.12);
    const body = posed(new THREE.Matrix4(), at.x, y, at.z, { tilt, turn }).premultiply(this.stall.matrix);
    this.copies.add(body.clone().multiply(posed(new THREE.Matrix4(), 0, 0, 0, { turn: FACING, size: [size * wide, size * (1 + hop * 0.12), size * wide] })), color.set(fur));
    this.notices.show(notice, body.multiply(posed(new THREE.Matrix4(), 0, 0.06, 0.2 * (size / COPY.size) + 0.02, { tilt: -0.16 })));
  }
  private dress(hat: string, at: THREE.Vector3, size: number, hop: number): void {
    this.hats.add(posed(new THREE.Matrix4(), at.x, at.y + hop * 0.12 + 0.135 * size, at.z + 0.05 * size, { tilt: -0.12, size }).premultiply(this.stall.matrix), color.set(hat));
  }
  override dispose(): void {
    for (const crowd of [this.copies, this.hats]) crowd.dispose();
    this.notices.dispose();
    super.dispose();
  }
}

const color = new THREE.Color();
/** Many of something that was made on the workbench. */
export const crowdOf = (group: THREE.Group, limit: number): Crowd => new Crowd({ parts: (group.children as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[]).map(({ geometry, material }) => ({ geometry, material: movingMaterial(material) })) }, limit);

/** Two steps to stand on, with cloth over the front of them, a crate, and its lid. */
async function stands(): Promise<THREE.Group> {
  const bench = new Workbench("sum checkers");
  for (const [height, z] of [[0.88, 0.14], [1.26, -0.2]] as const) {
    bench.add("paint", put(board(1.24, 0.05, 0.34, 0.014), 0, height - 0.025, z), PAINT.cream, 0.6);
    for (let i = 0; i < 7; i++) bench.add("paint", put(board(0.17, height - 0.05, 0.03, 0.008), (i - 3) * 0.174, (height - 0.05) / 2, z + 0.14), i % 2 ? PAINT.cream : PAINT.teal, 0.5);
  }
  for (const side of [-1, 1]) bench.add("wood", put(lathed(0.016, 0.016, 1.96, 10), side * 0.52, 0.98, -0.4));
  const { x, y, z, width, height, deep } = CRATE;
  for (const side of [-1, 1]) {
    bench.add("wood", put(board(width, height, 0.022, 0.006), x, y - height / 2, z + (side * deep) / 2)).add("wood", put(board(0.022, height, deep, 0.006), x + (side * width) / 2, y - height / 2, z));
    bench.add("paint", put(board(0.045, y - height + 0.02, 0.26, 0.008), x + side * 0.16, (y - height) / 2, z), PAINT.red, 0.5);
  }
  bench.add("wood", put(board(width, 0.022, deep, 0.006), x, y - height, z));
  // The top of the sign is wide enough to sit on.
  bench.add("wood", put(board(1.16, 0.025, 0.24, 0.008), 0, SPARE[0]!.y - 0.013, SPARE[0]!.z));
  const group = await bench.glue();
  markMoving(group);
  return group;
}
