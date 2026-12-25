import * as THREE from "three";
import { clamp, smoothstep } from "../../engine/math.ts";
import { HEAD_TALL, NECK, posed } from "../../life/bodies.ts";
import { HALL_LENGTH } from "../../world/hall-light.ts";
import { A_BIT_RED, BUCKET, hasDripped, type Market, PEOPLE_AT, TOY_SIZE, TOY_X, turnedBy, WATERING } from "./market.ts";
import { springs } from "./people.ts";
import { Room, type RoomHost } from "./room.ts";

const RED_PAINT = new THREE.Color("#e0423a");
/** Seconds it waits for somebody to finish a sentence. */
const WAITS = 0.8;
const REDDENS_AT = 0.8;
/** He looks round at the arrows, jumps, and is under his bucket. */
const LOOKS = { from: 0.5, to: 1.5 };
const JUMPS = { from: 1.5, takes: 0.45 };
const HIDES = { from: 1.7, takes: 0.4 };
/** Seconds: not before there is something to say it about. And where: a narrow window has no room at its sides, but above. */
const SIGN = { from: 2.3, takes: 0.7, wide: [-1.7, 2.3], narrow: [-0.75, 2.72] } as const;
/** Every so often he looks whether it is over. */
const PEEKS = { from: 3.2, every: 3.4, takes: 1.4 };
/** For whoever wants no motion: a crack to look out of. */
const STILL_PEEK = 0.8;

/** Seconds since it began, to 0 for shut and 1 for a crack to look out of. */
function peek(since: number): number {
  const part = since < PEEKS.from ? 0 : (since - PEEKS.from) % PEEKS.every;
  return smoothstep(0, 0.4, part) * (1 - smoothstep(PEEKS.takes - 0.15, PEEKS.takes, part));
}
/**
 * Somebody under a bucket. `crouch` is how small he has made himself, from 0 to 1, when only his feet are to be seen, and
 * `opens` how far he has got up again to look out from under it.
 */
export function hide(market: Market, z: number, { trembles, crouch, opens }: { trembles: number; crouch: number; opens: number }): void {
  const small = 1 - 0.36 * crouch * (1 - 0.45 * opens);
  const holds = { out: 0.4 + opens * 1.8, fore: opens * 0.4 };
  market.toy({ x: TOY_X, z, turn: -0.15, lean: trembles, stretch: small - 1, arms: [holds, holds] });
  // It stands on his head, however low that is.
  const rim = small * (NECK + HEAD_TALL) - BUCKET.tall + 0.02 + opens * 0.16;
  market.bucket(posed(new THREE.Matrix4(), TOY_X, rim * TOY_SIZE, z - opens * 0.06, { turn: -0.15, tilt: -opens * 0.34, lean: trembles, size: TOY_SIZE }));
}

/** The day when everything is red: the walls, the lamps, the duck. One of them hides under his bucket, and the other has a plant to water. */
export class RedDay extends Room {
  protected readonly begins = -3.5;
  protected readonly pace = { share: 0.27, until: 6.8 };
  private readonly market: Market;
  private waited = 0;
  private startled = 0;
  private time = 0;

  constructor(ride: RoomHost, hall: number, market: Market) {
    super(ride, hall);
    ride.tunnel.halls[hall]!.paint.lamp = 0.4;
    this.market = market;
    market.show(hall, () => this.lay(0));
  }
  protected override mayBegin(dt: number): boolean {
    this.waited += dt;
    return this.ride.fast || !this.ride.services.talk.busy || this.waited > WAITS;
  }
  override whistle(): void {
    this.startled = 1;
  }

  protected play(dt: number, into: number): void {
    const { ride, hall, isStill } = this;
    const { audio } = ride.services;
    const since = this.since ?? 0;
    const isRed = since > REDDENS_AT && into < HALL_LENGTH + 1;
    this.paint(isRed ? RED_PAINT : null);
    // The hall ahead is as red, until whatever comes next begins there.
    const next = ride.tunnel.halls[hall + 1];
    if (next && into < HALL_LENGTH - 4) next.paint.wanted = isRed ? RED_PAINT : null;
    this.setMusic(isRed ? 0.12 : 1, 1.2);
    this.startled = Math.max(0, this.startled - dt / 0.9);
    const [before, ticks] = [this.time, turnedBy(since)];
    this.time += dt;
    if (!isStill && this.since !== null) {
      if (ticks > turnedBy(since - dt)) audio.tock(6 - ticks);
      if (hasDripped(before, this.time)) audio.pop(2.1, 0.35);
    }
    this.market.show(hall, () => this.lay(isStill ? 99 : since));
  }
  private paint(color: THREE.Color | null): void {
    this.ride.tunnel.halls[this.hall]!.paint.wanted = color;
  }
  private lay(since: number): void {
    const { market, isStill } = this;
    market.string(this.zAt(0), "down", since);
    const said = springs(clamp((since - SIGN.from) / SIGN.takes, 0, 1));
    const [signX, signY] = this.ride.isNarrow ? SIGN.narrow : SIGN.wide;
    // It hangs over the one who would say so.
    if (said > 0) market.sign(A_BIT_RED, signX, signY, this.zAt(PEOPLE_AT), 1.05 * said, 0.7 * said, -0.05);
    market.gardener(this.zAt(0), isStill ? WATERING : this.time, [1]);
    this.layToy(since);
  }
  private layToy(since: number): void {
    const { market } = this;
    const z = this.zAt(PEOPLE_AT);
    const hidden = since - HIDES.from - HIDES.takes;
    if (hidden >= 0) {
      const opens = (this.isStill ? STILL_PEEK : peek(since)) * (1 - this.startled);
      return hide(market, z, { trembles: this.isStill ? 0 : Math.sin(since * 8) * 0.03, crouch: smoothstep(0, 0.25, hidden) * (1 + this.startled * 0.15), opens });
    }
    const looks = smoothstep(LOOKS.from, LOOKS.from + 0.35, since) * (1 - smoothstep(LOOKS.to - 0.15, LOOKS.to, since));
    const jumps = Math.sin(clamp((since - JUMPS.from) / JUMPS.takes, 0, 1) * Math.PI);
    const throwsUp = smoothstep(JUMPS.from, JUMPS.from + 0.15, since);
    const arm = { out: 0.35 + throwsUp * 1.9 };
    const head = market.toy({ x: TOY_X, y: jumps * 0.3, z, turn: -0.15, stretch: jumps * 0.1, looks: -2 * looks, nods: -0.3 * looks, arms: [arm, arm] });
    const over = smoothstep(0, 1, (since - HIDES.from) / HIDES.takes);
    const [x, y, headZ] = new THREE.Vector3().setFromMatrixPosition(head).toArray();
    const besideX = TOY_X + BUCKET.besideX;
    market.bucket(posed(new THREE.Matrix4(), besideX + (x - besideX) * over, y * over + Math.sin(over * Math.PI) * 0.75, z + (headZ - z) * over, { lean: -Math.sin(over * Math.PI) * 0.5, size: TOY_SIZE }));
  }
  protected forget(): void {
    this.waited = 0;
    this.paint(null);
    this.market.show(this.hall, null);
    const next = this.ride.tunnel.halls[this.hall + 1];
    if (next?.paint.wanted === RED_PAINT) next.paint.wanted = null;
  }
}
