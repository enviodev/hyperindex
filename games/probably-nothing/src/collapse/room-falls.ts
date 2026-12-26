import * as THREE from "three";
import type { GameAudio } from "../engine/audio.ts";
import type { Look } from "../engine/gaze.ts";
import { clamp, lerp, smoothstep } from "../engine/math.ts";
import { BACK, DESK } from "../cabin/floor-plan.ts";
import { canvasTexture } from "../engine/text.ts";
import type { ForestAllRound } from "../world/forest-all-round.ts";
import { litByHalls } from "../world/hall-light.ts";
import { board, put, scrapWithPictures, Workbench } from "../world/workshop.ts";
import { BehindTheWall } from "./behind-the-wall.ts";
import { duck as drawDuck } from "./drawn-things.ts";
import { type RoomThing, thingsIn } from "./room-things.ts";
import { having, reaching } from "./smash/held.ts";
import { movedBy } from "./smash/pace.ts";
import type { PosedModel } from "./smash/posed-model.ts";
import { EYE, HURRIES, Smash, type Stage } from "./smash/smash.ts";
import { type Move, PAPER_AT, RUBBER_UPRIGHT, SLIP, SMASHES, STEPS_BACK, STROKES } from "./smash/smashes.ts";
import { type GiantPoses, THE_GIANT } from "./smash/the-giant.ts";
import { Sheet } from "./wax.ts";

/** One way for the room to come down. It is there from the start, out of sight, so that nothing has to be made when it goes. */
export interface RoomFall {
  start(): void;
  /** True once there is nothing left to see but the cloth. */
  update(dt: number): boolean;
  /** What the eyes are on. */
  readonly look: Look;
  /** Last of all in every frame, until the cloth is down: whoever comes and goes by themselves doesn't come back into a room that is gone. */
  keepGone?(): void;
  dispose?(): void;
}

/**
 * Seconds. First nothing happens, which is the joke. Then the radio falls on the television, the television on
 * whatever is next to it, the last of that on the wall, and the wall on the railway.
 */
const TIN = { drops: 0.72, tips: 0.86, wall: 1.3, down: 1.66, gates: 1.56, reaches: 2, takes: 2.12, shows: 2.6, over: 3.4 } as const;
/** Seconds from the desk to the fingertip. */
const DUCK_FALLS = 0.2;
/** From left to right along the desk: seconds after `tips`, and that each thing takes to go over. */
const TOPPLES = { from: -0.75, metres: 2.1, seconds: 0.42, each: 0.26 };
/** They lean on the wall, so they go after it: seconds, metres back, and metres down to where the desk hides them. After that only the duck is left to look at. */
const FOLLOWS = { from: 1.38, until: 1.95, back: 0.85, down: 1.25, tilt: 1.1 };
/** For whoever wants no motion: two pictures, and the dark between them. */
const TIN_STILL = { first: 0.5, dark: 1.05, last: 3.3, fade: 0.35 };
/** One finger of the left hand, with its back to us: up from below on the right, so that the rest of the hand is under the picture and there is only the duck to look at. */
const HELD = reaching([0.5, -0.7, 0.5], [-0.3, 0.2, 0.9]);
/** On the very tip of that finger, from the wrist. */
const SEAT = [-1.06, -0.064, 2.527] as const;
/** Where the top of the fingertip is, in the scene: where the duck comes off the edge of the desk, and before everybody's eyes, beside the railway and not before it: so near that where its arm comes out of the floor is under the edge of the picture. */
const [CAUGHT, SAVED] = [[0.28, 0.66, -0.32], [0.21, 1.2, -0.1]] as const;
/** Where the tin ends up: in front of everything, and quite all right. */
const TIN_STANDS = { at: new THREE.Vector3(-0.3, DESK + 0.012, -0.56), seconds: 0.38 };

interface TinParts {
  scene: THREE.Scene;
  gm9: THREE.Object3D;
  tin: THREE.Object3D;
  duck: THREE.Object3D;
  /** The wall behind the desk, and what is behind that. */
  backWall: THREE.Object3D;
  lining: THREE.Object3D;
  /** Walls and all, which stay. */
  shell: THREE.Object3D;
  lamp: THREE.Object3D;
  /** It was behind the window all along. */
  forest: ForestAllRound;
  /** There is no wall any more, so nobody can look out of a hole in it. */
  shutHoles(): void;
  audio: GameAudio;
  gfx: Pick<Stage["gfx"], "fadeTo" | "reducedMotion">;
}
interface Toppling extends RoomThing {
  rest: { position: THREE.Vector3; quaternion: THREE.Quaternion };
  /** On the wall it goes with the wall. */
  isOnWall: boolean;
}
const about = (pivot: THREE.Vector3, axis: "x" | "z", angle: number) => new THREE.Matrix4().makeTranslation(pivot).multiply(axis === "x" ? new THREE.Matrix4().makeRotationX(angle) : new THREE.Matrix4().makeRotationZ(angle)).multiply(new THREE.Matrix4().makeTranslation(pivot.clone().negate()));

/** The tin comes out, and nothing happens. Then everything that was standing on it goes over, one thing after the other, as far as anybody can see. */
export class TinFall implements RoomFall {
  private readonly parts: TinParts;
  private readonly behind: BehindTheWall;
  private readonly hand: PosedModel<GiantPoses["leftHandInRoom"]>;
  private things: readonly Toppling[] = [];
  private catching: readonly Move<"leftHandInRoom">[] = [];
  /** Where the radio stood, how it was turned, and where the duck was. */
  private rest = { gm9: new THREE.Vector3(), turn: 0, tin: new THREE.Vector3(), duck: new THREE.Vector3(), light: 0 };
  private age = -1;

  static async load(parts: TinParts): Promise<TinFall> {
    const [behind, hand] = await Promise.all([BehindTheWall.load(), THE_GIANT.leftHandInRoom()]);
    return new TinFall(parts, behind, hand);
  }
  private constructor(parts: TinParts, behind: BehindTheWall, hand: PosedModel<GiantPoses["leftHandInRoom"]>) {
    [this.parts, this.behind, this.hand] = [parts, behind, hand];
    hand.object.visible = false;
    parts.scene.add(behind.group, hand.object, parts.forest.object);
  }
  start(): void {
    this.age = 0;
    const { scene, gm9, tin, duck, shell, lining, lamp, audio } = this.parts;
    this.rest = { gm9: gm9.position.clone(), turn: gm9.rotation.y, tin: tin.position.clone(), duck: duck.position.clone(), light: scene.environmentIntensity };
    this.things = thingsIn(scene, [shell, lining, lamp, gm9, tin, duck, this.behind.group, this.hand.object]).flatMap((thing): Toppling[] => {
      const { box, object } = thing;
      const isOnWall = box.min.z < BACK + 0.1 && box.min.y > DESK + 0.05 && Math.abs(thing.middle.x) < 2.5;
      // Also the leaf of the desk, which hangs on its edge.
      const stoodOnDesk = box.min.y > DESK - 0.2 && box.max.z < 0 && box.max.y - box.min.y > 0.25 && Math.abs(thing.middle.x) < 1.25;
      return isOnWall || stoodOnDesk ? [{ ...thing, isOnWall, rest: { position: object.position.clone(), quaternion: object.quaternion.clone() } }] : [];
    });
    const at = (when: number, seat: readonly [number, number, number], ease: Move<"leftHandInRoom">["ease"]): Move<"leftHandInRoom"> => ({ at: when, ease, pose: "pushes", to: having(SEAT, { x: seat[0], y: seat[1], z: -seat[2] }, HELD) });
    // It is too late for all of it. But not for the duck.
    this.catching = [at(TIN.down, [1.3, -0.6, -0.3], "drift"), at(TIN.reaches, CAUGHT, "drift"), at(TIN.takes, CAUGHT, "drift"), at(TIN.shows, SAVED, "drift")];
    // That was the tin, and that is all there is to hear for a while.
    audio.pop(0.8, 0.5);
  }
  /** Both the tin and the railway have to be sharp, for one is the reason for the other. Then there is only the duck. */
  get look(): Look {
    return this.momentAt(this.age) < TIN.takes ? { as: "room", on: this, distance: 3 } : { as: "lit", on: this.hand, distance: 1.3 };
  }
  private momentAt(age: number): number {
    if (!this.parts.gfx.reducedMotion) return age;
    return age < TIN_STILL.dark ? Math.min(age, TIN_STILL.first) : TIN_STILL.last;
  }
  update(dt: number): boolean {
    if (this.age < 0) return false;
    const before = this.age;
    this.age += dt;
    this.happen(before);
    const now = this.momentAt(this.age);
    const { rest, parts: { scene, gm9, tin, duck, backWall, lining, lamp, forest, shutHoles, gfx } } = this;

    const out = smoothstep(0, TIN_STANDS.seconds, now);
    tin.position.lerpVectors(rest.tin, TIN_STANDS.at, out);
    tin.position.y += Math.sin(out * Math.PI) * 0.1;
    tin.rotation.y = lerp(0.42, 0.05, out);

    // He stands on the air where it was, and only then looks down.
    const drop = clamp((now - TIN.drops) / 0.14, 0, 1);
    const over = clamp((now - TIN.tips + 0.06) / 0.2, 0, 1) ** 1.8;
    gm9.position.copy(rest.gm9);
    gm9.position.y = lerp(rest.gm9.y, DESK, drop * drop);
    gm9.rotation.set(0, rest.turn, 0);
    this.tip(gm9, new THREE.Vector3(rest.gm9.x + 0.1, DESK, rest.gm9.z), over * 1.25);

    const falls = clamp((now - TIN.wall) / (TIN.down - TIN.wall), 0, 1) ** 2.4;
    const wall = about(new THREE.Vector3(0, 0, BACK), "x", -falls * (Math.PI / 2 - 0.015));
    backWall.matrixAutoUpdate = false;
    backWall.matrix.copy(wall);
    lining.visible = falls === 0;

    const isOpen = falls > 0;
    if (isOpen && !this.behind.group.visible) shutHoles();
    this.behind.group.visible = forest.object.visible = isOpen;
    this.behind.show(now - TIN.gates);
    if (isOpen) forest.placeAt(0, 0);
    const day = smoothstep(TIN.wall, TIN.wall + 0.15, now);
    scene.environmentIntensity = lerp(rest.light, forest.lightOnThings(0), day);
    if (!gfx.reducedMotion) lamp.rotation.z = Math.sin((now - TIN.tips) * 4) * 0.3 * smoothstep(TIN.tips, TIN.wall, now);

    const caught = movedBy(this.catching, now, "open");
    this.hand.object.visible = caught !== null;
    if (caught) {
      const { place: { x, y, z, tilt, turn, lean }, from, to, share } = caught;
      this.hand.object.position.set(x, y, -z);
      this.hand.object.rotation.set(tilt, turn, lean, "YZX");
      this.hand.blend(from, to, share);
      const falls = clamp((now - TIN.takes + DUCK_FALLS) / DUCK_FALLS, 0, 1);
      if (falls > 0) duck.position.copy(rest.duck).lerp(new THREE.Vector3(...SEAT).applyEuler(this.hand.object.rotation).add(this.hand.object.position), falls).y += 0.12 * Math.sin(falls * Math.PI);
    }
    return this.age > TIN.over;
  }
  /** After whatever puts itself back to its place in every frame, as the wooden machine does. */
  keepGone(): void {
    if (this.age < 0) return;
    const now = this.momentAt(this.age);
    for (const thing of this.things) this.topple(thing, now, this.parts.backWall.matrix);
  }
  /** Over the edge that it stands on to the right. */
  private tip(object: THREE.Object3D, edge: THREE.Vector3, angle: number): void {
    object.updateMatrix();
    about(edge, "z", -angle).multiply(object.matrix).decompose(object.position, object.quaternion, scale);
  }
  private topple({ object, rest, box, middle, isOnWall }: Toppling, now: number, wall: THREE.Matrix4): void {
    object.position.copy(rest.position);
    object.quaternion.copy(rest.quaternion);
    if (isOnWall) {
      object.updateMatrix();
      return void wall.clone().multiply(object.matrix).decompose(object.position, object.quaternion, scale);
    }
    const begins = TIN.tips + (clamp(middle.x - TOPPLES.from, 0, TOPPLES.metres) / TOPPLES.metres) * TOPPLES.seconds;
    const share = clamp((now - begins) / TOPPLES.each, 0, 1) ** 2;
    this.tip(object, new THREE.Vector3(box.max.x, box.min.y, middle.z), share * 1.42);
    object.position.x += share * 0.06;
    const follows = clamp((now - FOLLOWS.from) / (FOLLOWS.until - FOLLOWS.from), 0, 1);
    if (follows === 0) return;
    object.updateMatrix();
    about(new THREE.Vector3(middle.x, box.min.y, middle.z), "x", -follows * FOLLOWS.tilt).multiply(object.matrix).decompose(object.position, object.quaternion, scale);
    object.position.z -= FOLLOWS.back * follows;
    object.position.y -= FOLLOWS.down * follows ** 2;
  }
  private happen(before: number): void {
    const { age, parts: { audio, gfx } } = this;
    const isAt = (when: number) => before < when && age >= when;
    if (isAt(TIN.drops + 0.12)) audio.tock(-2, 1);
    if (isAt(1)) audio.clunk(0.8);
    if (isAt(1.12)) audio.rattle(6, 0.5, "wood");
    if (isAt(TIN.wall)) audio.creak(0.5);
    if (isAt(TIN.down)) audio.stomp(0.8, 0.9);
    if (isAt(TIN.down + 0.05)) audio.rattle(26, 0.9, "wood");
    if (isAt(TIN.takes)) audio.squeak(1.2, 0.8);
    if (!gfx.reducedMotion) return;
    const { dark, fade } = TIN_STILL;
    if (isAt(dark - fade)) void gfx.fadeTo(0, fade);
    if (isAt(dark)) void gfx.fadeTo(1, fade);
  }
  /** The radio still wants to stand where he always does. */
  dispose(): void {
    this.hand.dispose();
    this.behind.dispose();
    this.parts.forest.dispose();
  }
}
const scale = new THREE.Vector3();

/** Where the eyes are, in metres from the floor. */
const EYES_UP = 1.5;
/** The paper is before all that is in the room, and behind whoever draws on it: it is laid over everything there is, this many times as far from the eyes as where the room ends, and further once there is no room. `drawn` is after the leaves that hang in at the window. */
const PAPER_IS = { overRoom: 1.8, alone: 3.6, drawn: 10 } as const;
/** Clean paper: it shines a little by itself, or it would be grey against the light. Shadows are still seen on it. */
const PAPER = "#fff6df";
/** Seconds until nothing is left of the room, at any edge. */
const ALL_GONE = 3.85;
/** Metres that each strip is off the one below it, so that none shines through. */
const STRIP = { above: 0.0015, steps: 40 };
const CRUMBS = { each: 0.05, seconds: 1.5 };
/** What nobody rubs out, in metres on the paper, and in units of the drawing. */
const DUCK = { wide: 0.6, high: 0.44, y: 0.97, unit: 540 };

function clean(): THREE.MeshStandardMaterial {
  const material = new THREE.MeshStandardMaterial({ color: PAPER, emissive: PAPER, emissiveIntensity: 0.8, roughness: 1, envMapIntensity: 0.3, depthFunc: THREE.AlwaysDepth });
  litByHalls(material);
  return material;
}
/** Somebody has drawn it with their best yellow, and pressed hard. */
function drawnDuck(): THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial> {
  const { wide, high, unit } = DUCK;
  const sheet = new Sheet({ width: wide * unit, height: high * unit, seed: "nobody rubs out the duck", paper: PAPER });
  drawDuck(sheet, wide * unit * 0.53, high * unit * 0.56, 96);
  const material = clean();
  material.color.set("#fff");
  material.emissive.set("#fff");
  material.map = material.emissiveMap = canvasTexture(sheet.canvas());
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(wide, high), material);
  mesh.receiveShadow = true;
  return mesh;
}
/** Clean paper, as far as the rubber has come. */
class Strip {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
  private readonly stroke: Stroke;

  constructor(stroke: Stroke, material: THREE.MeshStandardMaterial, seed: number) {
    this.stroke = stroke;
    // Its edges are not quite straight, for whoever rubs isn't, and it begins round.
    const wobble = (i: number, side: number) => 0.012 * Math.sin(i * 0.9 + seed * 3 + side) + 0.008 * Math.sin(i * 2.3 + side * 2);
    const way = Math.sign(stroke.to - stroke.from);
    const points: number[] = [];
    for (let i = 0; i <= STRIP.steps; i++) {
      const along = i / STRIP.steps;
      const half = stroke.half * Math.sqrt(clamp(along * 7, 0.02, 1));
      for (const side of [-1, 1]) points.push(way * along * this.long, side * (half + wobble(i, side)), 0);
    }
    const index = Array.from({ length: STRIP.steps }, (_, i) => (way > 0 ? [0, 2, 1, 1, 2, 3] : [0, 1, 2, 1, 3, 2]).map((k) => k + i * 2)).flat();
    const shape = new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(points, 3)).setIndex(index);
    shape.setAttribute("uv", new THREE.Float32BufferAttribute(new Float32Array((points.length / 3) * 2), 2)).computeVertexNormals();
    this.mesh = new THREE.Mesh(shape, material);
    this.mesh.receiveShadow = true;
    this.mesh.visible = false;
  }
  private get long(): number {
    return Math.abs(this.stroke.to - this.stroke.from) + this.stroke.half * 0.6;
  }
  /** As one end of it is under the rubber, it is only ever pulled longer. */
  show(share: number): void {
    this.mesh.visible = share > 0;
    this.mesh.scale.x = Math.max(0.001, share);
  }
}
type Stroke = (typeof STROKES)["wide"][number];

/** A giant pink rubber takes the whole room, and leaves clean paper. Then it takes a thumb. */
export class RubberFall implements RoomFall {
  private readonly parts: Parameters<typeof RubberFall.load>[0];
  private readonly smash: Smash;
  private readonly strokes: readonly Stroke[];
  private readonly strips: readonly Strip[];
  private readonly duck: THREE.Mesh;
  private readonly all: THREE.Mesh;
  /** All that is flat, with its origin in the eyes. */
  private readonly paper = new THREE.Group();
  private readonly crumbs: { object: THREE.Object3D; leaves: number; from: THREE.Vector3; aside: number }[];
  /** What was there, and when the rubber gets to it. */
  private things: readonly { thing: THREE.Object3D; goes: number }[] = [];
  private wasLit = 0;
  private age = -1;

  /** `eyesAt` is where the eyes are, along the room. */
  static async load(parts: { scene: THREE.Scene; audio: GameAudio; gfx: Stage["gfx"]; eyesAt: number; isUpright: boolean; hasSeenIt: boolean }): Promise<RubberFall> {
    const { scene, audio, gfx, isUpright } = parts;
    const [smash, crumb] = await Promise.all([Smash.load(isUpright ? RUBBER_UPRIGHT : SMASHES.rubber!, { scene, audio, gfx, railway: null }), new Workbench("crumb").add("felt", put(board(0.05, 0.02, 0.022, 0.006), 0, 0, 0), "#f0558a").glue()]);
    return new RubberFall(parts, smash, crumb);
  }
  private constructor(parts: RubberFall["parts"], smash: Smash, crumb: THREE.Group) {
    [this.parts, this.smash] = [parts, smash];
    this.strokes = STROKES[parts.isUpright ? "tall" : "wide"];
    const { scene } = parts;
    const [paper, at] = [clean(), this.middle - PAPER_AT];
    this.strips = this.strokes.map((stroke, i) => new Strip(stroke, paper, i));
    for (const [i, { mesh }] of this.strips.entries()) mesh.position.set(this.strokes[i]!.from - Math.sign(this.strokes[i]!.to - this.strokes[i]!.from) * this.strokes[i]!.half * 0.3, this.strokes[i]!.y, at - 0.012 + i * STRIP.above);
    this.all = new THREE.Mesh(new THREE.PlaneGeometry(26, 18), paper);
    this.all.position.set(0, 1.4, at - 0.016);
    this.all.receiveShadow = true;
    this.duck = drawnDuck();
    this.duck.position.set(0.3, DUCK.y, at - 0.001);
    // Or its tail would be off the edge.
    if (parts.isUpright) {
      this.duck.scale.setScalar(0.62);
      this.duck.position.x = 0.235;
    }
    this.all.visible = this.duck.visible = false;
    // They come off all along every stroke, and off the thumb.
    const falls = [...this.strokes.map(({ y, from, to, starts, ends }) => ({ y, from, to, starts, ends })), { y: 1.4, from: -0.3, to: 0, starts: SLIP.rubs - 0.2, ends: SLIP.rubs + 0.4 }];
    this.crumbs = falls.flatMap(({ y, from, to, starts, ends }) => Array.from({ length: Math.round((ends - starts) / CRUMBS.each) }, (_, i) => {
      const share = (i * CRUMBS.each) / (ends - starts);
      const object = crumb.clone();
      object.scale.setScalar(0.8 + (i % 4) * 0.25);
      object.visible = false;
      // As the rubber goes: slowly at both ends.
      return { object, leaves: lerp(starts, ends, share), from: new THREE.Vector3(lerp(from, to, share * share * (3 - 2 * share)), y - 0.18 + (i % 3) * 0.1, at + 0.09), aside: Math.sin(i * 2.4) };
    }));
    this.paper.position.set(0, EYES_UP, parts.eyesAt);
    const flat = [this.all, ...this.strips.map(({ mesh }) => mesh), this.duck];
    // It covers whatever was there before it, also what is nearer. So each has its turn.
    for (const [i, mesh] of flat.entries()) {
      mesh.position.sub(this.paper.position);
      mesh.renderOrder = PAPER_IS.drawn + i / 100;
    }
    this.paper.add(...flat);
    for (const object of [...smash.objects, ...this.crumbs.map((crumb) => crumb.object)]) object.traverse((node) => void (node.renderOrder = PAPER_IS.drawn + 1));
    scene.add(...this.own);
  }
  /** The paper, as soon as there is nothing behind it. */
  get look(): Look {
    return this.age < ALL_GONE ? { as: "room", on: this.things, distance: 1.8 } : { as: "held", on: this, distance: 1.5 * STEPS_BACK };
  }
  private get middle(): number {
    return this.parts.eyesAt - EYE.z;
  }
  private get own(): readonly THREE.Object3D[] {
    return [this.paper, ...this.crumbs.map(({ object }) => object)];
  }
  start(): void {
    this.age = 0;
    const { scene } = this.parts;
    this.wasLit = scene.environmentIntensity;
    // Light has to stay, or nobody would see the paper.
    const stays = new Set<THREE.Object3D>([...this.own, ...this.smash.objects]);
    this.things = scene.children.filter((thing) => !stays.has(thing) && !(thing instanceof THREE.Light) && !(thing instanceof THREE.Camera)).map((thing) => ({ thing, goes: this.reaches(thing) }));
  }
  /** When the last of it is under clean paper. Whatever is larger than a stroke, or can't be seen now, goes with the last one. */
  private reaches(thing: THREE.Object3D): number {
    const box = new THREE.Box3().setFromObject(thing);
    if (!thing.visible || box.isEmpty() || box.getSize(new THREE.Vector3()).length() > 1.2) return ALL_GONE;
    const eye = new THREE.Vector3(0, EYES_UP, this.parts.eyesAt);
    const seen = box.getCenter(new THREE.Vector3()).sub(eye);
    if (seen.z > -0.1) return ALL_GONE;
    const onPaper = (eye.z - this.middle + PAPER_AT) / -seen.z;
    const y = eye.y + seen.y * onPaper;
    const stroke = this.strokes.find((stroke) => stroke.y - stroke.half < y - 0.1);
    if (!stroke) return ALL_GONE;
    // As soon as the rubber is past its far side: glass is drawn after the paper, and would still be seen on it.
    const { from, to, starts, ends } = stroke;
    const farSide = (to > from ? box.max.x : box.min.x) * onPaper;
    const passed = clamp((farSide - from) / (to - from), 0, 1);
    return lerp(starts, ends, 0.5 - Math.sin(Math.asin(1 - 2 * passed) / 3));
  }
  update(dt: number): boolean {
    if (this.age < 0) return false;
    const { smash, strokes, strips, parts: { scene, hasSeenIt } } = this;
    this.age += dt * (hasSeenIt && this.age < SMASHES.rubber!.beginsAgain ? HURRIES : 1);
    smash.update(this.age, this.middle);
    const now = smash.momentAt(this.age);
    for (const [i, { starts, ends }] of strokes.entries()) {
      const share = clamp((now - starts) / (ends - starts), 0, 1);
      strips[i]!.show(share * share * (3 - 2 * share));
    }
    const passed = strokes.find(({ y, half }) => y - half < DUCK.y)!;
    this.duck.visible = now > lerp(passed.starts, passed.ends, 0.45);
    this.all.visible = now >= ALL_GONE;
    if (this.all.visible) scene.background = new THREE.Color(PAPER);
    this.paper.scale.setScalar(this.all.visible ? PAPER_IS.alone : PAPER_IS.overRoom);
    for (const { object, leaves, from, aside } of this.crumbs) {
      const since = now - leaves;
      object.visible = since > 0 && since < CRUMBS.seconds;
      object.position.set(from.x + aside * 0.25 * since, from.y + 0.35 * since - 2.6 * since * since, from.z + 0.12 * since);
      object.rotation.set(aside * 3 + since * 4, aside * 5, since * 3 * aside);
    }
    // The lamps have gone, and a white sheet is as bright as day.
    scene.environmentIntensity = lerp(this.wasLit, 0.42, smoothstep(strokes[0]!.starts, ALL_GONE, now));
    return smash.isOver;
  }
  keepGone(): void {
    if (this.age < 0) return;
    const now = this.smash.momentAt(this.age);
    for (const { thing, goes } of this.things) if (now >= goes) thing.visible = false;
  }
  dispose(): void {
    this.smash.dispose();
    for (const object of this.own) {
      object.removeFromParent();
      scrapWithPictures(object);
    }
  }
}
