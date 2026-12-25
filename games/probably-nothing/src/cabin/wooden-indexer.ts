import * as THREE from "three";
import { approach, clamp } from "../engine/math.ts";
import { markMoving } from "../engine/raytrace-surface.ts";
import { Machine, type MachineSounds } from "../play/machines/machine.ts";
import type { Grip } from "../play/hands.ts";
import { NoteFlow } from "./indexer-toy-notes.ts";
import { BELT, BUCKET, cabinet, chainBlocks, EYES, eyes, hungryBucket, noteMeshes, Paper, silhouette, TOY } from "./indexer-toy-parts.ts";
import { Wheels } from "./indexer-toy-wheels.ts";

/** The question on its sign: its middle, how high that is above its foot, and how far it tips over when it is hit. */
export const SIGN = { y: 0.842, z: -0.018, half: 0.047, tips: -1.5, seconds: 0.3 };
const HELD = { distance: 1.16, share: 0.97 };
/** From its middle to its front, in metres. */
const FRONT = 0.135;
/** Seconds that its paper takes to come up out of the lip. */
const SLIP_IN = 0.45;

export type Body = Awaited<ReturnType<typeof makeBody>>;
export async function makeBody() {
  const [still, belt, eye, bucket, notes] = await Promise.all([cabinet(), chainBlocks(), eyes(), hungryBucket(), noteMeshes(110)]);
  return { still, belt, eye, bucket, notes };
}

/** The machine itself: a face, a belt of blocks, a ramp, a hungry bin and wheels that count. What it is asked, and with what, is for those that extend it. */
export abstract class WoodenIndexer extends Machine {
  protected readonly flow: NoteFlow;
  protected readonly wheels = new Wheels();
  /** Its outer edge, for whoever wants to light it up from outside. */
  readonly silhouette = silhouette();
  private readonly belt: THREE.InstancedMesh;
  private readonly whites: THREE.Group;
  private readonly pupils: THREE.Group;
  private readonly bucket: THREE.Group;
  protected readonly ask = new Paper(0.375, 0.094, { paper: "#fbf1d4", edge: "#c9a46a" });
  protected readonly lip = new Paper(0.43, 0.036, { paper: "#f3e2bf" });
  protected readonly slip: Paper;
  private readonly slipHalf: number;
  protected readonly isCalm: boolean;
  private belted = 0;
  private beltSpeed = 0.03;
  private slipAt = 0;
  protected time = 0;
  protected sinceEaten = 9;
  private sinceBump = 9;
  private readonly glance = new THREE.Vector2();
  /** Which way the player is, for its eyes, while it stands there. */
  private readonly player = new THREE.Vector2();
  /** Where it stands when nobody plays with it, and how far it has been taken from there: 0 to 1. */
  readonly home = { at: new THREE.Vector3(), turn: new THREE.Quaternion(), size: 0.6 };
  lifted = 0;
  isHeld = false;

  constructor(sounds: MachineSounds, isCalm: boolean, { still, belt, eye, bucket, notes }: Body, slip = { width: 0.42, height: 0.122, x: 0 }) {
    super(sounds);
    this.isCalm = isCalm;
    this.moving(still);
    this.belt = this.moving(belt);
    this.whites = this.moving(eye.whites, EYES.x, EYES.y, EYES.z - 0.018);
    this.pupils = eye.pupils;
    markMoving(this.pupils);
    this.whites.add(this.pupils);
    this.bucket = this.moving(bucket, BUCKET.x, BUCKET.base, BUCKET.z);
    for (const mesh of [...notes, this.wheels.mesh, this.silhouette]) this.moving(mesh);
    // They stand right before something: each shadow is another draw call, and nobody would miss these.
    for (const object of [this.belt, this.whites, this.wheels.mesh, ...notes]) object.traverse((node) => (node.castShadow = false));
    this.flow = new NoteFlow(notes);
    this.flow.onBump = () => {
      if (this.sinceBump <= 0.12) return;
      this.sinceBump = 0;
      this.sounds.impact(0.12, 4);
    };
    this.slipHalf = slip.height / 2;
    this.moving(this.ask.mesh, 0, SIGN.y, SIGN.z).rotation.z = 0.006;
    this.moving(this.lip.mesh, 0, 0.02, 0.1325);
    this.slip = new Paper(slip.width, slip.height, { paper: "#f0ddb3" });
    this.moving(this.slip.mesh, slip.x, -0.1, 0.118);
  }

  // ---- Where it is ----

  /** What to do next, for hands to light up. */
  abstract get breathing(): readonly Grip[];
  /** Escape. True if that was a step back, and it isn't put down yet. */
  abstract back(): boolean;
  abstract key(event: { key: string }): void;
  /** A press on nothing in particular. False: they want to put it down. */
  abstract pressed(aim: { x: number; y: number }, camera: THREE.PerspectiveCamera): boolean;
  /** Metres that something on its head makes it higher. */
  protected get higher(): number {
    return 0;
  }
  /** What can be taken hold of is as big as the machine is now. */
  protected abstract resize(size: number): void;
  /**
   * Holds it up before the player, or lets it stand. Call it every frame, once the camera is where it will be.
   * `kept` is the share of the picture, from below, that is kept free for whoever speaks.
   */
  hold(camera: THREE.PerspectiveCamera, dt: number, kept = 0): void {
    this.lifted = clamp(this.lifted + (this.isHeld ? dt : -dt) / (this.isCalm ? 0.2 : 0.55), 0, 1);
    const t = this.lifted * this.lifted * (3 - 2 * this.lifted);
    // Its front is nearer than its back, and has to fit too.
    const { distance, share } = HELD;
    const high = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * share;
    const front = FRONT * high;
    const fits = (height: number) => {
      const size = Math.min((2 * high * (1 - kept) * distance) / (height + front), (high * camera.aspect * distance) / (TOY.width / 2 + front * camera.aspect));
      return { size, foot: ((height + front) / 2 - front) * size };
    };
    // It is held a little further away for what is on its head.
    const { size } = fits(TOY.height + this.higher);
    // Its foot stays where it was, clear of the words.
    const at = new THREE.Vector3(0, high * kept * distance - fits(TOY.height).foot, -distance).applyQuaternion(camera.quaternion).add(camera.position);
    const { group, home } = this;
    group.position.lerpVectors(home.at, at, t).y += Math.sin(t * Math.PI) * 0.12;
    group.quaternion.slerpQuaternions(home.turn, camera.quaternion, t);
    group.scale.setScalar(home.size + (size - home.size) * t);
    group.updateMatrixWorld();
    const { x, y, z } = group.worldToLocal(camera.position.clone());
    this.player.set((x - EYES.x) / z, (y - EYES.y) / z).multiplyScalar(1.4).clampLength(0, 1);
    this.resize(group.scale.x);
  }
  /** Metres from the eye to its front, for the lens. */
  get distance(): number {
    return HELD.distance - 0.08 * this.group.scale.x;
  }
  /** How near a piece has to be to its place, in metres. */
  get catchRadius(): number {
    return 0.1 * this.group.scale.x;
  }
  protected get isUp(): boolean {
    return this.lifted === 1;
  }
  protected isUnder({ x, y }: { x: number; y: number }, camera: THREE.PerspectiveCamera): boolean {
    const pointer = new THREE.Raycaster();
    pointer.setFromCamera(new THREE.Vector2(x, y), camera);
    const { ray } = pointer;
    const from = this.group.worldToLocal(ray.origin.clone());
    const way = this.group.worldToLocal(ray.at(1, new THREE.Vector3())).sub(from);
    const at = from.addScaledVector(way, (0.05 - from.z) / way.z);
    return Math.abs(at.x) < TOY.width / 2 && at.y > 0 && at.y < TOY.height;
  }

  // ---- Every frame ----

  override update(dt: number): void {
    super.update(dt);
    this.time += dt;
    this.sinceEaten += dt;
    this.sinceBump += dt;
  }
  /** Blocks of the real chain go by: faster, the faster it reads. */
  protected moveBelt(dt: number, isReading: boolean, blocksPerSecond: number): void {
    const goal = !isReading ? 0.022 : this.isCalm ? 0.07 : Math.min(0.3, 0.05 * Math.log10(Math.max(1, blocksPerSecond)));
    this.beltSpeed = approach(this.beltSpeed, goal, isReading ? 2.4 : 4, dt);
    const apart = (BELT.half * 2) / BELT.count;
    this.belted = (this.belted + this.beltSpeed * dt) % apart;
    const matrix = new THREE.Matrix4();
    for (let i = 0; i < BELT.count; i++) this.belt.setMatrixAt(i, matrix.makeTranslation(-BELT.half + i * apart + this.belted, BELT.y + 0.001, BELT.z));
    this.belt.instanceMatrix.needsUpdate = true;
  }
  /** Along the line, and back to the start of the next. */
  protected get readingGlance(): readonly [x: number, y: number] {
    if (this.isCalm) return [0, 0.7];
    const line = (this.time * 1.5) % 1;
    return [line < 0.82 ? -0.9 + (line / 0.82) * 1.8 : 0.9 - ((line - 0.82) / 0.18) * 1.8, 0.62];
  }
  /** On the desk it looks at whoever is there. */
  protected look(dt: number, wanted: readonly [x: number, y: number], isGlad: boolean): void {
    const [x, y] = this.lifted < 0.5 ? [this.player.x, this.player.y] : wanted;
    this.glance.set(approach(this.glance.x, x, 13, dt), approach(this.glance.y, y, 13, dt));
    this.pupils.position.set(this.glance.x * 0.017, this.glance.y * 0.017, 0.0105);
    const isBlinking = this.time % 4.3 > 4.18;
    this.whites.scale.y = approach(this.whites.scale.y, isBlinking ? 0.1 : isGlad ? 0.55 : 1, 30, dt);
  }
  /** The bin swallows, and the paper comes up out of the lip, in front of the tray that is empty then. */
  protected swallowAndSay(dt: number, isPaperOut: boolean): void {
    const { bucket, isCalm } = this;
    const gulp = isCalm ? 0 : Math.sin(Math.min(1, this.sinceEaten / 0.2) * Math.PI) * 0.09;
    bucket.scale.set(1 + gulp, 1 - gulp, 1 + gulp);
    this.slipAt = clamp(this.slipAt + (isPaperOut ? dt : -dt) / SLIP_IN, 0, 1);
    const { mesh } = this.slip;
    mesh.visible = this.slipAt > 0;
    const t = this.slipAt * this.slipAt * (3 - 2 * this.slipAt);
    mesh.scale.y = Math.max(1e-3, t);
    mesh.position.y = 0.04 + this.slipHalf * t;
  }
  override dispose(): void {
    super.dispose();
    this.wheels.dispose();
    (this.silhouette.material as THREE.Material).dispose();
    for (const paper of [this.ask, this.lip, this.slip]) paper.dispose();
  }
}
