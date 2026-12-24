import * as THREE from "three";
import { HALL_GRID, HALL_LIGHTS, HALL_QUARTER, HUB_GRID, HUB_LIGHTS, probeCount, REFLECTANCES, type HubLightName, type ProbeGrid } from "./bounce-plan.ts";

/** Above 1 is more light than the walls would really pass on. */
const HALL_STRENGTH = 1;
const HUB_STRENGTH = 1;

const CHANNELS = ["r", "g", "b"] as const;
const BRIGHT = [0.2126, 0.7152, 0.0722] as const;

/**
 * Light traced in advance. A source is one lamp seen in one colour of the room; every source has, for every
 * probe, how much light there is around it and that same amount as an arrow to where most of it comes from.
 */
class Bake {
  private readonly light: Float32Array;
  private readonly count: number;
  constructor(file: ArrayBuffer, count: number) {
    this.count = count;
    const total = file.byteLength / 5;
    const amounts = new Uint16Array(file, 0, total);
    const leans = new Uint8Array(file, total * 2);
    this.light = new Float32Array(total * 4);
    for (let i = 0; i < total; i++) {
      const amount = THREE.DataUtils.fromHalfFloat(amounts[i]!);
      this.light[i * 4] = amount;
      for (let axis = 0; axis < 3; axis++) this.light[i * 4 + 1 + axis] = (leans[i * 3 + axis]! / 127.5 - 1) * amount;
    }
  }

  /** Adds up sources, each with its own weight in red, green and blue. Six numbers a probe: colour, then the arrow. */
  mix(weights: readonly { source: number; color: readonly number[] }[], into: Float32Array): void {
    into.fill(0);
    for (const { source, color } of weights) {
      const [r, g, b] = color as [number, number, number];
      const bright = r * BRIGHT[0] + g * BRIGHT[1] + b * BRIGHT[2];
      if (r === 0 && g === 0 && b === 0) continue;
      let from = source * this.count * 4;
      for (let at = 0; at < this.count * 6; at += 6, from += 4) {
        const amount = this.light[from]!;
        into[at]! += amount * r;
        into[at + 1]! += amount * g;
        into[at + 2]! += amount * b;
        into[at + 3]! += this.light[from + 1]! * bright;
        into[at + 4]! += this.light[from + 2]! * bright;
        into[at + 5]! += this.light[from + 3]! * bright;
      }
    }
  }
}

/** What the shaders read: per probe the light there, and which way it leans. */
class Volume {
  private readonly light: Uint16Array<ArrayBuffer>;
  private readonly leans: Uint8Array<ArrayBuffer>;
  readonly irradiance: THREE.Data3DTexture;
  readonly lean: THREE.Data3DTexture;
  constructor(width: number, height: number, depth: number) {
    this.light = new Uint16Array(width * height * depth * 4);
    this.leans = new Uint8Array(width * height * depth * 4).fill(128);
    this.irradiance = new THREE.Data3DTexture(this.light, width, height, depth);
    this.irradiance.type = THREE.HalfFloatType;
    this.lean = new THREE.Data3DTexture(this.leans, width, height, depth);
    for (const texture of [this.irradiance, this.lean]) {
      texture.minFilter = texture.magFilter = THREE.LinearFilter;
      texture.needsUpdate = true;
    }
  }
  set(probe: number, mixed: Float32Array, from: number, flipX = 1, flipZ = 1): void {
    const [r, g, b] = [Math.max(0, mixed[from]!), Math.max(0, mixed[from + 1]!), Math.max(0, mixed[from + 2]!)];
    const bright = Math.max(1e-7, r * BRIGHT[0] + g * BRIGHT[1] + b * BRIGHT[2]);
    const at = probe * 4;
    this.light[at] = THREE.DataUtils.toHalfFloat(r);
    this.light[at + 1] = THREE.DataUtils.toHalfFloat(g);
    this.light[at + 2] = THREE.DataUtils.toHalfFloat(b);
    this.leans[at] = asByte((mixed[from + 3]! / bright) * flipX);
    this.leans[at + 1] = asByte(mixed[from + 4]! / bright);
    this.leans[at + 2] = asByte((mixed[from + 5]! / bright) * flipZ);
  }
  uploaded(): void {
    this.irradiance.needsUpdate = this.lean.needsUpdate = true;
  }
}
const asByte = (value: number) => Math.round((Math.max(-1, Math.min(1, value)) + 1) * 127.5);

const [hallWidth, hallHeight, hallDepth] = HALL_GRID.probes;
/** The lamp's volume and the fairy lights' stand side by side in one texture. */
const hallVolume = new Volume(hallWidth * HALL_LIGHTS.length, hallHeight, hallDepth);
const hubVolume = new Volume(...(HUB_GRID.probes as [number, number, number]));

/** The same objects go to every material, so moving between the mine and the hub is one assignment. */
export const bounceUniforms = {
  uBounceIrradiance: { value: hallVolume.irradiance },
  uBounceLean: { value: hallVolume.lean },
  uHubOn: { value: 0 },
};
function show(volume: Volume): void {
  bounceUniforms.uBounceIrradiance.value = volume.irradiance;
  bounceUniforms.uBounceLean.value = volume.lean;
}

async function loadBake(name: string, grid: ProbeGrid): Promise<Bake> {
  const response = await fetch(`./assets/light/${name}`);
  if (!response.ok) throw new Error(`Can't load the baked light ${name} (${response.status}). Run \`pnpm bake:light\` to make it.`);
  return new Bake(await response.arrayBuffer(), probeCount(grid));
}

// ---- Halls ----

/** How much each of `REFLECTANCES` counts towards one in between: the curve through all three. */
function reflectanceWeights(reflectance: number): number[] {
  const at = Math.max(REFLECTANCES[0], Math.min(REFLECTANCES[2], reflectance));
  return REFLECTANCES.map((node) => REFLECTANCES.reduce((product, other) => (other === node ? product : (product * (at - other)) / (node - other)), 1));
}

let hallBake: Promise<Bake> | null = null;
/** Gives the light that comes off walls and floor their colours. Takes about 10 ms, so once a ride, not once a frame. */
export async function setHallBounce(walls: THREE.Color, floor: THREE.Color): Promise<void> {
  if (!hallBake) {
    hallBake = loadBake("hall.bin", HALL_QUARTER);
    // The line may be back the next time that somebody asks.
    hallBake.catch(() => (hallBake = null));
  }
  const bake = await hallBake;
  const fromWalls = CHANNELS.map((channel) => reflectanceWeights(walls[channel]));
  const fromFloor = CHANNELS.map((channel) => reflectanceWeights(floor[channel]));
  const mixed = new Float32Array(probeCount(HALL_QUARTER) * 6);
  const [halfWidth, , halfDepth] = HALL_QUARTER.probes;
  const pairs = REFLECTANCES.length ** 2;
  for (let light = 0; light < HALL_LIGHTS.length; light++) {
    const weights = Array.from({ length: pairs }, (_, pair) => ({
      source: light * pairs + pair,
      color: CHANNELS.map((_, axis) => fromWalls[axis]![Math.floor(pair / REFLECTANCES.length)]! * fromFloor[axis]![pair % REFLECTANCES.length]!),
    }));
    bake.mix(weights, mixed);
    for (let z = 0; z < hallDepth; z++) {
      for (let y = 0; y < hallHeight; y++) {
        for (let x = 0; x < hallWidth; x++) {
          const [isLeft, isBack] = [x < halfWidth, z < halfDepth];
          const quarter = (isLeft ? halfWidth - 1 - x : x - halfWidth) + halfWidth * (y + hallHeight * (isBack ? halfDepth - 1 - z : z - halfDepth));
          hallVolume.set(light * hallWidth + x + hallWidth * HALL_LIGHTS.length * (y + hallHeight * z), mixed, quarter * 6, isLeft ? -1 : 1, isBack ? -1 : 1);
        }
      }
    }
  }
  hallVolume.uploaded();
}

/** The mean colour of a material, for `setHallBounce`. */
export function meanColor(material: THREE.MeshStandardMaterial): THREE.Color {
  const image = material.map?.image as CanvasImageSource | undefined;
  if (!image) return material.color.clone();
  const side = 32;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = side;
  const context = canvas.getContext("2d", { willReadFrequently: true })!;
  context.drawImage(image, 0, 0, side, side);
  const { data } = context.getImageData(0, 0, side, side);
  const sum = new THREE.Color(0, 0, 0);
  const pixel = new THREE.Color();
  for (let i = 0; i < data.length; i += 4) sum.add(pixel.setRGB(data[i]! / 255, data[i + 1]! / 255, data[i + 2]! / 255, THREE.SRGBColorSpace));
  return sum.multiplyScalar(1 / side ** 2).multiply(material.color);
}

export function showHallBounce(): void {
  bounceUniforms.uHubOn.value = 0;
  show(hallVolume);
}

// ---- The hub ----

let hubBake: Bake | null = null;
const hubMixed = new Float32Array(probeCount(HUB_GRID) * 6);
/** The color times the intensity that every light had when the volume was last added up. */
const hubShown = new Float32Array(HUB_LIGHTS.length * 3).fill(-1);

/** The light in the hub that has been round its walls, for however bright each lamp is at the moment. */
export const hubBounce = {
  async load(): Promise<void> {
    hubBake ??= await loadBake("hub.bin", HUB_GRID);
    hubShown.fill(-1);
  },
  set on(value: boolean) {
    showHallBounce();
    if (!value) return;
    bounceUniforms.uHubOn.value = 1;
    show(hubVolume);
  },
  /** Call it every frame with the real lights. It only works when one of them has changed. */
  follow(lights: Partial<Record<HubLightName, THREE.Light | null>>): void {
    if (!hubBake) return;
    let changed = false;
    for (const [i, name] of HUB_LIGHTS.entries()) {
      const light = lights[name];
      for (const [axis, channel] of CHANNELS.entries()) {
        const now = light?.visible ? light.color[channel] * light.intensity : 0;
        // A flicker of a hundredth can't be seen. Before the first time this is -1, which is always a change.
        if (Math.abs(now - hubShown[i * 3 + axis]!) <= hubShown[i * 3 + axis]! * 0.01) continue;
        hubShown[i * 3 + axis] = now;
        changed = true;
      }
    }
    if (!changed) return;
    const weights = HUB_LIGHTS.flatMap((_, light) => CHANNELS.map((_, axis) => ({ source: light * 3 + axis, color: CHANNELS.map((_, other) => (other === axis ? hubShown[light * 3 + axis]! : 0)) })));
    hubBake.mix(weights, hubMixed);
    for (let probe = 0; probe < probeCount(HUB_GRID); probe++) hubVolume.set(probe, hubMixed, probe * 6);
    hubVolume.uploaded();
  },
};

// ---- In the shaders ----

const vector = (values: readonly number[]) => `vec3(${values.map((value) => value.toFixed(4)).join(", ")})`;
const inside = ({ from, to }: ProbeGrid, position: string) => `(${position} - ${vector(from)}) / ${vector(to.map((end, axis) => end - from[axis]!))}`;

export const BOUNCE_DECLARATIONS = /* glsl */ `
  uniform sampler3D uBounceIrradiance;
  uniform sampler3D uBounceLean;
  uniform float uHubOn;
  struct Bounce { vec3 irradiance; vec3 radiance; };
  // What arrives at a surface facing this way. The usual linear formula for two bands of spherical harmonics
  // goes below zero behind strongly one-sided light; this one, by Geomerics, never does.
  float bounceFacing(vec3 lean, vec3 direction) {
    float size = length(lean);
    float strength = min(size, 0.95);
    float facing = 0.5 + 0.5 * dot(direction, lean) / max(size, 0.0001);
    float power = 1.0 + 2.0 * strength;
    float even = (1.0 - strength) / (1.0 + strength);
    return even + (1.0 - even) * (power + 1.0) * pow(max(facing, 0.0001), power);
  }
  Bounce bounceAt(vec3 cell, vec3 normal, vec3 mirrored, float gain) {
    vec3 irradiance = texture(uBounceIrradiance, cell).rgb * gain;
    vec3 lean = texture(uBounceLean, cell).rgb * 2.0 - 1.0;
    return Bounce(irradiance * bounceFacing(lean, normal), irradiance * bounceFacing(lean, mirrored) * RECIPROCAL_PI);
  }
  // Stepping off the surface keeps the probes inside a wall from having a say.
  Bounce hallBounceAt(vec3 fromLamp, vec3 normal, vec3 mirrored, int light) {
    vec3 cell = ${inside(HALL_GRID, "fromLamp + normal * 0.25")};
    cell.x = (clamp(cell.x, ${(0.5 / hallWidth).toFixed(5)}, ${(1 - 0.5 / hallWidth).toFixed(5)}) + float(light)) / ${HALL_LIGHTS.length.toFixed(1)};
    return bounceAt(cell, normal, mirrored, ${HALL_STRENGTH.toFixed(2)});
  }
  Bounce hubBounceAt(vec3 position, vec3 normal, vec3 mirrored) {
    return bounceAt(${inside(HUB_GRID, "position + normal * 0.12")}, normal, mirrored, ${HUB_STRENGTH.toFixed(2)});
  }
`;
