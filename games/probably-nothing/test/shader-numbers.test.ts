import * as THREE from "three";
import { beforeAll, expect, test } from "vitest";
import { LENS_SHADER } from "../src/engine/gfx.ts";
import { COMBINE } from "../src/engine/raytrace-shaders.ts";
import { lightWay, HOURS } from "../src/world/daylight-hours.ts";
import { hallLamps } from "../src/world/hall-light.ts";
import { SUNLIGHT_FRAGMENT } from "../src/world/daylight-shaders.ts";
import { type Dot, LightOnPaper, lens, lightOf, readShaders, type Rgb, type Shaders } from "./light/lens-on-paper.ts";
import { litSurface } from "./light/shader-text.ts";
import { openWorld, SCREENS } from "./model/world.ts";

// The ledger of light runs the shaders themselves, so there is no copy that could be forgotten. What is left to watch is that the ledger feels every
// number in them: one that could be changed without anybody noticing is found here, and is either looked at or named with the reason.

const { text: SURFACE } = litSurface({ hemispheres: 2, points: 1 });
interface Part {
  shader: string;
  /** Where its text begins, up to its opening bracket or to `to`. */
  from: string;
  to?: string;
  /** In the order in which they are there. */
  numbers: string;
  unfelt?: { numbers: string; because: string };
}
const PARTS: Record<string, Part> = {
  "film": { shader: LENS_SHADER.fragmentShader, from: "vec3 film(vec3 x) {", numbers: "0.22 0.03 0.002 0.22 0.3 0.06 0.0333" },
  "lens": { shader: LENS_SHADER.fragmentShader, from: "void main() {", numbers: "0.5 0.0 8.0 1.0 0.12 0.6 0.3 0.55 0.15 1e-5 7.0 1.0 2.5 2.5 1.0 0.4 0.0 1.0 12.92 1.055 1.0 2.4 0.055 0.0031308 0.3 0.59 0.11 0.022 0.012 0.010 1.0 1.0 0.0 0.08 1.0 1.025 1.0 0.955 0.1 0.8 1.14 0.93 1.0 0.98 913.0 0.5 1.0 0.8 0.0 0.1 0.02 1.0", unfelt: { numbers: "0.5 0.0 0.12 0.6 1e-5 0.93 1.0 0.98 913.0 0.5 1.0 0.8 0.0 0.1 0.02 1.0", because: "The middle of the picture, where its corners aren't dark, without grain and in colour." } },
  "steps of light": { shader: SURFACE, from: "float onePixel = 0.5 * fwidth( facesLight );", to: "smoothstep( 0.4 - onePixel, 0.5 + onePixel, facesLight );", numbers: "0.5 0.5 0.07 0.4 0.4 0.5", unfelt: { numbers: "0.5", because: "How wide a pixel is: here nothing changes from one to the next." } },
  "a shine": { shader: SURFACE, from: "float shine = specularBRDF.g", to: "* 0.32;", numbers: "3.0 0.5 0.75 0.62 0.4 0.32" },
  "how colour is kept": { shader: SURFACE, from: "vec4 keepDrawn(vec3 color, float nearness) {", numbers: "0.0 4.0 1.0" },
  "paint and shares of light": { shader: SURFACE, from: "float ambientShare = clamp(", to: "ambientShare * 0.49);", numbers: "0.3 0.6 0.1 0.3 0.6 0.1 1e-5 0.0 1.0 1.0 0.6 0.0 1.0 0.49", unfelt: { numbers: "1e-5 0.0 1.0 1.0 0.6 1.0", because: "Limits that nothing here goes past, and the shade that is painted into a texture." } },
  "lamps of the halls": { shader: SURFACE, from: "if (uHallsOn > 0.5) {", numbers: "0.5 13.0 128.0 0.0 0.0 0.5 13.0 0.001 0.001 0.0 3.05 0.0 0.05 1.0 0.02 0.42 0.0 0.35 0.0 0.0", unfelt: { numbers: "0.5 13.0 128.0 0.001 0.001 0.35 0.0", because: "Whether there are halls and a lamp in this one, and which one it is, and whether a scene has one. Nothing but a lampshade is nearer to a lamp than the last but one." } },
  "lamps over scenes": { shader: SURFACE, from: "vec3 lightOfStage(vec3 toStage, float side) {", numbers: "0.2639 0.7037 0.6597 0.001 1.00000 0.71569 0.42327 4.2000 1.6000 0.6000 0.8500 0.35", unfelt: { numbers: "0.001 0.35", because: "Limits, for whatever touches the lamp." } },
  "what walls pass on": { shader: SURFACE, from: "Bounce hallBounceAt(vec3 fromLamp, vec3 normal, vec3 mirrored, int light) {", numbers: "0.25 3.6000 0.0000 19.5000 7.2000 4.5000 39.0000 0.03571 0.96429 2.0 1.00", unfelt: { numbers: "0.03571 0.96429", because: "The outermost half of a probe, which is behind the wall." } },
  "which way it comes from": { shader: SURFACE, from: "float bounceFacing(vec3 lean, vec3 direction) {", numbers: "0.95 0.5 0.5 0.0001 1.0 2.0 1.0 1.0 1.0 1.0 0.0001", unfelt: { numbers: "0.95 0.0001 0.0001", because: "Limits that nothing here goes past." } },
  "how colour is read back": { shader: COMBINE, from: "vec3 drawnColor(vec3 kept) {", numbers: "1.0 0.002 0.25", unfelt: { numbers: "0.002", because: "Only keeps what is white from being divided by nothing." } },
  "how the share of light is read back": { shader: COMBINE, from: "float ambientShareOf(float packed) {", numbers: "0.0 0.5 0.0 0.49", unfelt: { numbers: "0.0 0.5", because: "Whether the dot moves by itself, which is asked for another half: nothing here does." } },
  "how bright a colour is": { shader: COMBINE, from: "float luminanceOf(vec3 color) {", numbers: "0.2126 0.7152 0.0722" },
  "fog": { shader: COMBINE, from: "float throughFog(float depth) {", numbers: "0.0 2.0 0.0 1.0 1.0", unfelt: { numbers: "0.0 1.0 1.0", because: "The other kind of fog is in no ride." } },
  "glare": { shader: COMBINE, from: "vec3 withoutGlare(vec3 color) {", numbers: "1.5 0.0 1.0 2.0 1e-4", unfelt: { numbers: "1e-4", because: "Only keeps what is black from being divided by nothing." } },
  "putting it together": { shader: COMBINE, from: "void main() {", numbers: "1.0 0.0 0.004 0.0 0.0 0.0 1.0 0.5 0.0 0.0 0.0 1.0 1.0 0.02 0.02 0.02 1e-4 0.0 4.0 0.02 1.0 0.0 1.0 1.0 0.0275 0.572 0.022 1.0 0.0425 1.04 0.04 9.28 1.04 1.04 0.04 1.0 0.45 1.0 0.55 0.8 1.0 0.5 0.02 1.0 0.04 0.42 1.0 1.0 1.04 0.92 1.42 0.5 0.3 1.0 1.0 0.4 0.32 0.32 0.0035 0.0018 0.0015 1.0 1.12 1.0 0.5 0.5", unfelt: { numbers: "1.0 0.004 0.0 0.0 0.0 1.0 0.5 1.0 1.0 0.02 0.02 0.02 1e-4 0.0 4.0 0.02 1.0 0.0 1.0 0.5 0.5 0.3 1.0 0.4 0.32 0.32 0.0035 0.0018 0.0015 1.12 1.0 0.5 0.5", because: "Ink, what a ray's half as large picture is joined with where two things meet, what is only shown to whoever looks for a mistake, and limits." } },
  "paint in the sun": { shader: SUNLIGHT_FRAGMENT, from: "vec3 sunlitPaint( vec3 paint ) {", numbers: "0.3 0.015 0.06 1e-4 1.0 0.3 1.0 1e-4 1.0 0.7 0.4 0.8", unfelt: { numbers: "1e-4 1e-4", because: "Only keep what is black from being divided by nothing." } },
  "behind a hole": { shader: SUNLIGHT_FRAGMENT, from: "float behindHole(vec2 from, vec2 halfSize, float along) {", numbers: "0.03 0.04 1.0 1.0 1.0 0.6 0.0" },
  "between leaves": { shader: SUNLIGHT_FRAGMENT, from: "float betweenLeaves(vec2 from, vec4 hole, float along) {", numbers: "0.05 0.43 0.012 0.9 3.0 0.035 0.31 2.0 0.4 0.37 0.3 0.21 2.0 0.45 1.0 0.82 0.25 0.75", unfelt: { numbers: "0.05 0.43 0.012 0.9 3.0 0.035 0.31 2.0 0.4 0.37 0.3 0.21 2.0 0.45", because: "They move the picture of the leaves and blur it, and here every leaf is the same." } },
  "between bars": { shader: SUNLIGHT_FRAGMENT, from: "float betweenBars(float x, float count, float halfSize, float thick, float soft) {", numbers: "0.5 1.0 1.0 0.5 1.0 0.5 1.0 2.0 1.0", unfelt: { numbers: "0.5 0.5 1.0", because: "Whether there are bars at all, and the rounding to the nearest of them." } },
  "sun": { shader: SUNLIGHT_FRAGMENT, from: "void main() {", numbers: "0.0 0.8 0.5 0.002 0.5 0.0 0.07 0.4 0.4 0.5 22.0 1.0 0.3 0.5 0.0 0.1 0.05 0.012 0.0 5.0 0.5 0.2 2.5 0.5 0.0 0.0 0.01 0.0 1.0 0.02 0.0 0.008 0.05 8.0 8.0 0.0 0.01 14.0 0.02 1.0 10.0 14.0 0.3 0.3 0.6 0.1 0.7 1.0", unfelt: { numbers: "0.8 0.5 0.002 0.0 0.5 0.0 0.0 0.01 0.0 8.0 0.0 0.01 14.0 0.02 1.0 10.0 14.0 1.0", because: "Where the light of a hole ends altogether, what has no paint, and how a machine without shadows looks for them." } },
};

/** The text of a part, which is there once. */
function partOf(name: string): string {
  const { shader, from, to = "}" } = PARTS[name]!, pieces = shader.split(from);
  if (pieces.length !== 2) throw new Error(`"${from}" is in its shader ${pieces.length - 1} times, and "${name}" has to be there once. Say in this file where it is now.`);
  const [, rest] = pieces;
  if (to !== "}") return from + rest!.slice(0, rest!.indexOf(to) + to.length);
  let depth = (from.match(/{/g) ?? []).length;
  for (let i = 0; ; i++) {
    depth += rest![i] === "{" ? 1 : rest![i] === "}" ? -1 : 0;
    if (depth === 0 && rest![i] === "}") return from + rest!.slice(0, i + 1);
  }
}
const NUMBER = /(?<![\w.])(?:\d+\.\d*(?:e-?\d+)?|\d+e-?\d+)/g;
/** Those that aren't in a comment, and where they stand. */
const numbersIn = (text: string): { number: string; at: number }[] => [...text.replace(/\/\/.*|\/\*[\s\S]*?\*\//g, (comment) => " ".repeat(comment.length)).matchAll(NUMBER)].map(({ 0: number, index: at }) => ({ number, at }));

const [EYE, NEAR, FAR, HIGH, ASKEW] = [new THREE.Vector3(0, 1.55, -13), new THREE.Vector3(-1.9, 1.5, -17), new THREE.Vector3(-1.9, 1.5, -34), new THREE.Vector3(-1.9, 2.9, -20), new THREE.Vector3(0.9, 0.2, 0.3).normalize()];
const [WALL, CLOTH, SNOW, INK, GOLD] = ["#dcb98c", "#6a3a50", "#f8f4ff", "#100c14", "#ffc83d"].map(lightOf) as [Rgb, Rgb, Rgb, Rgb, Rgb];
const [GREY, DARK, NIGHT]: [Rgb, Rgb, Rgb] = [[0.6, 0.55, 0.5], [0.05, 0.03, 0.03], [0.02, 0.018, 0.016]];
const [FLOOR_NORMAL, WALL_NORMAL] = [new THREE.Vector3(0, 1, 0), new THREE.Vector3(1, 0, 0)];
/** Light on many paints, in every kind of light that the ledger knows. */
function* feel(light: LightOnPaper, shaders: Shaders): Generator<number> {
  for (const level of [0, 0.002, 0.01, 0.05, 0.2, 0.6, 2, 5, 9]) yield* lens([level, level * 0.7, level * 0.3], { shaders });
  // Walls, near and far, high up and askew.
  for (const paint of [WALL, CLOTH, SNOW, INK]) for (const [at, normal] of [[NEAR, WALL_NORMAL], [FAR, ASKEW], [HIGH, WALL_NORMAL]] as const) yield* light.drawn({ paint, at, normal, eye: EYE });
  // What is glossy shines where it mirrors a lamp.
  const shiny: Dot = { paint: GOLD, at: new THREE.Vector3(0, 1.55, -15), normal: new THREE.Vector3(0, 0, 1), roughness: 0.36, metalness: 0.4, eye: EYE };
  const besideLamp = (aside: number, power: number) => light.with([{ position: [aside, 1.6, -13.2], color: [power, power, power], distance: 0, decay: 2 }]);
  for (const aside of [0, 0.1, 0.25, 0.45, 0.6, 0.9]) for (const roughness of [0.3, 0.5]) yield* besideLamp(aside, 2).drawn({ ...shiny, roughness });
  yield* besideLamp(0, 30).drawn({ ...shiny, paint: SNOW });
  // Turned from a lamp, a little at a time.
  for (const across of [0.01, 0.03, 0.05, 0.3, 0.42, 0.47, 0.6]) yield* LightOnPaper.even(0, shaders).with([{ position: [across === 0 ? 9 : Math.sqrt(1 - across * across), 1.55, -15 + across], color: [1, 1, 1], distance: 0, decay: 2 }]).drawn({ ...shiny, roughness: 0.9, metalness: 0 });
  for (const roughness of [0.3, 0.57, 0.6, 0.7, 0.78, 0.9]) for (const open of [1, 0.6]) yield* light.drawn({ ...shiny, roughness }, { around: [0.3, 0.4, 0.5], mirrored: [0.9, 0.7, 0.2], open });
  // Paint in the sun: from black to white.
  const floor: Dot = { paint: WALL, at: new THREE.Vector3(1.2, 0, -17), normal: FLOOR_NORMAL, eye: EYE };
  for (const paint of [WALL, CLOTH, SNOW, INK, GREY, DARK, NIGHT]) yield* light.drawn({ ...floor, paint }, { sun: {} });
  yield* light.drawn({ ...floor, paint: SNOW, isWrittenOn: true }, { sun: {} });
  const { way } = light.sun, sideways = new THREE.Vector3(way.z, 0, -way.x).normalize();
  for (const facing of [0.01, 0.03, 0.06, 0.41, 0.45, 0.49]) yield* light.drawn({ ...floor, normal: way.clone().negate().multiplyScalar(facing).addScaledVector(sideways, Math.sqrt(1 - facing * facing)).normalize() }, { sun: {} });
  // The edge of a patch, bars and leaves, near the hole and further from it.
  for (const aside of [1.5, 1.6, 1.65, 1.75, 1.95, 2.05]) for (const how of [{ aside: [aside, 0] as const }, { aside: [0, aside] as const, behind: 0.3 }, { aside: [aside, 0] as const, behind: -0.2 }]) yield* light.drawn(floor, { sun: how });
  for (const aside of [0, 0.03, 0.05, 0.1, 0.5, 0.57]) for (const behind of [3, 0.2]) yield* light.drawn(floor, { sun: { aside: [aside, 0.7 + aside], bars: 1 + 8 * 2, behind } });
  // A lamp over a scene: right in it, at the edge of its cone, and further and further off.
  for (const side of [-1, 1] as const) {
    hallLamps.setStage(0, side, -17, 5);
    const found = ([[2, 1.2, -17], [2.6, 1.2, -16], [2.9, 0.3, -16.5], [2.6, 2.5, -16.3], [1.2, 0.2, -17.5], [2.4, 2, -16]] as const).flatMap(([x, y, z]) => light.drawn({ paint: WALL, at: new THREE.Vector3(side * x, y, z), normal: FLOOR_NORMAL, eye: EYE }));
    // Out again before anybody has had enough and goes no further.
    hallLamps.setStage(0, side, -17, 0);
    yield* found;
  }
  for (const leaves of [0.3, 0.6, 0.72]) yield* light.drawn(floor, { sun: { leaves } });
}
let light: (shaders: Shaders) => LightOnPaper;
beforeAll(async () => {
  const ride = await (await openWorld({ size: { ...SCREENS.computer, isStill: true } })).ride("dao");
  for (const hall of ride.tunnel.halls) hall.level = 1;
  ride.tunnel.update(0, -13);
  ride.daylight.update(0, -13, ride.camera);
  light = (shaders) => LightOnPaper.of(ride, lightWay(HOURS.lateGold), shaders);
}, 120_000);

const names = Object.keys(PARTS);
test("every part is where it is said to be, with the numbers that are written down", () => {
  expect(Object.fromEntries(names.map((name) => [name, numbersIn(partOf(name)).map(({ number }) => number).join(" ")]))).toEqual(Object.fromEntries(names.map((name) => [name, PARTS[name]!.numbers])));
});
test("the ledger feels every number", () => {
  const usual = readShaders(), before = [...feel(light(usual), usual)];
  const isFelt = (part: string, { number, at }: { number: string; at: number }): boolean => {
    const other = `${part.slice(0, at)}${Number(number) === 0 ? "0.05" : (Number(number) * 1.05).toFixed(7)}${part.slice(at + number.length)}`;
    const shaders = readShaders((text) => text.replace(part, () => other));
    let i = 0;
    for (const value of feel(light(shaders), shaders)) if (Math.abs(value - before[i++]!) > 1e-5) return true;
    return false;
  };
  const unfelt = Object.fromEntries(names.map((name) => {
    const part = partOf(name);
    return [name, numbersIn(part).filter((number) => !isFelt(part, number)).map(({ number }) => number).join(" ")];
  }));
  expect(unfelt).toEqual(Object.fromEntries(names.map((name) => [name, PARTS[name]!.unfelt?.numbers ?? ""])));
}, 120_000);
