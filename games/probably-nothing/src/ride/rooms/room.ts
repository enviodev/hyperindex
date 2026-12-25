import * as THREE from "three";
import { HALL_LENGTH } from "../../world/hall-light.ts";
import type { Ride } from "../ride.ts";

/** What a room needs of a ride. */
export type RoomHost = Pick<Ride, "scene" | "tunnel" | "brakes" | "fast" | "z" | "isNarrow"> & {
  readonly services: { readonly audio: Pick<Ride["services"]["audio"], "gateMusic" | "tock" | "pop" | "toot" | "creak" | "squeak" | "thump">; readonly talk: { readonly busy: boolean }; readonly gfx: { readonly quality: Ride["services"]["gfx"]["quality"]; readonly reducedMotion: boolean } };
};

/** Metres before the hall at which there is something in it, and after its end at which it is forgotten. */
const IN_SIGHT = 45;
const BEHIND = 4;
/** Metres further on than the wagon goes in a frame: somebody has skipped ahead. */
const JUMP = 6;
/** The wagon's share of its speed for the rest of the hall. */
const GOES_ON = 0.6;

/** A hall that breaks the look of its ride on purpose, because that is the joke. There are three of them, and that is all. */
export abstract class Room {
  readonly hall: number;
  protected readonly ride: RoomHost;
  protected readonly group = new THREE.Group();
  /** Seconds since it began. Null: not yet. */
  protected since: number | null = null;
  private music = 1;
  private lastInto = -Infinity;

  constructor(ride: RoomHost, hall: number) {
    this.ride = ride;
    this.hall = hall;
    ride.scene.add(this.group);
  }
  /** Metres into the hall at which it begins. Whoever is in a hurry finds it well under way. */
  protected abstract readonly begins: number;
  /** The wagon's share of its speed in here, and up to where there is something to see. */
  protected abstract readonly pace: { readonly share: number; readonly until: number };
  /** While any of it can be seen. `into` is how far into the hall the wagon is, in metres. */
  protected abstract play(dt: number, into: number): void;
  /** It is over, or somebody has skipped ahead: whatever it has done to the ride is undone. */
  protected abstract forget(): void;
  /** Somebody has blown the wagon's whistle. */
  whistle(): void {}
  /** Whether it may begin yet. */
  protected mayBegin(_dt: number): boolean {
    return true;
  }
  protected get isStill(): boolean {
    return this.ride.services.gfx.reducedMotion;
  }
  protected get name(): string {
    return `room ${this.hall}`;
  }
  protected setMusic(level: number, seconds: number): void {
    if (level === this.music) return;
    this.music = level;
    this.ride.services.audio.gateMusic(level, seconds);
  }
  /** Where something is in the scene. */
  protected zAt(into: number): number {
    return -this.hall * HALL_LENGTH - into;
  }

  update(dt: number): void {
    const { ride } = this;
    const into = -ride.z - this.hall * HALL_LENGTH;
    const hasJumped = Math.abs(into - this.lastInto) > JUMP;
    this.lastInto = into;
    // The railway itself comes down, and this isn't a part of it.
    const isSeen = into > -IN_SIGHT && into < HALL_LENGTH + BEHIND && !ride.tunnel.falls;
    if (!isSeen || hasJumped) {
      if (this.group.visible || this.since !== null) this.leave();
      this.group.visible = isSeen;
      if (!isSeen) return;
    }
    if (this.since !== null) this.since += dt;
    else if (into > (ride.fast ? -IN_SIGHT : this.begins) && this.mayBegin(dt)) this.since = 0;
    if (into > this.begins && into < HALL_LENGTH && !ride.fast) ride.brakes.set(this.name, into < this.pace.until ? this.pace.share : GOES_ON);
    else ride.brakes.delete(this.name);
    this.play(dt, into);
  }
  private leave(): void {
    this.since = null;
    this.ride.brakes.delete(this.name);
    this.setMusic(1, 1);
    this.forget();
  }
  dispose(): void {
    this.leave();
    this.group.removeFromParent();
  }
}
