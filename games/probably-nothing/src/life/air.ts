import * as THREE from "three";
import { movingMaterial } from "../engine/raytrace-surface.ts";
import { HALL_LENGTH } from "../world/hall-light.ts";
import { airAt } from "../world/pace.ts";
import { type LoadedPart, type PartId, patch } from "../world/toys.ts";

// A train pushes air ahead of it. Whatever hangs loose lifts a little before the wagon gets there.

/** The gust starts here in front of the wagon, is strongest at `most`, and is over at `far`. */
const GUST = { near: 0.5, most: 3, far: 9.5 };
/** Metres that cloth swings where it blows hardest. */
const SWING = 0.03;
const BREATH = { metres: 0.04, seconds: 5 };

/** 0 to 1: how hard it blows this many metres in front of the wagon. Nothing is pushed ahead of one that goes back. */
export function windAt(ahead: number, speed: number): number {
  return gustAt(ahead) * airAt(Math.max(0, speed));
}
function gustAt(ahead: number): number {
  if (ahead <= GUST.near || ahead >= GUST.far) return 0;
  const shape = ahead < GUST.most ? (ahead - GUST.near) / (GUST.most - GUST.near) : (GUST.far - ahead) / (GUST.far - GUST.most);
  return shape * shape * (3 - 2 * shape);
}

const uniforms = { uWind: { value: new THREE.Vector4(0, 0, 0, 1) } };
/** Tells the air where the wagon is. `calmness` is less than 1 for those whom movement makes ill. */
export function blow(wagonZ: number, speed: number, dt: number, calmness = 1): void {
  const air = uniforms.uWind.value;
  air.set(wagonZ, airAt(Math.max(0, speed)), air.z + dt, calmness);
}
/** How far a string of lights is lifted at a place on the line, so that its bulbs can go along. */
export function stringLift(z: number): number {
  const { x: wagonZ, y: blows, z: time, w: calmness } = uniforms.uWind.value;
  return gustAt(wagonZ - z) * blows * SWING * calmness * loose(z) * (0.7 + 0.3 * Math.sin(time * 5 + z * 1.3));
}
/** A string hangs from hooks, and moves most between them. */
const loose = (z: number) => Math.abs(Math.sin((z / HALL_LENGTH) * Math.PI * 6));

const WIND = /* glsl */ `
  uniform vec4 uWind;
  float windAt(float ahead) {
    float rise = clamp((ahead - ${GUST.near.toFixed(2)}) / ${(GUST.most - GUST.near).toFixed(2)}, 0.0, 1.0);
    float fall = clamp((${GUST.far.toFixed(2)} - ahead) / ${(GUST.far - GUST.most).toFixed(2)}, 0.0, 1.0);
    return smoothstep(0.0, 1.0, min(rise, fall)) * uWind.y;
  }`;
/** What each kind of thing does in it. `gust` is in metres, and `place` is where the point is on the line. */
const MOVES = {
  string: `transformed.y += gust * abs(sin(place.z * ${((Math.PI * 6) / HALL_LENGTH).toFixed(5)})) * (0.7 + 0.3 * sin(uWind.z * 5.0 + place.z * 1.3));`,
  hanging: `
    float down = clamp(-position.y, 0.0, 1.5);
    transformed.z += gust * down * (1.0 + 0.4 * sin(uWind.z * 6.0 + position.x * 3.0));
    transformed.y += gust * down * 0.4;`,
  // Behind a curtain there is always somebody breathing. It is only the draught.
  curtain: `
    float below = 1.0 - clamp(position.y, 0.0, 1.0);
    transformed.z += (gust * 1.3 + ${BREATH.metres.toFixed(3)} * uWind.w * sin(uWind.z * ${((Math.PI * 2) / BREATH.seconds).toFixed(4)} + place.z * 0.9)) * below;`,
} as const;
const HANGS: Partial<Record<PartId, keyof typeof MOVES>> = {
  string: "string",
  bunting: "hanging",
  quiltCorner: "hanging",
  mintCorner: "hanging",
  ginghamCorner: "hanging",
  clothCorner: "hanging",
  looseYarn: "hanging",
  curtain: "curtain",
  tiedCurtain: "curtain",
};
const fluttering = new Map<string, THREE.MeshStandardMaterial>();
/** The same thing, hanging loose. Whatever doesn't hang comes back as it was. */
export function flutter(id: PartId, loaded: LoadedPart): LoadedPart {
  const move = HANGS[id];
  if (!move) return loaded;
  return {
    ...loaded,
    parts: loaded.parts.map(({ geometry, material }) => {
      const key = `${material.uuid} ${move}`;
      let made = fluttering.get(key);
      if (!made) fluttering.set(key, (made = loosen(material, move)));
      return { geometry, material: made };
    }),
  };
}
function loosen(source: THREE.MeshStandardMaterial, move: keyof typeof MOVES): THREE.MeshStandardMaterial {
  const material = source.clone();
  material.onBeforeCompile = source.onBeforeCompile;
  if (Object.hasOwn(source, "customProgramCacheKey")) material.customProgramCacheKey = source.customProgramCacheKey;
  return movingMaterial(
    patch(material, `flutter-${move}`, (shader) => {
      Object.assign(shader.uniforms, uniforms);
      shader.vertexShader = shader.vertexShader.replace("#include <common>", `#include <common>\n${WIND}`).replace(
        "#include <begin_vertex>",
        /* glsl */ `#include <begin_vertex>
        vec4 place = vec4(position, 1.0);
        #ifdef USE_INSTANCING
          place = instanceMatrix * place;
        #endif
        float gust = windAt(uWind.x - place.z) * ${SWING.toFixed(3)} * uWind.w;
        ${MOVES[move]}`,
      );
    }),
  );
}
