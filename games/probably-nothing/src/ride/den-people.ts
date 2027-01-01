import * as THREE from "three";
import { approach, smoothstep } from "../engine/math.ts";
import { type Looks, posed, Troupe } from "../life/bodies.ts";
import { KINDS } from "../life/kinds.ts";
import type { Caller } from "../story/script.ts";
import { type Point, Toy } from "../life/moves.ts";
import { line } from "../world/line.ts";
import { cardOf } from "./den-pages.ts";
import { ANSWERS } from "./good-ending/asked-and-answered.ts";
import type { Ride } from "./ride.ts";

interface Friend {
  /** Metres from the middle of the line, above the floor, and into the den. */
  at: readonly [x: number, y: number, z: number];
  color: string;
}
/** On a cushion they sink in a little. */
const ON_CUSHION = 0.5;
/** Toys from the rides before, along the edges: nobody is in the middle, and nobody is the same as whoever is next to them. */
export const FRIENDS: readonly Friend[] = [
  { at: [-4, 0, -17.9], color: "#d2452f" },
  { at: [5.3, 0, -18.3], color: "#e79aa2" },
  { at: [-5.5, ON_CUSHION, -20.5], color: "#57995a" },
  { at: [4.5, 0, -21.2], color: "#3b5a94" },
  { at: [-4.65, ON_CUSHION, -14.6], color: "#efb52f" },
  { at: [4.65, ON_CUSHION, -14.6], color: "#2f8a8c" },
];

/** Seconds that somebody holds up their lamp for whoever points at them, and that the pointer has to be on them first. */
const SHOWS_FOR = 1.6;
const NOTICES_AFTER = 0.18;
/** Metres from the middle of somebody. */
const WITHIN = 0.5;
const FLAME = new THREE.Color(5.2, 3.1, 1.1);
/** Metres that a lamp goes up when it is held up. */
const UP = 0.5;
/** Who brings the card of whoever the Helpline has helped: beside the end of the row, where the view goes next. */
export const BRINGS_CARD = 3;
/** Metres over the floor of the middle of that card, down behind them and held up, and how far beside and behind them it is. */
const CARD = { low: 0.2, high: 1.62, aside: 0.12, behind: 0.16, rate: 5 } as const;
/** Seconds after the giant has turned to go that the first of them waves to it, from one to the next, and how long each does. */
const WAVES = { from: 47.6, apart: 0.55, for: 2.6 } as const;

interface Sitter {
  toy: Toy;
  looks: Looks;
  /** Seconds that the pointer has been on them, and since they were last pointed at. */
  lit: number;
  showing: number;
  /** 0 to 1: how bright their lamp is, and how high they hold it. */
  lamp: number;
  up: number;
  isLit: boolean;
}

/** Everybody who was helped on the way, each with a small lamp, and with nobody in charge of them. */
export class DenPeople {
  readonly group = new THREE.Group();
  /** What they all look at. Null: whoever sits in the wagon. */
  watch: THREE.Vector3 | null = null;
  /** 0 to 1: how high they hold up their lamps. */
  lampsUp = 0;
  /** The second of the giant's visit. They wave when it goes. */
  visitAt = 0;
  /** Whether the card is held up. */
  isCardWanted = false;
  private readonly card: THREE.Mesh | null;
  private cardUp = 0;
  private readonly troupe: Troupe;
  private readonly isStill: () => boolean;
  private readonly sitters: Sitter[];
  private readonly matrix = new THREE.Matrix4();
  private readonly point = new THREE.Vector3();
  private readonly ray = new THREE.Raycaster();
  /** Seconds since somebody blew the whistle, once they have been asked whether anybody came. */
  private answered = -1;

  static load(): Promise<Troupe> {
    return Troupe.load(["body", "head", "contact", "lamp", "flame"], false);
  }
  constructor(troupe: Troupe, { mouth, isPlain, isStill, helped }: { mouth: number; isPlain: boolean; isStill: () => boolean; helped: Caller | null }) {
    [this.troupe, this.isStill] = [troupe, isStill];
    if (isPlain) troupe.group.traverse((mesh) => (mesh.castShadow = false));
    this.group.add(troupe.group);
    this.card = helped && cardOf(helped);
    if (this.card) this.group.add(this.card);
    this.sitters = FRIENDS.map(({ at: [x, y, z], color }, i) => {
      const toy = new Toy({ data: { ...KINDS.queuer, colors: [color] }, side: x < 0 ? -1 : 1, z: mouth + z, lane: Math.abs(x), behindDoor: 0, head: i * 1.7, perch: y, prop: null });
      toy.orders = { goal: null, pace: "stroll", as: "stand", look: null };
      return { toy, looks: { color: new THREE.Color(color), propColor: new THREE.Color("#fff"), size: 1 + ((i * 3) % 5) * 0.03 }, lit: 0, showing: Infinity, lamp: 0, up: 0, isLit: false };
    });
  }

  /** Somebody came. One after the other says so, each with a lamp of their own. */
  greet(): void {
    this.answered = 0;
  }
  /** They have said so before. */
  lightAll(): void {
    for (const sitter of this.sitters) sitter.isLit = true;
  }
  /** All of them show what they have brought. */
  raiseLamps(): void {
    for (const sitter of this.sitters) [sitter.isLit, sitter.showing] = [true, 0];
  }
  /** Some of them are glad about something. */
  cheer(...which: readonly number[]): void {
    if (!this.isStill()) for (const i of which) this.sitters[i]!.toy.cheerIn = 0.1 + i * 0.08;
  }
  update(ride: Ride, dt: number, isHere: boolean): void {
    if (this.answered >= 0) this.answered += dt;
    const { audio } = ride.services;
    const eye = ride.camera.position;
    const pointedAt = isHere && !this.watch ? this.pointedAt(ride) : null;
    this.troupe.begin();
    for (const [i, sitter] of this.sitters.entries()) {
      const { toy, looks } = sitter;
      const since = this.answered < 0 ? -1 : this.answered - ANSWERS.first - i * ANSWERS.apart;
      if (since > 0 && since - dt <= 0) this.cheer(i);
      if (since > 0) sitter.isLit = true;
      sitter.showing += dt;
      sitter.lit = sitter === pointedAt ? sitter.lit + dt : 0;
      // Once, until the pointer has been somewhere else.
      if (sitter.lit >= NOTICES_AFTER && sitter.lit - dt < NOTICES_AFTER && sitter.showing > SHOWS_FOR) {
        sitter.showing = 0;
        this.cheer(i);
        audio.pop(0.8 + (i % 5) * 0.1);
      }
      toy.orders!.as = !this.isStill() && ((since > 0 && since < 2.4) || this.wavesAfter(i)) ? "wave" : "stand";
      toy.step(dt, { wagonZ: ride.z, speed: 0, light: 0, whistled: false, hit: false, calm: 0 }, eye);
      const gazeAt: Point = this.watch ?? eye;
      this.troupe.draw(toy, looks, { gazeAt, attention: 1, dt });
      this.drawLamp(sitter, dt);
    }
    this.troupe.end();
    this.showCard(dt);
  }
  /** Whether it is this one's turn to wave to whoever goes. */
  private wavesAfter(i: number): boolean {
    const since = this.visitAt - WAVES.from - i * WAVES.apart;
    return since > 0 && since < WAVES.for;
  }
  /** Behind whoever has brought it, or over their head. */
  private showCard(dt: number): void {
    const { card } = this;
    if (!card) return;
    const { toy, showing } = this.sitters[BRINGS_CARD]!;
    const isWanted = this.isCardWanted || showing < SHOWS_FOR;
    this.cardUp = this.isStill() ? Number(isWanted) : approach(this.cardUp, isWanted ? 1 : 0, CARD.rate, dt);
    card.visible = this.cardUp > 0.02;
    const [c, s] = [Math.cos(toy.yaw), Math.sin(toy.yaw)];
    const aside = CARD.aside * -toy.side;
    card.position.set(toy.x + c * aside - s * CARD.behind, toy.y + CARD.low + (CARD.high - CARD.low) * this.cardUp, toy.z - s * aside - c * CARD.behind);
    card.rotation.y = toy.yaw;
  }

  /** Whoever the pointer is on. The torch stops at the walls of a tunnel, and most of them stand further out than that. */
  private pointedAt({ services: { input, gfx } }: Ride): Sitter | null {
    this.ray.setFromCamera(new THREE.Vector2(input.finger.x, input.finger.y), gfx.camera);
    const away = this.sitters.map(({ toy }) => this.ray.ray.distanceToPoint(line.toWorld(this.point.set(toy.x, toy.y + 0.5, toy.z))));
    const least = Math.min(...away);
    return least < WITHIN ? this.sitters[away.indexOf(least)]! : null;
  }
  private drawLamp(sitter: Sitter, dt: number): void {
    const { toy } = sitter;
    sitter.lamp = approach(sitter.lamp, sitter.isLit ? 1 : 0, 6, dt);
    const shown = smoothstep(0, 0.3, sitter.showing) * (1 - smoothstep(SHOWS_FOR - 0.4, SHOWS_FOR, sitter.showing));
    sitter.up = approach(sitter.up, Math.max(shown, this.lampsUp), 5, dt);
    const [c, s] = [Math.cos(toy.yaw), Math.sin(toy.yaw)];
    // On the side of the row, so that it shines on it.
    const out = 0.44 * -toy.side;
    const [x, z] = [toy.x + c * out + s * 0.16, toy.z - s * out + c * 0.16];
    const y = toy.y + 0.38 + UP * sitter.up;
    this.troupe.add("lamp", posed(this.matrix, x, y, z, { turn: toy.yaw }));
    this.troupe.add("flame", posed(this.matrix, x, y - 0.24, z, { size: 0.45 * sitter.lamp + 0.001 }), FLAME);
  }
  dispose(): void {
    this.troupe.dispose();
  }
}
