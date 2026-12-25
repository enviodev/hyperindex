import * as THREE from "three";
import { clamp, smoothstep } from "../../engine/math.ts";
import { posed } from "../../life/bodies.ts";
import { HALL_LENGTH } from "../../world/hall-light.ts";
import { BUCKET, GENIUS, hasDripped, type Market, PEOPLE_AT, TOY_SIZE, TOY_X, turnedBy, WATERING } from "./market.ts";
import { springs } from "./people.ts";
import { hide } from "./red-day.ts";
import { Room, type RoomHost } from "./room.ts";

const GREEN_PAINT = new THREE.Color("#66dc7e");
/** Metres into the hall from which they are here: before that they can still be seen in the hall before. */
const HERE_FROM = -HALL_LENGTH + PEOPLE_AT;
/** Seconds: the paint of the day before has to go first. */
const RISES_AT = 0.7;
/** Off with the bucket, up on it, and the crown. */
const TAKES_OFF = { from: 0.4, takes: 0.5 };
const CLIMBS = { from: 0.9, takes: 0.5 };
const CROWNED = { from: 1.4, takes: 0.45 };
const SIGN = { from: 1.6, wide: [1.5, 2.72], narrow: [0.78, 2.72] } as const;
const GROWS = { from: 1.2, takes: 1.4 };
/** Metres that he stands behind his bucket before he is on it. */
const BEHIND = 0.75;

/** The day after. Everything is green, much too green, and he has always known. The gardener waters his plant, which has one flower more. */
export class GreenDay extends Room {
  /** Through the door it can be seen coming. */
  protected readonly begins = -3.5;
  protected readonly pace = { share: 0.36, until: 6.8 };
  private readonly market: Market;
  private bows = 0;
  private time = 0;
  /** Seconds that they have been here. */
  private here = 0;

  constructor(ride: RoomHost, hall: number, market: Market) {
    super(ride, hall);
    ride.tunnel.halls[hall]!.paint.lamp = 0.9;
    this.market = market;
    // All of it, so that the shaders are ready.
    market.show(hall, () => this.lay(99, true));
  }
  override whistle(): void {
    this.bows = 1;
  }
  protected play(dt: number, into: number): void {
    const { isStill, hall } = this;
    const { audio } = this.ride.services;
    if (this.since !== null) this.ride.tunnel.halls[hall]!.paint.wanted = into < HALL_LENGTH + 1 ? GREEN_PAINT : null;
    this.bows = Math.max(0, this.bows - dt / 1.4);
    this.here = into > HERE_FROM ? this.here + dt : 0;
    const since = (this.since ?? 0) - RISES_AT;
    const [before, ticks] = [this.time, turnedBy(since)];
    this.time += dt;
    if (!isStill && this.since !== null) {
      if (ticks > turnedBy(since - dt)) audio.pop(0.8 + ticks * 0.12, 0.8);
      if (hasDripped(before, this.time)) audio.pop(2.1, 0.35);
    }
    this.market.show(hall, () => this.lay(isStill ? 99 : since, this.here > 0));
  }
  private lay(since: number, areHere: boolean): void {
    const { market, isStill } = this;
    market.string(this.zAt(0), "up", since);
    if (!areHere) return;
    const arrives = isStill ? 1 : springs(clamp(this.here / 0.5, 0, 1));
    market.gardener(this.zAt(0), isStill ? WATERING : this.time, [1, smoothstep(GROWS.from, GROWS.from + GROWS.takes, since)], arrives);
    this.layToy(since);
    const [signX, signY] = this.ride.isNarrow ? SIGN.narrow : SIGN.wide;
    const said = springs(clamp((since - SIGN.from) / 0.7, 0, 1));
    if (said > 0) market.sign(GENIUS, signX, signY, this.zAt(PEOPLE_AT) - 0.3, 1.25 * said, 0.46 * said, 0.04);
  }
  private layToy(since: number): void {
    const { market, isStill } = this;
    const z = this.zAt(PEOPLE_AT);
    // As he was the day before.
    if (since < TAKES_OFF.from) return hide(market, z - BEHIND, { trembles: isStill ? 0 : Math.sin(since * 8) * 0.022, opens: smoothstep(0, 0.35, since), cowers: 0.1 });
    const off = smoothstep(0, 1, (since - TAKES_OFF.from) / TAKES_OFF.takes);
    const climbs = clamp((since - CLIMBS.from) / CLIMBS.takes, 0, 1);
    const up = smoothstep(0, 0.8, climbs);
    const proud = springs(clamp((since - CLIMBS.from - CLIMBS.takes * 0.6) / 0.6, 0, 1));
    const bows = Math.sin(this.bows * Math.PI) * 0.45;
    // He can't stand still, he is so good at this.
    const bounces = isStill ? 0 : Math.sin(since * 3.4) * proud;
    const arm = { out: 0.35 + proud * (2.25 + bounces * 0.12) };
    const head = market.toy({
      x: TOY_X,
      y: BUCKET.tall * TOY_SIZE * up + Math.sin(climbs * Math.PI) * 0.4,
      z: z - BEHIND * (1 - up),
      turn: -0.15,
      tilt: -0.08 * proud + bows,
      lean: isStill ? 0 : Math.sin(since * 1.7) * 0.05 * proud,
      stretch: 0.05 * proud + bounces * 0.025,
      nods: -0.12 * proud + bows * 0.5,
      arms: [arm, arm],
    }).clone();
    const [from, over] = [BUCKET.tall * TOY_SIZE + 0.05, Math.sin(off * Math.PI)];
    market.bucket(posed(new THREE.Matrix4(), TOY_X, from * (1 - off) + over * 0.6, z - BEHIND * (1 - off), { size: TOY_SIZE }));
    const crowned = clamp((since - CROWNED.from) / CROWNED.takes, 0, 1);
    if (crowned > 0) market.crown(head, 0.02 + (1 - springs(crowned)) * 0.5, 1.15);
  }
  protected forget(): void {
    this.here = 0;
    this.market.show(this.hall, null);
    const { paint } = this.ride.tunnel.halls[this.hall]!;
    if (paint.wanted === GREEN_PAINT) paint.wanted = null;
  }
  /** It is the last of the two, so it clears the market away. */
  override dispose(): void {
    super.dispose();
    this.market.dispose();
  }
}
