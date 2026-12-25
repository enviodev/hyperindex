import * as THREE from "three";
import { paced } from "../../collapse/smash/pace.ts";
import { PIGEON, SMASHES } from "../../collapse/smash/smashes.ts";
import { clamp, smoothstep } from "../../engine/math.ts";
import { markMoving } from "../../engine/raytrace-surface.ts";
import { NECK, posed, Troupe, WOODS } from "../../life/bodies.ts";
import { board, cord, PAINT, plain, put, turned as lathed, Workbench } from "../../world/workshop.ts";
import { besideTheWagon } from "./flood.ts";
import { Machine, type MachineSounds } from "./machine.ts";
import { type Notice, Notices } from "./notices.ts";

const DESK = { width: 1.06, top: 0.84, deep: 0.36 };
const DOORMAN = { x: 0.14, y: 0.36, z: -0.42, size: 0.98 };
/** The letter leans on the desk, right under the stamp. */
const LETTER = { x: -0.24, y: 0.945, z: 0.06, tilt: -0.85, size: 0.62 };
const STAMP = { x: LETTER.x, up: 1.36, down: 1.075, z: LETTER.z };
const LAMP = { x: 0.4, y: DESK.top, z: 0.02 };
const LINE = { x: -0.78, first: -0.45, apart: 0.62 };
/** The cat is behind the first in the queue, and too short to be seen. So it sits on the parcel. */
const PARCEL = { size: 1.2, height: 0.48 };
/** Where the stamp comes down in the end, from the middle of the line at the wagon. */
const FLOOR = new THREE.Vector3(-1.0, 0.12, -3.5);
const CHEST = new THREE.Vector3(...PIGEON.chest);

const large = (...lines: Notice["lines"]): Notice => ({ lines, width: 1.12, height: 0.27, paper: "#fff4d8", ink: "#31508a", frame: "#c93c2c" });
const WELCOME = large({ text: "EVERYBODY WELCOME", size: 104 });
const EXCEPT = large({ text: "EVERYBODY WELCOME", size: 92 }, { text: "(not that one)", size: 80 });
const NOT_TODAY: Notice = { lines: [{ text: "NOT", size: 70 }, { text: "TODAY", size: 70 }], width: 0.24, height: 0.16, paper: "#fff4d8", ink: "#c4302a", frame: "#c4302a" };
const reason = (text: string): Notice => ({ ...large({ text, size: 124 }), ink: "#c4302a" });

/** Seconds from the second go on. Each of them comes a little sooner than the last, but not before that has been read, until there is a squeak. */
const WHEN = { takes: 0.3, has: 0.6, pleased: 4.25, partsFrom: 4.75, leaps: 6.28, back: 7.25, makesWay: 7.95, falls: PIGEON.drops + 0.15 } as const;
/** Once he has bounced off the pigeon, the queue gets out of its way, from the middle of the line at the wagon. */
const OUT_OF_ITS_WAY = [new THREE.Vector3(1.95, 0.1, -3.85), new THREE.Vector3(2.1, 0.1, -4.8)] as const;
const BESIDE = { x: 1.95, apart: 0.18 };
/** How long his arm takes. */
const STRIKES = 0.4;
/** What he stamps next, when, and what is wrong with it. */
const HITS = [
  { at: 1.0, on: new THREE.Vector3(LINE.x, 0.62, LINE.first + 0.23), says: reason("WRONG COLOUR") },
  { at: 1.8, on: new THREE.Vector3(LINE.x, 0.34, LINE.first - LINE.apart + 0.27), says: reason("TOO MANY CORNERS") },
  { at: 2.5, on: new THREE.Vector3(LINE.x, PARCEL.height + 0.42, LINE.first - LINE.apart + 0.27), says: reason("IS A CAT") },
  { at: 3.1, on: new THREE.Vector3(LAMP.x, LAMP.y + 0.2, LAMP.z + 0.13), says: reason("TOO BRIGHT") },
  { at: 3.65, on: new THREE.Vector3(DOORMAN.x, 1.19, DOORMAN.z + 0.3), says: reason("HAS A HAT") },
] as const;
const [, , , LIGHT, HAT] = HITS;
/** Nobody had told it that it needed a letter. */
const PIGEON_IS = reason("IS A PIGEON");
/** From the middle of his feet to the stamp in his hand. */
const IN_HAND = new THREE.Vector3(-0.33, 0.6, 0.36);

/** Those who come running once nobody gets on any more, and stand on the track. */
const CROWD = [
  [-1.05, -1.15, PAINT.green], [-1.72, -1.3, PAINT.yellow], [-1.38, -1.75, "duck"], [-2.05, -1.95, PAINT.orange], [-0.98, -2.2, PAINT.teal], [-1.6, -2.5, PAINT.pink],
  [-2.15, -2.9, PAINT.blue], [-1.2, -3.0, PAINT.red], [-1.75, -3.5, PAINT.cream], [-0.95, -3.7, PAINT.yellow], [-1.4, -4.2, PAINT.green], [-2.1, -4.4, PAINT.teal],
] as const;
const QUEUER = 0.8;
const CAT = 1.35;
/** Seconds from the first go on. */
const FIRST_GO = { shows: 0.2, droops: 1.7, gone: 2.2, next: 2.5 };

/** Everybody gets on here. He has a stamp for if they don't, and until now it has only been for show. */
export class DoormanDesk extends Machine {
  goes = 0;
  since: number | null = null;
  isOpen = false;
  momentAt = (since: number): number => since;
  /** From where the wagon stands to the desk's own way of seeing it. */
  private frame = new THREE.Matrix4();
  private readonly stall: THREE.Group;
  private readonly troupe: Troupe;
  private readonly stamp: THREE.Group;
  private readonly cat: THREE.Group;
  private readonly notices = new Notices([WELCOME, EXCEPT, NOT_TODAY, ...HITS.map(({ says }) => says), PIGEON_IS]);
  private readonly isStill: boolean;
  private time = 0;
  /** Seconds since a letter was stamped. */
  private stamped = 99;
  private readonly matrix = new THREE.Matrix4();
  private readonly turned = new THREE.Matrix4();
  private readonly color = new THREE.Color();

  static async load(sounds: MachineSounds, isStill: boolean): Promise<DoormanDesk> {
    const [troupe, desk, stamp, cat] = await Promise.all([Troupe.load(["body", "head", "cap", "envelope", "parcel", "duck", "flame"], false), deskShape(), stampShape(), catShape()]);
    return new DoormanDesk(sounds, isStill, troupe, { desk, stamp, cat });
  }
  private constructor(sounds: MachineSounds, isStill: boolean, troupe: Troupe, { desk, stamp, cat }: Record<"desk" | "stamp" | "cat", THREE.Group>) {
    super(sounds);
    [this.isStill, this.troupe] = [isStill, troupe];
    this.stall = desk;
    this.group.add(desk, troupe.group, this.notices.group);
    this.stamp = this.moving(stamp, STAMP.x, STAMP.up, STAMP.z);
    this.cat = this.moving(cat, LINE.x, PARCEL.height, LINE.first - LINE.apart);
    this.cat.scale.setScalar(CAT);
    for (const small of [stamp, cat, this.notices.group]) small.traverse((part) => void (part.castShadow = false));
    this.grips.push({
      id: "not-today", on: this.group, object: this.stamp, radius: 0.17, enabled: false, verb: "pull", springsBack: true,
      path: (t) => new THREE.Vector3(STAMP.x, STAMP.up + (STAMP.down - STAMP.up) * t, STAMP.z),
      onDone: () => this.press(),
    });
    this.arrange();
  }
  private press(): void {
    this.goes++;
    this.stamped = 0;
    this.grips[0]!.enabled = false;
    this.thump(0);
    if (this.goes === 2) this.since = 0;
  }
  private thump(pan: number): void {
    this.sounds.impact(1.4, 5, "wood", pan);
    this.sounds.thump();
  }
  /** The second that is to be seen. */
  private get moment(): number | null {
    return this.since === null ? null : this.momentAt(this.since);
  }
  /** Metres that everybody has fallen. For a moment nobody does: they haven't looked down yet. */
  get dropped(): number {
    return this.moment === null ? 0 : 6.5 * Math.max(0, this.moment - WHEN.falls) ** 2;
  }
  /** The wagon doesn't move any more. */
  standBefore(z: number): void {
    this.group.position.y = 0;
    this.frame = besideTheWagon(this.group, z);
    this.group.position.y = -this.dropped;
  }
  /** 0 to 1. */
  get lamplight(): number {
    return this.moment !== null && this.moment >= LIGHT.at ? 0 : 1;
  }

  override update(dt: number): void {
    super.update(dt);
    this.time += dt;
    this.stamped += dt;
    const before = this.since;
    if (this.since !== null) this.since += dt;
    this.grips[0]!.enabled = this.isOpen && this.since === null && (this.goes === 0 || this.stamped > FIRST_GO.next);
    this.hear((moment) => before !== null && before < moment && this.since! >= moment);
    this.arrange();
  }
  private hear(at: (moment: number) => boolean): void {
    const { sounds } = this;
    for (const [i, hit] of HITS.entries()) {
      if (!at(hit.at)) continue;
      this.thump(clamp(hit.on.x * 0.4, -0.5, 0.5));
      if (i === 2) sounds.meow();
      if (hit === HAT) sounds.boing();
    }
    if (at(WHEN.takes)) sounds.squeak(0.8);
  }

  private arrange(): void {
    const { troupe, notices } = this;
    troupe.begin();
    notices.begin();
    const moment = this.moment;
    // The desk is one of the things that the pigeon walks over.
    const tips = moment === null ? 0 : clamp((paced(moment, SMASHES.doorman!.hits) - PIGEON.walksOn - 0.04) / 0.6, 0, 1) ** 2.2 * 1.46;
    this.stall.rotation.z = -tips;
    const onStall = (at: THREE.Matrix4) => at.premultiply(this.turned.makeRotationZ(-tips));
    this.placeStamp(moment);
    this.drawDoorman(moment);
    this.drawLetter(onStall);
    this.drawQueue(moment);
    // He is up there with it, so the light stays a light until he gets to it.
    troupe.add("flame", onStall(posed(this.matrix, LAMP.x, LAMP.y + 0.17, LAMP.z, { size: 0.6 })), this.color.setRGB(4.6, 2.9, 1.1).multiplyScalar(0.02 + this.lamplight));
    const last = HITS.findLast(({ at }) => moment !== null && moment >= at);
    notices.show(moment !== null && moment >= PIGEON.stamped ? PIGEON_IS : (last?.says ?? (this.goes > 0 ? EXCEPT : WELCOME)), onStall(posed(this.matrix, 0.02, 1.78, -0.3)));
    // What the stamp says, on the arm beside it.
    notices.show(NOT_TODAY, onStall(posed(this.matrix, STAMP.x - 0.31, 1.42, -0.02, { size: 1.25 })));
    if (moment !== null && moment >= LIGHT.at) notices.show(NOT_TODAY, onStall(posed(this.matrix, LIGHT.on.x, LIGHT.on.y, LIGHT.on.z, { tilt: -0.1 })));
    if (moment !== null && moment >= PIGEON.stampLands) notices.show(NOT_TODAY, this.frame.clone().multiply(posed(this.matrix, FLOOR.x + 0.1, FLOOR.y + 0.02, FLOOR.z, { tilt: -Math.PI / 2 + 0.12, size: 3.6 })));
    troupe.end();
    notices.end();
  }
  /** Where the middle of his feet is: on his box, for a moment on the pigeon, and then where his box was. */
  private standsAt(moment: number | null, into: THREE.Vector3): THREE.Vector3 {
    into.set(DOORMAN.x, DOORMAN.y, DOORMAN.z);
    if (moment === null || moment < WHEN.leaps) return into;
    const bounces = moment > PIGEON.stamped;
    const t = bounces ? 1 - clamp((moment - PIGEON.stamped) / (WHEN.back - PIGEON.stamped), 0, 1) : clamp((moment - WHEN.leaps) / (PIGEON.stamped - WHEN.leaps), 0, 1);
    const before = CHEST.clone().applyMatrix4(this.frame).sub(IN_HAND);
    into.lerp(before, t).y += Math.sin(t * Math.PI) * (bounces ? 0.5 : 0.3);
    into.y -= DOORMAN.y * clamp((moment - PIGEON.walksOn - 0.1) / 0.35, 0, 1) ** 2;
    return into;
  }
  /** Hands moves it until he takes it. */
  private placeStamp(moment: number | null): void {
    const { stamp } = this;
    if (moment === null || moment < WHEN.takes) return;
    stamp.rotation.set(0, 0, 0);
    stamp.scale.setScalar(1);
    const held = this.standsAt(moment, new THREE.Vector3()).add(IN_HAND);
    if (moment >= PIGEON.walksOn) {
      // Knocked out of his hand, up, and over.
      const t = clamp((moment - PIGEON.walksOn) / (PIGEON.stampLands - PIGEON.walksOn), 0, 1);
      const from = new THREE.Vector3(DOORMAN.x, DOORMAN.y, DOORMAN.z).add(IN_HAND);
      stamp.position.lerpVectors(from, FLOOR.clone().applyMatrix4(this.frame), t).y += 4 * 1.5 * t * (1 - t) + 0.08;
      stamp.rotation.set(t * Math.PI * 2, 0, t * Math.PI * 2);
      stamp.scale.setScalar(1 + t * 0.8);
      return;
    }
    if (moment > HAT.at) {
      // Back in his hand while he is pleased with himself.
      stamp.position.lerpVectors(HAT.on, held, smoothstep(HAT.at, WHEN.pleased, moment));
      stamp.rotation.x = -Math.PI * 0.42 * smoothstep(WHEN.leaps, PIGEON.stamped, moment) * (1 - smoothstep(PIGEON.stamped, WHEN.back, moment));
      return;
    }
    const from = new THREE.Vector3(STAMP.x, STAMP.up, STAMP.z);
    let lands = false;
    let to = held;
    let t = smoothstep(WHEN.takes, WHEN.has, moment);
    for (const [i, hit] of HITS.entries()) {
      const start = i === 0 ? WHEN.has : hit.at - STRIKES;
      if (moment < start) break;
      from.copy(i === 0 ? held : HITS[i - 1]!.on);
      to = hit.on;
      t = clamp((moment - start) / (hit.at - start), 0, 1);
      lands = true;
    }
    stamp.position.lerpVectors(from, to, lands ? t * t : t);
    stamp.position.y += Math.sin(t * Math.PI) * (lands ? 0.32 : 0.12) + (lands ? 0.05 : 0);
    // On its back against anybody's forehead.
    stamp.rotation.x = lands ? -Math.PI * 0.42 * t : 0;
  }
  private drawDoorman(moment: number | null): void {
    const { troupe, time, stamped, isStill } = this;
    const { size } = DOORMAN;
    const at = this.standsAt(moment, new THREE.Vector3());
    let [turn, nod, hat, stretch] = [-0.25, 0, 0, 0];
    const towards = ({ x, z }: THREE.Vector3) => Math.atan2(x - at.x, z - at.z);
    if (moment === null) {
      // He says good day to everybody. After the first one he is very pleased with himself.
      const greets = isStill ? 0 : Math.max(0, Math.sin(time * 1.7)) ** 6;
      hat = greets * 0.12;
      nod = greets * 0.2;
      if (this.goes === 1 && stamped < 1.3 && !isStill) stretch = Math.abs(Math.sin(stamped * Math.PI * 1.55)) * 0.16;
    } else if (moment < HAT.at) {
      const next = HITS.find((hit) => moment < hit.at + 0.05) ?? HAT;
      const beats = 1 - clamp((next.at - moment) / 0.3, 0, 1);
      turn = next === HAT ? 0 : Math.atan2(next.on.x - at.x, Math.max(0.2, next.on.z - at.z)) * 0.8;
      stretch = next === HAT ? 0 : 0.18 * Math.sin(beats * Math.PI);
      nod = beats * 0.35;
    } else {
      // There is a squeak behind him. He looks round, up, and further up.
      const pigeon = towards(CHEST.clone().applyMatrix4(this.frame));
      const hears = smoothstep(PIGEON.heard + 0.1, PIGEON.heard + 0.45, moment);
      const down = smoothstep(PIGEON.stampLands - 0.25, PIGEON.stampLands, moment);
      const mark = towards(FLOOR.clone().applyMatrix4(this.frame));
      turn = pigeon * hears + shortest(mark - pigeon) * down;
      nod = -0.35 - 0.3 * smoothstep(WHEN.back, WHEN.back + 0.35, moment) + 0.95 * down;
      stretch = -0.12 * (1 - smoothstep(HAT.at, HAT.at + 0.2, moment)) + 0.14 * Math.sin(clamp((moment - WHEN.leaps) / 0.5, 0, 1) * Math.PI);
      hat = 0.1 * (1 - smoothstep(HAT.at, WHEN.pleased, moment));
    }
    const root = posed(new THREE.Matrix4(), at.x, at.y, at.z, { turn, size: [size * (1 - stretch * 0.4), size * (1 + stretch), size * (1 - stretch * 0.4)] });
    troupe.add("body", root, this.color.set(PAINT.navy));
    const head = root.multiply(posed(new THREE.Matrix4(), 0, NECK, 0, { tilt: nod }));
    troupe.add("head", head, this.color.set(WOODS[1]));
    const isRefused = moment !== null && moment >= HAT.at;
    if (isRefused) this.notices.show(NOT_TODAY, head.clone().multiply(posed(this.matrix, 0, 0.33, 0.262, { tilt: -0.3, size: 0.95 })));
    // By then somebody else is wearing it.
    if (moment === null || moment < PIGEON.walksOn) troupe.add("cap", head.multiply(posed(this.matrix, 0, hat + (isRefused ? 0.05 : 0), 0, { tilt: isRefused ? -0.35 : 0 })), this.color.set(PAINT.red));
  }
  private drawLetter(onStall: (at: THREE.Matrix4) => THREE.Matrix4): void {
    const { stamped, goes } = this;
    const { x, y, z, tilt, size } = LETTER;
    const draw = (up: number, out: number, lean: number, isRefused: boolean) => {
      const at = onStall(posed(new THREE.Matrix4(), x, y + up, z + out, { tilt: lean, size }));
      this.troupe.add("envelope", at);
      if (isRefused) this.notices.show(NOT_TODAY, at.multiply(posed(this.matrix, 0, -0.01, 0.03, { size: 1.7 })));
    };
    if (goes === 0) return draw(0, 0, tilt, false);
    if (this.since !== null) return draw(0, 0, tilt, true);
    // Up, so that everybody can see it. Then it droops, and is gone.
    const shows = smoothstep(0, FIRST_GO.shows, stamped);
    const droops = clamp((stamped - FIRST_GO.droops) / (FIRST_GO.gone - FIRST_GO.droops), 0, 1);
    if (stamped < FIRST_GO.gone) return draw(shows * 0.1 - droops * droops * 0.95, shows * 0.16, tilt * (1 - shows) - droops * 1.4, true);
    const comes = smoothstep(FIRST_GO.gone, FIRST_GO.next, stamped);
    draw((1 - comes) * -0.3, 0, tilt, false);
  }
  private drawQueue(moment: number | null): void {
    const { troupe, notices, since, time, isStill, frame } = this;
    const falls = this.dropped > 0 || (moment !== null && moment > PIGEON.drops);
    /** They all look the same way as soon as there is something to look at. */
    const looksUp = moment === null ? 0 : smoothstep(PIGEON.heard + 0.2, PIGEON.heard + 0.6, moment);
    const peg = ({ x, y, z }: THREE.Vector3, color: string, i: number, turn = 0) => {
      const facing = turn + shortest(Math.atan2(CHEST.clone().applyMatrix4(frame).x - x, CHEST.clone().applyMatrix4(frame).z - z) - turn) * looksUp;
      const root = posed(new THREE.Matrix4(), x, y, z, { turn: facing, size: QUEUER * (0.9 + (i % 3) * 0.1) });
      troupe.add("body", root, this.color.set(color));
      const looks = isStill ? 0 : Math.sin(time * 0.9 + i * 2) * 0.35 * (1 - looksUp);
      troupe.add("head", root.multiply(posed(this.matrix, 0, NECK, 0, { tilt: falls ? 0.6 : -0.35 * looksUp, turn: falls ? 0 : looks })), this.color.set(WOODS[i % WOODS.length]!));
    };
    const shuffles = (i: number) => (isStill || since !== null ? 0 : Math.max(0, Math.sin(time * 2.1 - i * 0.9)) ** 8 * 0.05);
    const sinks = (i: number) => (moment !== null && moment >= HITS[i]!.at ? 0.05 * Math.exp(-(moment - HITS[i]!.at) * 6) : 0);
    /** In two hops, from where they are to where nobody walks. */
    const makesWay = (at: THREE.Vector3, to: THREE.Vector3, from: number, seconds: number) => {
      const t = moment === null ? 0 : clamp((moment - from) / seconds, 0, 1);
      if (t > 0) at.lerp(to.clone().applyMatrix4(frame), t).y += Math.abs(Math.sin(t * Math.PI * 2)) * 0.2;
      return at;
    };
    peg(makesWay(new THREE.Vector3(LINE.x, shuffles(0) - sinks(0), LINE.first), OUT_OF_ITS_WAY[0], WHEN.makesWay, 0.45), PAINT.pink, 1);
    const parcel = makesWay(new THREE.Vector3(LINE.x, shuffles(1) - sinks(1), LINE.first - LINE.apart), OUT_OF_ITS_WAY[1], WHEN.makesWay + 0.05, 0.45);
    troupe.add("parcel", posed(this.matrix, parcel.x, parcel.y, parcel.z, { size: PARCEL.size, turn: 0.12 }), this.color.set("#fff"));
    this.cat.position.copy(parcel).y += PARCEL.height - sinks(2);
    if (moment === null) return;
    // They stay where they were stamped, and take it with them.
    for (const [i, on] of [parcel, parcel].entries()) if (moment >= HITS[i + 1]!.at) notices.show(NOT_TODAY, posed(this.matrix, on.x, HITS[i + 1]!.on.y + on.y, on.z + 0.27, { tilt: -0.1 }));
    const back = frame.clone().invert();
    for (const [i, [x, z, what]] of CROWD.entries()) {
      const run = clamp((moment - 0.6 - i * 0.23) / 0.75, 0, 1);
      if (run === 0) continue;
      const hop = run < 1 ? Math.abs(Math.sin(run * Math.PI * 4)) * 0.12 : 0;
      const at = new THREE.Vector3(x, 0.1 + hop, z - (1 - run) * 6);
      const beside = at.clone().applyMatrix4(back);
      beside.x = (i % 2 ? 1 : -1) * (BESIDE.x + (i % 3) * BESIDE.apart);
      makesWay(at, beside, WHEN.partsFrom + (CROWD.length - i) * 0.09, 0.4);
      if (what === "duck") troupe.add("duck", posed(this.matrix, at.x, at.y, at.z, { size: 2.6 }));
      else peg(at, what, i, 0.12);
    }
  }
  override dispose(): void {
    this.troupe.dispose();
    this.notices.dispose();
    super.dispose();
  }
}

const shortest = (angle: number): number => Math.atan2(Math.sin(angle), Math.cos(angle));

async function deskShape(): Promise<THREE.Group> {
  const { width, top, deep } = DESK;
  const bench = new Workbench("doorman's desk");
  bench.add("wood", put(board(width, 0.05, deep + 0.06, 0.014), 0, top - 0.025, 0));
  for (let i = 0; i < 6; i++) bench.add("paint", put(board(width / 6 - 0.008, top - 0.05, 0.03, 0.008), ((i + 0.5) / 6 - 0.5) * width, (top - 0.05) / 2, deep / 2 - 0.02), i % 2 ? PAINT.cream : PAINT.red, 0.5);
  // What he stands on, what holds the stamp, and what the sign hangs from.
  bench.add("paint", put(board(0.6, DOORMAN.y, 0.4, 0.016), DOORMAN.x, DOORMAN.y / 2, DOORMAN.z), PAINT.teal, 0.6);
  bench.add("wood", put(board(0.04, 0.72, 0.04, 0.008), STAMP.x, top + 0.36, -0.15)).add("wood", put(board(0.04, 0.04, 0.3, 0.008), STAMP.x, top + 0.7, -0.02)).add("wood", put(board(0.34, 0.03, 0.03, 0.006), STAMP.x - 0.17, top + 0.7, -0.05));
  for (const side of [-1, 1]) bench.add("wood", put(lathed(0.016, 0.016, 1.86, 10), 0.02 + side * 0.5, 0.93, -0.33));
  // A little ledge for a letter to lean on.
  bench.add("wood", put(board(0.34, 0.03, 0.03, 0.006), LETTER.x, top + 0.015, 0.165));
  bench.add("paint", put(lathed(0.05, 0.075, 0.03, 18), LAMP.x, LAMP.y + 0.015, LAMP.z), PAINT.yellow, 0.4).add("paint", put(lathed(0.014, 0.014, 0.12, 10), LAMP.x, LAMP.y + 0.08, LAMP.z), PAINT.yellow, 0.4);
  const desk = await bench.glue();
  markMoving(desk);
  return desk;
}
/** Its foot is what it stamps with. The ball on top says how it wants to be held. */
function stampShape(): Promise<THREE.Group> {
  const bench = new Workbench("not today");
  bench.add("paint", put(board(0.25, 0.05, 0.17, 0.01), 0, 0, 0), WOODS[1], 0.4).add("paint", put(board(0.24, 0.022, 0.16, 0.005), 0, -0.034, 0), PAINT.red, 0.1);
  return bench.add("paint", put(lathed(0.024, 0.034, 0.12, 16), 0, 0.08, 0), WOODS[1], 0.4).add("paint", put(plain(new THREE.SphereGeometry(0.066, 22, 16)), 0, 0.17, 0), PAINT.red, 0.3).glue();
}
/** Sitting up, and looking at nobody. */
function catShape(): Promise<THREE.Group> {
  const bench = new Workbench("a cat in a queue");
  const [fur, pale] = ["#d3cbe0", "#fbf0d4"];
  const ball = (radius: number, x: number, y: number, z: number, [wide, high, deep] = [1, 1, 1]) => put(plain(new THREE.SphereGeometry(radius, 20, 14).scale(wide!, high!, deep!)), x, y, z);
  bench.add("felt", ball(0.15, 0, 0.17, 0, [0.95, 1.2, 1]), fur).add("felt", ball(0.115, 0, 0.42, 0.04, [1.12, 0.95, 0.95]), fur).add("felt", ball(0.09, 0, 0.17, 0.075, [0.9, 1.25, 0.9]), pale);
  for (const side of [-1, 1]) {
    bench.add("felt", put(plain(new THREE.ConeGeometry(0.042, 0.085, 12)), side * 0.072, 0.53, 0.03, { lean: -side * 0.25 }), fur);
    bench.add("felt", ball(0.036, side * 0.06, 0.03, 0.12, [1, 0.8, 1.3]), pale).add("felt", ball(0.017, side * 0.045, 0.43, 0.14, [0.7, 1.2, 0.6]), "#f0c33c");
  }
  bench.add("felt", ball(0.012, 0, 0.395, 0.152), "#e98d86");
  return bench.add("felt", cord([[0.1, 0.05, -0.1], [0.22, 0.06, -0.06], [0.26, 0.16, -0.02], [0.23, 0.27, 0]], 0.022), fur).glue();
}
