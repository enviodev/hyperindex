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
  readonly people: Pick<People, "drawn" | "squash">;
  readonly hands: { add(grip: PressGrip): void; remove(grip: PressGrip): void };
  readonly audio: { squeak(pitch?: number): void };
  readonly isStill: boolean;
  /** Whether it was said: nobody speaks into the story. */
  answer(line: Line): boolean;
}
/** Metres from which a finger can tell one from the next. */
const WITHIN = 9;
const SECONDS = 0.55;

/** Whoever touches a duck in a scene, or hits it with a toy, hears it squeak, and who it is. */
export class TouchedDucks {
  private readonly host: DuckHost;
  private readonly ducks: { grip: PressGrip; since: number }[] = [];
  /** Never drawn: it only has the shape of one, for the finger. */
  private readonly shape: THREE.BufferGeometry[] = [duckBody(), new THREE.SphereGeometry(HEAD.radius, 16, 12).translate(0, NECK + HEAD.y, 0)];
  private readonly unseen = new THREE.MeshBasicMaterial({ visible: false });

  /** Each word is told once in a ride, however often somebody makes them squeak. */
  private readonly told = new Set<Line>();

  constructor(host: DuckHost) {
    this.host = host;
  }
  private another(): (typeof this.ducks)[number] {
    const { host, ducks } = this;
    const i = ducks.length;
    const object = new THREE.Group().add(...this.shape.map((shape) => new THREE.Mesh(shape, this.unseen)));
    const grip: PressGrip = { id: `duck-${i}`, verb: "press", owner: "nobody", isLookedAt: true, within: WITHIN, on: object, object, radius: 0.5, enabled: false, onPress: () => this.touch(i) };
    host.scene.add(object);
    host.hands.add(grip);
    ducks.push({ grip, since: SECONDS });
    return ducks[i]!;
  }
  /** By a finger, or by a toy that somebody has thrown. `i` counts those in the picture. */
  touch(i: number): void {
    const { host, ducks } = this;
    const [duck, touched] = [host.people.drawn[i], ducks[i]];
    if (!duck || !touched) return;
    touched.since = 0;
    // The larger, the lower.
    host.audio.squeak(1.5 / Math.max(0.8, duck.size));
    const word = DUCK_WORDS[duck.duck];
    if (!this.told.has(word) && host.answer(word)) this.told.add(word);
  }
  /** Call it once everybody has been drawn. */
  update(dt: number): void {
    const { host, ducks } = this;
    for (const [i, { root }] of host.people.drawn.entries()) {
      const duck = ducks[i] ?? this.another();
      const { object } = duck.grip;
      root.decompose(object.position, object.quaternion, object.scale);
      const ahead = host.z - object.position.z;
      duck.grip.enabled = ahead > 0 && ahead < WITHIN;
      duck.since = Math.min(SECONDS, duck.since + dt);
      const t = duck.since / SECONDS;
      host.people.squash[i] = host.isStill ? 0 : Math.sin(t * Math.PI * 3) * (1 - t) * -0.22;
    }
    for (const { grip } of ducks.slice(host.people.drawn.length)) grip.enabled = false;
  }
  dispose(): void {
    for (const { grip } of this.ducks) {
      this.host.hands.remove(grip);
      grip.object.removeFromParent();
    }
    for (const shape of this.shape) shape.dispose();
    this.unseen.dispose();
  }
}
