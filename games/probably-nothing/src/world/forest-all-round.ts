import * as THREE from "three";
import { clamp } from "../engine/math.ts";
import { belongsOutside } from "../engine/raytrace-surface.ts";
import { ATMOSPHERE_OF_AN_HOUR, LAYER_OF_THE_WOOD } from "./daylight-shaders.ts";
import { line } from "./line.ts";

/** Metres. Nothing is measured from it: it is drawn behind all else, however far away that is. */
const RADIUS = 60;
/** How far below the rails the ground is, and never higher than this under the lowest of them. */
const GROUND = 0.4;
/** Sharper than what is behind a window, and softer than what stands before it. */
const SHARPNESS = 0.6;
/** Metres: how much of the line counts for that, behind and ahead, and how often it is looked up. */
const [BEHIND, AHEAD, LOOKS_EVERY] = [12, 58, 2];

const UNDER_TREES = { light: 0.46, shaded: 0.64 };

/** Everything by the way that somebody looks, so nothing in it has an edge. There are no more reads of a picture than a window has. */
const FRAGMENT = /* glsl */ `
${LAYER_OF_THE_WOOD}
${ATMOSPHERE_OF_AN_HOUR}
varying vec3 vWay;
/** From the world to where the line goes, and how far below the eye the ground is. */
uniform float uHeading, uGround;
uniform vec3 uForestAir, uSunFrom;
uniform sampler2D uLeafShadow;
/** Times that a layer goes round. They are whole, so it meets itself behind whoever looks. */
const float ROUND = 6.2831853, FAR_ZOOM = 2.0 * ALL_ROUND / ROUND, UNDER_ZOOM = 5.0 * ALL_ROUND / ROUND;
void main() {
  vec3 way = normalize(vWay);
  float angle = atan(way.x, -way.z) + uHeading, flat_ = max(length(way.xz), 1e-3), high = way.y / flat_;
  // Behind the eye is where it wraps, wherever the line goes.
  angle = mod(angle + ROUND * 0.5, ROUND);
  float toSun = acos(clamp(dot(way, uSunFrom), -1.0, 1.0)), up = max(high, -0.06);

  vec2 at = vec2(angle * FAR_ZOOM + 0.35, up * FAR_ZOOM * 0.92 + 0.02);
  float house = smoothstep(1.13, 1.16, mod(at.x, ALL_ROUND)) * smoothstep(1.4, 1.37, mod(at.x, ALL_ROUND));
  vec3 seen = layer(uFar, uFarSharp, at, FAR, uSharpness).rgb;
  if (house > 0.0) seen = mix(seen, layer(uFar, uFarSharp, at + vec2(0.27, 0.0), FAR, uSharpness).rgb, house);
  // Overhead are the crowns of the same trees, as somebody sees them who lies on their back. Up and down in the picture they are seen to and fro, so there is no edge.
  float overhead = smoothstep(0.47, 0.8, high);
  if (overhead > 0.0) {
    vec2 from = way.xz / max(way.y, 0.3);
    vec3 crowns = layer(uFar, uFarSharp, vec2(0.4 + from.x * 0.42, 0.745 + 0.19 * (abs(mod(from.y * 2.2, 4.0) - 2.0) - 1.0)), FAR, uSharpness).rgb;
    seen = mix(seen, mix(crowns, vec3(0.93, 0.95, 0.72), 0.3 * smoothstep(0.75, 1.0, way.y)), overhead);
  }
  seen = atThisHour(seen);

  // Nearer trunks, turned by a third so that they stand between the others. They are paler than from a window: there is air before them.
  at = vec2(angle * FAR_ZOOM + ALL_ROUND / 3.0, up * FAR_ZOOM * 0.92);
  vec4 trunks = layer(uTrunks, uTrunksSharp, at, FAR, uSharpness);
  seen = mix(seen, mix(uForestAir * 0.45, atThisHour(trunks.rgb), 0.8), trunks.a * smoothstep(0.86, 0.6, high));
  // Air before all of it, and most of it low down: whatever stands here is darker than what is behind.
  seen = mix(seen, uForestAir, 0.05 + 0.17 * smoothstep(0.42, 0.0, abs(high - 0.03)));

  // The ground, up to where the ferns begin.
  if (way.y < 0.0) {
    // Seen from high up it is as near as from the rails, or there would be no grass, only air.
    float metres = min(uGround, 2.4) / -high;
    vec2 place = (cameraPosition.xz + way.xz / flat_ * metres) * 0.11;
    float tufts = texture2D(uLeafShadow, place * 2.3, 1.0).r * 0.45 + texture2D(uLeafShadow, place * 0.6 + 0.3, 1.5).r * 0.55;
    vec3 grass = atThisHour(mix(vec3(0.38, 0.45, 0.24), vec3(0.58, 0.63, 0.36), 0.35 * smoothstep(0.1, 1.0, tufts)));
    grass = mix(grass, uForestAir, 0.75 * smoothstep(10.0, 34.0, metres));
    seen = mix(seen, grass, smoothstep(-0.03, -0.075, high));
  }
  at = vec2(angle * UNDER_ZOOM, 0.12 - (0.15 - high) * UNDER_ZOOM);
  vec4 under = layer(uUnder, uUnderSharp, at, UNDER, uSharpness);
  seen = mix(seen, mix(uForestAir * 0.7, atThisHour(under.rgb), 0.7), under.a * smoothstep(0.15, 0.142, high) * smoothstep(-0.12, -0.05, high));

  // The sun behind the leaves, with nothing in it that moves. Between them it comes in shafts that all begin where it is.
  vec3 aside = normalize(cross(uSunFrom, vec3(0.0, 1.0, 0.0))), over = cross(aside, uSunFrom);
  vec2 round_ = normalize(vec2(dot(way, aside), dot(way, over)) + 1e-5);
  float shafts = smoothstep(0.12, 0.95, texture2D(uLeafShadow, round_ * 0.31 + 0.4, 4.5).r) * smoothstep(0.03, 0.2, toSun) * smoothstep(-0.02, 0.12, high);
  seen += mix(uGlowColor, vec3(0.9), 0.35) * uTint * uGlow * (0.42 * exp(-toSun * 4.0) + 0.03 * exp(-toSun * 1.2) + 0.4 * shafts * exp(-toSun * 2.2));
  // It is the light that is behind something, not a colour of its own.
  seen = mix(vec3(dot(seen, vec3(0.2126, 0.7152, 0.0722))), seen, 0.92);
  gl_FragColor = vec4(shown(seen), 1.0);
}
`;
const VERTEX = /* glsl */ `
varying vec3 vWay;
void main() {
  vec3 world = (modelMatrix * vec4(position, 1.0)).xyz;
  vWay = world - cameraPosition;
  gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
  // As far as anything can be.
  gl_Position.z = gl_Position.w * 0.99999;
}
`;

/**
 * What there is once the halls have gone: the wood that was behind every hole, on all sides and overhead. It is the same
 * three photographs, and one more mesh. Made by `Daylight`, which knows the hour. Give the fog `air`, or what is far away
 * looks cut out.
 */
export class ForestAllRound {
  readonly object: THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial>;
  /** Everything a long way off goes this way. It changes with the hour. */
  readonly air: THREE.Color;
  private readonly heading = { value: 0 };
  private readonly ground = { value: 2 };

  constructor(uniforms: Record<string, THREE.IUniform>, /** Whether there are pictures in detail, and it is not only seen softly. */ isDetailed: boolean) {
    this.air = uniforms["uForestAir"]!.value as THREE.Color;
    const { heading: uHeading, ground: uGround } = this;
    this.object = new THREE.Mesh(new THREE.SphereGeometry(RADIUS, 32, 16), belongsOutside(new THREE.ShaderMaterial({ vertexShader: VERTEX, fragmentShader: FRAGMENT, uniforms: { ...uniforms, uHeading, uGround, uSharpness: { value: isDetailed ? SHARPNESS : 0 } }, side: THREE.BackSide })));
    this.object.visible = false;
    this.object.frustumCulled = false;
    // After everything solid, which hides much of it.
    this.object.renderOrder = 7;
    this.object.userData["unbent"] = true;
    this.object.onBeforeRender = (_, __, camera) => {
      this.ground.value = Math.max(0.3, camera.matrixWorld.elements[13]! - this.object.position.y);
      this.object.material.uniformsNeedUpdate = true;
    };
  }
  /** For `scene.environmentIntensity` once there are no halls: a sunny afternoon has all of it, a moon a fifth, and less wherever something enormous stands before it (`shade`, 0 to 1). */
  lightOnThings(shade: number): number {
    const { r, g, b } = this.air;
    return UNDER_TREES.light * clamp((0.3 * r + 0.6 * g + 0.1 * b) / 0.6, 0.2, 1) * (1 - UNDER_TREES.shaded * shade);
  }
  /** Round whatever stands at `z` on the line. Its origin is on the ground, which is level, under the lowest of the rails and `above` metres further down. */
  placeAt(z: number, above: number): void {
    const { position, turn } = line.at(z);
    const rails = Array.from({ length: Math.ceil((AHEAD + BEHIND) / LOOKS_EVERY) + 1 }, (_, i) => line.at(z + BEHIND - i * LOOKS_EVERY).position.y);
    this.object.position.set(position.x, Math.min(...rails) - GROUND - above, position.z);
    this.heading.value = new THREE.Euler().setFromQuaternion(turn, "YXZ").y;
  }
  dispose(): void {
    this.object.removeFromParent();
    this.object.geometry.dispose();
    this.object.material.dispose();
  }
}
