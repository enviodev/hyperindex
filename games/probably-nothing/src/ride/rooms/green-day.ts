import * as THREE from "three";
import { clamp, smoothstep } from "../../engine/math.ts";
import { posed } from "../../life/bodies.ts";
import type { Crowd } from "../../world/assets.ts";
import { HALL_LENGTH } from "../../world/hall-light.ts";
import { ALL_GENIUSES, CROWD_AT, FIRST, GREEN_PAINT, Market, paperCrown, somebody, step, STRING_AT } from "./market.ts";
import { several, springs } from "./people.ts";
import { Room, type RoomHost } from "./room.ts";

/** Where it hangs. A narrow window has no room at its sides, but above. */
const SIGN = { wide: [1.62, 2.62], narrow: [0.75, 2.66] } as const;
/** Seconds: the paint of the day before has to go first. */
const RISES_AT = 0.7;
const JUMPS = { from: 1.6, each: 0.22, takes: 0.6 };
/** Every step of the podium is the first one. They are as high as each of them thinks. */
const STEPS = [0.72, 0.9, 0.8, 1] as const;
const stepX = (i: number): number => 1.04 + i * 0.4;

/** The day after. Everything is green, much too green, and all four of them saw it coming. The gardener waters his plant. */
export class GreenDay extends Room {
  /** Through the door it can be seen coming. */
  protected readonly begins = -3.5;
  protected readonly pace = { share: 0.36, until: 6.8 };
  private readonly market: Market;
  private readonly crowns: Crowd;
  private readonly steps: Crowd;
  private readonly at = new THREE.Matrix4();
  private ticks = 0;
  private bows = 0;

  static async load(ride: RoomHost, hall: number): Promise<GreenDay> {
    const [market, crowns, steps] = await Promise.all([Market.load(ride.services.gfx.quality === "low", [ALL_GENIUSES, FIRST]), several(paperCrown(), STEPS.length), several(step(), STEPS.length)]);
    return new GreenDay(ride, hall, market, crowns, steps);
  }
  private constructor(ride: RoomHost, hall: number, market: Market, crowns: Crowd, steps: Crowd) {
    super(ride, hall);
    ride.tunnel.halls[hall]!.paint.lamp = 0.9;
    [this.market, this.crowns, this.steps] = [market, crowns, steps];
    this.group.add(market.group, crowns.group, steps.group);
    this.steps.begin();
    for (const [i, height] of STEPS.entries()) this.steps.add(posed(this.at, stepX(i), 0, this.zAt(CROWD_AT), { size: [1, height, 1] }));
    this.steps.end();
    this.draw(0, 0);
  }
  override whistle(): void {
    this.bows = 1;
  }
  protected play(dt: number, into: number): void {
    const { paint } = this.ride.tunnel.halls[this.hall]!;
    if (this.since !== null) paint.wanted = into < HALL_LENGTH + 1 ? GREEN_PAINT : null;
    this.bows = Math.max(0, this.bows - dt / 1.4);
    this.draw(dt, this.isStill ? 99 : (this.since ?? 0) - RISES_AT);
  }
  private draw(dt: number, since: number): void {
    const { market, crowns } = this;
    const { audio } = this.ride.services;
    market.begin(dt);
    const ticks = market.string(this.zAt(STRING_AT), "up", since);
    if (ticks > this.ticks && !this.isStill) audio.pop(0.8 + ticks * 0.12, 0.8);
    this.ticks = ticks;
    crowns.begin();
    for (const [i, height] of STEPS.entries()) this.drawOne(i, height, since);
    crowns.end();
    const [signX, signY] = this.ride.isNarrow ? SIGN.narrow : SIGN.wide;
    if (since > JUMPS.from) market.sign(ALL_GENIUSES, signX, signY, this.zAt(CROWD_AT) - 0.35, 1.3 * grown(since), 0.72 * grown(since), { lean: 0.04 });
    // The leaf is still there from yesterday.
    if (market.water(this.zAt(0), 1, this.isStill) && this.since !== null) audio.pop(2.1, 0.35);
    market.end();
  }
  private drawOne(i: number, height: number, since: number): void {
    const { market } = this;
    const [x, z] = [stepX(i), this.zAt(CROWD_AT)];
    market.sign(FIRST, x, height - 0.24, z + 0.22, 0.3, 0.36);
    const t = clamp((since - JUMPS.from - i * JUMPS.each) / JUMPS.takes, 0, 1);
    const up = smoothstep(0, 0.8, t);
    const proud = springs(t);
    const bows = Math.sin(this.bows * Math.PI) * 0.5;
    const sways = this.isStill ? 0 : Math.sin(since * 2 + i * 1.9) * 0.05 * proud;
    const head = market.people.draw({
      x,
      y: height * up + Math.sin(t * Math.PI) * 0.45,
      z: z - 0.5 * (1 - up),
      size: 0.88,
      tilt: -0.13 * proud + bows,
      lean: sways,
      stretch: 0.06 * proud,
      // Each of them looks down on the next.
      looks: (i % 2 ? -0.4 : 0.4) * proud,
      nods: -0.16 * proud,
      ...somebody(i),
    });
    if (proud > 0) this.crowns.add(head.multiply(posed(this.at, 0, (1 - Math.min(1, t)) * 0.4, 0, { size: 1.32 })));
  }
  protected forget(): void {
    this.ticks = 0;
    const { paint } = this.ride.tunnel.halls[this.hall]!;
    if (paint.wanted === GREEN_PAINT) paint.wanted = null;
  }
  override dispose(): void {
    super.dispose();
    this.market.dispose();
    this.crowns.dispose();
    this.steps.dispose();
  }
}
const grown = (since: number): number => Math.max(0.01, springs(clamp((since - JUMPS.from) / 0.7, 0, 1)));
