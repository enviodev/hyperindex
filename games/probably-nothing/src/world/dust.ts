import * as THREE from "three";
import { approach, Random } from "../engine/math.ts";
import { isStill } from "../settings.ts";
import type { Cart } from "./cart.ts";
import { daylightUniforms } from "./daylight.ts";
import { DRAWING, DUST_PICTURE_GLSL, dustPictureUniforms } from "./dust-pictures.ts";
import { LIGHT_IN_THE_AIR, NEAR_HOLES } from "./daylight-shaders.ts";
import { airAt } from "./pace.ts";

/** So many float in the beam of each hole, slide down it with the light, and never leave it. */
const IN_EACH_BEAM = 260;
/** Those in the beams, then specks all around that only the lamp finds, and the few that float right before the eye, far out of its focus. */
const LAYERS = [
  { of: "beams", count: IN_EACH_BEAM * NEAR_HOLES, box: new THREE.Vector3(1, 1, 1) },
  { of: "lamp", count: 1000, box: new THREE.Vector3(7.4, 4.6, 17) },
  { of: "eye", count: 220, box: new THREE.Vector3(3.6, 2.6, 3.4) },
] as const;

/** Exported for test/light/dust-pictures.test.ts, which runs it. */
export const DUST_VERTEX = /* glsl */ `
${LIGHT_IN_THE_AIR}
${DUST_PICTURE_GLSL}#define HOLES ${NEAR_HOLES}
uniform float uTime, uPower, uHeight, uNear, uStir;
uniform vec3 uRoomMin, uRoomSize, uEye, uCart, uLampInWorld, uBeamInWorld, uBox;
uniform int uHoleCount;
uniform vec4 uHoles[HOLES], uHoleSizes[HOLES];
uniform vec3 uHoleWays[HOLES], uHoleLights[HOLES];
attribute vec4 aSeed;
varying vec3 vLight;
varying vec4 vShape;
void main() {
  vec3 light = vec3(0.004), p;
  // How much a mote is a part of what the dust draws.
  float sun = -1.0, drawn = 0.0;
  #ifdef IN_BEAMS
    // Each has a hole of its own, so it costs one look at that and not at all of them. A room has fewer holes, and two shares of motes for each.
    int own = uRoomSize.x > 0.0 && gl_VertexID % HOLES < 2 * uHoleCount ? gl_VertexID % HOLES % max(uHoleCount, 1) : gl_VertexID % HOLES;
    vec4 hole = uHoles[own], size = uHoleSizes[own];
    vec3 way = uHoleWays[own];
    vec2 wide = size.xy * 1.05 + 0.1;
    // Slowly to and fro across the light, and down with it. Where one starts again there is no light yet.
    vec2 sway = vec2(sin(uTime * 0.23 + aSeed.x * 40.0) * 0.3, cos(uTime * 0.19 + aSeed.y * 40.0) * 0.2 - uTime * 0.012 * (aSeed.x - 0.3));
    vec2 place = (fract(position.xy + sway / (2.0 * wide)) * 2.0 - 1.0) * wide;
    float along = fract(position.z + uTime * 0.03 * (0.4 + aSeed.x) / max(hole.w, 0.1)) * hole.w;
    p = hole.xyz + way * along + fromAcross(place, size.z);
    int which = (gl_VertexID - own) / HOLES;
    if (own == uPictureHole && which < ${DRAWING}) {
      // Some set out sooner than others, and they are all there in the end.
      drawn = smoothstep(aSeed.z * 0.35, aSeed.z * 0.35 + 0.65, uPicture.w);
      p = mix(p, uPicture.xyz + vec3(texelFetch(uPictureShape, ivec2(which, 0), 0).xy + sway * 0.01, 0.0), drawn);
      vec3 from = p - hole.xyz;
      along = through(from, size.z) / through(way, size.z);
      place = across(from - way * along, size.z);
    }
  #else
  // In a room by itself they fill the room, or are all round the eye.
  bool isRoom = uRoomSize.x > 0.0;
  vec3 box = isRoom && uNear < 0.5 ? uRoomSize : uBox, seed = position * box;
  p = seed + vec3(sin(uTime * 0.23 + seed.z * 3.0) * 0.3, uTime * -0.035 * (0.5 + aSeed.x) + sin(uTime * 0.31 + seed.x * 5.0) * 0.12, cos(uTime * 0.19 + seed.y * 4.0) * 0.3);
  // The box of motes travels with the eye, and wraps.
  vec3 corner = isRoom ? (uNear > 0.5 ? uEye - box * 0.5 : uRoomMin) : uNear > 0.5 ? uEye + vec3(-uBox.x * 0.5, -uBox.y * 0.5, -uBox.z - 0.12) : vec3(-uBox.x * 0.5, 0.0, uEye.z - uBox.z + 0.5);
  p = corner + mod(p - corner, box);
  #endif

  // The wagon parts the air, and leaves it turning.
  vec3 off = p - uCart;
  float close = exp(-dot(off.xy, off.xy) * 0.35) * uStir;
  float bow = close * exp(-pow(off.z + 1.5, 2.0) * 0.5), wake = close * smoothstep(-1.6, 0.4, off.z);
  p.xy += normalize(off.xy + 1e-3) * bow * 0.5;
  float swirl = uTime * (0.7 + aSeed.y) + aSeed.z * 6.28;
  p += vec3(cos(swirl), sin(swirl) * 0.7, sin(swirl * 0.6)) * wake * 0.28;

  vec3 world = bendPoint(p);
  vec4 view = viewMatrix * vec4(world, 1.0);
  vec3 fromLamp = world - uLampInWorld;
  float reach = length(fromLamp);
  float inside = smoothstep(0.965, 0.992, dot(fromLamp / reach, uBeamInWorld));
  light += vec3(1.0, 0.92, 0.78) * inside * 4.5 / (1.0 + reach * reach * 0.35) * uPower;
  // Outside the light they are as good as gone. That is what makes a shaft.
  #ifdef IN_BEAMS
    float lit = behindHole(place / size.xy, size.xy, along) * smoothstep(0.0, 0.6, along) * smoothstep(0.0, 0.3, hole.w - along) * step(0.03, p.y);
    if (lit > 0.01) {
      // The leaves outside shade them as they do the light around them.
      if (size.w > 0.5) lit *= sunReaches(world) * mix(betweenLeaves(place, hole, along), 1.0, drawn);
      if (own == uPictureHole && which < ${DRAWING}) lit *= uPictureLight;
      float towards = max(0.0, dot(normalize(world - cameraPosition), -bendDirection(way, p.z)));
      light += uHoleLights[own] * lit * (0.45 + 1.2 * towards * towards + 1.8 * pow(towards, 8.0));
    }
  #endif
  #ifdef NEAR_EYE
  for (int i = 0; i < HOLES; i++) {
    if (i >= uHoleCount) break;
    vec4 size = uHoleSizes[i];
    vec3 from = p - uHoles[i].xyz, way = uHoleWays[i];
    float along = through(from, size.z) / through(way, size.z);
    if (along < 0.0 || along > uHoles[i].w) continue;
    vec3 crossed = from - way * along;
    float lit = behindHole(across(crossed, size.z) / size.xy, size.xy, along);
    if (lit < 0.01) continue;
    if (size.w > 0.5) {
      if (sun < 0.0) sun = sunReaches(world);
      lit *= sun;
    }
    float towards = max(0.0, dot(normalize(world - cameraPosition), -bendDirection(way, p.z)));
    light += uHoleLights[i] * lit * (0.45 + 1.2 * towards * towards + 1.8 * pow(towards, 8.0));
  }
  #endif

  float away = max(0.05, -view.z), fromEye = distance(p, uEye);
  // They turn over as they go, once in a few seconds, and glint when they face the light.
  float tumble = sin(uTime * (0.5 + aSeed.y * 0.9) + aSeed.z * 6.28);
  float glint = 0.55 + 0.45 * tumble + 0.9 * pow(max(0.0, tumble), 12.0);
  float isLint = step(0.88, aSeed.w) * step(drawn, 0.5);
  // A line is a line only if none of it goes dark.
  glint = mix(glint, 1.4, drawn);
  float real = uHeight * (0.0022 + aSeed.x * aSeed.x * 0.0052) * (1.0 + isLint * 1.6) / away;
  // As wide as a lens makes it that looks at something further away.
  float blur = uNear > 0.5 ? uHeight * 0.0165 * (0.7 + aSeed.x * 0.6) * clamp(1.0 / away - 0.22, 0.0, 2.2) : uHeight * 0.0011 * clamp(3.0 / away, 0.0, 2.5);
  float shown = max(real + blur, 3.0);
  gl_PointSize = min(shown, uHeight * 0.085);
  vShape = vec4(isLint * step(blur, real * 2.4), aSeed.z * 6.28 + uTime * (aSeed.y - 0.5) * 0.8, clamp(blur / shown, 0.0, 1.0), aSeed.y);
  // The same light, spread over the circle it has become. Not quite: a wide one would vanish.
  float spread = pow(clamp((real + 0.6) / shown, 0.0, 1.0), uNear > 0.5 ? 1.15 : 1.4);
  vLight = light * glint * spread * mix(1.0, 0.62, uNear) * smoothstep(0.12, uNear > 0.5 ? 0.5 : 1.3, fromEye) * (1.0 - smoothstep(12.0, 16.5, away)) * 2.8;
  // Past white a small one loses its soft edge, and is a square.
  vLight /= 1.0 + max(vLight.r, max(vLight.g, vLight.b)) * 0.7;
  gl_Position = projectionMatrix * view;
  if (dot(vLight, vec3(1.0)) < 0.004) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}
`;
const FRAGMENT = /* glsl */ `
varying vec3 vLight;
varying vec4 vShape;
void main() {
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  float r = length(p), speck = pow(max(0.0, 1.0 - r * r), 1.6);
  // Out of focus: a disc with a bright edge, as wide open lenses draw them.
  float disc = smoothstep(1.0, 0.86, r) * (0.72 + 0.55 * smoothstep(0.35, 0.9, r));
  float shape = mix(speck, disc, smoothstep(0.55, 0.85, vShape.z));
  if (vShape.x > 0.5) {
    // Lint: a hair with a curl.
    float c = cos(vShape.y), s = sin(vShape.y);
    p = mat2(c, s, -s, c) * p;
    float bend = p.y - (p.x * p.x - 0.35) * (vShape.w * 1.4 - 0.7);
    shape = smoothstep(0.2, 0.04, abs(bend)) * smoothstep(0.92, 0.6, abs(p.x));
  }
  gl_FragColor = vec4(vLight * shape, 1.0);
}
`;

/** How strongly the wagon stirs them at a speed: 1 at its usual pace. */
export const stirAt = (speed: number): number => 1.4 * airAt(speed);
/** How fast the air takes that up, and comes to rest again. */
const STIRRED = 3;

/** Motes that can only be seen where the light is: the player's torch, and whatever comes in through the walls. */
export class Dust {
  readonly points = new THREE.Group();
  private readonly shared = {
    ...daylightUniforms,
    ...dustPictureUniforms,
    ...{ uRoomMin: { value: new THREE.Vector3() }, uRoomSize: { value: new THREE.Vector3() } },
    ...{ uTime: { value: 0 }, uEye: { value: new THREE.Vector3() }, uCart: { value: new THREE.Vector3() }, uStir: { value: 0 } },
    ...{ uLampInWorld: { value: new THREE.Vector3() }, uBeamInWorld: { value: new THREE.Vector3(0, 0, -1) }, uPower: { value: 1 }, uHeight: { value: 700 } },
  };
  private readonly layers: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>[];

  constructor() {
    const random = new Random("motes");
    this.layers = LAYERS.map(({ of, count, box }) => {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.BufferAttribute(Float32Array.from({ length: count * 3 }, () => random.next()), 3));
      geometry.setAttribute("aSeed", new THREE.BufferAttribute(Float32Array.from({ length: count * 4 }, () => random.next()), 4));
      const points = new THREE.Points(geometry, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { ...this.shared, uBox: { value: box }, uNear: { value: of === "eye" ? 1 : 0 } }, defines: of === "beams" ? { IN_BEAMS: "" } : of === "eye" ? { NEAR_EYE: "" } : {}, vertexShader: DUST_VERTEX, fragmentShader: FRAGMENT }));
      points.frustumCulled = false;
      points.renderOrder = 30;
      points.userData["unbent"] = true;
      return points;
    });
    this.points.add(...this.layers);
  }
  /** The inside of a room with no line through it. Without one the motes travel along the line. */
  set room(room: THREE.Box3) {
    this.shared.uRoomMin.value.copy(room.min);
    room.getSize(this.shared.uRoomSize.value);
  }
  /** `eye` is in line space. `height` is the picture's, in pixels. A room needs no cart. */
  update(dt: number, eye: THREE.Vector3, cart: Cart | null, height: number): void {
    const { shared } = this;
    if (!isStill()) shared.uTime.value += dt;
    shared.uEye.value.copy(eye);
    shared.uHeight.value = height;
    shared.uPower.value = cart?.power ?? 0;
    // Without a lamp nobody sees its motes.
    this.layers[1]!.visible = cart !== null;
    if (!cart) return;
    const speed = dt > 0 ? (cart.group.position.z - shared.uCart.value.z) / dt : 0;
    shared.uStir.value = isStill() ? 0 : approach(shared.uStir.value, stirAt(speed), STIRRED, dt);
    shared.uCart.value.set(0, 1, cart.group.position.z);
    shared.uLampInWorld.value.copy(cart.lampInWorld);
    shared.uBeamInWorld.value.copy(cart.beamInWorld);
  }
  dispose(): void {
    for (const { geometry, material } of this.layers) {
      geometry.dispose();
      material.dispose();
    }
  }
}
