import * as THREE from "three";
import type { Quality } from "../settings.ts";
import { DrawnDistances } from "./drawn-distances.ts";
import { finishedPicture, LOOK, passesOf } from "./gfx.ts";
import { sharpnessOf } from "./how-sharp.ts";

/** One picture that is only there for others to be made from it. */
export interface Target {
  name: string;
  /** Across times down. */
  dots: number;
  /** Of what is kept for each dot once it is drawn: colours, and the depth where there is one. */
  bytesPerDot: number;
  /** Where edges are smooth, each dot has this many as well, while it is drawn. 0 where it has none. */
  samples: number;
  bytes: number;
}
export interface Page {
  width: number;
  height: number;
  dense: number;
}

const CHANNELS = new Map<THREE.AnyPixelFormat, number>([[THREE.RedFormat, 1], [THREE.RGFormat, 2], [THREE.RGBAFormat, 4]]);
const BYTES = new Map<THREE.TextureDataType, number>([[THREE.UnsignedByteType, 1], [THREE.HalfFloatType, 2], [THREE.FloatType, 4]]);
/** 24 bits and 8 more, whether or not a stencil is in them. */
const DEPTH_BYTES = 4;
/** All smaller copies of a picture together. */
const COPIES = 1 / 3;
function bytesOf({ format, type, name }: THREE.Texture): number {
  const [channels, bytes] = [CHANNELS.get(format), BYTES.get(type)];
  if (channels === undefined || bytes === undefined) throw new Error(`Nobody has said yet how large a dot of "${name}" is (format ${format}, type ${type}). Say so in src/engine/graphics-memory.ts.`);
  return channels * bytes;
}
export function targetOf(name: string, target: THREE.WebGLRenderTarget): Target {
  const { width, height, textures, depthBuffer, depthTexture, samples } = target, dots = width * height;
  const colors = textures.reduce((sum, texture) => sum + bytesOf(texture), 0), copies = textures.reduce((sum, texture) => sum + (texture.generateMipmaps ? bytesOf(texture) * COPIES : 0), 0);
  const depth = depthBuffer || depthTexture ? DEPTH_BYTES : 0;
  // With samples the depth is only kept once more if somebody reads it.
  const bytesPerDot = colors + copies + (samples > 0 && !depthTexture ? 0 : depth);
  return { name, dots, bytesPerDot, samples, bytes: dots * (bytesPerDot + samples * (colors + depth)) };
}
/** Three draws a shadow into a picture with a depth, and only reads the depth. */
export const shadowMap = (name: string, { x, y }: { x: number; y: number }): Target => targetOf(name, new THREE.WebGLRenderTarget(x, y, { depthTexture: new THREE.DepthTexture(x, y, THREE.UnsignedIntType) }));

function* targetsIn(pass: object, name: string): Generator<Target> {
  for (const [field, value] of Object.entries(pass)) for (const [i, target] of [value].flat().entries()) if (target instanceof THREE.WebGLRenderTarget) yield targetOf(`${name}, ${field}${Array.isArray(value) ? ` ${i + 1}` : ""}`, target);
}
/** Every picture that a machine keeps on its graphics card to draw one of this quality, besides the canvas itself, which is the browser's, and the shadow of the sun, which is the ride's. It makes them as the game does, and asks no card. */
export function targetsOf(quality: Quality, page: Page): Target[] {
  const { drawn } = sharpnessOf(quality, page), size = [page.width, page.height].map((side) => Math.max(1, Math.floor(side * drawn))) as [number, number];
  const passes = { picture: finishedPicture(), ...passesOf(quality, true) };
  for (const pass of Object.values(passes)) pass?.setSize(...size);
  const { picture, ...others } = passes, { shadows } = LOOK[quality];
  const targets = [targetOf("the finished picture", picture), ...Object.entries(others).flatMap(([name, pass]) => (pass ? [...targetsIn(pass, name)] : [])), ...targetsIn(new DrawnDistances(), "distances"), shadowMap("shadow of the torch", { x: shadows, y: shadows })];
  // Without rays those of half the size are never made.
  return targets.filter(({ dots }) => dots > 1);
}
export const megabytesOf = (targets: readonly Target[]): number => targets.reduce((sum, { bytes }) => sum + bytes, 0) / 2 ** 20;
