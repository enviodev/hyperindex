import * as THREE from "three";
import { clamp, smoothstep } from "../../engine/math.ts";
import { posed } from "../../life/bodies.ts";
import type { Crowd } from "../../world/assets.ts";
import { board, PAINT, plain, put, turned as lathed, Workbench } from "../../world/workshop.ts";
import type { MachineSounds } from "./machine.ts";
import { type Notice, Notices } from "./notices.ts";
import { crowdOf } from "./sum-checkers.ts";

const DOOR = { width: 0.82, height: 2.34, thick: 0.05 };
/** From the middle of the line. */
const STANDS = 1.86;
/** They stand between the shelves, so that nothing on those is hidden. */
const APART = 2.3;
/** Radians from the wall: shut, they look at whoever is coming, and open they are out of the way. */
const SHUT = 0.95;
const OPEN = -0.15;
const ROWS = 4;
const ROOF = { y: DOOR.height + 0.03, width: STANDS * 2 + 0.3 };
const COLORS = [PAINT.red, PAINT.teal, PAINT.yellow, PAINT.pink, PAINT.blue, PAINT.green, PAINT.orange, PAINT.cream];
/** Where they hold up what they say: nearer the line than they are, or the clock would be in front of it. */
const SAYS_AT = 0.8;
/** Seconds at which each door lets go of its lock. Every one is a little quicker than the last. */
const OPENS = [0.75, 1.15, 1.48, 1.75, 1.97, 2.15, 2.3, 2.42] as const;
const SWINGS = 0.42;
/** All of them are open, and for a moment nobody says anything. */
const WHEN = { falls: 3.05, landed: 3.6 } as const;
const GRAVITY = 9.8;
const IN_THE_DARK = new THREE.Color("#130f14");

const says = (text: string): Notice => ({ lines: [{ text, size: 190 }], width: 1.05, height: 0.3, paper: "#fff4d8", ink: "#31508a", frame: "#c93c2c" });
const AFTER_YOU = says("AFTER YOU");
const NO_AFTER_YOU = says("NO, AFTER YOU");
const SORRY = says("SORRY");

/** Cardboard doors on both sides of the line, with paper locks on, and a cardboard roof that lies on top of them. */
export class PoliteDoors {
  readonly group = new THREE.Group();
  private readonly doors: Crowd;
  private readonly locks: Crowd;
  private readonly roof: Crowd;
  private readonly notices = new Notices([AFTER_YOU, NO_AFTER_YOU, SORRY]);
  private readonly sounds: MachineSounds;
  private before = 0;
  private readonly color = new THREE.Color();

  static async load(sounds: MachineSounds): Promise<PoliteDoors> {
    const [door, lock, roof] = await Promise.all([doorShape(), lockShape(), roofShape()]);
    return new PoliteDoors(sounds, { door, lock, roof });
  }
  private constructor(sounds: MachineSounds, { door, lock, roof }: Record<"door" | "lock" | "roof", THREE.Group>) {
    this.sounds = sounds;
    this.doors = crowdOf(door, ROWS * 2);
    this.locks = crowdOf(lock, ROWS * 2);
    this.roof = crowdOf(roof, ROWS + 1);
    this.group.add(this.doors.group, this.locks.group, this.roof.group, this.notices.group);
    this.update(null, 0);
  }
  /** How far everything overhead has come down, in metres. */
  get dropped(): number {
    return (GRAVITY / 2) * Math.max(0, this.before - WHEN.falls) ** 2;
  }

  /** 0 to 1, how many of them are open. */
  get opened(): number {
    return smoothstep(OPENS[0], OPENS.at(-1)!, this.before);
  }

  /** `since` is null as long as they are locked. `eye` is where somebody sits and looks at them, in metres from the first row. */
  update(since: number | null, eye: number): void {
    const now = since ?? 0;
    if (since !== null) this.hear((moment) => this.before < moment && now >= moment);
    this.before = now;
    const { doors, locks, roof, notices } = this;
    for (const crowd of [doors, locks, roof, notices]) crowd.begin();
    for (const [i, opens] of OPENS.entries()) this.drawDoor(i, now - opens, now);
    for (let row = 0; row < ROWS; row++) this.drawRoof(row, now);
    if (now > WHEN.falls) this.drawLast(now, eye);
    for (const crowd of [doors, locks, roof, notices]) crowd.end();
  }
  private hear(at: (moment: number) => boolean): void {
    const { sounds } = this;
    for (const [i, opens] of OPENS.entries()) {
      if (at(opens - 0.12)) sounds.pop(1 + i * 0.07);
      if (at(opens)) sounds.creak(1 - i * 0.08);
    }
    if (at(WHEN.falls)) sounds.squeak(0.6);
    for (let row = 0; row < ROWS; row++) if (at(WHEN.landed - row * 0.07)) sounds.impact(9, 5, "felt");
    if (at(WHEN.landed + 0.1)) sounds.thump();
  }

  private drawDoor(i: number, age: number, now: number): void {
    const side = i % 2 ? 1 : -1;
    const z = -Math.floor(i / 2) * APART;
    const swing = clamp(age / SWINGS, 0, 1);
    // A little too far, and back.
    const share = age < 0 ? 0 : 1 - (1 - swing) ** 3 + Math.sin(Math.min(age, 1.2) * 7) * 0.12 * Math.exp(-age * 3);
    const angle = SHUT + (OPEN - SHUT) * share;
    const bows = Math.sin(clamp((age - 0.18) / 0.5, 0, 1) * Math.PI) * 0.17;
    // Once there is nothing on top of them, they lie down as well.
    const lies = clamp((now - WHEN.falls - 0.12) / 0.45, 0, 1) ** 2;
    // The hinge is at the wall.
    const hinge = posed(new THREE.Matrix4(), side * STANDS, 0, z + DOOR.width / 2, { turn: -side * (Math.PI / 2 - angle) }).multiply(posed(new THREE.Matrix4(), 0, 0, 0, { tilt: bows + lies * 1.5 }));
    const leaf = hinge.clone().multiply(posed(new THREE.Matrix4(), (-side * DOOR.width) / 2, 0, 0));
    this.doors.add(leaf, this.color.set(COLORS[i]!));
    const isSorry = now > WHEN.falls - 0.32;
    const shows = isSorry ? 1 : smoothstep(0, 0.15, age) * (1 - smoothstep(0.75, 0.9, age));
    if (shows > 0) this.notices.show(isSorry ? SORRY : i % 2 ? NO_AFTER_YOU : AFTER_YOU, posed(new THREE.Matrix4(), side * SAYS_AT, 1.5 - bows * 0.7, z + 0.42, { tilt: bows, size: shows }));
    const falls = Math.max(0, age + 0.12);
    const y = Math.max(0.12, 1.02 - (GRAVITY / 2) * falls * falls);
    const lock = age < -0.12 ? leaf.multiply(posed(new THREE.Matrix4(), -side * 0.3, 1.02, DOOR.thick / 2 + 0.03)) : posed(new THREE.Matrix4(), side * (STANDS - 0.1 - Math.min(falls, 0.5) * 0.5), y, z + DOOR.width * 0.35, { tilt: Math.min(falls * 5, Math.PI / 2), turn: (-side * Math.PI) / 2 });
    this.locks.add(lock);
  }
  private drawRoof(row: number, now: number): void {
    const z = -row * APART;
    // It sags where a door has gone from under it, and then there are none.
    const gone = (i: number) => smoothstep(0, 0.3, now - OPENS[row * 2 + i]!);
    const sags = (gone(0) + gone(1)) * 0.03;
    // The far end first. It comes this way.
    const falling = Math.max(0, now - WHEN.falls - (ROWS - 1 - row) * 0.07);
    const y = Math.max(0.16 + row * 0.02, ROOF.y - sags - (GRAVITY / 2) * falling * falling);
    this.roof.add(posed(new THREE.Matrix4(), 0, y, z, { lean: (gone(1) - gone(0)) * -0.025 + Math.min(falling, 0.3) * (row % 2 ? 0.4 : -0.4) }));
  }
  /** The last sheet of it comes down over the wagon, and it is dark. */
  private drawLast(now: number, eye: number): void {
    const t = clamp((now - WHEN.falls - 0.18) / (WHEN.landed - WHEN.falls - 0.18), 0, 1) ** 2;
    this.roof.add(posed(new THREE.Matrix4(), 0, 3.6 - t * 1.95, eye - 1.9 - (1 - t) * 0.7, { tilt: -Math.PI / 2 + (1 - t) * 0.9, size: [1.5, 1, 1.9] }), this.color.set("#d8c29a").lerp(IN_THE_DARK, t));
  }
  dispose(): void {
    this.group.removeFromParent();
    for (const crowd of [this.doors, this.locks, this.roof, this.notices]) crowd.dispose();
  }
}

/** Its bottom edge is on the floor. It faces +z, and its handle is on both sides, because it can be hung either way. */
async function doorShape(): Promise<THREE.Group> {
  const bench = new Workbench("polite door");
  const { width, height, thick } = DOOR;
  bench.add("paint", put(board(width, height, thick, 0.012), 0, height / 2, 0), "#ffffff", 0.5);
  for (const [y, tall] of [[0.52, 0.72], [1.62, 1.0]] as const) for (const face of [-1, 1]) bench.add("paint", put(board(width * 0.72, tall, 0.016, 0.006), 0, y, (face * thick) / 2), "#c9b79a", 0.3);
  return bench.glue();
}
/** A padlock cut out of paper, and a little proud of itself. */
async function lockShape(): Promise<THREE.Group> {
  const bench = new Workbench("paper padlock");
  bench.add("gloss", put(board(0.2, 0.17, 0.05, 0.02), 0, -0.05, 0), PAINT.yellow).add("gloss", put(plain(new THREE.TorusGeometry(0.066, 0.018, 8, 16, Math.PI)), 0, 0.035, 0), "#8b94a6");
  return bench.add("gloss", put(lathed(0.024, 0.024, 0.02, 12, 0.004), 0, -0.04, 0.026, { tilt: Math.PI / 2 }), "#3a2f28").glue();
}
/** One sheet, with tape along the edges. */
async function roofShape(): Promise<THREE.Group> {
  const bench = new Workbench("cardboard roof");
  bench.add("card", board(ROOF.width, 0.035, APART - 0.04, 0.01));
  for (const side of [-1, 1]) bench.add("card", put(board(ROOF.width, 0.04, 0.09, 0.006), 0, 0, side * (APART / 2 - 0.1)), "#efe3c0");
  return bench.glue();
}
