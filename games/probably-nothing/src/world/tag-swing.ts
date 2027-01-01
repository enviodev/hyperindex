import * as THREE from "three";
import { clamp, smoothstep } from "../engine/math.ts";
import { TAG } from "./hall-plan.ts";
import { line } from "./line.ts";
import { CRUISE } from "./pace.ts";
import { hasTwoFaces, tagOf } from "./tag-label.ts";
import type { ThingRecord, Tunnel } from "./tunnel.ts";

/** How much larger a tag is once it has swung out, how near to the middle of the line any of it gets, where the wagon ends at 0.95 m, and how much lower it hangs: flat things on the shelf are seen over it, and the board isn't in its way when it turns over. */
export const OUT = { size: 1.8, clearOf: 1.1, lower: 0.1 };
/** Seconds of each part of the act. A lamp may be off a tag for `forgives` before that goes home, and it is at home for `rests` before it comes out again. */
export const ACT = { out: 0.35, flip: 0.32, home: 0.5, forgives: 1.2, rests: 3 };
/** Seconds that a title waits before the punchline: by its letters, and longer while it is still too far away to be read easily. */
export const REST = { always: 0.75, letter: 0.03, least: 1, most: 1.6, whileSmall: 1.8 };
/** A tag that swings out rocks on its string: radians at first, seconds from one side to the other and back, and until it hangs still. */
const ROCKS = { by: 0.15, there: 0.7, still: 1.05 };
/** Radians between the lamp and what it is on, and what is in its light at all. */
const [ON_IT, IN_ITS_LIGHT] = [8, 15].map(THREE.MathUtils.degToRad) as [number, number];
/** Heights of letters in the window, in pixels of a page: from which on it is worth swinging out, from which on they can be read in a picture that turns to them, and from which on they are easily read. */
const LETTERS = { begins: 7, inTheMiddle: 9, easy: 11 };
/** What a calm reader needs for a punchline: seconds to find it, and for each word. Whoever goes on to the next tag still gets `hurried`, a tag that nobody points at comes out only if there is `calm` for it, and whoever stands where it stays small isn't made to wait for ever. */
const READS = { finds: 0.5, word: 0.3, hurried: 1, calm: 1.5, atMost: 6 };
/** Seconds between two looks at whether something stands before a tag, and for how long the answer to one holds. */
const LOOKS = { every: 0.2, hold: 0.8 };
/** Metres of the way before a tag leaves the picture, in which it goes home, and how far ahead anybody asks about that. */
const LEAVES = { before: 0.4, asked: 12, step: 0.5 };
/** Metres before a tag up to which a view that turns to it by itself has all of it. From there on that would have to turn faster than anybody likes. */
const TURNS_UNTIL = 4;
/** Seconds that such a view may still be on its way to a tag that has turned over. */
const TURNS_LATE = 0.3;
/** Metres a second that the wagon still gains meanwhile, if the story holds it back. */
const FASTER_BY = 0.3;

const easyFor = ({ turnsToTags }: Pick<Onlooker, "turnsToTags">): number => (turnsToTags ? LETTERS.inTheMiddle : LETTERS.easy);
export const restFor = (title: string): number => clamp(REST.always + REST.letter * title.length, REST.least, REST.most);
export const readsFor = (text: string): number => READS.finds + READS.word * text.split(/\s+/).length;

/** How far out it is, how far it leans, and how far it has turned over: past a half, the punchline is what is seen. */
export interface Act {
  out: number;
  lean: number;
  over: number;
}
/** `seconds` since it began to swing out, and `flips` how long after that it begins to turn over. Null: it doesn't turn. */
export function actAt(seconds: number, flips: number | null, isStill = false): Act {
  const over = flips === null ? 0 : clamp((seconds - flips) / ACT.flip, 0, 1);
  if (isStill) return { out: 1, lean: 0, over: flips !== null && seconds >= flips ? 1 : 0 };
  return { out: 1 - (1 - clamp(seconds / ACT.out, 0, 1)) ** 3, lean: ROCKS.by * Math.sin((2 * Math.PI * seconds) / ROCKS.there) * Math.max(0, 1 - seconds / ROCKS.still) ** 2, over: smoothstep(0, 1, over) };
}

const [position, scale, center, right, up, towards, corner] = Array.from({ length: 7 }, () => new THREE.Vector3()) as [THREE.Vector3, THREE.Vector3, THREE.Vector3, THREE.Vector3, THREE.Vector3, THREE.Vector3, THREE.Vector3];
const [turn, facing, little] = [new THREE.Quaternion(), new THREE.Quaternion(), new THREE.Quaternion()];
const [basis, wouldBe] = [new THREE.Matrix4(), new THREE.Matrix4()];
const ALL_OUT: Act = { out: 1, lean: 0, over: 0 };
const CORNERS = [-1, 1].flatMap((x) => [-1, 1].map((y) => new THREE.Vector3((x * TAG.width) / 2, (y * TAG.height) / 2, 0)));
/** Metres from the middle of the line to the nearest corner, on the side where it hangs. */
const nearestTo = (tag: THREE.Matrix4, side: -1 | 1): number => Math.min(...CORNERS.map((at) => side * corner.copy(at).applyMatrix4(tag).x));

/** Where a tag is that hangs at `home`, in the middle of its act. It grows downwards, and turns to `eye`: both in line space, as if the line went on straight from the tag. */
export function poseOfTag(home: THREE.Matrix4, { side, eye, act: { out, lean, over } }: { side: -1 | 1; eye: THREE.Vector3; act: Act }, into: THREE.Matrix4): THREE.Matrix4 {
  home.decompose(position, turn, scale);
  if (out <= 0 && (over <= 0 || over >= 1)) return into.copy(home);
  const size = 1 + (OUT.size - 1) * out;
  center.set(side * (OUT.clearOf + (TAG.width * OUT.size) / 2), position.y - ((OUT.size - 1) * TAG.height) / 2 - OUT.lower, position.z);
  towards.copy(eye).sub(center).normalize();
  right.set(towards.z, 0, -towards.x).normalize();
  up.crossVectors(towards, right);
  facing.setFromRotationMatrix(basis.makeBasis(right, up, towards));
  // As near to the wagon as it may come, whichever way it has been turned.
  center.x = side * (OUT.clearOf + (TAG.width * OUT.size * right.x) / 2);
  position.lerp(center, out);
  turn.slerp(facing, out).multiply(little.setFromAxisAngle(corner.set(0, 0, 1), -side * lean * out));
  // What was behind it comes up the right way round.
  if (over > 0 && over < 1) turn.multiply(little.setFromAxisAngle(corner.set(1, 0, 0), (over < 0.5 ? over : over - 1) * Math.PI));
  into.compose(position, turn, scale.setScalar(size));
  const missing = OUT.clearOf - nearestTo(into, side);
  if (out > 0 && missing > 0) into.elements[12]! += side * missing;
  return into;
}

interface Swing {
  record: ThingRecord;
  home: THREE.Matrix4;
  /** Since it began to swing out. */
  seconds: number;
  /** When it turns over, once that is known. */
  flips: number | null;
  /** Since it began to go home, and how far out it was then. Null: it is out. */
  goesHome: { since: number; from: number } | null;
  /** A finger stays on it, and the view has come close: it turns over where it hangs, or it would swing out of the picture and away from under the finger. */
  isInPlace: boolean;
  /** The lamp is on another by now. This one finishes what it has begun. */
  isHurried: boolean;
  /** Seconds that the lamp has been off it, and in which its punchline could be read. */
  offFor: number;
  readFor: number;
}
/** What somebody in the wagon sees, and what they are doing. */
export interface Onlooker {
  /** The camera in the world that the picture is drawn with, and the height of the picture in pixels of a page. */
  camera: THREE.PerspectiveCamera;
  height: number;
  /** Something else has the hands or the eyes. */
  isBusy: boolean;
  /** A piece of the story is being told: then only a tag that somebody points at swings out. */
  isListening: boolean;
  isStill: boolean;
  /** Radians between the lamp and a place in line space. */
  lampFrom(at: THREE.Vector3): number;
  /** Whether nothing stands before a tag: a note on its stick, or a toy that lies there. That is a lot of work, and is asked seldom. */
  sees(tag: THREE.Matrix4): boolean;
  /** The tag that somebody leans in to. */
  leansTo: unknown;
  /** The view is narrow: what can't be read to its end in it doesn't come out at all. */
  isNarrow: boolean;
  /** Nobody has turned it to where it looks. */
  isLed: boolean;
  /** It turns to whatever comes out. In every hall one tag does that without being pointed at. */
  turnsToTags: boolean;
  /** The one that a finger stays on. */
  holds: ThingRecord | null;
  /** Of the wagon, in metres a second. */
  speed: number;
  /** It goes as slowly as something is told. */
  isHeldBack: boolean;
}

/**
 * Tags in the light swing out one at a time, wait, and turn over for the punchline. That side stays up. Only this moves a tag, and only
 * `Shelves` moves the thing that it belongs to.
 */
export class TagSwings {
  /** The punchline has come up. */
  onPunchline: ((record: ThingRecord) => void) | null = null;
  /** Too late for the punchline of one that was to wait for it. All of the tag is still in the picture. */
  onMissed: ((record: ThingRecord) => void) | null = null;
  private readonly tunnel: Tunnel;
  private readonly swings: Swing[] = [];
  /** At home again, for so many seconds. */
  private readonly rested = new Map<ThingRecord, number>();
  /** Since something was last looked for before each, and whether there was nothing. */
  private readonly sights = new Map<ThingRecord, { age: number; isClear: boolean }>();
  /** Halls in which one has come out for a view that turns to it. */
  private readonly shownIn = new Set<number>();
  private looked = 0;
  /** As of the last picture. */
  private onlooker: Onlooker | null = null;
  /** Seconds in which their titles could be read where they hang. */
  private readonly titleSeen = new Map<ThingRecord, number>();
  /** Those whose things wait for a punchline. */
  private readonly waiting = new Set<ThingRecord>();

  constructor(tunnel: Tunnel) {
    this.tunnel = tunnel;
  }
  /** The one that is out, or on its way there. */
  get out(): ThingRecord | null {
    return this.isOut?.record ?? null;
  }
  /** One has come out by itself. */
  get hasShown(): boolean {
    return this.shownIn.size > 0;
  }
  private get isOut(): Swing | undefined {
    return this.swings.find(({ goesHome, isHurried }) => !goesHome && !isHurried);
  }

  /** Something has been read. True: its thing waits, and either `onPunchline` or `onMissed` tells when it is over. */
  letsWait(record: ThingRecord): boolean {
    const { onlooker } = this;
    if (!hasTwoFaces(record.data) || record.face === 1 || !onlooker || onlooker.isBusy) return false;
    const waits = this.out === record || this.mayTurn(record, onlooker);
    if (waits) this.waiting.add(record);
    return waits;
  }
  /** It isn't near enough yet, or there is still time. */
  private mayTurn(record: ThingRecord, onlooker: Onlooker): boolean {
    return onlooker.holds === record || this.pixelsOf(record, 0, onlooker) < LETTERS.begins || this.isWorthIt(record, true, onlooker);
  }
  /** `near` are the records that could be meant. */
  update(dt: number, near: Iterable<ThingRecord>, onlooker: Onlooker): void {
    this.onlooker = onlooker;
    if (this.tunnel.falls) return;
    this.looked += dt;
    for (const sight of this.sights.values()) sight.age += dt;
    for (const [record, seconds] of this.rested) seconds > ACT.rests ? this.rested.delete(record) : this.rested.set(record, seconds + dt);
    for (const swing of [...this.swings]) this.goOn(swing, dt, onlooker);
    for (const record of this.waiting) {
      if (this.swings.some((swing) => swing.record === record && (!swing.goesHome || swing.flips !== null)) || !isInPicture(record.tag, onlooker.camera) || this.mayTurn(record, onlooker)) continue;
      this.waiting.delete(record);
      this.onMissed?.(record);
    }
    if (onlooker.isBusy) return this.swings.forEach((swing) => this.goHome(swing));
    const { isOut } = this, { holds } = onlooker;
    // Nobody who holds one wants to see another.
    if (holds) {
      for (const swing of this.swings) if (swing.record !== holds) swing === isOut ? this.hurry(swing) : this.goHome(swing);
      if (hasTwoFaces(holds.data) && holds.face === 0 && !this.swings.some(({ record }) => record === holds)) this.begin(holds, true);
      return;
    }
    let meant: { record: ThingRecord; angle: number } | null = null, next: ThingRecord | null = null;
    for (const record of near) {
      if (!hasTwoFaces(record.data) || this.swings.some((swing) => swing.record === record)) continue;
      const angle = this.angleTo(record, onlooker);
      if (record.face === 0 && this.pixelsOf(record, 0, onlooker, 1) >= LETTERS.easy && isInPicture(record.tag, onlooker.camera) && this.isClear(record, onlooker)) this.titleSeen.set(record, this.titleSeenOf(record) + dt);
      const isMeant = angle < ON_IT && record.read;
      const isOffered = onlooker.turnsToTags ? !this.shownIn.has(record.hall) : record.read || angle < IN_ITS_LIGHT;
      if (this.rested.has(record) || !(isMeant || (record.face === 0 && isOffered)) || !this.isWorthIt(record, isMeant, onlooker) || !this.isClear(record, onlooker)) continue;
      if (isMeant && angle < (meant?.angle ?? Infinity)) meant = { record, angle };
      // The one that will be gone first.
      if (record.face === 0 && record.position.z > (next?.position.z ?? -Infinity)) next = record;
    }
    if (meant && (!isOut || this.angleTo(isOut.record, onlooker) > ON_IT)) {
      for (const swing of this.swings) swing === isOut ? this.hurry(swing) : this.goHome(swing);
      this.begin(meant.record);
    } else if (next && !isOut && !onlooker.isListening) {
      this.shownIn.add(next.hall);
      this.begin(next);
    }
  }

  private begin(record: ThingRecord, isInPlace = false): void {
    this.swings.push({ record, home: record.tag.clone(), isInPlace, seconds: 0, flips: null, goesHome: null, isHurried: false, offFor: 0, readFor: 0 });
  }
  private hurry(swing: Swing): void {
    if (swing.record.face === 1 && swing.readFor >= READS.hurried) return this.goHome(swing);
    swing.isHurried = true;
    if (swing.record.face === 0) swing.flips ??= Math.max(swing.seconds, ACT.out + REST.least);
  }
  private goHome(swing: Swing): void {
    if (swing.goesHome) return;
    swing.goesHome = { since: 0, from: swing.isInPlace ? 0 : actAt(swing.seconds, null).out };
  }
  private goOn(swing: Swing, dt: number, onlooker: Onlooker): void {
    const { record, home } = swing;
    swing.seconds += dt;
    if (swing.goesHome) swing.goesHome.since += dt;
    const left = !swing.goesHome ? 1 : onlooker.isStill ? 0 : 1 - smoothstep(0, ACT.home, swing.goesHome.since);
    if (left <= 0) {
      record.tag.copy(home);
      this.tunnel.showTag(record, null);
      this.swings.splice(this.swings.indexOf(swing), 1);
      this.rested.set(record, 0);
      return;
    }
    if (record.face === 0 && swing.flips === null && !swing.goesHome && this.isTimeForPunchline(swing, onlooker)) swing.flips = swing.seconds;
    const act = actAt(swing.seconds, swing.flips, onlooker.isStill);
    if (swing.isInPlace) act.out = act.lean = 0;
    // Whoever is sent home while turning over goes on doing that.
    if (swing.goesHome) act.out = swing.goesHome.from * left;
    if (act.over >= 0.5 && record.face === 0) {
      record.face = 1;
      this.waiting.delete(record);
      this.onPunchline?.(record);
    }
    const eye = eyeFrom(onlooker.camera, home);
    poseOfTag(home, { side: record.bay.side, eye, act }, record.tag);
    this.tunnel.showTag(record, swing.isInPlace ? null : eye);
    if (!swing.goesHome && this.isDone(swing, dt, onlooker)) this.goHome(swing);
  }
  private isTimeForPunchline({ record, seconds, isInPlace }: Swing, onlooker: Onlooker): boolean {
    const { title, under } = tagOf(record.data)!, rested = seconds - (onlooker.isStill || isInPlace ? 0 : ACT.out);
    if (rested >= REST.whileSmall || (rested >= restFor(title) && this.pixelsOf(record, 0, onlooker, isInPlace ? 1 : OUT.size) >= easyFor(onlooker))) return true;
    // It won't be in the picture for long, and its title may have been read before anybody pointed at it.
    const left = this.secondsLeft(record.tag, onlooker) - ACT.flip;
    return rested >= 0 && rested + this.titleSeenOf(record) >= REST.least && left < readsFor(under) && left >= READS.hurried;
  }
  private isDone(swing: Swing, dt: number, onlooker: Onlooker): boolean {
    const { record } = swing, isLeantTo = onlooker.leansTo === record.tag || onlooker.holds === record;
    // The finger has gone, and there is nothing to bring home.
    if (swing.isInPlace && !isLeantTo) return true;
    if (!isLeantTo && this.isLeaving(record.tag, onlooker)) return true;
    swing.offFor = isLeantTo || this.angleTo(record, onlooker) < ON_IT ? 0 : swing.offFor + dt;
    if (record.face === 0) return false;
    if (this.pixelsOf(record, 1, onlooker) >= (swing.isHurried ? LETTERS.begins : easyFor(onlooker)) && this.isClear(record, onlooker)) swing.readFor += dt;
    if (swing.isHurried) return swing.readFor >= READS.hurried;
    return swing.offFor > ACT.forgives && (swing.readFor >= readsFor(tagOf(record.data)!.under) || swing.seconds > READS.atMost);
  }
  /** With one more look, if it is time for that. */
  private isClear(record: ThingRecord, { sees, leansTo }: Onlooker): boolean {
    if (leansTo === record.tag) return true;
    const known = this.sights.get(record);
    if ((known && known.age < LOOKS.hold) || this.looked < LOOKS.every) return known?.isClear ?? false;
    this.looked = 0;
    const isClear = sees(record.tag);
    this.sights.set(record, { age: 0, isClear });
    return isClear;
  }
  private titleSeenOf(record: ThingRecord): number {
    return this.titleSeen.get(record) ?? 0;
  }
  private angleTo({ tag }: ThingRecord, { lampFrom, leansTo, isLed }: Onlooker): number {
    if (leansTo === tag) return 0;
    // The lamp goes where the view turns, and nobody has pointed it there.
    return isLed ? Infinity : lampFrom(center.setFromMatrixPosition(tag));
  }
  /** Large enough to be read soon, and in the picture for long enough. */
  private isWorthIt(record: ThingRecord, isMeant: boolean, onlooker: Onlooker): boolean {
    if (onlooker.leansTo === record.tag) return true;
    if (this.pixelsOf(record, record.face, onlooker) < LETTERS.begins) return false;
    const waits = record.face === 1 ? 0 : Math.max(0, REST.least - this.titleSeenOf(record)) + ACT.flip;
    const left = this.secondsLeft(poseOfTag(record.tag, { side: record.bay.side, eye: eyeFrom(onlooker.camera, record.tag), act: ALL_OUT }, wouldBe), onlooker), reads = readsFor(tagOf(record.data)!.under);
    if (!onlooker.isNarrow) return left >= ACT.out + waits + (isMeant ? READS.hurried : Math.min(reads, READS.calm));
    const turned = ACT.out + waits + TURNS_LATE;
    return this.secondsUntilLarge(record, onlooker) <= turned && left >= turned + reads;
  }
  /** Metres a second that it may soon go. */
  private soonAt({ speed, isNarrow, isHeldBack }: Onlooker): number {
    if (!isNarrow || speed <= 0) return speed;
    return isHeldBack ? Math.min(CRUISE, speed + FASTER_BY) : CRUISE;
  }
  private isLeaving(tag: THREE.Matrix4, { camera, turnsToTags }: Onlooker): boolean {
    return turnsToTags ? aheadOf(tag, camera) < TURNS_UNTIL : !isInPicture(tag, camera, LEAVES.before);
  }
  /** For how long all of a tag will still be in the picture, if the wagon goes on like this and nobody turns round. */
  private secondsLeft(tag: THREE.Matrix4, onlooker: Onlooker): number {
    const { camera, turnsToTags } = onlooker, speed = this.soonAt(onlooker);
    let metres = 0;
    if (turnsToTags) metres = Math.max(0, aheadOf(tag, camera) - TURNS_UNTIL);
    else while (metres < LEAVES.asked && isInPicture(tag, camera, metres + LEAVES.before)) metres += LEAVES.step;
    return metres === 0 ? 0 : speed > 0 ? metres / speed : Infinity;
  }
  /** Until its punchline can be read in a narrow picture. */
  private secondsUntilLarge(record: ThingRecord, onlooker: Onlooker): number {
    const metres = aheadOf(record.tag, onlooker.camera) * (1 - this.pixelsOf(record, 1, onlooker) / LETTERS.inTheMiddle);
    return metres <= 0 ? 0 : onlooker.speed > 0 ? metres / onlooker.speed : Infinity;
  }
  /** How high its letters are in the window once it is out, or whatever size it has. */
  private pixelsOf(record: ThingRecord, face: 0 | 1, { camera, height }: Onlooker, size = OUT.size): number {
    const metres = this.tunnel.lettersOf(record, face) * size;
    const away = -line.toWorld(center.setFromMatrixPosition(record.tag), center).applyMatrix4(camera.matrixWorldInverse).z;
    return away <= 0 ? 0 : (metres * camera.projectionMatrix.elements[5]! * height) / 2 / away;
  }
}

/** Metres along the line. */
const aheadOf = (tag: THREE.Matrix4, camera: THREE.Camera): number => eyeFrom(camera, tag).z - tag.elements[14]!;
/** Where the eyes are, for something at `home`, as if the line went on straight from there. */
function eyeFrom(camera: THREE.Camera, home: THREE.Matrix4): THREE.Vector3 {
  const z = home.elements[14]!;
  const eye = new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld).applyMatrix4(line.frame(z, basis).invert());
  return eye.setZ(eye.z + z);
}
/** Whether all of a tag is in the picture, and still will be so many metres further on. */
export function isInPicture(tag: THREE.Matrix4, camera: THREE.Camera, on = 0): boolean {
  return CORNERS.every((at) => {
    corner.copy(at).applyMatrix4(tag);
    corner.z += on;
    const { x, y, z } = line.toWorld(corner, corner).project(camera);
    return Math.abs(x) <= 1 && Math.abs(y) <= 1 && z < 1;
  });
}
