import type * as THREE from "three";
import type { Line } from "../story/script.ts";
import { REST_SECONDS } from "../story/talk.ts";
import type { Ride } from "./ride.ts";

/** Something that answers to the lamp being held on it, and isn't a record. */
export class Spot {
  readonly position: THREE.Vector3;
  /** How long the lamp has been on it, in seconds. */
  held = 0;
  /** Lit for long enough. Also stops the aim from leaning towards it. */
  read = false;
  private readonly seconds: number;
  /** Metres from which it can be made out. */
  private readonly reach: number;
  private waiting: (() => void)[] = [];
  constructor(position: THREE.Vector3, seconds = 0.5, reach = Infinity) {
    this.position = position;
    this.seconds = seconds;
    this.reach = reach;
  }
  update(ride: Ride, dt: number): void {
    if (this.read) return;
    if (ride.cart.power > 0.15 && ride.z - this.position.z < this.reach && ride.cart.lights(this.position) > 0.12) this.held += dt;
    else this.held = Math.max(0, this.held - dt * 0.5);
    if (this.held < this.seconds) return;
    this.light();
  }
  /** As if the lamp had been on it. */
  light(): void {
    if (this.read) return;
    this.read = true;
    for (const done of this.waiting.splice(0)) done();
  }
  get share(): number {
    return Math.min(1, this.held / this.seconds);
  }
  lit(): Promise<void> {
    return this.read ? Promise.resolve() : new Promise((done) => this.waiting.push(done));
  }
}

/** Seconds until a thing that has to be lit asks for it: it glints, somebody says so, the lamp goes there, and it lights by itself. */
const ASKS = { glints: 4, says: 9, lampGoes: 24, lights: 30 };
/** At the end of a line there is no way on but a light on something. Nobody is kept there who doesn't see it. */
export class LastLight {
  private readonly spots: readonly Spot[];
  private readonly hint: Line;
  private waited = 0;
  constructor(spots: readonly Spot[], hint: Line) {
    this.spots = spots;
    this.hint = hint;
  }
  /** 0 to 1, now and then, once it has been overlooked for a while. */
  get glint(): number {
    return this.waited < ASKS.glints ? 0 : Math.max(0, Math.sin((this.waited - ASKS.glints) * 2.6)) ** 3;
  }
  update(ride: Ride, dt: number): void {
    const next = this.spots.find(({ read }) => !read);
    if (!next) return;
    const before = this.waited;
    this.waited += dt;
    if (before < ASKS.says && this.waited >= ASKS.says) void ride.services.talk.say([this.hint], { after: REST_SECONDS });
    if (this.waited >= ASKS.lampGoes) ride.hands.shineAt(next.position, dt);
    if (this.waited >= ASKS.lights) next.light();
  }
}
