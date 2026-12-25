import * as THREE from "three";
import { clamp, smoothstep } from "../../engine/math.ts";
import { posed } from "../../life/bodies.ts";
import type { Crowd } from "../../world/assets.ts";
import { type Notice, Notices } from "../../play/machines/notices.ts";
import { HALL_LENGTH } from "../../world/hall-light.ts";
import { board, PAINT, put, turned, Workbench } from "../../world/workshop.ts";
import { colors, People, several, springs } from "./people.ts";
import { Room, type RoomHost } from "./room.ts";

/** Bright, and not gloomy: it is only that nobody has thought of a colour. */
const GREY = new THREE.Color("#dde2dc");
/** Metres into the hall of the three desks on each side, and from the middle of the line. */
const DESKS = [6.2, 8.5, 10.8] as const;
const DESK_X = 1.42;
const SITS_X = 1.98;
const DESK_TOP = 0.62;
/** The clock ticks once a second, and nobody moves in between. */
const TURNS_AT = 1.3;
const SIPS = [2.2] as const;
/** Seconds after which the smallest can't help it, and after which the others admit it. */
const TOOTS_AT = 3.8;
const ADMIT = { after: 1.5, each: 0.14 };
/** The colours come back with the engines. */
const CHEERS_AFTER = 1.7;
const SMALLEST = 4;
const SIGN: Notice = { lines: [{ text: "MEETING", size: 190 }, { text: "ABOUT TRAINS", size: 165 }], width: 1.35, height: 0.46, paper: "#e9ebe6", ink: "#33383a", frame: "#8d928f" };

const SUITS = colors(["#6d6a86", "#77748f", "#6d6a86", "#77748f", "#8a86a6", "#6d6a86"]);
const FACES = colors(["#ffe2bd", "#c98d5c", "#f2c08c", "#fff6e6", "#ffe2bd", "#f2c08c"]);
const ENGINES = colors(["#efb52f", "#4a82bd", "#57995a", "#e79aa2", "#e8483c", "#e27a34"]);
const TIE = new THREE.Color("#d9574a");
const BOWLER = new THREE.Color("#6b4a6e");
const MUG = new THREE.Color("#f3e2bf");

/** The railway goes through a meeting. Everybody is very polite about it, and every one of them has a train of their own. */
export class Office extends Room {
  protected readonly begins = -3.5;
  protected readonly pace = { share: 0.2, until: 8 };
  private readonly people: People;
  private readonly things: Record<"desk" | "tie" | "engine", Crowd>;
  private readonly notices = new Notices([SIGN]);
  private readonly at = new THREE.Matrix4();
  private tootedAt = Infinity;
  private admitted = 0;
  private second = -1;

  static async load(ride: RoomHost, hall: number): Promise<Office> {
    const count = DESKS.length * 2;
    const [people, desk, tie, engine] = await Promise.all([People.load(["mug", "bowler"], { isPlain: ride.services.gfx.quality === "low" }), several(officeDesk(), count), several(necktie(), count), several(smallEngine(), count, { inTheirOwnColors: true })]);
    return new Office(ride, hall, people, { desk, tie, engine });
  }
  private constructor(ride: RoomHost, hall: number, people: People, things: Office["things"]) {
    super(ride, hall);
    ride.tunnel.halls[hall]!.paint.lamp = 0.8;
    [this.people, this.things] = [people, things];
    this.group.add(people.group, this.notices.group, ...Object.values(things).map(({ group }) => group));
    this.draw(0, 0);
  }
  override whistle(): void {
    // It is all that they have been waiting for.
    if (this.since !== null && this.since > TURNS_AT) this.tootedAt = Math.min(this.tootedAt, this.since - ADMIT.after);
  }
  protected play(_dt: number, into: number): void {
    const { audio } = this.ride.services;
    const { paint } = this.ride.tunnel.halls[this.hall]!;
    const since = this.since ?? 0;
    if (since > TOOTS_AT && this.tootedAt === Infinity) {
      this.tootedAt = since;
      if (!this.isStill) audio.toot(0.35);
    }
    const cheers = since - this.tootedAt > CHEERS_AFTER;
    paint.wanted = this.since !== null && !cheers && into < HALL_LENGTH ? GREY : null;
    this.setMusic(this.since !== null && !cheers ? 0.15 : 1, 1);
    const second = Math.floor(since);
    if (this.since !== null && !cheers && second !== this.second) audio.tock(second % 2 ? 0 : -1, 0.45);
    this.second = second;
    this.draw(into, since);
  }
  private draw(into: number, since: number): void {
    const { people, things, notices, isStill } = this;
    const { audio } = this.ride.services;
    const ago = since - this.tootedAt;
    people.begin();
    notices.begin();
    for (const crowd of Object.values(things)) crowd.begin();
    notices.show(SIGN, posed(this.at, 0, 2.72, this.zAt(7.4)));
    let admitted = 0;
    for (let i = 0; i < DESKS.length * 2; i++) {
      const side = i % 2 ? 1 : -1;
      const deskAt = DESKS[Math.floor(i / 2)]!;
      const z = this.zAt(deskAt);
      const isSmallest = i === SMALLEST;
      const size = isSmallest ? 0.84 : 1.08;
      const facing = (-side * Math.PI) / 2;
      // Everybody looks where the wagon was at the last tick.
      const seen = Math.atan2(-side * SITS_X, deskAt - Math.max(-2, into - 0.8));
      const turns = isStill ? 1 : smoothstep(TURNS_AT, TURNS_AT + 0.35, since);
      const toSmallest = smoothstep(0.35, 0.7, ago) * (1 - smoothstep(1.3, 1.7, ago)) * (isSmallest || isStill ? 0 : 1);
      const atWagon = clamp(wrap(seen - facing), -1.5, 1.5) * turns;
      const atHim = clamp(wrap(Math.atan2(-SITS_X * 1 - side * SITS_X, -(DESKS[2] - deskAt)) - facing), -1.6, 1.6);
      const sips = isStill ? 0 : Math.max(...SIPS.map((from) => smoothstep(from, from + 0.3, since) * (1 - smoothstep(from + 0.75, from + 1.05, since)))) * (ago > 0 ? 0 : 1);
      const appears = isSmallest ? ago + 0.5 : ago - ADMIT.after - (i % 5) * ADMIT.each;
      const shows = isStill ? (ago > 0 ? 1 : 0) : clamp(appears / 0.5, 0, 1);
      if (shows > 0 && !isSmallest) admitted++;
      const hops = isStill ? 0 : Math.abs(Math.sin(Math.max(0, ago - ADMIT.after) * 5)) * 0.16 * smoothstep(ADMIT.after, ADMIT.after + 0.3, ago);
      const shy = isSmallest && !isStill ? Math.sin(clamp((since - TOOTS_AT + 1.3) / 1, 0, 1) * Math.PI * 2) * 0.7 : 0;
      const head = people.draw({ x: side * SITS_X, y: hops * 0.5, z, size, turn: facing, tilt: 0, looks: atWagon * (1 - toSmallest) + atHim * toSmallest + shy, nods: sips * -0.14, color: SUITS[i]!, wood: FACES[i]! }).clone();
      people.wear("bowler", head.multiply(posed(this.at, 0, hops, 0)), BOWLER);
      things.tie.add(people.on("body", posed(this.at, 0, 0.4, 0.222, { tilt: -0.36 })), TIE);
      things.desk.add(posed(this.at, side * DESK_X, 0, z, { turn: facing }));
      people.shadow(side * DESK_X, z, 0.6, 1.15);
      people.wear("mug", posed(this.at, side * (DESK_X + 0.1 + sips * 0.16), DESK_TOP + 0.13 + sips * 0.24, z + 0.32 - sips * 0.2, { turn: facing, lean: side * sips * 0.5 }), MUG);
      // From under the desk, over its edge, and along it.
      const along = isSmallest ? Math.sin(Math.max(0, ago) * 1.6) * 0.16 : Math.sin(Math.max(0, appears - 0.5) * 2.4 + i) * 0.12;
      if (shows > 0) things.engine.add(posed(this.at, side * (DESK_X - 0.1), DESK_TOP + 0.02 - (1 - springs(shows)) * 0.4, z - 0.12 + (isStill ? 0 : along), { turn: side > 0 ? 0 : Math.PI, size: 1.25 }), ENGINES[i]);
    }
    if (admitted > this.admitted && !isStill) audio.toot(0.22);
    this.admitted = admitted;
    people.end();
    notices.end();
    for (const crowd of Object.values(things)) crowd.end();
  }
  protected forget(): void {
    this.tootedAt = Infinity;
    this.admitted = 0;
    this.second = -1;
    this.ride.tunnel.halls[this.hall]!.paint.wanted = null;
  }
  override dispose(): void {
    super.dispose();
    this.people.dispose();
    this.notices.dispose();
    for (const crowd of Object.values(this.things)) crowd.dispose();
  }
}
const wrap = (angle: number): number => Math.atan2(Math.sin(angle), Math.cos(angle));

/** Whoever sits at it is behind it, at -z, and looks over it along +z. */
function officeDesk(): Workbench {
  const bench = new Workbench("office desk");
  bench.add("paint", put(board(1.15, 0.07, 0.5, 0.025), 0, DESK_TOP - 0.035, 0), PAINT.cream, 0.3);
  bench.add("paint", put(board(1.05, 0.42, 0.05, 0.02), 0, 0.36, 0.18), "#d9c8a8", 0.3);
  for (const side of [-1, 1]) bench.add("paint", put(board(0.09, DESK_TOP - 0.06, 0.42, 0.03), side * 0.5, (DESK_TOP - 0.06) / 2, 0), PAINT.cream, 0.3);
  // A pile of forms, very straight, and one pencil.
  for (let i = 0; i < 4; i++) bench.add("paper", put(board(0.24, 0.028, 0.3, 0.004), 0.38, DESK_TOP + 0.016 + i * 0.03, 0), "#fbefd9");
  bench.add("paint", put(turned(0.014, 0.014, 0.26, 8), 0.17, DESK_TOP + 0.016, 0, { tilt: Math.PI / 2 }), PAINT.yellow, 0);
  return bench;
}
function necktie(): Workbench {
  const bench = new Workbench("tie");
  bench.add("felt", put(turned(0.07, 0.035, 0.22, 4, 0.004).scale(1, 1, 0.25), 0, -0.08, 0));
  return bench.add("felt", put(board(0.075, 0.055, 0.03, 0.014), 0, 0.05, 0));
}
/** It goes along +z. Its boiler is the colour that somebody chose. */
function smallEngine(): Workbench {
  const bench = new Workbench("small engine");
  bench.add("gloss", put(board(0.13, 0.05, 0.32, 0.018), 0, 0.075, 0), PAINT.cream);
  bench.add("gloss", put(turned(0.066, 0.066, 0.2, 16, 0.014), 0, 0.16, 0.06, { tilt: Math.PI / 2 }));
  bench.add("gloss", put(board(0.14, 0.17, 0.11, 0.02), 0, 0.18, -0.1));
  bench.add("gloss", put(board(0.17, 0.03, 0.15, 0.012), 0, 0.275, -0.1), PAINT.cream);
  bench.add("gloss", put(turned(0.036, 0.022, 0.09, 12, 0.006), 0, 0.255, 0.11), PAINT.cream);
  for (const side of [-1, 1]) for (const z of [-0.1, 0.1]) bench.add("gloss", put(turned(0.056, 0.056, 0.04, 16, 0.012), side * 0.075, 0.056, z, { lean: Math.PI / 2 }), PAINT.yellow);
  return bench;
}
