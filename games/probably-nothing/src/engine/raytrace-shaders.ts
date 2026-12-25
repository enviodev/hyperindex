import * as THREE from "three";
import { INK } from "./cartoon.ts";
import { DRAWN_COLOR } from "./raytrace-surface.ts";

/** No thing has this much of its light from the air: raytrace-surface.ts gives them 0.99 at most. */
export const IS_OUTSIDE = "bool isOutside(float packed) { return packed > 0.995; }";
/** Shared by every pass. `uLens` is what turns a direction into a place on the screen. */
const COMMON = /* glsl */ `
#define SKY 800.0
uniform vec2 uLens;
vec3 viewPosition(vec2 uv, float depth) { return vec3((uv * 2.0 - 1.0) * uLens * depth, -depth); }
vec2 screenOf(vec3 view) { return view.xy / (uLens * max(-view.z, 1e-4)) * 0.5 + 0.5; }
vec3 decodeNormal(vec2 encoded) {
  vec2 f = encoded * 2.0 - 1.0;
  vec3 n = vec3(f, 1.0 - abs(f.x) - abs(f.y));
  float fold = max(-n.z, 0.0);
  n.xy += vec2(n.x >= 0.0 ? -fold : fold, n.y >= 0.0 ? -fold : fold);
  return normalize(vec3(vec2(n.x + n.y, n.y - n.x) * 0.70710678, n.z));
}
float luminanceOf(vec3 color) { return dot(color, vec3(0.2126, 0.7152, 0.0722)); }
/** What raytrace-surface.ts packed into one byte: whether it is the world outside, whether the thing moves by itself, and the ambient share. */
${IS_OUTSIDE}
bool movesByItself(float packed) { return packed > 0.496 && !isOutside(packed); }
float ambientShareOf(float packed) { return isOutside(packed) ? 0.0 : (packed - (movesByItself(packed) ? 0.5 : 0.0)) / 0.49; }
`;

const FOG = /* glsl */ `
/** How much of what is this far away the fog leaves. */
float throughFog(float depth) { return uFog.x > 0.0 ? exp(-pow(uFog.x * depth, 2.0)) : uFog.z > 0.0 ? 1.0 - smoothstep(uFog.y, uFog.z, depth) : 1.0; }
/** Film gives up on what is this bright, and unbounded it would drown the picture in bloom. */
vec3 withoutGlare(vec3 color) {
  float bright = luminanceOf(color), glare = max(bright - 1.5, 0.0);
  return color * (bright - glare + glare / (1.0 + glare / 2.0)) / max(bright, 1e-4);
}
`;
/** What is on the screen, for light that is laid over it afterwards and has to know what it falls on. raytrace.ts fills it in before that is drawn. */
export const drawnUniforms = {
  tDrawnColor: { value: null as THREE.Texture | null },
  tDrawnDepth: { value: null as THREE.Texture | null },
  tDrawnSurface: { value: null as THREE.Texture | null },
  tDrawnPaint: { value: null as THREE.Texture | null },
  uLens: { value: new THREE.Vector2() },
  uNearFar: { value: new THREE.Vector2() },
  uFog: { value: new THREE.Vector3() },
};
export const DRAWN = /* glsl */ `${COMMON}
uniform highp sampler2D tDrawnDepth;
uniform sampler2D tDrawnColor, tDrawnSurface, tDrawnPaint;
uniform vec2 uNearFar;
uniform vec3 uFog;
float drawnMetres(vec2 uv) { return uNearFar.x * uNearFar.y / (uNearFar.y - texture(tDrawnDepth, uv).r * (uNearFar.y - uNearFar.x)); }
/** The same for whatever casts a shadow: its edge is not in stairs. */
float drawnMetresSmoothly(vec2 uv) { return 1.0 / max(textureLod(tDrawnColor, uv, 0.0).a, 1.0 / SKY); }
${FOG}
`;

/** Where a point of this frame was on the screen in the last one. */
const REPROJECT = /* glsl */ `
uniform mat4 uCameraWorld, uPreviousView;
uniform vec2 uPreviousLens;
uniform vec3 uMovingFrom, uMovingTo;
/** From the world to the moving box, and from the world now to where that part of it was. */
uniform mat4 uMovingFrame, uMovingBack;
/** xy: place on the last screen, z: how far away it was then. */
vec3 lastFrame(vec3 view) {
  vec3 world = (uCameraWorld * vec4(view, 1.0)).xyz;
  vec3 inFrame = (uMovingFrame * vec4(world, 1.0)).xyz;
  if (all(greaterThan(inFrame, uMovingFrom)) && all(lessThan(inFrame, uMovingTo))) world = (uMovingBack * vec4(world, 1.0)).xyz;
  vec3 previous = (uPreviousView * vec4(world, 1.0)).xyz;
  return vec3(previous.xy / (uPreviousLens * max(-previous.z, 1e-4)) * 0.5 + 0.5, -previous.z);
}
`;

export const FULLSCREEN_VERTEX = /* glsl */ `
out vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 1.0, 1.0); }
`;

/** Half the resolution: the nearest of each four pixels, so thin things don't vanish. */
export const SHRINK = /* glsl */ `
layout(location = 0) out float depthOut;
layout(location = 1) out vec4 surfaceOut;
uniform sampler2D tDepth, tSurface;
uniform vec2 uNearFar;
void main() {
  ivec2 corner = ivec2(gl_FragCoord.xy) * 2, last = textureSize(tDepth, 0) - 1, nearest = min(corner, last);
  float depth = 1.0;
  for (int i = 0; i < 4; i++) {
    ivec2 at = min(corner + ivec2(i & 1, i >> 1), last);
    float here = texelFetch(tDepth, at, 0).r;
    if (here < depth) { depth = here; nearest = at; }
  }
  depthOut = uNearFar.x * uNearFar.y / (uNearFar.y - depth * (uNearFar.y - uNearFar.x));
  surfaceOut = texelFetch(tSurface, nearest, 0);
}
`;

/** What a ray picks up where it lands: the light on the screen, and what bounced there last frame. */
export const RADIANCE = /* glsl */ `
layout(location = 0) out vec4 radianceOut;
in vec2 vUv;
uniform sampler2D tColor, tPaint, tDepth, tBounced;
uniform float uHistory;
${COMMON}${DRAWN_COLOR}${REPROJECT}
void main() {
  float depth = texelFetch(tDepth, ivec2(gl_FragCoord.xy), 0).r;
  if (depth > SKY) { radianceOut = vec4(0.0); return; }
  vec3 color = drawnColor(texture(tColor, vUv).rgb);
  // More than is true, for what is brightest: the player should see the searchlight fill a room.
  color *= 1.0 + 1.2 * smoothstep(0.25, 1.8, luminanceOf(color));
  vec3 paint = texture(tPaint, vUv).rgb;
  vec3 then = lastFrame(viewPosition(vUv, depth));
  if (uHistory > 0.5 && all(lessThan(abs(then.xy - 0.5), vec2(0.5)))) color += paint * paint * texture(tBounced, then.xy).rgb * 0.85;
  // One pixel of filament must not light a whole wall one frame and miss it the next.
  radianceOut = vec4(color * min(1.0, 7.0 / max(luminanceOf(color), 1e-4)), 1.0);
}
`;

export const TRACE = /* glsl */ `
layout(location = 0) out vec4 bouncedOut;
layout(location = 1) out vec4 mirroredOut;
in vec2 vUv;
uniform sampler2D tDepth, tSurface, tRadiance;
uniform float uFrame;
${COMMON}
const float REACH = 6.0;
const float MIRROR_REACH = 16.0;
const float OCCLUSION_REACH = 2.0;

float interleaved(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }

struct Hit { bool found; vec2 uv; float travelled; float depth; };

/** Walks along a ray and compares it with the depth buffer. Steps get longer as it goes. */
Hit march(vec3 origin, vec3 direction, float reach, int steps, float jitter, float bias, bool refine) {
  if (direction.z > 0.0) reach = min(reach, (-origin.z - 0.05) / direction.z);
  float before = 0.0;
  for (int i = 0; i < steps; i++) {
    float part = (float(i) + jitter) / float(steps);
    float travelled = reach * part * part;
    vec3 at = origin + direction * travelled;
    vec2 uv = screenOf(at);
    if (any(greaterThan(abs(uv - 0.5), vec2(0.5)))) break;
    float scene = textureLod(tDepth, uv, 0.0).r;
    float behind = -at.z - scene;
    // The depth buffer has no backs. Things are taken to be as thick as a plank, or as the step.
    if (behind > bias && behind < 0.16 + (travelled - before) * (0.35 + abs(direction.z)) + scene * 0.01) {
      if (refine) {
        float low = before, high = travelled;
        for (int j = 0; j < 4; j++) {
          float middle = (low + high) * 0.5;
          vec3 probe = origin + direction * middle;
          if (-probe.z - textureLod(tDepth, screenOf(probe), 0.0).r > bias) high = middle; else low = middle;
        }
        travelled = high;
        uv = screenOf(origin + direction * high);
      }
      return Hit(true, uv, travelled, scene);
    }
    before = travelled;
  }
  return Hit(false, vec2(0.0), reach, 0.0);
}

/** Fades what is found near the border of the screen, or it would pop when it leaves. */
float border(vec2 uv) {
  vec2 inside = smoothstep(vec2(0.0), vec2(0.07), 0.5 - abs(uv - 0.5));
  return inside.x * inside.y;
}

vec3 gather(Hit hit, vec3 direction, float spread) {
  float footprint = hit.travelled * spread / (uLens.y * hit.depth) * float(textureSize(tRadiance, 0).y) * 0.5;
  vec3 light = textureLod(tRadiance, hit.uv, clamp(log2(max(footprint, 1.0)), 0.0, 5.0)).rgb;
  vec3 normal = decodeNormal(textureLod(tSurface, hit.uv, 0.0).xy);
  // The back of a thing is not lit like its front.
  light *= smoothstep(0.25, -0.1, dot(normal, direction));
  return light * border(hit.uv);
}

void main() {
  float depth = texelFetch(tDepth, ivec2(gl_FragCoord.xy), 0).r;
  if (depth > SKY) { bouncedOut = vec4(0.0, 0.0, 0.0, 1.0); mirroredOut = vec4(0.0); return; }
  vec4 surface = texelFetch(tSurface, ivec2(gl_FragCoord.xy), 0);
  vec3 normal = decodeNormal(surface.xy);
  vec3 position = viewPosition(vUv, depth);
  vec3 eye = normalize(-position);
  float bias = 0.012 + depth * 0.004;
  vec3 origin = position + normal * bias * 1.5 + eye * bias;

  vec3 up = abs(normal.z) < 0.9 ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0);
  vec3 tangent = normalize(cross(up, normal)), bitangent = cross(normal, tangent);
  // Each pixel starts somewhere else in one sequence that fills the hemisphere evenly over time.
  vec3 start = vec3(interleaved(gl_FragCoord.xy), interleaved(gl_FragCoord.yx + 47.3), interleaved(gl_FragCoord.xy * vec2(1.0, -1.0) + 91.7));

  vec4 bounced = vec4(0.0);
  for (int i = 0; i < RAYS; i++) {
    vec3 pick = fract(start + (uFrame * float(RAYS) + float(i)) * vec3(0.8191725134, 0.6710436067, 0.5497004779));
    float radius = sqrt(pick.x), angle = pick.y * 6.2831853;
    vec3 direction = normalize(tangent * radius * cos(angle) + bitangent * radius * sin(angle) + normal * sqrt(max(0.0, 1.0 - pick.x)));
    Hit hit = march(origin, direction, REACH, RAY_STEPS, 0.15 + pick.z * 0.85, bias, false);
    vec3 light = vec3(0.0);
    float open = 1.0;
    if (hit.found) {
      light = gather(hit, direction, 0.12);
      open = smoothstep(0.0, OCCLUSION_REACH, hit.travelled);
    }
    bounced += vec4(light * min(1.0, 5.0 / max(luminanceOf(light), 1e-4)), open);
  }
  bouncedOut = bounced / float(RAYS);

  mirroredOut = vec4(0.0);
  float roughness = surface.z;
  if (roughness < 0.8) {
    vec3 pick = fract(start.yzx + uFrame * vec3(0.7548776662, 0.5698402910, 0.6180339887));
    float alpha = roughness * roughness;
    // Cuts the long tail of the highlight, which is where fireflies live.
    pick.x *= 0.75;
    float cosine = sqrt((1.0 - pick.x) / (1.0 + (alpha * alpha - 1.0) * pick.x));
    float sine = sqrt(max(0.0, 1.0 - cosine * cosine)), angle = pick.y * 6.2831853;
    vec3 facet = normalize(tangent * sine * cos(angle) + bitangent * sine * sin(angle) + normal * cosine);
    vec3 direction = reflect(-eye, facet);
    direction += normal * max(0.0, 0.02 - dot(direction, normal)) * 1.5;
    direction = normalize(direction);
    Hit hit = march(origin, direction, MIRROR_REACH, MIRROR_STEPS, 0.2 + pick.z * 0.8, bias, true);
    vec3 light = hit.found ? gather(hit, direction, 0.02 + alpha * 0.4) : vec3(0.0);
    mirroredOut = vec4(light * min(1.0, 5.0 / max(luminanceOf(light), 1e-4)), 1.0);
  }
}
`;

/** Adds this frame's few rays to those of the frames before it. */
export const ACCUMULATE = /* glsl */ `
layout(location = 0) out vec4 bouncedOut;
layout(location = 1) out vec4 mirroredOut;
layout(location = 2) out vec4 memoryOut;
in vec2 vUv;
uniform sampler2D tDepth, tSurface, tPaint, tBounced, tMirrored, tLastBounced, tLastMirrored, tLastMemory;
uniform float uHistory, uLongest, uLongestMoving;
${COMMON}${REPROJECT}
/** In any of the four pixels this one stands for. */
bool isMover(ivec2 here) {
  ivec2 end = textureSize(tPaint, 0) - 1;
  for (int i = 0; i < 4; i++) if (movesByItself(texelFetch(tPaint, min(here * 2 + ivec2(i & 1, i >> 1), end), 0).w)) return true;
  return false;
}
void main() {
  ivec2 here = ivec2(gl_FragCoord.xy), last = textureSize(tDepth, 0) - 1;
  float depth = texelFetch(tDepth, here, 0).r;
  vec4 bounced = texelFetch(tBounced, here, 0), mirrored = texelFetch(tMirrored, here, 0);
  if (depth > SKY) { bouncedOut = bounced; mirroredOut = mirrored; memoryOut = vec4(depth, 0.0, 0.0, 1.0); return; }

  vec4 oldBounced = vec4(0.0), oldMirrored = vec4(0.0);
  float found = 0.0, frames = 0.0;
  vec3 view = viewPosition(vUv, depth);
  vec3 then = lastFrame(view);
  if (uHistory > 0.5 && all(lessThan(abs(then.xy - 0.5), vec2(0.5)))) {
    vec3 normal = decodeNormal(texelFetch(tSurface, here, 0).xy);
    float tolerance = 0.015 + then.z * 0.012 / clamp(dot(normal, normalize(-view)), 0.12, 1.0);
    vec2 at = then.xy * vec2(last + 1) - 0.5, part = fract(at);
    for (int i = 0; i < 4; i++) {
      ivec2 corner = ivec2(i & 1, i >> 1), pixel = clamp(ivec2(floor(at)) + corner, ivec2(0), last);
      vec4 memory = texelFetch(tLastMemory, pixel, 0);
      if (abs(memory.x - then.z) > tolerance) continue;
      float weight = (corner.x == 1 ? part.x : 1.0 - part.x) * (corner.y == 1 ? part.y : 1.0 - part.y) + 1e-3;
      oldBounced += texelFetch(tLastBounced, pixel, 0) * weight;
      oldMirrored += texelFetch(tLastMirrored, pixel, 0) * weight;
      frames += memory.y * weight;
      found += weight;
    }
  }
  if (found < 0.02) { bouncedOut = bounced; mirroredOut = mirrored; memoryOut = vec4(depth, 1.0, 0.0, 1.0); return; }
  oldBounced /= found; oldMirrored /= found; frames = min(frames / found + 1.0, isMover(here) ? uLongestMoving : uLongest);

  // Old light that none of the pixels around here can still see has moved on, and so must this.
  vec4 sum = vec4(0.0), squares = vec4(0.0), mirrorSum = vec4(0.0), mirrorSquares = vec4(0.0);
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    ivec2 pixel = clamp(here + ivec2(x, y) * 2, ivec2(0), last);
    vec4 near = texelFetch(tBounced, pixel, 0), mirror = texelFetch(tMirrored, pixel, 0);
    sum += near; squares += near * near; mirrorSum += mirror; mirrorSquares += mirror * mirror;
  }
  sum /= 9.0; mirrorSum /= 9.0;
  vec4 slack = sqrt(max(squares / 9.0 - sum * sum, 0.0)) * 1.1 + 0.004;
  vec4 mirrorSlack = sqrt(max(mirrorSquares / 9.0 - mirrorSum * mirrorSum, 0.0)) * 1.3 + 0.004;
  // A pull, not a snap: a hard clamp against noise is itself noise.
  oldBounced = mix(oldBounced, clamp(oldBounced, sum - slack, sum + slack), 0.35);
  oldMirrored = mix(oldMirrored, clamp(oldMirrored, mirrorSum - mirrorSlack, mirrorSum + mirrorSlack), 0.5);
  float fresh = 1.0 / frames;
  bouncedOut = mix(oldBounced, bounced, fresh);
  mirroredOut = mix(oldMirrored, mirrored, max(fresh, 0.06));
  memoryOut = vec4(depth, frames, 0.0, 1.0);
}
`;

/** Smooths along surfaces, never across an edge. Run again with a wider `uStride` each time. */
export const SMOOTH = /* glsl */ `
layout(location = 0) out vec4 bouncedOut;
layout(location = 1) out vec4 mirroredOut;
in vec2 vUv;
uniform sampler2D tDepth, tSurface, tBounced, tMirrored;
uniform int uStride;
${COMMON}
void main() {
  ivec2 here = ivec2(gl_FragCoord.xy), last = textureSize(tDepth, 0) - 1;
  float depth = texelFetch(tDepth, here, 0).r;
  vec4 bounced = texelFetch(tBounced, here, 0), mirrored = texelFetch(tMirrored, here, 0);
  bouncedOut = bounced;
  mirroredOut = mirrored;
  if (depth > SKY) return;
  vec4 surface = texelFetch(tSurface, here, 0);
  vec3 normal = decodeNormal(surface.xy), position = viewPosition(vUv, depth);
  float total = 1.0, mirrorTotal = 1.0;
  float sharp = mix(1.6, 0.12, smoothstep(0.1, 0.5, surface.z));
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    if (x == 0 && y == 0) continue;
    ivec2 pixel = here + ivec2(x, y) * uStride;
    if (any(lessThan(pixel, ivec2(0))) || any(greaterThan(pixel, last))) continue;
    float nearDepth = texelFetch(tDepth, pixel, 0).r;
    vec4 nearSurface = texelFetch(tSurface, pixel, 0);
    vec3 nearPosition = viewPosition((vec2(pixel) + 0.5) / vec2(last + 1), nearDepth);
    float offPlane = abs(dot(nearPosition - position, normal)) / (0.012 + depth * 0.006);
    float weight = exp(-offPlane) * pow(max(dot(normal, decodeNormal(nearSurface.xy)), 0.0), 10.0) * (x == 0 || y == 0 ? 0.62 : 0.38);
    bounced += texelFetch(tBounced, pixel, 0) * weight;
    total += weight;
    float mirrorWeight = weight * exp(-float((x * x + y * y) * uStride * uStride) * sharp * 0.25 - abs(nearSurface.z - surface.z) * 12.0);
    mirrored += texelFetch(tMirrored, pixel, 0) * mirrorWeight;
    mirrorTotal += mirrorWeight;
  }
  bouncedOut = bounced / total;
  mirroredOut = mirrored / mirrorTotal;
}
`;

/** Back at full resolution: paint times the light that bounced onto it, and reflections on top. */
export const COMBINE = /* glsl */ `
layout(location = 0) out vec4 colorOut;
in vec2 vUv;
uniform sampler2D tColor, tDepth, tSurface, tPaint, tHalfDepth, tHalfSurface, tBounced, tMirrored;
uniform vec2 uNearFar;
uniform vec3 uFog;
uniform float uBounce, uMirror, uOcclusion;
uniform int uShow;
${COMMON}${DRAWN_COLOR}${FOG}${INK}
void main() {
  ivec2 here = ivec2(gl_FragCoord.xy);
  vec4 kept = texelFetch(tColor, here, 0);
  vec3 color = drawnColor(kept.rgb);
  float deviceDepth = texelFetch(tDepth, here, 0).r;
  // What is see-through is drawn after this, and has to know what is in front of it.
  gl_FragDepth = deviceDepth;
  float depth = uNearFar.x * uNearFar.y / (uNearFar.y - deviceDepth * (uNearFar.y - uNearFar.x));
  colorOut = vec4(color, 1.0);
  if (depth > SKY) return;
  vec4 surface = texelFetch(tSurface, here, 0), paint = texelFetch(tPaint, here, 0);
  paint.rgb *= paint.rgb;
  vec3 normal = decodeNormal(surface.xy);

  float isDrawing = smoothstep(0.0, 0.004, max(max(paint.r, paint.g), paint.b));
  // Fog has already been laid over the scene, so new light and ink have to come through as much of it.
  float through = throughFog(depth);
  float metalness = surface.w;
  vec4 bounced = vec4(0.0, 0.0, 0.0, 1.0);
  #ifdef TRACED
  ivec2 last = textureSize(tHalfDepth, 0) - 1;
  vec2 at = vUv * vec2(last + 1) - 0.5, part = fract(at);
  bounced = vec4(0.0);
  vec4 mirrored = vec4(0.0);
  float total = 0.0;
  for (int i = 0; i < 4; i++) {
    ivec2 corner = ivec2(i & 1, i >> 1), pixel = clamp(ivec2(floor(at)) + corner, ivec2(0), last);
    float weight = (corner.x == 1 ? part.x : 1.0 - part.x) * (corner.y == 1 ? part.y : 1.0 - part.y) + 0.02;
    weight *= exp(-abs(texelFetch(tHalfDepth, pixel, 0).r - depth) / (0.02 + depth * 0.02)) + 1e-4;
    weight *= pow(max(dot(normal, decodeNormal(texelFetch(tHalfSurface, pixel, 0).xy)), 0.0), 4.0) + 0.02;
    bounced += texelFetch(tBounced, pixel, 0) * weight;
    mirrored += texelFetch(tMirrored, pixel, 0) * weight;
    total += weight;
  }
  bounced /= total;
  mirrored /= total;

  vec3 eye = normalize(-viewPosition(vUv, 1.0));
  float facing = clamp(dot(normal, eye), 0.0, 1.0), roughness = surface.z;
  // Karis' fit of how much light a rough surface sends back towards the eye.
  vec4 r = roughness * vec4(-1.0, -0.0275, -0.572, 0.022) + vec4(1.0, 0.0425, 1.04, -0.04);
  float a004 = min(r.x * r.x, exp2(-9.28 * facing)) * r.x + r.y;
  vec2 fit = vec2(-1.04, 1.04) * a004 + r.zw;
  vec3 shine = mix(vec3(0.04), paint.rgb, metalness) * fit.x + fit.y;
  // Black paint is a lamp, a screen or a hole. None of them reflect here.
  shine *= isDrawing;

  float open = mix(1.0, bounced.a, uOcclusion);
  // Lamps throw soft light round corners, so they too get darker in a crevice, only less.
  float contact = open * open;
  color *= mix(mix(0.45, 1.0, contact), contact, ambientShareOf(paint.w));
  float rough = smoothstep(0.55, 0.8, roughness);
  vec3 light = paint.rgb * (1.0 - metalness) * bounced.rgb * uBounce + shine * mix(mirrored.rgb, bounced.rgb, rough) * uMirror;
  colorOut.rgb = color + light * through;
  #endif
  if (isDrawing > 0.5) {
    // Shade is plum: a painter changes the colour there, and does not only add black.
    float lit = luminanceOf(colorOut.rgb) / max(luminanceOf(paint.rgb), 0.02);
    float shade = (1.0 - smoothstep(0.04, 0.42, lit)) * (1.0 - metalness) * through;
    colorOut.rgb *= mix(vec3(1.0), vec3(1.04, 0.92, 1.42), shade);
  }
  // The ink is brown and never black: a darker crayon of the same colour.
  float ink = inkAt(vUv, kept.a, depth, normal, viewPosition(vUv, depth), isDrawing > 0.5) * uInk * mix(0.3, 1.0, through);
  // Half a line has to look half as dark, and that is not half of the light.
  vec3 left = mix(vec3(1.0), vec3(0.4, 0.32, 0.32), ink);
  colorOut.rgb = colorOut.rgb * left * left + vec3(0.0035, 0.0018, 0.0015) * ink;
  // Sunlight that is laid over this has to leave the ink dark.
  colorOut.a = 1.0 - min(1.12 * ink, 1.0);
  colorOut.rgb = withoutGlare(colorOut.rgb);
  if (uShow == 1) colorOut.rgb = bounced.rgb;
  if (uShow == 2) colorOut.rgb = vec3(bounced.a);
  if (uShow == 4) colorOut.rgb = normal * 0.5 + 0.5;
  if (uShow == 5) colorOut.rgb = paint.rgb;
}
`;
