import * as THREE from "three";
import { clamp } from "../engine/math.ts";
import { PRAISE } from "../play/quest.ts";
import { type Line, MORNING, type RideLines, type SceneAbout } from "../story/script.ts";
import { HALL_LENGTH } from "../world/hall-light.ts";
import { mayTakeAll } from "../world/tag-label.ts";
import { CRUISE, type Orders } from "./driving.ts";
import { FRIGHTENING_FROM, QUIET_RIDES } from "./looks-of-rides.ts";
import type { Ride } from "./ride.ts";
import type { Sight } from "./sights/sight.ts";
import { type Stop, stopFor } from "./stops.ts";
import { Storyteller } from "./storyteller.ts";
import { type Entry, type Sighting, ToldWhenSeen } from "./told-when-seen.ts";

/** Metres before a stop from which its scene is told of, so that the wagon need not dawdle there until all is said, and past it. */
const [TOLD_FROM, TOLD_UNTIL] = [13, 2.5];
/** Metres before it from which it is told of even if it isn't in the picture yet: somebody may be looking elsewhere. */
const TOLD_UNSEEN_FROM = 3;
/** Metres back from which somebody wants to be told once more. Less is only the wagon, which goes up to whatever is looked at. */
const WENT_BACK = 3;
/** Metres before a job from which its tray comes down, and somebody may say what is on it. */
const WORK_COMES_FROM = 13;
/** Metres that the last words stay up for, once the wagon goes on. */
const LEFT_UP_FOR = 5;
/** Seconds from one press to the next that make it two at once. */
const TWICE_WITHIN = 1;
/** Metres from the middle of a thing on a shelf to its edge. */
const RECORD_RADIUS = 0.2;
/** Metres ahead between which GM-9 glances at a scene that rushes by. */
const RUSHES_BY = { from: 12, to: 4 };
/** Radians beside the way ahead at which something is as far to the side as he looks. */
const BESIDE = 0.35;

const sceneId = ({ about, hall }: Pick<RideLines, "about" | "hall">) => `${hall} ${about}`;

/** GM-9 in the wagon: when he tells of what is beside the line, and what he does meanwhile. */
export class RideStoryteller {
  /** Decides what is said on the way. */
  readonly told: ToldWhenSeen;
  private readonly ride: Ride;
  private readonly storyteller = new Storyteller();
  /** What is told of by itself, once the wagon is there. */
  private readonly story: readonly Entry[];
  private readonly said = new Set<Line>();
  /** The scenes that were told since the wagon came to them, and how far on it has been since. Whoever goes back is told once more. */
  private readonly toldHere = new Map<string, number>();
  /** Where something was last said. */
  private saidAt = 0;
  private hasSaidGoodbye = false;
  private sincePoke = Infinity;

  constructor(ride: Ride, entries: readonly Entry[]) {
    this.ride = ride;
    this.story = entries.filter(({ kind }) => kind !== "remark");
    const { talk, save } = ride.services;
    this.told = new ToldWhenSeen(entries, {
      told: save,
      say: (said, isAboutThing) => {
        this.said.add(said[0]!);
        const scene = this.story.find(({ kind, lines }) => kind === "scene" && lines === said);
        if (scene) this.toldHere.set(sceneId(scene), ride.z);
        if (isAboutThing) talk.sayOfThing(said);
        else void talk.say(said);
      },
    });
  }
  /** Somebody has pressed him. He goes on with the story and only blinks, unless they press him twice: they have read it. */
  poke(): void {
    const { talk } = this.ride.services;
    if (talk.busy && (talk.isFreeForThings || this.sincePoke < TWICE_WITHIN)) talk.skip();
    else this.storyteller.poke();
    this.sincePoke = 0;
  }

  // ---- What he tells of ----

  /** Before anything else that may speak in this picture. */
  putAway(): void {
    const { ride } = this;
    const { talk } = ride.services;
    if (talk.busy) this.saidAt = ride.z;
    else if (Math.abs(ride.z - this.saidAt) > LEFT_UP_FOR) talk.goOn();
  }
  update(dt: number): void {
    this.sincePoke += dt;
    const { hasHandsFull, services: { talk } } = this.ride;
    this.told.update(dt, { isBusy: talk.busy || hasHandsFull, isResting: talk.isResting, isFreeForThings: talk.busy && talk.isFreeForThings && !hasHandsFull, find: (about, hall, isAsked) => this.find(about, hall, isAsked) });
  }
  /** Says something about what has just been touched or read, if nobody speaks and no scene is about to be told. */
  answer(lines: RideLines["lines"], onlyEver = false): void {
    const { hasHandsFull, temptations, services: { talk } } = this.ride;
    this.told.answer(lines, { isBusy: !talk.isFreeForThings || this.isSceneNext || hasHandsFull || temptations.some(({ isNear }) => isNear), onlyEver });
  }
  /** Where what he speaks of is, while he does, in line space. */
  get speaksOf(): THREE.Vector3 | null {
    return this.told.speaksOf(this.ride.services.talk.line);
  }
  /** The next scene within so many metres that nobody has been told of, and what there is to say about it. Nothing is told of what comes after a job or the mirror. */
  private sceneToCome(within: number): { at: THREE.Vector3; lines: readonly Line[] } | null {
    const { z } = this.ride;
    const until = Math.max(z - within, this.waitsAt);
    let next: { at: THREE.Vector3; lines: readonly Line[]; z: number } | null = null;
    for (const { about, hall, lines } of this.told.untoldScenes) {
      const { at, stop } = this.sceneAt(about, hall);
      if (at && stop && stop.z - z < TOLD_UNTIL && stop.z > until && (!next || stop.z > next.z)) next = { at, lines, z: stop.z };
    }
    return next;
  }
  /** What comes after a job tells how it ends, and nobody sees past the mirror. */
  private get waitsAt(): number {
    const { stopAt, dressingUp } = this.ride;
    return Math.max(stopAt ?? -Infinity, dressingUp?.stopAt ?? -Infinity);
  }
  /** Where a scene, or a place that is told of like one, is now, and the stop that it is told at. */
  private sceneAt(about: SceneAbout, hall: number): { at: THREE.Vector3 | null; stop: Stop | undefined } {
    const { sights, stops } = this.ride;
    // Some scenes go along with the wagon, so where one is now doesn't say which stop is its own.
    if (about === "scene") return { at: sights.map((one) => one.pointIn(hall)).find((point) => point) ?? null, stop: stops.find(({ id }) => id === `scene ${hall}`) };
    const at = new THREE.Vector3(about[0], about[1], -hall * HALL_LENGTH - about[2]);
    return { at, stop: stopFor(stops, at.z) };
  }
  /** The story goes first: a scene is told as soon as it has been quiet for long enough. */
  private get isSceneNext(): boolean {
    return this.sceneToCome(TOLD_FROM) !== null;
  }
  /** Where what a line is about is, from here. */
  private find(about: RideLines["about"], hall: number, isAsked: boolean): Sighting {
    const { hallIndex, byLamp, view, fast, z } = this.ride;
    if (about === undefined || about === "lamp") {
      if (hallIndex < hall) return { is: "ahead" };
      return hallIndex > hall + 1 ? { is: "past" } : { is: "lookedAt", at: null };
    }
    if (typeof about === "string" && about !== "scene") {
      if (!isAsked || hallIndex < hall) return { is: "ahead" };
      const lit = [...byLamp.targets()].find(({ position, data }) => data.kind === about && !data.thing && position === byLamp.aimedAt.thing && (about !== "approval" || mayTakeAll(data)));
      return lit && byLamp.looksAt(lit.position, RECORD_RADIUS) ? { is: "lookedAt", at: lit.position } : { is: "ahead" };
    }
    // It stays where it is, so whoever comes back to its stop finds it again.
    const { at, stop } = this.sceneAt(about, hall);
    const id = sceneId({ about, hall });
    const furthest = Math.min(z, this.toldHere.get(id) ?? -Infinity);
    if (this.toldHere.has(id)) this.toldHere.set(id, furthest);
    // Whoever only looks away hasn't gone, or they would be told the same again as soon as they look.
    if (z - furthest < WENT_BACK) return { is: "stop", at };
    const from = at && view.isInPicture(at) ? TOLD_FROM : TOLD_UNSEEN_FROM;
    if (at && stop && !fast && stop.z >= this.waitsAt && stop.z - z > -from && stop.z - z < TOLD_UNTIL) return { is: "stop", at };
    this.toldHere.delete(id);
    return { is: "ahead" };
  }
  /**
   * The speed carries the story. Somebody speaks of a thing that is still there to be looked at: the wagon mustn't run away
   * from it. And before a scene that is still to be told, it goes just so fast that the quiet and the whole of the telling fit in.
   */
  get tellsOf(): Orders["tellsOf"] {
    const { speaksOf, ride: { z, services: { talk } } } = this;
    const { secondsLeft, secondsUntilRested } = talk;
    if (speaksOf && z - speaksOf.z > -1) return { ahead: z - speaksOf.z, secondsLeft };
    const next = this.sceneToCome(Math.max(TOLD_FROM, CRUISE * secondsUntilRested));
    return next && { ahead: z - next.at.z, secondsLeft: secondsUntilRested + talk.secondsFor(next.lines) };
  }

  // ---- What he leaves room for ----

  /** What is being said is a part of the story, or else about a thing that somebody has turned to. */
  get says(): "story" | "remark" | null {
    const { talk } = this.ride.services;
    if (!talk.busy) return null;
    return talk.isFreeForThings ? "remark" : "story";
  }
  /** Seconds until somebody may speak without being asked, if the wagon goes on as fast as it usually does. Infinity: nobody has anything to say any more. */
  get untilStory(): number {
    const { z, speed, services: { talk } } = this.ride;
    const metres = Math.min(...[...this.speaksFrom()].map((place) => Math.max(0, z - place)));
    return Math.max(talk.secondsUntilRested, metres / Math.max(CRUISE, Math.abs(speed)));
  }
  /** Every place ahead, or here, from which somebody may begin to speak: a scene or a hall that is told of, the job, the mirror and the end of the line. */
  private *speaksFrom(): Generator<number> {
    const { story, said, toldHere, ride: { z, speed, hallIndex, quests, stopAt, dressingUp, end } } = this;
    // Going back, everything that has been told is ahead again.
    if (speed < 0) yield z;
    for (const { lines, about, hall, kind } of story) {
      if (kind !== "scene") {
        if (!said.has(lines[0]!) && hallIndex <= hall + 1) yield -hall * HALL_LENGTH;
        continue;
      }
      const { stop } = this.sceneAt(about as SceneAbout, hall);
      if (stop && stop.z - z < TOLD_UNTIL && !toldHere.has(sceneId({ about, hall }))) yield stop.z + TOLD_FROM;
    }
    if (quests.current?.job.stopAt === null) yield z;
    yield (stopAt ?? -Infinity) + WORK_COMES_FROM;
    yield dressingUp?.stopAt ?? -Infinity;
    yield end;
  }

  // ---- What he does ----

  private get rushingBy(): { thing: Sight; at: THREE.Vector3 } | null {
    const { fast, sights, z } = this.ride;
    if (!fast) return null;
    for (const thing of sights) {
      const at = thing.pointIn(thing.hall)!;
      if (z - at.z < RUSHES_BY.from && z - at.z > RUSHES_BY.to) return { thing, at };
    }
    return null;
  }
  moveGm9(dt: number): void {
    const { ride, speaksOf } = this;
    const { services: { talk, input }, camera: { position }, chapterLook } = ride;
    const sees = speaksOf ? { thing: speaksOf, at: speaksOf } : this.rushingBy;
    this.hasSaidGoodbye ||= talk.line !== null && MORNING.goodbye.includes(talk.line);
    const side = sees && clamp(Math.atan2(sees.at.x - position.x, position.z - sees.at.z) / BESIDE, -1, 1);
    ride.cart.wagon.gm9.update(dt, this.storyteller.update(dt, {
      line: talk.line,
      isBusy: talk.busy,
      isRemark: this.told.isRemark(talk.line),
      sees: sees && { thing: sees.thing, at: { side: side!, up: 1 - Math.abs(side!) } },
      isFrightening: ride.temptations.some(({ isFalling }) => isFalling),
      isApplauding: ride.quests.current?.step.id === PRAISE.id,
      untouchedFor: ride.hands.untouchedFor,
      looksTo: input.finger,
      isPaused: ride.isPaused,
      isQuiet: QUIET_RIDES.includes(chapterLook),
      isCloser: ride.hallIndex >= (FRIGHTENING_FROM[chapterLook] ?? Infinity),
      isGoodbye: this.hasSaidGoodbye,
    }));
  }
}
