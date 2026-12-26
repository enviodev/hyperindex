import * as THREE from "three";
import { smoothstep } from "../../engine/math.ts";
import { belongsOutside } from "../../engine/raytrace-surface.ts";
import { daylightUniforms } from "../../world/daylight.ts";
import { litByHalls } from "../../world/hall-light.ts";
import { LINE_GLSL } from "../../world/line.ts";
import { patch } from "../../world/toys.ts";
import { type Bend, PosedModel } from "./posed-model.ts";
import { barkAt, egg, grown, hollowed, joined, limb, littleTree, NAIL, nailShape, type Part, skinOf, type Skin, strand, type Triple, tuft } from "./giant-shapes.ts";

// The giant, in parts. All of them belong to one body of 45 metres, in metres of the line, so a hall comes up to its
// ankle. Nobody sees all of it, nobody makes any of it larger or smaller, and it has no face and no name.

/** Things in the room are this much smaller than on the line: the eye is at 0.95 there, and at 1.72 on the wagon. */
export const IN_ROOM = 0.95 / 1.72;

export type FootPose = "stands" | "toesUp";
export type HandPose = "flat" | "open" | "pinches" | "hooks" | "scoops" | "fist" | "pushes";
export interface GiantPoses {
  foot: FootPose;
  rightHand: HandPose;
  leftHand: HandPose;
  rightHandInRoom: HandPose;
  /** The one that rubs out its own thumb, and is drawn a blue one. */
  leftHandInRoom: HandPose | "noThumb" | "drawnThumb";
  /** Seen over a wall, or from so far away that all of it is there. */
  figure: "low" | "over" | "stoops";
}

// ---- What it is made of ----

/**
 * Bark with a grain that runs along it. The sun is always behind the giant, so there is an edge of light on the side of
 * the sun, and only a few pixels of it. `vGrain` is a place on the giant however it is held.
 */
const GRAIN = /* glsl */ `
varying vec3 vGrain;
uniform vec3 uSunFrom;
float grainKnot(vec3 p) { return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
float grainAt(vec3 p) {
  vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(grainKnot(i), grainKnot(i + vec3(1, 0, 0)), f.x), mix(grainKnot(i + vec3(0, 1, 0)), grainKnot(i + vec3(1, 1, 0)), f.x), f.y),
    mix(mix(grainKnot(i + vec3(0, 0, 1)), grainKnot(i + vec3(1, 0, 1)), f.x), mix(grainKnot(i + vec3(0, 1, 1)), grainKnot(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
/** Long strokes, none of them thinner than a pixel, and between them finer ones for whoever has a finger right before their eyes. */
float strokes(float grain, float from, float to) {
  float wide = fwidth(grain);
  return smoothstep(from - wide, to + wide, grain) * smoothstep(0.6, 0.2, wide);
}
float barkGrain(vec3 at) {
  float broad = strokes(grainAt(at) * 0.65 + grainAt(at * vec3(2.3, 2.3, 1.6) + 9.0) * 0.35, 0.5, 0.66), fine = strokes(grainAt(at * 5.0 + 4.0), 0.56, 0.7);
  return mix(1.0, 0.6, broad) * mix(1.0, 0.74, fine);
}
float edgeOfLight(vec3 normal, vec3 toEye, vec3 toSun) {
  return pow(1.0 - clamp(dot(normal, toEye), 0.0, 1.0), 3.5) * smoothstep(0.0, 0.8, dot(normal, toSun));
}
const vec3 EDGE_COLOR = vec3(1.0, 0.694, 0.352);
`;
/** How far apart the strokes are across and along a limb. A foot's go up the leg, and a hand's along the arm. */
const STROKES = { up: "vec3(3.4, 0.75, 3.4)", along: "vec3(3.4, 3.4, 0.75)" } as const;
const barks = new Map<keyof typeof STROKES, THREE.MeshStandardMaterial>();
/** Drawn like everything near: with ink, and light in steps. */
function bark(strokes: keyof typeof STROKES): THREE.MeshStandardMaterial {
  let material = barks.get(strokes);
  if (material) return material;
  material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, envMapIntensity: 0.3 });
  litByHalls(material);
  patch(material, `bark ${strokes}`, (shader) => {
    shader.uniforms["uSunFrom"] = daylightUniforms.uSunFrom;
    shader.vertexShader = shader.vertexShader.replace("#include <common>", "#include <common>\nvarying vec3 vGrain;").replace("#include <begin_vertex>", `#include <begin_vertex>\nvGrain = position * ${STROKES[strokes]};`);
    shader.fragmentShader = shader.fragmentShader.replace("#include <common>", `#include <common>\n${GRAIN}`)
      .replace("#include <color_fragment>", "#include <color_fragment>\ndiffuseColor.rgb *= barkGrain(vGrain);")
      .replace("#include <emissivemap_fragment>", "#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb * 0.1 + EDGE_COLOR * 0.9 * edgeOfLight(normal, normalize(vViewPosition), normalize((viewMatrix * vec4(uSunFrom, 0.0)).xyz));")
      // Something of this size is further off than a hall is long, and the air of a hall would make it as pale as the wood.
      .replace("#include <fog_fragment>", "#ifdef USE_FOG\ngl_FragColor.rgb = mix(gl_FragColor.rgb, fogColor, 0.28 * (1.0 - exp(-fogDensity * fogDensity * vFogDepth * vFogDepth)));\n#endif");
  });
  barks.set(strokes, material);
  return material;
}

/** The whole figure is beyond the wall, and there nothing is drawn: it is a dark shape in the haze, with a gold edge and no ink. */
let farBark: THREE.ShaderMaterial | undefined;
const farBarkMaterial = (): THREE.ShaderMaterial => (farBark ??= belongsOutside(new THREE.ShaderMaterial({
  uniforms: daylightUniforms,
  vertexColors: true,
  vertexShader: /* glsl */ `
    ${LINE_GLSL}
    varying vec3 vGrain, vWorld, vFacing, vPaint;
    void main() {
      vec3 onLine = (modelMatrix * vec4(position, 1.0)).xyz;
      vGrain = position * vec3(1.7, 0.45, 1.7); vPaint = color;
      vWorld = bendPoint(onLine);
      vFacing = bendDirection(mat3(modelMatrix) * normal, onLine.z);
      gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    ${GRAIN}
    varying vec3 vWorld, vFacing, vPaint;
    uniform vec3 uForestAir;
    void main() {
      vec3 facing = normalize(vFacing), toEye = normalize(cameraPosition - vWorld);
      float near = exp(-pow(distance(cameraPosition, vWorld) / 40.0, 2.0));
      // Some of the sky from above, and next to nothing from below.
      vec3 seen = vPaint * barkGrain(vGrain) * mix(vec3(0.045, 0.04, 0.035), vec3(0.46, 0.42, 0.34) * (1.0 - 0.55 * near), pow(facing.y * 0.5 + 0.5, 2.0));
      // And a little of the hall's own light, for whatever looks down into it.
      seen += vPaint * vec3(0.15, 0.125, 0.09) * pow(max(dot(facing, toEye), 0.0), 2.0) * (0.7 + 0.3 * facing.y);
      // Right behind a wall it has the lamps under its chin, and the sun all round its edge.
      seen += vPaint * vec3(0.22, 0.15, 0.085) * near * pow(max(dot(facing, normalize(toEye + vec3(-0.5, -0.35, 0.0))), 0.0), 1.5);
      seen += EDGE_COLOR * 3.4 * pow(1.0 - clamp(dot(facing, toEye), 0.0, 1.0), 2.0) * smoothstep(-0.1 - 0.5 * near, 0.7, dot(facing, uSunFrom)) * smoothstep(0.012, 0.03, vPaint.g);
      gl_FragColor = vec4(mix(seen, uForestAir, 1.0 - exp(-pow(distance(cameraPosition, vWorld) / 130.0, 2.0))), 1.0);
    }
  `,
})));

// ---- Joints ----

interface JointPlan<Joint extends string> {
  from: Joint | null;
  at: Triple;
  /** Turned from the one before it: a finger lies along its own z. */
  turn?: number;
  tilt?: number;
}
type Plan<Joint extends string> = Readonly<Record<Joint, JointPlan<Joint>>>;
/** One skin over all of the joints, and whatever grows on it: one thing to draw, however it is held. */
function jointed<Joint extends string, Pose extends string>({ plan, skins, grows, material, carriesAt, poses }: {
  plan: Plan<Joint>;
  skins: readonly Omit<Skin<Joint>, "hangsFrom">[];
  grows: (numberOf: (joint: Joint) => number) => readonly THREE.BufferGeometry[];
  material: THREE.Material;
  carriesAt: readonly [Joint, Triple];
  poses: Record<Pose, Partial<Record<Joint, Bend>>>;
}): PosedModel<Pose> {
  const names = Object.keys(plan) as Joint[];
  const bones = Object.fromEntries(names.map((name) => [name, Object.assign(new THREE.Bone(), { name: `${name}` })])) as Record<Joint, THREE.Bone>;
  const object = new THREE.Group();
  for (const name of names) {
    const { from, at, turn = 0, tilt = 0 } = plan[name];
    bones[name].position.set(...at);
    bones[name].rotation.set(tilt, turn, 0, "YXZ");
    (from === null ? object : bones[from]).add(bones[name]);
  }
  object.updateMatrixWorld(true);
  const hangsFrom = Object.fromEntries(names.map((name) => [name, plan[name].from])) as Record<Joint, Joint | null>;
  const mesh = new THREE.SkinnedMesh(joined([...skins.map((skin) => skinOf({ ...skin, hangsFrom }, names)), ...grows((joint) => names.indexOf(joint))]), material);
  mesh.bind(new THREE.Skeleton(names.map((name) => bones[name])));
  // Where it is depends on how it is held, and nobody asks for that every frame. It is only ever there when it can be seen.
  mesh.frustumCulled = false;
  mesh.castShadow = mesh.receiveShadow = true;
  object.add(mesh);
  const carries = new THREE.Group();
  carries.position.set(...carriesAt[1]);
  bones[carriesAt[0]].add(carries);
  return new PosedModel({ object, carries, joints: bones, poses: poses as Record<Pose, Readonly<Record<string, Bend>>> });
}

// ---- The foot ----

type FootJoint = "leg" | "foot" | "bigToe" | "toes";
/** From the heel to the tips, and how far a toe is behind the one next to it. */
const TOES = [{ x: -1.02, z: 5.05, r: 0.56 }, { x: -0.18, z: 4.98, r: 0.37 }, { x: 0.42, z: 4.7, r: 0.34 }, { x: 0.96, z: 4.3, r: 0.31 }, { x: 1.42, z: 3.82, r: 0.28 }] as const;
const TOES_BEND_AT = 3.3;
const ANKLE: Triple = [0, 2, 0.2];
/** Bare, with the big toe on the left of whoever it comes down before. Its origin is on the ground under the ankle, and its toes are at +z. */
async function foot(): Promise<PosedModel<FootPose>> {
  const part = (joint: FootJoint, melts: number, distance: Part<FootJoint>["distance"]): Part<FootJoint> => ({ joint, melts, distance });
  const parts: Part<FootJoint>[] = [
    part("foot", 0, egg([0.05, 1, -0.55], [1.15, 1.15, 1.1])),
    part("foot", 0.6, limb([0, 2, 0.35], [-0.35, 0.85, 2.9], 1.12, 0.72)),
    part("foot", 0.5, limb([0.2, 1.4, 0.2], [0.75, 0.6, 2.75], 0.95, 0.56)),
    part("foot", 0.4, egg([-0.78, 0.6, 3.1], [0.72, 0.62, 0.8])),
    part("foot", 0.4, egg([0.55, 0.5, 2.9], [0.95, 0.5, 0.75])),
    part("leg", 0.8, limb([0.05, 2.6, -0.1], [0.15, 6.5, -0.4], 1.05, 1.42)),
    part("leg", 0.8, limb([0.15, 6.5, -0.4], [0.45, 11.5, -0.6], 1.42, 1.75)),
    // The knee, and as much of what is above as anybody can look up at.
    part("leg", 0.9, egg([0.45, 12.4, 0.75], [1.3, 1.6, 1.2])),
    part("leg", 1.2, limb([0.45, 11.5, -0.6], [0.9, 25, -1.2], 1.75, 2.9)),
    part("foot", 0.45, egg([-1, 2.75, 0.05], [0.42, 0.42, 0.42])),
    part("foot", 0.45, egg([1.1, 2.5, -0.1], [0.4, 0.4, 0.4])),
    part("leg", 0.6, limb([0, 3, -1.15], [0.1, 7, -1.6], 0.35, 0.5)),
    ...TOES.flatMap(({ x, z, r }, i) => {
      const joint = i === 0 ? "bigToe" : "toes";
      const middle: Triple = [x, r * 1.25, z - 0.27];
      return [part("foot", 0.12, limb([x * 0.94, r, z - 1.4], [x, r * 1.15, z - 1], r * 0.92, r * 0.92)), part(joint, 0.1, limb([x, r * 1.15, z - 1], middle, r * 0.92, r * 0.9)), part(joint, 0.1, limb(middle, [x * 1.02, r * 0.92, z], r * 0.9, r))];
    }),
  ];
  // The ground makes it flat: whatever would be under that is not there.
  const flat = parts.map((one) => ({ ...one, distance: (x: number, y: number, z: number) => Math.max(one.distance(x, y, z), 0.01 - y) }));
  return jointed<FootJoint, FootPose>({
    plan: {
      leg: { from: null, at: [0, 0, 0] },
      foot: { from: "leg", at: ANKLE },
      bigToe: { from: "foot", at: [-1, 0.45 - ANKLE[1], TOES_BEND_AT + 0.75 - ANKLE[2]] },
      toes: { from: "foot", at: [0.6, 0.35 - ANKLE[1], TOES_BEND_AT + 0.25 - ANKLE[2]] },
    },
    skins: [{ parts: flat, folds: 0.16, mesh: [[[-2.8, 0.4], [-2, 0.195], [2, 0.195], [4.4, 0.5]], [[-0.17, 0.195], [3.2, 0.195], [6, 0.45], [12, 0.6], [25, 1.2]], [[-4.6, 0.6], [-1.6, 0.2], [3.6, 0.195], [5.9, 0.17]]], colorAt: (at, up, into) => barkAt(at, up, at[1] > 1.4 ? 0.55 : 0.05, into) }],
    grows: (numberOf) => [
      ...TOES.map(({ x, z, r }, i) => grown(nailShape(r).rotateX(0.62).translate(x * 1.02, r * 1.62, z + r * 0.52), numberOf(i === 0 ? "bigToe" : "toes"), NAIL)),
    ],
    material: bark("up"),
    carriesAt: ["bigToe", [0, 0.72, 0.55]],
    poses: { stands: {}, toesUp: { bigToe: { tilt: -0.5 }, toes: { tilt: -0.34 } } },
  });
}

// ---- The hand ----

const FINGERS = ["fore", "middle", "ring", "little"] as const;
type Finger = (typeof FINGERS)[number];
type Digit = Finger | "thumb" | "drawn";
type HandJoint = "arm" | "wrist" | `${Digit}${1 | 2 | 3}`;
/** `x` is of its knuckle, towards the thumb. The three lengths go up to the tip. */
const DIGITS: Readonly<Record<Finger, { x: number; z: number; fan: number; long: Triple; r: number }>> = {
  fore: { x: 1.42, z: 2.15, fan: 0.17, long: [1.15, 0.85, 0.6], r: 0.42 },
  middle: { x: 0.47, z: 2.25, fan: 0.045, long: [1.26, 0.95, 0.64], r: 0.43 },
  ring: { x: -0.47, z: 2.15, fan: -0.08, long: [1.16, 0.87, 0.6], r: 0.41 },
  little: { x: -1.34, z: 1.85, fan: -0.22, long: [0.92, 0.68, 0.52], r: 0.35 },
};
const THUMB = { at: [1.05, -0.3, 0.75] as Triple, turn: 0.78, tilt: 0.12, long: [1.15, 0.95, 0.66] as Triple, r: 0.52 };
const KNUCKLES_UP = 0.1;
/** Between the tips of thumb and forefinger of the right hand when they pinch, from its wrist. The left one's is at -x. */
export const PINCHES_AT: Triple = [1.36, -1.7, 2.89];
/** Blue was the first crayon that somebody found. */
const DRAWN_THUMB = "#2f6fd0";

/** From one place along a direction that `turn` and `tilt` say, as a joint is turned by them. */
const along = ([x, y, z]: Triple, metres: number, turn: number, tilt: number): Triple => [x + Math.sin(turn) * Math.cos(tilt) * metres, y - Math.sin(tilt) * metres, z + Math.cos(turn) * Math.cos(tilt) * metres];
function digitParts(name: Digit, from: Triple, turn: number, tilt: number, [one, two, three]: Triple, r: number): Part<HandJoint>[] {
  const second = along(from, one, turn, tilt);
  const third = along(second, two, turn, tilt);
  const tip = along(third, three - r * 0.8, turn, tilt);
  return [
    { joint: `${name}1`, melts: 0.14, distance: limb(from, second, r * 1.06, r * 0.98) },
    // Knobs, as old branches have them.
    { joint: `${name}2`, melts: 0.12, distance: egg([second[0], second[1] + 0.05, second[2]], [r * 1.08, r * 1.06, r * 1.08]) },
    { joint: `${name}2`, melts: 0.12, distance: limb(second, third, r * 0.97, r * 0.92) },
    { joint: `${name}3`, melts: 0.1, distance: egg([third[0], third[1] + 0.03, third[2]], [r * 1, r * 0.98, r * 1]) },
    { joint: `${name}3`, melts: 0.1, distance: limb(third, tip, r * 0.92, r * 0.8) },
  ];
}

type Fold = readonly [knuckle: number, middle: number, tip: number];
/**
 * Palm down, fingers to +z. Its origin is the wrist, and the arm goes back from there. The right one has its thumb at +x.
 * `drawn` is a second thumb in blue, for somebody who has rubbed out the first.
 */
async function hand<Pose extends string>(side: 1 | -1, more: (bends: { thumbGone: Partial<Record<HandJoint, Bend>>; drawnGone: Partial<Record<HandJoint, Bend>>; flat: Partial<Record<HandJoint, Bend>> }) => Record<Pose, Partial<Record<HandJoint, Bend>>>, hasDrawn = false): Promise<PosedModel<HandPose | Pose>> {
  const aside = ([x, y, z]: Triple): Triple => [x * side, y, z];
  const knuckle = (finger: Finger): Triple => aside([DIGITS[finger].x, KNUCKLES_UP, DIGITS[finger].z]);
  const digits = FINGERS.map((name) => ({ name, at: knuckle(name), turn: DIGITS[name].fan * side, tilt: 0, long: DIGITS[name].long, r: DIGITS[name].r }));
  const thumbAt = { at: aside(THUMB.at), turn: THUMB.turn * side, tilt: THUMB.tilt, long: THUMB.long, r: THUMB.r };
  const thumb = { name: "thumb" as Digit, ...thumbAt };
  const all = [...digits, thumb, ...(hasDrawn ? [{ ...thumb, name: "drawn" as const, r: THUMB.r * 1.06 }] : [])];
  const palm: Part<HandJoint>[] = [
    { joint: "arm", melts: 0, distance: limb([0.28 * side, 0, 0.1], [0.3 * side, 0, -12.6], 0.72, 1.35) },
    { joint: "arm", melts: 0.6, distance: limb([-0.32 * side, 0, 0.1], [-0.25 * side, -0.1, -12.6], 0.66, 1.3) },
    ...FINGERS.map((name): Part<HandJoint> => ({ joint: "wrist", melts: name === "fore" ? 0.6 : 0.5, distance: limb(aside([DIGITS[name].x * 0.42, 0, 0.35]), knuckle(name), 0.68, DIGITS[name].r * 1.1) })),
    // The ball of the thumb, and what is across from it.
    { joint: "wrist", melts: 0.5, distance: limb(aside([0.55, -0.32, 0.4]), aside([1.15, -0.4, 1.25]), 0.55, 0.6) },
    { joint: "wrist", melts: 0.4, distance: limb(aside([-0.7, -0.3, 0.5]), aside([-1.1, -0.3, 1.6]), 0.48, 0.5) },
  ];
  const plan: Record<string, JointPlan<HandJoint>> = { arm: { from: null, at: [0, 0, 0] }, wrist: { from: "arm", at: [0, 0, 0] } };
  for (const { name, at, turn, tilt, long } of all) {
    plan[`${name}1`] = { from: "wrist", at, turn, tilt };
    plan[`${name}2`] = { from: `${name}1`, at: [0, 0, long[0]] };
    plan[`${name}3`] = { from: `${name}2`, at: [0, 0, long[1]] };
  }
  const nails = ({ name, at, turn, tilt, long, r }: (typeof all)[number], numberOf: (joint: HandJoint) => number, color: string) =>
    grown(nailShape(r).rotateX(0.1).rotateX(tilt).rotateY(turn).translate(...along([at[0], at[1] + r * 0.83, at[2]], long[0] + long[1] + long[2] - r * 1.05, turn, tilt)), numberOf(`${name}3`), color);

  /** The same for each finger, or one after the other from the forefinger on. */
  const folded = (...folds: readonly Fold[]) => Object.fromEntries(FINGERS.flatMap((name, i) => (folds[i] ?? folds.at(-1)!).map((tilt, j) => [`${name}${j + 1}`, { tilt }]))) as Partial<Record<HandJoint, Bend>>;
  const spread = (share: number) => (bends: Partial<Record<HandJoint, Bend>>) => ({ ...bends, ...Object.fromEntries(FINGERS.map((name) => [`${name}1`, { ...bends[`${name}1`], turn: DIGITS[name].fan * share * side }])) });
  const thumbs = (first: Bend, middle: number, tip: number): Partial<Record<HandJoint, Bend>> => ({ thumb1: { ...first, turn: (first.turn ?? 0) * side, lean: (first.lean ?? 0) * side }, thumb2: { turn: -middle * side }, thumb3: { turn: -tip * side } });
  const close = spread(-0.75);
  const none: Bend = { size: [0.001, 0.001, 0.001] };
  const drawnGone: Partial<Record<HandJoint, Bend>> = hasDrawn ? { drawn1: none } : {};
  const flat = { ...close(folded([0.03, 0.05, 0.05])), ...thumbs({ turn: -0.2 }, 0.12, 0.1) };
  const poses: Record<HandPose, Partial<Record<HandJoint, Bend>>> = {
    flat,
    open: { ...spread(1)(folded([-0.12, 0.1, 0.08])), ...thumbs({ turn: 0.28 }, -0.05, -0.05) },
    pinches: { ...folded([0.72, 0.62, 0.42], [0.62, 0.72, 0.5], [0.42, 0.62, 0.45], [0.25, 0.5, 0.4]), ...thumbs({ tilt: 0.54, turn: -0.52 }, 0.25, 0.175) },
    // Over the top of a wall: the knuckles stay behind it, and the tips hang down before it.
    hooks: { ...folded([-0.42, 0.95, 0.95], [-0.42, 1.0, 1.0], [-0.42, 0.95, 0.98], [-0.38, 0.9, 0.9]), ...thumbs({ tilt: 0.35, turn: -0.35 }, 0.2, 0.2) },
    scoops: { ...close(folded([0.2, 0.34, 0.3], [0.24, 0.38, 0.3], [0.26, 0.38, 0.3], [0.3, 0.4, 0.3])), ...thumbs({ tilt: 0.25, turn: -0.25 }, 0.25, 0.2) },
    fist: { ...close(folded([1.45, 1.7, 1.05])), ...thumbs({ tilt: 0.95, turn: -0.62 }, 0.75, 0.55) },
    pushes: { ...folded([0.12, 0.2, 0.16], [0.95, 1.1, 0.7], [1.1, 1.15, 0.75], [1.05, 1.1, 0.7]), ...thumbs({ tilt: 0.55, turn: -0.5 }, 0.4, 0.3) },
  };
  const gone = Object.fromEntries(Object.entries(poses).map(([name, bends]) => [name, { ...drawnGone, ...bends }])) as typeof poses;
  const mesh = [[[-3.9, 0.2], [-1.9, 0.148], [1.9, 0.148], [3.9, 0.2]], [[-1.75, 0.3], [-1.3, 0.148], [0.75, 0.148], [1.75, 0.3]], [[-12, 0.7], [-3, 0.5], [0.4, 0.17], [2, 0.148], [5.2, 0.148]]] as const satisfies Skin<HandJoint>["mesh"];
  return jointed<HandJoint, HandPose | Pose>({
    plan: plan as Plan<HandJoint>,
    skins: [
      { parts: [...palm, ...[...digits, thumb].flatMap(({ name, at, turn, tilt, long, r }) => digitParts(name, at, turn, tilt, long, r))], folds: 0.13, mesh, colorAt: (at, up, into) => barkAt(at, up, at[2] < 0.5 ? 0.7 : 0.35, into) },
      ...(hasDrawn ? [{ parts: digitParts("drawn", thumbAt.at, thumbAt.turn, thumbAt.tilt, thumbAt.long, THUMB.r * 1.06), folds: 0.13, mesh: [[[-3.9, 0.17], [3.9, 0.17]], [[-1.3, 0.17], [0.7, 0.17]], [[0, 0.17], [4, 0.17]]] as const, colorAt: (_: Triple, __: number, into: THREE.Color) => into.set(DRAWN_THUMB) }] : []),
    ],
    grows: (numberOf) => [
      ...all.map((digit) => nails(digit, numberOf, digit.name === "drawn" ? "#7fa6e4" : NAIL)),
      ...FINGERS.map((name, i) => tuft([knuckle(name)[0], KNUCKLES_UP + DIGITS[name].r * 1.02, knuckle(name)[2] - 0.15], [0.34, 0, 0.4, 0.26][i]! || 0.2, numberOf("wrist"), i * 3 + 1)),
      tuft([0.5 * side, 0.72, -0.9], 0.45, numberOf("arm"), 4),
    ],
    material: bark("along"),
    carriesAt: ["wrist", aside(PINCHES_AT)],
    poses: { ...gone, ...more({ thumbGone: { thumb1: none }, drawnGone, flat }) },
  });
}
const nothingMore = () => ({});
/** The only size but the giant's own that there is. */
async function inRoom<Pose extends string>(making: Promise<PosedModel<Pose>>): Promise<PosedModel<Pose>> {
  const model = await making;
  model.object.scale.setScalar(IN_ROOM);
  return model;
}

// ---- All of it, from far away ----

/** Under the chin, over the ground. */
export const CHIN_AT = 38.6;
/** Where the shade lies under the brow, from one temple to the other: two that go into each other. There is nothing in it. */
const HOLLOWS = ([[-0.95, 2.72, 2.55], [0.95, 2.72, 2.55]] as const).map((at) => egg(at, [1.08, 0.46, 1.5]));
/** Its head has broken off like an old trunk. One branch is left of what grew there, and stumps. */
const SNAGS = [
  [[-0.7, 4.5, -0.4], [-1.9, 7.9, -0.8], 0.95, 0.38],
  [[-1.35, 6.2, -0.6], [-0.2, 8, -0.9], 0.5, 0.22],
  [[-1.6, 6.9, -0.7], [-3, 7.7, -0.9], 0.36, 0.16],
  [[0.6, 4.7, -0.4], [1, 6, -0.8], 0.9, 0.5],
  [[1.4, 4.2, -0.6], [2.2, 5.3, -1], 0.75, 0.4],
] as const;
/** A brow, a shade under it, and a jaw like the foot of a cliff: no eyes, no nose and no mouth. Everything it is hangs forward, for it is always looking down. */
const SKULL = {
  bones: [
    { melts: 0, distance: egg([0, 3.5, -0.5], [2.2, 2, 2.7]) },
    { melts: 0.8, distance: egg([0, 1.95, 0.75], [1.95, 1.9, 1.75]) },
    { melts: 0.5, distance: egg([-1.4, 1.75, 1.15], [0.85, 0.75, 0.95]) },
    { melts: 0.5, distance: egg([1.4, 1.75, 1.15], [0.85, 0.75, 0.95]) },
  ],
  over: [
    { melts: 0.8, distance: limb([-2.05, 3.55, 0.9], [-0.2, 3.3, 2.5], 0.6, 0.72) },
    { melts: 0.8, distance: limb([0.2, 3.3, 2.5], [2.05, 3.55, 0.9], 0.72, 0.6) },
    { melts: 1, distance: limb([-1.95, 1.35, -0.1], [-1.25, 0.35, 1.8], 0.8, 0.7) },
    { melts: 1, distance: limb([1.95, 1.35, -0.1], [1.25, 0.35, 1.8], 0.8, 0.7) },
    { melts: 1, distance: limb([-1.1, 0.35, 1.9], [1.1, 0.35, 1.9], 0.7, 0.7) },
  ],
} as const;
/**
 * Something that has stood in the wood for so long that moss hangs from its head. Its origin is under the chin, and it looks
 * to +z. Close by it is only ever a head and shoulders over a wall, and all of it is only ever seen a long way off.
 */
async function figure(): Promise<PosedModel<GiantPoses["figure"]>> {
  type Joint = "body" | "head";
  const both = (melts: number, distanceAt: (side: 1 | -1) => Part<Joint>["distance"]): Part<Joint>[] => ([-1, 1] as const).map((side) => ({ joint: "body", melts, distance: distanceAt(side) }));
  const skull: Part<Joint>[] = [
    ...SKULL.bones.map(({ melts, distance }): Part<Joint> => ({ joint: "head", melts, distance: hollowed(distance, HOLLOWS) })),
    ...SNAGS.map(([from, to, thick, thin]): Part<Joint> => ({ joint: "head", melts: 0.7, distance: limb(from, to, thick, thin) })),
    ...SKULL.over.map((one): Part<Joint> => ({ joint: "head", ...one })),
  ];
  const body: Part<Joint>[] = [
    { joint: "body", melts: 0, distance: limb([0, -5, -1.7], [0, -11.5, -1.9], 4.1, 3.6) },
    ...both(1.2, (side) => limb([side * 2.4, -3.8, -1.9], [side * 2.2, -10.5, -1.9], 2.6, 2.1)),
    { joint: "body", melts: 1.5, distance: limb([0, -11.5, -1.9], [0, -18, -1.6], 3.6, 3.4) },
    { joint: "body", melts: 1.2, distance: limb([0, -1.6, -1.6], [0, 1.9, -0.8], 2, 1.5) },
    ...both(1.4, (side) => limb([side * 0.9, 1, -2.1], [side * 5.2, -1.1, -1.7], 1.35, 1.75)),
    ...both(1.1, (side) => egg([side * 5.9, -1.9, -1.5], [1.9, 2.1, 1.9])),
    ...both(1, (side) => limb([side * 6.6, -3, -1.4], [side * 8, -15.5, -1.1], 1.8, 1.25)),
    ...both(0.7, (side) => limb([side * 8, -15.5, -1.1], [side * 7.6, -28, 0.6], 1.5, 1.15)),
    ...both(0.6, (side) => egg([side * 7.4, -30.8, 0.9], [1.35, 2.9, 1.7])),
    ...both(1.2, (side) => limb([side * 2, -18.5, -1.6], [side * 2.7, -28.6, -1.1], 2.9, 1.8)),
    ...both(0.8, (side) => limb([side * 2.7, -28.6, -1.1], [side * 2.8, -37, -1.7], 1.85, 1.2)),
    ...both(0.6, (side) => limb([side * 2.8, -37.7, -1.4], [side * 3.1, -38, 2.9], 0.95, 0.65)),
  ];
  const mossy = (at: Triple, up: number, into: THREE.Color) => barkAt([at[0] * 0.7, at[1] * 0.7, at[2] * 0.7], up, 0.9, into);
  const shaded = (at: Triple, up: number, into: THREE.Color) => mossy(at, up, into).multiplyScalar(0.12 + 0.88 * smoothstep(-0.05, 0.22, Math.min(...HOLLOWS.map((hollow) => hollow(...at)))));
  // Two shapes that go into each other, as each of them turns as one.
  const joints = ["body", "head"] as const;
  const hangsFrom = { body: null, head: "body" } as const;
  const [object, neck] = [new THREE.Group(), new THREE.Group()];
  neck.position.set(0, 0.6, -1);
  const shapes = [
    joined([
      skinOf({ parts: body, hangsFrom, folds: 1, mesh: [[[-9.8, 0.76], [9.8, 0.76]], [[-39.4, 1.2], [-8, 1.1], [-4, 0.6], [3.9, 0.5]], [[-6, 0.7], [4.2, 0.7]]], colorAt: mossy }, joints),
      littleTree([5.2, 0.6, -1.5], 1.5, 0, 2),
      // What hangs from its arms and its sides, so that nobody takes it for a man, however far off it stands.
      ...Array.from({ length: 72 }, (_, i) => {
        const [side, down, more] = [i % 2 ? 1 : -1, (i * 0.618034) % 1, (i * 0.7549) % 1];
        const isArm = i % 4 < 3;
        return strand([side * (isArm ? 8.1 + 0.4 * more : 3 + 0.8 * more), (isArm ? -3.5 : -7) - down * (isArm ? 22 : 13), -1.4], [side * (0.9 + more), -2.4 - 3 * more, 0], 0.6, 0);
      }),
      ...Array.from({ length: 34 }, (_, i) => {
        const [side, along] = [i % 2 ? 1 : -1, ((i * 0.618034) % 1)];
        return strand([side * (2.4 + along * 4.8), 0.9 - along * 1.5, -1.9 + ((i * 0.37) % 1) * 1.7], [side * (0.2 + 0.7 * along), -1.6 - ((i * 0.73) % 1) * 2.8, 0.35], 0.3, 0);
      }),
    ]),
    joined([
      skinOf({ parts: skull, hangsFrom, folds: 1, mesh: [[[-3.6, 0.32], [3.2, 0.32]], [[-0.5, 0.3], [4.6, 0.32], [8.6, 0.36]], [[-3.7, 0.46], [0, 0.33], [3.9, 0.27]]], colorAt: shaded }, joints),
      // Moss only down its back: its jaw and its neck have to stand against the light.
      ...Array.from({ length: 36 }, (_, i) => {
        const [around, up] = [(i * 0.618034) % 1, 0.04 + 0.9 * ((i * 0.381966 + 0.2) % 1)];
        const turn = (0.62 + 0.76 * around) * Math.PI;
        const [out, high] = [Math.cos(up * Math.PI / 2), Math.sin(up * Math.PI / 2)];
        const long = 1.5 + (i % 9 === 0 ? 2.6 : 1.1) * ((i * 0.7549) % 1);
        return strand([Math.sin(turn) * out * 2.06, 3.35 + high * 1.66, -0.5 + Math.cos(turn) * out * 2.6], [Math.sin(turn) * (0.12 + 0.9 * high), -long, Math.cos(turn) * (0.3 + 0.7 * high)], 0.3, 1);
      }),
    ]).translate(0, -0.6, 1),
  ];
  const material = farBarkMaterial();
  for (const [i, shape] of shapes.entries()) {
    const mesh = new THREE.Mesh(shape, material);
    // Before the wood that is behind it, and after the wall that hides most of it.
    mesh.renderOrder = 6;
    // Its shader follows the line by itself.
    mesh.userData["unbent"] = true;
    mesh.frustumCulled = false;
    (i === 0 ? object : neck).add(mesh);
  }
  object.add(neck);
  const carries = new THREE.Group();
  neck.add(carries);
  return new PosedModel({ object, carries, joints: { head: neck }, poses: { over: { head: { tilt: 0.52, lean: 0.07, turn: -0.12, by: [0, -0.3, 0.5] } }, low: { head: { tilt: 0.5, by: [0, -0.5, 0.4] } }, stoops: { head: { tilt: 0.4, lean: 0.05, turn: 0.1, by: [0, -2.7, 1.4] } } } });
}

/** All there is of it. */
export const THE_GIANT = {
  foot,
  rightHand: () => hand(1, nothingMore),
  leftHand: () => hand(-1, nothingMore),
  rightHandInRoom: () => inRoom(hand(1, nothingMore)),
  leftHandInRoom: () => inRoom(hand(-1, ({ thumbGone, drawnGone, flat }) => ({ noThumb: { ...flat, ...thumbGone, ...drawnGone }, drawnThumb: { ...flat, ...thumbGone } }), true)),
  figure,
} satisfies { readonly [Part in keyof GiantPoses]: () => Promise<PosedModel<GiantPoses[Part]>> };

// ---- When it comes ----

/** Seconds that it takes the shade to come, and to go. Evenly, once, and always before the giant itself. */
export const SHADE = { comes: 1.4, goes: 2 } as const;
/** From 0 to 1: how much of the light the giant stands in, at a moment. Work it out from the time and give it to `gfx.shade`. */
export const shadeAt = (moment: number, from: number, until = Infinity): number => {
  const ease = (t: number) => { const share = Math.min(1, Math.max(0, t)); return share * share * (3 - 2 * share); };
  return Math.min(ease((moment - from) / SHADE.comes), 1 - ease((moment - until) / SHADE.goes));
};
/** Seconds from one of its steps to the next. Something 26 times as large takes five times as long. */
export const STEP_SECONDS = 2.8;
