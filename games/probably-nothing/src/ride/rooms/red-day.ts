import * as THREE from "three";
import { clamp, smoothstep } from "../../engine/math.ts";
import { posed } from "../../life/bodies.ts";
import type { Crowd } from "../../world/assets.ts";
import { HALL_LENGTH } from "../../world/hall-light.ts";
import { A_BIT_RED, crate, CROWD_AT, Market, RED_PAINT, somebody, STRING_AT } from "./market.ts";
import { several, springs } from "./people.ts";
import { Room, type RoomHost } from "./room.ts";

/** Seconds it waits for somebody to finish a sentence. */
const WAITS = 0.8;
const REDDENS_AT = 0.8;
/** Everybody has understood. */
const HIDES = { from: 1.5, each: 0.16, takes: 0.55 };
const LEAF = { from: 4, takes: 1.6 };
const CRATE_X = 1.5;
/** Where they stand on an ordinary day, and what they squeeze into when it isn't: two in front, and two over their shoulders. */
const STANDS = [[1.08, 0.3], [1.5, -0.12], [1.92, 0.26], [2.2, -0.3]] as const;
const SQUEEZES = [[1.18, -0.4], [1.8, -0.42], [1.42, -0.95], [2.08, -1.0]] as const;
/** Seconds: not before there is something to say it about. And where: a narrow window has no room at its sides, but above. */
const SIGN = { from: 2.6, takes: 0.7, wide: [-1.62, 2.12], narrow: [-0.75, 2.72] } as const;
/** Dark, so that it can be told from the head when both are red. */
const HAT = new THREE.Color("#4a66b0");

/** The day when everything is red: the walls, the lamps, the duck. One of them has a plant to water. */
export class RedDay extends Room {
  protected readonly begins = -3.5;
  protected readonly pace = { share: 0.27, until: 6.8 };
  private readonly market: Market;
  private readonly crates: Crowd;
  private readonly at = new THREE.Matrix4();
  private waited = 0;
  private ticks = 0;
  private startled = 0;

  static async load(ride: RoomHost, hall: number): Promise<RedDay> {
    const [market, crates] = await Promise.all([Market.load(ride.services.gfx.quality === "low", [A_BIT_RED]), several(crate(), 1)]);
    return new RedDay(ride, hall, market, crates);
  }
  private constructor(ride: RoomHost, hall: number, market: Market, crates: Crowd) {
    super(ride, hall);
    ride.tunnel.halls[hall]!.paint.lamp = 0.4;
    [this.market, this.crates] = [market, crates];
    this.group.add(market.group, crates.group);
    this.crates.begin();
    this.crates.add(posed(this.at, CRATE_X, 0, this.zAt(CROWD_AT), { size: 1.1 }));
    this.crates.end();
    this.draw(0, 0);
  }
  protected override mayBegin(dt: number): boolean {
    this.waited += dt;
    return this.ride.fast || !this.ride.services.talk.busy || this.waited > WAITS;
  }
  override whistle(): void {
    this.startled = 1;
  }

  protected play(dt: number, into: number): void {
    const { ride, hall } = this;
    const since = this.since ?? 0;
    const isRed = since > REDDENS_AT && into < HALL_LENGTH + 1;
    this.paint(isRed ? RED_PAINT : null);
    // The hall ahead is as red, until whatever comes next begins there.
    const next = ride.tunnel.halls[hall + 1];
    if (next && into < HALL_LENGTH - 4) next.paint.wanted = isRed ? RED_PAINT : null;
    this.setMusic(isRed ? 0.12 : 1, 1.2);
    this.startled = Math.max(0, this.startled - dt / 0.9);
    this.draw(dt, this.isStill ? 99 : since);
  }
  private paint(color: THREE.Color | null): void {
    this.ride.tunnel.halls[this.hall]!.paint.wanted = color;
  }
  private draw(dt: number, since: number): void {
    const { market } = this;
    const { audio } = this.ride.services;
    market.begin(dt);
    const ticks = market.string(this.zAt(STRING_AT), "down", since);
    if (ticks > this.ticks && !this.isStill) audio.tock(6 - ticks);
    this.ticks = ticks;
    for (const [i, [x, back]] of STANDS.entries()) this.drawOne(i, x, back, since);
    // It hangs over the one who would say so.
    const said = springs(clamp((since - SIGN.from) / SIGN.takes, 0, 1));
    const [signX, signY] = this.ride.isNarrow ? SIGN.narrow : SIGN.wide;
    if (said > 0) market.sign(A_BIT_RED, signX, signY, this.zAt(CROWD_AT), 1.05 * said, 0.7 * said, { lean: -0.05 });
    if (market.water(this.zAt(0), smoothstep(LEAF.from, LEAF.from + LEAF.takes, since), this.isStill) && this.since !== null) audio.pop(2.1, 0.35);
    market.end();
  }
  /** Looks round, jumps, and is behind the crate, with only the eyes over it. */
  private drawOne(i: number, x: number, back: number, since: number): void {
    const { people } = this.market;
    const t = clamp((since - HIDES.from - i * HIDES.each) / HIDES.takes, 0, 1);
    const hides = smoothstep(0, 1, t);
    const [hiddenX, hiddenBack] = SQUEEZES[i]!;
    const low = i < 2 ? 1.5 : 0;
    const cowers = hides * (0.1 + this.startled * 0.14) * low;
    const breathes = this.isStill ? 0 : Math.sin(since * 2.4 + i * 1.7) * 0.02 * hides;
    const hat = people.draw({
      x: x + (hiddenX - x) * hides,
      y: Math.sin(t * Math.PI) * 0.35,
      z: this.zAt(CROWD_AT) + back + (hiddenBack - back) * hides,
      size: 1.12,
      turn: (1 - hides) * (i % 2 ? 0.5 : -0.4),
      lean: (i % 2 ? 1 : -1) * 0.1 * hides,
      stretch: -cowers + breathes,
      nods: (i < 2 ? -0.05 : 0.1) * hides,
      ...somebody(i),
    });
    people.wear("cap", hat.multiply(posed(this.at, 0, 0.035 * hides, -0.03 * hides, { tilt: -0.14 * hides })), HAT);
  }
  protected forget(): void {
    this.waited = this.ticks = 0;
    this.paint(null);
    const next = this.ride.tunnel.halls[this.hall + 1];
    if (next?.paint.wanted === RED_PAINT) next.paint.wanted = null;
  }
  override dispose(): void {
    super.dispose();
    this.market.dispose();
    this.crates.dispose();
  }
}
