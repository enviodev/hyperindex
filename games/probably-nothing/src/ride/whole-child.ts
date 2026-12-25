import * as THREE from "three";
import { clamp, lerp, smoothstep } from "../engine/math.ts";
import { markMoving } from "../engine/raytrace-surface.ts";
import { toyMaterial, toySurface } from "../world/toys.ts";
import { PAINT, plain, Workbench } from "../world/workshop.ts";

// Whoever built all of this, all of them. They face +z, so their left is at +x, and stand on the
// origin, about three metres high. Arms, legs and jacket are soft: they are bent anew for every
// picture. Head, hair and feet are stiff. How it all is held is worked out from the seconds of an
// act and nothing else, so it can be stopped, slowed down and played backwards.

type Triple = readonly [x: number, y: number, z: number];
/** Skin, sock and pyjamas are those of the leg that comes through the ceiling: see `../collapse/smash/giant.ts`. Somebody may notice. */
const COLORS = {
  skin: "#fbb98c", hole: "#b8352a", blush: "#ee8470", nose: "#f29d74", hair: "#7b4527", ink: "#241512", mouth: "#7c2026", teeth: "#fff6e2", tongue: "#e8776f",
  sock: "#4a86c5", stripe: "#f3e3c3", toe: "#d9483b", button: PAINT.red, seam: "#2c4270",
  cloth: "#3f5c94", star: "#f4c95d", cuff: "#f3e3c3", speck: "#8fa9d6",
} as const;

// ---- How somebody holds themselves ----

/** Everything is measured from the origin, and nothing from another part, so that a hand can stay on a knee and a foot on the floor. */
interface Pose {
  hips: Triple;
  /** Turns are about x, then z, then y: forward, to their right, to their left. */
  pelvis: Triple;
  chest: Triple;
  head: Triple;
  /** How long the back is, and how high the head: above 1 is stretched, below it squashed. */
  stretch: readonly [back: number, head: number];
  shrug: readonly [left: number, right: number];
  leftHand: Triple;
  rightHand: Triple;
  /** Where the fingers point. All 0: on from the arm. */
  leftPoints: Triple;
  rightPoints: Triple;
  /** Where the back of the hand looks. */
  leftBack: Triple;
  rightBack: Triple;
  leftFingers: Fingers;
  rightFingers: Fingers;
  leftElbow: Triple;
  rightElbow: Triple;
  /** The ankles. */
  leftFoot: Triple;
  rightFoot: Triple;
  leftSole: Triple;
  rightSole: Triple;
  leftKnee: Triple;
  rightKnee: Triple;
  mouth: readonly [wide: number, open: number, smile: number, round: number, tongueOut: number];
  /** 1 is open and 0 is shut. `glad` is how much of an arch they are when they are shut. */
  eyes: readonly [left: number, right: number, glad: number, lookLeft: number, lookUp: number];
  brows: readonly [left: number, right: number, worry: number];
  cheeks: readonly [puffed: number];
}
type Fingers = readonly [curl: number, spread: number, thumb: number];
type Channel = keyof Pose;

const ANKLE = 0.17;
const GRIN: Pick<Pose, "mouth" | "eyes" | "brows" | "cheeks"> = { mouth: [1, 0.62, 1, 0, 0], eyes: [1, 1, 0, 0, 0], brows: [0.35, 0.55, 0], cheeks: [0] };
const STANDS: Pose = {
  hips: [0.05, 0.86, 0], pelvis: [0, 0.07, 0.08], chest: [-0.05, -0.06, 0], head: [0.06, 0.12, 0], stretch: [1, 1], shrug: [0, 0],
  leftHand: [0.68, 0.86, 0.16], rightHand: [-0.6, 0.8, 0.1], leftPoints: [0, 0, 0], rightPoints: [0, 0, 0], leftBack: [1, 0.2, 0.2], rightBack: [-1, 0.2, 0.2],
  leftFingers: [0.35, 0.5, 0.5], rightFingers: [0.45, 0.3, 0.4], leftElbow: [1, 0, -0.7], rightElbow: [-1, 0, -0.6],
  leftFoot: [0.27, ANKLE, 0.1], rightFoot: [-0.2, ANKLE, -0.04], leftSole: [0, 0, 0.45], rightSole: [0, 0, -0.2], leftKnee: [0.4, 0, 1], rightKnee: [-0.2, 0, 1],
  ...GRIN,
};
const held = (from: Pose, change: Partial<Pose>): Pose => ({ ...from, ...change });

const CARRIES = held(STANDS, {
  chest: [-0.22, 0.04, 0], head: [0.1, -0.16, 0], shrug: [0.05, 0.03],
  leftHand: [0.2, 1.16, 0.62], rightHand: [-0.24, 1.02, 0.6], leftPoints: [-1, 0.1, 0.25], rightPoints: [1, 0.15, 0.2], leftBack: [0.1, -0.5, 1], rightBack: [-0.1, -0.6, 1],
  leftFingers: [0.55, 0.3, 0.2], rightFingers: [0.55, 0.3, 0.2], leftElbow: [1, -0.6, -0.1], rightElbow: [-1, -0.7, -0.1],
});
/** One hand on a knee, and the other arm still full. */
const BENDS = held(STANDS, {
  hips: [0.04, 0.72, -0.3], pelvis: [0.55, 0.04, 0], chest: [0.92, -0.05, 0.05], head: [0.3, 0.2, 0.02], shrug: [0.1, 0.07],
  leftHand: [0.16, 0.74, 0.46], rightHand: [-0.35, 0.66, 0.12], leftPoints: [-1, 0.05, 0.2], rightPoints: [0.5, -0.6, 0.6], leftBack: [0.1, -0.6, 0.9], rightBack: [-0.5, 0.7, 0.6],
  leftFingers: [0.5, 0.4, 0.4], rightFingers: [0.5, 0.4, 0.4], leftElbow: [1, 0.35, -0.2], rightElbow: [-1, 0.35, -0.2],
  leftFoot: [0.34, ANKLE, 0.04], rightFoot: [-0.31, ANKLE, -0.08], leftKnee: [0.35, 0, 1], rightKnee: [-0.35, 0, 1],
  mouth: [1.05, 0.5, 1.1, 0, 0], brows: [0.8, 0.5, 0], eyes: [1.05, 1.05, 0, 0, -0.1],
});
const OPENS = held(STANDS, {
  hips: [0.02, 0.84, -0.02], pelvis: [-0.06, 0, 0], chest: [-0.2, 0.05, 0], head: [-0.08, -0.12, 0], stretch: [1.05, 1.02], shrug: [0.1, 0.08],
  leftHand: [1.02, 1.72, 0.3], rightHand: [-0.98, 1.48, 0.42], leftPoints: [0.8, 0.5, 0.3], rightPoints: [-0.8, 0.25, 0.5], leftBack: [0.2, -0.6, -0.7], rightBack: [-0.1, -0.8, -0.5],
  leftFingers: [0.02, 1, 0], rightFingers: [0.05, 1, 0], leftElbow: [0.3, -1, -0.3], rightElbow: [-0.3, -1, -0.3],
  leftFoot: [0.34, ANKLE, 0.02], rightFoot: [-0.3, ANKLE, 0],
  mouth: [1.12, 1, 1, 0, 0], eyes: [0, 0, 1, 0, 0], brows: [1, 0.9, 0],
});
/** On one knee, with something very small between finger and thumb of the right hand. */
const KNEELS = held(STANDS, {
  hips: [0.1, 0.46, -0.2], pelvis: [0.3, 0.05, -0.1], chest: [0.62, 0.1, -0.2], head: [0.42, 0.2, -0.28],
  leftHand: [0.5, 0.66, 0.3], rightHand: [-0.42, 0.52, 0.66], leftPoints: [-0.7, -0.4, 0.4], rightPoints: [-0.2, -0.75, 0.6], leftBack: [0.4, 0.8, 0.5], rightBack: [-0.2, 0.5, 0.8],
  leftFingers: [0.4, 0.3, 0.3], rightFingers: [0.75, 0, 0.9], leftElbow: [1, 0.2, -0.2], rightElbow: [-1, 0.3, -0.3],
  leftFoot: [0.36, ANKLE, 0.24], rightFoot: [-0.26, 0.47, -0.6], leftSole: [0, 0, 0.3], rightSole: [1.1, 0, -0.1], leftKnee: [0.3, 0.6, 1], rightKnee: [-0.3, -0.5, 1],
  mouth: [0.5, 0, 0.5, 0, 1], eyes: [0.85, 0.85, 0, -0.45, -0.75], brows: [0.5, 0.1, -0.4],
});
const HUGS = held(STANDS, {
  hips: [0, 0.84, -0.08], pelvis: [-0.12, 0, 0], chest: [-0.24, 0.05, 0], head: [0.12, -0.14, 0], shrug: [0.08, 0.06],
  leftHand: [0.44, 1.06, 0.72], rightHand: [-0.42, 0.88, 0.72], leftPoints: [-0.45, 0.15, 1], rightPoints: [0.5, 0.1, 1], leftBack: [1, 0, 0.5], rightBack: [-1, -0.3, 0.5],
  leftFingers: [0.28, 0.7, 0.1], rightFingers: [0.28, 0.7, 0.1], leftElbow: [1, 0, 0.3], rightElbow: [-1, -0.2, 0.3],
  leftFoot: [0.32, ANKLE, 0.04], rightFoot: [-0.3, ANKLE, 0.02], leftSole: [0, 0, 0.5], rightSole: [0, 0, -0.5],
  mouth: [0.55, 0, 0.6, 0, 1], eyes: [1, 1, 0, 0, -0.3], brows: [0.6, 0.6, -0.2],
});
const HOLDS_BREATH = held(STANDS, {
  hips: [0, 0.88, -0.02], pelvis: [0, 0, 0], chest: [-0.12, 0, 0], head: [-0.02, 0.03, 0], stretch: [1.06, 0.97], shrug: [0.17, 0.17],
  leftHand: [0.26, 1.42, 0.5], rightHand: [-0.24, 1.36, 0.5], leftPoints: [-0.35, 0.9, 0.1], rightPoints: [0.35, 0.9, 0.1], leftBack: [0.5, 0.1, 1], rightBack: [-0.5, 0.1, 1],
  leftFingers: [1, 0, 1], rightFingers: [1, 0, 1], leftElbow: [1, -0.7, 0], rightElbow: [-1, -0.7, 0],
  leftFoot: [0.2, 0.24, 0.02], rightFoot: [-0.19, 0.24, 0], leftSole: [0.3, 0, 0.2], rightSole: [0.3, 0, -0.2],
  mouth: [0.3, 0, -0.5, 0, 0], eyes: [1.3, 1.3, 0, 0, 0], brows: [1.5, 1.5, 0.5], cheeks: [1],
});
const SITS = held(STANDS, {
  hips: [0, 0.3, -0.3], pelvis: [-0.12, 0, 0], chest: [0.02, 0.06, 0], head: [0, 0.1, 0],
  leftHand: [0.56, 0.3, -0.2], rightHand: [-0.55, 0.3, -0.16], leftPoints: [0.7, -0.3, 0.6], rightPoints: [-0.7, -0.3, 0.6], leftBack: [0, 1, 0.1], rightBack: [0, 1, 0.1],
  leftFingers: [0.05, 0.9, 0], rightFingers: [0.05, 0.9, 0], leftElbow: [1, 0.2, -0.6], rightElbow: [-1, 0.2, -0.6],
  leftFoot: [0.46, 0.27, 0.42], rightFoot: [-0.42, 0.27, 0.46], leftSole: [-1.1, 0, 0.4], rightSole: [-1.2, 0, -0.3], leftKnee: [0.4, 1, 0.2], rightKnee: [-0.4, 1, 0.2],
});
const LAUGHS = held(SITS, {
  chest: [-0.22, 0.1, 0], head: [-0.3, 0.16, 0], leftHand: [0.24, 0.72, 0.28], rightHand: [-0.27, 0.62, 0.26], leftPoints: [-1, -0.1, 0.2], rightPoints: [1, -0.1, 0.2], leftBack: [0.2, 0.2, 1], rightBack: [-0.2, 0.2, 1],
  leftFingers: [0.35, 0.5, 0.2], rightFingers: [0.35, 0.5, 0.2], leftElbow: [1, -0.3, 0], rightElbow: [-1, -0.3, 0], shrug: [0.08, 0.05],
  mouth: [1.1, 1, 1, 0, 0], eyes: [0, 0, 1, 0, 0], brows: [0.9, 0.8, 0.2],
});
const SHOUTS = held(SITS, {
  chest: [-0.1, -0.05, 0], head: [-0.2, -0.1, 0], stretch: [1.1, 1.05], shrug: [0.14, 0.16],
  leftHand: [0.74, 1.72, 0.12], rightHand: [-0.66, 1.86, 0.16], leftPoints: [0.35, 1, 0], rightPoints: [-0.2, 1, 0.1], leftBack: [0.2, 0, -1], rightBack: [-0.2, 0, -1],
  leftFingers: [0, 1, 0], rightFingers: [0, 1, 0], leftElbow: [1, 0, 0.1], rightElbow: [-1, 0, 0.1],
  leftFoot: [0.5, 0.36, 0.4], rightFoot: [-0.46, 0.27, 0.46],
  mouth: [0.92, 1.25, 0.5, 0.5, 0], eyes: [1.15, 1.15, 0, 0, 0.1], brows: [1.4, 1.2, 0],
});
/** On their tummy, with their head towards us. */
const LIES = held(STANDS, {
  hips: [-0.68, 0.34, -0.5], pelvis: [1.48, 0, 0.92], chest: [0.86, 0, 0.55], head: [-0.06, 0.16, 0.1], shrug: [0.12, 0.1], stretch: [0.94, 1],
  leftHand: [0.13, 0.64, 0.32], rightHand: [-0.52, 0.62, 0.32], leftPoints: [0.35, 1, 0], rightPoints: [-0.4, 1, 0], leftBack: [0.75, 0, 0.6], rightBack: [-0.75, 0, 0.6],
  leftFingers: [0.3, 0.5, 0], rightFingers: [0.3, 0.5, 0], leftElbow: [0.7, -1, 0.5], rightElbow: [-0.7, -1, 0.5],
  leftFoot: [-1.12, 1.02, -0.86], rightFoot: [-1.36, 0.84, -0.62], leftSole: [3.58, 0.15, 0.85], rightSole: [3.88, -0.1, 0.85], leftKnee: [-0.7, -1, -0.5], rightKnee: [-0.9, -1, -0.4],
  mouth: [1.08, 0.5, 1.1, 0, 0], eyes: [1, 1, 0, 0, 0.12], brows: [0.8, 0.5, 0],
});

// ---- What they do ----

interface Key {
  at: number;
  pose: Pose;
  /** On the way through, without stopping. */
  through?: boolean;
}
/** Loose things come after: the eyes go first, then the chest, then the head, then the hands. */
const LATE: Partial<Record<Channel, number>> = { eyes: -0.07, head: 0.05, leftHand: 0.05, rightHand: 0.04, leftPoints: 0.09, rightPoints: 0.08, leftBack: 0.09, rightBack: 0.08, leftFingers: 0.11, rightFingers: 0.1, brows: -0.04 };
const CHANNELS = Object.keys(STANDS) as Channel[];

/** One number between keys, on a curve that rests at each of them or goes through it. */
function between(keys: readonly Key[], channel: Channel, part: number, seconds: number): number {
  const value = (i: number) => keys[i]!.pose[channel][part]!;
  let i = 0;
  while (i < keys.length && keys[i]!.at <= seconds) i++;
  if (i === 0) return value(0);
  if (i === keys.length) return value(i - 1);
  const [from, to] = [keys[i - 1]!, keys[i]!];
  const long = to.at - from.at;
  const t = (seconds - from.at) / long;
  const speed = (k: number) => (keys[k]!.through ? (value(k + 1) - value(k - 1)) / (keys[k + 1]!.at - keys[k - 1]!.at) : 0) * long;
  const [t2, t3] = [t * t, t * t * t];
  return value(i - 1) * (2 * t3 - 3 * t2 + 1) + speed(i - 1) * (t3 - 2 * t2 + t) + value(i) * (3 * t2 - 2 * t3) + speed(i) * (t3 - t2);
}
const poseFrom = (number: (channel: Channel, part: number) => number) => Object.fromEntries(CHANNELS.map((channel) => [channel, STANDS[channel].map((_, part) => number(channel, part))])) as unknown as Pose;
const along = (...keys: readonly Key[]) => (seconds: number): Pose => poseFrom((channel, part) => between(keys, channel, part, seconds - (LATE[channel] ?? 0)));
/** The same pose, but for so much on top of some of its numbers. */
function plus(pose: Pose, more: { [Name in Channel]?: readonly number[] }): Pose {
  return poseFrom((channel, part) => pose[channel][part]! + (more[channel]?.[part] ?? 0));
}
const mix = (from: Pose, to: Pose, share: number): Pose => poseFrom((channel, part) => lerp(from[channel][part]!, to[channel][part]!, share));
/** Nobody who is alive is ever quite still. */
const breathing = (pose: Pose, seconds: number): Pose => plus(pose, { stretch: [Math.sin(seconds * 2.3) * 0.012, 0], head: [0, Math.sin(seconds * 1.1) * 0.02, Math.sin(seconds * 0.7) * 0.03], shrug: [Math.sin(seconds * 2.3) * 0.008, Math.sin(seconds * 2.3) * 0.008] });
/** Both eyes, for a fifth of a second. */
const blinking = (pose: Pose, seconds: number): Pose => {
  const since = seconds % 3.7;
  const shut = Math.max(0, 1 - Math.abs(since - 2.9) / 0.1);
  return shut > 0 ? { ...pose, eyes: [pose.eyes[0] * (1 - shut), pose.eyes[1] * (1 - shut), pose.eyes[2], pose.eyes[3], pose.eyes[4]] } : pose;
};

/** Where they come from, to their right and behind, and how long they run. */
const RUN = { from: [-2.9, -1.1], seconds: 1.35, steps: 5 } as const;
function runs(seconds: number): Pose {
  const share = clamp(seconds / RUN.seconds, 0, 1);
  const way = 1 - (1 - share) ** 1.35;
  const [x, z] = [RUN.from[0] * (1 - way), RUN.from[1] * (1 - way)];
  const step = way * RUN.steps * Math.PI;
  const turn = lerp(1.0, 0, smoothstep(0.75, 1, share));
  /** From the middle: ahead, and so much to their left. */
  const there = (ahead: number, up: number, left: number): Triple => [x + Math.sin(turn) * ahead + Math.cos(turn) * left, up, z + Math.cos(turn) * ahead - Math.sin(turn) * left];
  const foot = (side: 1 | -1) => {
    const phase = step + (side < 0 ? Math.PI : 0);
    const lifted = Math.max(0, Math.sin(phase));
    return { at: there(-Math.cos(phase) * 0.5, ANKLE + lifted * 0.44, side * 0.17), sole: [lifted * 0.9 - Math.max(0, -Math.cos(phase)) * 0.45, 0, turn] as Triple };
  };
  const [left, right] = [foot(1), foot(-1)];
  const bounce = Math.abs(Math.sin(step)) * 0.17;
  const load = (ahead: number, up: number, side: number) => there(ahead + turn * 0.12, up + bounce * 0.7, side);
  const knee = there(1, 0, 0).map((value, i) => value - [x, 0, z][i]!) as unknown as Triple;
  return held(CARRIES, {
    hips: there(0, 0.8 + bounce, 0), pelvis: [0.3 * turn, Math.sin(step) * 0.1, turn + Math.cos(step) * 0.2], chest: [0.34 * turn - 0.02, -Math.sin(step) * 0.08, turn - Math.cos(step) * 0.16], head: [0.08, Math.sin(step - 0.6) * 0.16, turn * 0.55],
    leftHand: load(0.62, 1.16, 0.2), rightHand: load(0.6, 1.02, -0.24), leftPoints: [-Math.cos(turn), 0.1, Math.sin(turn)], rightPoints: [Math.cos(turn), 0.15, -Math.sin(turn)],
    leftBack: [Math.sin(turn), -0.4, Math.cos(turn)], rightBack: [Math.sin(turn), -0.5, Math.cos(turn)],
    leftElbow: [Math.cos(turn), -0.6, -Math.sin(turn)], rightElbow: [-Math.cos(turn), -0.7, Math.sin(turn)],
    leftFoot: left.at, rightFoot: right.at, leftSole: left.sole, rightSole: right.sole, leftKnee: knee, rightKnee: knee,
    mouth: [1.1, 0.9, 1, 0, 0], brows: [0.9, 0.7, 0],
  });
}
/** Two heels, a lean the other way, and everything in their arms goes on for a while. */
const SKIDS = held(CARRIES, {
  hips: [0.06, 0.68, -0.14], pelvis: [-0.12, 0, 0], chest: [-0.36, 0.03, 0], head: [0.16, -0.12, 0], stretch: [0.92, 0.95],
  leftFoot: [0.26, ANKLE, 0.34], rightFoot: [-0.26, ANKLE, 0.2], leftSole: [-0.4, 0, 0.35], rightSole: [-0.3, 0, -0.3], eyes: [1.25, 1.25, 0, 0, -0.3], brows: [1.3, 1.1, 0.2],
});

const stops = along({ at: 0, pose: runs(RUN.seconds) }, { at: 0.2, pose: SKIDS }, { at: 0.72, pose: CARRIES });

/** How far to their left the pigeon goes, and when each of its steps begins. */
const WADDLE = { from: -0.62, to: 0.5, begins: 0.7, step: 0.42, steps: 5 } as const;
const tips = along({ at: 0, pose: OPENS }, { at: 0.5, pose: KNEELS }, { at: 10, pose: KNEELS });
function walksPigeon(seconds: number): Pose {
  const gone = clamp((seconds - WADDLE.begins) / WADDLE.step, 0, WADDLE.steps);
  const part = gone % 1;
  const share = (Math.floor(gone) + smoothstep(0, 0.75, part)) / WADDLE.steps;
  const x = lerp(WADDLE.from, WADDLE.to, share);
  const hop = Math.sin(smoothstep(0, 0.75, part) * Math.PI) * 0.07;
  const rock = (Math.floor(gone) % 2 ? 1 : -1) * Math.sin(Math.min(1, part / 0.75) * Math.PI) * 0.12;
  const here = smoothstep(0.1, 0.6, seconds);
  const from = tips(seconds);
  const follows = { rightHand: [x, 0.56 + hop, 0.78 - Math.abs(x) * 0.1] as Triple, rightPoints: [0.1 + rock, -0.8, 0.5] as Triple };
  return {
    ...plus(from, { chest: [0, -x * 0.1 * here, x * 0.35 * here], head: [0, rock * 0.8 * here, x * 0.5 * here], hips: [x * 0.06 * here, 0, 0] }),
    rightHand: from.rightHand.map((value, i) => lerp(value, follows.rightHand[i]!, here)) as unknown as Triple,
    rightPoints: from.rightPoints.map((value, i) => lerp(value, follows.rightPoints[i]!, here)) as unknown as Triple,
    eyes: [from.eyes[0], from.eyes[1], 0, lerp(from.eyes[3], x * 0.8, here), from.eyes[4]],
  };
}

/** The other leg goes back, and everything else forward. */
const WINDS_UP = held(STANDS, {
  hips: [0.1, 0.8, -0.34], pelvis: [0.32, 0.12, -0.5], chest: [0.2, -0.1, 0.35], head: [0.02, -0.1, 0.05], stretch: [1.02, 1],
  leftHand: [0.72, 1.28, 0.42], rightHand: [-0.86, 1.5, -0.4], leftPoints: [0.4, 0.2, 0.8], rightPoints: [-0.8, 0.5, -0.4], leftBack: [0.5, 0.8, 0], rightBack: [0, 1, 0.2], leftFingers: [0.1, 0.9, 0], rightFingers: [0.1, 0.9, 0], leftElbow: [1, -0.4, -0.3], rightElbow: [-0.4, -1, -0.3],
  leftFoot: [0.16, ANKLE, 0], rightFoot: [-0.4, 0.62, -0.92], leftSole: [0, 0, 0.3], rightSole: [1.3, 0, -0.3], leftKnee: [0.2, 0, 1], rightKnee: [-0.2, -1, 0.3],
  mouth: [0.6, 0, 0.7, 0, 1], eyes: [0.8, 0.8, 0, -0.1, -0.4], brows: [-0.3, -0.3, -0.7],
});
const KICKS = held(STANDS, {
  hips: [0.08, 0.98, 0.06], pelvis: [-0.62, 0.05, 0.35], chest: [-0.5, 0.12, -0.35], head: [-0.05, -0.12, -0.05], stretch: [1.12, 1.05], shrug: [0.1, 0.1],
  leftHand: [0.98, 1.68, -0.3], rightHand: [-0.72, 1.5, 0.52], leftPoints: [0.8, 0.5, -0.3], rightPoints: [-0.6, 0.6, 0.6], leftBack: [0, 0.8, -0.4], rightBack: [0, 0.8, -0.4], leftFingers: [0, 1, 0], rightFingers: [0, 1, 0], leftElbow: [0.2, -1, -0.4], rightElbow: [-0.6, -1, 0],
  leftFoot: [0.14, 0.27, 0.0], rightFoot: [-0.16, 1.5, 0.86], leftSole: [0.45, 0, 0.2], rightSole: [-0.75, 0, 0], leftKnee: [0.2, 0, 1], rightKnee: [0, 0.8, 0.5],
  mouth: [1.1, 1, 0.9, 0.2, 0], eyes: [1.2, 1.2, 0, -0.1, -0.2], brows: [1.2, 1.2, 0],
});
const SWUNG_THROUGH = held(OPENS, {
  hips: [0.14, 0.8, 0.02], pelvis: [-0.1, 0.12, 0.35], chest: [-0.12, -0.2, 0.2], head: [0, -0.2, 0], leftHand: [1.02, 1.3, 0.1], rightHand: [-0.92, 1.72, 0.2],
  leftFoot: [0.2, ANKLE, 0], rightFoot: [-0.34, 0.5, 0.56], leftSole: [0, 0, 0.3], rightSole: [-0.3, 0, -0.2], eyes: [1.1, 1.1, 0, 0, 0.5],
});
/** Seconds into the kick at which the foot goes through the towers, and the sock goes on without it. */
export const KICK_LANDS = 1.14;

const CROUCHES = held(HUGS, {
  hips: [0, 0.5, -0.42], pelvis: [0.5, 0, 0], chest: [0.86, 0, 0], head: [0.46, 0.06, 0],
  leftHand: [0.46, 0.52, 0.8], rightHand: [-0.46, 0.46, 0.8], leftPoints: [-0.3, -0.5, 0.8], rightPoints: [0.3, -0.5, 0.8], leftBack: [1, 0.2, 0], rightBack: [-1, 0.2, 0],
  leftFoot: [0.4, ANKLE, -0.06], rightFoot: [-0.38, ANKLE, -0.1], leftKnee: [0.8, 0.1, 1], rightKnee: [-0.8, 0.1, 1], leftElbow: [1, 0.3, 0], rightElbow: [-1, 0.3, 0],
});
const OFFERS = held(CROUCHES, {
  head: [0.18, 0.2, 0], leftHand: [0.44, 0.7, 0.24], rightHand: [-0.5, 0.86, 0.86], leftPoints: [-0.5, -0.4, 0.6], rightPoints: [0.4, -0.35, 0.8], leftBack: [0.5, 0.8, 0.3], rightBack: [-0.5, 0.1, -0.2], rightFingers: [0.1, 0.8, 0], leftFingers: [0.4, 0.3, 0.3],
  mouth: [1.08, 0.7, 1.1, 0, 0], eyes: [1.1, 1.1, 0, 0, 0], brows: [1, 0.7, 0],
});
const SHAKES = { every: 0.16, by: 0.006 } as const;
const FALLS_BACK = held(SITS, {
  hips: [0, 0.62, -0.24], pelvis: [0.12, 0, 0], chest: [0.3, 0, 0], head: [-0.12, 0, 0], stretch: [1.08, 1.06], leftHand: [0.86, 1.36, 0.24], rightHand: [-0.84, 1.42, 0.24], leftPoints: [0.6, 0.8, 0], rightPoints: [-0.6, 0.8, 0],
  leftFoot: [0.36, 0.34, 0.36], rightFoot: [-0.32, 0.4, 0.4], leftSole: [-0.6, 0, 0.3], rightSole: [-0.7, 0, -0.3], leftKnee: [0.3, 0.5, 1], rightKnee: [-0.3, 0.5, 1],
  mouth: [0.5, 0.8, 0, 1, 0], eyes: [1.35, 1.35, 0, 0, 0], brows: [1.6, 1.6, 0.3],
});
const BUMPS = held(SITS, {
  hips: [0, 0.25, -0.3], chest: [0.24, 0, 0], head: [0.22, 0, 0], stretch: [0.8, 0.86], leftFoot: [0.5, 0.62, 0.38], rightFoot: [-0.46, 0.68, 0.4], leftHand: [0.6, 0.34, -0.12], rightHand: [-0.6, 0.34, -0.1],
  mouth: [0.8, 0.3, 0.2, 0.3, 0], eyes: [0.1, 0.1, 0, 0, 0], brows: [0.2, 0.2, 0.4],
});
/** Seconds from one ha to the next. */
const HA = 0.46;
const LAUGHS_FOR = 2.4;
const GRINS = held(SITS, { mouth: [1.12, 0.8, 1, 0, 0] });
function laughs(seconds: number): Pose {
  const beat = Math.abs(Math.sin((seconds / HA) * Math.PI));
  const roll = Math.sin(seconds * 1.7);
  return plus(LAUGHS, {
    hips: [roll * 0.03, beat * 0.03, 0], pelvis: [0, -roll * 0.08, 0], stretch: [beat * 0.07 - 0.03, 0.02 - beat * 0.03], shrug: [beat * 0.05, beat * 0.05], chest: [-beat * 0.06, roll * 0.08, 0], head: [Math.sin(seconds * 1.3) * 0.12, roll * 0.16, 0],
    leftFoot: [0, Math.max(0, Math.sin(seconds * 6.8)) * 0.14, 0], rightFoot: [0, Math.max(0, -Math.sin(seconds * 6.8)) * 0.14, 0], leftHand: [0, beat * 0.03, 0], rightHand: [0, beat * 0.03, 0], mouth: [0, -0.16 * (1 - beat), 0, 0, 0],
  });
}
const ON_ALL_FOURS = held(LIES, {
  hips: [0, 0.62, -0.62], pelvis: [1.2, 0, 0], chest: [1.0, 0, 0], head: [0.2, 0, 0], leftHand: [0.42, 0.16, 0.42], rightHand: [-0.4, 0.16, 0.36], leftPoints: [0.1, 0, 1], rightPoints: [-0.1, -0.1, 1], leftBack: [0, 1, 0], rightBack: [0, 1, 0], leftFingers: [0, 0.8, 0], rightFingers: [0, 0.8, 0],
  leftFoot: [0.24, 0.52, -1.12], rightFoot: [-0.22, 0.52, -1.12], leftSole: [1.4, 0, 0], rightSole: [1.4, 0, 0], leftKnee: [0.1, -1, 0.6], rightKnee: [-0.1, -1, 0.6],
});
/** One foot after the other, in the air, as slowly as the clouds. */
const dangling = (pose: Pose, seconds: number, share: number): Pose => {
  const swing = (late: number) => Math.sin(seconds * 2.1 - late) * share;
  return plus(pose, { leftFoot: [0, swing(0) * 0.1, swing(0) * 0.22], rightFoot: [0, -swing(0) * 0.1, -swing(0) * 0.22], leftSole: [swing(0.5) * 0.35, 0, 0], rightSole: [-swing(0.5) * 0.35, 0, 0], head: [0, Math.sin(seconds * 1.05) * 0.06 * share, 0] });
};

const bendsDown = along({ at: 0, pose: CARRIES }, { at: 0.24, pose: held(CARRIES, { hips: [0.05, 0.9, 0.02], chest: [-0.28, 0, 0], head: [-0.04, 0, 0], stretch: [1.05, 1.03], leftHand: [0.2, 1.24, 0.6], rightHand: [-0.56, 1.0, 0.36] }), through: true }, { at: 0.62, pose: plus(BENDS, { chest: [0.1, 0, 0], head: [0.14, 0, 0], hips: [0, -0.05, 0] }), through: true }, { at: 0.95, pose: BENDS });
const throwsOpen = along({ at: 0, pose: BENDS }, { at: 0.3, pose: held(CARRIES, { hips: [0.03, 0.7, -0.08], chest: [0.24, 0, 0], head: [0.3, 0, 0], stretch: [0.92, 0.96], leftHand: [0.14, 0.98, 0.66], rightHand: [-0.16, 0.9, 0.66], eyes: [0.2, 0.2, 1, 0, 0], shrug: [0.14, 0.14] }) }, { at: 0.56, pose: plus(OPENS, { leftHand: [0.04, 0.14, 0], rightHand: [-0.04, 0.16, 0], hips: [0, 0.07, 0], stretch: [0.06, 0.02] }), through: true }, { at: 0.95, pose: OPENS });
const RUN_UP = held(STANDS, { hips: [0.1, 0.82, -0.62], pelvis: [0.1, 0, 0.1], chest: [0.24, 0, 0], leftHand: [0.6, 1.02, 0.12], rightHand: [-0.62, 1.1, -0.5], leftElbow: [1, -0.2, -1], rightElbow: [-1, -0.2, -1], leftFingers: [0.9, 0, 0.8], rightFingers: [0.9, 0, 0.8], leftFoot: [0.2, 0.42, -0.4], rightFoot: [-0.2, ANKLE, -0.62], leftSole: [-0.2, 0, 0.1], mouth: [0.6, 0, 0.7, 0, 1], brows: [-0.3, -0.3, -0.7] });
/** The foot goes round below the hip, and only just over the floor. */
const SWINGS_LOW = held(mix(WINDS_UP, KICKS, 0.4), { rightFoot: [-0.26, 0.26, 0.02], rightSole: [0.25, 0, -0.1], rightKnee: [-0.1, 0, 1] });
const kicksHard = along({ at: 0, pose: walksPigeon(WADDLE.begins + WADDLE.step * WADDLE.steps) }, { at: 0.36, pose: held(RUN_UP, { hips: [0.02, 0.76, -0.82], leftFoot: [0.2, ANKLE, -0.7], rightFoot: [-0.24, ANKLE, -0.95], chest: [0.3, 0.06, 0] }) }, { at: 0.6, pose: RUN_UP, through: true }, { at: 0.9, pose: WINDS_UP }, { at: 1.03, pose: SWINGS_LOW, through: true }, { at: KICK_LANDS, pose: held(mix(WINDS_UP, KICKS, 0.72), { rightFoot: [-0.2, 0.72, 0.74], rightKnee: [-0.1, 0.5, 0.9] }), through: true }, { at: 1.28, pose: KICKS }, { at: 1.62, pose: SWUNG_THROUGH, through: true }, { at: 1.95, pose: OPENS });
const putsDown = along({ at: 0, pose: OPENS }, { at: 0.5, pose: HUGS }, { at: 1.2, pose: plus(HUGS, { hips: [0.05, 0.02, 0], chest: [-0.06, 0.1, 0], head: [0, -0.1, 0], leftFoot: [0, 0.1, 0.05] }) }, { at: 2.2, pose: CROUCHES }, { at: 2.6, pose: CROUCHES }, { at: 3.2, pose: OFFERS });
const sitsDown = along({ at: 0, pose: HOLDS_BREATH }, { at: 0.2, pose: FALLS_BACK, through: true }, { at: 0.42, pose: BUMPS }, { at: 0.68, pose: plus(SITS, { hips: [0, 0.07, 0], stretch: [0.05, 0.04], leftFoot: [0, 0.06, 0] }), through: true }, { at: 1, pose: SITS });
const callsOut = along({ at: 0, pose: laughs(LAUGHS_FOR) }, { at: 0.26, pose: held(SITS, { chest: [0.3, 0, 0], head: [0.28, 0, 0], stretch: [0.88, 0.94], leftHand: [0.5, 0.72, 0.22], rightHand: [-0.5, 0.7, 0.22], leftFingers: [1, 0, 1], rightFingers: [1, 0, 1], eyes: [0, 0, 1, 0, 0], mouth: [0.8, 0.1, 1, 0, 0] }) }, { at: 0.48, pose: plus(SHOUTS, { stretch: [0.06, 0.03], hips: [0, 0.08, 0], leftHand: [0, 0.1, 0], rightHand: [0, 0.1, 0] }), through: true }, { at: 0.8, pose: SHOUTS }, { at: 1.3, pose: SHOUTS }, { at: 1.8, pose: GRINS });
const liesDown = along({ at: 0, pose: GRINS }, { at: 0.6, pose: ON_ALL_FOURS, through: true }, { at: 1.15, pose: plus(LIES, { hips: [0, 0.05, 0], head: [0.16, 0, 0], stretch: [0, -0.06], leftHand: [0, 0.13, 0], rightHand: [0, 0.13, 0] }), through: true }, { at: 1.5, pose: LIES });

interface Act {
  /** Seconds until they have done it. After that they only breathe, or go on for as long as it takes. */
  lasts: number;
  pose: (seconds: number) => Pose;
  isBlinking?: boolean;
}
/** In the order of the story. */
export const ACTS = {
  /** Runs in with both arms full, and stops on both heels. */
  arrives: { lasts: 2.1, pose: (seconds) => (seconds < RUN.seconds ? runs(seconds) : stops(seconds - RUN.seconds)), isBlinking: true },
  /** Down to whoever is little, with their hands on their knees. */
  bends: { lasts: 0.95, pose: bendsDown, isBlinking: true },
  /** Both arms, and whatever was in them is everywhere. It leaves them at `ARMS_OPEN`. */
  opens: { lasts: 0.95, pose: throwsOpen },
  /** A very small pigeon goes for a walk, between finger and thumb. */
  tips: { lasts: WADDLE.begins + WADDLE.step * WADDLE.steps, pose: walksPigeon, isBlinking: true },
  kicks: { lasts: 1.95, pose: kicksHard },
  /** Hugs a ball, puts it down in front, and shows whose it is now. It is in their arms from `BALL_IS_HELD` to `BALL_IS_DOWN`. */
  putsDown: { lasts: 3.2, pose: putsDown, isBlinking: true },
  holdsBreath: { lasts: 0.55, pose: (seconds) => plus(along({ at: 0, pose: OFFERS }, { at: 0.24, pose: held(HOLDS_BREATH, { cheeks: [0], mouth: [0.4, 0.5, 0, 1, 0] }), through: true }, { at: 0.55, pose: HOLDS_BREATH })(seconds), { head: [0, Math.sin((seconds / SHAKES.every) * 2) * SHAKES.by, 0], hips: [Math.sin(seconds * 1.6) * 0.03 * smoothstep(0.5, 1.5, seconds), 0, 0] }) },
  /** With a bump, at `BUMP_AT`. */
  sits: { lasts: 1, pose: sitsDown },
  laughs: { lasts: LAUGHS_FOR, pose: (seconds) => mix(SITS, laughs(seconds), smoothstep(0, 0.3, seconds)) },
  shouts: { lasts: 1.8, pose: callsOut },
  /** On their tummy, chin on their hands, feet in the air. */
  lies: { lasts: 1.5, pose: (seconds) => dangling(liesDown(seconds), seconds, smoothstep(1.2, 2.2, seconds)), isBlinking: true },
} as const satisfies Record<string, Act>;
export type ActId = keyof typeof ACTS;
export const ARMS_OPEN = 0.42;
/** From here to there they have the ball. */
export const BALL_IS_HELD = 0.5;
export const BALL_IS_DOWN = 2.25;
export const BUMP_AT = 0.42;
/** Seconds that they take from whatever they did before into what they do next. */
const TURNS_TO = 0.35;

function poseOf(act: ActId, seconds: number): Pose {
  const { pose, isBlinking }: Act = ACTS[act];
  const moved = breathing(pose(seconds), seconds);
  return isBlinking ? blinking(moved, seconds) : moved;
}

// ---- What they are made of ----

/** Points that are worked out anew for every picture. Colours and corners stay. */
class SoftMesh {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.Material>;
  readonly own: THREE.BufferAttribute;
  private readonly position: THREE.BufferAttribute;
  private readonly normal: THREE.BufferAttribute;

  constructor(material: THREE.Material, grids: readonly Grid[]) {
    let points = 0;
    const [uv, own, corners]: [number[], number[], number[]] = [[], [], []];
    for (const grid of grids) {
      grid.start = points;
      points += grid.rows * grid.across;
      for (let row = 0; row < grid.rows; row++) for (let i = 0; i < grid.across; i++) {
        const { r, g, b } = new THREE.Color(grid.color(row, i));
        own.push(r, g, b, 0);
        uv.push(...grid.uv(row, i));
        if (row === 0 || i === 0) continue;
        const at = grid.start + row * grid.across + i;
        const [before, below, both] = [at - 1, at - grid.across, at - grid.across - 1];
        corners.push(...(grid.isPatch ? [both, before, below, below, before, at] : [both, below, before, below, at, before]));
      }
    }
    const geometry = new THREE.BufferGeometry().setIndex(corners);
    this.position = new THREE.BufferAttribute(new Float32Array(points * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.normal = new THREE.BufferAttribute(new Float32Array(points * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.own = new THREE.BufferAttribute(new Float32Array(own), 4);
    geometry.setAttribute("position", this.position).setAttribute("normal", this.normal).setAttribute("aOwn", this.own).setAttribute("uv", new THREE.BufferAttribute(new Float32Array(uv), 2));
    this.mesh = new THREE.Mesh(geometry, material);
    this.mesh.castShadow = this.mesh.receiveShadow = true;
    // It is always where it isn't expected.
    this.mesh.frustumCulled = false;
  }
  set(at: number, point: THREE.Vector3, normal: THREE.Vector3): void {
    this.position.setXYZ(at, point.x, point.y, point.z);
    this.normal.setXYZ(at, normal.x, normal.y, normal.z);
  }
  done(): void {
    this.position.needsUpdate = this.normal.needsUpdate = true;
  }
}
interface Grid {
  start: number;
  /** Its rows go down, and those of a tube go up. */
  readonly isPatch: boolean;
  rows: number;
  across: number;
  color: (row: number, across: number) => THREE.ColorRepresentation;
  uv: (row: number, across: number) => readonly [number, number];
}

/** One slice of something round: where its middle is, which way is on, and how far it reaches to its side and to its front. */
class Slice {
  readonly middle = new THREE.Vector3();
  readonly on = new THREE.Vector3();
  readonly side = new THREE.Vector3();
  readonly front = new THREE.Vector3();
  wide = 0;
  deep = 0;
  /** Makes `side` and `front` stand at right angles to `on`, as near as they can be to what they were. */
  square(): this {
    this.on.normalize();
    this.side.addScaledVector(this.on, -this.side.dot(this.on)).normalize();
    this.front.crossVectors(this.side, this.on);
    return this;
  }
}
const point = new THREE.Vector3();
const facing = new THREE.Vector3();
/** Round things that bend. The first column is at the back, and so is the last. */
class Tube implements Grid {
  start = 0;
  readonly isPatch = false;
  readonly rows: number;
  readonly across: number;
  readonly slices: Slice[];
  readonly color: Grid["color"];
  readonly uv: Grid["uv"];
  constructor(rows: number, sides: number, color: Grid["color"], uv: Grid["uv"] = () => [0, 0]) {
    [this.rows, this.across, this.color, this.uv] = [rows, sides + 1, color, uv];
    this.slices = Array.from({ length: rows }, () => new Slice());
  }
  /** A point on it. `row` may be between two. */
  on(row: number, angle: number, out: number, at: THREE.Vector3, normal: THREE.Vector3): void {
    const low = Math.min(this.rows - 2, Math.floor(row));
    const [one, other, part] = [this.slices[low]!, this.slices[low + 1]!, row - low];
    const [s, c] = [-Math.sin(angle), -Math.cos(angle)];
    const [wide, deep] = [lerp(one.wide, other.wide, part), lerp(one.deep, other.deep, part)];
    at.lerpVectors(one.middle, other.middle, part);
    const slope = (other.wide - one.wide) / Math.max(1e-4, one.middle.distanceTo(other.middle));
    normal.set(0, 0, 0).addScaledVector(one.side, (s * deep * (1 - part))).addScaledVector(other.side, s * deep * part).addScaledVector(one.front, c * wide * (1 - part)).addScaledVector(other.front, c * wide * part);
    normal.normalize().addScaledVector(one.on, -slope).normalize();
    at.addScaledVector(one.side, s * wide * (1 - part)).addScaledVector(other.side, s * wide * part).addScaledVector(one.front, c * deep * (1 - part)).addScaledVector(other.front, c * deep * part).addScaledVector(normal, out);
  }
  write(mesh: SoftMesh): void {
    for (let row = 0; row < this.rows; row++) {
      const slice = this.slices[row]!;
      const [before, after] = [this.slices[Math.max(0, row - 1)]!, this.slices[Math.min(this.rows - 1, row + 1)]!];
      const long = after.middle.distanceTo(before.middle);
      const grows = after.wide - before.wide;
      const slope = Math.hypot(long, grows) < 1e-6 ? 0 : grows / Math.max(long, Math.abs(grows) * 0.05);
      for (let i = 0; i < this.across; i++) {
        const angle = (i / (this.across - 1)) * Math.PI * 2;
        const [s, c] = [-Math.sin(angle), -Math.cos(angle)];
        point.copy(slice.middle).addScaledVector(slice.side, s * slice.wide).addScaledVector(slice.front, c * slice.deep);
        facing.set(0, 0, 0).addScaledVector(slice.side, s * (slice.deep + 1e-4)).addScaledVector(slice.front, c * (slice.wide + 1e-4)).normalize().addScaledVector(slice.on, -slope).normalize();
        mesh.set(this.start + row * this.across + i, point, facing);
      }
    }
  }
}
/** Something that lies on something else: `across` columns of `rows` points. */
class Patch implements Grid {
  start = 0;
  readonly isPatch = true;
  readonly rows: number;
  readonly across: number;
  readonly color: Grid["color"];
  readonly uv: Grid["uv"] = () => [0, 0];
  constructor(rows: number, across: number, color: string) {
    [this.rows, this.across, this.color] = [rows, across, () => color];
  }
  /** `place` puts a point and what it faces, given two shares from -1 to 1, to the side and up. */
  write(mesh: SoftMesh, place: (side: number, up: number) => void): void {
    for (let row = 0; row < this.rows; row++) for (let i = 0; i < this.across; i++) {
      place((i / (this.across - 1)) * 2 - 1, 1 - (row / (this.rows - 1)) * 2);
      mesh.set(this.start + row * this.across + i, point, facing);
    }
  }
}

// ---- The head ----

const HEAD = { wide: 0.6, high: 0.535, deep: 0.55 } as const;
/** The middle of the head, above where the neck ends. */
const HEAD_UP = 0.545;
/** How far it is from the middle of the head to the skin, along a way that is one long. Round, with fat cheeks. */
function skinAt(way: THREE.Vector3): number {
  const { x, y, z } = way;
  const egg = 1 / Math.hypot(x / HEAD.wide, y / HEAD.high, z / HEAD.deep);
  const cheek = Math.exp(-((Math.abs(x) - 0.62) ** 2 + (y + 0.42) ** 2 + (z - 0.6) ** 2) * 5);
  return egg * (1 + cheek * 0.085);
}
/** Somewhere on the face, in radians to their left and up. */
function onFace(left: number, up: number, out: number, at: THREE.Vector3, normal: THREE.Vector3): void {
  at.set(Math.sin(left) * Math.cos(up), Math.sin(up), Math.cos(left) * Math.cos(up));
  const far = skinAt(at);
  normal.set(at.x / HEAD.wide ** 2, at.y / HEAD.high ** 2, at.z / HEAD.deep ** 2).normalize();
  at.multiplyScalar(far).addScaledVector(normal, out);
}
const EYE = { apart: 0.37, up: 0.02, wide: 0.105, high: 0.16 } as const;
const BROW_UP = 0.31;
const CHEEK = { apart: 0.74, up: -0.27, wide: 0.19, high: 0.14 } as const;
const MOUTH = { up: -0.3, wide: 0.44, deep: 0.5, lips: 0.03, under: 0.035 } as const;
const round = (side: number) => Math.sqrt(Math.max(0, 1 - side * side));

/** Eyes, brows, cheeks and mouth, all of it painted on. */
class Face {
  readonly soft: SoftMesh;
  private readonly eyes = [new Patch(5, 11, COLORS.ink), new Patch(5, 11, COLORS.ink)] as const;
  private readonly shines = [new Patch(3, 7, COLORS.teeth), new Patch(3, 7, COLORS.teeth)] as const;
  private readonly brows = [new Patch(3, 9, COLORS.hair), new Patch(3, 9, COLORS.hair)] as const;
  private readonly cheeks = [new Patch(7, 11, COLORS.blush), new Patch(7, 11, COLORS.blush)] as const;
  private readonly lips = new Patch(5, 21, COLORS.ink);
  private readonly inside = new Patch(5, 21, COLORS.mouth);
  private readonly teeth = new Patch(3, 21, COLORS.teeth);
  private readonly gap = new Patch(2, 3, COLORS.mouth);
  private readonly tongue = new Patch(4, 13, COLORS.tongue);
  private readonly tongueOut = new Patch(6, 9, COLORS.tongue);

  constructor(material: THREE.Material) {
    this.soft = new SoftMesh(material, [...this.cheeks, ...this.eyes, ...this.shines, ...this.brows, this.lips, this.inside, this.teeth, this.gap, this.tongue, this.tongueOut]);
    this.soft.mesh.castShadow = false;
  }
  show({ mouth, eyes, brows, cheeks }: Pose): void {
    const { soft } = this;
    const [wide, open, smile, o, tongueOut] = mouth;
    const [, , glad, lookLeft, lookUp] = eyes;
    for (const [i, side] of ([1, -1] as const).entries()) {
      const isOpen = clamp(eyes[i]!, 0, 1.4);
      const [middle, up] = [side * EYE.apart + lookLeft * 0.05, EYE.up + lookUp * 0.05];
      const arch = (along: number) => (1 - Math.min(1, isOpen)) * (glad * 0.11 * (1 - along * along) - 0.03);
      const half = lerp(0.026, EYE.high, Math.min(1, isOpen)) * Math.max(1, isOpen);
      const spread = lerp(1.35, 1, Math.min(1, isOpen));
      this.eyes[i]!.write(soft, (along, high) => onFace(middle + along * EYE.wide * spread, up + arch(along) + high * half * round(along), 0.008, point, facing));
      this.shines[i]!.write(soft, (along, high) => onFace(middle + 0.034 + along * 0.03 * Math.min(1, isOpen), up + half * 0.42 + high * 0.036 * round(along) * smoothstep(0.4, 1, isOpen), 0.012, point, facing));
      const [raised, worry] = [brows[i]!, brows[2]];
      this.brows[i]!.write(soft, (along, high) => onFace(side * EYE.apart + along * 0.13, EYE.up + BROW_UP + raised * 0.07 - along * side * worry * 0.09 + 0.035 * (1 - along * along) + high * 0.026 * round(along * 0.92), 0.012, point, facing));
      const puff = cheeks[0];
      this.cheeks[i]!.write(soft, (along, high) => {
        const up = high * round(along);
        const middle = side * (CHEEK.apart - puff * 0.12);
        onFace(middle + along * CHEEK.wide * (1 + puff * 0.55), CHEEK.up - puff * 0.03 + up * CHEEK.high * (1 + puff * 0.9), 0.004 + puff * 0.15 * Math.sqrt(Math.max(0, 1 - along * along - up * up)), point, facing);
        // A cheek with air in it is half a ball.
        facing.addScaledVector(spare.set(Math.cos(middle) * along, up, 0), puff * 0.7).normalize();
      });
    }
    const half = MOUTH.wide * wide;
    const smiled = (along: number) => MOUTH.up + smile * 0.2 * along * along;
    // Wide eyes over a wide grin: the grin makes room, or it all runs together from the side.
    const widest = clamp(Math.max(eyes[0], eyes[1]), 0, 1.4);
    const drops = Math.max(0, smiled(Math.min(1, EYE.apart / half)) + MOUTH.lips + MOUTH.under - (EYE.up + lookUp * 0.05 - EYE.high * widest)) * smoothstep(0.26, 0.4, half);
    const corner = (along: number) => smiled(along) - drops;
    const upper = (along: number) => corner(along) + o * open * 0.18 * round(along);
    const lower = (along: number) => corner(along) - open * MOUTH.deep * round(along) ** 1.15;
    const span = (top: (along: number) => number, bottom: (along: number) => number, out: number, reach = 1) => (along: number, high: number) => onFace(along * half * reach, lerp(bottom(along * reach), top(along * reach), high * 0.5 + 0.5), out, point, facing);
    const lip = (along: number) => MOUTH.lips * (0.35 + 0.65 * round(along));
    this.lips.write(soft, (along, high) => onFace(along * (half + 0.03), lerp(lower(along) - lip(along), upper(along) + lip(along), high * 0.5 + 0.5), 0.006, point, facing));
    this.inside.write(soft, span(upper, lower, 0.01));
    const bite = (along: number) => Math.max(lower(along), upper(along) - 0.13 * Math.min(1, open * 2.2));
    this.teeth.write(soft, span(upper, bite, 0.014, 0.93));
    // One of them has gone to the tooth fairy.
    this.gap.write(soft, (along, high) => onFace((0.13 + along * 0.055) * half * 2, lerp(bite(0.26), upper(0.26), high * 0.5 + 0.5) - 0.004, 0.018, point, facing));
    const lump = (along: number) => Math.min(bite(along) - 0.02, lower(along) + Math.min(0.2, open * 0.24) * round(along / 0.62));
    this.tongue.write(soft, span((along) => Math.max(lower(along), lump(along)), lower, 0.014, 0.6));
    this.tongueOut.write(soft, (along, high) => onFace(half * 0.62 + along * 0.075 * tongueOut, corner(0.62) - 0.055 * tongueOut + high * 0.085 * round(along) * tongueOut, 0.012 + 0.06 * tongueOut * round(along) * round(high), point, facing));
    soft.done();
  }
}
const spare = new THREE.Vector3();

/** Something round from many ways, each as far out as it says. */
function star(far: (way: THREE.Vector3) => number, across: number, up: number): THREE.BufferGeometry {
  const geometry = new THREE.SphereGeometry(1, across, up);
  const position = geometry.getAttribute("position");
  const way = new THREE.Vector3();
  for (let i = 0; i < position.count; i++) {
    way.fromBufferAttribute(position, i).normalize();
    way.multiplyScalar(far(way));
    position.setXYZ(i, way.x, way.y, way.z);
  }
  geometry.computeVertexNormals();
  // Its first and last points are in one place, and have to face one way.
  const normal = geometry.getAttribute("normal");
  for (let row = 0; row <= up; row++) {
    const [first, last] = [row * (across + 1), row * (across + 1) + across];
    way.fromBufferAttribute(normal, first).add(spare.fromBufferAttribute(normal, last)).normalize();
    for (const i of [first, last]) normal.setXYZ(i, way.x, way.y, way.z);
  }
  return geometry;
}
/** A lock of hair, thick in the middle and pointed at its end. */
function lock(points: readonly Triple[], thick: number, flat = 0.6): THREE.BufferGeometry {
  const [rows, sides] = [8, 7];
  const curve = new THREE.CatmullRomCurve3(points.map((at) => new THREE.Vector3(...at)));
  const geometry = new THREE.CylinderGeometry(1, 1, 1, sides, rows, true);
  const position = geometry.getAttribute("position");
  const slice = new Slice();
  for (let row = 0; row <= rows; row++) {
    const t = row / rows;
    curve.getPoint(t, slice.middle);
    curve.getTangent(t, slice.on);
    slice.side.crossVectors(slice.on, slice.middle);
    slice.square();
    const reach = thick * Math.sin(Math.PI * (0.16 + 0.84 * t ** 0.8)) ** 0.75;
    for (let i = 0; i <= sides; i++) {
      const angle = -(i / sides) * Math.PI * 2;
      point.copy(slice.middle).addScaledVector(slice.side, Math.cos(angle) * reach).addScaledVector(slice.front, Math.sin(angle) * reach * flat);
      position.setXYZ(row * (sides + 1) + i, point.x, point.y, point.z);
    }
  }
  geometry.computeVertexNormals();
  return geometry;
}
/** The same lumps as the shadow has, and more on the side that a shadow doesn't show. */
const LOCKS: readonly { points: readonly Triple[]; thick: number }[] = [
  // Over the forehead, all of it to one side but for one.
  { points: [[-0.1, 0.42, 0.1], [0.06, 0.62, 0.32], [0.3, 0.5, 0.48], [0.5, 0.33, 0.5]], thick: 0.17 },
  { points: [[-0.12, 0.42, 0.1], [-0.02, 0.6, 0.38], [0.14, 0.45, 0.56], [0.3, 0.32, 0.64]], thick: 0.14 },
  { points: [[-0.14, 0.42, 0.08], [-0.16, 0.6, 0.36], [-0.12, 0.44, 0.56], [0.04, 0.33, 0.66]], thick: 0.14 },
  { points: [[-0.14, 0.42, 0.06], [-0.3, 0.56, 0.3], [-0.42, 0.4, 0.42], [-0.5, 0.3, 0.54]], thick: 0.16 },
  // Out over the ears.
  { points: [[0.1, 0.42, 0], [0.46, 0.5, 0.12], [0.66, 0.26, 0.18], [0.86, 0.2, 0.2]], thick: 0.19 },
  { points: [[-0.1, 0.42, 0], [-0.48, 0.48, 0.06], [-0.66, 0.22, 0.12], [-0.8, 0.02, 0.14]], thick: 0.19 },
  { points: [[0.2, 0.38, -0.2], [0.56, 0.26, -0.14], [0.68, -0.04, -0.1], [0.84, -0.18, -0.1]], thick: 0.2 },
  { points: [[-0.2, 0.38, -0.2], [-0.56, 0.24, -0.16], [-0.68, -0.06, -0.14], [-0.88, -0.14, -0.16]], thick: 0.2 },
  // Straight up, whatever anybody does about it.
  { points: [[0.12, 0.4, -0.1], [0.2, 0.66, -0.12], [0.31, 0.76, -0.14], [0.5, 0.78, -0.08]], thick: 0.17 },
  { points: [[-0.04, 0.36, -0.06], [-0.06, 0.66, -0.06], [-0.13, 0.87, -0.06], [-0.28, 1.02, -0.02]], thick: 0.19 },
  { points: [[-0.24, 0.36, -0.1], [-0.36, 0.56, -0.1], [-0.52, 0.65, -0.08], [-0.72, 0.6, 0.0]], thick: 0.18 },
  { points: [[0.3, 0.34, -0.06], [0.5, 0.46, -0.04], [0.66, 0.44, -0.02], [0.86, 0.44, 0.06]], thick: 0.16 },
  // Down the back.
  { points: [[0, 0.4, -0.3], [0.1, 0.3, -0.56], [0.12, -0.1, -0.64], [0.24, -0.36, -0.76]], thick: 0.23 },
  { points: [[0, 0.4, -0.3], [-0.2, 0.3, -0.54], [-0.2, -0.1, -0.62], [-0.32, -0.34, -0.74]], thick: 0.23 },
];
const hairAt = (way: THREE.Vector3) => {
  // Above the forehead and behind the ears.
  const edge = way.y - 0.66 * way.z - 0.05 * way.x - 0.02 + 0.3 * smoothstep(0.1, -0.6, way.z);
  return skinAt(way) * lerp(0.9, 1.09, smoothstep(-0.12, 0.1, edge));
};
const ball = (far: number, x: number, y: number, z: number, [wide, high, deep]: Triple = [1, 1, 1], across = 12, up = 8) => plain(new THREE.SphereGeometry(far, across, up).scale(wide, high, deep).translate(x, y, z));

function head(): Promise<THREE.Group> {
  const bench = new Workbench("the head").add("matt", plain(star(skinAt, 30, 20)), COLORS.skin);
  bench.add("matt", ball(0.072, 0, -0.06, 0.555, [1.1, 0.95, 0.9]), COLORS.nose);
  for (const side of [-1, 1]) bench.add("matt", ball(0.15, side * 0.6, -0.04, 0.02, [0.5, 1, 0.8], 10, 8), COLORS.skin).add("matt", ball(0.09, side * 0.655, -0.04, 0.045, [0.35, 1, 0.8], 8, 6), COLORS.nose);
  return bench.glue();
}
function hair(): Promise<THREE.Group> {
  const bench = new Workbench("the hair").add("matt", plain(star(hairAt, 20, 12)), COLORS.hair);
  for (const { points, thick } of LOCKS) bench.add("matt", plain(lock(points, thick)), COLORS.hair);
  return bench.glue();
}

// ---- Feet ----

const TOES = [[0, 0.092, 0.42], [-0.115, 0.062, 0.4], [-0.195, 0.054, 0.35], [-0.26, 0.048, 0.28]] as const;
/** Its origin is the ankle, and the big toe is on the inside. */
function bareFoot(side: 1 | -1): Promise<THREE.Group> {
  const bench = new Workbench("a bare foot");
  bench.add("matt", plain(new THREE.CapsuleGeometry(0.145, 0.24, 4, 14).scale(1.08, 1, 0.78).rotateX(Math.PI / 2).translate(side * 0.01, -0.06, 0.12)), COLORS.skin);
  bench.add("matt", ball(0.125, 0, -0.01, 0), COLORS.skin);
  for (const [out, size, ahead] of TOES) bench.add("matt", ball(size, side * (0.095 + out) * -1, -0.17 + size * 0.95 + 0.02, ahead, [1, 0.95, 1.05], 8, 6), COLORS.skin);
  return bench.glue();
}
/** The same one, with nobody in it. */
export const emptySock = () => sockFoot(-1, false);
/** Striped, red at its heel and toe, too long for whoever wears it, and with a hole that something looks out of. */
function sockFoot(side: 1 | -1, isWorn = true): Promise<THREE.Group> {
  const bench = new Workbench("a sock");
  const [stripes, starts, ends] = [8, -0.12, 0.56];
  const reach = (z: number) => {
    const ahead = clamp((z - starts) / (ends - starts), 0, 1);
    return Math.sqrt(Math.max(0, 1 - Math.abs(ahead * 2 - 1) ** 3.4)) * lerp(0.15, 0.18, ahead);
  };
  for (let i = 0; i < stripes; i++) {
    const piece = new THREE.CylinderGeometry(1, 1, 1, 16, 2, true);
    const position = piece.getAttribute("position");
    for (let k = 0; k < position.count; k++) {
      const z = lerp(starts, ends, (i + position.getY(k) + 0.5) / stripes);
      const far = reach(z);
      position.setXYZ(k, position.getX(k) * far, Math.max(-0.165, position.getZ(k) * far * 0.88 - 0.03), z);
    }
    piece.computeVertexNormals();
    bench.add("matt", plain(piece), i >= stripes - 2 ? COLORS.toe : i % 2 ? COLORS.stripe : COLORS.sock);
  }
  bench.add("matt", ball(0.15, 0, -0.03, -0.06, [1.02, 0.92, 0.95]), COLORS.toe);
  // The hole is over the big toe, which has come up to have a look.
  const [x, y, z] = [side * -0.075, 0.03, 0.44];
  bench.add("matt", plain(new THREE.TorusGeometry(0.074, 0.02, 5, 12).rotateX(-0.75).translate(x, y, z)), COLORS.hole);
  if (isWorn) bench.add("matt", ball(0.07, 0, 0, 0, [1, 0.95, 1.25]).rotateX(-0.6).translate(x, y + 0.02, z + 0.02), COLORS.skin);
  return bench.glue();
}

// ---- The pyjamas ----

const TILE = 0.62;
/** The middle of the cream star, for cuffs and hem. */
const CREAM_AT = [398 / 512, 1 - 92 / 512] as const;
let pyjamaCloth: THREE.MeshStandardMaterial | undefined;
/** Stars, moons and crumbs of light, on the blue of an evening in summer. */
function pyjamaMaterial(): THREE.MeshStandardMaterial {
  if (pyjamaCloth) return pyjamaCloth;
  const side = 512;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = side;
  const pen = canvas.getContext("2d")!;
  pen.fillStyle = COLORS.cloth;
  pen.fillRect(0, 0, side, side);
  const drawn = (x: number, y: number, draw: () => void) => {
    for (const dx of [-side, 0, side]) for (const dy of [-side, 0, side]) {
      pen.save();
      pen.translate(x + dx, y + dy);
      draw();
      pen.restore();
    }
  };
  const stars = [[118, 120, 58, 0.1, COLORS.star], [372, 372, 62, -0.25, COLORS.star], [398, 92, 34, 0.4, COLORS.cuff]] as const;
  for (const [x, y, size, turn, color] of stars) drawn(x, y, () => {
    pen.fillStyle = pen.strokeStyle = color;
    [pen.lineWidth, pen.lineJoin] = [size * 0.3, "round"];
    pen.beginPath();
    for (let i = 0; i < 10; i++) {
      const [angle, far] = [turn + (i * Math.PI) / 5, (i % 2 ? 0.42 : 0.86) * size];
      pen.lineTo(Math.sin(angle) * far, Math.cos(angle) * far);
    }
    pen.closePath();
    pen.fill();
    pen.stroke();
  });
  drawn(130, 380, () => {
    pen.fillStyle = COLORS.cuff;
    pen.beginPath();
    pen.arc(0, 0, 50, 0.7, 5, false);
    pen.quadraticCurveTo(-30, -2, 38, 32);
    pen.fill();
  });
  for (const [x, y] of [[250, 236], [250, 20], [20, 250], [500, 236], [262, 486]] as const) drawn(x, y, () => {
    pen.fillStyle = COLORS.speck;
    pen.beginPath();
    pen.arc(0, 0, 13, 0, Math.PI * 2);
    pen.fill();
  });
  pyjamaCloth = toySurface("felt", { fuzz: 0.3 });
  pyjamaCloth.map = new THREE.CanvasTexture(canvas);
  pyjamaCloth.map.wrapS = pyjamaCloth.map.wrapT = THREE.RepeatWrapping;
  pyjamaCloth.map.colorSpace = THREE.SRGBColorSpace;
  pyjamaCloth.map.anisotropy = 8;
  return pyjamaCloth;
}

// ---- All of it together ----

const SIDES = ["left", "right"] as const;
type Side = (typeof SIDES)[number];
const SIGN = { left: 1, right: -1 } as const;
const ARM = { upper: 0.44, lower: 0.46 } as const;
const LEG = { upper: 0.37, lower: 0.38 } as const;
/** From the hips to the neck, and how far the jacket hangs below them. */
const BACK = 0.8;
const HEM = 0.17;
const SHOULDER = { out: 0.215, down: 0.19 } as const;
const HIP = { out: 0.19, down: 0.02 } as const;
/** From its hem to the collar, share of the way and half its width. The hem is turned in. */
const JACKET: readonly (readonly [share: number, wide: number])[] = [[0.05, 0.38], [0, 0.45], [0, 0.468], [0.055, 0.468], [0.056, 0.46], [0.14, 0.44], [0.26, 0.41], [0.38, 0.392], [0.5, 0.37], [0.62, 0.34], [0.73, 0.305], [0.82, 0.265], [0.89, 0.22], [0.95, 0.175], [1, 0.15], [1.03, 0.1]];
const HEM_ROWS = 4;
/** The cuff is wider than the sleeve, and open. */
const SLEEVE: readonly (readonly [share: number, wide: number])[] = [[-0.05, 0.1], [0, 0.155], [0.1, 0.168], [0.24, 0.16], [0.4, 0.15], [0.55, 0.146], [0.7, 0.143], [0.85, 0.146], [0.852, 0.166], [0.9, 0.17], [0.98, 0.17], [1, 0.155], [0.97, 0.09]];
const TROUSER: readonly (readonly [share: number, wide: number])[] = [[-0.12, 0.1], [-0.04, 0.17], [0.08, 0.2], [0.22, 0.212], [0.38, 0.208], [0.54, 0.2], [0.68, 0.192], [0.76, 0.19], [0.762, 0.208], [0.8, 0.212], [0.88, 0.21], [0.9, 0.19], [0.86, 0.12]];
/** One leg has come up, or nobody would see the sock. */
const HITCHED = { left: 0.93, right: 0.8 } as const;
const CUFF_ROWS = { sleeve: 8, trouser: 8 } as const;
const ROUND = { jacket: 22, sleeve: 12, trouser: 14, finger: 8, palm: 10 } as const;

const FINGERS = [{ out: -1, long: 0.19 }, { out: 0, long: 0.215 }, { out: 1, long: 0.185 }] as const;
const FINGER = { thick: 0.05, apart: 0.078, starts: 0.185 } as const;
/** How far the back of a finger bends when it makes a fist. */
const FIST = 3.1;
/** What closes a finger: rows from its start to its round end, as shares of its length and thickness. */
const FINGER_ROWS = [[0, 0.9], [0.22, 1], [0.44, 0.98], [0.66, 1.02], [0.84, 0.94], [0.95, 0.66], [1, 0.02]] as const;
const PALM = [[-0.09, 0.07, 0.066], [0, 0.074, 0.066], [0.05, 0.108, 0.078], [0.11, 0.13, 0.082], [0.17, 0.126, 0.074], [0.215, 0.095, 0.055], [0.235, 0.01, 0.01]] as const;
const SHIN = [[0.5, 0.113], [0.62, 0.115], [0.72, 0.115], [0.8, 0.118], [0.88, 0.12], [0.96, 0.122], [1.02, 0.1]] as const;

const euler = new THREE.Euler();
const turned = (quaternion: THREE.Quaternion, [tilt, lean, turn]: Triple) => quaternion.setFromEuler(euler.set(tilt, turn, lean, "YZX"));

interface Limb {
  start: THREE.Vector3;
  joint: THREE.Vector3;
  end: THREE.Vector3;
}
/** Where an elbow or a knee is, if it has to be towards `pole`. Whatever is out of reach is stretched for. */
function bend(limb: Limb, { upper, lower }: { upper: number; lower: number }, pole: Triple): void {
  const { start, joint, end } = limb;
  const way = spare.subVectors(end, start);
  const far = Math.max(1e-3, way.length());
  way.divideScalar(far);
  const stretch = Math.max(1, far / ((upper + lower) * 0.995));
  const [a, b] = [upper * stretch, lower * stretch];
  const reach = clamp(far, Math.abs(a - b) + 1e-3, a + b);
  const share = clamp((a * a - b * b + reach * reach) / (2 * reach), -a, a);
  joint.set(...pole).addScaledVector(way, -joint.dot(way)).normalize();
  joint.multiplyScalar(Math.sqrt(Math.max(0, a * a - share * share))).addScaledVector(way, share).add(start);
}
const [near, far] = [new THREE.Vector3(), new THREE.Vector3()];
/** Along a limb, which has no corners. Past its ends it goes straight on. */
function onLimb({ start, joint, end }: Limb, share: number, at: THREE.Vector3, on: THREE.Vector3): void {
  near.lerpVectors(start, joint, 0.98);
  far.lerpVectors(end, joint, 0.98);
  const t = clamp(share, 0, 1);
  const u = 1 - t;
  at.set(0, 0, 0).addScaledVector(start, u * u * u).addScaledVector(near, 3 * u * u * t).addScaledVector(far, 3 * u * t * t).addScaledVector(end, t * t * t);
  on.set(0, 0, 0).addScaledVector(start, -u * u).addScaledVector(near, u * u - 2 * u * t).addScaledVector(far, 2 * u * t - t * t).addScaledVector(end, t * t).normalize();
  at.addScaledVector(on, (share - t) * start.distanceTo(end));
}

const HAIR_SWINGS = { samples: 6, every: 0.065, dies: 5, speed: 11, by: 0.05, most: 0.16 } as const;

/** What the outline of a sleeve or a leg is drawn round. */
const outline = (tube: Tube, limb: Limb, rows: readonly (readonly [share: number, wide: number])[], side: Triple, scale = 1): void => {
  for (const [i, [share, wide]] of rows.entries()) {
    const slice = tube.slices[i]!;
    onLimb(limb, share, slice.middle, slice.on);
    if (i === 0) slice.side.set(...side);
    else slice.side.copy(tube.slices[i - 1]!.side);
    slice.square();
    slice.wide = slice.deep = wide * scale;
  }
};

export class WholeChild {
  readonly object = new THREE.Group();
  /** What they carry hangs here: the pigeon at `fingertips`, the ball with its middle at `bothHands`, and a heap of toys on the left arm at `armful`. It stays upright, and `armful` turns with the chest. */
  readonly carries: { readonly fingertips: THREE.Object3D; readonly bothHands: THREE.Object3D; readonly armful: THREE.Object3D };
  private readonly cloth: SoftMesh;
  private readonly skin: SoftMesh;
  private readonly face: Face;
  private readonly head = new THREE.Group();
  private readonly hair: THREE.Group;
  private readonly feet: Record<Side, THREE.Group>;
  private readonly sock: THREE.Group;
  private readonly bareRight: THREE.Group;

  private readonly jacket: Tube;
  private readonly sleeves: Record<Side, Tube>;
  private readonly trousers: Record<Side, Tube>;
  private readonly seat: Tube;
  private readonly buttons = Array.from({ length: 3 }, () => new Patch(5, 9, COLORS.button));
  private readonly collar = [new Patch(5, 7, COLORS.cuff), new Patch(5, 7, COLORS.cuff)] as const;
  private readonly pocket = new Patch(4, 5, COLORS.seam);
  private readonly placket = new Patch(9, 2, COLORS.seam);
  private readonly palms: Record<Side, Tube>;
  private readonly fingers: Record<Side, readonly Tube[]>;
  private readonly shins: Record<Side, Tube>;
  private readonly arms: Record<Side, Limb> = { left: limb(), right: limb() };
  private readonly legs: Record<Side, Limb> = { left: limb(), right: limb() };
  private isWearingSock = true;

  static async load(): Promise<WholeChild> {
    const [skull, mop, left, right, sock, matt] = await Promise.all([head(), hair(), bareFoot(1), bareFoot(-1), sockFoot(-1), toyMaterial("matt")]);
    return new WholeChild({ skull, mop, left, right, sock, matt });
  }
  private constructor({ skull, mop, left, right, sock, matt }: Record<"skull" | "mop" | "left" | "right" | "sock", THREE.Group> & { matt: THREE.Material }) {
    const both = <T>(make: (side: Side) => T) => ({ left: make("left"), right: make("right") });
    const printed = () => "#ffffff";
    const wrapped = (rows: readonly (readonly [number, number])[], sides: number, long: number, wide: number, isCuff: (row: number) => boolean): Grid["uv"] => {
      const repeats = Math.max(1, Math.round((wide * Math.PI * 2) / TILE));
      return (row, i) => (isCuff(row) ? CREAM_AT : [(i / sides) * repeats, (rows[row]![0] * long) / TILE]);
    };
    this.jacket = new Tube(JACKET.length, ROUND.jacket, printed, wrapped(JACKET, ROUND.jacket, BACK + HEM, 0.4, (row) => row < HEM_ROWS));
    this.sleeves = both(() => new Tube(SLEEVE.length, ROUND.sleeve, printed, wrapped(SLEEVE, ROUND.sleeve, ARM.upper + ARM.lower, 0.16, (row) => row >= CUFF_ROWS.sleeve)));
    this.trousers = both(() => new Tube(TROUSER.length, ROUND.trouser, printed, wrapped(TROUSER, ROUND.trouser, LEG.upper + LEG.lower, 0.2, (row) => row >= CUFF_ROWS.trouser)));
    this.seat = new Tube(7, ROUND.trouser, printed, (row, i) => [(i / ROUND.trouser) * 4, row * 0.15]);
    this.cloth = new SoftMesh(pyjamaMaterial(), [this.jacket, this.seat, ...Object.values(this.sleeves), ...Object.values(this.trousers)]);
    this.palms = both(() => new Tube(PALM.length, ROUND.palm, () => COLORS.skin));
    this.fingers = both(() => Array.from({ length: 4 }, () => new Tube(FINGER_ROWS.length, ROUND.finger, () => COLORS.skin)));
    this.shins = both(() => new Tube(SHIN.length * 2 - 2, ROUND.palm, () => COLORS.skin));
    this.skin = new SoftMesh(matt, [...SIDES.flatMap((side) => [this.palms[side], ...this.fingers[side], this.shins[side]]), this.placket, this.pocket, ...this.collar, ...this.buttons]);
    this.face = new Face(matt);
    this.hair = mop;
    this.head.add(skull, mop, this.face.soft.mesh);
    [this.sock, this.bareRight] = [sock, right];
    this.feet = { left, right: new THREE.Group().add(sock, right) };
    this.carries = { fingertips: new THREE.Group(), bothHands: new THREE.Group(), armful: new THREE.Group() };
    this.object.add(this.cloth.mesh, this.skin.mesh, this.head, this.feet.left, this.feet.right);
    markMoving(this.object);
    this.object.add(...Object.values(this.carries));
    this.hasSock = true;
    this.show("arrives", ACTS.arrives.lasts);
  }

  /** The sock on their right foot. Without it that foot is as bare as the other. */
  get hasSock(): boolean {
    return this.isWearingSock;
  }
  set hasSock(value: boolean) {
    this.isWearingSock = this.sock.visible = value;
    this.bareRight.visible = !value;
    const { start, rows, across } = this.shins.right;
    for (let row = 0; row < rows; row++) {
      const { r, g, b } = new THREE.Color(!value ? COLORS.skin : Math.floor((row + 1) / 2) % 2 ? COLORS.stripe : COLORS.sock);
      for (let i = 0; i < across; i++) this.skin.own.setXYZ(start + row * across + i, r, g, b);
    }
    this.skin.own.needsUpdate = true;
  }

  /** How they are, so many seconds into an act. `after` is what they did before, if that wasn't what comes before it in the story. */
  show(act: ActId, seconds: number, after?: ActId): void {
    const at = (time: number): Pose => {
      const pose = poseOf(act, time);
      if (after === undefined || time >= TURNS_TO) return pose;
      return mix(poseOf(after, ACTS[after].lasts + time), pose, smoothstep(0, TURNS_TO, time));
    };
    this.hold(at(seconds));
    this.swingHair((earlier) => {
      const pose = at(Math.max(0, seconds - earlier));
      return near.set(...pose.hips).addScaledVector(far.set(-Math.sin(pose.chest[1]), Math.cos(pose.chest[0]), Math.sin(pose.chest[0])), BACK * pose.stretch[0]);
    });
  }
  /** Hair is on a spring. Where it is now comes from how the head has been pushed about just before. */
  private swingHair(headAt: (earlier: number) => THREE.Vector3): void {
    const { samples, every, dies, speed, by, most } = HAIR_SWINGS;
    const path = Array.from({ length: samples + 2 }, (_, i) => headAt(i * every).clone());
    const pushed = new THREE.Vector3();
    for (let i = 0; i < samples; i++) {
      const late = (i + 0.5) * every;
      const share = (Math.exp(-dies * late) * Math.sin(speed * late)) / every;
      pushed.addScaledVector(path[i]!, -share).addScaledVector(path[i + 1]!, 2 * share).addScaledVector(path[i + 2]!, -share);
    }
    pushed.multiplyScalar(by).clampLength(0, most * 2);
    pushed.applyQuaternion(this.head.quaternion.clone().invert());
    this.hair.rotation.set(clamp(pushed.z, -most, most), 0, clamp(-pushed.x, -most, most));
    this.hair.scale.set(1, 1 + clamp(pushed.y, -most, most), 1);
  }

  private hold(pose: Pose): void {
    const [pelvis, chest, middle] = [new THREE.Quaternion(), new THREE.Quaternion(), new THREE.Quaternion()];
    turned(pelvis, pose.pelvis);
    turned(chest, pose.chest);
    middle.slerpQuaternions(pelvis, chest, 0.5);
    const [back, headHigh] = pose.stretch;
    const hips = new THREE.Vector3(...pose.hips);
    const neck = new THREE.Vector3(0, BACK * back, 0).applyQuaternion(middle).add(hips);
    this.placeJacket(hips, neck, pelvis, chest, middle, back);
    this.placeSeat(hips, pelvis);

    turned(this.head.quaternion, pose.head);
    const up = new THREE.Vector3(0, HEAD_UP * headHigh, 0).applyQuaternion(this.head.quaternion);
    this.head.position.copy(neck).add(up);
    const wide = 1 / Math.sqrt(headHigh);
    this.head.scale.set(wide, headHigh, wide);
    this.face.show(pose);

    for (const [i, side] of SIDES.entries()) {
      const sign = SIGN[side];
      const arm = this.arms[side];
      arm.start.set(sign * SHOULDER.out, -SHOULDER.down + pose.shrug[i as 0 | 1], 0).applyQuaternion(chest).add(neck);
      arm.end.set(...pose[`${side}Hand`]);
      bend(arm, ARM, pose[`${side}Elbow`]);
      outline(this.sleeves[side], arm, SLEEVE, [0, 0, 1]);
      this.sleeves[side].write(this.cloth);
      this.placeHand(side, pose);

      const leg = this.legs[side];
      leg.start.set(sign * HIP.out, -HIP.down, 0).applyQuaternion(pelvis).add(hips);
      leg.end.set(...pose[`${side}Foot`]);
      bend(leg, LEG, pose[`${side}Knee`]);
      outline(this.trousers[side], leg, TROUSER.map(([share, wide]) => [share * HITCHED[side], wide] as const), [1, 0, 0]);
      this.trousers[side].write(this.cloth);
      const rings = SHIN.flatMap(([share, thick], k) => (k === 0 || k === SHIN.length - 1 ? [[share, thick] as const] : [[share, thick] as const, [share + 0.002, thick] as const]));
      outline(this.shins[side], leg, rings, [1, 0, 0], side === "right" && this.isWearingSock ? 1.12 : 1);
      this.shins[side].write(this.skin);
      const foot = this.feet[side];
      foot.position.copy(leg.end);
      turned(foot.quaternion, pose[`${side}Sole`]);
    }
    const { bothHands, armful, fingertips } = this.carries;
    bothHands.position.lerpVectors(this.arms.left.end, this.arms.right.end, 0.5);
    armful.rotation.y = pose.chest[2];
    armful.position.set(-0.22, 0.12, -0.05).applyEuler(armful.rotation).add(this.arms.left.end);
    fingertips.position.copy(this.fingers.right[1]!.slices[FINGER_ROWS.length - 2]!.middle);
    this.cloth.done();
    this.skin.done();
  }

  private placeJacket(hips: THREE.Vector3, neck: THREE.Vector3, pelvis: THREE.Quaternion, chest: THREE.Quaternion, middle: THREE.Quaternion, back: number): void {
    const { jacket, skin } = this;
    const low = new THREE.Vector3(0, -HEM, 0).applyQuaternion(pelvis).add(hips);
    const belly = new THREE.Vector3(0, BACK * back * 0.42, 0.03).applyQuaternion(pelvis).add(hips);
    const upper = new THREE.Vector3(0, -BACK * back * 0.36, -0.01).applyQuaternion(chest).add(neck);
    const curve = new THREE.CubicBezierCurve3(low, belly, upper, neck);
    const fat = 1 / Math.sqrt(back);
    for (const [i, [share, wide]] of JACKET.entries()) {
      const slice = jacket.slices[i]!;
      curve.getPoint(clamp(share, 0, 1), slice.middle);
      curve.getTangent(clamp(share, 0, 1), slice.on);
      slice.middle.addScaledVector(slice.on, (share > 1 ? share - 1 : 0) * BACK);
      middle.slerpQuaternions(pelvis, chest, clamp(share, 0, 1));
      slice.side.set(1, 0, 0).applyQuaternion(middle);
      slice.square();
      slice.wide = wide * fat;
      slice.deep = wide * fat * lerp(0.94, 0.86, share);
    }
    jacket.write(this.cloth);
    const row = (share: number) => {
      let i = HEM_ROWS;
      while (i < JACKET.length - 2 && JACKET[i + 1]![0] < share) i++;
      return i + (share - JACKET[i]![0]) / (JACKET[i + 1]![0] - JACKET[i]![0]);
    };
    const front = Math.PI;
    this.placket.write(skin, (along, high) => jacket.on(row(lerp(0.05, 0.92, high * 0.5 + 0.5)), front - 0.06 + along * 0.022, 0.004, point, facing));
    // They have missed a button hole, and nobody has said anything.
    for (const [i, button] of this.buttons.entries()) button.write(skin, (along, high) => jacket.on(row(0.2 + i * 0.24 + high * round(along) * 0.044), front + (i % 2 ? 0.02 : -0.05) + along * (0.125 + i * 0.03), 0.004 + 0.034 * Math.sqrt(Math.max(0, 1 - along * along - (high * round(along)) ** 2)), point, facing));
    this.pocket.write(skin, (along, high) => jacket.on(row(0.56 + high * 0.075), front - 0.62 + along * 0.27 * (high < 0 ? 0.86 : 1), 0.012, point, facing));
    for (const [i, side] of ([1, -1] as const).entries()) this.collar[i]!.write(skin, (along, high) => jacket.on(row(0.905 + high * 0.055 * (1 - 0.35 * along * side) - (along * side < -0.4 ? 0.03 : 0)), front + side * 0.62 + along * 0.56, 0.03 - high * 0.012, point, facing));
  }
  /** Under the jacket, or there would be nothing between their legs. */
  private placeSeat(hips: THREE.Vector3, pelvis: THREE.Quaternion): void {
    const { slices, rows } = this.seat;
    for (const [i, slice] of slices.entries()) {
      const angle = -Math.PI / 2 + (i / (rows - 1)) * Math.PI * 0.8;
      slice.middle.set(0, Math.sin(angle) * 0.24 - 0.02, -0.01).applyQuaternion(pelvis).add(hips);
      slice.on.set(0, 1, 0).applyQuaternion(pelvis);
      slice.side.set(1, 0, 0).applyQuaternion(pelvis);
      slice.square();
      slice.wide = Math.max(0.01, Math.cos(angle)) * 0.36;
      slice.deep = Math.max(0.01, Math.cos(angle)) * 0.33;
    }
    this.seat.write(this.cloth);
  }
  /** Three fingers and a thumb, as the shadow has. */
  private placeHand(side: Side, pose: Pose): void {
    const wrist = this.arms[side];
    const [on, out, up] = [new THREE.Vector3(...pose[`${side}Points`]), new THREE.Vector3(), new THREE.Vector3(...pose[`${side}Back`])];
    const arm = new THREE.Vector3();
    onLimb(wrist, 1, point, arm);
    // A wrist doesn't break: it takes some of the way of the arm along.
    on.addScaledVector(arm, lerp(1, 0.35, Math.min(1, on.length()))).normalize();
    up.addScaledVector(on, -up.dot(on)).normalize();
    out.crossVectors(up, on);
    const inward = -SIGN[side];
    const at = (x: number, y: number, z: number, to: THREE.Vector3) => to.copy(wrist.end).addScaledVector(out, x).addScaledVector(up, y).addScaledVector(on, z);
    const palm = this.palms[side];
    for (const [i, [ahead, wide, deep]] of PALM.entries()) {
      const slice = palm.slices[i]!;
      at(0, 0, ahead, slice.middle);
      slice.on.copy(on);
      slice.side.copy(out);
      slice.square();
      [slice.wide, slice.deep] = [wide, deep];
    }
    palm.write(this.skin);
    const [curl, spread, thumb] = pose[`${side}Fingers`];
    const digit = (tube: Tube, x: number, z: number, long: number, thick: number, aside: number, curls: number, over: number) => {
      const way = new THREE.Vector3();
      let [reached, bentBy] = [0, 0.1 + over];
      at(x, -0.004, z, near);
      for (const [i, [share, size]] of FINGER_ROWS.entries()) {
        const slice = tube.slices[i]!;
        bentBy += (share - reached) * curls;
        way.set(0, 0, 0).addScaledVector(on, Math.cos(bentBy) * Math.cos(aside)).addScaledVector(up, -Math.sin(bentBy)).addScaledVector(out, Math.cos(bentBy) * Math.sin(aside));
        near.addScaledVector(way, (share - reached) * long);
        reached = share;
        slice.middle.copy(near);
        slice.on.copy(way);
        slice.side.copy(out).addScaledVector(on, -Math.sin(aside));
        slice.square();
        slice.wide = slice.deep = thick * size;
      }
      tube.write(this.skin);
    };
    const [first, second, third, last] = this.fingers[side] as [Tube, Tube, Tube, Tube];
    for (const [i, tube] of [first, second, third].entries()) digit(tube, FINGERS[i]!.out * FINGER.apart, FINGER.starts - Math.abs(FINGERS[i]!.out) * 0.012, FINGERS[i]!.long, FINGER.thick, FINGERS[i]!.out * (0.06 + spread * 0.36), curl * FIST, 0);
    digit(last, inward * 0.075, 0.06, 0.2, FINGER.thick * 1.08, inward * lerp(1.05, 0.35, thumb), thumb * 1.2, thumb * 0.55);

  }
  dispose(): void {
    this.object.removeFromParent();
    this.object.traverse((part) => part instanceof THREE.Mesh && (part.geometry as THREE.BufferGeometry).dispose());
  }
}
const limb = (): Limb => ({ start: new THREE.Vector3(), joint: new THREE.Vector3(), end: new THREE.Vector3() });
