import * as THREE from "three";
import { clamp } from "../engine/math.ts";
import { PRAISE } from "../play/quest.ts";
import { type Line, MORNING, type RideLines, type SceneAbout } from "../story/script.ts";
import { HALL_LENGTH } from "../world/hall-light.ts";
import { CRUISE } from "../world/pace.ts";
import { mayTakeAll } from "../world/tag-label.ts";
import type { Orders } from "./driving.ts";
import { FRIGHTENING_FROM, QUIET_RIDES } from "./looks-of-rides.ts";
import type { Ride } from "./ride.ts";
import { type Stop, stopFor } from "./stops.ts";
import { Storyteller } from "./storyteller.ts";
import { type Entry, type Sighting, ToldWhenSeen } from "./told-when-seen.ts";

/** Metres past a stop up to which its scene is still told of. */
const TOLD_UNTIL = 2.5;
/** Metres before it in which the last word is said, or else whatever it is about is still too small: test/model/told.late.ts measures that. */
const LAST_WORD_BY = 1;
/** Metres before it from which it is told of even if it isn't in the picture yet: somebody may be looking elsewhere. */
const TOLD_UNSEEN_FROM = 3;
/** Metres before a stop from which a head turns to its scene. */
const TURNS_FROM = 16;
/** Metres ahead at which what is told of is beside the picture, even for eyes that have turned to it. */
const BESIDE_PICTURE = 1.6;
/** Metres back from which somebody wants to be told once more. Less is only the wagon, which goes up to whatever is looked at. */
const WENT_BACK = 3;
/** Metres before a job from which its tray comes down, and somebody may say what is on it. */
const WORK_COMES_FROM = 13;
/** Metres that the last words stay up for, once the wagon goes on. */
const LEFT_UP_FOR = 5;
/** Seconds from one press to the next that make it two at once. */
const TWICE_WITHIN = 1;
/** Seconds of rolling before a scene in which nobody begins to speak of anything less. */
const SOON = 5;
/** Metres before a stop within which nothing holds up the telling. */
const NO_ROOM_WITHIN = 4;
/** Metres from the middle of a thing on a shelf to its edge. */
const RECORD_RADIUS = 0.2;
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
    if (talk.busy && (talk.saysOnlyOfThings || this.sincePoke < TWICE_WITHIN)) talk.skip();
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
    const { hasHandsFull, view, services: { talk } } = this.ride;
    this.told.update(dt, { isBusy: talk.busy || hasHandsFull, isResting: talk.isResting || view.isReadingTag, isFreeForThings: talk.busy && talk.isFreeForThings && !hasHandsFull, isMostlySaid: talk.isMostlySaid, find: (about, hall, isAsked, lines) => this.find(about, hall, isAsked, lines) });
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
  /** What is told of, or is about to be: whoever turns to it before the first word misses none of it. */
  get turnsTo(): THREE.Vector3 | null {
    return this.speaksOf ?? this.sceneToCome(TURNS_FROM)?.at ?? null;
  }
  /** The next scene that nobody has been told of and that it is near enough to tell of, or will be in so many metres, and what there is to say about it. Nothing is told of what comes after a job or the mirror. */
  private sceneToCome(within?: number): { at: THREE.Vector3; lines: readonly Line[]; z: number } | null {
    const { z } = this.ride;
    let next: { at: THREE.Vector3; lines: readonly Line[]; z: number } | null = null;
    for (const { about, hall, lines } of this.told.untoldScenes) {
      const { at, stop } = this.sceneAt(about, hall);
      if (at && stop && stop.z - z < TOLD_UNTIL && stop.z > z - (within === undefined ? this.reachOf(stop, lines) : Math.max(within, stop.toldFrom)) && stop.z > this.waitsAt && (!next || stop.z > next.z)) next = { at, lines, z: stop.z };
    }
    return next;
  }
  /** Metres before a stop from which its scene is told now. Whoever rolls up to it has it before their eyes when all is said, and whoever stands still for something else would hear of a thing far away. */
  private reachOf({ toldFrom }: Stop, lines: readonly Line[]): number {
    const { rolling, services: { talk } } = this.ride;
    return Math.min(toldFrom, LAST_WORD_BY + rolling.rollsIn(talk.secondsFor(lines)));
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
    return this.sceneToCome() !== null;
  }
  /** The wagon is so near to a scene that is still to be told that it would have rolled past it before anything else is over. */
  get isSceneHere(): boolean {
    const next = this.sceneToCome(0);
    return next !== null && next.z > this.ride.z - NO_ROOM_WITHIN;
  }
  /** What a duck says for a laugh would still be going on, or have only just stopped, when there is something to tell. */
  get isStorySoon(): boolean {
    return this.sceneToCome(CRUISE * SOON) !== null;
  }
  /** Where what a line is about is, from here. */
  private find(about: RideLines["about"], hall: number, isAsked: boolean, lines: readonly Line[]): Sighting {
    const { hallIndex, byLamp, view, z } = this.ride;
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
    if (at && stop && stop.z >= this.waitsAt && stop.z - z > -(view.isInPicture(at) ? this.reachOf(stop, lines) : TOLD_UNSEEN_FROM) && stop.z - z < TOLD_UNTIL) return { is: "stop", at };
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
    if (speaksOf && z - speaksOf.z > -1) return { ahead: z - speaksOf.z - BESIDE_PICTURE, secondsLeft };
    const next = this.sceneToCome(CRUISE * secondsUntilRested);
    return next && { ahead: z - next.at.z - BESIDE_PICTURE, secondsLeft: secondsUntilRested + talk.secondsFor(next.lines) };
  }

  // ---- What he leaves room for ----

  /** What is being said is a part of the story, or else about a thing that somebody has turned to. */
  get says(): "story" | "remark" | null {
    const { talk } = this.ride.services;
    if (!talk.busy) return null;
    return talk.saysOnlyOfThings ? "remark" : "story";
  }
  /** Seconds until somebody may speak without being asked, if the wagon goes on as fast as it usually does. Infinity: nobody has anything to say any more. */
  get untilStory(): number {
    const { z, services: { talk } } = this.ride;
    const metres = Math.min(...[...this.speaksFrom()].map((place) => Math.max(0, z - place)));
    return Math.max(talk.secondsUntilRested, metres / CRUISE);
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
      if (stop && stop.z - z < TOLD_UNTIL && !toldHere.has(sceneId({ about, hall }))) yield stop.z + stop.toldFrom;
    }
    if (quests.current?.job.stopAt === null) yield z;
    yield (stopAt ?? -Infinity) + WORK_COMES_FROM;
    yield dressingUp?.stopAt ?? -Infinity;
    yield end;
  }

  // ---- What he does ----

  moveGm9(dt: number): void {
    const { ride, speaksOf } = this;
    const { services: { talk, input }, camera: { position }, chapterLook } = ride;
    this.hasSaidGoodbye ||= talk.line !== null && MORNING.goodbye.includes(talk.line);
    const side = speaksOf && clamp(Math.atan2(speaksOf.x - position.x, position.z - speaksOf.z) / BESIDE, -1, 1);
    ride.cart.wagon.gm9.update(dt, this.storyteller.update(dt, {
      line: talk.line,
      isBusy: talk.busy,
      isRemark: this.told.isRemark(talk.line),
      sees: speaksOf && { thing: speaksOf, at: { side: side!, up: 1 - Math.abs(side!) } },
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
