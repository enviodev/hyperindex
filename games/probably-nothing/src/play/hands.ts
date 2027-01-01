import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import type { Frame } from "../engine/closer.ts";
import type { Input } from "../engine/input.ts";
import { approach, clamp, smoothstep } from "../engine/math.ts";
import type { MadeOf } from "../engine/toy-sounds.ts";
import { follow, line } from "../world/line.ts";
import { isStill } from "../settings.ts";
import { Flick, type Swipe, throwOf } from "./flick.ts";
import { type Click, clicked, type HandAudio, handleStopped, landed, putBack, taken, tookHandle } from "./hand-sounds.ts";
import { meaningOf } from "./touch-order.ts";

/** Where a thing can be put. Positions are local to `on`: the scene, or `cart.body`. */
export interface Socket {
  id: string;
  on: THREE.Object3D;
  /** Where the origin of the object ends up. */
  at: THREE.Vector3;
  /** How it stands there. Upright if absent. */
  turn?: THREE.Quaternion;
  /** What is held this many metres from it goes in by itself. Without it, somebody has to let go. */
  snapsWithin?: number;
  accepts(grip: Grip): boolean;
}
interface Held {
  id: string;
  on: THREE.Object3D;
  object: THREE.Object3D;
  /** Metres from its middle to its edge, roughly. */
  radius: number;
  /** A door is a door up to its corners: wherever a pointer is on the box round it, it is on the thing. */
  isWhole?: boolean;
  enabled: boolean;
  /**
   * Whose it is, unless it is there for a job. The wagon's comes along with it, so nobody has to slow down for it.
   * Nobody's can be played with when there is no work: it has no rim beyond arm's length, and a finger only taps it.
   */
  owner?: "wagon" | "nobody";
  /** Metres from which it can be pressed, if that is further than an arm reaches. */
  within?: number;
  /** A finger that stays on it wants to see it from near, and hasn't pressed or pulled it. */
  isLookedAt?: true;
}
/** Something to lean in to, such as a note. In line space. */
export interface Readable {
  /** The same thing has the same one in every frame. */
  id: unknown;
  at: THREE.Vector3;
  /** Metres from its middle to its edge, roughly. */
  radius: number;
  /** A hole to look out of. Whatever is before it comes first. */
  isOutside?: true;
}
interface CarryGrip {
  verb: "carry";
  /** Kilograms. A heavy thing lags behind the pointer. */
  mass: number;
  /** What it sounds like when it is taken and put down. test/made-of.test.ts lists who doesn't say. */
  madeOf?: MadeOf;
  sockets: Socket[];
  /** It stretches from where it was and twangs back. */
  elastic?: boolean;
  /** What it is rubbed on. A pointer has no depth, so wherever the two are seen together, they touch. Only for a room, where nothing is bent. */
  rubsOn?: THREE.Mesh;
  /** Dropped outside a socket, it stays with whoever owns it, such as the physics. Anything else goes back where it was picked up. */
  falls?: boolean;
  /** A finger can throw it without picking it up. It leaves this fast, in line space. */
  onFlick?(velocity: THREE.Vector3): void;
  /** With a socket: it has just landed there, as a child of `socket.on`. */
  onDrop(socket: Socket | null, velocity: THREE.Vector3): void;
}
/** A tap does it, and so does a pull all the way. */
interface PullGrip {
  verb: "pull";
  /** What its handle is made of. Wood if absent. */
  madeOf?: MadeOf;
  /** Where the handle is, from 0 to 1. Hands puts `object` there if `on` is its parent; otherwise that is for `onMove`. */
  path(t: number): THREE.Vector3;
  /** Goes back when let go, and after `onDone`. Otherwise it stays, and can be pulled once. */
  springsBack: boolean;
  /** Where it goes back to, if that isn't always 0. At 1 it stays down, and is pushed up to be done. */
  rest?(): number;
  /** It goes round bends, or in a circle: it stays by the pointer, on its way. Let go of, it rolls to where `rest` says, if there is that. */
  isTrack?: true;
  /** Seconds it takes to go all the way by itself, for whoever only taps it. As quick as a hand if absent. */
  byItself?: number;
  /** How far it goes now, if something is in its way: it knocks there and goes back, and what comes of that is for `onMove`. */
  most?(): number;
  onMove?(t: number): void;
  onDone(): void;
}
interface PressGrip {
  verb: "press";
  /** A button if absent. Whatever answers by itself within a tenth of a second is quiet. */
  clicks?: Click;
  onPress(): void;
}
export type Grip = Held & (CarryGrip | PullGrip | PressGrip);
type Carry = Held & CarryGrip;
type Pull = Held & PullGrip;

/** What helping hands can do by themselves. */
export type Task = { do: "carry"; grip: Grip; to: Socket } | { do: "pull" | "press"; grip: Grip };

/** Things can be lifted from this far, in metres, and pressed, pulled, flicked or claimed from further. */
const REACH = 4.5;
const CLAIM = 10;
const NEAR_ENOUGH_PIXELS = 48;
const MOST_THROW = 9;
const SNAPS_OVER_AT = 0.7;
/** The same on a track, where somebody wants to see where they are going. */
const TRACK_ENDS_AT = 0.88;
/** How much of a track is looked at on both sides of a handle for where the pointer is, in how many steps. Enough to get round a loop, too little to jump over half a circle. */
const TRACK_AHEAD = { share: 0.13, steps: 40 };
/** Whoever cuts a corner and gets this many pixels away has it come after them, along the way that it has to go. */
const CUTS_CORNER = 45;
/** Pixels that a pointer moves to pull a handle all the way, however long its path looks, and what is too short to follow. */
const FULL_PULL_PIXELS = 85;
const LEAST_PULL_PIXELS = 24;
/** The cosine of how far off its way a pointer can go and still count in full: most people drag straight down. */
const ROUGHLY_ALONG = 0.6;
/** A quick push that moves a handle less than this share of its way was a tap. */
const HARDLY_PULLED = 0.2;
/** What a handle moves by itself to show which way it goes. */
const STIRS = 0.35;
/** As near as a pointer counts that is on a whole thing, but not close to its middle: a small thing in front of it goes first. */
const SOMEWHERE_ON_IT = 0.95;
/** Metres further than anything is that can be touched. */
const ON_SHAPE = 1000;
/** What is in the hand was only tapped if it was there for no longer, and has gone no further. */
const TAP = { seconds: 0.35, pixels: 12 };
/** Seconds after which a finger that lies still on a handle only looks at it, and pixels from which on one that slides turns the head. */
const ONLY_LOOKS = { after: 0.8, slides: 24 };
/** Metres a second that a tap gives something on elastic. */
const TUG = 6;
/** Seconds that a thing has been in the hand before a socket may take it out of there. */
const SNAPS_AFTER = 0.2;
/** A mouse that has gone this far, in halves of the picture, looks at something else. */
const LOOKS_AWAY = 0.5;
const DIP = 0.014;
const DIP_SECONDS = 0.14;
const WIGGLE_SECONDS = 0.9;
/** Radians to each side. */
const WIGGLES = 0.2;
/** Metres something on elastic comes away from its shelf, however hard anybody pulls. */
const STRETCH = 1.1;
/** The arm gives up when the pull is this many metres longer. */
const ELASTIC_BREAKS_AT = 3.4;
/** A thing under a mouse that nobody moves doesn't glow for longer: something else is going on. */
const RIM_SECONDS = 3;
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
  /** `acts` is all the way, for what comes of it. */
  | { kind: "pull"; grip: Pull; goal: number; rate: number; acts?: true; byHelper?: true; then?: number };

const UP = new THREE.Vector3(0, 1, 0);
const STILL = new THREE.Quaternion();
// Used up within one call each, dozens of times a frame.
const seen = new THREE.Vector3();
const seenFromEye = new THREE.Vector3();
const picked = new THREE.Vector3();

/** It is there to be pressed, so a finger that stays on it still does that. */
const isButton = (grip: Grip): boolean => grip.verb === "press" && grip.owner !== "nobody" && !grip.isLookedAt;
const handleOf = ({ madeOf = "wood" }: Pull): MadeOf => madeOf;
const restOf = (grip: Pull): number => grip.rest?.() ?? 0;
/** How much of its way it goes in a second when nobody holds it. */
const paceOf = (grip: Pull, usual: number): number => (grip.byItself ? 1 / grip.byItself : usual);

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
  /** What could be leant in to with a press now. A finger has to press first. */
  readableUnderPointer: Readable | null = null;
  /** What to do next: their edges glow and fade by themselves, three at most. */
  breathing: readonly Grip[] = [];
  /** How near to a socket is near enough, in metres. It doubles, for good, after two misses. */
  catchRadius = 0.35;
  /** From how far things can be lifted, in metres. Where the wagon has stopped for good, nothing comes any nearer. */
  reach = REACH;
  /** Seconds since a thing was grabbed, came near a socket or moved along its path. */
  untouchedFor = 0;
  /** The same since they took hold of something that was asked for, whatever else they touched. */
  missedFor = 0;
  /** How many times something has been grabbed or pressed. */
  touches = 0;
  onCatchRadius: ((radius: number) => void) | null = null;

  /** The one everything is drawn with. */
  readonly camera: THREE.PerspectiveCamera;
  private readonly scene: THREE.Scene;
  private readonly input: Input;
  private readonly audio: HandAudio;
  private readonly states = new Map<Grip, State>();
  private motions: Motion[] = [];
  private readonly caster = new THREE.Raycaster();
  private readonly rim: Rim;
  private readonly fingerWas = { x: 0, y: 0 };
  private unmovedFor = 0;
  private readonly breaths: readonly Rim[];
  private readonly outline: Outline;
  /** What is shown where it goes without being held, and for how many seconds more. */
  private shown: { grip: Carry; to: Socket; left: number } | null = null;
  private readonly band: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
  /** Pressed on from too far away. It is lifted as soon as it can be reached. */
  claimed: Grip | null = null;
  /** What a press that has just come is for. */
  private chosen: { grip: Grip | null; readable: Readable | null } | null = null;
  /** There is work to do, so nobody's things are left alone. */
  isWorking = false;
  /** What can be leant in to, from here. */
  readables: () => Iterable<Readable> = () => [];
  /** What the driver leans in to, until the next press, and where the pointer was. */
  private lean: { to: Readable; x: number; y: number } | null = null;
  /** A finger that may turn out to be a tap. It holds nothing until then: one that slides turns the head. */
  private touch: { on: Carry | (Held & PressGrip) | Readable; from: THREE.Vector2; seconds: number; flick: Flick | null } | null = null;
  /** The finger that is still on the glass has thrown, pulled or carried something. It means nothing else until it comes down again. */
  private isFingerUsed = false;
  private slowFor = 0;
  private misses = 0;
  private time = 0;
  // About what is held:
  private readonly at = new THREE.Vector3();
  private readonly velocity = new THREE.Vector3();
  /** Where the pointer took hold of a handle, in pixels from the middle of the picture. */
  private readonly dragFrom = new THREE.Vector2();
  /** And how far beside it that was. */
  private readonly heldBeside = new THREE.Vector2();
  private depth = 0;
  private restDepth = 0;
  private heldFor = 0;
  /** Pixels that the pointer has been away from where it took hold of a thing. */
  private strayed = 0;
  private eyeZ = 0;
  private pulledFrom = 0;

  constructor(parts: { scene: THREE.Scene; camera: THREE.PerspectiveCamera; input: Input; audio: HandAudio }) {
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

  /** What a finger that has just come down would take hold of. */
  get under(): Grip | null {
    return this.pick();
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
    if (this.chosen?.grip === grip) this.chosen = null;
    if (this.hovered === grip) this.hovered = null;
    if (this.shown?.grip === grip) this.shown = null;
  }
  /** No edge stays lit while nobody can touch anything. */
  lookAway(): void {
    this.hovered = null;
    this.rim.show(null, this.camera);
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

  /** Where that is, in line space. */
  get claimedAt(): THREE.Vector3 | null {
    return this.claimed && this.pointOf(this.claimed);
  }
  /** The wagon goes at a walk: somebody is reaching for something, or was a second ago. */
  get reaching(): boolean {
    return this.slowFor > 0 || this.lean !== null;
  }
  /** What the driver leans in to for a closer look. */
  get leaningTo(): Readable | null {
    return this.lean?.to ?? null;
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
  /** The same for somebody who has been told what to do with it: a handle goes a bit of its way, and comes back. */
  stir(grip: Grip): void {
    const state = this.states.get(grip);
    if (!state || grip === this.held || this.isMoving(grip)) return;
    if (grip.verb === "pull") this.motions.push({ kind: "pull", grip, goal: clamp(state.t + STIRS, 0, 1), rate: 2.4, then: state.t });
    else this.wiggle(grip);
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
      this.motions.push({ kind: "pull", grip, goal: 1, rate: paceOf(grip, 1.2), acts: true, byHelper: true });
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
    this.held = this.claimed = this.touch = this.lean = null;
    if (grip?.verb === "carry") this.goHome(grip);
    if (grip?.verb === "pull") this.motions.push({ kind: "pull", grip, goal: this.pulledFrom, rate: 3 });
  }

  /** Lets go of everything for as long as nobody calls `update`. What has just been pressed would stay pressed in until then. */
  rest(): void {
    this.letGo();
    for (const [grip, state] of this.states) {
      this.takeOff(grip, state);
      state.dipLeft = state.wiggleLeft = 0;
    }
  }

  // ---- Every frame ----

  /**
   * Whoever presses means what they see there, in the last picture that was drawn. Call it first of all: the head turns after
   * a new finger, the wagon rolls on, and on a slow phone that is further than a finger is wide. Returns what it is.
   */
  choose(): Grip | null {
    const isNew = this.input.justPressed("press");
    if (isNew) this.isFingerUsed = false;
    const grip = isNew ? this.pick() : null;
    this.chosen = isNew ? { grip, readable: this.pickReadable(grip) } : null;
    return grip;
  }
  /** Call it once the camera and the wagon are where they will be drawn. */
  update(dt: number): void {
    const { input } = this;
    this.time += dt;
    this.untouchedFor += dt;
    this.missedFor += dt;
    for (const [grip, state] of this.states) this.takeOff(grip, state);

    const isDown = input.held.has("press");
    if (input.wasInterrupted || (this.held && !this.held.enabled)) this.letGo();
    else {
      if (this.chosen) this.pressOn(this.chosen);
      if (this.claimed && (this.claimed.verb !== "carry" || this.distanceTo(this.claimed) <= this.reach)) this.take(this.claimed);
      if (this.claimed && (!isDown || !this.claimed.enabled || this.isBehind(this.claimed))) this.claimed = null;
      if (this.held?.verb === "carry") this.carry(this.held, dt);
      if (this.held?.verb === "pull") this.drag(this.held, dt);
      if (this.held && !isDown) this.release();
    }
    this.waitForTap(dt, isDown);
    if (this.lean) {
      const { to, x, y } = this.lean;
      if (this.isPast(to.at) || (!input.byTouch && Math.hypot(input.finger.x - x, input.finger.y - y) > LOOKS_AWAY)) this.lean = null;
    }
    const reachedFor = this.held ?? this.claimed;
    this.slowFor = reachedFor && !reachedFor.owner ? 1 : Math.max(0, this.slowFor - dt);
    for (const [grip, state] of this.states) if (grip.verb === "pull" && grip.rest && grip !== this.held && Math.abs(state.t - grip.rest()) > 1e-3 && !this.isMoving(grip)) this.motions.push({ kind: "pull", grip, goal: grip.rest(), rate: paceOf(grip, 2.2) });

    for (const motion of [...this.motions]) if (this.motions.includes(motion) && this.move(motion, dt)) this.motions = this.motions.filter((other) => other !== motion);
    const canHover = !isDown && !(input.byTouch || this.held);
    const grip = canHover ? this.pick() : null;
    this.readableUnderPointer = canHover ? this.pickReadable(grip) : null;
    // What glows is what a press would get.
    this.hovered = this.readableUnderPointer ? null : grip;
    input.isOnThing = this.hovered !== null;

    for (const [grip, state] of this.states) this.putOn(grip, state, dt);
    const lit = this.hovered ?? this.claimed;
    this.unmovedFor = input.finger.x === this.fingerWas.x && input.finger.y === this.fingerWas.y ? this.unmovedFor + dt : 0;
    Object.assign(this.fingerWas, input.finger);
    this.rim.show(this.unmovedFor < RIM_SECONDS || lit === this.claimed ? lit : null, this.camera);
    const breath = 0.675 - 0.325 * Math.cos((this.time / BREATH_SECONDS) * Math.PI * 2);
    for (const [i, rim] of this.breaths.entries()) {
      const grip = this.breathing[i];
      rim.show(grip && grip !== lit && grip !== this.held && grip.enabled && !this.isOnItsWay(grip) ? grip : null, this.camera, breath);
    }
    this.showOutline(dt);
    this.showBand();
  }

  /** Who wants the finger that is on the glass, besides whoever turns the head after it. Ask once `choose` has been called. */
  get fingerIsFor(): "hands" | "button" | null {
    if (this.isFingerUsed) return "hands";
    const chosen = this.input.byTouch ? this.chosen : null;
    const on = chosen ? (chosen.readable ?? chosen.grip) : this.touch?.on;
    if (!on || "at" in on) return null;
    if (on.verb === "carry" && on.owner === "nobody" && on.onFlick && (chosen || this.touch!.flick)) return "hands";
    return isButton(on) ? "button" : null;
  }
  /** The button goes down, on a thing or on something to read, whichever is nearer. */
  private pressOn({ grip, readable }: { grip: Grip | null; readable: Readable | null }): void {
    const { finger, byTouch } = this.input;
    const { lean } = this;
    this.lean = null;
    if (lean && !grip) return;
    if (byTouch && (readable || grip?.owner === "nobody" || grip?.verb === "press")) {
      const on = readable ?? grip;
      if (!on || (!("at" in on) && on.verb === "pull")) return;
      const from = this.fingerPixels();
      this.touch = { on, from, seconds: 0, flick: !("at" in on) && on.verb === "carry" && on.onFlick ? new Flick(from, this.input.size.height) : null };
    } else if (readable) this.lean = { to: readable, ...finger };
    else this.claimed = grip;
  }
  /** Until it is plain what a finger means. ./touch-order.ts says who comes first. */
  private waitForTap(dt: number, isDown: boolean): void {
    this.isFingerUsed = isDown && (this.isFingerUsed || this.held !== null);
    const { touch, input } = this;
    if (!touch) return;
    const { on } = touch;
    // Whatever turns the head doesn't count the picture in which it has let go.
    if (isDown) touch.seconds += dt;
    const flick = touch.flick?.follow(dt, this.fingerPixels()) ?? "no";
    if (flick === "no") touch.flick = null;
    const meaning = meaningOf({ isInHand: false, isOnButton: !("at" in on) && isButton(on), flick, pixels: this.fingerPixels().distanceTo(touch.from), seconds: touch.seconds, isDown });
    if (!meaning) return;
    this.touch = null;
    if (meaning === "turns" || meaning === "looks") return;
    if ("at" in on) this.lean = { to: on, ...input.finger };
    else if (!this.states.has(on) || !on.enabled) return;
    else if (typeof flick === "object" && on.verb === "carry") this.flick(on, flick, isDown);
    else if (on.verb === "carry") this.tap(on);
    else this.take(on);
  }
  /** Away from the driver, wherever they look. */
  private flick(grip: Carry, swipe: Swipe, isDown: boolean): void {
    this.countTouch();
    this.isFingerUsed = isDown;
    const { forward, up, right } = throwOf(swipe);
    const ahead = this.camera.getWorldDirection(new THREE.Vector3()).setY(0).normalize();
    const velocity = ahead.clone().multiplyScalar(forward).addScaledVector(new THREE.Vector3().crossVectors(ahead, UP), right).addScaledVector(UP, up);
    velocity.applyQuaternion(line.at(this.pointOf(grip).z).turn.invert());
    this.soundOf(grip, taken);
    grip.onFlick!(velocity.clampLength(0, MOST_THROW));
  }
  /** One tug at something on elastic. Anything else is flicked by whoever owns it. */
  private tap(grip: Carry): void {
    this.countTouch();
    this.soundOf(grip, taken);
    if (grip.elastic && !this.isMoving(grip)) {
      this.rememberHome(grip);
      const velocity = new THREE.Vector3(0, 0.5, 1).normalize().multiplyScalar(TUG);
      this.audio.boing();
      this.motions.push({ kind: "twang", grip, velocity, age: 0 });
    }
    grip.onDrop(null, new THREE.Vector3());
  }
  /** Somebody has let go of it, and it goes by itself to where it does what it is for. Until then nobody can have it. */
  isOnItsWay(grip: Grip): boolean {
    return this.motions.some((motion) => motion.grip === grip && (motion.kind === "socket" || (motion.kind === "pull" && motion.acts === true)));
  }
  isMoving(grip: Grip): boolean {
    return this.motions.some((motion) => motion.grip === grip);
  }
  /** Pixels from the pointer to a point of line space, and how many a metre is there. Null: out of sight. */
  private onScreen(at: THREE.Vector3): { pixels: number; metre: number; distance: number } | null {
    const { camera, input } = this;
    const { width, height } = input.size;
    const point = line.toWorld(at, seen);
    const distance = point.distanceTo(camera.position);
    const depth = -seenFromEye.copy(point).applyMatrix4(camera.matrixWorldInverse).z;
    if (depth < 0.2) return null;
    point.project(camera);
    return { pixels: Math.hypot(((point.x - input.finger.x) * width) / 2, ((point.y - input.finger.y) * height) / 2), metre: (camera.projectionMatrix.elements[5]! * height) / 2 / depth, distance };
  }
  /** Where that is which a pointer rests on to read it, and could come closer to. */
  get frameUnderPointer(): Frame | null {
    const readable = this.readableUnderPointer;
    const there = readable && !readable.isOutside && this.onScreen(readable.at);
    if (!there) return null;
    const { width, height } = this.input.size;
    const [across, up] = [(readable.radius * there.metre * 2) / width, (readable.radius * there.metre * 2) / height];
    return { id: readable.id, left: seen.x - across, right: seen.x + across, bottom: seen.y - up, top: seen.y + up };
  }
  /** The driver sits back again. */
  sitBack(): void {
    this.lean = null;
  }
  private pickReadable(grip: Grip | null): Readable | null {
    // The wagon stands before all there is to read.
    if (grip?.owner === "wagon" && this.isOnBox(grip)) return null;
    let least = grip ? (this.onScreen(this.pointOf(grip))?.pixels ?? Infinity) : Infinity;
    let best: Readable | null = null;
    for (const readable of this.readables()) {
      if (grip && readable.isOutside) continue;
      const there = this.onScreen(readable.at);
      if (!there || there.distance > CLAIM || there.pixels > Math.max(readable.radius * there.metre, this.input.byTouch ? NEAR_ENOUGH_PIXELS / 2 : 0) || there.pixels >= least) continue;
      least = there.pixels;
      best = readable;
    }
    return best;
  }

  /** What the pointer is on, by distance on the screen: a finger is wide and a button is small. */
  private pick(): Grip | null {
    let best: Grip | null = null;
    let least = 1;
    for (const [grip, state] of this.states) {
      const isPlaything = grip.owner === "nobody";
      if (!grip.enabled || state.done || (isPlaything && this.isWorking) || this.isOnItsWay(grip)) continue;
      const there = this.onScreen(this.pointOf(grip, picked));
      if (!there || there.distance > (isPlaything ? (grip.within ?? this.reachOf(grip)) : CLAIM)) continue;
      const { distance } = there;
      const near = there.pixels / Math.max(grip.radius * there.metre, NEAR_ENOUGH_PIXELS);
      const isOnBox = this.isOnBox(grip);
      const onIt = isOnBox && this.metresToShape(grip);
      const score = near > SOMEWHERE_ON_IT && grip.isWhole && isOnBox ? SOMEWHERE_ON_IT : near;
      if (score > 1 && !onIt) continue;
      // First what the pointer is really on, the nearest before what is behind it. Then what is beside it, and can be had now.
      const rank = onIt ? onIt - ON_SHAPE : score * (distance > this.reach ? 1 : 0.5);
      if (rank >= least && best) continue;
      least = rank;
      best = grip;
    }
    return best;
  }
  /** How far away a plaything can be had. A finger only gives something a push, and needn't have it in the hand. */
  private reachOf(grip: Grip): number {
    return this.input.byTouch && grip.verb === "carry" && grip.onFlick ? CLAIM : this.reach;
  }
  /** Whether the pointer is on the box round a thing, whatever is in the hand. */
  isOnBox({ object }: Grip): boolean {
    return this.rayAt(object).applyMatrix4(object.matrixWorld.clone().invert()).intersectsBox(boxOf(object));
  }
  /** Metres to where the pointer is on the thing itself, or null if it only comes close. */
  private metresToShape({ object }: Grip): number | null {
    const { origin, direction } = this.rayAt(object);
    // What lies on it and can be had by itself is no part of it, such as a toy on GM-9's head.
    const others = new Set([...this.states.keys()].map((grip) => grip.object).filter((other) => other !== object));
    const isDrawn = (one: THREE.Object3D): boolean => one.visible && !others.has(one) && (one === object || !one.parent || isDrawn(one.parent));
    return new THREE.Raycaster(origin, direction).intersectObject(object, true).find((hit) => isDrawn(hit.object))?.distance ?? null;
  }
  /** Through the pointer to a thing, straightened for where it was made: only shaders bend it. */
  private rayAt(object: THREE.Object3D): THREE.Ray {
    const { origin, direction } = this.fingerRay();
    const at = new THREE.Vector3().setFromMatrixPosition(object.matrixWorld);
    const beside = line.toLine(origin.clone().addScaledVector(direction, line.toWorld(at).distanceTo(origin)), at.z);
    const from = line.toLine(origin, at.z);
    return new THREE.Ray(from, beside.sub(from).normalize());
  }
  private distanceTo(grip: Grip): number {
    return line.toWorld(this.pointOf(grip)).distanceTo(this.camera.position);
  }
  private isBehind(grip: Grip): boolean {
    return this.isPast(this.pointOf(grip));
  }
  private isPast(at: THREE.Vector3): boolean {
    return line.toWorld(at, seen).applyMatrix4(this.camera.matrixWorldInverse).z > 0;
  }

  private countTouch(): void {
    this.touches++;
    this.untouchedFor = 0;
  }
  private take(grip: Grip): void {
    this.claimed = null;
    this.countTouch();
    if (this.breathing.includes(grip)) this.missedFor = 0;
    if (grip.verb === "press") return this.press(grip);
    const state = this.states.get(grip)!;
    this.held = grip;
    this.heldFor = 0;
    this.pointOf(grip, this.at);
    this.velocity.setScalar(0);
    this.depth = this.restDepth = clamp(this.distanceTo(grip), 0.9, this.reach);
    this.eyeZ = line.toLine(this.camera.position, this.at.z).z;
    if (grip.verb === "pull") {
      this.stop(grip);
      this.pulledFrom = state.t;
      this.strayed = 0;
      this.dragFrom.copy(this.fingerPixels());
      this.heldBeside.copy(this.dragFrom).sub(this.pixelsAt(grip, state.t));
      tookHandle(this.audio, handleOf(grip));
      return;
    }
    const wasReturning = this.motions.some((motion) => motion.grip === grip);
    this.stop(grip);
    if (!wasReturning) this.rememberHome(grip);
    this.dragFrom.copy(this.fingerPixels());
    this.strayed = 0;
    this.soundOf(grip, taken);
  }
  private press(grip: Grip): void {
    if (grip.verb !== "press") return;
    this.states.get(grip)!.dipLeft = DIP_SECONDS;
    clicked(this.audio, grip.clicks ?? "button");
    grip.onPress();
  }
  private soundOf({ madeOf = "wood", mass }: Carry, sounds: (audio: HandAudio, madeOf: MadeOf, mass: number) => void): void {
    sounds(this.audio, madeOf, mass);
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
      if (along < 0.5 || along > this.reach + 1 || aside >= nearest) continue;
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
    const rubbed = grip.rubsOn && this.rubbedAt(ray, grip.rubsOn);
    const goal = line.toLine(rubbed ? rubbed.add(middle) : ray.at(this.depth, place), this.at.z);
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
    this.strayed = Math.max(this.strayed, this.fingerPixels().distanceTo(this.dragFrom));
    if (this.heldFor < SNAPS_AFTER || this.strayed < TAP.pixels) return;
    const caughtBy = grip.sockets.find((socket) => socket.snapsWithin !== undefined && socket.accepts(grip) && socketPoint(socket, place).add(middle).distanceTo(this.at) < socket.snapsWithin);
    if (!caughtBy) return;
    this.held = null;
    this.fly(grip, caughtBy, new THREE.Vector3(), 0, false);
  }
  /** What is seen on it is on it, and so is a thumb that is on it itself. */
  private rubbedAt(ray: THREE.Ray, on: THREE.Mesh): THREE.Vector3 | null {
    for (const from of [ray, this.fingerRay()]) {
      const [hit] = new THREE.Raycaster(from.origin, from.direction).intersectObject(on, false);
      if (hit) return hit.point;
    }
    return null;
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
      const { t } = this.states.get(grip)!;
      const isLooking = this.input.byTouch && grip.isLookedAt === true && (this.heldFor > ONLY_LOOKS.after || this.strayed > ONLY_LOOKS.slides);
      const isTap = !isLooking && (this.strayed < TAP.pixels || (this.heldFor < TAP.seconds && Math.abs(t - this.pulledFrom) < HARDLY_PULLED));
      const most = grip.most?.() ?? 1;
      if (isTap && most < 1) this.motions.push({ kind: "pull", grip, goal: most, rate: 3, then: restOf(grip) });
      else if (isTap) this.motions.push({ kind: "pull", grip, goal: 1, rate: paceOf(grip, 2.2), acts: true });
      else if (grip.springsBack) this.motions.push({ kind: "pull", grip, goal: restOf(grip), rate: 4 });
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
    // Two-year-olds tap. What is there for a job then goes where it goes, by itself.
    if (!grip.owner && sockets[0] && this.heldFor < TAP.seconds && this.strayed < TAP.pixels) return this.fly(grip, sockets[0], new THREE.Vector3(), 1, false);
    const ends = sockets.map((socket) => ({ id: socket.id, at: socketPoint(socket) }));
    // A thumb covers what it points at, so a thing is carried above it. Whoever puts the thumb itself on the place means that place too.
    const caught = this.underRay(this.caster.ray, ends, middle) ?? catches(this.at.clone().sub(middle), velocity, ends, this.catchRadius) ?? this.underRay(this.fingerRay(), ends, middle);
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
  private underRay(ray: THREE.Ray, ends: { id: string; at: THREE.Vector3 }[], middle: THREE.Vector3): string | null {
    let best: string | null = null;
    let least = this.catchRadius;
    for (const { id, at } of ends) {
      const point = line.toWorld(at.clone().add(middle));
      const aside = ray.distanceToPoint(point);
      if (aside >= least || point.distanceTo(ray.origin) > this.reach + 0.5) continue;
      least = aside;
      best = id;
    }
    return best;
  }
  private fingerRay(): THREE.Ray {
    const { finger } = this.input;
    const caster = new THREE.Raycaster();
    caster.setFromCamera(new THREE.Vector2(finger.x, finger.y), this.camera);
    return caster.ray;
  }
  /** A pointer only moves up and sideways, so a flick upwards also goes away from the hand. */
  private thrown(): THREE.Vector3 {
    const velocity = this.velocity.clone();
    const forward = this.caster.ray.direction.clone().applyQuaternion(line.at(this.at.z).turn.invert());
    velocity.addScaledVector(forward, clamp((velocity.y - 1) * 0.9, 0, 6));
    return velocity.clampLength(0, MOST_THROW);
  }

  private fingerPixels(): THREE.Vector2 {
    const { finger, size } = this.input;
    return new THREE.Vector2((finger.x * size.width) / 2, (finger.y * size.height) / 2);
  }
  /** Which way a handle goes on the picture, as pixels of the pointer from one end to the other. Down, if it hardly seems to move. */
  private pullPixels(grip: Pull): THREE.Vector2 {
    const { width, height } = this.input.size;
    const [from, to] = [0, 1].map((t) => line.toWorld(grip.on.localToWorld(grip.path(t).clone())).project(this.camera));
    const way = new THREE.Vector2(((to!.x - from!.x) * width) / 2, ((to!.y - from!.y) * height) / 2);
    return way.length() < LEAST_PULL_PIXELS ? way.set(0, -FULL_PULL_PIXELS) : way.clampLength(0, FULL_PULL_PIXELS);
  }
  /** Where the pointer has to go, -1 to 1, for the handle in the hand to be `t` of the way. */
  pointerAt(t: number): { x: number; y: number } {
    const { held, input, dragFrom } = this;
    if (held?.verb !== "pull") return input.finger;
    if (held.isTrack) {
      const { x, y } = this.pixelsAt(held, t).add(this.heldBeside);
      return { x: (x * 2) / input.size.width, y: (y * 2) / input.size.height };
    }
    const { x, y } = this.pullPixels(held).multiplyScalar(t - this.pulledFrom).add(dragFrom);
    return { x: (x * 2) / input.size.width, y: (y * 2) / input.size.height };
  }
  /** Where a handle is on the picture when it is `t` of the way, in pixels from the middle. */
  private pixelsAt(grip: Pull, t: number): THREE.Vector2 {
    const { width, height } = this.input.size;
    const { x, y } = line.toWorld(grip.on.localToWorld(grip.path(t).clone())).project(this.camera);
    return new THREE.Vector2((x * width) / 2, (y * height) / 2);
  }
  /** The place on a track that is nearest to the pointer, not far from where the handle is. */
  private nearestOnTrack(grip: Pull, t: number, dt: number): number {
    const pointer = this.fingerPixels().sub(this.heldBeside);
    const { share, steps } = TRACK_AHEAD;
    let [best, least] = [t, this.pixelsAt(grip, t).distanceTo(pointer)];
    for (let i = -steps; i <= steps; i++) {
      const at = clamp(t + (i / steps) * share, 0, 1);
      const distance = this.pixelsAt(grip, at).distanceTo(pointer);
      if (distance < least) [best, least] = [at, distance];
    }
    if (least < CUTS_CORNER) return best;
    const all = Array.from({ length: 101 }, (_, i) => ({ at: i / 100, off: this.pixelsAt(grip, i / 100).distanceTo(pointer) }));
    const wanted = all.reduce((nearest, place) => (place.off < nearest.off ? place : nearest));
    return wanted.off < least * 0.6 ? t + Math.sign(wanted.at - t) * dt * paceOf(grip, 0.5) * 1.5 : best;
  }
  /** Follows the pointer along the way the handle goes, and only that: what is dragged roughly along it counts. */
  private drag(grip: Pull, dt: number): void {
    this.heldFor += dt;
    const state = this.states.get(grip)!;
    const way = this.pullPixels(grip);
    const moved = this.fingerPixels().sub(this.dragFrom);
    const length = moved.length();
    this.strayed = Math.max(this.strayed, length);
    const straightness = length > 0 ? moved.dot(way) / (length * way.length()) : 0;
    const wanted = this.pulledFrom + (length / way.length()) * clamp(straightness / ROUGHLY_ALONG, -1, 1);
    const goal = grip.isTrack ? this.nearestOnTrack(grip, state.t, dt) : clamp(wanted, 0, Math.max(grip.most?.() ?? 1, this.pulledFrom));
    const before = state.t;
    this.setPull(grip, before + clamp(goal - before, -dt * 6, dt * 6));
    if (Math.abs(state.t - before) > 0.002) this.untouchedFor = 0;
    if (1 - state.t > 1 - (grip.isTrack ? TRACK_ENDS_AT : SNAPS_OVER_AT)) return;
    this.held = null;
    this.motions.push({ kind: "pull", grip, goal: 1, rate: grip.isTrack ? paceOf(grip, 6) : 6, acts: true });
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
      this.soundOf(motion.grip, landed);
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
      this.soundOf(motion.grip, putBack);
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
    const { grip, goal, rate, acts, then } = motion;
    const state = this.states.get(grip)!;
    this.setPull(grip, state.t + clamp(goal - state.t, -rate * dt, rate * dt));
    if (state.t !== goal) return false;
    if (!acts) {
      if (then !== undefined) this.motions.push({ kind: "pull", grip, goal: then, rate: 1.4 });
      return true;
    }
    handleStopped(this.audio, handleOf(grip));
    this.stop(grip);
    if (!grip.springsBack) state.done = true;
    grip.onDone();
    // Whatever came of it may have taken the handle away.
    if (grip.springsBack && this.states.has(grip)) this.motions.push({ kind: "pull", grip, goal: restOf(grip), rate: 2.2 });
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
    const wiggle = isStill() ? 0 : Math.sin(this.time * 26) * WIGGLES * Math.min(1, state.wiggleLeft / 0.4);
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
    if (this.shown && ((this.shown.left -= dt) <= 0 || !this.shown.grip.enabled)) this.shown = null;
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
  private readonly shells: { edge: THREE.Mesh<THREE.BufferGeometry, RimMaterial>; inside: THREE.Mesh }[] = [];
  private readonly insideMaterial = insideOfRim();
  /** With normals, or the shader is made a second time for the first thing that has them. */
  private readonly none = new THREE.BoxGeometry(0, 0, 0);
  private grip: Grip | null = null;
  private meshes: THREE.Mesh[] = [];

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    // Four from the start, so that their shader is ready before anything is pointed at.
    for (let i = 0; i < 4; i++) this.addShell();
  }
  private addShell(): (typeof this.shells)[number] {
    const shell = { edge: new THREE.Mesh(this.none, new RimMaterial()), inside: new THREE.Mesh(this.none, this.insideMaterial) };
    // All of the thing is marked before any edge of it is drawn.
    shell.inside.renderOrder = -1;
    for (const mesh of [shell.edge, shell.inside]) {
      mesh.matrixAutoUpdate = mesh.matrixWorldAutoUpdate = mesh.visible = false;
      this.scene.add(mesh);
    }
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
      for (const [i, { geometry }] of this.meshes.entries()) {
        const { edge, inside } = this.shells[i] ?? this.addShell();
        edge.geometry = inside.geometry = geometry;
      }
      for (const [i, { edge, inside }] of this.shells.entries()) edge.visible = inside.visible = i < this.meshes.length;
    }
    for (const [i, { matrixWorld }] of this.meshes.entries()) {
      const { edge, inside } = this.shells[i]!;
      edge.matrixWorld.copy(matrixWorld);
      inside.matrixWorld.copy(matrixWorld);
      edge.material.color.setRGB(2.1 * strength, 1 * strength, 0.3 * strength);
      const distance = line.toWorld(new THREE.Vector3().setFromMatrixPosition(matrixWorld)).distanceTo(camera.position);
      edge.material.grow.value = clamp(distance * 0.006, 0.004, Math.min(0.03, grip!.radius * 0.07)) / matrixWorld.getMaxScaleOnAxis();
    }
  }
  dispose(): void {
    for (const { edge, inside } of this.shells) {
      edge.removeFromParent();
      inside.removeFromParent();
      edge.material.dispose();
    }
    this.insideMaterial.dispose();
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

/** What a lit thing covers of the picture is marked, so that its rim goes round it and never across it. */
const COVERED = 1;
const insideOfRim = () =>
  follow(new THREE.MeshBasicMaterial({ transparent: true, colorWrite: false, depthWrite: false, depthTest: false, fog: false, stencilWrite: true, stencilRef: COVERED, stencilZPass: THREE.ReplaceStencilOp }));
/** The inside of a slightly bigger copy: all that shows of it is its edge. Transparent, so that no ray takes it for a lamp, and drawn after stairs are smoothed, so it smooths its own. */
class RimMaterial extends THREE.MeshBasicMaterial {
  readonly grow = { value: 0 };
  constructor() {
    super({ color: new THREE.Color(2.2, 0.75, 0.12), side: THREE.BackSide, transparent: true, depthWrite: false, fog: false, stencilWrite: true, stencilRef: COVERED, stencilFunc: THREE.NotEqualStencilFunc });
    this.onBeforeCompile = (shader) => {
      shader.uniforms["uGrow"] = this.grow;
      const passed = "varying vec3 vRimNormal;\nvarying vec3 vRimSeen;\n";
      shader.vertexShader = `uniform float uGrow;\n${passed}${shader.vertexShader}`
        .replace("#include <begin_vertex>", "#include <begin_vertex>\ntransformed += normalize(normal) * uGrow;")
        // `follow` bends the first normal that it finds, which has to be this one.
        .replace("#include <color_vertex>", "#include <color_vertex>\n#include <beginnormal_vertex>\n#include <defaultnormal_vertex>\nvRimNormal = transformedNormal;")
        .replace("#include <fog_vertex>", "#include <fog_vertex>\nvRimSeen = mvPosition.xyz;");
      // Where a surface turns away from the eye it ends, and the square of that grows evenly from there: divided by its change it is pixels.
      shader.fragmentShader = `${passed}${shader.fragmentShader}`.replace(
        "#include <opaque_fragment>",
        "float turned = dot(normalize(vRimNormal), normalize(vRimSeen));\nturned *= turned;\ndiffuseColor.a *= clamp(turned / max(fwidth(turned), 1e-5), 0.0, 1.0);\n#include <opaque_fragment>",
      );
    };
    this.customProgramCacheKey = () => "rim";
    follow(this);
  }
}
