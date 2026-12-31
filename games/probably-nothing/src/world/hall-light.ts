import * as THREE from "three";
import { BOUNCE_DECLARATIONS, bounceUniforms, showHallBounce } from "./bounce.ts";
import { LINE_GLSL, lineUniforms } from "./line.ts";

/** Halls are this long, and the tunnel runs along -z from the origin. */
export const HALL_LENGTH = 13;
export const LAMP_HEIGHT = 3.05;
const SLOTS = 128;
/** What keeps the darkest corner of a ride plum, a little cooler than the sun, which looks the warmer for it. It is no more than that, or a hall looks like paper and the sun has nothing left to do. */
export const cornerLight = (): THREE.HemisphereLight => new THREE.HemisphereLight("#c9c8ff", "#dcaea0", 0.28);

/** Metres from the eye to where the air of a year begins, and to where it is all there. Before that things are what they are, or a hall would be a glass of milk. */
const MIST = { from: HALL_LENGTH, until: 45 };
/** What air is made of up to there. */
const SHADE = "#2b1a2c";
/** The air of the ride that is on. Wherever the fog has another colour, in the hub and once the wood is let in, it has that colour from the first metre. Nothing is as black as this. */
const uAir = { value: new THREE.Color(-9, -9, -9) };
/** The air of a ride, by which it is known from its first hall on: what stands at the end of the tunnel is this colour. */
export function mistOf(air: string, density: number): THREE.FogExp2 {
  uAir.value.set(air);
  return new THREE.FogExp2(air, density);
}

/** The lamps in the first row, the fairy lights in the second, and in the third the paint of a hall that has one. */
const ROWS = 3;
const levels = new Float32Array(SLOTS * 4 * ROWS);
const texture = new THREE.DataTexture(levels, SLOTS, ROWS, THREE.RGBAFormat, THREE.FloatType);
texture.needsUpdate = true;
/** Turned off outside the mine. */
const uHallsOn = { value: 0 };
/** Only a ride with a painted hall in sight pays for looking its paint up. */
const uPaintOn = { value: 0 };
const painted = new Set<number>();
/**
 * A lamp over the front edge of a little scene that would be missed in the dark, and shines on nothing else. It is no light of three, so there is no
 * other shader for it, and one that is out costs a dot nothing but the question. `out`, `up` and `before` say where it hangs: metres from the middle of the
 * line, above the floor and before the scene. `edge` and `full` are the cone, as cosines, and past `until` metres there is nothing of it.
 */
export const STAGE = { most: 4, color: "#ffdcae", out: 1.4, up: 2.8, before: 1.5, at: { x: 2, y: 1.2 }, edge: 0.6, full: 0.85, from: 1.6, until: 4.2 } as const;
const STAGE_AIMS = new THREE.Vector3(STAGE.at.x - STAGE.out, STAGE.at.y - STAGE.up, -STAGE.before).normalize();
/** Where they are in line space, and how bright in candela. */
const uStages = { value: Array.from({ length: STAGE.most }, () => new THREE.Vector4()) };

function setLevel(row: number, hall: number, color: THREE.Color, level: number): void {
  const at = (row * SLOTS + (((hall % SLOTS) + SLOTS) % SLOTS)) * 4;
  levels[at] = color.r * level;
  levels[at + 1] = color.g * level;
  levels[at + 2] = color.b * level;
  texture.needsUpdate = true;
}

/** Every hall has a lamp and two strings of fairy lights. This is how bright each one is, and its colour. */
export const hallLamps = {
  /** `level` is the lamp's, in candela. */
  set(hall: number, color: THREE.Color, level: number): void {
    setLevel(0, hall, color, level);
  },
  /** `level` is one bulb's, in candela. `color` is what the string's bulbs come to together. */
  setFairyLights(hall: number, color: THREE.Color, level: number): void {
    setLevel(1, hall, color, level);
  },
  /** Everything in this hall is this colour, from 0 for not at all to 1. Light things stay lighter than dark ones. */
  setPaint(hall: number, color: THREE.Color, amount: number): void {
    if (amount > 0) painted.add(hall);
    else if (!painted.delete(hall)) return;
    uPaintOn.value = painted.size > 0 ? 1 : 0;
    levels.set([color.r, color.g, color.b, amount], (2 * SLOTS + (((hall % SLOTS) + SLOTS) % SLOTS)) * 4);
    texture.needsUpdate = true;
  },
  /** `which` is one of the few lamps for scenes, `side` and `z` say where the scene is, and `level` is the lamp's, in candela: 0 is out. */
  setStage(which: number, side: -1 | 1, z: number, level: number): void {
    uStages.value[which]!.set(side * STAGE.out, STAGE.up, z + STAGE.before, level);
  },
  clear(): void {
    levels.fill(0);
    for (const stage of uStages.value) stage.w = 0;
    painted.clear();
    uPaintOn.value = 0;
    texture.needsUpdate = true;
  },
  set on(value: boolean) {
    uHallsOn.value = value ? 1 : 0;
    if (value) showHallBounce();
  },
};

const glslColor = (color: string): string => `vec3(${new THREE.Color(color).toArray().map((part) => part.toFixed(5)).join(", ")})`;
const metres = (value: number): string => value.toFixed(4);
const STAGE_LIGHT = /* glsl */ `
uniform vec4 uStages[${STAGE.most}];
vec3 lightOfStage(vec3 toStage, float side) {
  float away = length(toStage), facing = dot(toStage, vec3(${metres(-STAGE_AIMS.x)} * side, ${metres(-STAGE_AIMS.y)}, ${metres(-STAGE_AIMS.z)})) / max(away, 0.001);
  return ${glslColor(STAGE.color)} * smoothstep(${metres(STAGE.until)}, ${metres(STAGE.from)}, away) * smoothstep(${metres(STAGE.edge)}, ${metres(STAGE.full)}, facing) / max(away * away, 0.35);
}`;
/**
 * Lights a surface with the lamps of its own hall and the two next to it, worked out from where it
 * is. A mine of a thousand lamps costs the same as three. They throw no shadows: the player's does.
 * It works in line space, where every hall is a straight box: src/world/line.ts bends it afterwards.
 * What walls and floor pass on, here and in the hub, comes from the volumes of scripts/bake-light.ts.
 */
export function litByHalls(material: THREE.MeshStandardMaterial): void {
  material.onBeforeCompile = (shader) => {
    shader.uniforms["uHalls"] = { value: texture };
    shader.uniforms["uHallsOn"] = uHallsOn;
    shader.uniforms["uPaintOn"] = uPaintOn;
    shader.uniforms["uAir"] = uAir;
    shader.uniforms["uStages"] = uStages;
    Object.assign(shader.uniforms, bounceUniforms, lineUniforms);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vHallPosition;")
      .replace(
        "#include <project_vertex>",
        /* glsl */ `#include <project_vertex>
        vec4 hallPosition = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          hallPosition = instanceMatrix * hallPosition;
        #endif
        vHallPosition = (modelMatrix * hallPosition).xyz;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\n${LINE_GLSL}\nvarying vec3 vHallPosition;\nuniform sampler2D uHalls;\nuniform float uHallsOn;\nuniform float uPaintOn;\nuniform vec3 uAir;${STAGE_LIGHT}${BOUNCE_DECLARATIONS}`)
      .replace(
        "#include <lights_physical_fragment>",
        /* glsl */ `#ifndef KEEPS_ITS_COLORS
        if (uPaintOn > 0.5) {
          vec4 hallPaint = texelFetch(uHalls, ivec2(int(mod(floor(-vHallPosition.z / ${HALL_LENGTH.toFixed(1)}), ${SLOTS}.0)), 2), 0);
          float tone = sqrt(dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722)));
          diffuseColor.rgb = mix(diffuseColor.rgb, hallPaint.rgb * mix(0.15, 1.5, tone), hallPaint.a);
        }
        #endif
        #include <lights_physical_fragment>`,
      )
      .replace(
        "#include <lights_fragment_begin>",
        /* glsl */ `#include <lights_fragment_begin>
        vec4 turnHere = lineTurnAt(vHallPosition.z), turnBack = turnedBack(turnHere);
        vec3 roomNormal = lineTurned(turnBack, normalize((vec4(geometryNormal, 0.0) * viewMatrix).xyz));
        vec3 roomMirrored = lineTurned(turnBack, normalize((vec4(reflect(-geometryViewDir, geometryNormal), 0.0) * viewMatrix).xyz));
        if (uHubOn > 0.5) {
          Bounce bounce = hubBounceAt(vHallPosition, roomNormal, roomMirrored);
          irradiance += bounce.irradiance;
          radiance += bounce.radiance;
        }
        if (uHallsOn > 0.5) {
          float hall = floor(-vHallPosition.z / ${HALL_LENGTH.toFixed(1)});
          for (int i = -1; i <= 1; i++) {
            float index = hall + float(i);
            int slot = int(mod(index, ${SLOTS}.0));
            vec3 fromLamp = vHallPosition + vec3(0.0, 0.0, (index + 0.5) * ${HALL_LENGTH.toFixed(1)});
            vec3 fairyLevel = texelFetch(uHalls, ivec2(slot, 1), 0).rgb;
            if (fairyLevel.r + fairyLevel.g + fairyLevel.b > 0.001) {
              Bounce bounce = hallBounceAt(fromLamp, roomNormal, roomMirrored, 1);
              irradiance += fairyLevel * bounce.irradiance;
              radiance += fairyLevel * bounce.radiance;
            }
            vec3 level = texelFetch(uHalls, ivec2(slot, 0), 0).rgb;
            if (level.r + level.g + level.b < 0.001) continue;
            vec3 toLamp = vec3(0.0, ${LAMP_HEIGHT.toFixed(2)}, 0.0) - fromLamp;
            float reach = length(toLamp);
            vec3 direction = toLamp / reach;
            // The shade keeps it off the ceiling, all but a little. scripts/bake-light.ts has the same one.
            float shade = mix(0.05, 1.0, smoothstep(0.02, 0.42, direction.y));
            IncidentLight lamp;
            lamp.direction = normalize((viewMatrix * vec4(lineTurned(turnHere, direction), 0.0)).xyz);
            lamp.color = level * shade / max(reach * reach, 0.35);
            lamp.visible = true;
            RE_Direct(lamp, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight);
            Bounce bounce = hallBounceAt(fromLamp, roomNormal, roomMirrored, 0);
            irradiance += level * bounce.irradiance;
            radiance += level * bounce.radiance;
          }
          for (int i = 0; i < ${STAGE.most}; i++) {
            if (uStages[i].w > 0.0) {
              vec3 toStage = uStages[i].xyz - vHallPosition;
              IncidentLight stage;
              stage.direction = normalize((viewMatrix * vec4(lineTurned(turnHere, normalize(toStage)), 0.0)).xyz);
              stage.color = uStages[i].w * lightOfStage(toStage, sign(uStages[i].x));
              stage.visible = true;
              RE_Direct(stage, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight);
            }
          }
        }`,
      )
      .replace(
        "#include <fog_fragment>",
        THREE.ShaderChunk.fog_fragment.replace(", fogColor,", /* glsl */ `, mix(${glslColor(SHADE)}, fogColor, max(smoothstep(${MIST.from.toFixed(1)}, ${MIST.until.toFixed(1)}, vFogDepth), min(10.0 * distance(fogColor, uAir), 1.0))),`),
      );
  };
  material.customProgramCacheKey = () => "lit-by-halls";
}

const ownCopies = new WeakMap<THREE.Material, THREE.Material>();
/** The copy of a material for what no paint gets on, whatever becomes of the hall it is in. */
export function keepsItsColors<T extends THREE.Material>(material: T): T {
  let copy = ownCopies.get(material);
  if (!copy) {
    copy = material.clone();
    copy.defines = { ...material.defines, KEEPS_ITS_COLORS: "" };
    // Three leaves these behind when it copies.
    copy.onBeforeCompile = material.onBeforeCompile;
    if (Object.hasOwn(material, "customProgramCacheKey")) copy.customProgramCacheKey = material.customProgramCacheKey;
    ownCopies.set(material, copy);
  }
  return copy as T;
}
