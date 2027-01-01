import * as THREE from "three";
import { type Frame, frameAround, smallestAt } from "../engine/closer.ts";
import { approach, clamp } from "../engine/math.ts";
import type { Readable } from "../play/hands.ts";
import { TAG } from "../world/hall-plan.ts";
import { HALL_LENGTH } from "../world/hall-light.ts";
import { line } from "../world/line.ts";
import { tagOf } from "../world/tag-label.ts";
import { bayZ, NOTE, type ThingRecord } from "../world/tunnel.ts";
import type { Gap } from "../world/daylight.ts";
import { looksStraightAt } from "./looked-at.ts";
import { PlainSight } from "./plain-sight.ts";
import type { Ride } from "./ride.ts";
import { TrailingLight } from "./trailing-light.ts";

/** Metres to the furthest thing that the lamp can point at. */
const REACH = 23;
/** Seconds that the lamp has to be on a thing. */
const DWELL = 0.2;
/** What the hall's lamp shines at while the wagon stands for a job, of what it can: it is close. */
const AT_WORK = 0.75;
/** Metres from the driver's eyes to the front of the wagon, and from its middle to its side. The lamp can't shine on what is in there. */
const WAGON = { front: 2, side: 0.95 };
/** How fast the lamp goes over from what is near to what is far. There in a twentieth of a second. */
const LAMP_TURNS = 60;
/** Metres to the furthest hole that somebody looks out of, and not just at. */
const LOOKS_OUT_WITHIN = 14;
/** Halves of the height of the picture between a finger and the thing that it is still on. */
const BESIDE_FINGER = 0.1;
/** Halves of the picture that a finger goes before it is on something else. */
const SLIDES_OFF = 0.14;
/** The middle of what a note says, and how near to the middle of a tag a pointer is on it. */
const NOTE_READ = { y: 1.7, radius: 0.65 };
const TAG_RADIUS = 0.16;
/** On a short line the first hall may be an empty box, with nothing in it to learn on. */
const HALLS_OF_LESSON = 3;
const MIDDLE = { x: 0, y: 0 };
const scratchEuler = new THREE.Euler();
/** Somebody who breaks a wall makes a new list of holes, and the old ones are still where they were. */
const gapId = ({ side, z }: Gap) => `hole ${side} ${z}`;

/** What the lamp of the wagon is on, and what comes of that: things are read by it. */
export class ByLamp {
  /** Where it shines, in line space. */
  readonly point = new THREE.Vector3(0, 1.5, -12);
  /** The thing that it points at, and else the hole that it points out of. */
  aimedAt: { thing: THREE.Vector3 | null; gap: Gap | null } = { thing: null, gap: null };
  private readonly ride: Ride;
  /** Metres from the eyes to there. */
  private reaches = 12;
  /** The tag that a finger stays on. */
  private heldOn: { record: ThingRecord; finger: { x: number; y: number } } | null = null;
  /** The tag that one has come down on, until it is known what that finger does. */
  private cameDownOn: ThingRecord | null = null;
  private readonly ray = new THREE.Raycaster();
  private readonly light = new TrailingLight();
  private readonly plainSight: PlainSight;
  /** For both ends of a tag. */
  private readonly endsInSight: readonly PlainSight[];
  /** Somebody aboard has never held it. */
  private readonly teaches: boolean;
  private isLesson = false;

  constructor(ride: Ride, { teaches }: { teaches: boolean }) {
    this.ride = ride;
    this.teaches = teaches;
    this.plainSight = new PlainSight(ride.scene, [ride.cart.group]);
    this.endsInSight = [-1, 1].map(() => new PlainSight(ride.scene, [ride.cart.group]));
  }
  update(dt: number): void {
    this.plainSight.update(dt);
    for (const sight of this.endsInSight) sight.update(dt);
  }

  // ---- Where it points ----

  /** The lamp shines exactly at what the pointer is on, as it is seen, so this looks along the bent line. */
  aim(dt: number): void {
    const { ride, ray: { ray } } = this;
    const { view, cart, tunnel, ending, services: { input, gfx } } = ride;
    line.seeThrough(ride.camera, gfx.camera);
    const eye = scratchEuler.setFromQuaternion(ride.camera.quaternion, "YXZ");
    this.light.update(dt, { eye: { yaw: eye.y, pitch: eye.x }, half: view.half, goal: !view.isFingerMeant ? MIDDLE : this.heldOn ? this.inPicture(this.heldOn.record.position) : input.finger, isBusy: !input.byTouch || view.isFingerBusy, isHeld: view.touch.does === "stays", isStill: gfx.reducedMotion });
    this.ray.setFromCamera(new THREE.Vector2(this.light.at.x, this.light.at.y), gfx.camera);
    cart.pointing.copy(ray);
    const wallAtTheEnd = ending.stopShort > 0 ? tunnel.endZ - (ending.depth ?? 0) : -Infinity;
    line.march(ray, ride.z, 21, ({ x, y, z }) => Math.abs(x) > tunnel.style.wall || y < 0.1 || y > 3.7 || z < wallAtTheEnd, this.point);
    let nearest = 0.075;
    /** That has been read is no reason to look away. */
    let thing: THREE.Vector3 | null = null;
    const to = new THREE.Vector3();
    for (const { position } of [...this.targets(), ...ride.spots]) {
      line.toWorld(position, to).sub(ray.origin);
      const distance = to.length();
      if (distance > REACH || to.dot(ray.direction) < 2.2) continue;
      const angle = to.divideScalar(distance).angleTo(ray.direction);
      if (angle < nearest) [nearest, thing] = [angle, position];
    }
    const gap = ride.daylight.gapAt(this.point);
    this.aimedAt = { thing, gap: thing ? null : gap };
    this.shineOnWhatIsSeen(gap !== null, dt);
  }
  /**
   * The lamp hangs beside the eyes, so it has to know how far away that is which the pointer is on, or its light would lie
   * beside it. Until that has been drawn it is the wall behind, and so it is for what is carried and for the wagon itself.
   */
  private shineOnWhatIsSeen(isHole: boolean, dt: number): void {
    const { ride, ray: { ray } } = this;
    const { hands, z, services: { gfx } } = ride;
    const toWall = line.toWorld(this.point).distanceTo(ray.origin);
    let along = hands.held?.verb === "carry" ? toWall : (gfx.metresAlong(ray) ?? toWall);
    // What is outside is too far for the lamp, and all there is to see of its light is the rim of the hole.
    if (isHole) along = Math.min(along, toWall);
    const at = line.toLine(ray.at(along, new THREE.Vector3()), z - along);
    const isOnWagon = Math.abs(at.x) < WAGON.side && Math.abs(at.z - ride.camera.position.z) < WAGON.front;
    if (isOnWagon) along = toWall;
    // Where one thing ends and the next is further away, the light goes over in a moment and doesn't jump.
    this.reaches = 1 / approach(1 / this.reaches, 1 / along, LAMP_TURNS, dt);
    line.toLine(ray.at(this.reaches, at), z - this.reaches, this.point);
  }
  /** Radians between where it points and a place in line space. */
  angleTo(at: THREE.Vector3): number {
    const { origin, direction } = this.ray.ray;
    return line.toWorld(at, new THREE.Vector3()).sub(origin).angleTo(direction);
  }
  /** Whether nothing stands between the eyes and a tag. All of it is in line space. It is a lot of work, so nobody asks for more than a few in a second. */
  seesTag(tag: THREE.Matrix4): boolean {
    return this.endsInSight.every((sight, end) => sight.sees(this.ride.camera.position, new THREE.Vector3((end - 0.5) * TAG.width * 0.8, 0, 0).applyMatrix4(tag), 0));
  }
  /** Whether somebody looks straight at a thing in line space: not past it, not at what stands before it, and not in a hurry. */
  looksAt(at: THREE.Vector3, radius: number): boolean {
    const { ride, ray: { ray: { origin, direction } } } = this;
    if (ride.fast) return false;
    const middle = ride.services.gfx.camera.getWorldDirection(new THREE.Vector3());
    // A finger that slides or has let go points nowhere, and there are only the eyes.
    const lamp = ride.view.isFingerMeant ? direction : middle;
    return looksStraightAt({ eye: origin, lamp, middle, isNarrow: ride.isNarrow }, line.toWorld(at), radius) && this.plainSight.sees(ride.camera.position, at, radius);
  }
  private inPicture(at: THREE.Vector3): { x: number; y: number } {
    const { x, y } = line.toWorld(at, new THREE.Vector3()).project(this.ride.services.gfx.camera);
    return { x: clamp(x, -1, 1), y: clamp(y, -1, 1) };
  }

  // ---- What there is to read ----

  /** The things of this hall and the next two. */
  *targets(): Generator<ThingRecord> {
    const { hallIndex, tunnel } = this.ride;
    for (let i = hallIndex; i <= hallIndex + 2; i++) yield* tunnel.halls[i]?.records ?? [];
  }
  /** The tag that a finger stays on, in the last picture. The view may bring it in from the edge, away from under the finger, and it is still the one that is meant. */
  wordsHeldOn(): Frame | null {
    const { ride } = this;
    const { finger } = ride.services.input;
    const { does } = ride.view.touch;
    if (does === "touches") this.cameDownOn ??= this.tagUnderFinger() ?? null;
    if (does !== "stays") this.heldOn = null;
    // The wagon rolls on while nobody knows yet whether the finger stays.
    else if (this.cameDownOn) this.heldOn = { record: this.cameDownOn, finger: { x: finger.x, y: finger.y } };
    else if (!this.heldOn || Math.hypot(finger.x - this.heldOn.finger.x, finger.y - this.heldOn.finger.y) > SLIDES_OFF) {
      const record = this.tagUnderFinger();
      this.heldOn = record ? { record, finger: { x: finger.x, y: finger.y } } : null;
    }
    if (does !== "touches") this.cameDownOn = null;
    return this.heldOn && this.frameOfTag(this.heldOn.record);
  }
  get heldTag(): ThingRecord | null {
    return this.heldOn?.record ?? null;
  }
  /** Where that is, in line space. */
  get heldAt(): THREE.Vector3 | null {
    return this.heldTag?.position ?? null;
  }
  /** A finger that has only just come down is on a tag. */
  get isOnWords(): boolean {
    return this.tagUnderFinger() !== undefined;
  }
  private tagUnderFinger(): ThingRecord | undefined {
    const { ride } = this;
    const { finger } = ride.services.input;
    const tagged = ride.tunnel.halls.flatMap(({ records }) => records).filter(({ data }) => tagOf(data));
    const away = ({ position }: ThingRecord) => position.distanceTo(ride.camera.position);
    const isUnderFinger = (record: ThingRecord) => {
      const frame = this.frameOfTag(record);
      return frame !== null && smallestAt([frame], finger) !== null;
    };
    const isSeen = ({ position }: ThingRecord) => this.plainSight.sees(ride.camera.position, position, TAG.width / 2);
    // A finger may be on the thing that the tag belongs to. Where the lamp is says nothing: it is still on its way there.
    const isBesideFinger = (record: ThingRecord) => {
      const { x, y } = this.inPicture(record.position);
      return this.frameOfTag(record) !== null && Math.hypot((x - finger.x) * ride.camera.aspect, y - finger.y) < BESIDE_FINGER;
    };
    const byDistance = (one: ThingRecord, other: ThingRecord) => away(one) - away(other);
    const meant = [...tagged.filter(isUnderFinger).sort(byDistance), ...tagged.filter(isBesideFinger).sort(byDistance)];
    return meant.find(isSeen);
  }
  private frameOfTag(record: ThingRecord): Frame | null {
    const { camera, services } = this.ride;
    if (record.position.distanceTo(camera.position) > REACH) return null;
    const corners = [-1, 1].flatMap((right) => [-1, 1].map((up) => line.toWorld(new THREE.Vector3((right * TAG.width) / 2, (up * TAG.height) / 2, 0).applyMatrix4(record.tag))));
    return frameAround(record, corners, services.gfx.camera);
  }
  /** What there is to read with one's own eyes: notes, and the tags of things. */
  *readables(): Generator<Readable> {
    const { hallIndex, tunnel, z } = this.ride;
    for (let hall = hallIndex; hall <= hallIndex + 1; hall++) {
      if (tunnel.halls[hall]) for (const { side, bay } of tunnel.notesIn(hall)) yield { id: `note ${hall} ${side} ${bay}`, at: new THREE.Vector3(side * NOTE.x, NOTE_READ.y, -hall * HALL_LENGTH - bayZ(bay)), radius: NOTE_READ.radius };
    }
    for (const { tag } of this.targets()) yield this.readableOf(tag);
    const { gap } = this.aimedAt;
    if (gap && gap.side !== 0 && z - gap.z < LOOKS_OUT_WITHIN) yield { id: gapId(gap), at: new THREE.Vector3(gap.x, gap.y, gap.z), radius: Math.hypot(gap.width, gap.height) / 2, isOutside: true };
  }
  /** It swings out under the eyes of whoever leans in to it, and they go with it and want to see all of it. */
  private readableOf(tag: THREE.Matrix4): Readable {
    const { hands } = this.ride;
    return {
      id: tag,
      get at() {
        return new THREE.Vector3().setFromMatrixPosition(tag);
      },
      get radius() {
        return (hands.leaningTo?.id === tag ? TAG.width / 2 : TAG_RADIUS) * tag.getMaxScaleOnAxis();
      },
    };
  }
  /** The ride is told of whatever the lamp has been on for long enough. */
  read(dt: number): void {
    const { ride } = this;
    const { cart, z, aboard } = ride;
    if (cart.power < 0.15) return;
    for (const record of this.targets()) {
      if (record.read) continue;
      const ahead = z - record.position.z;
      if (ahead < 0.6 || ahead > (aboard.oddOne?.reachOf(record.data) ?? REACH)) continue;
      const light = cart.lights(record.position);
      if (light > 0.12) {
        record.progress += (dt * (0.55 + light * 0.45)) / DWELL;
        if (record.progress >= 1) ride.read(record);
      } else record.progress = Math.max(0, record.progress - dt * 2);
    }
  }

  // ---- Learning and working by it ----

  /** Nobody knows yet what a lamp is for here: the first thing glows until it is lit. */
  teach(): void {
    const { ride, teaches } = this;
    const { hands, hallIndex } = ride;
    if (ride.chapterLook !== "genesis" && !teaches) return;
    const isLesson = ride.result.read === 0 && (teaches ? hallIndex < HALLS_OF_LESSON : hallIndex === this.firstThings);
    if (!isLesson && !this.isLesson) return;
    this.isLesson = isLesson;
    if (!isLesson) {
      hands.breathing = [];
      return;
    }
    const ahead = ride.hall.records.filter(({ position, thing }) => thing && ride.z - position.z > 1);
    // What somebody did, sooner than the pay for the box.
    const first = ahead.find(({ data }) => data.kind !== "reward") ?? ahead[0];
    const grip = first && ride.shelves.gripOf(first);
    hands.breathing = grip ? [grip] : [];
  }
  /** The first hall with anything to read in it. */
  private get firstThings(): number {
    return this.ride.tunnel.halls.findIndex(({ records }) => records.length > 0);
  }
  /** There is only the torch to work by here. */
  get staysDark(): boolean {
    return this.ride.chapterLook === "locks";
  }
  /** Somebody has left a light on where there is work to do. */
  lightTheJob(dt: number): void {
    const { hall, isStanding } = this.ride;
    if (!isStanding || this.staysDark) return;
    if (!hall.lit) {
      hall.lit = hall.powered = true;
      // Past the flicker of a lamp that has just been switched on.
      hall.since = 9;
      hall.goal = 0;
    }
    hall.goal = approach(hall.goal, hall.bright * AT_WORK, 1.6, dt);
  }
}
