import * as THREE from "three";
import type { Action } from "../../engine/input.ts";
import { clamp, smoothstep } from "../../engine/math.ts";
import { Liveliness } from "../../life/liveliness.ts";
import { HEAD } from "../../life/bodies.ts";
import { markMoving } from "../../engine/raytrace-surface.ts";
import { HALL_LENGTH } from "../../world/hall-light.ts";
import { scrapWithPictures } from "../../world/workshop.ts";
import { USUAL_RADIUS } from "../looked-at.ts";
import type { RideId } from "../../together/rides.ts";
import type { Ride } from "../ride.ts";

/** What a sight needs of a ride. */
export type SightHost = Pick<Ride, "scene" | "z" | "fast" | "people" | "isNarrow" | "hasHandsFull"> & Partial<Pick<Ride, "camera" | "chapterLook">> & {
  /** What is still to be told, and what the lamp is on. */
  readonly told?: Pick<Ride["told"], "untoldScenes">;
  readonly byLamp?: Pick<Ride["byLamp"], "looksAt">;
  glanceAt: Ride["glanceAt"];
  /** Where what somebody speaks of is. */
  readonly speaksOf: Ride["speaksOf"];
  readonly tunnel: Pick<Ride["tunnel"], "falls"> & Partial<Pick<Ride["tunnel"], "buildIn">>;
  readonly hands: Pick<Ride["hands"], "add" | "remove">;
  readonly services: { readonly input: { readonly held: Pick<ReadonlySet<Action>, "has"> }; readonly audio: Pick<Ride["services"]["audio"], "pop" | "tock" | "squeak" | "creak" | "plate" | "from">; readonly talk: { readonly busy: boolean; readonly secondsLeft?: number }; readonly gfx: { readonly quality: Ride["services"]["gfx"]["quality"]; readonly reducedMotion: boolean } };
};
export interface Spot {
  hall: number;
  /** How many it needs, if more than one. */
  halls?: number;
  side: -1 | 1;
  /** Metres into the hall, and from the middle of the line. */
  into?: number;
  x?: number;
  /** How far it is turned from whoever is coming towards the line. */
  turn?: number;
  /** Metres from it at which the wagon stands, where the desk or GM-9 would otherwise be in front of what matters. */
  seenFrom?: number;
}

/** How high the middle of a scene is, in metres, if it doesn't say. */
const LOOKED_AT = 1.2;
const IN_SIGHT = 40;
const BEHIND = 26;
const HEARD_WITHIN = 16;
/** Metres from the middle of a scene to where nothing of it is any more. */
const FROM_ITS_EDGE = 4;
/** Held upright, a picture is too narrow for a scene and the line, so the driver looks round at it, unless there is something to do. From so many metres before it to so many, and this share of the way to its middle. */
const GLANCES = { from: 18, to: 3, share: 0.75 };
/** What somebody speaks of is looked at from wherever they begin, round a bend too, until it is so many metres ahead. */
const GLANCES_UNTIL_TOLD = 1.2;
/** Seconds after the last word that the eyes stay on it: the joke is often in what one still sees then. After that they are on the way ahead again, where everything else is. */
const STAYS_FOR = 0.5;

/** Rides on which people lost what they had: there a duck looks up slowly, and then down. */
const HEAVY: ReadonlySet<string> = new Set<RideId>(["peg", "halt", "weekend", "letters"]);

/**
 * A scene of the story beside the line, seen from a wagon that stands before it. Who, doing what,
 * with which thing: three people at most, one large thing, and one movement that comes round again every few seconds.
 * It has to be understood without a word, for its line is only said to somebody who looks at it.
 */
export abstract class Sight {
  readonly hall: number;
  /** It stands on y = 0 and faces +z, to whoever is coming. */
  readonly group = new THREE.Group();
  protected readonly host: SightHost;
  private since: number | null = null;
  private readonly glance = new THREE.Vector3();
  /** What nobody else on this ride is called. */
  readonly name: string;
  /** What nobody else in the game is called: for what is by chance, and always the same. */
  protected readonly seed: string;
  private alive: Liveliness | null = null;

  constructor(host: SightHost, { hall, side, into = 6.4, x = 1.72, turn = 0.35 }: Spot) {
    [this.host, this.hall] = [host, hall];
    this.name = `${hall} ${side > 0 ? "right" : "left"}`;
    this.seed = `${host.chapterLook ?? ""} ${this.name}`;
    this.group.position.set(side * x, 0, -hall * HALL_LENGTH - into);
    this.group.rotation.y = -side * turn;
    this.group.visible = false;
    this.point = this.group.position.clone().setY(LOOKED_AT);
    host.scene.add(this.group);
  }
  /** Seconds since the last word about it. */
  private sinceTold = Infinity;
  /** The middle of it, in line space. */
  protected readonly point: THREE.Vector3;
  /** Metres from there to its edge. */
  readonly radius: number = USUAL_RADIUS;
  /** What there is to look at, if this is its hall. Whoever has the lamp near it hears what is said about it. It goes along with a scene that moves. */
  pointIn(hall: number): THREE.Vector3 | null {
    return hall === this.hall ? this.point : null;
  }
  /** The first thing in it that a ray meets. */
  hitBy(ray: THREE.Raycaster): THREE.Intersection | null {
    const { group } = this;
    if (!group.visible || Math.abs(ray.ray.origin.z - group.position.z) > FROM_ITS_EDGE + this.length) return null;
    return ray.intersectObject(group).find(({ object, face }) => face && object instanceof THREE.Mesh && object.visible) ?? null;
  }
  /** The second at which it is shown to whoever wants no motion: the joke, just after it has been made. */
  protected abstract readonly still: number;
  /** Where everything is at a moment. It must not add anything up: the same moment is always the same picture. */
  protected abstract pose(time: number): void;
  /** Whether its people breathe as part of it. */
  protected get breathesItself(): boolean {
    return false;
  }
  /** Whether it is heard between two moments, whoever hears it. */
  protected isHeardBetween(_before: number, _time: number): boolean {
    return false;
  }
  /** What is heard between two moments. */
  protected sounds(_before: number, _time: number): void {}
  /** Everything that is in it, once it is made. */
  protected show(...parts: THREE.Object3D[]): void {
    this.group.add(...parts);
    for (const part of parts) markMoving(part);
  }
  /** Metres ahead at which it begins: far enough to be under way when it can be made out. */
  protected get begins(): number {
    return 21;
  }
  /** Metres of the line that it goes along. */
  protected get length(): number {
    return 0;
  }
  protected get ahead(): number {
    return this.host.z - this.group.position.z;
  }
  protected get time(): number {
    return this.host.services.gfx.reducedMotion ? this.still : (this.since ?? 0);
  }
  update(dt: number): void {
    const { host, group, ahead, point } = this;
    this.lookRound(dt);
    group.visible = ahead < IN_SIGHT && ahead > -BEHIND - this.length && !host.tunnel.falls;
    if (!group.visible) this.since = null;
    else if (this.since !== null) this.since += dt;
    else if (ahead < this.begins) this.since = 0;
    if (!group.visible) {
      this.alive?.stop();
      return;
    }
    host.people.enter(this.name);
    if (host.camera) host.people.eyes.copy(host.camera.position);
    this.pose(this.time);
    const { talk, gfx, audio } = host.services;
    if (!gfx.reducedMotion) this.live(dt);
    if (this.since !== null && ahead < HEARD_WITHIN && ahead > -this.length && !talk.busy && !gfx.reducedMotion) audio.from(point, () => this.sounds(this.since! - dt, this.since!));
  }
  private live(dt: number): void {
    const { host, point, time } = this;
    const { people } = host;
    this.alive ??= new Liveliness(people.layer, this.name, { isHeavy: HEAVY.has(host.chapterLook ?? ""), breathes: !this.breathesItself });
    this.alive.update(dt, {
      ducks: people.here,
      eyes: people.eyes,
      mayLook: !host.fast && (host.speaksOf !== point || (host.services.talk.secondsLeft ?? 0) < LAST_WORDS) && !host.told?.untoldScenes.some(({ about, hall }) => about === "scene" && this.pointIn(hall) !== null),
      isLit: ({ head }) => host.byLamp?.looksAt(FACE.clone().applyMatrix4(head), HEAD.radius) === true,
      isHeardWithin: (seconds) => this.isHeardBetween(time - seconds, time + seconds),
    });
  }
  private lookRound(dt: number): void {
    const { host, point, glance } = this;
    const { input, gfx } = host.services;
    const away = host.z - point.z;
    this.sinceTold = host.speaksOf === point ? 0 : this.sinceTold + dt;
    const isBeingTold = this.sinceTold < STAYS_FOR && (host.speaksOf ?? point) === point;
    const isInReach = isBeingTold ? away > GLANCES_UNTIL_TOLD : this.sinceTold === Infinity && away < GLANCES.from && away > GLANCES.to;
    const mayLook = host.isNarrow && !gfx.reducedMotion && (!host.fast || isBeingTold) && !host.hasHandsFull && isInReach;
    // What a finger comes down on mustn't move away from under it.
    if (mayLook && (host.glanceAt === glance || !input.held.has("press"))) {
      // Some scenes go along with the wagon.
      glance.set(point.x * GLANCES.share, point.y, point.z);
      host.glanceAt ??= glance;
    } else if (host.glanceAt === glance) host.glanceAt = null;
  }
  dispose(): void {
    this.alive?.stop();
    if (this.host.glanceAt === this.glance) this.host.glanceAt = null;
    this.group.removeFromParent();
    scrapWithPictures(this.group);
  }
}

/** Seconds before the end of what is told of a scene from which one of its ducks may look up. */
const LAST_WORDS = 1.8;
/** From the neck. */
const FACE = new THREE.Vector3(0, HEAD.y, 0);
/** Whether a moment that comes round every `every` seconds, first at `first`, lies between two others. */
export const comesRound = (before: number, time: number, first: number, every: number): boolean => time >= first && Math.floor((time - first) / every) > Math.floor((before - first) / every);
/** 0 to 1 from one second of a lap to another, evenly. */
export const along = (part: number, [from, to]: readonly [number, number]): number => clamp((part - from) / (to - from), 0, 1);
/** 0 to 1 from one second of a lap to another, and back within the last seconds of it: whatever a scene has done is undone before it begins again. */
export const lasts = (part: number, from: number, to: number, every: number, back = 0.7): number => smoothstep(from, to, part) * (1 - smoothstep(every - back, every, part));
/** Metres that somebody lifts who turns where they stand: two small steps, and not a slide. `share` is how far they have turned. */
export const steps = (share: number): number => Math.abs(Math.sin(clamp(share, 0, 1) * Math.PI * 2)) * 0.03;
/** 0 to 1 and back, once in so many seconds, slowly at both ends. */
export const sway = (time: number, seconds: number): number => (1 - Math.cos((time / seconds) * Math.PI * 2)) / 2;
