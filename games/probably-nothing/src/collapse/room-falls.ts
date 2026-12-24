import * as THREE from "three";
import type { GameAudio } from "../engine/audio.ts";
import { approach, clamp, Random, smoothstep } from "../engine/math.ts";
import { BACK, CEILING, DESK } from "../cabin/floor-plan.ts";
import { Physics } from "../play/physics.ts";
import { board, PAINT, put, Workbench } from "../world/workshop.ts";

/** One way for the room to come down. It is there from the start, out of sight, so that nothing has to be made when it goes. */
export interface RoomFall {
  start(): void;
  /** True once there is nothing left to see but the cloth. */
  update(dt: number): boolean;
}

const SLATS = 7;
const SLIDE = { from: new THREE.Vector3(-0.74, DESK + 0.122, -1.04), desk: new THREE.Vector3(-0.5, DESK, -0.8), edge: new THREE.Vector3(-0.02, DESK, -0.42) };

/** The tin comes out, the radio goes with it, and everything above turns out to have been standing on them. */
export class TinFall implements RoomFall {
  private readonly slats: THREE.Group[];
  private readonly physics = new Physics({ floorY: 0, halfWidth: 2.6, limit: 24 });
  private readonly parts: { radio: THREE.Object3D; shelf: THREE.Object3D; onShelf: THREE.Object3D; lamp: THREE.Object3D };
  private readonly audio: GameAudio;
  private readonly isStill: boolean;
  private age = -1;
  private dropped = 0;

  static async load(parts: { scene: THREE.Scene; radio: THREE.Object3D; shelf: THREE.Object3D; onShelf: THREE.Object3D; lamp: THREE.Object3D; audio: GameAudio; isStill: boolean }): Promise<TinFall> {
    const slats = await Promise.all(Array.from({ length: SLATS }, (_, i) => new Workbench(`slat-${i}`).add("wood", put(board(1.5, 0.045, 0.2, 0.012), 0, 0, 0)).glue()));
    return new TinFall(slats, parts);
  }
  private constructor(slats: THREE.Group[], { scene, audio, isStill, ...parts }: Parameters<typeof TinFall.load>[0]) {
    [this.slats, this.parts, this.audio, this.isStill] = [slats, parts, audio, isStill];
    const random = new Random("slats");
    for (const [i, slat] of slats.entries()) {
      slat.visible = false;
      // Behind the radio first, and none of them right before the eyes.
      slat.position.set(random.range(-0.5, 0.9), CEILING + 0.1, -0.95 + (i % 4) * 0.24);
      slat.rotation.set(0, random.range(-0.25, 0.25), 0);
      slat.userData["madeOf"] = "wood";
      scene.add(slat);
    }
    this.physics.onImpact = ({ body, object }, speed) => audio.impact(body.mass, speed, object.userData["madeOf"], body.position.x / 3);
  }
  start(): void {
    this.age = 0;
    this.audio.scrape();
    this.audio.creak(1.4);
  }
  update(dt: number): boolean {
    if (this.age < 0) return false;
    const before = this.age;
    this.age += dt;
    const { age } = this;
    const { radio, shelf, onShelf, lamp } = this.parts;
    const isAt = (when: number) => before < when && age >= when;
    // Off the tin, along the desk, and over the edge of it.
    const drop = smoothstep(0.1, 0.4, age);
    const slide = smoothstep(0.35, 1.15, age);
    const over = Math.max(0, age - 1.15);
    radio.position.lerpVectors(SLIDE.from, SLIDE.desk, drop).lerp(SLIDE.edge, slide);
    radio.position.y -= 4.9 * over * over;
    radio.position.z += over * 0.5;
    radio.rotation.set(over * 3.2, 0.42 + slide * 0.7, -0.22 * Math.sin(drop * Math.PI) - 0.1 * slide);
    radio.visible = radio.position.y > 0.05;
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

const CRUMBS = 24;
const PAPER = new THREE.Color("#f4ead0");

/** What the rubber is let loose on goes, a thing at a time. It turns out to have been drawn. */
export class RubberFall implements RoomFall {
  private readonly things: readonly THREE.Object3D[];
  private readonly crumbs: { object: THREE.Object3D; velocity: THREE.Vector3 }[];
  private readonly audio: GameAudio;
  private readonly scene: THREE.Scene;
  private age = -1;
  private gone = 0;
  private next = 0;

  /** `things` in the order that they go. */
  static async load({ scene, things, audio }: { scene: THREE.Scene; things: readonly THREE.Object3D[]; audio: GameAudio }): Promise<RubberFall> {
    const crumb = await new Workbench("crumb").add("felt", put(board(0.05, 0.02, 0.022, 0.006), 0, 0, 0), PAINT.pink).glue();
    const crumbs = Array.from({ length: CRUMBS }, () => {
      const object = crumb.clone();
      object.visible = false;
      scene.add(object);
      return { object, velocity: new THREE.Vector3() };
    });
    return new RubberFall(scene, things, crumbs, audio);
  }
  private constructor(scene: THREE.Scene, things: readonly THREE.Object3D[], crumbs: RubberFall["crumbs"], audio: GameAudio) {
    [this.scene, this.things, this.crumbs, this.audio] = [scene, things, crumbs, audio];
  }
  start(): void {
    this.age = 0;
  }
  private rubOut(thing: THREE.Object3D): void {
    const middle = new THREE.Box3().setFromObject(thing).getCenter(new THREE.Vector3());
    // Those of the walls would be in the middle of the room.
    middle.z = clamp(middle.z, BACK, -0.3);
    thing.visible = false;
    this.audio.scrape();
    for (let i = 0; i < 4; i++) {
      const { object, velocity } = this.crumbs[this.next++ % CRUMBS]!;
      object.visible = true;
      object.position.copy(middle).add(new THREE.Vector3((i - 1.5) * 0.09, (i % 2) * 0.08, 0.05));
      object.rotation.set(i, i * 2, 0);
      velocity.set((i - 1.5) * 0.4, 0.7, 0.4);
    }
  }
  update(dt: number): boolean {
    if (this.age < 0) return false;
    this.age += dt;
    const each = 2.5 / this.things.length;
    while (this.gone < this.things.length && this.age > 0.15 + this.gone * each) this.rubOut(this.things[this.gone++]!);
    for (const { object, velocity } of this.crumbs) {
      if (!object.visible) continue;
      velocity.y -= 5 * dt;
      object.position.addScaledVector(velocity, dt);
      if (object.position.y < 0) object.visible = false;
    }
    // Behind the last of it is the paper.
    if (this.gone === this.things.length) this.scene.background = PAPER;
    return this.age > 3;
  }
}
