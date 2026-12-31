import * as THREE from "three";
import { Hand, INK, type Point } from "../desktop/hand.ts";
import type { GameAudio } from "../engine/audio.ts";
import { clamp, lerp, smoothstep } from "../engine/math.ts";
import { canvasTexture } from "../engine/text.ts";
import { litByHalls } from "../world/hall-light.ts";
import { BACK, CEILING } from "./floor-plan.ts";

/** What is remembered: something horned was on the wall, once. What it was hangs over the room from then on. */
export const SHADOW_SEEN = "shadow";

/** Centimetres from the bottom of its middle, cut out with scissors that were too large: a body with its tail to the left, a head with a beak, and a crown of three points. */
const CUT: readonly Point[] = [[-4, 4.9], [-3.5, 2.4], [-2.3, 0.7], [-0.6, 0], [1.4, 0.1], [2.8, 1.2], [3.2, 2.9], [2.5, 4.2], [2.7, 4.9], [4, 5.1], [3.9, 5.8], [2.7, 6.3], [2.45, 7], [3, 9.5], [1.65, 7.7], [1, 10], [0.35, 7.7], [-1, 9.4], [-0.45, 6.9], [-0.7, 5.7], [-0.4, 4.5], [-1.6, 3.7], [-2.7, 3.9]];
/** Of those, the three points of the crown and what is between them. */
export const CROWN = { points: [13, 15, 17], between: [14, 16] } as const;
const THICK = 0.003;
const TALL = 0.1;
/** Where the thread is tied, over its middle. */
const TIED_AT: Point = [1, 10];
const DOTS = 32;

/** Seconds since the lamp was taken: it slips down, hangs there with its side to the light, and turns until anybody can see what it is. Then somebody winds it up again. */
export const COURSE = { slips: 0.5, turns: 1.6, faces: 2.8, squeaks: 3, up: 3.4, over: 4.6 } as const;
/** Radians that it is turned away at first, and that it goes too far. */
const ASIDE = THREE.MathUtils.degToRad(65);
const TOO_FAR = THREE.MathUtils.degToRad(8);
/** For whoever wants no motion: it is there, it is somebody else after a blink, and then it is where it stays. */
const BLINK = 0.4;
/** Where it slips down to, and as high as it stays afterwards, beside the lamp over the room, and before no part of it: whoever looks up has it in the picture. */
const HANGS = { x: 0.36, low: 1.438, z: 0.54, high: 1.83 };
/** Metres over that, from where it slips down. */
const SLIPS = 0.25;
/**
 * For as long as it is before the lamp, this is where the head is turned, and what the light in the hand can't be led away from:
 * the middle of the thing on the wall. `strays` are the radians that it can be, all the same, and `wide` is that light's own angle.
 */
export const SHADOW = { at: new THREE.Vector3(1.0, 2, BACK), yaw: -0.49, pitch: 0.03, strays: 0.07, wide: 0.32, lets: 0.4 } as const;
/** How much of its colour is left so near before the lamp, which would only make it white. */
const BEFORE_LAMP = 0.045;

interface Stance {
  /** 0 before the lamp, 1 where it stays. */
  up: number;
  turn: number;
  /** 0 to 1, for a blink. */
  shown: number;
}
/** Where it is at that moment. Pure, so that all of it can be looked at without a room. */
export function stanceAt(second: number, isStill: boolean): Stance {
  const { slips, turns, faces, up, over } = COURSE;
  if (isStill) {
    const blink = (at: number) => 1 - Math.abs(clamp((second - at) / BLINK, 0, 1) - 0.5) * 2;
    return { up: Number(second >= up + BLINK / 2), turn: second < turns + BLINK / 2 ? ASIDE : 0, shown: 1 - Math.max(blink(turns), blink(up)) };
  }
  const share = clamp((second - turns) / (faces - turns), 0, 1);
  // Three quarters of the time to get there and a little too far, and the rest to come back.
  const turn = share < 0.75 ? lerp(ASIDE, -TOO_FAR, smoothstep(0, 0.75, share)) : lerp(-TOO_FAR, 0, smoothstep(0.75, 1, share));
  return { up: second < up ? (SLIPS / (HANGS.high - HANGS.low)) * (1 - smoothstep(0, slips, second)) : smoothstep(up, over, second), turn, shown: 1 };
}

const shapeOfDuck = () => new THREE.Shape(CUT.map(([x, y]) => new THREE.Vector2(x / 100, y / 100 - TALL / 2)));
function drawn(): THREE.Texture {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 11 * DOTS;
  const context = canvas.getContext("2d")!;
  // In tenths of a millimetre, the way it was drawn before it was cut.
  context.scale(DOTS / 10, DOTS / 10);
  const hand = new Hand(context, 7);
  const on = ([x, y]: Point): Point => [55 + x * 10, 105 - y * 10];
  context.fillStyle = "#f4c542";
  context.fillRect(0, 0, 110, 110);
  hand.fill([[0, 0], [110, 0], [110, 110], [0, 110]], "#f4c542", { step: 4 });
  hand.fill([[2.4, 4.6], [4.4, 4.6], [4.4, 6.5], [2.4, 6.5]].map(([x, y]) => on([x!, y!])), INK.orange, { step: 2 }).line([on([2.5, 4.7]), on([2.6, 6.4])], INK.ink, 1.4);
  hand.fill([[-1.4, 6.8], [3.2, 6.9], [3.4, 10.4], [-1.6, 10.4]].map(([x, y]) => on([x!, y!])), INK.paper, { step: 3 }).line([on([-0.6, 6.85]), on([2.6, 6.95])], INK.ink, 1.6);
  for (const [x, color] of [[-0.3, INK.red], [1, INK.teal], [2.3, INK.red]] as const) hand.fill(Array.from({ length: 9 }, (_, i) => on([x + Math.cos(i * 0.785) * 0.28, 7.6 + Math.sin(i * 0.785) * 0.28])), color, { step: 1 });
  hand.line([on([-2.5, 2.9]), on([-1.5, 1.7]), on([0.2, 1.6]), on([1.2, 2.9])], INK.ink, 1.8);
  hand.fill(Array.from({ length: 11 }, (_, i) => on([1.7 + Math.cos(i * 0.6283) * 0.33, 5.9 + Math.sin(i * 0.6283) * 0.36])), INK.ink, { step: 1 });
  hand.line([...CUT, CUT[0]!].map(on), INK.ink, 1.9);
  return canvasTexture(canvas);
}

/** A duck out of cardboard, with a paper crown, on a thread from the ceiling. In the light of a lamp that is very near it, it is something else for a moment. */
export class PaperDuck {
  readonly group = new THREE.Group();
  /** What can be touched. */
  readonly card: THREE.Mesh<THREE.ExtrudeGeometry, THREE.MeshStandardMaterial>;
  private readonly thread: THREE.Mesh;
  private readonly audio: Pick<GameAudio, "creak" | "squeak">;
  private readonly isStill: () => boolean;
  private faces = { lamp: 0, eye: 0 };
  private since = Infinity;
  /** Seconds since it was touched. */
  private swings: number | null = null;

  /** It hangs over there, looking at whoever stands at `eye`, until somebody shines at it. */
  constructor(audio: PaperDuck["audio"], isStill: () => boolean, eye: THREE.Vector3) {
    [this.audio, this.isStill] = [audio, isStill];
    const geometry = new THREE.ExtrudeGeometry(shapeOfDuck(), { depth: THICK, bevelEnabled: false }).translate(0, 0, -THICK / 2);
    const [position, uv] = [geometry.getAttribute("position"), geometry.getAttribute("uv")];
    for (let i = 0; i < position.count; i++) uv.setXY(i, 0.5 + position.getX(i) / 0.11, (position.getY(i) + TALL / 2 + 0.005) / 0.11);
    const material = new THREE.MeshStandardMaterial({ map: drawn(), roughness: 0.95 });
    litByHalls(material);
    this.card = new THREE.Mesh(geometry, material);
    const string = new THREE.MeshStandardMaterial({ color: "#d9cfb4", roughness: 1 });
    litByHalls(string);
    this.thread = new THREE.Mesh(new THREE.CylinderGeometry(0.0009, 0.0009, 1, 5).translate(0, 0.5, 0), string);
    this.thread.position.set(TIED_AT[0] / 100, TIED_AT[1] / 100 - TALL / 2, 0);
    for (const mesh of [this.card, this.thread]) mesh.castShadow = mesh.receiveShadow = true;
    this.card.name = "paper duck";
    this.group.add(this.card, this.thread);
    this.group.position.set(HANGS.x, HANGS.high, HANGS.z);
    this.faces.eye = this.faces.lamp = this.towards(eye);
    this.pose();
  }
  private towards({ x, z }: THREE.Vector3): number {
    return Math.atan2(x - HANGS.x, z - HANGS.z);
  }
  /** It slips down before a lamp that is over there. */
  play(lamp: THREE.Vector3): void {
    this.group.visible = true;
    this.faces.lamp = this.towards(lamp);
    this.since = 0;
    this.audio.creak(0.5, 0.35);
    this.pose();
  }
  /** Until it is on its way up. */
  get isBeforeLamp(): boolean {
    return this.since < COURSE.up;
  }
  /** Until it hangs where it stays. */
  get isBusy(): boolean {
    return this.since < COURSE.over;
  }
  squeak(): void {
    this.audio.squeak(0.9, 0.6);
    this.swings = 0;
  }
  update(dt: number): void {
    const before = this.since;
    this.since += dt;
    if (this.swings !== null) this.swings += dt;
    if (before < COURSE.squeaks && this.since >= COURSE.squeaks) this.audio.squeak(0.9, 0.5);
    this.pose();
  }
  private pose(): void {
    const { card, thread, group } = this;
    const { up, turn, shown } = stanceAt(this.since, this.isStill());
    const isHanging = this.since > COURSE.over;
    group.position.y = isHanging ? HANGS.high : lerp(HANGS.low, HANGS.high, up);
    const swing = this.isStill() || this.swings === null ? 0 : 0.35 * Math.sin(this.swings * 7) * Math.exp(-this.swings * 1.6);
    // On its way down it has not turned to anybody yet.
    group.rotation.y = lerp(this.faces.lamp, this.faces.eye, isHanging ? 1 : this.isBeforeLamp ? 0 : up) + turn + (isHanging ? swing : 0);
    thread.scale.y = CEILING + 0.02 - group.position.y - thread.position.y;
    const { material } = card;
    material.color.setScalar(isHanging ? 1 : this.isBeforeLamp ? BEFORE_LAMP : lerp(BEFORE_LAMP, 1, up ** 2));
    // A shadow can't fade. It is gone in the middle of the blink, when nobody sees what it is of.
    if (material.transparent !== shown < 1) [material.transparent, material.needsUpdate] = [shown < 1, true];
    material.opacity = shown;
    card.castShadow = thread.castShadow = shown > 0.5;
  }
  dispose(): void {
    this.card.material.map!.dispose();
  }
}
