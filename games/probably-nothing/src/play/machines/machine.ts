import * as THREE from "three";
import type { GameAudio } from "../../engine/audio.ts";
import { clamp } from "../../engine/math.ts";
import { markMoving } from "../../engine/raytrace-surface.ts";
import type { Cart } from "../../world/cart.ts";
import { scrap } from "../../world/workshop.ts";
import type { Grip, Socket } from "../hands.ts";

export type MachineSounds = Pick<GameAudio, "tock" | "boing" | "pop" | "rattle" | "creak" | "squeak" | "ratchet" | "bell" | "impact" | "thump" | "scrape" | "meow" | "ring">;

/** Something that stands on the tray, with things on it to take hold of. Its group's origin is on the tray, in the middle, and it faces +z. */
export abstract class Machine {
  readonly group = new THREE.Group();
  readonly grips: Grip[] = [];
  readonly sockets: Socket[] = [];
  private readonly movers = new Map<THREE.Object3D, Journey>();
  protected readonly sounds: MachineSounds;
  constructor(sounds: MachineSounds) {
    this.sounds = sounds;
  }
  /** Adds what moves by itself. Whatever stands still goes straight into the group. */
  protected moving<T extends THREE.Object3D>(object: T, x = 0, y = 0, z = 0): T {
    object.position.set(x, y, z);
    markMoving(object);
    this.group.add(object);
    return object;
  }
  /** Sends something to a place of the group, over a hop. Calling it again changes its mind. */
  protected send(object: THREE.Object3D, to: THREE.Vector3, { seconds = 0.45, hop = 0.12, turn = new THREE.Quaternion(), wait = 0, then }: { seconds?: number; hop?: number; turn?: THREE.Quaternion; wait?: number; then?: () => void } = {}): void {
    this.group.attach(object);
    this.movers.set(object, { from: object.position.clone(), fromTurn: object.quaternion.clone(), to: to.clone(), turn, seconds, hop, age: -wait, then });
  }
  /** Leaves it where it is, wherever it was on its way to. */
  protected stop(object: THREE.Object3D): void {
    this.movers.delete(object);
  }
  protected isMoving(object: THREE.Object3D): boolean {
    return this.movers.has(object);
  }
  update(dt: number): void {
    for (const [object, journey] of [...this.movers]) {
      journey.age += dt;
      if (journey.age < 0) continue;
      const t = clamp(journey.age / journey.seconds, 0, 1);
      const eased = t * t * (3 - 2 * t);
      object.position.lerpVectors(journey.from, journey.to, eased).y += Math.sin(t * Math.PI) * journey.hop;
      object.quaternion.slerpQuaternions(journey.fromTurn, journey.turn, eased);
      if (t < 1) continue;
      this.movers.delete(object);
      journey.then?.();
    }
  }
  dispose(): void {
    this.group.removeFromParent();
    scrap(this.group);
  }
}
interface Journey {
  from: THREE.Vector3;
  fromTurn: THREE.Quaternion;
  to: THREE.Vector3;
  turn: THREE.Quaternion;
  seconds: number;
  hop: number;
  age: number;
  then: (() => void) | undefined;
}

export const turned = (x: number, y = 0, z = 0) => new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z));

/** The coat buttons on the wagon, to be spent on something. A button that is dropped anywhere else goes back in the jar. */
export class Purse {
  readonly grips: Grip[];
  private readonly spent = new Map<THREE.Mesh, { grip: Grip; parent: THREE.Object3D; at: THREE.Vector3; turn: THREE.Quaternion; size: THREE.Vector3 }>();
  private readonly returning = new Map<THREE.Mesh, { from: THREE.Vector3; seconds: number }>();
  constructor(cart: Cart, sockets: Socket[], onSpent: (button: THREE.Mesh, socket: Socket) => void) {
    this.grips = cart.wagon.buttons.map((button, i) => {
      const home = { parent: button.parent!, at: button.position.clone(), turn: button.quaternion.clone(), size: button.scale.clone() };
      const grip: Grip = {
        id: `button-${i}`, on: button.parent!, object: button, radius: 0.05, enabled: true, verb: "carry", mass: 0.05, sockets,
        onDrop: (socket) => {
          if (!socket) return;
          grip.enabled = false;
          this.spent.set(button, { grip, ...home });
          onSpent(button, socket);
        },
      };
      return grip;
    });
  }
  /** The next button there is. */
  get next(): Grip | null {
    return this.grips.find(({ enabled }) => enabled) ?? null;
  }
  /** Everything that was spent hops back into the jar. */
  giveBack(): void {
    let wait = 0;
    for (const [button, { parent }] of this.spent) {
      parent.attach(button);
      button.visible = true;
      this.returning.set(button, { from: button.position.clone(), seconds: -0.09 * wait++ });
    }
  }
  update(dt: number): void {
    for (const [button, trip] of [...this.returning]) {
      const { grip, at, turn, size } = this.spent.get(button)!;
      trip.seconds += dt;
      const t = clamp(trip.seconds / 0.6, 0, 1);
      button.position.lerpVectors(trip.from, at, t * t * (3 - 2 * t)).y += Math.sin(t * Math.PI) * 0.5;
      button.scale.lerp(size, t);
      if (t < 1) continue;
      button.quaternion.copy(turn);
      grip.enabled = true;
      this.returning.delete(button);
      this.spent.delete(button);
    }
  }
}
