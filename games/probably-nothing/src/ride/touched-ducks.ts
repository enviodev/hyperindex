import * as THREE from "three";
import { HEAD, NECK } from "../life/bodies.ts";
import { duckBody } from "../life/ducks.ts";
import type { Grip } from "../play/hands.ts";
import type { Line } from "../story/script.ts";
import { DUCK_WORDS } from "../story/duck-words.ts";
import type { People } from "./rooms/people.ts";

type PressGrip = Extract<Grip, { verb: "press" }>;
interface DuckHost {
  readonly z: number;
  readonly scene: THREE.Object3D;
  readonly people: Pick<People, "drawn" | "layer">;
  readonly hands: { add(grip: PressGrip): void; remove(grip: PressGrip): void };
  readonly audio: { squeak(pitch?: number): void };
  readonly isStill: boolean;
  /** Says who it is, unless somebody has heard that already or the story is being told. */
  answer(line: Line): void;
}
/** Metres from which a finger can tell one from the next. */
const WITHIN = 9;
const SECONDS = 0.55;

interface Touched {
  nth: number;
  grip: PressGrip;
  /** Seconds since somebody did. */
  since: number;
  /** Where it can be touched. */
  at: THREE.Matrix4;
}
/** Metres: less than a finger is wide. A duck that only breathes needn't be put anywhere again. */
const MOVES = 0.02;
const hasMoved = (to: THREE.Matrix4, from: THREE.Matrix4): boolean => to.elements.some((value, i) => Math.abs(value - from.elements[i]!) > MOVES);
/** Whoever touches a duck in a scene, or hits it with a toy, hears it squeak, and who it is. */
export class TouchedDucks {
  private readonly host: DuckHost;
  private readonly inSight = new Map<string, Touched>();
  /** Of those who have gone out of sight, for whoever comes next: the first that was made goes first. */
  private readonly free: Touched[] = [];
  /** Never drawn: it only has the shape of one, for the finger. */
  private readonly shape: THREE.BufferGeometry[] = [duckBody(), new THREE.SphereGeometry(HEAD.radius, 16, 12).translate(0, NECK + HEAD.y, 0)];
  private readonly unseen = new THREE.MeshBasicMaterial({ visible: false });

  constructor(host: DuckHost) {
    this.host = host;
  }
  private another(): Touched {
    const { host, free, inSight } = this;
    const first = free.sort((one, other) => one.nth - other.nth).shift();
    if (first) return first;
    const object = new THREE.Group().add(...this.shape.map((shape) => new THREE.Mesh(shape, this.unseen)));
    const grip: PressGrip = { id: `duck-${inSight.size}`, verb: "press", owner: "nobody", isLookedAt: true, within: WITHIN, on: object, object, radius: 0.5, enabled: false, onPress: () => this.touch(host.people.drawn.findIndex(({ key }) => inSight.get(key) === touched)) };
    const touched: Touched = { nth: inSight.size, grip, since: SECONDS, at: new THREE.Matrix4().makeScale(0, 0, 0) };
    host.scene.add(object);
    host.hands.add(grip);
    return touched;
  }
  /** By a finger, or by a toy that somebody has thrown. `i` counts those in the picture. */
  touch(i: number): void {
    const { host, inSight } = this;
    const duck = host.people.drawn[i];
    const touched = duck && inSight.get(duck.key);
    if (!touched) return;
    touched.since = 0;
    // The larger, the lower.
    host.audio.squeak(1.5 / Math.max(0.8, duck.size));
    host.answer(DUCK_WORDS[duck.duck]);
  }
  /** Call it once everybody has been drawn. */
  update(dt: number): void {
    const { host, inSight, free } = this;
    const { drawn, layer } = host.people;
    for (const [key, touched] of inSight) {
      if (drawn.some((duck) => duck.key === key)) continue;
      touched.grip.enabled = false;
      inSight.delete(key);
      free.push(touched);
    }
    for (const { key, root } of drawn) {
      let touched = inSight.get(key);
      if (!touched) {
        inSight.set(key, (touched = this.another()));
        touched.since = SECONDS;
      }
      const { grip } = touched;
      if (hasMoved(root, touched.at)) touched.at.copy(root).decompose(grip.object.position, grip.object.quaternion, grip.object.scale);
      const ahead = host.z - grip.object.position.z;
      grip.enabled = ahead > 0 && ahead < WITHIN;
      if (touched.since >= SECONDS) continue;
      touched.since += dt;
      const t = Math.min(1, touched.since / SECONDS);
      if (!host.isStill) layer.wants(key, "touch", { stretch: Math.sin(t * Math.PI * 3) * (1 - t) * -0.22 });
    }
    layer.update(dt);
  }
  dispose(): void {
    for (const { grip } of [...this.inSight.values(), ...this.free]) {
      this.host.hands.remove(grip);
      grip.object.removeFromParent();
    }
    for (const shape of this.shape) shape.dispose();
    this.unseen.dispose();
  }
}
