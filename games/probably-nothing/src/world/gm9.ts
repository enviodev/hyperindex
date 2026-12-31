import * as THREE from "three";
import { approach, clamp } from "../engine/math.ts";
import { Spring } from "../engine/spring.ts";
import { isStill } from "../settings.ts";
import { board, PAINT, plain, put, turned, Workbench } from "./workshop.ts";

/** What he does, besides looking somewhere for a moment. */
export type Move = "listens" | "explains" | "deadpan" | "covers" | "shrugs" | "sleeps" | "claps" | "balances" | "looksUp";
/** Where something is for whoever drives: -1 left to 1 right, and how much it is more ahead than beside. */
export interface Glance {
  side: number;
  up: number;
}
export interface Posing {
  move: Move;
  /** Eyes and the upper block go there. The rest of him doesn't. */
  glance: Glance | null;
  /** What he shows with his hand. */
  shows: Glance | null;
  /** Something is frightening, and he has come nearer. */
  isCloser: boolean;
  isSpeaking: boolean;
}

/** One number for each thing that moves: radians, metres, and from 0 to 1 for the lids. x is to the player's right, y up, and z to whoever drives. */
export interface Pose {
  turn: number;
  back: number;
  tip: number;
  eyesX: number;
  eyesY: number;
  lids: number;
  aerial: number;
  leftX: number;
  leftY: number;
  leftZ: number;
  leftTurn: number;
  rightX: number;
  rightY: number;
  rightZ: number;
  rightTurn: number;
  /** 0 for a hand that can point, 1 for one that is laid flat on something. */
  flat: number;
  lean: number;
  nearer: number;
}
const HANDS_DOWN = { leftX: -0.135, leftY: 0.06, leftZ: 0.03, leftTurn: Math.PI, rightX: 0.135, rightY: 0.06, rightZ: 0.03, rightTurn: Math.PI };
const LISTENS: Pose = { turn: 0, back: 0, tip: 0, eyesX: 0, eyesY: 0, lids: 0, aerial: -0.1, ...HANDS_DOWN, flat: 0, lean: 0, nearer: 0 };
const both = (x: number, y: number, z: number, turn: number) => ({ leftX: -x, leftY: y, leftZ: z, leftTurn: turn, rightX: x, rightY: y, rightZ: z, rightTurn: -turn });
const POSES: Record<Move, Partial<Pose>> = {
  listens: {},
  explains: {},
  deadpan: { eyesY: -0.1, lids: 0.5, aerial: 0 },
  covers: { ...both(0.0525, 0.2355, 0.118, -0.06), flat: 1, back: 0.05, aerial: 0.7 },
  shrugs: { ...both(0.195, 0.215, 0.05, 1.3), tip: 0.2, eyesY: 0.7 },
  sleeps: { tip: -0.22, back: 0.16, lids: 1, aerial: 1.2 },
  claps: { ...both(0.022, 0.15, 0.13, 0.2), eyesY: 0.4 },
  balances: { ...both(0.23, 0.17, 0, 1.5), eyesY: -0.8 },
  looksUp: { back: -0.19, eyesY: 1 },
};
/** How far the upper block turns to a side: enough to be seen, and never all the way to the thing. */
const MOST_TURN = 0.42;
const OPEN_HAND = { x: 0.225, y: 0.21, z: 0.06, turn: 0.9 };
/** How fast each gets there. The eyes are first. */
const RATES: Partial<Record<keyof Pose, number>> = { eyesX: 26, eyesY: 26, lids: 22, turn: 9, back: 9, tip: 9, aerial: 5, lean: 3, nearer: 3 };
const HAND_RATE = 12;
/** Metres. The eyes and what is before them are counted from the neck, the rest from his feet. */
const NECK = 0.187;
const EYE = { x: 0.052, y: 0.047, z: 0.0875, travels: 0.018, radius: 0.0395 };
const SHOULDER = { x: 0.112, y: 0.14 };
const AERIAL = { x: 0.075, y: 0.091, z: -0.02 };
const REEL = 0.18;
/** He stands turned to whoever drives, and stays so. */
const FACES = -0.3;
const CLAPS_A_SECOND = 2.5;
const HAND_JOINTS = ["leftX", "leftY", "leftZ", "leftTurn", "rightX", "rightY", "rightZ", "rightTurn"] as const;
const LID = "#c96325";
/** Moves in which he has no eyes and no hands for a toy. */
const TOO_BUSY: readonly Move[] = ["covers", "balances", "looksUp"];
/** Radians that his pupils look to a side, or up, when they have gone as far as they can. */
export const EYES_REACH = 0.6;
/** How far his neck gives way when he looks up or down at something, of the angle to it, and at most. */
const NODS = { share: 0.5, up: 0.19, down: 0.25 };
/** Radians that his head goes when something hits it, and his aerial. */
const KNOCKED = { head: 0.2, aerial: 0.5, blinks: 0.2 };
/** From his feet, before he is made smaller: the middle of what a toy bounces off, and how large it is. The one round his neck, and the one that he speaks out of. */
const HIT = [{ y: REEL + NECK, radius: 0.13 }, { y: REEL + 0.09, radius: 0.12 }] as const;
/** From his neck to the top of his head. */
export const HEAD_TOP = 0.096;

const ball = (radius: number) => plain(new THREE.SphereGeometry(radius, 20, 14));
const glued = async (id: string, add: (bench: Workbench) => void): Promise<THREE.Group> => {
  const bench = new Workbench(id);
  add(bench);
  return bench.glue();
};
/** An arm from the origin up, which hangs through to +x. It is made longer and shorter, and not bent again. */
const ARM = { length: 0.1, radius: 0.0115, slack: 0.045 };
const bentArm = () => plain(new THREE.TubeGeometry(new THREE.QuadraticBezierCurve3(new THREE.Vector3(), new THREE.Vector3(ARM.slack, ARM.length / 2, 0), new THREE.Vector3(0, ARM.length, 0)), 12, ARM.radius, 9));

async function makeParts(hasReel: boolean) {
  const lid = (from: number, along: number) => new THREE.CylinderGeometry(EYE.radius, EYE.radius, 0.006, 28, 1, false, from, along).rotateX(Math.PI / 2);
  const eyes = (geometry: () => THREE.BufferGeometry) => (bench: Workbench) => {
    for (const side of [-1, 1]) bench.add("paint", put(plain(geometry()), side * EYE.x, EYE.y, EYE.z + 0.0045), LID);
  };
  const parts = {
    reel: hasReel
      ? glued("reel", (bench) => {
          for (const y of [0.015, REEL - 0.015]) bench.add("paint", put(turned(0.085, 0.085, 0.03, 30, 0.008), 0, y, 0), PAINT.cream);
          bench.add("knit", put(plain(new THREE.CylinderGeometry(0.06, 0.06, 0.13, 28), 0.4), 0, REEL / 2, 0), PAINT.teal);
        })
      : null,
    lower: glued("gm9 below", (bench) => {
      for (const side of [-1, 1]) {
        bench.add("paint", put(board(0.07, 0.035, 0.1, 0.016), side * 0.05, 0.018, 0.012), PAINT.navy).add("paint", put(turned(0.017, 0.017, 0.03, 12), side * 0.05, 0.045, 0), PAINT.cream);
        bench.add("paint", put(ball(0.02), side * SHOULDER.x, SHOULDER.y, 0), PAINT.cream);
      }
      bench.add("paint", put(board(0.215, 0.12, 0.13, 0.026), 0, 0.112, 0), PAINT.orange, 0.4).add("paint", put(turned(0.05, 0.05, 0.02, 24, 0.004), 0, 0.177, 0), PAINT.cream);
      // His voice comes out here.
      bench.add("paint", put(plain(new THREE.TorusGeometry(0.047, 0.009, 10, 32)), 0, 0.112, 0.066), PAINT.cream).add("knit", put(plain(new THREE.SphereGeometry(0.045, 20, 10).scale(1, 1, 0.24), 0.45), 0, 0.112, 0.063), "#7a4a2f");
    }),
    upper: glued("gm9 above", (bench) => {
      bench.add("paint", put(board(0.215, 0.098, 0.13, 0.026), 0, EYE.y, 0), PAINT.orange, 0.4);
      // Two knobs of a radio, and the dot that says where they point.
      for (const side of [-1, 1]) bench.add("paint", put(turned(0.044, 0.044, 0.024, 28, 0.005), side * EYE.x, EYE.y, 0.07, { tilt: Math.PI / 2 }), PAINT.navy).add("paint", put(turned(0.037, 0.037, 0.028, 28, 0.004), side * EYE.x, EYE.y, 0.0715, { tilt: Math.PI / 2 }), "#fff6df");
    }),
    aerial: glued("gm9 aerial", (bench) => bench.add("paint", put(turned(0.005, 0.005, 0.1, 10), 0, 0.05, 0), PAINT.cream).add("paint", put(ball(0.017), 0, 0.107, 0), PAINT.red)),
    pupils: glued("gm9 pupils", (bench) => {
      for (const side of [-1, 1]) bench.add("gloss", put(turned(0.0165, 0.0165, 0.004, 20, 0.001), side * EYE.x, EYE.y, EYE.z, { tilt: Math.PI / 2 }), "#17120f");
    }),
    halfShut: glued("gm9 lids", eyes(() => lid(Math.PI / 2, Math.PI))),
    shut: glued("gm9 lids", eyes(() => lid(0, Math.PI * 2))),
    hand: glued("gm9 hand", (bench) => bench.add("paint", ball(0.026), PAINT.cream).add("paint", put(plain(new THREE.CapsuleGeometry(0.0105, 0.03, 4, 10)), 0, 0.034, 0), PAINT.cream)),
    // As wide as a whole eye with its rim, or somebody would look out beside it.
    mitten: glued("gm9 mitten", (bench) => {
      bench.add("paint", put(plain(new THREE.SphereGeometry(1, 28, 18).scale(0.0495, 0.056, 0.014)), 0, 0.006, 0), PAINT.cream);
      bench.add("paint", put(plain(new THREE.SphereGeometry(1, 18, 12).scale(0.015, 0.027, 0.0125)), 0.047, -0.016, 0.002, { lean: -0.75 }), PAINT.cream);
      bench.add("knit", put(turned(0.027, 0.03, 0.024, 24, 0.006), 0, -0.053, 0), PAINT.navy);
      // Three seams on its back, or two pale rounds would be taken for two blind eyes. Either side may be its back.
      for (const side of [-1, 1]) for (const seam of [-1, 0, 1]) bench.add("paint", put(plain(new THREE.CapsuleGeometry(0.0024, 0.03, 3, 8)), seam * 0.0165, 0.012 - Math.abs(seam) * 0.004, side * 0.0135, { lean: -seam * 0.16 }), PAINT.navy);
    }),
    arm: glued("gm9 arm", (bench) => bench.add("paint", bentArm(), "#33271d", 0)),
  };
  return Object.fromEntries(await Promise.all(Object.entries(parts).map(async ([id, part]) => [id, await part]))) as { [Id in keyof typeof parts]: Awaited<(typeof parts)[Id]> };
}

/** The storyteller: a radio of two blocks. The lower one speaks and never turns, and the knobs of the upper one are his eyes. He stands on y = 0. */
export class Gm9 {
  readonly group = new THREE.Group();
  private readonly lower: THREE.Object3D;
  readonly head = new THREE.Group();
  private readonly aerial: THREE.Object3D;
  private readonly pupils: THREE.Object3D;
  private readonly lids: { half: THREE.Object3D; shut: THREE.Object3D };
  private readonly hands: readonly [THREE.Object3D, THREE.Object3D];
  /** Instead of the hands, while they are flat. */
  private readonly mittens: readonly [THREE.Object3D, THREE.Object3D];
  private readonly arms: readonly [THREE.Object3D, THREE.Object3D];
  /** Everything on him but the reel. It never turns. */
  readonly body = new THREE.Group();
  /** What he does with something that was thrown at him, while there is nothing more important. His hands are exactly where this says. */
  catches: Partial<Pose> | null = null;
  private readonly knocked = { head: new Spring(3, 0.35), aerial: new Spring(2.4, 0.15) };
  private shutFor = 0;
  private readonly now: Pose = { ...LISTENS };
  private time = 0;

  /** `hasReel`: he stands on a cotton reel, to look over the television. */
  static async load({ hasReel }: { hasReel: boolean }): Promise<Gm9> {
    return new Gm9(await makeParts(hasReel));
  }
  private constructor({ reel, lower, upper, aerial, pupils, halfShut, shut, hand, mitten, arm }: Awaited<ReturnType<typeof makeParts>>) {
    this.lower = lower;
    this.aerial = aerial;
    this.pupils = pupils;
    this.lids = { half: halfShut, shut };
    this.hands = [hand, hand.clone()];
    this.mittens = [mitten.clone(), mitten];
    // Its thumb is on the outside.
    this.mittens[0].rotation.set(0, Math.PI, 0, "ZYX");
    this.arms = [arm, arm.clone()];
    aerial.position.set(AERIAL.x, AERIAL.y, AERIAL.z);
    this.head.add(upper, aerial, pupils, halfShut, shut);
    this.head.position.y = NECK;
    this.body.add(lower, this.head, ...this.hands, ...this.mittens, ...this.arms);
    this.body.rotation.y = FACES;
    this.body.position.y = reel ? REEL : 0;
    this.group.add(this.body);
    if (reel) this.group.add(reel);
    this.show();
  }

  /** What a toy bounces off, from where the wagon is. */
  get hitAt(): { at: THREE.Vector3; radius: number }[] {
    const { position, scale } = this.group;
    return HIT.map(({ y, radius }) => ({ at: new THREE.Vector3(0, y, 0).multiply(scale).add(position), radius: radius * scale.x }));
  }
  /** Something has hit him: 1 from behind, -1 from where he looks. He blinks, whatever he does. */
  knock(from: 1 | -1): void {
    this.blink(KNOCKED.blinks);
    if (isStill()) return;
    this.knocked.head.push(from * KNOCKED.head);
    this.knocked.aerial.push(KNOCKED.aerial);
  }
  blink(seconds: number): void {
    this.shutFor = seconds;
  }
  /** How he looks at a point of the space that the wagon is in: his head goes a part of the way, and his eyes the rest of it. */
  lookingAt(point: THREE.Vector3): Pick<Pose, "turn" | "back" | "eyesX" | "eyesY"> {
    const { x, y, z } = this.body.worldToLocal(point.clone()).sub(new THREE.Vector3(0, NECK + EYE.y, EYE.z));
    const [yaw, pitch] = [Math.atan2(x, z), Math.atan2(y, Math.hypot(x, z))];
    const [turn, back] = [clamp(yaw, -MOST_TURN, MOST_TURN), clamp(-pitch * NODS.share, -NODS.up, NODS.down)];
    return { turn, back, eyesX: clamp((yaw - turn) / EYES_REACH, -1, 1), eyesY: clamp((pitch + back) / EYES_REACH, -1, 1) };
  }

  /** What each part goes to. */
  static poseOf({ move, glance, shows, isCloser }: Posing): Pose {
    const pose: Pose = { ...LISTENS, ...POSES[move] };
    if (isCloser) Object.assign(pose, { lean: 0.12, nearer: 0.06, ...(move === "listens" || move === "explains" ? both(0.045, 0.1, 0.11, 0) : {}) });
    if (move === "explains" && shows) {
      const { x, y, z, turn } = OPEN_HAND;
      Object.assign(pose, shows.side < 0 ? { leftX: -x, leftY: y, leftZ: z, leftTurn: turn } : { rightX: x, rightY: y, rightZ: z, rightTurn: -turn });
    }
    if (glance) Object.assign(pose, { turn: clamp(glance.side, -1, 1) * MOST_TURN, back: -0.19 * glance.up, eyesX: clamp(glance.side, -1, 1) * 0.9, eyesY: glance.up });
    return pose;
  }
  update(dt: number, posing: Posing): void {
    this.time += dt;
    const { now } = this;
    const goal = Gm9.poseOf(posing);
    const stands = isStill();
    if (posing.move === "claps" && !stands) {
      const apart = Math.abs(Math.sin(this.time * Math.PI * CLAPS_A_SECOND)) * 0.06;
      goal.leftX -= apart;
      goal.rightX += apart;
    }
    const catches = posing.isSpeaking || TOO_BUSY.includes(posing.move) ? null : this.catches;
    Object.assign(goal, catches);
    // What is on his head stays there while he speaks.
    if (this.catches?.aerial !== undefined) goal.aerial = this.catches.aerial;
    // It is the only thing on him that swings by itself.
    goal.aerial += (goal.turn - now.turn) * 0.8;
    for (const joint of Object.keys(now) as (keyof Pose)[]) now[joint] = stands ? goal[joint] : approach(now[joint], goal[joint], RATES[joint] ?? HAND_RATE, dt);
    for (const joint of HAND_JOINTS) if (catches && joint in catches) now[joint] = goal[joint];
    this.shutFor -= dt;
    this.knocked.head.to(0, dt);
    this.knocked.aerial.to(0, dt);
    this.lower.scale.setScalar(posing.isSpeaking && !stands ? 1 + Math.sin(this.time * 38) * 0.006 : 1);
    this.show();
  }

  private show(): void {
    const { now, head, aerial, pupils, lids, body, hands, mittens, arms } = this;
    head.rotation.set(now.back + this.knocked.head.value, now.turn, now.tip);
    aerial.rotation.z = now.aerial + this.knocked.aerial.value;
    const eyelids = this.shutFor > 0 ? 1 : now.lids;
    pupils.position.set(now.eyesX * EYE.travels, now.eyesY * EYE.travels, 0);
    lids.half.visible = eyelids > 0.25 && eyelids <= 0.75;
    lids.shut.visible = eyelids > 0.75;
    body.position.z = now.nearer;
    body.rotation.x = now.lean;
    for (const [i, hand] of hands.entries()) {
      const side = i ? 1 : -1;
      hand.position.set(...(i ? ([now.rightX, now.rightY, now.rightZ] as const) : ([now.leftX, now.leftY, now.leftZ] as const)));
      hand.rotation.z = i ? now.rightTurn : now.leftTurn;
      hand.visible = now.flat < 0.5;
      const mitten = mittens[i]!;
      mitten.visible = !hand.visible;
      mitten.position.copy(hand.position);
      mitten.rotation.z = hand.rotation.z;
      stretch(arms[i]!, new THREE.Vector3(side * SHOULDER.x, SHOULDER.y, 0), hand.position, side);
    }
  }
  /** Radians that his pupils point to the right of straight back, and up, as the wagon has it. */
  get gaze(): { yaw: number; pitch: number } {
    const { now, body } = this;
    return { yaw: body.rotation.y + now.turn + now.eyesX * EYES_REACH, pitch: -now.back + now.eyesY * EYES_REACH };
  }
  /** How far the block that he speaks out of has been turned, and the one with his eyes, in radians. */
  get turned(): { lower: number; upper: number } {
    return { lower: this.body.rotation.y + this.lower.rotation.y, upper: this.head.rotation.y };
  }
}

/** Lays an arm between two points. It hangs through to its own side. */
function stretch(arm: THREE.Object3D, from: THREE.Vector3, to: THREE.Vector3, side: number): void {
  const along = to.clone().sub(from);
  const length = along.length();
  along.divideScalar(length);
  const out = new THREE.Vector3(side, -0.4, 0);
  out.addScaledVector(along, -out.dot(along)).normalize();
  const across = new THREE.Vector3().crossVectors(out, along);
  arm.position.copy(from);
  arm.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(out, along, across));
  arm.scale.y = length / ARM.length;
}
