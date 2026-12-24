import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import type { GameAudio } from "../engine/audio.ts";
import type { Input } from "../engine/input.ts";
import { approach, clamp, smoothstep } from "../engine/math.ts";
import { follow, line } from "../world/line.ts";

/** Where a thing can be put. Positions are local to `on`: the scene, or `cart.body`. */
export interface Socket {
  id: string;
  on: THREE.Object3D;
  /** Where the origin of the object ends up. */
  at: THREE.Vector3;
  /** How it stands there. Upright if absent. */
  turn?: THREE.Quaternion;
  accepts(grip: Grip): boolean;
}
interface Held {
  id: string;
  on: THREE.Object3D;
  object: THREE.Object3D;
  /** Metres from its middle to its edge, roughly. */
  radius: number;
  enabled: boolean;
}
interface CarryGrip {
  verb: "carry";
  /** Kilograms. A heavy thing lags behind the pointer. */
  mass: number;
  sockets: Socket[];
  /** It stretches from where it was and twangs back. */
  elastic?: boolean;
  /** Dropped outside a socket, it stays with whoever owns it, such as the physics. Anything else goes back where it was picked up. */
  falls?: boolean;
  /** With a socket: it has just landed there, as a child of `socket.on`. */
  onDrop(socket: Socket | null, velocity: THREE.Vector3): void;
}
interface PullGrip {
  verb: "pull";
  /** Where the handle is, from 0 to 1. Hands puts `object` there if `on` is its parent; otherwise that is for `onMove`. */
  path(t: number): THREE.Vector3;
  /** Goes back to 0 when let go, and after `onDone`. Otherwise it stays, and can be pulled once. */
  springsBack: boolean;
  onMove?(t: number): void;
  onDone(): void;
}
interface PressGrip {
  verb: "press";
  onPress(): void;
}
export type Grip = Held & (CarryGrip | PullGrip | PressGrip);
type Carry = Held & CarryGrip;
type Pull = Held & PullGrip;

/** What helping hands can do by themselves. */
export type Task = { do: "carry"; grip: Grip; to: Socket } | { do: "pull" | "press"; grip: Grip };

/** Things can be lifted from this far, in metres, and claimed from further. */
const REACH = 4.5;
const CLAIM = 10;
const NEAR_ENOUGH_PIXELS = 48;
const MOST_THROW = 9;
const SNAPS_OVER_AT = 0.7;
const DIP = 0.014;
const DIP_SECONDS = 0.14;
const WIGGLE_SECONDS = 0.9;
/** Metres something on elastic comes away from its shelf, however hard anybody pulls. */
const STRETCH = 1.1;
/** The arm gives up when the pull is this many metres longer. */
const ELASTIC_BREAKS_AT = 3.4;
const BREATH_SECONDS = 2.4;
const GRAVITY = -9.8;
const WIDE_CATCH = 0.7;

interface Home {
  parent: THREE.Object3D;
  position: THREE.Vector3;
  turn: THREE.Quaternion;
}
interface State {
  /** The middle of what is drawn, local to the object. Null until something is drawn. */
  middle: THREE.Vector3 | null;
  /** Where it was before anybody picked it up. */
  home: Home | null;
  /** How far a handle has been pulled, and whether that was all the way. */
  t: number;
  done: boolean;
  dipLeft: number;
  wiggleLeft: number;
  /** Laid over whatever pose its owner gives it, and taken off again first. */
  tilt: THREE.Quaternion;
  dipped: number;
}
type Motion =
  | { kind: "socket"; grip: Carry; from: THREE.Vector3; fromTurn: THREE.Quaternion; velocity: THREE.Vector3; to: Socket; age: number; seconds: number; arc: number; byHelper: boolean }
  | { kind: "home"; grip: Carry; from: THREE.Vector3; fromTurn: THREE.Quaternion; age: number }
  | { kind: "twang"; grip: Carry; velocity: THREE.Vector3; age: number }
  | { kind: "pull"; grip: Pull; goal: number; rate: number; byHelper: boolean };

const UP = new THREE.Vector3(0, 1, 0);
const STILL = new THREE.Quaternion();

/** In line space: scene graphs are straight, and only shaders bend them. */
export const socketPoint = ({ on, at }: Socket, into = new THREE.Vector3()) => on.localToWorld(into.copy(at));

/** How a thing has to be turned, where it hangs now, to be turned as it will be there. */
function turnFor(object: THREE.Object3D, { on, turn }: Socket): THREE.Quaternion {
  const there = on.getWorldQuaternion(new THREE.Quaternion());
  if (turn) there.multiply(turn);
  return object.parent ? object.parent.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(there) : there;
}

/** Whichever socket a thing let go of here, at this speed, ends up in. */
export function catches(from: THREE.Vector3, velocity: THREE.Vector3, sockets: { at: THREE.Vector3; id: string }[], radius: number): string | null {
  const point = new THREE.Vector3();
  const seconds = velocity.length() > 1.5 ? 0.9 : 0;
  let best: { id: string; distance: number } | null = null;
  for (let t = 0; t <= seconds; t += 1 / 60) {
    point.copy(velocity).multiplyScalar(t).add(from);
    point.y += (GRAVITY * t * t) / 2;
    for (const { id, at } of sockets) {
      const distance = point.distanceTo(at);
      if (distance <= radius && distance < (best?.distance ?? Infinity)) best = { id, distance };
    }
  }
  return best?.id ?? null;
}

/** Picks things up, pulls handles and presses buttons, with the pointer or for somebody else. */
export class Hands {
  held: Grip | null = null;
  hovered: Grip | null = null;
  /** What to do next: their edges glow and fade by themselves, three at most. */
  breathing: readonly Grip[] = [];
  /** How near to a socket is near enough, in metres. It doubles, for good, after two misses. */
  catchRadius = 0.35;
  /** Seconds since a thing was grabbed, came near a socket or moved along its path. */
  untouchedFor = 0;
  /** How many times something has been grabbed or pressed. */
  touches = 0;
  onCatchRadius: ((radius: number) => void) | null = null;

  /** The one everything is drawn with. */
  readonly camera: THREE.PerspectiveCamera;
  private readonly scene: THREE.Scene;
  private readonly input: Input;
  private readonly audio: GameAudio;
  private readonly states = new Map<Grip, State>();
  private motions: Motion[] = [];
  private readonly caster = new THREE.Raycaster();
  private readonly rim: Rim;
  private readonly breaths: readonly Rim[];
  private readonly outline: Outline;
  /** What is shown where it goes without being held, and for how many seconds more. */
  private shown: { grip: Carry; to: Socket; left: number } | null = null;
  private readonly band: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
  /** Pressed on from too far away. It is lifted as soon as it can be reached. */
  claimed: Grip | null = null;
  private pressingNothingFor = 0;
  private slowFor = 0;
  private misses = 0;
  private time = 0;
  // About what is held:
  private readonly at = new THREE.Vector3();
  private readonly velocity = new THREE.Vector3();
  private readonly dragFrom = new THREE.Vector2();
  private depth = 0;
  private restDepth = 0;
  private heldFor = 0;
  private eyeZ = 0;
  private pulledFrom = 0;

  constructor(parts: { scene: THREE.Scene; camera: THREE.PerspectiveCamera; input: Input; audio: GameAudio }) {
    this.scene = parts.scene;
    this.camera = parts.camera;
    this.input = parts.input;
    this.audio = parts.audio;
    this.rim = new Rim(this.scene);
    this.breaths = [0, 1, 2].map(() => new Rim(this.scene));
    this.outline = new Outline(this.scene);
    this.band = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 8, 24), new THREE.MeshStandardMaterial({ color: "#ff7a3c", roughness: 0.6, emissive: "#ff7a3c", emissiveIntensity: 0.3 }));
    this.band.visible = false;
    this.band.frustumCulled = false;
    this.scene.add(this.band);
  }

  find(id: string): Grip | undefined {
    return [...this.states.keys()].find((grip) => grip.id === id);
  }
  add(grip: Grip): void {
    if (this.states.has(grip)) return;
    this.states.set(grip, { middle: null, home: null, t: 0, done: false, dipLeft: 0, wiggleLeft: 0, tilt: new THREE.Quaternion(), dipped: 0 });
    if (grip.verb === "pull") this.placeHandle(grip, 0);
  }
  remove(grip: Grip): void {
    const state = this.states.get(grip);
    if (!state) return;
    this.takeOff(grip, state);
    this.states.delete(grip);
    this.motions = this.motions.filter((motion) => motion.grip !== grip);
    if (this.held === grip) this.held = null;
    if (this.claimed === grip) this.claimed = null;
    if (this.hovered === grip) this.hovered = null;
    if (this.shown?.grip === grip) this.shown = null;
  }
  dispose(): void {
    for (const grip of [...this.states.keys()]) this.remove(grip);
    for (const rim of [this.rim, ...this.breaths]) rim.dispose();
    this.outline.dispose();
    this.band.removeFromParent();
    this.band.geometry.dispose();
    this.band.material.dispose();
  }

  // ---- What others ask ----

  /** The wagon goes at a walk: somebody is reaching for something, or was a second ago. */
  get reaching(): boolean {
    return this.slowFor > 0;
  }
  /** The button is down on nothing at all, so the driver leans in for a closer look. */
  get leaning(): boolean {
    return this.pressingNothingFor > 0.25;
  }
  /** Metres from the eye to what is in the hand or under the pointer. */
  get focus(): number | null {
    const grip = this.held ?? this.hovered;
    return grip && line.toWorld(this.pointOf(grip)).distanceTo(this.camera.position);
  }
  /** The middle of a thing, in line space. */
  pointOf(grip: Grip, into = new THREE.Vector3()): THREE.Vector3 {
    const state = this.states.get(grip);
    if (grip.verb === "pull") return grip.on.localToWorld(into.copy(grip.path(state?.t ?? 0)));
    grip.object.updateWorldMatrix(true, false);
    if (state) state.middle ??= middleOf(grip.object);
    return into.copy(state?.middle ?? ORIGIN).applyMatrix4(grip.object.matrixWorld);
  }
  /** How far a handle has been pulled, 0 to 1. */
  pulled(grip: Grip): number {
    return this.states.get(grip)?.t ?? 0;
  }
  /** Moves by itself for a moment, to be noticed. */
  wiggle(grip: Grip): void {
    const state = this.states.get(grip);
    if (state) state.wiggleLeft = WIGGLE_SECONDS;
  }
  /** Draws the edge of a thing where it goes, for a moment, before anybody has picked it up. */
  showPlace(task: Task, seconds: number): void {
    if (task.do === "carry" && task.grip.verb === "carry") this.shown = { grip: task.grip, to: task.to, left: seconds };
  }
  /** Back to where it was last picked up, wherever it is now. */
  sendHome(grip: Grip): void {
    if (grip.verb !== "carry" || !this.states.get(grip)?.home) return;
    if (this.held === grip) this.held = null;
    this.stop(grip);
    this.goHome(grip);
  }

  // ---- Help ----

  /** Does one thing without the pointer. `isHelping` until it is done. */
  help(task: Task): void {
    const { grip } = task;
    if (!this.states.has(grip) || this.held === grip) return;
    if (task.do === "press") this.press(grip);
    else if (task.do === "pull" && grip.verb === "pull") {
      this.stop(grip);
      this.motions.push({ kind: "pull", grip, goal: 1, rate: 1.2, byHelper: true });
    } else if (task.do === "carry" && grip.verb === "carry") {
      this.stop(grip);
      this.rememberHome(grip);
      this.fly(grip, task.to, new THREE.Vector3(), 1, true);
    }
  }
  get isHelping(): boolean {
    return this.motions.some((motion) => "byHelper" in motion && motion.byHelper);
  }
  /** Turns the lamp to something, a little at a time. */
  shineAt(point: THREE.Vector3, dt: number): void {
    this.input.perform({ do: "shine", at: point }, dt, this);
  }

  /** Whatever is in the hand goes back where it was picked up. */
  letGo(): void {
    const grip = this.held;
    this.held = this.claimed = null;
    this.pressingNothingFor = 0;
    if (grip?.verb === "carry") this.goHome(grip);
    if (grip?.verb === "pull") this.motions.push({ kind: "pull", grip, goal: this.pulledFrom, rate: 3, byHelper: false });
  }

  // ---- Every frame ----

  /** Call it once the camera and the wagon are where they will be drawn. */
  update(dt: number): void {
    const { input } = this;
    this.time += dt;
    this.untouchedFor += dt;
    for (const [grip, state] of this.states) this.takeOff(grip, state);

    const isDown = input.held.has("press");
    if (input.wasInterrupted || (this.held && !this.held.enabled)) this.letGo();
    else {
      if (input.justPressed("press")) {
        this.claimed = this.pick();
        this.pressingNothingFor = this.claimed ? 0 : 1e-6;
      }
      if (this.claimed && this.distanceTo(this.claimed) <= REACH) this.take(this.claimed);
      if (this.claimed && (!isDown || !this.claimed.enabled || this.isBehind(this.claimed))) this.claimed = null;
      if (this.held?.verb === "carry") this.carry(this.held, dt);
      if (this.held?.verb === "pull") this.drag(this.held, dt);
      if (this.held && !isDown) this.release();
    }
    if (!isDown) this.pressingNothingFor = 0;
    else if (this.pressingNothingFor > 0) this.pressingNothingFor += dt;
    const reachedFor = this.held ?? this.claimed;
    // What is on the wagon comes along anyway, and is local to something other than the scene.
    this.slowFor = reachedFor && reachedFor.on === this.scene ? 1 : Math.max(0, this.slowFor - dt);

    for (const motion of [...this.motions]) if (this.motions.includes(motion) && this.move(motion, dt)) this.motions = this.motions.filter((other) => other !== motion);
    const canHover = !isDown && !(input.byTouch || this.held);
    this.hovered = canHover ? this.pick() : null;

    for (const [grip, state] of this.states) this.putOn(grip, state, dt);
    const lit = this.hovered ?? this.claimed;
    this.rim.show(lit, this.camera);
    const breath = 0.675 - 0.325 * Math.cos((this.time / BREATH_SECONDS) * Math.PI * 2);
    for (const [i, rim] of this.breaths.entries()) {
      const grip = this.breathing[i];
      rim.show(grip && grip !== lit && grip !== this.held && grip.enabled ? grip : null, this.camera, breath);
    }
    this.showOutline(dt);
    this.showBand();
  }

  /** What the pointer is on, by distance on the screen: a finger is wide and a button is small. */
  private pick(): Grip | null {
    const { input, camera } = this;
    const { width, height } = input.size;
    const point = new THREE.Vector3();
    const view = new THREE.Vector3();
    let best: Grip | null = null;
    let least = 1;
    for (const [grip, state] of this.states) {
      if (!grip.enabled || state.done || this.motions.some((motion) => motion.grip === grip && (motion.kind === "socket" || (motion.kind === "pull" && motion.goal === 1)))) continue;
      line.toWorld(this.pointOf(grip, point), point);
      const distance = point.distanceTo(camera.position);
      const depth = -view.copy(point).applyMatrix4(camera.matrixWorldInverse).z;
      if (depth < 0.2 || distance > CLAIM) continue;
      point.project(camera);
      const pixels = Math.hypot(((point.x - input.finger.x) * width) / 2, ((point.y - input.finger.y) * height) / 2);
      const size = (grip.radius * camera.projectionMatrix.elements[5]! * height) / 2 / depth;
      const score = pixels / Math.max(size, NEAR_ENOUGH_PIXELS);
      if (score > 1) continue;
      // What can be had now comes before what is behind it.
      const rank = score * (distance > REACH ? 1 : 0.5);
      if (rank >= least && best) continue;
      least = rank;
      best = grip;
    }
    return best;
  }
  private distanceTo(grip: Grip): number {
    return line.toWorld(this.pointOf(grip)).distanceTo(this.camera.position);
  }
  private isBehind(grip: Grip): boolean {
    return line.toWorld(this.pointOf(grip)).applyMatrix4(this.camera.matrixWorldInverse).z > 0;
  }

  private take(grip: Grip): void {
    this.claimed = null;
    this.touches++;
    this.untouchedFor = 0;
    if (grip.verb === "press") return this.press(grip);
    const state = this.states.get(grip)!;
    this.held = grip;
    this.heldFor = 0;
    this.pointOf(grip, this.at);
    this.velocity.setScalar(0);
    this.depth = this.restDepth = clamp(this.distanceTo(grip), 0.9, REACH);
    this.eyeZ = line.toLine(this.camera.position, this.at.z).z;
    if (grip.verb === "pull") {
      this.stop(grip);
      this.pulledFrom = state.t;
      const { x, y } = line.toWorld(this.at.clone()).project(this.camera);
      this.dragFrom.set(x - this.input.finger.x, y - this.input.finger.y);
      this.audio.strike();
      return;
    }
    const wasReturning = this.motions.some((motion) => motion.grip === grip);
    this.stop(grip);
    if (!wasReturning) this.rememberHome(grip);
    this.audio.key();
  }
  private press(grip: Grip): void {
    if (grip.verb !== "press") return;
    this.states.get(grip)!.dipLeft = DIP_SECONDS;
    this.audio.key();
    grip.onPress();
  }
  private rememberHome({ object }: Grip): void {
    for (const [grip, state] of this.states) if (grip.object === object) state.home = { parent: object.parent ?? this.scene, position: object.position.clone(), turn: object.quaternion.clone() };
  }
  private stop(grip: Grip): void {
    this.motions = this.motions.filter((motion) => motion.grip !== grip);
  }

  /** Keeps it on the ray through the pointer, in the world, and says where that is in line space. */
  private carry(grip: Carry, dt: number): void {
    const { input, camera, caster } = this;
    this.heldFor += dt;
    caster.setFromCamera(new THREE.Vector2(input.aim.x, input.aim.y), camera);
    const { ray } = caster;
    let middle = this.middleFromOrigin(grip);
    const eyeZ = line.toLine(camera.position, this.eyeZ).z;
    // It goes along with whoever holds it.
    this.at.z += eyeZ - this.eyeZ;
    this.eyeZ = eyeZ;

    // A pointer has no depth. Near a socket, that is the socket's.
    let depth = this.restDepth;
    let nearest = Infinity;
    let goesTo: Socket | null = null;
    const place = new THREE.Vector3();
    for (const socket of grip.sockets) {
      if (!socket.accepts(grip)) continue;
      line.toWorld(socketPoint(socket, place).add(middle), place);
      const along = place.clone().sub(ray.origin).dot(ray.direction);
      const aside = ray.distanceToPoint(place);
      if (along < 0.5 || along > REACH + 1 || aside >= nearest) continue;
      nearest = aside;
      goesTo = socket;
      depth = this.restDepth + (along - this.restDepth) * (1 - smoothstep(0.5, 1.5, aside));
    }
    this.depth = approach(this.depth, depth, 9, dt);
    // It turns in the hand the way it will stand.
    if (goesTo) {
      grip.object.quaternion.slerp(turnFor(grip.object, goesTo), 1 - Math.exp(-8 * dt));
      middle = this.middleFromOrigin(grip);
    }
    const goal = line.toLine(ray.at(this.depth, place), this.at.z);
    goal.y = Math.max(goal.y, 0.05 + middle.y);
    goal.x = clamp(goal.x, -2.7, 2.7);
    for (const socket of grip.sockets) {
      if (!socket.accepts(grip)) continue;
      const end = socketPoint(socket, place).add(middle);
      const distance = end.distanceTo(goal);
      if (distance > this.catchRadius) continue;
      this.untouchedFor = 0;
      goal.lerp(end, 0.6 * (1 - distance / this.catchRadius));
    }
    if (grip.elastic) {
      const home = this.homePoint(grip).add(middle);
      const pull = goal.clone().sub(home);
      const length = pull.length();
      if (length > ELASTIC_BREAKS_AT) return this.release();
      goal.copy(home).addScaledVector(pull, length > 1e-4 ? (STRETCH * (1 - Math.exp(-length / STRETCH))) / length : 1);
    }
    const before = this.at.clone();
    // Quick, but not at once: it is lifted, and it weighs something.
    this.at.lerp(goal, 1 - Math.exp(-dt * (10 + Math.min(1, this.heldFor / 0.2) * (50 / (1 + grip.mass * 0.3)))));
    if (dt > 0) this.velocity.lerp(before.sub(this.at).divideScalar(-dt), 1 - Math.exp(-dt * 22));
    this.setOrigin(grip.object, place.copy(this.at).sub(middle));
  }
  private middleFromOrigin(grip: Grip): THREE.Vector3 {
    return this.pointOf(grip).sub(new THREE.Vector3().setFromMatrixPosition(grip.object.matrixWorld));
  }
  private setOrigin(object: THREE.Object3D, point: THREE.Vector3): void {
    object.position.copy(object.parent ? object.parent.worldToLocal(point.clone()) : point);
    object.updateMatrixWorld();
  }
  private homePoint(grip: Grip): THREE.Vector3 {
    const { parent, position } = this.states.get(grip)!.home!;
    return parent.localToWorld(position.clone());
  }

  private release(): void {
    const grip = this.held;
    this.held = null;
    if (grip?.verb === "pull") {
      if (grip.springsBack) this.motions.push({ kind: "pull", grip, goal: 0, rate: 4, byHelper: false });
      return;
    }
    if (grip?.verb !== "carry") return;
    const velocity = this.thrown();
    if (grip.elastic) {
      this.goHome(grip);
      return grip.onDrop(null, velocity);
    }
    const middle = this.middleFromOrigin(grip);
    const sockets = grip.sockets.filter((socket) => socket.accepts(grip));
    const ends = sockets.map((socket) => ({ id: socket.id, at: socketPoint(socket) }));
    const caught = this.underPointer(ends, middle) ?? catches(this.at.clone().sub(middle), velocity, ends, this.catchRadius);
    const socket = sockets.find(({ id }) => id === caught);
    if (socket) return this.fly(grip, socket, velocity, 0, false);
    const wasMoved = this.homePoint(grip).add(middle).distanceTo(this.at) > 0.25;
    if (sockets.length > 0 && wasMoved && ++this.misses === 2 && this.catchRadius < WIDE_CATCH) {
      this.catchRadius = WIDE_CATCH;
      this.onCatchRadius?.(WIDE_CATCH);
    }
    grip.onDrop(null, velocity);
    if (!grip.falls && this.states.has(grip) && this.held !== grip) this.goHome(grip);
  }
  /** Things a pointer is on count, even while what it carries is still on its way there. */
  private underPointer(ends: { id: string; at: THREE.Vector3 }[], middle: THREE.Vector3): string | null {
    const { ray } = this.caster;
    let best: string | null = null;
    let least = this.catchRadius;
    for (const { id, at } of ends) {
      const point = line.toWorld(at.clone().add(middle));
      const aside = ray.distanceToPoint(point);
      if (aside >= least || point.distanceTo(ray.origin) > REACH + 0.5) continue;
      least = aside;
      best = id;
    }
    return best;
  }
  /** A pointer only moves up and sideways, so a flick upwards also goes away from the hand. */
  private thrown(): THREE.Vector3 {
    const velocity = this.velocity.clone();
    const forward = this.caster.ray.direction.clone().applyQuaternion(line.at(this.at.z).turn.invert());
    velocity.addScaledVector(forward, clamp((velocity.y - 1) * 0.9, 0, 6));
    return velocity.clampLength(0, MOST_THROW);
  }

  private drag(grip: Pull, dt: number): void {
    const { input, camera } = this;
    const { width, height } = input.size;
    this.heldFor += dt;
    const state = this.states.get(grip)!;
    const point = new THREE.Vector3();
    let goal = state.t;
    let least = Infinity;
    // Not the whole path: a curved one may pass the pointer twice.
    for (let step = -20; step <= 20; step++) {
      const t = clamp(state.t + step * 0.015, 0, 1);
      line.toWorld(grip.on.localToWorld(point.copy(grip.path(t))), point).project(camera);
      const pixels = Math.hypot(((point.x - input.finger.x - this.dragFrom.x) * width) / 2, ((point.y - input.finger.y - this.dragFrom.y) * height) / 2) + Math.abs(step) * 0.05;
      if (pixels >= least) continue;
      least = pixels;
      goal = t;
    }
    const before = state.t;
    this.setPull(grip, before + clamp(goal - before, -dt * 4, dt * 4));
    if (Math.abs(state.t - before) > 0.002) this.untouchedFor = 0;
    if (state.t < SNAPS_OVER_AT) return;
    this.held = null;
    this.motions.push({ kind: "pull", grip, goal: 1, rate: 6, byHelper: false });
  }
  private setPull(grip: Pull, t: number): void {
    const state = this.states.get(grip)!;
    if (Math.floor(t * 10) !== Math.floor(state.t * 10)) this.audio.ratchet(t);
    state.t = t;
    this.placeHandle(grip, t);
    grip.onMove?.(t);
  }
  private placeHandle(grip: Pull, t: number): void {
    if (grip.object.parent === grip.on) grip.object.position.copy(grip.path(t));
  }

  // ---- Things that move by themselves ----

  private fly(grip: Carry, to: Socket, velocity: THREE.Vector3, arc: number, byHelper: boolean): void {
    const from = grip.object.getWorldPosition(new THREE.Vector3());
    const distance = from.distanceTo(socketPoint(to));
    this.motions.push({ kind: "socket", grip, from, fromTurn: grip.object.quaternion.clone(), velocity, to, age: 0, seconds: byHelper ? 0.9 : clamp(distance / 7, 0.08, 0.4), arc, byHelper });
  }
  private goHome(grip: Carry): void {
    const { object } = grip;
    const { home } = this.states.get(grip)!;
    if (!home) return;
    if (object.parent !== home.parent) home.parent.attach(object);
    if (grip.elastic) {
      this.audio.boing();
      this.motions.push({ kind: "twang", grip, velocity: new THREE.Vector3(), age: 0 });
    } else this.motions.push({ kind: "home", grip, from: object.position.clone(), fromTurn: object.quaternion.clone(), age: 0 });
  }

  /** Returns true once it has got there. */
  private move(motion: Motion, dt: number): boolean {
    const { grip } = motion;
    const { object } = grip;
    if (motion.kind === "pull") return this.movePull(motion, dt);
    motion.age += dt;
    if (motion.kind === "socket") {
      const { from, to, velocity, seconds, arc } = motion;
      const t = Math.min(1, motion.age / seconds);
      const point = from.clone().addScaledVector(velocity, Math.min(motion.age, seconds) * (1 - t));
      point.lerp(socketPoint(to), t * t * (3 - 2 * t));
      point.y += Math.sin(t * Math.PI) * 0.35 * arc;
      object.quaternion.slerpQuaternions(motion.fromTurn, turnFor(object, to), t);
      this.setOrigin(object, point);
      if (t < 1) return false;
      to.on.attach(object);
      object.position.copy(to.at);
      object.quaternion.copy(to.turn ?? STILL);
      object.updateMatrixWorld();
      this.audio.clunk(0.35);
      // Off the list first: what comes of landing may be another journey.
      this.stop(motion.grip);
      motion.grip.onDrop(to, velocity);
      return true;
    }
    const { position, turn } = this.states.get(grip)!.home!;
    if (motion.kind === "home") {
      const t = Math.min(1, motion.age / 0.45);
      const eased = t * t * (3 - 2 * t);
      object.position.lerpVectors(motion.from, position, eased).y += Math.sin(t * Math.PI) * 0.12;
      object.quaternion.slerpQuaternions(motion.fromTurn, turn, eased);
      if (t < 1) return false;
    } else {
      const { velocity } = motion;
      for (let left = dt; left > 1e-6; left -= 1 / 240) {
        const step = Math.min(left, 1 / 240);
        velocity.addScaledVector(position.clone().sub(object.position), 420 * step).multiplyScalar(Math.exp(-8 * step));
        object.position.addScaledVector(velocity, step);
      }
      object.quaternion.slerp(turn, 1 - Math.exp(-14 * dt));
      if (motion.age < 1.2) return false;
    }
    object.position.copy(position);
    object.quaternion.copy(turn);
    return true;
  }
  private movePull(motion: Extract<Motion, { kind: "pull" }>, dt: number): boolean {
    const { grip, goal, rate } = motion;
    const state = this.states.get(grip)!;
    this.setPull(grip, state.t + clamp(goal - state.t, -rate * dt, rate * dt));
    if (state.t !== goal) return false;
    if (goal < 1) return true;
    this.audio.clunk(0.6);
    this.stop(grip);
    if (grip.springsBack) this.motions.push({ kind: "pull", grip, goal: 0, rate: 2.2, byHelper: false });
    else state.done = true;
    grip.onDone();
    return true;
  }

  // ---- What is laid over a thing's own pose ----

  private takeOff({ object }: Grip, state: State): void {
    object.position.y += state.dipped;
    state.dipped = 0;
    if (state.tilt.equals(STILL)) return;
    object.quaternion.premultiply(state.tilt.invert());
    state.tilt.identity();
  }
  private putOn(grip: Grip, state: State, dt: number): void {
    const { object } = grip;
    state.dipLeft = Math.max(0, state.dipLeft - dt);
    state.wiggleLeft = Math.max(0, state.wiggleLeft - dt);
    if (state.dipLeft > 0) {
      state.dipped = DIP * Math.min(1, (state.dipLeft / DIP_SECONDS) * 2);
      object.position.y -= state.dipped;
    }
    const wiggle = Math.sin(this.time * 26) * 0.13 * Math.min(1, state.wiggleLeft / 0.4);
    if (this.held === grip && grip.verb === "carry") {
      const still = new THREE.Euler(clamp(this.velocity.z * 0.06, -0.25, 0.25), 0, clamp(-this.velocity.x * 0.06, -0.25, 0.25) + wiggle);
      state.tilt.setFromEuler(still);
    } else if (wiggle !== 0) state.tilt.setFromAxisAngle(new THREE.Vector3(0, 0, 1), wiggle);
    if (!state.tilt.equals(STILL)) object.quaternion.premultiply(state.tilt);
    if (state.dipped || !state.tilt.equals(STILL)) object.updateMatrixWorld();
  }

  /** It goes here: the nearest place for what is in the hand, or for what has just been asked for. */
  private showOutline(dt: number): void {
    const { held, outline } = this;
    if (this.shown && (this.shown.left -= dt) <= 0) this.shown = null;
    if (held?.verb !== "carry") return outline.show(this.shown?.grip ?? null, this.shown?.to ?? null, false);
    const middle = this.middleFromOrigin(held);
    let nearest: Socket | null = null;
    let least = Infinity;
    for (const socket of held.sockets) {
      if (!socket.accepts(held)) continue;
      const distance = socketPoint(socket).add(middle).distanceTo(this.at);
      if (distance >= least) continue;
      least = distance;
      nearest = socket;
    }
    outline.show(held, nearest, least <= this.catchRadius);
  }
  private showBand(): void {
    const { band } = this;
    const stretched = this.held?.verb === "carry" && this.held.elastic ? this.held : this.motions.find((motion) => motion.kind === "twang")?.grip;
    band.visible = stretched !== undefined;
    if (!stretched) return;
    const from = this.homePoint(stretched);
    const to = this.pointOf(stretched);
    const along = to.clone().sub(from);
    const length = Math.max(1e-3, along.length());
    band.position.lerpVectors(from, to, 0.5);
    band.quaternion.setFromUnitVectors(UP, along.divideScalar(length));
    const thick = 0.03 / (1 + length * 0.9);
    band.scale.set(thick, length, thick);
  }
}

const ORIGIN = new THREE.Vector3();
/** How big everything drawn is, local to the object. */
function boxOf(object: THREE.Object3D): THREE.Box3 {
  const box = new THREE.Box3();
  const back = object.matrixWorld.clone().invert();
  object.updateMatrixWorld();
  object.traverse((node) => {
    if (!(node instanceof THREE.Mesh)) return;
    if (!node.geometry.boundingBox) node.geometry.computeBoundingBox();
    box.union(node.geometry.boundingBox!.clone().applyMatrix4(back.clone().multiply(node.matrixWorld)));
  });
  return box;
}
function middleOf(object: THREE.Object3D): THREE.Vector3 | null {
  const box = boxOf(object);
  return box.isEmpty() ? null : box.getCenter(new THREE.Vector3());
}

/** A warm line round whatever would come along if you pressed now. */
class Rim {
  private readonly scene: THREE.Scene;
  private readonly shells: THREE.Mesh<THREE.BufferGeometry, RimMaterial>[] = [];
  private readonly none = new THREE.BufferGeometry();
  private grip: Grip | null = null;
  private meshes: THREE.Mesh[] = [];

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    // Four from the start, so that their shader is ready before anything is pointed at.
    for (let i = 0; i < 4; i++) this.addShell();
  }
  private addShell(): THREE.Mesh<THREE.BufferGeometry, RimMaterial> {
    const shell = new THREE.Mesh(this.none, new RimMaterial());
    shell.matrixAutoUpdate = shell.matrixWorldAutoUpdate = shell.visible = false;
    this.scene.add(shell);
    this.shells.push(shell);
    return shell;
  }
  show(grip: Grip | null, camera: THREE.Camera, strength = 1): void {
    if (grip !== this.grip) {
      this.grip = grip;
      this.meshes = [];
      grip?.object.traverse((node) => {
        if (node instanceof THREE.Mesh && !(node.material as THREE.Material).transparent) this.meshes.push(node);
      });
      for (const [i, mesh] of this.meshes.entries()) (this.shells[i] ?? this.addShell()).geometry = mesh.geometry;
      for (const [i, shell] of this.shells.entries()) shell.visible = i < this.meshes.length;
    }
    for (const [i, { matrixWorld }] of this.meshes.entries()) {
      const shell = this.shells[i]!;
      shell.matrixWorld.copy(matrixWorld);
      shell.material.color.setRGB(2.1 * strength, 1 * strength, 0.3 * strength);
      const distance = line.toWorld(new THREE.Vector3().setFromMatrixPosition(matrixWorld)).distanceTo(camera.position);
      shell.material.grow.value = clamp(distance * 0.006, 0.004, Math.min(0.03, grip!.radius * 0.07)) / matrixWorld.getMaxScaleOnAxis();
    }
  }
  dispose(): void {
    for (const shell of this.shells) {
      shell.removeFromParent();
      shell.material.dispose();
    }
    this.none.dispose();
  }
}
/** Drawn as rods, since a line is one pixel wide however big the screen is. */
const DASH = { long: 0.034, gap: 0.022, thick: 0.0075 };
/** The hollow edge of a thing where it goes: dashed, and whole once it would be caught there. */
class Outline {
  private readonly material = follow(new THREE.MeshBasicMaterial({ color: new THREE.Color(1.9, 0.72, 0.14), transparent: true, depthWrite: false, fog: false }));
  private readonly dashed: THREE.Mesh;
  private readonly whole: THREE.Mesh;
  private readonly made = new Map<Grip, { dashed: THREE.BufferGeometry; whole: THREE.BufferGeometry }>();
  private readonly none = new THREE.BoxGeometry(0, 0, 0);
  constructor(scene: THREE.Scene) {
    [this.dashed, this.whole] = [new THREE.Mesh(this.none, this.material), new THREE.Mesh(this.none, this.material)];
    for (const mesh of [this.dashed, this.whole]) {
      mesh.visible = mesh.matrixAutoUpdate = mesh.matrixWorldAutoUpdate = false;
      scene.add(mesh);
    }
  }
  show(grip: Grip | null, to: Socket | null, isWithinReach: boolean): void {
    this.dashed.visible = grip !== null && to !== null && !isWithinReach;
    this.whole.visible = grip !== null && to !== null && isWithinReach;
    if (!grip || !to) return;
    let shapes = this.made.get(grip);
    if (!shapes) {
      const box = boxOf(grip.object);
      shapes = { dashed: edgesOf(box, true), whole: edgesOf(box, false) };
      this.made.set(grip, shapes);
    }
    [this.dashed.geometry, this.whole.geometry] = [shapes.dashed, shapes.whole];
    to.on.updateWorldMatrix(true, false);
    const pose = new THREE.Matrix4().compose(to.at, to.turn ?? STILL, grip.object.scale).premultiply(to.on.matrixWorld);
    for (const mesh of [this.dashed, this.whole]) mesh.matrixWorld.copy(pose);
  }
  dispose(): void {
    for (const mesh of [this.dashed, this.whole]) mesh.removeFromParent();
    for (const { dashed, whole } of this.made.values()) [dashed, whole].forEach((geometry) => geometry.dispose());
    this.none.dispose();
    this.material.dispose();
  }
}
/** The twelve edges of a box, as rods. */
function edgesOf(box: THREE.Box3, isDashed: boolean): THREE.BufferGeometry {
  const [middle, size] = [box.getCenter(new THREE.Vector3()), box.getSize(new THREE.Vector3())];
  const rods: THREE.BufferGeometry[] = [];
  for (const along of [0, 1, 2]) {
    const [one, other] = [(along + 1) % 3, (along + 2) % 3];
    const length = size.getComponent(along);
    const count = isDashed ? Math.max(2, Math.round((length + DASH.gap) / (DASH.long + DASH.gap))) : 1;
    const long = isDashed ? (length + DASH.gap) / count - DASH.gap : length;
    for (const corner of [0, 1, 2, 3]) {
      for (let i = 0; i < count; i++) {
        const at = middle.clone();
        at.setComponent(one, middle.getComponent(one) + (corner & 1 ? 0.5 : -0.5) * size.getComponent(one));
        at.setComponent(other, middle.getComponent(other) + (corner & 2 ? 0.5 : -0.5) * size.getComponent(other));
        at.setComponent(along, middle.getComponent(along) - length / 2 + long / 2 + i * (long + DASH.gap));
        const shape = new THREE.Vector3().setScalar(DASH.thick).setComponent(along, long);
        rods.push(new THREE.BoxGeometry(shape.x, shape.y, shape.z).translate(at.x, at.y, at.z));
      }
    }
  }
  return mergeGeometries(rods)!;
}

/** The inside of a slightly bigger copy: all that shows of it is its edge. Transparent, so that no ray takes it for a lamp. */
class RimMaterial extends THREE.MeshBasicMaterial {
  readonly grow = { value: 0 };
  constructor() {
    super({ color: new THREE.Color(2.2, 0.75, 0.12), side: THREE.BackSide, transparent: true, depthWrite: false, fog: false });
    this.onBeforeCompile = (shader) => {
      shader.uniforms["uGrow"] = this.grow;
      shader.vertexShader = `uniform float uGrow;\n${shader.vertexShader}`.replace("#include <begin_vertex>", "#include <begin_vertex>\ntransformed += normalize(normal) * uGrow;");
    };
    this.customProgramCacheKey = () => "rim";
    follow(this);
  }
}
