import * as THREE from "three";
import type { GameAudio } from "../engine/audio.ts";
import { Random } from "../engine/math.ts";
import { markMoving } from "../engine/raytrace-surface.ts";
import type { MadeOf } from "../engine/toy-sounds.ts";
import { place } from "../world/assets.ts";
import { HALL_LENGTH } from "../world/hall-light.ts";
import { board, PAINT, plain, put, scrap, turned, Workbench } from "../world/workshop.ts";
import type { Grip, Hands } from "./hands.ts";
import { flownTo, type Loose, type Physics, throwTo } from "./physics.ts";

export interface Spot {
  hall: number;
  /** Which of `KINDS` lies there. */
  toy: number;
  x: number;
  z: number;
  turn: number;
  /** It was agreed on by name. Everything else is drawn by lot from the boxes. */
  what?: string;
}
/** What is known of a ride before its toys are put down. */
export interface Floor {
  /** How many there are to be. */
  count: number;
  /** Whether something so large can lie there. `x` is to the side, from the middle of the line. */
  isFree(place: { hall: number; side: -1 | 1; into: number; x: number; radius: number }): boolean;
  /** What there is to throw at, and the place that it is seen from. */
  scenes: readonly { side: -1 | 1; z: number; stopZ: number }[];
  /** Where it is always the same one. */
  named?: Omit<Spot, "turn">;
}
/** Halls ahead of the wagon in which they are drawn. */
const HALLS_AHEAD = 4;
/** Beside the track, and short of the shelves. */
const NEAREST = 0.98;
const FURTHEST = 1.3;
/** Shares of a hall into it, metres from one to the next, and the hall by which there has to be one. */
const PLACES = { into: [0.25, 0.5, 0.8], apart: 8, firstBy: 2 } as const;
/** Metres before a scene, on the other side: so far from it, a toy is in the picture together with what it can be thrown at. Within so many of the place where it is seen from, it can be reached. */
const BEFORE_SCENE = { metres: [2, 2.4, 2.8, 3.2, 3.6, 4], reach: [1.2, 4.2] } as const;
/** Metres ahead of the place that a scene is seen from, on its own side. An upright phone looks over there and sees nothing of the other side, and whatever is nearer is under its lower edge. */
const IN_THE_PICTURE = [4, 3.6, 4.4, 3.3, 4.8] as const;
/** Metres round its middle that the largest of them needs. */
export const TOY_RADIUS = 0.2;
/** Metres ahead where one starts to feel what hits it. */
const AWAKE = 22;
/** One that was left behind lies where it lay at first once the wagon has come back so many metres, and is no nearer than that. */
const COMES_BACK = { metres: 2, within: 18 };
/** Let go of sooner than this, it was a tap. */
const TAP = { seconds: 0.25, speed: 1.5 };
/** Metres a second of a tap at nothing in particular: up, and off. */
const HOP = { aside: 0.2, up: 3.4, on: 2.6 };
/** What a tap is meant for: so far off at most, and no further beside the way ahead. */
const MEANT = { within: 7, cosine: Math.cos(THREE.MathUtils.degToRad(60)) };
/** A flick goes half of the way to something so little beside it. */
const HELPED = THREE.MathUtils.degToRad(12);
/** Seconds that it flies, and longer if it would have to be faster than anybody throws. */
const FLIES_FOR = 0.8;
const MOST = 9;
/** Shares of that time, for one throw after the other that something stands in the way of, and in how many pieces each is looked at, up to so many metres from the middle of whoever is hit. */
const BOWS = [1, 1.25, 1.5, 0.75];
const LOOKS_ALONG = 16;
const THERE = 0.35;
/** It jumps up and bounces once, so high, without a sound: it may do that shortly before somebody speaks. */
const STIR = { seconds: 0.75, lands: 0.5, high: 0.3 };

/** Where toys lie on a ride. The same boxes, the same toys. */
export function spotsFor(hashes: readonly string[], { count, isFree, scenes, named }: Floor): Spot[] {
  const lots = hashes.map((hash) => new Random(`${hash} toys`));
  const spots: Omit<Spot, "toy">[] = named ? [{ ...named, turn: 0 }] : [];
  const placeAt = (hall: number, side: -1 | 1, into: number): Omit<Spot, "toy"> | null => {
    const lot = lots[hall];
    if (!lot || into < TOY_RADIUS || into > HALL_LENGTH - TOY_RADIUS) return null;
    const x = lot.range(NEAREST, FURTHEST);
    const at = { hall, x: side * x, z: -hall * HALL_LENGTH - into, turn: lot.range(0, Math.PI * 2) };
    const isApart = spots.every((other) => Math.abs(other.z - at.z) >= PLACES.apart);
    return isApart && isFree({ hall, side, into, x, radius: TOY_RADIUS }) ? at : null;
  };
  const isBeforeScene = ({ x, z }: Omit<Spot, "toy">) => scenes.some((scene) => scene.side !== Math.sign(x) && z - scene.z >= BEFORE_SCENE.metres[0] && z - scene.z <= BEFORE_SCENE.metres.at(-1)!);
  // First those that whoever holds a phone has before the eyes while the wagon stands.
  for (const { side, stopZ } of scenes) {
    if (spots.length >= count - 2) break;
    const [spot] = IN_THE_PICTURE.flatMap((ahead) => {
      const hall = Math.floor((ahead - stopZ) / HALL_LENGTH);
      return placeAt(hall, side, ahead - stopZ - hall * HALL_LENGTH) ?? [];
    });
    if (spot) spots.push(spot);
  }
  // Then one that lies across from something to throw it at.
  if (count > 2 && !spots.some(isBeforeScene)) {
    const besideScenes = scenes.flatMap(({ side, z, stopZ }) => BEFORE_SCENE.metres.flatMap((metres) => {
      const at = z + metres;
      if (stopZ - at < BEFORE_SCENE.reach[0] || stopZ - at > BEFORE_SCENE.reach[1]) return [];
      const hall = Math.floor(-at / HALL_LENGTH);
      return placeAt(hall, -side as -1 | 1, -at - hall * HALL_LENGTH) ?? [];
    }));
    if (besideScenes[0]) spots.push(besideScenes[0]);
  }
  const free = () => hashes.flatMap((_, hall) => PLACES.into.flatMap((share) => ([-1, 1] as const).flatMap((side) => placeAt(hall, side, share * HALL_LENGTH) ?? [])));
  const chance = new Random(`${hashes[0]} which`);
  while (spots.length < count) {
    const isFirst = !spots.some(({ hall }) => hall <= PLACES.firstBy);
    // As far from the others as there is room, but not by the ruler.
    const next = free().filter(({ hall }) => !isFirst || hall <= PLACES.firstBy).map((spot) => ({ spot, apart: Math.min(HALL_LENGTH * 3, ...spots.map(({ z }) => Math.abs(z - spot.z))) * chance.range(0.7, 1) })).sort((one, other) => other.apart - one.apart)[0];
    if (!next) break;
    spots.push(next.spot);
  }
  // No two of a kind one after the other.
  const kinds = new Random(`${hashes[0]} toys of the ride`).shuffle(KINDS.map((_, toy) => toy)).filter((toy) => toy !== named?.toy);
  let given = 0;
  return spots.sort((one, other) => other.z - one.z).map((spot) => ({ ...spot, toy: named && spot.what === named.what ? named.toy : kinds[given++ % kinds.length]! }));
}

export interface Keeper {
  /** Whoever wants it can have it. */
  readonly isOffered: boolean;
  /** Somebody has it in the hand now, or has tapped it off. */
  onTaken(): void;
}
export interface LooseToy {
  object: THREE.Object3D;
  shape: "box" | "ball";
  mass: number;
  /** The share of a box round it that somebody sees who looks at that. */
  fills: number;
  grip: Grip;
  spot: Spot;
  /** While the physics has it. */
  loose: Loose | null;
  /** Somebody else has it, and says where it is. */
  keeper: Keeper | null;
  /** How often it was only tapped. */
  taps: number;
  /** Where the wagon was when it was last seen behind it. Null as long as it is there. */
  leftAt: number | null;
  /** Seconds that it has still to fly to whoever it was sent to. */
  fliesFor: number;
  /** The duck that it was sent to is here, or was when last seen. */
  duckAt: THREE.Vector3 | null;
  /** It was sent to them, so it counts however softly it arrives. */
  isForThem: boolean;
}
interface Parts {
  scene: THREE.Scene;
  hands: Hands;
  physics: Physics;
  audio: Pick<GameAudio, "pop">;
  spots: readonly Spot[];
  /** What there is to throw at. */
  aims: {
    ducks(): readonly THREE.Vector3[];
    things(): readonly THREE.Vector3[];
    /** Whether something of a scene stands between two places. */
    isBlocked(from: THREE.Vector3, to: THREE.Vector3): boolean;
    /** Whoever stands on the wagon. */
    aboard(): THREE.Vector3 | null;
    /** The hand that has something in it is on them. */
    isOnAboard(): boolean;
  };
}

/** Toys to pick up and throw, or to flick with a finger, for no reason at all. */
export class LooseToys {
  /** Told of everything that leaves a hand, and how fast. */
  readonly onThrown = new Set<(toy: LooseToy, speed: number) => void>();
  /** Those that nobody has agreed on by name. */
  readonly spots: readonly Spot[];
  readonly toys: readonly LooseToy[];
  private readonly floor = new THREE.Group();
  private readonly parts: Parts;
  private inHand: LooseToy | null = null;
  private heldFor = 0;
  /** Where the wagon was in the last picture, and metres a second along the line. */
  private wagon = { z: 0, speed: 0 };
  private stirring: { toy: LooseToy; since: number } | null = null;

  static async load(parts: Parts): Promise<LooseToys> {
    return new LooseToys(parts, await Promise.all(parts.spots.map(({ toy, what }, i) => KINDS[toy]!.make(what ? 0 : i + 1))));
  }
  private constructor(parts: Parts, made: Made[]) {
    this.parts = parts;
    this.spots = parts.spots.filter(({ what }) => !what);
    parts.scene.add(this.floor);
    this.toys = made.map(({ object, shape, mass, madeOf, fills }, i) => {
      const spot = parts.spots[i]!;
      object.userData["madeOf"] = madeOf;
      object.name = spot.what ?? "";
      object.visible = false;
      markMoving(object);
      this.floor.add(object);
      const toy: LooseToy = {
        object, shape, mass, fills, spot, loose: null, keeper: null, taps: 0, leftAt: null, fliesFor: 0, duckAt: null, isForThem: false,
        grip: { id: `loose-${KINDS[spot.toy]!.id}`, on: this.floor, object, radius: 0.17, enabled: false, verb: "carry", mass, madeOf, sockets: [], falls: true, owner: "nobody", onDrop: (_, velocity) => this.letGo(toy, velocity), onFlick: (velocity) => this.flick(toy, velocity) },
      };
      this.lieDown(toy);
      parts.hands.add(toy.grip);
      return toy;
    });
  }

  // ---- Out of a hand ----

  private letGo(toy: LooseToy, velocity: THREE.Vector3): void {
    if (this.inHand === toy && this.parts.aims.isOnAboard()) return this.toss(toy);
    if (this.heldFor < TAP.seconds && velocity.length() < TAP.speed) return this.hop(toy);
    this.throw(toy, velocity);
  }
  private throw(toy: LooseToy, velocity: THREE.Vector3): void {
    this.fall(toy, velocity);
    for (const told of this.onThrown) told(toy, velocity.length());
  }
  /** A tap sends it to somebody, if there is somebody ahead, and the next one to whoever is on the wagon. With nobody ahead it goes to them at once. */
  private hop(toy: LooseToy): void {
    this.parts.audio.pop(1.1);
    if (toy.taps++ % 2 === 1 && this.parts.aims.aboard()) return this.toss(toy);
    const from = this.middleOf(toy);
    const ahead = (at: THREE.Vector3) => (from.z - at.z) / Math.hypot(at.x - from.x, at.z - from.z);
    // The nearest that a throw can get to, for it would be in the way of the others.
    const ducks = this.parts.aims.ducks().filter((at) => at.distanceTo(from) < MEANT.within && ahead(at) > MEANT.cosine).sort((one, other) => one.distanceTo(from) - other.distanceTo(from));
    const way = ducks.map((at) => this.wayTo(from, at)).find((found) => found !== null);
    if (!way && this.parts.aims.aboard()) return this.toss(toy);
    this.throw(toy, way?.velocity ?? new THREE.Vector3(Math.sign(from.x) * HOP.aside, HOP.up, -HOP.on));
    if (way) [toy.fliesFor, toy.duckAt] = [way.seconds, way.to];
  }
  /** How it has to be thrown to get there past whatever stands about: as usual, or else in a higher or a flatter bow. */
  private wayTo(from: THREE.Vector3, to: THREE.Vector3): { velocity: THREE.Vector3; seconds: number; to: THREE.Vector3 } | null {
    const usual = aimed(from, to).seconds;
    for (const seconds of BOWS.map((share) => usual * share)) {
      const velocity = throwTo(from, to, seconds);
      if (velocity.length() > MOST) continue;
      const places = Array.from({ length: LOOKS_ALONG + 1 }, (_, i) => flownTo(from, velocity, (seconds * i) / LOOKS_ALONG));
      // The way of its middle, and of its underside.
      const isClear = [0, -TOY_RADIUS / 2].every((up) => places.slice(1).every((place, i) => place.distanceTo(to) < THERE || !this.parts.aims.isBlocked(places[i]!.clone().setY(places[i]!.y + up), place.clone().setY(place.y + up))));
      if (isClear) return { velocity, seconds, to };
    }
    return null;
  }
  private toss(toy: LooseToy): void {
    const to = this.parts.aims.aboard();
    if (!to) return;
    const { velocity, seconds } = aimed(this.middleOf(toy), to);
    this.throw(toy, velocity);
    [toy.fliesFor, toy.isForThem] = [seconds, true];
    if (toy.loose) this.parts.physics.passWagon(toy.loose, true);
  }
  private flick(toy: LooseToy, velocity: THREE.Vector3): void {
    const { ducks, things } = this.parts.aims;
    const from = this.middleOf(toy);
    const angle = Math.atan2(velocity.x, -velocity.z);
    const [beside] = [...ducks(), ...things()].filter((at) => at.distanceTo(from) < MEANT.within).map((at) => Math.atan2(at.x - from.x, from.z - at.z) - angle).map((off) => Math.atan2(Math.sin(off), Math.cos(off))).filter((off) => Math.abs(off) < HELPED).sort((one, other) => Math.abs(one) - Math.abs(other));
    this.throw(toy, velocity.applyAxisAngle(UP, -(beside ?? 0) / 2));
  }
  private middleOf({ object }: LooseToy): THREE.Vector3 {
    return object.localToWorld(new THREE.Vector3(0, TOY_RADIUS / 2, 0));
  }

  // ---- On the floor ----

  /** Takes it from whoever has it, and lets it fall from where it is. */
  fall(toy: LooseToy, kick?: THREE.Vector3): void {
    if (toy.loose) this.parts.physics.remove(toy.loose);
    if (toy.object.parent !== this.floor) this.floor.attach(toy.object);
    toy.loose = this.parts.physics.add(toy.object, toy.shape, toy.mass, kick);
    this.takeBack(toy);
  }
  /** It is on its own again. */
  private takeBack(toy: LooseToy): void {
    const { keeper } = toy;
    [toy.fliesFor, toy.duckAt, toy.isForThem] = [0, null, false];
    toy.keeper = null;
    keeper?.onTaken();
  }
  /** It has got to whoever it was sent to. Whether it had been. */
  arrived(toy: LooseToy): boolean {
    const { isForThem } = toy;
    [toy.fliesFor, toy.duckAt, toy.isForThem] = [0, null, false];
    if (toy.loose) this.parts.physics.passWagon(toy.loose, false);
    return isForThem;
  }
  /** Out of the physics, into somebody's hands. `on` is what it moves with from now on. */
  give(toy: LooseToy, keeper: Keeper, on: THREE.Object3D): void {
    if (toy.loose) this.parts.physics.remove(toy.loose);
    toy.loose = null;
    [toy.fliesFor, toy.duckAt, toy.isForThem] = [0, null, false];
    toy.keeper = keeper;
    on.attach(toy.object);
  }
  private lieDown(toy: LooseToy): void {
    const { x, z, turn } = toy.spot;
    toy.object.position.set(x, 0, z);
    toy.object.rotation.set(0, turn, 0);
    toy.leftAt = null;
  }
  /** One that nobody has touched jumps up by itself, to be seen. */
  stir(what: string): void {
    const toy = this.toys.find(({ spot }) => spot.what === what);
    if (toy && !this.stirring) this.stirring = { toy, since: 0 };
  }
  placeOf(what: string): THREE.Vector3 | null {
    return this.toys.find(({ spot }) => spot.what === what)?.object.position ?? null;
  }
  /** Whether it still lies where it was put. */
  isUntouched(what: string): boolean {
    return this.toys.some(({ spot, object, taps }) => spot.what === what && taps === 0 && object.visible && Math.hypot(object.position.x - spot.x, object.position.z - spot.z) < 0.02);
  }
  private jump(dt: number): void {
    const { stirring } = this;
    if (!stirring) return;
    const { toy: { object, grip } } = stirring;
    const { lands, seconds, high } = STIR;
    if (this.parts.hands.held === grip || stirring.toy.keeper) return void (this.stirring = null);
    if (stirring.toy.loose) this.parts.physics.remove(stirring.toy.loose);
    stirring.toy.loose = null;
    const now = (stirring.since += dt);
    object.position.y = now < lands ? Math.sin((now / lands) * Math.PI) * high : now < seconds ? Math.sin(((now - lands) / (seconds - lands)) * Math.PI) * high * 0.2 : 0;
    if (now >= seconds) this.stirring = null;
  }

  /** Before the physics, and after the hands. */
  update(dt: number, wagonZ: number): void {
    const { hands, physics } = this.parts;
    const speed = dt > 0 ? (wagonZ - this.wagon.z) / dt : 0;
    // It has been put somewhere, if it was as quick as that.
    this.wagon = { z: wagonZ, speed: Math.abs(speed) < MOST ? speed : 0 };
    const inHand = this.toys.find(({ grip }) => grip === hands.held) ?? null;
    this.heldFor = inHand && inHand === this.inHand ? this.heldFor + dt : 0;
    this.inHand = inHand;
    this.jump(dt);
    for (const toy of this.toys) {
      const { object, spot, grip } = toy;
      if (toy === inHand) {
        if (toy.loose) physics.remove(toy.loose);
        toy.loose = null;
        this.takeBack(toy);
      } else if (!toy.keeper) {
        // The physics lets go of whatever is far behind.
        if (toy.loose && !physics.has(toy.loose)) [toy.loose, toy.leftAt] = [null, wagonZ];
        if (toy.leftAt !== null && wagonZ > toy.leftAt + COMES_BACK.metres && spot.z - wagonZ < COMES_BACK.within) this.lieDown(toy);
        if (toy.leftAt === null) object.visible = wagonZ - object.position.z < HALLS_AHEAD * HALL_LENGTH;
        if (toy.fliesFor > 0) this.follow(toy, dt);
        // Somebody had it in the hand and was interrupted, so it has gone back to where they took it from: nobody has it there any more.
        const isLeftOnThem = object.parent !== this.floor;
        if (isLeftOnThem || (toy.leftAt === null && !toy.loose && this.stirring?.toy !== toy && Math.abs(wagonZ - object.position.z) < AWAKE)) {
          this.fall(toy);
          if (object.position.y < 0.01) toy.loose!.body.sleep();
        }
      }
      grip.enabled = object.visible && toy.keeper?.isOffered !== false;
    }
  }
  /** To where they will be: the wagon goes on meanwhile, and slows down, and a duck walks. A box also loses speed on the floor that it leaves. */
  private follow(toy: LooseToy, dt: number): void {
    toy.fliesFor -= dt;
    if (!toy.loose || toy.fliesFor < 0.1) return;
    const { duckAt } = toy;
    const to = duckAt ? this.parts.aims.ducks().toSorted((one, other) => one.distanceTo(duckAt) - other.distanceTo(duckAt))[0] : this.parts.aims.aboard();
    if (!to) return;
    if (duckAt) duckAt.copy(to);
    else to.z += this.wagon.speed * toy.fliesFor;
    const { body } = toy.loose;
    const { x, y, z } = throwTo(new THREE.Vector3(...body.position.toArray()), to, toy.fliesFor).clampLength(0, MOST);
    body.velocity.set(x, y, z);
  }
  dispose(): void {
    for (const { grip, loose, object } of this.toys) {
      this.parts.hands.remove(grip);
      if (loose) this.parts.physics.remove(loose);
      object.removeFromParent();
      scrap(object);
    }
    this.floor.removeFromParent();
  }
}
const UP = new THREE.Vector3(0, 1, 0);
/** As fast as it has to be to get there, and longer on its way rather than faster than anybody throws. */
function aimed(from: THREE.Vector3, to: THREE.Vector3): { velocity: THREE.Vector3; seconds: number } {
  let seconds = FLIES_FOR;
  while (throwTo(from, to, seconds).length() > MOST && seconds < 1.6) seconds += 0.05;
  return { velocity: throwTo(from, to, seconds).clampLength(0, MOST), seconds };
}

interface Made {
  object: THREE.Object3D;
  shape: "box" | "ball";
  mass: number;
  madeOf: MadeOf;
  fills: number;
}
const COLORS = [PAINT.red, PAINT.blue, PAINT.yellow, PAINT.green, PAINT.orange, PAINT.teal];
const model = async (id: "baseball_01" | "carved_wooden_elephant" | "horse_statue_01", height: number, shape: Made["shape"], mass: number, madeOf: MadeOf, fills: number): Promise<Made> => ({ object: await place(id, { height }), shape, mass, madeOf, fills });
/** `i` is for its colour: 0 is red. */
const KINDS: readonly { id: "elephant" | "ball" | "block" | "baseball" | "rings"; make: (i: number) => Promise<Made> }[] = [
  { id: "elephant", make: () => model("carved_wooden_elephant", 0.24, "box", 0.4, "wood", 0.55) },
  { id: "ball", make: async (i) => {
    const ball = new Workbench(`ball ${i}`).add("paint", put(plain(new THREE.SphereGeometry(0.115, 18, 12)), 0, 0.115, 0), COLORS[i % COLORS.length], 0.5).add("paint", put(plain(new THREE.TorusGeometry(0.1145, 0.006, 5, 24)), 0, 0.115, 0, { tilt: 0.4 }), PAINT.cream, 0.4);
    return { object: await ball.glue(), shape: "ball", mass: 0.25, madeOf: "wood", fills: 0.58 };
  } },
  { id: "block", make: async (i) => {
    const block = new Workbench(`block ${i}`).add("paint", put(board(0.2, 0.2, 0.2, 0.014), 0, 0.1, 0), COLORS[(i + 2) % COLORS.length], 0.8);
    for (const side of [-1, 1]) block.add("paint", put(plain(new THREE.BoxGeometry(0.13, 0.13, 0.01)), 0, 0.1, side * 0.099), PAINT.cream, 0.6);
    return { object: await block.glue(), shape: "box", mass: 0.35, madeOf: "wood", fills: 1 };
  } },
  { id: "baseball", make: () => model("baseball_01", 0.17, "ball", 0.2, "felt", 0.65) },
  { id: "rings", make: async () => {
    const rings = new Workbench("rings").add("wood", put(turned(0.018, 0.02, 0.3, 14), 0, 0.15, 0));
    for (let i = 0; i < 4; i++) rings.add("paint", put(plain(new THREE.TorusGeometry(0.095 - i * 0.017, 0.03, 6, 16)), 0, 0.03 + i * 0.054, 0, { tilt: Math.PI / 2 }), COLORS[i], 0.5);
    return { object: await rings.add("paint", put(plain(new THREE.SphereGeometry(0.035, 10, 6)), 0, 0.29, 0), PAINT.red).glue(), shape: "box", mass: 0.4, madeOf: "wood", fills: 0.6 };
  } },
];
/** The one that is always red. */
export const THE_BALL = KINDS.findIndex(({ id }) => id === "ball");
