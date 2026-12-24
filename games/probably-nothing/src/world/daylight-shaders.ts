import { LINE_GLSL } from "./line.ts";

/** Holes that light the dust. The nearest ones are enough: a mote further off can't be seen. */
export const NEAR_HOLES = 14;
/** Windows of the house that can be lit one by one. */
export const WINDOWS = 8;

/** What everything that is lit through the holes shares. Positions are in line space. */
export const LIGHT_IN_THE_AIR = /* glsl */ `
${LINE_GLSL}
uniform highp sampler2DShadow uSunShadow;
uniform mat4 uSunMatrix;
uniform float uHasSunShadow;
/** Whether the sun gets to a place in the world, whatever the hole it came through looks like. */
float sunReaches(vec3 world) {
  if (uHasSunShadow < 0.5) return 1.0;
  vec3 at = (uSunMatrix * vec4(world, 1.0)).xyz;
  if (any(greaterThan(abs(at - 0.5), vec3(0.5)))) return 0.0;
  return texture(uSunShadow, vec3(at.xy, at.z - 0.0012));
}
/** A hole is in a wall, in the roof where its \`side\` is 0, or straight ahead where it is 2. This is how far something goes through it. */
float through(vec3 v, float side) { return side == 0.0 ? v.y : side == 2.0 ? v.z : v.x; }
/** And this is how far it goes along its width and its height. */
vec2 across(vec3 v, float side) { return side == 0.0 ? v.zx : side == 2.0 ? v.xy : v.zy; }
vec3 fromAcross(vec2 at, float side) { return side == 0.0 ? vec3(at.y, 0.0, at.x) : side == 2.0 ? vec3(at, 0.0) : vec3(0.0, at.y, at.x); }
/** How much light there is \`along\` metres behind a hole, \`from\` its middle in halves of its size. Its edge gets softer on the way. */
float behindHole(vec2 from, vec2 halfSize, float along) {
  vec2 soft = (0.1 + along * 0.045) / halfSize;
  vec2 inside = 1.0 - smoothstep(1.0 - soft, 1.0 + soft * 0.6, abs(from));
  return inside.x * inside.y * step(0.0, along);
}
`;

/** The garden behind the window behind the furniture, worked out for every direction somebody can look in. */
export const OUTSIDE_VERTEX = /* glsl */ `
${LINE_GLSL}
attribute vec3 aPanel;
varying vec3 vOnLine, vWorld;
void main() {
  vOnLine = position + aPanel;
  vWorld = bendPoint(vOnLine);
  gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
}
`;
export const OUTSIDE_FRAGMENT = /* glsl */ `
${LINE_GLSL}
varying vec3 vOnLine, vWorld;
uniform sampler2D uView, uNextView, uWindowView, uLampView;
uniform float uMix, uBright, uSway, uTime, uSunSide, uGardenLamps, uGateLamp, uSmoke, uLamps[WINDOWS];
/** Where the windows of the house are in its picture, in degrees. */
uniform vec2 uWindows[WINDOWS];
uniform vec3 uCurtain, uRoom, uSkyColor, uTint;

const float WIDE = 240.0;
/** The pictures are of what is from 120 degrees left of the line to 120 right, 25 down to 50 up. */
vec2 inPicture(float side, float up) {
  // Past the edges there is only more of the same. Nobody can look there for long.
  float x = abs(mod(side / WIDE + 0.5 + 1.0, 2.0) - 1.0);
  return vec2(x, clamp((up + 25.0) / 75.0, 0.004, 0.996));
}
vec3 developed(vec3 kept) { return pow(kept, vec3(2.4)) * 4.0; }
float hash(float n) { return fract(sin(n * 78.233) * 43758.5453); }
/** 1 on a bar, soft at its edges. */
float bar(float x, float halfWidth, float soft) { return 1.0 - smoothstep(halfWidth - soft, halfWidth + soft, abs(x)); }
float box(vec2 p, vec2 halfSize) { vec2 d = abs(p) - halfSize; return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0); }
float limb(vec2 p, vec2 a, vec2 b, float r) { vec2 pa = p - a, ba = b - a; return length(pa - ba * clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0)) - r; }

/** Things of the child's room, close to the hole and out of focus. Distance to their outline, in metres. */
float furniture(float kind, vec2 p) {
  if (kind < 0.3) {
    // A turned bed post.
    float thick = 0.34 + 0.1 * sin(p.y * 2.3) + 0.16 * exp(-pow((p.y - 3.4) * 2.2, 2.0));
    return min(abs(p.x) - thick, box(p - vec2(3.0, 5.6), vec2(3.0, 0.45)));
  }
  if (kind < 0.65) {
    // A chair.
    float legs = min(limb(p, vec2(-1.5, -1.0), vec2(-1.25, 5.2), 0.2), limb(p, vec2(1.5, -1.0), vec2(1.25, 5.2), 0.2));
    return min(min(legs, box(p - vec2(0.0, 1.7), vec2(1.4, 0.11))), box(p - vec2(0.0, 5.3), vec2(1.75, 0.28)));
  }
  // A plant in a pot.
  float pot = box(p - vec2(0.0, 0.6), vec2(0.62 + p.y * 0.12, 0.75));
  float leaves = 9.0;
  for (int i = 0; i < 5; i++) { float a = (float(i) - 2.0) * 0.52; vec2 tip = vec2(sin(a), cos(a)) * (2.0 + 0.5 * sin(float(i) * 2.0)); leaves = min(leaves, limb(p, vec2(0.0, 1.3), vec2(0.0, 1.3) + tip, 0.13 + 0.16 * smoothstep(0.0, 2.6, length(p - vec2(0.0, 1.3))))); }
  return min(pot, leaves);
}

#ifdef ROOF
/** Out of a hole in the roof there is only the sky, and a frame across it. */
vec3 look() {
  vec3 way = straightenDirection(normalize(vWorld - cameraPosition), vOnLine.z);
  vec2 from = way.xz / max(way.y, 0.12);
  float bars = max(bar(mod(from.x + 0.8, 1.6) - 0.8, 0.04, 0.05), bar(mod(from.y + vOnLine.z * 0.03, 1.9) - 0.95, 0.04, 0.05));
  vec2 at = inPicture(uSunSide * 0.7 + from.x * 16.0, 36.0 + from.y * 3.0);
  vec3 above = mix(developed(texture2D(uView, at).rgb), developed(texture2D(uNextView, at).rgb), uMix) * uTint + uSkyColor * 0.25 * uBright;
  return mix(above, uRoom * 0.4 + uCurtain * uBright * 0.2, bars * 0.75);
}
#else
vec3 look() {
  vec3 way = straightenDirection(normalize(vWorld - cameraPosition), vOnLine.z);
  float side = degrees(atan(way.x, -way.z)), up = degrees(asin(clamp(way.y, -1.0, 1.0)));
  #ifdef AHEAD
    // The biggest hole of all looks straight at the house.
    float hand = 1.0, turned = side, middle = -24.0;
  #else
    float hand = vOnLine.x < 0.0 ? -1.0 : 1.0, turned = side - hand * 42.0, middle = hand < 0.0 ? -33.0 : 46.0;
  #endif

  // The house is so far away that it hardly moves. What is near the window moves with the window.
  // It is drawn smaller than it is, so that a gap has all of it, and about where somebody rolling past looks out.
  vec2 at = inPicture((turned + uSway) * 2.2 + middle, up * 2.1 + 9.0);
  vec3 garden = mix(developed(texture2D(uView, at).rgb), developed(texture2D(uNextView, at).rgb), uMix) * uTint;
  vec2 seenAt = vec2(at.x * WIDE - 120.0, at.y * 75.0 - 25.0);
  if (uSmoke > 0.01) {
    // Somebody is making toast.
    float rise = seenAt.y - 24.3;
    float drift = rise * 0.42 + sin(rise * 0.34 - uTime * 0.22) * (0.25 + rise * 0.06);
    float plume = smoothstep(1.0, 0.0, abs(seenAt.x + 34.1 - drift) / (0.9 + max(rise, 0.0) * 0.17)) * smoothstep(-0.6, 1.2, rise) * exp(-max(rise, 0.0) * 0.085);
    garden = mix(garden, uTint * vec3(1.5, 1.32, 1.2), plume * 0.5 * uSmoke);
  }
  // Each window has the light around it that is nearest to it.
  float weights = 1e-6, lit = 0.0;
  for (int i = 0; i < WINDOWS; i++) {
    vec2 off = seenAt - uWindows[i];
    float weight = exp(-dot(off, off) * 0.35) + 1e-5 / (1.0 + dot(off, off));
    weights += weight;
    lit += weight * uLamps[i];
  }
  garden += developed(texture2D(uWindowView, at).rgb) * lit / weights + developed(texture2D(uLampView, at).rgb) * uGardenLamps;
  if (uGateLamp > 0.01) {
    // It hangs from one hook, and there is a wind.
    vec2 off = seenAt - vec2(-15.0 + 1.3 * sin(uTime * 1.1), 4.0 + 0.25 * cos(uTime * 2.2));
    float far = length(off);
    garden += vec3(1.0, 0.58, 0.22) * uGateLamp * (3.6 * smoothstep(1.45, 1.05, far) * (1.0 + 0.3 * smoothstep(0.6, 1.1, far)) + 0.55 * exp(-far * 0.42) + 0.5 * exp(-dot(off - vec2(0.0, -5.0), off - vec2(0.0, -5.0)) * 0.03));
  }

  // Windows in a row, twelve panes each, with a pair of curtains between.
  #ifdef AHEAD
    float place = side + 36.0;
  #else
    float place = side * hand + vOnLine.z * 0.24 + (hand < 0.0 ? 4.0 : 60.0);
  #endif
  float pane = mod(place, 72.0) - 36.0;
  float edge = abs(pane);
  float frame = max(max(bar(pane, 0.5, 0.75), bar(edge - 14.0, 0.32, 0.7)), max(bar(up - 13.0, 0.4, 0.75), bar(up - 31.0, 1.0, 0.8)));
  vec3 paint = mix(uRoom * 0.55, uCurtain * uBright * 0.5, 0.35);
  vec3 seen = mix(garden, paint, frame * 0.82);
  // Curtains let the light through, in folds. They stir a little.
  float reach = 30.0 + 1.6 * sin(up * 0.05 + 1.0) + 0.5 * sin(uTime * 0.35 + up * 0.06 + floor(place / 72.0));
  float cloth = smoothstep(-1.1, 1.1, edge - reach);
  float folds = 0.62 + 0.24 * sin(pane * 1.9 + 0.9 * sin(up * 0.07)) + 0.14 * sin(pane * 0.83 + 2.0);
  vec3 through = uCurtain * uBright * (0.2 + 0.5 * folds * folds) * mix(0.75, 1.2, smoothstep(-12.0, 25.0, up)) + garden * 0.1;
  seen = mix(seen, through, cloth * 0.94);
  // The sill, and under it the wall and a floor with light on it.
  float below = smoothstep(-16.5, -18.5, up);
  float floorLight = 0.35 + 0.65 * smoothstep(-0.2, 0.5, sin(place * 0.16) * 0.8 + 0.3);
  vec3 under = mix(uRoom * 0.8 + uCurtain * uBright * 0.16, uRoom * 0.7 + uCurtain * uBright * 0.55 * floorLight, smoothstep(-22.0, -26.0, up));
  seen = mix(seen, under, below);
  seen = mix(seen, uCurtain * uBright * 0.75, bar(up + 17.0, 0.6, 0.7) * 0.8);

  #ifndef AHEAD
  // What stands between the bed and the window goes by at the speed it should.
  vec2 flat_ = vec2(way.x * hand, way.z);
  float along = vOnLine.z + flat_.y / max(flat_.x, 0.08) * (9.0 - abs(vOnLine.x));
  float nearest = floor(along / 15.0);
  vec2 ahead = flat_ / length(flat_);
  for (float i = -1.0; i <= 1.0; i++) {
    float index = nearest + i, seed = index + hand * 37.0;
    vec2 stands = vec2(8.2 + hash(seed) * 3.2, (index + 0.3 + 0.4 * hash(seed + 5.0)) * 15.0) - vec2(abs(vOnLine.x), vOnLine.z);
    float far = dot(stands, ahead);
    vec2 p = vec2(ahead.x * stands.y - ahead.y * stands.x, vOnLine.y + way.y / length(flat_) * far + 0.6);
    float blur = 0.2 + 0.012 * far;
    float outline = furniture(hash(seed + 11.0), p);
    float covers = smoothstep(blur, -blur, outline) * step(0.0, far);
    // The light curls round it.
    float rim = smoothstep(-blur * 3.4, blur * 0.6, outline);
    seen = mix(seen, uRoom * 0.5 + (uCurtain * uBright * 0.4 + garden * 0.12) * rim, covers * 0.95);
  }
  #endif
  return seen;
}
#endif
void main() { gl_FragColor = vec4(look(), 1.0); }
`;

/** One shaft: the way through a hole and on to where the light lands. */
export const SHAFT_VERTEX = /* glsl */ `
${LIGHT_IN_THE_AIR}
attribute vec4 aHole, aSize;
attribute vec3 aWay, aLight;
varying vec3 vOnLine, vWorld;
flat varying vec4 vHole, vSize;
flat varying vec3 vWay, vLight;
void main() {
  vHole = aHole; vSize = aSize; vWay = aWay; vLight = aLight;
  float along = (position.z + 0.5) * aHole.w;
  // A little wider than the hole: its edges are soft.
  vOnLine = aHole.xyz + aWay * along + fromAcross(position.xy * 2.0 * (aSize.xy + 0.1 + along * 0.05), aSize.z);
  vWorld = bendPoint(vOnLine);
  gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
}
`;
export const SHAFT_FRAGMENT = /* glsl */ `
precision highp sampler3D;
${LIGHT_IN_THE_AIR}
uniform sampler3D uNoise;
uniform float uTime, uHaze;
uniform vec3 uEye;
varying vec3 vOnLine, vWorld;
flat varying vec4 vHole, vSize;
flat varying vec3 vWay, vLight;
void main() {
  vec3 wayInWorld = normalize(vWorld - cameraPosition), way = straightenDirection(wayInWorld, vOnLine.z);
  // Across the hole and along the light. All three change evenly along the way somebody looks.
  float side = vSize.z, deep = through(vWay, side);
  vec3 from = vOnLine - vHole.xyz;
  float start = through(from, side) / deep, step_ = through(way, side) / deep;
  vec3 crossed = from - vWay * start, crossing = way - vWay * step_;
  vec3 low = vec3(across(crossed, side) / vSize.xy, start);
  vec3 by = vec3(across(crossing, side) / vSize.xy, step_);
  by += vec3(1e-5) * vec3(lessThan(abs(by), vec3(1e-5)));
  vec3 most = vec3(1.0 + (0.1 + vHole.w * 0.05) / vSize.xy, vHole.w), least = vec3(-most.xy, 0.0);
  vec3 a = (least - low) / by, b = (most - low) / by;
  vec3 first = min(a, b), last = max(a, b);
  float enters = max(max(first.x, first.y), first.z), leaves = min(min(last.x, last.y), last.z);
  if (leaves <= enters) discard;
  #ifdef EYE_INSIDE
    if (abs(enters) < abs(leaves)) discard;
    enters = max(enters, -distance(vOnLine, uEye));
  #else
    if (abs(enters) > abs(leaves)) discard;
  #endif
  float jitter = 0.2 + 0.6 * fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  float sum = 0.0, step2 = (leaves - enters) / float(STEPS);
  float fromEye = distance(vOnLine, uEye);
  for (int i = 0; i < STEPS; i++) {
    float t = enters + (float(i) + jitter) * step2;
    vec3 here = low + by * t;
    float light = behindHole(here.xy, vSize.xy, here.z);
    if (light < 0.004) continue;
    // Smoke of dust, drifting. Brightest where it comes in.
    light *= 0.3 + 1.5 * smoothstep(0.2, 0.9, texture(uNoise, (vOnLine + way * t) * vec3(0.11, 0.16, 0.09) + vec3(uTime * 0.006, -uTime * 0.005, 0.0)).r);
    // A quilt sags, so a hole in it has no edge to start from. And what is outside can be seen better this way.
    light *= side == 0.0 ? smoothstep(0.0, 0.7, here.z) : mix(0.35, 1.0, smoothstep(0.0, 1.6, here.z));
    light *= mix(1.0, 0.42, smoothstep(0.0, vHole.w, here.z)) * smoothstep(0.15, 1.1, fromEye + t);
    #ifdef SEES_SHADOWS
      if (vSize.w > 0.5) light *= sunReaches(vWorld + wayInWorld * t);
    #endif
    sum += light;
  }
  // Dust throws light on, more than back.
  float towards = max(0.0, dot(way, -vWay));
  float thrown = 0.45 + 0.75 * towards * towards + 1.1 * pow(towards, 8.0);
  gl_FragColor = vec4(vLight * sum * step2 * thrown * uHaze * 0.05 * exp(-fromEye * 0.028), 1.0);
}
`;

/** Where a shaft lands, for when nothing has a shadow. It brightens what is there, so the floor keeps its grain. */
export const PATCH_VERTEX = /* glsl */ `
${LIGHT_IN_THE_AIR}
attribute vec4 aHole, aSize;
attribute vec3 aWay, aLight;
varying vec2 vFrom;
flat varying vec4 vHole, vSize;
flat varying vec3 vLight;
void main() {
  vHole = aHole; vSize = aSize; vLight = aLight;
  vFrom = position.xy * 2.0 * (1.0 + (0.1 + aHole.w * 0.05) / aSize.xy);
  vec3 p = aHole.xyz + fromAcross(vFrom * aSize.xy, aSize.z);
  p += aWay * max(0.0, p.y - 0.015) / max(0.05, -aWay.y);
  gl_Position = projectionMatrix * viewMatrix * vec4(bendPoint(p), 1.0);
}
`;
export const PATCH_FRAGMENT = /* glsl */ `
${LIGHT_IN_THE_AIR}
varying vec2 vFrom;
flat varying vec4 vHole, vSize;
flat varying vec3 vLight;
void main() {
  gl_FragColor = vec4(vLight * behindHole(vFrom, vSize.xy, vHole.w) * vSize.w * 0.55, 1.0);
}
`;
