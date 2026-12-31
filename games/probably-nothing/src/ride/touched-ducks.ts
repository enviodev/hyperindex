import * as THREE from "three";
import { HEAD, NECK } from "../life/bodies.ts";
import { duckBody } from "../life/ducks.ts";
import { fallTo, LANDS_AFTER, nudge, type Push, pushOf, type Room, SECONDS, squashAt, tumbleAt } from "../life/tumble.ts";
import type { Grip } from "../play/hands.ts";
import type { Line } from "../story/script.ts";
import { DUCK_WORDS } from "../story/duck-words.ts";
import type { Drawn, People } from "./rooms/people.ts";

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
  /** What there is room for round whoever has this key. Without it nobody falls over for a finger. */
  roomOf?(key: string): Room;
}
/** Where a toy came against a duck, and how fast it went. */
interface HitByToy {
  room: Room;
  at: THREE.Vector3;
  velocity: THREE.Vector3;
}
/** Metres from which a finger can tell one from the next. */
const WITHIN = 9;
/** Radians that a finger pushes a duck, and how many of them within so many seconds are too many for her. */
const FINGER = { radians: 0.3, many: 3, within: 1.5 };
/** Seconds in which a toy that comes off her body and her head, or lands on two of its corners, has still hit her once. */
const ONE_HIT = 0.12;
/** Of somebody of whom nobody knows what is round her. */
const UNKNOWN: Room = { rocks: [0.08], free: [] };
/** Whoever is what the scene is about only gives. */
const BUSY: Room = { rocks: [0], free: [] };

interface Touched {
  nth: number;
  grip: PressGrip;
  /** What has hit it, and the seconds since. The last one last. */
  pushes: { push: Push; since: number }[];
  /** Seconds since each finger that is not forgotten. */
  fingers: number[];
  /** Where it can be touched. */
  at: THREE.Matrix4;
}
/** Metres: less than a finger is wide. A duck that only breathes needn't be put anywhere again. */
const MOVES = 0.02;
const hasMoved = (to: THREE.Matrix4, from: THREE.Matrix4): boolean => to.elements.some((value, i) => Math.abs(value - from.elements[i]!) > MOVES);
const pitchOf = ({ size }: Drawn): number => 1.5 / Math.max(0.8, size);
function thrownAt({ root, size, isBusy }: Drawn, { at, velocity, room }: HitByToy): Push {
  const own = at.clone().applyMatrix4(root.clone().invert());
  // A tap throws in a bow, so half of how fast it arrives is down.
  return pushOf({ towards: Math.atan2(velocity.x, velocity.z), speed: velocity.length(), high: own.y, size, room: isBusy ? BUSY : room });
}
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
    const grip: PressGrip = { id: `duck-${inSight.size}`, verb: "press", clicks: "quiet", owner: "nobody", isLookedAt: true, within: WITHIN, on: object, object, radius: 0.5, enabled: false, onPress: () => this.touch(host.people.drawn.findIndex(({ key }) => inSight.get(key) === touched)) };
    const touched: Touched = { nth: inSight.size, grip, pushes: [], fingers: [], at: new THREE.Matrix4().makeScale(0, 0, 0) };
    host.scene.add(object);
    host.hands.add(grip);
    return touched;
  }
  /** By a finger, or by a toy that somebody has thrown. `i` counts those in the picture. */
  touch(i: number, hit?: HitByToy): void {
    const { host, inSight } = this;
    const duck = host.people.drawn[i];
    const touched = duck && inSight.get(duck.key);
    if (!touched || (hit && touched.pushes.some(({ since }) => since < ONE_HIT))) return;
    // Whoever lies on the floor is hit there, and gets up as she would have. With less motion one squash is over before the next.
    const goesOn = touched.pushes.some(({ push }) => push.falls || host.isStill);
    if (!goesOn) touched.pushes.push({ push: hit ? thrownAt(duck, hit) : this.fingerOn(duck, touched), since: 0 });
    // The larger, the lower.
    host.audio.squeak(pitchOf(duck));
    host.answer(DUCK_WORDS[duck.duck]);
  }
  private fingerOn(duck: Drawn, { fingers }: Touched): Push {
    const room = duck.isBusy ? BUSY : (this.host.roomOf?.(duck.key) ?? UNKNOWN);
    // Away from whoever sits in the wagon.
    const { x, z } = new THREE.Vector3().setFromMatrixPosition(duck.root);
    const towards = Math.atan2(x, z - this.host.z);
    fingers.push(0);
    if (fingers.length < FINGER.many || !room.free.length) return nudge(towards, duck.size, FINGER.radians, room);
    fingers.length = 0;
    return fallTo(towards, duck.size, room);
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
    for (const duck of drawn) {
      const { key, root } = duck;
      let touched = inSight.get(key);
      if (!touched) {
        inSight.set(key, (touched = this.another()));
        touched.pushes.length = touched.fingers.length = 0;
      }
      const { grip } = touched;
      if (hasMoved(root, touched.at)) touched.at.copy(root).decompose(grip.object.position, grip.object.quaternion, grip.object.scale);
      const ahead = host.z - grip.object.position.z;
      grip.enabled = ahead > 0 && ahead < WITHIN;
      this.move(duck, touched, dt);
    }
    layer.update(dt);
  }
  private move(duck: Drawn, touched: Touched, dt: number): void {
    const { isStill, people: { layer }, audio } = this.host;
    touched.fingers = touched.fingers.map((since) => since + dt).filter((since) => since < FINGER.within);
    if (!touched.pushes.length) return;
    for (const one of touched.pushes) {
      const before = one.since;
      one.since += dt;
      if (one.push.falls && !isStill && before < LANDS_AFTER && one.since >= LANDS_AFTER) audio.squeak(pitchOf(duck) / 2);
    }
    touched.pushes = touched.pushes.filter(({ push: { falls }, since }) => since < (isStill ? SECONDS.still : falls ? SECONDS.fall : SECONDS.rock));
    const last = touched.pushes.at(-1);
    const mover = isStill || duck.isBusy ? "touch" : "fall";
    // At the end she is where the scene has her.
    if (!last) return layer.wants(duck.key, mover, {});
    if (isStill) return layer.wants(duck.key, mover, { stretch: squashAt(last.since) });
    let [x, z] = [0, 0];
    for (const { push, since } of touched.pushes) {
      const { about, angle } = tumbleAt(push, since);
      // Whatever rocked her before is over once she falls.
      const counts = last.push.falls && push !== last.push ? 1 - Math.min(1, last.since / LANDS_AFTER) : 1;
      x += Math.sin(about - duck.turn) * angle * counts;
      z += Math.cos(about - duck.turn) * angle * counts;
    }
    const { squash, shakes } = tumbleAt(last.push, last.since);
    const far = Math.hypot(x, z);
    // Several toys at once push her no further than there is room for.
    const share = last.push.falls || far <= last.push.most ? 1 : last.push.most / far;
    layer.wants(duck.key, mover, { stretch: squash, ...(!duck.isBusy && { topple: z * share, toppleAside: x * share, looks: shakes }) });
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
