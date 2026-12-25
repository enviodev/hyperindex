import * as THREE from "three";
import { markMoving } from "../../engine/raytrace-surface.ts";
import { HALL_LENGTH } from "../../world/hall-light.ts";
import { scrapWithPictures } from "../../world/workshop.ts";
import type { Ride } from "../ride.ts";

/** What a sight needs of a ride. */
export type SightHost = Pick<Ride, "scene" | "z" | "fast"> & {
  readonly tunnel: Pick<Ride["tunnel"], "falls">;
  readonly hands: Pick<Ride["hands"], "add" | "remove">;
  readonly services: { readonly audio: Pick<Ride["services"]["audio"], "pop" | "tock" | "squeak" | "creak" | "plate">; readonly talk: { readonly busy: boolean }; readonly gfx: { readonly quality: Ride["services"]["gfx"]["quality"]; readonly reducedMotion: boolean } };
};
export interface Spot {
  hall: number;
  side: -1 | 1;
  /** Metres into the hall, and from the middle of the line. */
  into?: number;
  x?: number;
  /** How far it is turned from whoever is coming towards the line. */
  turn?: number;
}

const IN_SIGHT = 40;
const BEHIND = 3;
const HEARD_WITHIN = 11;

/**
 * Something beside the line that says which year it is, seen from a wagon that doesn't stop for it. It has one joke,
 * in how it moves, and that comes round again every few seconds, so nobody misses it. Nobody speaks about it.
 */
export abstract class Sight {
  readonly hall: number;
  /** It stands on y = 0 and faces +z, to whoever is coming. */
  protected readonly group = new THREE.Group();
  protected readonly host: SightHost;
  private since: number | null = null;

  constructor(host: SightHost, { hall, side, into = 6.4, x = 1.72, turn = 0.35 }: Spot) {
    [this.host, this.hall] = [host, hall];
    this.group.position.set(side * x, 0, -hall * HALL_LENGTH - into);
    this.group.rotation.y = -side * turn;
    this.group.visible = false;
    host.scene.add(this.group);
  }
  /** The second at which it is shown to whoever wants no motion: the joke, just after it has been made. */
  protected abstract readonly still: number;
  /** Where everything is at a moment. It must not add anything up: the same moment is always the same picture. */
  protected abstract pose(time: number): void;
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
    const { host, group, ahead } = this;
    group.visible = ahead < IN_SIGHT && ahead > -BEHIND - this.length && !host.tunnel.falls;
    if (!group.visible) this.since = null;
    else if (this.since !== null) this.since += dt;
    else if (ahead < this.begins) this.since = 0;
    if (!group.visible) return;
    this.pose(this.time);
    const { talk, gfx } = host.services;
    if (this.since !== null && ahead < HEARD_WITHIN && ahead > -this.length && !talk.busy && !gfx.reducedMotion) this.sounds(this.since - dt, this.since);
  }
  dispose(): void {
    this.group.removeFromParent();
    scrapWithPictures(this.group);
  }
}

/** Whether a moment that comes round every `every` seconds, first at `first`, lies between two others. */
export const comesRound = (before: number, time: number, first: number, every: number): boolean => time >= first && Math.floor((time - first) / every) > Math.floor((before - first) / every);
/** 0 to 1 and back, once in so many seconds, slowly at both ends. */
export const sway = (time: number, seconds: number): number => (1 - Math.cos((time / seconds) * Math.PI * 2)) / 2;
