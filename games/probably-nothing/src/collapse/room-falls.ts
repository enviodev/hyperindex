import * as THREE from "three";
import type { GameAudio } from "../engine/audio.ts";
import type { Gfx } from "../engine/gfx.ts";
import { approach, clamp, lerp, Random, smoothstep } from "../engine/math.ts";
import { BACK, CEILING, DESK } from "../cabin/floor-plan.ts";
import { Physics } from "../play/physics.ts";
import { board, PAINT, put, Workbench } from "../world/workshop.ts";
import { EYE, HURRIES, Smash } from "./smash/smash.ts";
import { SMASHES } from "./smash/smashes.ts";

/** One way for the room to come down. It is there from the start, out of sight, so that nothing has to be made when it goes. */
export interface RoomFall {
  start(): void;
  /** True once there is nothing left to see but the cloth. */
  update(dt: number): boolean;
  /** Last of all in every frame, until the cloth is down: whoever comes and goes by themselves doesn't come back into a room that is gone. */
  keepGone?(): void;
  dispose?(): void;
}

const SLATS = 7;
const SLIDE = { desk: new THREE.Vector3(-0.5, DESK, -0.8), edge: new THREE.Vector3(-0.02, DESK, -0.42) };

/** The tin comes out, GM-9 goes with it, and everything above turns out to have been standing on them. */
export class TinFall implements RoomFall {
  private readonly slats: THREE.Group[];
  private readonly physics = new Physics({ floorY: 0, halfWidth: 2.6, limit: 24 });
  private readonly parts: { gm9: THREE.Object3D; shelf: THREE.Object3D; onShelf: THREE.Object3D; lamp: THREE.Object3D };
  private readonly audio: GameAudio;
  private readonly isStill: boolean;
  private age = -1;
  private dropped = 0;
  /** Where GM-9 stood. */
  private readonly from = new THREE.Vector3();

  static async load(parts: { scene: THREE.Scene; gm9: THREE.Object3D; shelf: THREE.Object3D; onShelf: THREE.Object3D; lamp: THREE.Object3D; audio: GameAudio; isStill: boolean }): Promise<TinFall> {
    const slats = await Promise.all(Array.from({ length: SLATS }, (_, i) => new Workbench(`slat-${i}`).add("wood", put(board(1.5, 0.045, 0.2, 0.012), 0, 0, 0)).glue()));
    return new TinFall(slats, parts);
  }
  private constructor(slats: THREE.Group[], { scene, audio, isStill, ...parts }: Parameters<typeof TinFall.load>[0]) {
    [this.slats, this.parts, this.audio, this.isStill] = [slats, parts, audio, isStill];
    const random = new Random("slats");
    for (const [i, slat] of slats.entries()) {
      slat.visible = false;
      // Behind GM-9 first, and none of them right before the eyes.
      slat.position.set(random.range(-0.5, 0.9), CEILING + 0.1, -0.95 + (i % 4) * 0.24);
      slat.rotation.set(0, random.range(-0.25, 0.25), 0);
      slat.userData["madeOf"] = "wood";
      scene.add(slat);
    }
    this.physics.onImpact = ({ body, object }, speed) => audio.impact(body.mass, speed, object.userData["madeOf"], body.position.x / 3);
  }
  start(): void {
    this.age = 0;
    this.from.copy(this.parts.gm9.position);
    this.audio.scrape();
    this.audio.creak(1.4);
  }
  update(dt: number): boolean {
    if (this.age < 0) return false;
    const before = this.age;
    this.age += dt;
    const { age } = this;
    const { gm9, shelf, onShelf, lamp } = this.parts;
    const isAt = (when: number) => before < when && age >= when;
    // Off the tin, along the desk, and over the edge of it.
    const drop = smoothstep(0.1, 0.4, age);
    const slide = smoothstep(0.35, 1.15, age);
    const over = Math.max(0, age - 1.15);
    gm9.position.lerpVectors(this.from, SLIDE.desk, drop).lerp(SLIDE.edge, slide);
    gm9.position.y -= 4.9 * over * over;
    gm9.position.z += over * 0.5;
    gm9.rotation.set(over * 3.2, 0.72 + slide * 0.7, -0.22 * Math.sin(drop * Math.PI) - 0.1 * slide);
    gm9.visible = gm9.position.y > 0.05;
    if (isAt(0.4)) this.audio.clunk(0.7);
    if (isAt(1.55)) this.audio.impact(1.2, 4, "wood", -0.2);
    // The shelf that the telephone is on has lost what it was nailed to.
    const tilt = smoothstep(0.6, 1.2, age) * 0.3;
    shelf.rotation.z = tilt;
    onShelf.position.x -= approach(0, smoothstep(0.9, 1.7, age) * 0.4, 3, dt);
    onShelf.position.y = Math.max(0.1, onShelf.position.y - Math.max(0, age - 1.3) * dt * 6);
    if (!this.isStill) lamp.rotation.z = Math.sin(age * 5) * 0.32 * smoothstep(0.2, 1, age);
    if (isAt(0.7)) this.audio.rattle(7, 1.2, "wood");
    // One after the other, and then all of them.
    while (this.dropped < SLATS && age > 0.75 + this.dropped * 0.2) {
      const slat = this.slats[this.dropped]!;
      slat.visible = true;
      slat.updateMatrixWorld();
      this.physics.add(slat, "box", 0.8, new THREE.Vector3((this.dropped % 2 ? 1 : -1) * 0.35, -1.6, 0.1));
      this.dropped++;
    }
    this.physics.update(dt, 50);
    return age > 2.35;
  }
}

const CRUMBS = 48;
const PAPER = new THREE.Color("#f4ead0");
/** How much light comes from all sides once there is only paper. */
const BRIGHT = 0.3;
/** In seconds. Each stroke takes longer than the one before, and takes more with it. */
const STROKES = { count: 12, from: 0.15, last: 3.9, slower: 1.4, wider: 1.7 };

/** Everything in the room goes, the smallest first. It turns out to have been drawn, and then the paper turns out to be thin. */
export class RubberFall implements RoomFall {
  private readonly parts: Parameters<typeof RubberFall.load>[0];
  private readonly smash: Smash;
  private readonly crumbs: { object: THREE.Object3D; velocity: THREE.Vector3 }[];
  /** In the order that they go. */
  private things: readonly THREE.Object3D[] = [];
  /** What wasn't to be seen when it began, such as a patch of sun. It goes with the last of them. */
  private hidden: readonly THREE.Object3D[] = [];
  private age = -1;
  private strokes = 0;
  private gone = 0;
  private next = 0;
  private wasLit = 0;

  /** `half` is what is left half there, and `eyesAt` where the eyes are, along the room. */
  static async load(parts: { scene: THREE.Scene; half: THREE.Object3D; audio: GameAudio; gfx: Pick<Gfx, "dip" | "fadeTo" | "reducedMotion">; eyesAt: number; hasSeenIt: boolean }): Promise<RubberFall> {
    const { scene, audio, gfx } = parts;
    const [smash, crumb] = await Promise.all([Smash.load(SMASHES.rubber!, { scene, audio, gfx, railway: null }), new Workbench("crumb").add("felt", put(board(0.05, 0.02, 0.022, 0.006), 0, 0, 0), PAINT.pink).glue()]);
    const crumbs = Array.from({ length: CRUMBS }, () => {
      const object = crumb.clone();
      object.visible = false;
      scene.add(object);
      return { object, velocity: new THREE.Vector3() };
    });
    return new RubberFall(parts, smash, crumbs);
  }
  private constructor(parts: RubberFall["parts"], smash: Smash, crumbs: RubberFall["crumbs"]) {
    [this.parts, this.smash, this.crumbs] = [parts, smash, crumbs];
  }
  start(): void {
    this.age = 0;
    const { scene, half } = this.parts;
    this.wasLit = scene.environmentIntensity;
    // Light has to stay, or nobody would see the paper.
    const stays = new Set<THREE.Object3D>([half, ...this.smash.objects, ...this.crumbs.map(({ object }) => object)]);
    const all = scene.children.filter((thing) => !stays.has(thing) && !(thing instanceof THREE.Light) && !(thing instanceof THREE.Camera));
    const drawn = all.filter(({ visible }) => visible);
    this.hidden = all.filter(({ visible }) => !visible);
    const size = new Map(drawn.map((thing) => [thing, new THREE.Box3().setFromObject(thing).getSize(new THREE.Vector3()).length()]));
    this.things = drawn.sort((a, b) => size.get(a)! - size.get(b)!);
  }
  /** One stroke. Its crumbs come from the largest thing in it. */
  private rub(): void {
    const { things } = this;
    const share = ++this.strokes / STROKES.count;
    this.gone = Math.ceil(things.length * share ** STROKES.wider);
    const thing = things[this.gone - 1];
    if (!thing) return;
    const middle = new THREE.Box3().setFromObject(thing).getCenter(new THREE.Vector3());
    // Those of the walls would be in the middle of the room.
    middle.z = clamp(middle.z, BACK, -0.3);
    this.parts.audio.scrape(0.6 + share * 0.6);
    const count = 4 + Math.round(share * 6);
    for (let i = 0; i < count; i++) {
      const { object, velocity } = this.crumbs[this.next++ % CRUMBS]!;
      const aside = (i - (count - 1) / 2) * (1 + share);
      object.visible = true;
      object.position.copy(middle).add(new THREE.Vector3(aside * 0.09, (i % 2) * 0.08, 0.05));
      object.rotation.set(i, i * 2, 0);
      velocity.set(aside * 0.4, 0.7, 0.4);
    }
  }
  update(dt: number): boolean {
    if (this.age < 0) return false;
    const { smash, things, parts: { half, scene, eyesAt, hasSeenIt } } = this;
    const { begins, beginsAgain } = SMASHES.rubber!;
    this.age += dt * (hasSeenIt && this.age < beginsAgain ? HURRIES : 1);
    const { age } = this;
    const { count, from, last, slower } = STROKES;
    while (this.strokes < count && age > from + (last - from) * (this.strokes / (count - 1)) ** slower) this.rub();
    if (age >= begins) half.visible = false;
    for (const { object, velocity } of this.crumbs) {
      if (!object.visible) continue;
      velocity.y -= 5 * dt;
      object.position.addScaledVector(velocity, dt);
      if (object.position.y < 0) object.visible = false;
    }
    // Behind the last of it is the paper.
    if (this.gone === things.length) scene.background = PAPER;
    // The lamps have gone, and a white sheet is as bright as day.
    scene.environmentIntensity = lerp(this.wasLit, BRIGHT, smoothstep(last, begins + 0.6, age));
    smash.update(age, eyesAt - EYE.z);
    return smash.isOver;
  }
  keepGone(): void {
    const { things, gone, hidden } = this;
    for (const thing of [...things.slice(0, gone), ...(gone > 0 && gone === things.length ? hidden : [])]) thing.visible = false;
  }
  dispose(): void {
    this.smash.dispose();
  }
}
