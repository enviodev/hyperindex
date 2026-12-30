import * as THREE from "three";
import { clamp, smoothstep } from "../../engine/math.ts";
import { posed } from "../../life/bodies.ts";
import type { Crowd } from "../../world/assets.ts";
import { board, PAINT, plain, put, scrap, turned as lathed, Workbench } from "../../world/workshop.ts";
import type { Piece, Tunnel } from "../../world/tunnel.ts";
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
const COLORS = [PAINT.red, PAINT.teal, PAINT.yellow, PAINT.pink, PAINT.blue, PAINT.green, PAINT.orange, PAINT.cream];
/** Where they hold up what they say: nearer the line than they are, or the clock would be in front of it. */
const SAYS_AT = 0.8;
/** Seconds at which each door lets go of its lock. Every one is a little quicker than the last. */
const OPENS = [0.75, 1.15, 1.48, 1.75, 1.97, 2.15, 2.3, 2.42] as const;
const SWINGS = 0.42;
const GRAVITY = 9.8;
/** More than any piece of the halls has, so that each has a way of its own to fall. */
const KEYS_FROM = 1e8;

const says = (text: string): Notice => ({ lines: [{ text, size: 190 }], width: 1.05, height: 0.3, paper: "#fff4d8", ink: "#31508a", frame: "#c93c2c" });
const AFTER_YOU = says("AFTER YOU");
const NO_AFTER_YOU = says("NO, AFTER YOU");

type Falls = NonNullable<Tunnel["falls"]>;
/** Cardboard doors on both sides of the line, with paper locks on. */
export class PoliteDoors {
  readonly group = new THREE.Group();
  private readonly doors: Crowd;
  private readonly locks: Crowd;
  private readonly notices = new Notices([AFTER_YOU, NO_AFTER_YOU]);
  private readonly sounds: MachineSounds;
  private before = 0;
  private readonly color = new THREE.Color();
  private readonly inverse = new THREE.Matrix4();

  static async load(sounds: MachineSounds): Promise<PoliteDoors> {
    const [door, lock] = await Promise.all([doorShape(), lockShape()]);
    return new PoliteDoors(sounds, { door, lock });
  }
  private constructor(sounds: MachineSounds, { door, lock }: Record<"door" | "lock", THREE.Group>) {
    this.sounds = sounds;
    this.doors = crowdOf(door, ROWS * 2);
    this.locks = crowdOf(lock, ROWS * 2);
    this.group.add(this.doors.group, this.locks.group, this.notices.group);
    this.update(null);
  }
  /** 0 to 1, how many of them are open. */
  get opened(): number {
    return smoothstep(OPENS[0], OPENS.at(-1)!, this.before);
  }

  /** `since` is null as long as they are locked. `falls` is what becomes of whatever stands in the line, once that comes down. */
  update(since: number | null, falls: Falls | null = null): void {
    const now = since ?? 0;
    if (since !== null) this.hear((moment) => this.before < moment && now >= moment);
    this.before = now;
    const { doors, locks, notices } = this;
    for (const crowd of [doors, locks, notices]) crowd.begin();
    for (const [i, opens] of OPENS.entries()) this.drawDoor(i, now - opens, falls);
    for (const crowd of [doors, locks, notices]) crowd.end();
  }
  private hear(at: (moment: number) => boolean): void {
    const { sounds } = this;
    for (const [i, opens] of OPENS.entries()) {
      if (at(opens - 0.12)) sounds.pop(1 + i * 0.07);
      if (at(opens)) sounds.creak(1 - i * 0.08);
    }
  }

  private drawDoor(i: number, age: number, falls: Falls | null): void {
    const side = i % 2 ? 1 : -1;
    const z = -Math.floor(i / 2) * APART;
    const swing = clamp(age / SWINGS, 0, 1);
    // A little too far, and back.
    const share = age < 0 ? 0 : 1 - (1 - swing) ** 3 + Math.sin(Math.min(age, 1.2) * 7) * 0.12 * Math.exp(-age * 3);
    const angle = SHUT + (OPEN - SHUT) * share;
    const bows = Math.sin(clamp((age - 0.18) / 0.5, 0, 1) * Math.PI) * 0.17;
    // The hinge is at the wall.
    const hinge = posed(new THREE.Matrix4(), side * STANDS, 0, z + DOOR.width / 2, { turn: -side * (Math.PI / 2 - angle) }).multiply(posed(new THREE.Matrix4(), 0, 0, 0, { tilt: bows }));
    const leaf = hinge.clone().multiply(posed(new THREE.Matrix4(), (-side * DOOR.width) / 2, 0, 0));
    this.doors.add(this.goes(leaf, "doorFlap", i, falls), this.color.set(COLORS[i]!));
    const shows = smoothstep(0, 0.15, age) * (1 - smoothstep(0.75, 0.9, age));
    if (shows > 0) this.notices.show(i % 2 ? NO_AFTER_YOU : AFTER_YOU, posed(new THREE.Matrix4(), side * SAYS_AT, 1.5 - bows * 0.7, z + 0.42, { tilt: bows, size: shows }));
    const loose = Math.max(0, age + 0.12);
    const y = Math.max(0.12, 1.02 - (GRAVITY / 2) * loose * loose);
    const lock = age < -0.12 ? leaf.multiply(posed(new THREE.Matrix4(), -side * 0.3, 1.02, DOOR.thick / 2 + 0.03)) : posed(new THREE.Matrix4(), side * (STANDS - 0.1 - Math.min(loose, 0.5) * 0.5), y, z + DOOR.width * 0.35, { tilt: Math.min(loose * 5, Math.PI / 2), turn: (-side * Math.PI) / 2 });
    this.locks.add(this.goes(lock, "key", ROWS * 2 + i, falls));
  }
  /** In the scene it is somewhere else than in here. */
  private goes(at: THREE.Matrix4, piece: Piece, key: number, falls: Falls | null): THREE.Matrix4 {
    if (!falls) return at;
    const { matrixWorld } = this.group;
    return falls(at.premultiply(matrixWorld), piece, KEYS_FROM + key).clone().premultiply(this.inverse.copy(matrixWorld).invert());
  }
  dispose(): void {
    this.group.removeFromParent();
    for (const { group } of [this.doors, this.locks]) scrap(group);
    for (const crowd of [this.doors, this.locks, this.notices]) crowd.dispose();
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
