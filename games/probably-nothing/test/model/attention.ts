import * as THREE from "three";
import type { Begun } from "../../src/engine/one-at-a-time.ts";
import { bookOf, NEW_THINGS, type NewThing, SAD } from "../../src/ride/hall-book.ts";
import { FRIGHTENING_FROM } from "../../src/ride/looks-of-rides.ts";
import type { Ride } from "../../src/ride/ride.ts";
import type { RideId } from "../../src/together/rides.ts";
import { HALL_LENGTH } from "../../src/world/hall-light.ts";
import { isIn } from "../shared/misplaced.ts";
import { nameOf, Picture, shownMeshes } from "./eye.ts";
import type { Fault } from "./judges.ts";
import { type Moment, type Playing, type Recorder, type Recording, recordRide, type SaidLine } from "./recording.ts";
import { PICTURE, type World } from "./world.ts";

// ---- What happened by itself ----

/** Something that moved or sounded without having been asked for. */
export interface Surprise extends Pick<Begun, "id" | "kind" | "second" | "hall" | "side" | "ends"> {
  /** The most of the picture that it moved at once, 0 to 1. Null: nobody has looked. */
  moves: number | null;
}
/** One second of a ride: how much there was in it for somebody who only sits there. */
export interface Look {
  second: number;
  hall: number;
  /** Shares of the picture: what moves in it, and what hadn't been in it before. */
  moving: number;
  fresh: number;
  isSaid: boolean;
  isHeard: boolean;
  /** There is something to do, which is enough by itself. */
  isWorking: boolean;
}
/** A time in which the eyes or the hands belong to something else. */
export interface Busy {
  from: number;
  to: number;
  because: "a job" | "something held" | "a finger turns the view" | "a fall";
}
/** Something that began to move all of a sudden, and that nobody had touched. */
export interface Onset {
  thing: string;
  second: number;
  hall: number;
  share: number;
}
export interface Attended {
  ride: RideId;
  surprises: readonly Surprise[];
  lines: readonly Pick<SaidLine, "kind" | "text" | "from" | "seconds" | "stoppedAt">[];
  busy: readonly Busy[];
  looks: readonly Look[];
  onsets: readonly Onset[];
}

// ---- The judges of it ----

/** Seconds, unless it says something else. */
export const LIMITS = {
  /** From the beginning of one to the beginning of the next: a look at something new and back takes about two, and then there is the world itself. */
  apart: 6,
  /** From the end of one to the beginning of the next. */
  afterItsEnd: 1,
  /** Before and after a line of the story: what the eye needs to come back to a scene and find out what is being spoken of. */
  aroundStory: 1.5,
  /** On one ride. It has 65 to 98 s, of which lines, quiet and the job take about 50. */
  aRide: 6,
  /** The share of the picture, less than a quarter of what a scene fills. */
  moves: 0.04,
  /** In which nothing is new, moves, or is said or heard. */
  dead: 5,
};
/** They are the end of a ride, and as large as they can be. */
const ENORMOUS = /giant|collapse/;
/** Half a picture: all clocks here go by pictures. */
const SLACK = PICTURE / 2;
/** Below these shares nobody would say that anything moves, or is new. */
const NOTICED = { moving: 0.004, fresh: 0.01 };
/** Dead stretches that are meant, and why. */
export const QUIET_ON_PURPOSE: Partial<Record<RideId, Partial<Record<number, string>>>> = {
  jpegs: { 6: "The mirror and the booth for a photo are there, and whoever looks into a mirror is looking at the newest thing in the hall." },
  weekend: { 2: "The bank is shut, and nobody can do anything but wait for Monday." },
};

interface AttentionJudge {
  /** What went wrong where it finds something. */
  says: string;
  limit: number;
  unit: "s" | "" | "of the picture";
  judge(attended: Attended): Fault[];
}
const round = (value: number): number => Math.round(value * 1000) / 1000;
const inOrder = ({ surprises }: Attended): readonly Surprise[] => [...surprises].sort((one, other) => one.second - other.second);
const faultOf = ({ ride }: Attended, { hall, second }: { hall: number; second: number }, thing: string, number: number): Fault => ({ ride, hall, second: round(second), thing, number: round(number) });
/** Each surprise with the one before it. */
const pairs = (attended: Attended): (readonly [Surprise, Surprise])[] => inOrder(attended).slice(1).map((next, i) => [inOrder(attended)[i]!, next] as const);
function groupedBy<T>(all: readonly T[], nameOf: (one: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const one of all) groups.set(nameOf(one), [...(groups.get(nameOf(one)) ?? []), one]);
  return groups;
}
/** Seconds between two times: less than nothing if they are in each other. */
const between = (one: { from: number; to: number }, other: { from: number; to: number }): number => Math.max(one.from - other.to, other.from - one.to);

export const ATTENTION_JUDGES = {
  apart: {
    says: "begins too soon after another", limit: LIMITS.apart, unit: "s",
    judge: (attended) => pairs(attended).filter(([before, next]) => next.second - before.second < LIMITS.apart - SLACK).map(([before, next]) => faultOf(attended, next, `${next.id} after ${before.id}`, next.second - before.second)),
  },
  "after its end": {
    says: "begins before another is well over", limit: LIMITS.afterItsEnd, unit: "s",
    judge: (attended) => pairs(attended).filter(([before, next]) => next.second - before.ends < LIMITS.afterItsEnd - SLACK).map(([before, next]) => faultOf(attended, next, `${next.id} after ${before.id}`, next.second - before.ends)),
  },
  "beside the story": {
    says: "comes in between the story", limit: LIMITS.aroundStory, unit: "s",
    // A handle that shows it can be pulled may do so under the words when the wagon is nearly past: it is silent, and tiny.
    judge: (attended) => attended.surprises.filter(({ kind }) => kind !== "stir").flatMap((surprise) => attended.lines.flatMap(({ kind, text, from, seconds, stoppedAt }) => {
      const apart = between({ from: surprise.second, to: surprise.second }, { from, to: Math.min(from + seconds, stoppedAt ?? Infinity) });
      return kind === "story" && apart < LIMITS.aroundStory - SLACK ? [faultOf(attended, surprise, `${surprise.id} at "${text}"`, apart)] : [];
    })),
  },
  "for free eyes": {
    says: "begins while the eyes or the hands belong to something else", limit: 0, unit: "s",
    judge: (attended) => attended.surprises.flatMap((surprise) => attended.busy.flatMap(({ from, to, because }) => {
      const into = Math.min(surprise.second - from, to - surprise.second);
      return into > SLACK ? [faultOf(attended, surprise, `${surprise.id} in ${because}`, into)] : [];
    })),
  },
  "not where it is sad": {
    says: "disturbs a sad hall", limit: 0, unit: "",
    judge: (attended) => attended.surprises.filter(({ kind, hall }) => kind !== "story-once" && (SAD[attended.ride]?.includes(hall) || hall >= (FRIGHTENING_FROM[attended.ride] ?? Infinity))).map((surprise) => faultOf(attended, surprise, surprise.id, 1)),
  },
  "something else each time": {
    says: "is of the same kind as the one before", limit: 1, unit: "",
    // Each handle shows itself once, and there may be nothing else on the way from one to the next.
    judge: (attended) => pairs(attended).filter(([before, next]) => next.kind === before.kind && next.kind !== "stir").map(([, next]) => faultOf(attended, next, next.kind, 2)),
  },
  "only once": {
    says: "comes more than once", limit: 1, unit: "",
    // Whoever hasn't got a name of its own is one of many.
    judge: (attended) => [...groupedBy(inOrder(attended).filter(({ id, kind }) => id !== kind), ({ id }) => id)].filter(([, all]) => all.length > 1).map(([id, all]) => faultOf(attended, all[1]!, id, all.length)),
  },
  "not too many": {
    says: "are too many for one ride", limit: LIMITS.aRide, unit: "",
    judge: (attended) => (attended.surprises.length > LIMITS.aRide ? [faultOf(attended, inOrder(attended)[LIMITS.aRide]!, "surprises", attended.surprises.length)] : []),
  },
  small: {
    says: "moves too much of the picture", limit: LIMITS.moves, unit: "of the picture",
    judge: (attended) => attended.surprises.filter(({ id, moves }) => moves !== null && moves > LIMITS.moves && !ENORMOUS.test(id)).map((surprise) => faultOf(attended, surprise, surprise.id, surprise.moves!)),
  },
  "asked first": {
    says: "moves all of a sudden, and has never asked", limit: NOTICED.moving, unit: "of the picture",
    judge: (attended) => attended.onsets.filter(({ second, share }) => share > NOTICED.moving && !attended.surprises.some((surprise) => second > surprise.second - 0.5 && second < surprise.ends + 0.5)).map((onset) => faultOf(attended, onset, onset.thing, onset.share)),
  },
  "never dead": {
    says: "has nothing in it: nothing new, nothing that moves, and not a sound", limit: LIMITS.dead, unit: "s",
    judge: (attended) => deadStretches(attended).filter(({ seconds, hall }) => seconds > LIMITS.dead + SLACK && !QUIET_ON_PURPOSE[attended.ride]?.[hall]).map(({ from, seconds, hall }) => faultOf(attended, { hall, second: from }, couldStandIn(attended.ride, hall), seconds)),
  },
} as const satisfies Record<string, AttentionJudge>;
export type AttentionJudgeId = keyof typeof ATTENTION_JUDGES;
/** Everything that is wrong, by who says so. */
export const wrongWith = (attended: Attended): Partial<Record<AttentionJudgeId, Fault[]>> =>
  Object.fromEntries(Object.entries(ATTENTION_JUDGES).map(([id, { judge }]) => [id, judge(attended)] as const).filter(([, faults]) => faults.length > 0));
export const toldOf = (id: AttentionJudgeId, { ride, hall, second, thing, number }: Fault): string => {
  const { says, limit, unit } = ATTENTION_JUDGES[id];
  return `${ride}, hall ${hall}, ${second.toFixed(1)} s: ${thing} ${says}: ${number}${unit && ` ${unit}`}, and the limit is ${limit}`;
};

export const isDead = ({ moving, fresh, isSaid, isHeard, isWorking }: Look): boolean => moving < NOTICED.moving && fresh < NOTICED.fresh && !isSaid && !isHeard && !isWorking;
/** Every time in which there was nothing, from two seconds on, and the hall in which it began. */
export function deadStretches({ looks }: Pick<Attended, "looks">): { from: number; seconds: number; hall: number }[] {
  const stretches: { from: number; seconds: number; hall: number }[] = [];
  let on: (typeof stretches)[number] | null = null;
  for (const [i, look] of looks.entries()) {
    const lasts = i > 0 ? look.second - looks[i - 1]!.second : 1;
    if (!isDead(look)) on = null;
    else if (on) on.seconds = round(on.seconds + lasts);
    else stretches.push((on = { from: look.second, seconds: round(lasts), hall: look.hall }));
  }
  return stretches.filter(({ seconds }) => seconds >= 2);
}
/** What was agreed on for a hall, and isn't there yet. */
export function couldStandIn(ride: RideId, hall: number): string {
  const waits = bookOf(ride).filter((entry) => entry.hall === hall && entry.kind === "newThing" && !entry.isBuilt).map(({ owner }) => owner);
  return waits.length > 0 ? `room for ${waits.join(" and ")}` : "a stretch for which nothing is booked";
}

// ---- What is there to be met ----

/** Everybody who may come along. They differ in what they touch, on what, and how fast. */
export const PLAYERS: Readonly<Record<string, Playing>> = {
  "does it with a mouse": { player: "does it", screen: "computer" },
  "does it with a finger": { player: "does it", screen: "phone" },
  "does it with keys and less motion": { player: "does it", screen: "computer", isStill: true, isByKeys: true },
  "only looks, at a computer": { player: "only looks", screen: "computer" },
  "only looks, on a phone": { player: "only looks", screen: "phone" },
  "tries everything": { player: "tries everything", screen: "computer" },
  "presses anywhere": { player: "presses anywhere", screen: "phone" },
  "hurries on": { player: "hurries on", screen: "computer" },
};
/** The share of its time that something is in the picture for, from which on it has been met, and the share of all runs in which it is. A picture in the dust depends on where the beam is. */
export const MET = { seen: 0.7, runs: { usual: 0.8, dust: 0.5 } };
/** One ride, and what became of a thing that comes only once. */
export interface Run {
  who: string;
  seed: number;
  /** Null: it never began. */
  began: number | null;
  /** The share of its time for which it was in the picture. */
  seen: number;
}
/** What is asked for only once and isn't built yet has no row. */
export const thingsToMeet = (): { ride: RideId; thing: NewThing }[] => (Object.keys(NEW_THINGS) as RideId[]).flatMap((ride) => NEW_THINGS[ride].filter(({ asks, isBuilt, isCommon }) => asks && isBuilt && !isCommon).map((thing) => ({ ride, thing })));
export const neededRuns = ({ what }: Pick<NewThing, "what">): number => (what.endsWith("in the dust") ? MET.runs.dust : MET.runs.usual);
/** Null: it is met. Otherwise in how many runs it was, and by whom it wasn't. */
export function missedBy(thing: Pick<NewThing, "what">, runs: readonly Run[]): string | null {
  const isMet = ({ began, seen }: Run) => began !== null && seen >= MET.seen;
  const [met, needed] = [runs.filter(isMet).length / runs.length, neededRuns(thing)];
  if (met >= needed) return null;
  const missed = [...groupedBy(runs.filter((run) => !isMet(run)), ({ who }) => who)].map(([who, all]) => `${who} (${all.length}, of which it never began for ${all.filter(({ began }) => began === null).length})`);
  return `${thing.what} is met in ${Math.round(met * 100)}% of ${runs.length} runs, and needs ${needed * 100}%. Not by ${missed.join(", ")}`;
}
/** Smaller than this share of the picture nobody finds it. */
const FOUND = 0.002;
/** Rides past one thing, from the hall before it, and looks whether it is seen while it is on. `asks` puts it there if the ride hasn't got it. */
export async function meet(world: World, ride: RideId, thing: NewThing, who: string, seed: number, put?: Recorder["put"]): Promise<Run> {
  let [looks, found, isAt] = [0, 0, 0];
  let begun: Begun | undefined;
  await recordRide(world, {
    ...PLAYERS[who]!, ride, seed, ...(thing.hall > 1 && { fromHall: thing.hall - 1 }), ...(put && { put }),
    each({ ride: now, second }) {
      begun ??= now.attention.begun.find(({ id }) => id === thing.what);
      if (begun && now.attention.second < begun.ends && second - isAt >= 0.2) {
        isAt = second;
        looks++;
        if (isSeen(now, thing)) found++;
      }
      // Whoever has been past it goes home.
      if ((begun && now.attention.second >= begun.ends) || now.hallIndex > thing.hall + 1) now.onDone?.({} as never);
    },
  });
  return { who, seed, began: begun?.second ?? null, seen: looks > 0 ? found / looks : 0 };
}
function isSeen({ scene, hands: { camera } }: Ride, { what, hall, side, into, x, y, isLight }: NewThing): boolean {
  const picture = new Picture(scene, camera, { height: 90 });
  if (!isLight) {
    const group = scene.getObjectByName(what);
    return group !== undefined && picture.shareOf((mesh) => isIn(mesh, group)) >= FOUND;
  }
  const middle = ([from, to]: readonly [number, number]) => (from + to) / 2;
  return picture.sees(new THREE.Vector3(middle(x) * (side || 1), middle(y), -hall * HALL_LENGTH - middle(into)));
}

// ---- Watching a ride ----

/** Where everything is. */
type Poses = Map<THREE.Mesh, Float32Array>;
const SAME_PLACE = 0.004;
/** Metres. */
const NEAR = 20;
/** In pictures: how often the poses are compared, and for how long something has to have stood still for its next move to be a beginning. */
const EVERY = { look: 30, moves: 12, poses: 6 };
const STOOD_FOR = 2;
/** Two seconds of it. */
const LOOKS_AT_A_BEGINNING = 5;
/** Seconds after a touch, or after a job, in which whatever moves is the answer to it or goes back to its place. */
const ANSWERS = 3;
/** Played for as long as the wagon rolls, or because somebody works. */
const ALWAYS_HEARD = /^(set|update|hum|cryo|gate|play|music|hush|key$|tock$|hit$|brake$)/;

class Watcher {
  readonly looks: Look[] = [];
  readonly busy: Busy[] = [];
  readonly onsets: Onset[] = [];
  /** The most of the picture that each of them moved. */
  readonly moves = new Map<Begun, number>();
  begun: readonly Begun[] = [];
  /** The referee's clock stands still while the settings are open. */
  private readonly isAhead = new Map<Begun, number>();
  private readonly known = new Set<string>();
  private pictures = 0;
  private lastLook: { picture: Picture; poses: Poses; second: number } | null = null;
  private posesBefore: Poses | null = null;
  private readonly movedAt = new Map<string, number>();
  private readonly beginning: { thing: string; root: THREE.Object3D; second: number; poses: Poses; looks: number }[] = [];
  private touches = 0;
  private touchedAt = -Infinity;
  private startedAt: number | null = null;

  each({ world, ride, second, hall }: Moment): void {
    this.startedAt ??= second;
    this.begun = ride.attention.begun;
    for (const one of this.begun) if (!this.isAhead.has(one)) this.isAhead.set(one, second - ride.attention.second);
    if (ride.hands.touches !== this.touches) [this.touches, this.touchedAt] = [ride.hands.touches, second];
    this.note(second, ride);
    const { pictures } = this;
    this.pictures++;
    if (pictures % EVERY.look === 0) {
      const picture = new Picture(ride.scene, ride.hands.camera, { height: 90 });
      this.lastLook = { picture, poses: this.posesOf(ride), second };
    }
    if (pictures % EVERY.look === EVERY.moves && this.lastLook) {
      const { picture, poses } = this.lastLook;
      const moved = movedSince(poses, this.posesOf(ride));
      const [moving, fresh] = [picture.shareOf((mesh, instance) => !isAlong(ride, mesh) && moved.has(keyOf(mesh, instance))), this.freshIn(ride, picture)];
      this.looks.push({ second, hall, moving, fresh, isSaid: ride.services.talk.busy, isHeard: world.sounds.some((sound) => sound.second > second - 1 && !ALWAYS_HEARD.test(sound.name)), isWorking: ride.quests.current !== null || ride.hands.breathing.length > 0 });
      this.watchSurprise(ride, picture.shareOf((mesh, instance) => !isAlong(ride, mesh) && !isTold(ride, mesh) && moved.has(keyOf(mesh, instance))));
    }
    if (pictures % EVERY.poses === 0) this.watchOnsets(ride, second, hall);
  }
  surprises(): Surprise[] {
    return this.begun.map((one) => ({ ...one, second: one.second + this.isAhead.get(one)!, ends: one.ends + this.isAhead.get(one)!, moves: this.moves.get(one) ?? null }));
  }

  /** Everything that moves while something is on is counted as a part of it, apart from the scenes, which go on all the time. */
  private watchSurprise(ride: Ride, moving: number): void {
    const { running } = ride.attention;
    if (running) this.moves.set(running, Math.max(this.moves.get(running) ?? 0, moving));
  }
  private note(second: number, ride: Ride): void {
    const on: Record<Busy["because"], boolean> = {
      "a job": ride.isStanding, "something held": ride.hands.held !== null, "a finger turns the view": ride.services.input.byTouch && ride.services.input.held.has("press") && ride.hands.held === null && ride.hands.leaningTo === null, "a fall": ride.temptations.some(({ isFalling }) => isFalling),
    };
    for (const because of Object.keys(on) as Busy["because"][]) {
      if (!on[because]) continue;
      const last = this.busy.findLast((one) => one.because === because);
      if (last && second - last.to < PICTURE * 1.5) last.to = second;
      else this.busy.push({ from: second, to: second, because });
    }
  }
  private freshIn(ride: Ride, picture: Picture): number {
    let fresh = 0;
    const pixels = picture.width * picture.height, counts = new Map<string, number>();
    for (const { seen } of picture.pixels()) if (seen && !isAlong(ride, seen.mesh) && !isIn(seen.mesh, ride.tunnel.group)) counts.set(keyOf(seen.mesh, seen.instance), (counts.get(keyOf(seen.mesh, seen.instance)) ?? 0) + 1);
    for (const [key, count] of counts) {
      if (count / pixels < 0.0015 || this.known.has(key)) continue;
      this.known.add(key);
      fresh += count;
    }
    return fresh / pixels;
  }
  private posesOf(ride: Ride): Poses {
    const poses: Poses = new Map();
    const at = new THREE.Vector3();
    for (const { mesh } of shownMeshes(ride.scene)) {
      if (isAlong(ride, mesh)) continue;
      if (!(mesh instanceof THREE.InstancedMesh)) {
        if (Math.abs(at.setFromMatrixPosition(mesh.matrixWorld).z - ride.z) < NEAR || at.z === 0) poses.set(mesh, Float32Array.from(mesh.matrixWorld.elements));
      } else poses.set(mesh, Float32Array.from(mesh.instanceMatrix.array.subarray(0, mesh.count * 16)));
    }
    return poses;
  }
  /** Finds whatever has stood still and doesn't any longer. */
  private watchOnsets(ride: Ride, second: number, hall: number): void {
    const poses = this.posesOf(ride), before = this.posesBefore;
    this.posesBefore = poses;
    for (const one of this.beginning.splice(0)) {
      if (second - one.second < one.looks * EVERY.moves * PICTURE - 1e-6) {
        this.beginning.push(one);
        continue;
      }
      const moved = movedSince(one.poses, poses);
      const share = new Picture(ride.scene, ride.hands.camera, { height: 90 }).shareOf((mesh, instance) => moved.has(keyOf(mesh, instance)) && isIn(mesh, one.root));
      if (share > NOTICED.moving) this.onsets.push({ thing: one.thing, second: one.second, hall, share: round(share) });
      // Far away it is too small to be noticed, and the wagon is on its way there.
      else if (one.looks < LOOKS_AT_A_BEGINNING) this.beginning.push({ ...one, looks: one.looks + 1 });
    }
    if (!before) return;
    // The end of the line is large and sudden, and has the stage for itself.
    if (ride.hasHandsFull || ride.quests.current !== null || ride.arrived) this.touchedAt = second;
    const isAnswer = second - this.touchedAt < ANSWERS;
    const roots = new Map<string, THREE.Object3D>();
    for (const key of movedSince(before, poses)) {
      const mesh = byKey(key, poses);
      if (!mesh || isTold(ride, mesh)) continue;
      const root = rootOf(mesh, ride.scene), name = `${nameOf(root)} ${root.id}`;
      roots.set(name, root);
    }
    for (const [name, root] of roots) {
      const last = this.movedAt.get(name) ?? this.startedAt!;
      this.movedAt.set(name, second);
      if (second - last >= STOOD_FOR && !isAnswer) this.beginning.push({ thing: whichOf(root, ride), root, second, poses: before, looks: 1 });
    }
  }
}
const keyOf = (mesh: THREE.Mesh, instance: number): string => `${mesh.id} ${instance}`;
const byKey = (key: string, poses: Poses): THREE.Mesh | undefined => [...poses.keys()].find(({ id }) => id === Number(key.split(" ")[0]));
/** It comes along on the wagon, or is held before the eyes. */
const isAlong = ({ cart, services }: Ride, mesh: THREE.Object3D): boolean => isIn(mesh, cart.group) || isIn(mesh, services.cueCard.group);
/** Scenes and the people in them go on for as long as they are told about, and so does what a ride has all along it, in whole halls and at its end. The halls themselves only change where the wagon goes. */
function isTold(ride: Ride, mesh: THREE.Object3D): boolean {
  const { props, sights, rooms } = ride as unknown as { props: THREE.Object3D[]; sights: { group: THREE.Object3D }[]; rooms: { group: THREE.Object3D; market: { group: THREE.Object3D } }[] };
  return [ride.people.group, ride.tunnel.group, ...props, ...sights.map(({ group }) => group), ...rooms.flatMap(({ group, market }) => [group, market.group])].some((told) => isIn(mesh, told));
}
/** All of one thing: what it is a part of, right below the scene. */
const rootOf = (mesh: THREE.Object3D, scene: THREE.Object3D): THREE.Object3D => (mesh.parent === scene || mesh.parent === null ? mesh : rootOf(mesh.parent, scene));
/** Whoever hasn't got a name is told by whoever on the ride has it, and by where it is. */
function whichOf(root: THREE.Object3D, ride: Ride): string {
  const name = nameOf(root);
  if (!name.startsWith("without a name")) return name;
  const { x, y, z } = new THREE.Box3().setFromObject(root).getCenter(new THREE.Vector3());
  return `${ownerOf(root, ride) ?? "something"} ${round1(HALL_LENGTH - (((z % HALL_LENGTH) + HALL_LENGTH) % HALL_LENGTH))} m into its hall, ${round1(Math.abs(x))} m to the ${x < 0 ? "left" : "right"} and ${round1(y)} m high`;
}
function ownerOf(root: THREE.Object3D, ride: Ride, deep = 3): string | null {
  const isPlain = (value: unknown): value is object => typeof value === "object" && value !== null && !(value instanceof THREE.Object3D) && !(value instanceof THREE.BufferGeometry) && !(value instanceof THREE.Material) && !(value instanceof THREE.Texture) && !ArrayBuffer.isView(value);
  const asked = new Set<object>([ride, ride.services]);
  let now: { value: object; path: string }[] = [{ value: ride, path: "" }];
  for (let i = 0; i < deep; i++) {
    const next: typeof now = [];
    for (const { value, path } of now) for (const [field, inside] of value instanceof Map ? value.entries() : Object.entries(value)) {
      const name = /^\d+$/.test(String(field)) ? path : `${path && `${path}.`}${String(field)}`;
      if (inside === root) return name;
      if (!isPlain(inside) || asked.has(inside)) continue;
      asked.add(inside);
      const kind = inside.constructor?.name;
      next.push({ value: inside, path: kind && !["Object", "Array", "Map", "Set"].includes(kind) ? kind : name });
    }
    now = next;
  }
  return null;
}
const round1 = (value: number): number => Math.round(value * 10) / 10;
function movedSince(before: Poses, now: Poses): Set<string> {
  const moved = new Set<string>();
  for (const [mesh, poses] of now) {
    const was = before.get(mesh);
    if (!was) continue;
    for (let i = 0; i < Math.min(was.length, poses.length); i++) {
      if (Math.abs(was[i]! - poses[i]!) <= SAME_PLACE) continue;
      moved.add(keyOf(mesh, Math.floor(i / 16)));
      i = (Math.floor(i / 16) + 1) * 16 - 1;
    }
  }
  return moved;
}
/** Plays a ride, and writes down everything that a judge of attention wants to know. */
export async function attend(world: World, playing: Recorder & { ride: RideId }): Promise<{ attended: Attended; recording: Recording }> {
  const watcher = new Watcher();
  const recording = await recordRide(world, { ...playing, each: (now) => (watcher.each(now), playing.each?.(now)) });
  return { attended: { ride: playing.ride, surprises: watcher.surprises(), lines: recording.lines, busy: watcher.busy, looks: watcher.looks, onsets: watcher.onsets }, recording };
}
