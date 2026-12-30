/**
 * Works out, without a picture, which colour the player sees where: light falls on a paint, fog lies before it, the sun is laid over it, and the lens makes a
 * picture of that. Every step is the text of the game's own shader, run by run-shader.ts, so there is no number of the light in this file.
 * What it leaves out: ink, bloom, grain, the darker corners of the lens, the shafts in the air, and whatever is drawn on a surface.
 */
import { readFileSync } from "node:fs";
import * as THREE from "three";
import { LENS_SHADER } from "../../src/engine/gfx.ts";
import { Raytrace } from "../../src/engine/raytrace.ts";
import { COMBINE } from "../../src/engine/raytrace-shaders.ts";
import type { Ride } from "../../src/ride/ride.ts";
import { SUNLIGHT_FRAGMENT } from "../../src/world/daylight-shaders.ts";
import { type Given, Picture, PlainPicture, readShader, type Shader, type Value } from "./run-shader.ts";
import { DRAWN_SOLID, litSurface } from "./shader-text.ts";

/** Red, green and blue. In light they are linear, and on the screen from 0 to 1 as it is told them. */
export type Rgb = readonly [red: number, green: number, blue: number];
const list = ({ x, y, z }: THREE.Vector3): Rgb => [x, y, z];
export const lightOf = (color: THREE.ColorRepresentation): Rgb => new THREE.Color(color).toArray() as unknown as Rgb;

// ---- Textures that the game has filled in ----

const HALF = new Float32Array(65536).map((_, bits) => THREE.DataUtils.fromHalfFloat(bits));
/** A texture of numbers, read as a graphics card reads it: between its texels it is even. */
class Numbers extends Picture {
  readonly size: number[];
  private readonly read: (index: number) => number;
  private readonly channels: number;
  constructor({ image, type, format }: THREE.Texture) {
    super();
    const { data, width, height, depth } = image as { data: ArrayLike<number>; width: number; height: number; depth?: number };
    this.channels = format === THREE.RGFormat ? 2 : 4;
    this.size = [width, height, ...(depth ? [depth] : [])];
    this.read = type === THREE.HalfFloatType ? (i) => HALF[data[i]!]! : type === THREE.UnsignedByteType ? (i) => data[i]! / 255 : (i) => data[i]!;
  }
  fetch(at: readonly number[]): number[] {
    const [x, y, z = 0] = at.map((place, axis) => Math.min(this.size[axis]! - 1, Math.max(0, place))) as [number, number, number?];
    const from = (x + this.size[0]! * (y + this.size[1]! * z)) * this.channels;
    return [0, 1, 2, 3].map((i) => (i < this.channels ? this.read(from + i) : Number(i === 3)));
  }
  sample(at: readonly number[]): number[] {
    const places = this.size.map((many, axis) => at[axis]! * many - 0.5);
    const sum = [0, 0, 0, 0];
    for (let corner = 0; corner < 1 << places.length; corner++) {
      const ups = places.map((_, axis) => (corner >> axis) & 1);
      const share = places.reduce((product, place, axis) => product * (ups[axis] ? place - Math.floor(place) : 1 - (place - Math.floor(place))), 1);
      if (share === 0) continue;
      const texel = this.fetch(places.map((place, axis) => Math.floor(place) + ups[axis]!));
      for (let i = 0; i < 4; i++) sum[i]! += texel[i]! * share;
    }
    return sum;
  }
}
/** What a rough thing mirrors of its surroundings: three has the table for it, and lends it to nobody. */
const MIRRORED = new Numbers(new THREE.DataTexture(Uint16Array.from(readFileSync(new URL("../../node_modules/three/src/renderers/shaders/DFGLUTData.js", import.meta.url), "utf8").match(/0x[\da-f]{4}/g)!, Number), 16, 16, THREE.RGFormat, THREE.HalfFloatType));
const valueOf = (value: unknown): Value => (value instanceof THREE.DataTexture || value instanceof THREE.Data3DTexture ? new Numbers(value) : value instanceof THREE.Color ? value.toArray() : value instanceof THREE.Vector2 || value instanceof THREE.Vector3 || value instanceof THREE.Vector4 ? value.toArray() : value instanceof THREE.Texture || value === null ? new PlainPicture(0, 0, 0, 1) : (value as Value));
/** Uniforms as they stand now. */
export const givenBy = (uniforms: Readonly<Record<string, THREE.IUniform>>): Given => Object.fromEntries(Object.entries(uniforms).map(([name, { value }]) => [name, valueOf(value)]));

// ---- The lens ----

const FLAT = new PlainPicture(0, 0, 0, 1);
/** What the player sees in the middle of the picture, of light that comes to the lens. */
export function lens(light: Rgb, { exposure = 1, shaders = GAME }: { exposure?: number; shaders?: Shaders } = {}): Rgb {
  const seen = shaders.lens.run({ ...givenBy(LENS_SHADER.uniforms), uFade: 1, uGrain: 0, uExposure: exposure, tDiffuse: new PlainPicture(...light, 1), tGlow: FLAT, vUv: [0.5, 0.5] });
  return (seen!["gl_FragColor"] as number[]).slice(0, 3).map((part) => Math.min(1, Math.max(0, part))) as unknown as Rgb;
}

// ---- How different two colours look ----

const fromScreen = (part: number): number => (part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4);
/** From 0 for black to 100 for white, as an eye sees it. */
export function lstarOf([r, g, b]: Rgb): number {
  const bright = 0.2126 * fromScreen(r) + 0.7152 * fromScreen(g) + 0.0722 * fromScreen(b);
  return bright > 216 / 24389 ? 116 * Math.cbrt(bright) - 16 : (24389 / 27) * bright;
}
/** Björn Ottosson's OKLab, in which a step is as large as it looks: https://bottosson.github.io/posts/oklab/ */
export function oklabOf([r, g, b]: Rgb): Rgb {
  const [l, m, s] = [0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b, 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b, 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b].map(Math.cbrt) as [number, number, number];
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
export const oklabOnScreen = ([r, g, b]: Rgb): Rgb => oklabOf([fromScreen(r), fromScreen(g), fromScreen(b)]);
export const apart = (one: Rgb, other: Rgb): number => Math.hypot(one[0] - other[0], one[1] - other[1], one[2] - other[2]);
/** Between two colours of the screen, times 100: about 2 can just be seen where they are side by side. */
export const oklabDistance = (one: Rgb, other: Rgb): number => 100 * apart(oklabOnScreen(one), oklabOnScreen(other));

// ---- Light on a paint ----

export interface Dot {
  paint: Rgb;
  /** In line space, and which way it faces. */
  at: THREE.Vector3;
  normal: THREE.Vector3;
  roughness?: number;
  metalness?: number;
  /** Seen from here, in line space. */
  eye: THREE.Vector3;
  /** Asks where the line goes, as the game does, although nothing here is bent. */
  isOnLine?: boolean;
}
interface PaperLights {
  hemispheres: { direction: Rgb; skyColor: Rgb; groundColor: Rgb }[];
  points: { position: Rgb; color: Rgb; distance: number; decay: number }[];
}
interface Air {
  color: Rgb;
  density: number;
}
export interface Sunlight {
  /** Of the sun, and of the wood round a hole. */
  light: Rgb;
  spill: Rgb;
  /** The way it goes. */
  way: THREE.Vector3;
}
const IDENTITY = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]];
const [NEAR, FAR] = [0.03, 900];
const RAYS = new Raytrace({ rays: 1, raySteps: 1, mirrorSteps: 1, smoothing: 0, samples: 4 }, true);
/** Metres from a hole to where its light lands. Further off its edge is softer, and its middle is the same. */
const BEHIND_HOLE = 3;
/** Metres from the middle of a hole to its edge, both ways: larger than any there is. */
const HOLE = 1.6;
/** What falls on a dot besides the lamps. */
interface Extra {
  /** The sun, through the middle of a hole unless something else is said: metres from there, bars across it as daylight.ts packs them, how dark the leaves before it are, and metres behind it. */
  sun?: { aside?: readonly [number, number]; bars?: number; leaves?: number; behind?: number } | null;
  /** What a ray finds wherever it goes, for a machine that sends any out. */
  around?: Rgb | null;
  /** And what it finds where the dot mirrors, if that is something else. */
  mirrored?: Rgb | null;
  /** 0 to 1: how much of what is round it a ray gets to. */
  open?: number;
}
type LitSurface = ReturnType<typeof litSurface> & { shader: Shader };
export interface Shaders {
  lens: Shader;
  combine: Record<"plain" | "traced", Shader>;
  sunlight: Shader;
  /** For so many lamps of each kind. */
  litBy(hemispheres: number, points: number): LitSurface;
}
/** The shaders that a picture goes through. `change` has its way with each text first. */
export function readShaders(change: (text: string) => string = (text) => text): Shaders {
  const lit = new Map<string, LitSurface>(), combine = change(COMBINE);
  return {
    lens: readShader(change(LENS_SHADER.fragmentShader)), sunlight: readShader(change(SUNLIGHT_FRAGMENT), { SEES_SHADOWS: "" }),
    combine: { plain: readShader(combine), traced: readShader(combine, { TRACED: 1 }) },
    litBy(hemispheres, points) {
      const key = `${hemispheres} ${points}`, known = lit.get(key);
      if (known) return known;
      const made = litSurface({ hemispheres, points }), found = { ...made, shader: readShader(change(made.text), DRAWN_SOLID) };
      lit.set(key, found);
      return found;
    },
  };
}
const GAME = readShaders();

const colorOf = (color: THREE.Color): Rgb => color.toArray() as unknown as Rgb;
const NOWHERE = { air: { color: [0, 0, 0], density: 1e-9 }, sun: { light: [0, 0, 0], spill: [0, 0, 0], way: new THREE.Vector3(0, -1, 0) } } as const satisfies { air: Air; sun: Sunlight };
/** The light of one moment of a ride, away from its torch and from the patches of sun. */
export class LightOnPaper {
  readonly air: Air;
  readonly sun: Sunlight;
  private readonly lights: PaperLights;
  private readonly shaders: Shaders;
  constructor({ air, sun, lights }: { air: Air; sun: Sunlight; lights: PaperLights }, shaders = GAME) {
    [this.air, this.sun, this.lights, this.shaders] = [air, sun, lights, shaders];
  }
  /** As it stands now, with the lamps that the halls have. `way` is the one that the sun shines, along a straight line. */
  static of(ride: Ride, way: THREE.Vector3, shaders?: Shaders): LightOnPaper {
    const hemispheres: PaperLights["hemispheres"] = [];
    ride.scene.traverseVisible((node) => {
      if (!(node instanceof THREE.HemisphereLight)) return;
      const colored = (color: THREE.Color) => color.toArray().map((part) => part * node.intensity) as unknown as Rgb;
      hemispheres.push({ direction: list(new THREE.Vector3().setFromMatrixPosition(node.matrixWorld).normalize()), skyColor: colored(node.color), groundColor: colored(node.groundColor) });
    });
    const { color, density } = ride.scene.fog as THREE.FogExp2;
    const { sunlightUniforms: { uSunlight, uSpill } } = ride.daylight as unknown as { sunlightUniforms: Record<"uSunlight" | "uSpill", { value: THREE.Color }> };
    return new LightOnPaper({ air: { color: colorOf(color), density }, sun: { light: colorOf(uSunlight.value), spill: colorOf(uSpill.value), way }, lights: { hemispheres, points: [] } }, shaders);
  }
  /** White light that comes from everywhere alike, so that white paint sends back this much of it. There is no hall and no fog. */
  static even(level: number, shaders?: Shaders): LightOnPaper {
    const color: Rgb = [level * Math.PI, level * Math.PI, level * Math.PI];
    return new LightOnPaper({ ...NOWHERE, lights: { hemispheres: level > 0 ? [{ direction: [0, 1, 0], skyColor: color, groundColor: color }] : [], points: [] } }, shaders);
  }
  /** The same with these lamps besides. */
  with(points: PaperLights["points"]): LightOnPaper {
    return new LightOnPaper({ air: this.air, sun: this.sun, lights: { ...this.lights, points } }, this.shaders);
  }

  /** What is written into the picture for a dot, before the pass that puts the picture together. */
  private written({ paint, at, normal, roughness = 0.9, metalness = 0, eye, isOnLine = false }: Dot) {
    const { hemispheres, points } = this.lights, { shader, uniforms } = this.shaders.litBy(hemispheres.length, points.length);
    // The eye looks along the line, and nothing is bent.
    const toEye = (point: THREE.Vector3): Rgb => list(point.clone().sub(eye));
    const view = toEye(at), metres = -view[2];
    const viewMatrix = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [-eye.x, -eye.y, -eye.z, 1]];
    const written = shader.run({
      ...givenBy(uniforms), dfgLUT: MIRRORED, uLineOn: Number(isOnLine), viewMatrix, cameraPosition: list(eye), isOrthographic: false,
      diffuse: paint, emissive: [0, 0, 0], opacity: 1, roughness, metalness, vNormal: list(normal), vViewPosition: view.map((part) => -part), vHallPosition: list(at),
      gl_FragCoord: [0.5, 0.5, 0.5, 1 / metres], gl_FrontFacing: true,
      ambientLightColor: [0, 0, 0], lightProbe: Array.from({ length: 9 }, () => [0, 0, 0]),
      hemisphereLights: hemispheres, pointLights: points.map((point) => ({ ...point, position: toEye(new THREE.Vector3(...point.position)) })),
      fogColor: this.air.color, fogDensity: this.air.density, vFogDepth: metres,
    })!;
    const [color, facing, kept] = ["gl_FragColor", "surfaceOut", "paintOut"].map((name) => written[name] as number[]) as [number[], number[], number[]];
    return { color, facing, kept, view, metres, viewMatrix };
  }
  /** Light that comes from there before shade is made plum and glare is taken off. */
  lit(dot: Dot): Rgb {
    return (this.shaders.litBy(this.lights.hemispheres.length, this.lights.points.length).shader.call("drawnColor", [this.written(dot).color.slice(0, 3)]) as unknown) as Rgb;
  }
  /** Light that comes to the lens from there, once everything solid is in the picture. */
  drawn(dot: Dot, { sun: beam = null, around = null, mirrored = around, open = 1 }: Extra = {}): Rgb {
    const { color, facing, kept, view, metres, viewMatrix } = this.written(dot), { at, eye } = dot;
    const depth = (FAR - (NEAR * FAR) / metres) / (FAR - NEAR);
    const [tColor, tSurface, tPaint, tDepth] = [color, facing, kept, [depth, 0, 0, 1]].map((texel) => new PlainPicture(...texel)) as Picture[] as [Picture, Picture, Picture, Picture];
    const everywhere = { uLens: [1, 1], uNearFar: [NEAR, FAR], uFog: [this.air.density, 0, 0], gl_FragCoord: [0.5, 0.5, 0, 1] };
    const { bounce, mirror, occlusion } = RAYS, found = new PlainPicture(...(around ?? [0, 0, 0]), open);
    const put = (around ? this.shaders.combine.traced : this.shaders.combine.plain).run({
      ...everywhere, vUv: [0.5, 0.5], uBounce: bounce, uMirror: mirror, uOcclusion: occlusion, uShow: 0, uInk: 0, uInkPixels: 1, uCameraWorld: IDENTITY,
      tColor, tSurface, tPaint, tDepth, tHalfDepth: new PlainPicture(metres, 0, 0, 1), tHalfSurface: tSurface, tBounced: found, tMirrored: new PlainPicture(...(mirrored ?? [0, 0, 0]), 1),
    })!["colorOut"] as number[];
    if (!beam) return put.slice(0, 3) as unknown as Rgb;
    const { aside = [0, 0], bars = 0, leaves = 0, behind = BEHIND_HOLE } = beam;
    const { way, light, spill } = this.sun;
    const side = Math.abs(way.x) > -way.y ? -Math.sign(way.x) : 0;
    const hole = at.clone().addScaledVector(way, -behind).sub(side === 0 ? new THREE.Vector3(aside[1], 0, aside[0]) : new THREE.Vector3(0, aside[1], aside[0]));
    // The pixel and the lens are chosen so that the way through it goes to the dot.
    const corner = (part: number) => (part < 0 ? 0 : 1024);
    const sun = this.shaders.sunlight.run({
      ...everywhere, viewMatrix, cameraPosition: list(eye), uLens: [Math.abs(view[0] / metres) || 1, Math.abs(view[1] / metres) || 1], gl_FragCoord: [corner(view[0]), corner(view[1]), 0, 1],
      tDrawnColor: tColor, tDrawnDepth: tDepth, tDrawnSurface: tSurface, tDrawnPaint: tPaint,
      vHole: [...list(hole), 9], vSize: [HOLE, HOLE, side, 1 + bars], vBack: [0, 0, 0, 1], vWay: list(way), vMiddle: list(hole), vToSun: list(way.clone().negate()),
      uSunlight: light, uSpill: spill, uOffSurface: 0, uHasSunShadow: 0, uSunMatrix: viewMatrix, uSunShadow: FLAT, uLeafShadow: new PlainPicture(leaves, 0, 0, 1), uLeafTime: 0, uLineOn: 0, uLine: FLAT,
    });
    const over = (sun?.["gl_FragColor"] ?? [0, 0, 0]) as number[];
    return [0, 1, 2].map((i) => put[i]! + over[i]! * put[3]!) as unknown as Rgb;
  }
  /** The same as a colour of the screen. */
  seen(dot: Dot, how?: Extra): Rgb {
    return lens(this.drawn(dot, how), { shaders: this.shaders });
  }
}

/** How much light a sheet of white paper sends back from a lamp beside it, as a share of the most. `facing` is 1 where it is turned to the lamp and 0 where it is edge on. */
export function cartoonStep(facing: number): number {
  // Far from every hall, whose lamps are all at the height of a room.
  const [eye, at, normal] = [new THREE.Vector3(0, 500, 5000), new THREE.Vector3(0, 500, 4998), new THREE.Vector3(0, 0, 1)];
  const comesBack = (cosine: number): number => {
    const lamp = new THREE.Vector3(Math.sqrt(1 - cosine * cosine), 0, cosine).add(at);
    return LightOnPaper.even(0).with([{ position: list(lamp), color: [0.1, 0.1, 0.1], distance: 0, decay: 2 }]).lit({ paint: [1, 1, 1], roughness: 1, at, normal, eye })[1];
  };
  return comesBack(facing) / comesBack(1);
}
