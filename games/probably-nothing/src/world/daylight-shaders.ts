import { SUNLIT_PAINT } from "../engine/cartoon.ts";
import { DRAWN } from "../engine/raytrace-shaders.ts";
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
/** Whether the sun gets past what stands between a hole and a place in the world. Walls aren't in it: a beam already has the shape of its hole. */
float sunReaches(vec3 world) {
  if (uHasSunShadow < 0.5) return 1.0;
  vec3 at = (uSunMatrix * vec4(world, 1.0)).xyz;
  if (any(greaterThan(abs(at - 0.5), vec3(0.5)))) return 1.0;
  return texture(uSunShadow, vec3(at.xy, at.z - 0.0012));
}
/** A hole is in a wall, in the roof where its \`side\` is 0, or straight ahead where it is 2. This is how far something goes through it. */
float through(vec3 v, float side) { return side == 0.0 ? v.y : side == 2.0 ? v.z : v.x; }
/** And this is how far it goes along its width and its height. */
vec2 across(vec3 v, float side) { return side == 0.0 ? v.zx : side == 2.0 ? v.xy : v.zy; }
vec3 fromAcross(vec2 at, float side) { return side == 0.0 ? vec3(at.y, 0.0, at.x) : side == 2.0 ? vec3(at, 0.0) : vec3(0.0, at.y, at.x); }
/** How much light there is \`along\` metres behind a hole, \`from\` its middle in halves of its size. Its edge gets softer on the way. */
float behindHole(vec2 from, vec2 halfSize, float along) {
  vec2 soft = (0.03 + along * 0.04) / halfSize;
  vec2 inside = 1.0 - smoothstep(1.0 - soft, 1.0 + soft * 0.6, abs(from));
  return inside.x * inside.y * step(0.0, along);
}
/** Leaves in the way. */
float betweenLeaves(sampler3D noise, vec2 from, vec4 hole) {
  return 0.25 + 0.75 * smoothstep(0.36, 0.56, texture(noise, vec3(from * 0.32 + hole.z * 0.37, hole.y * 0.3)).r);
}
`;

/** What is behind the holes. One panel for each, wide enough for whoever looks in sideways. */
export const OUTSIDE_VERTEX = /* glsl */ `
${LINE_GLSL}
/** The middle of the hole and its side, half of its width and its height, and how much of the usual room there is round it. */
attribute vec4 aHole;
attribute vec3 aSize;
varying vec3 vOnLine, vWorld;
flat varying vec4 vHole;
flat varying vec2 vSize;
/** The eye, from the middle of the hole and as if the line were straight from there. */
flat varying vec3 vEye;
void main() {
  vHole = aHole; vSize = aSize.xy;
  vEye = straightenDirection(cameraPosition - bendPoint(aHole.xyz), aHole.z);
  vec2 across = position.xy * 2.0 * (aSize.xy + vec2(abs(aHole.w) == 1.0 ? 9.0 : 4.0, 1.6) * aSize.z);
  vec3 out_ = aHole.w == 0.0 ? vec3(0.0, 1.0, 0.0) : aHole.w == 2.0 ? vec3(0.0, 0.0, -1.0) : vec3(aHole.w, 0.0, 0.0);
  vOnLine = aHole.xyz + out_ * (aHole.w == 0.0 ? 0.9 : 1.15) * aSize.z + (aHole.w == 0.0 ? vec3(across.y, 0.0, across.x) : aHole.w == 2.0 ? vec3(across, 0.0) : vec3(0.0, across.y, across.x));
  vWorld = bendPoint(vOnLine);
  gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
}
`;
/**
 * A garden in layers. Each is cut out of photographs, blurred with its edges, and stands at a distance of its own, so
 * it is looked up where the ray from the eye gets that far: that is what makes them slide past each other.
 */
export const OUTSIDE_FRAGMENT = /* glsl */ `
${LINE_GLSL}
varying vec3 vOnLine, vWorld;
flat varying vec4 vHole;
flat varying vec2 vSize;
flat varying vec3 vEye;
uniform sampler2D uSky, uNextSky, uFar, uHouse, uShrubs, uNear, uWindowView, uLampView;
uniform float uMix, uBright, uTime, uSunSide, uGardenLamps, uGateLamp, uSmoke, uLamps[WINDOWS], uIsWindow;
/** What is straight ahead and level in the pictures, in degrees. */
uniform float uMiddle, uLevel;
/** Where the windows of the house are in its picture, in degrees. */
uniform vec2 uWindows[WINDOWS];
uniform vec3 uCurtain, uRoom, uSkyColor, uTint, uEye, uSunWay;
/** What an hour does to photographs of an afternoon. Colour is how much of it is left. */
uniform float uContrast, uColor, uGlow;
uniform vec3 uGain, uGlowColor;
/** Where the sun is in the pictures, in degrees. */
uniform vec2 uSunAt;

const float WIDE = 240.0;
/** Metres past the wall to the window, and to each of the layers. */
const float TO_WINDOW = 9.0, TO_NEAR = 12.0, TO_SHRUBS = 24.0, TO_HOUSE = 70.0, TO_FAR = 170.0;
/** The pictures are of what is from 120 degrees left to 120 right, 25 down to 50 up. */
vec2 inPicture(vec2 at) {
  // Past the edges there is only more of the same. Nobody can look there for long.
  float x = abs(mod(at.x / WIDE + 0.5 + 1.0, 2.0) - 1.0);
  return vec2(x, clamp((at.y + 25.0) / 75.0, 0.004, 0.996));
}
vec3 developed(vec3 kept, float most) { return pow(kept, vec3(2.4)) * most; }
/** Puts a photograph of a sunny afternoon into this hour. */
vec3 atThisHour(vec3 seen) {
  seen = developed(seen, 4.0);
  float light = dot(seen, vec3(0.2126, 0.7152, 0.0722));
  return pow(max(mix(vec3(light), seen, uColor), 0.0) / 0.18, vec3(uContrast)) * 0.18 * uGain;
}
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

/** Which part of the pictures is in a direction. */
vec2 seenAt(vec3 from, float middle, float faces, float turns) {
  float aside = degrees(atan(from.y, from.x)), up = degrees(atan(from.z, length(from.xy)));
  return vec2((aside - faces) * turns * 2.2 + middle, up * 2.1 + uLevel);
}
/** The sky by itself, for a hole in the roof, with a frame across it. */
vec3 upwards(vec3 way) {
  vec2 from = way.xz / max(way.y, 0.12);
  float bars = max(bar(mod(from.x + 0.8, 1.6) - 0.8, 0.04, 0.05), bar(mod(from.y + vHole.z * 0.03, 1.9) - 0.95, 0.04, 0.05));
  vec2 at = inPicture(vec2(uSunSide * 0.7 + from.x * 16.0, 36.0 + from.y * 3.0));
  vec3 above = mix(developed(texture2D(uSky, at).rgb, 4.0), developed(texture2D(uNextSky, at).rgb, 4.0), uMix) * uTint + uSkyColor * 0.25 * uBright;
  return mix(above, uRoom * 0.4 + uCurtain * uBright * 0.2, bars * 0.75);
}
/** Glass from the floor up, in a wall that has one every few metres. Gives how much of the garden can be seen, and what the rest looks like. */
vec4 windowWall(vec2 at) {
  float place = mod(at.x + 6.5, 13.0) - 6.5, edge = abs(place), up = at.y;
  float frame = max(max(bar(place, 0.1, 0.13), bar(edge - 2.5, 0.05, 0.12)), max(bar(up - 2.7, 0.06, 0.13), bar(up - 5.6, 0.12, 0.15)));
  vec3 paint = mix(uRoom * 0.55, uCurtain * uBright * 0.5, 0.35);
  // Curtains let the light through, in folds. They stir a little.
  float reach = 4.6 + 0.24 * sin(up * 0.5 + 1.0) + 0.12 * sin(uTime * 0.35 + up * 0.5 + floor((at.x + 6.5) / 13.0));
  float cloth = smoothstep(-0.18, 0.18, edge - reach);
  float folds = 0.62 + 0.24 * sin(place * 11.0 + 0.9 * sin(up * 0.6)) + 0.14 * sin(place * 5.0 + 2.0 + 0.4 * sin(uTime * 0.3));
  vec3 through = uCurtain * uBright * (0.2 + 0.5 * folds * folds) * mix(0.75, 1.2, smoothstep(0.0, 5.0, up));
  vec4 seen = vec4(paint, frame * 0.82);
  return mix(seen, vec4(through, 0.92), cloth);
}
vec3 look() {
  float side = vHole.w;
  vec3 way = straightenDirection(normalize(vWorld - cameraPosition), vOnLine.z);
  if (side == 0.0) return upwards(way);
  bool isAhead = side == 2.0;
  // From here on: how far out, how far along the wall, and how high. The line runs the same way as \`along\` grows.
  vec3 ray = isAhead ? vec3(-way.z, way.x, way.y) : vec3(way.x * side, -way.z, way.y);
  vec3 eye = isAhead ? vec3(vHole.z - uEye.z, uEye.x - vHole.x, uEye.y) : vec3((uEye.x - vHole.x) * side, vHole.z - uEye.z, uEye.y);
  float out_ = max(ray.x, 0.02);
  // Every hole has its own panel. What is seen through the next one is up to that.
  vec3 straight = straightenDirection(normalize(vWorld - cameraPosition), vHole.z);
  vec3 through_ = isAhead ? vec3(-straight.z, straight.xy) : vec3(straight.x * side, straight.zy), before = isAhead ? vec3(-vEye.z, vEye.xy) : vec3(vEye.x * side, vEye.zy);
  vec2 slope = through_.yz / max(through_.x, 0.02), crossed = before.yz - slope * before.x;
  // Wool bulges, so its hole isn't quite where it was cut: somebody who looks along the wall sees through further on.
  if (any(greaterThan(abs(crossed), vSize + 0.35 + 0.3 * min(abs(slope), vec2(6.0))))) discard;

  // A layer is seen in the direction it has from the middle of the hole. The house is drawn smaller than it is, so that a gap has all of it.
  float middle = isAhead ? uMiddle : side < 0.0 ? -33.0 : 46.0, faces = isAhead ? 0.0 : 48.0, turns = isAhead ? 1.0 : -side;
  #define SEEN_AT(FAR) seenAt((eye + ray * ((FAR - eye.x) / out_)) - vec3(0.0, 0.0, 1.6), middle, faces, turns)
  vec2 atSky = seenAt(vec3(out_, ray.yz), middle, faces, turns), atFar = SEEN_AT(TO_FAR), atHouse = SEEN_AT(TO_HOUSE), atShrubs = SEEN_AT(TO_SHRUBS), atNear = SEEN_AT(TO_NEAR);
  vec3 seen = mix(developed(texture2D(uSky, inPicture(atSky)).rgb, 4.0), developed(texture2D(uNextSky, inPicture(atSky)).rgb, 4.0), uMix);
  vec4 far = texture2D(uFar, inPicture(atFar));
  // Air is not quite clear, and what is far off has some of the sky in it.
  seen = mix(seen, mix(atThisHour(far.rgb), seen, 0.14), far.a);
  if (uSmoke > 0.01) {
    // Somebody is making toast.
    float rise = atHouse.y - 24.3;
    float drift = rise * 0.42 + sin(rise * 0.34 - uTime * 0.22) * (0.25 + rise * 0.06);
    float plume = smoothstep(1.0, 0.0, abs(atHouse.x + 34.1 - drift) / (0.9 + max(rise, 0.0) * 0.17)) * smoothstep(-0.6, 1.2, rise) * exp(-max(rise, 0.0) * 0.085);
    seen = mix(seen, vec3(1.5, 1.32, 1.2), plume * 0.5 * uSmoke);
  }
  vec4 house = texture2D(uHouse, inPicture(atHouse));
  seen = mix(seen, atThisHour(house.rgb) * 0.68, house.a);
  // Each window has the light around it that is nearest to it.
  float weights = 1e-6, lit = 0.0;
  for (int i = 0; i < WINDOWS; i++) {
    vec2 off = atHouse - uWindows[i];
    float weight = exp(-dot(off, off) * 0.35) + 1e-5 / (1.0 + dot(off, off));
    weights += weight;
    lit += weight * uLamps[i];
  }
  vec3 lamps = developed(texture2D(uWindowView, inPicture(atHouse)).rgb, 4.0) * lit / weights;
  seen += lamps;
  vec2 stirred = vec2(sin(uTime * 0.7 + atShrubs.x * 0.35), 0.5 * sin(uTime * 0.9 + atShrubs.x * 0.5)) * 0.22;
  vec4 shrubs = texture2D(uShrubs, inPicture(atShrubs + stirred));
  seen = mix(seen, atThisHour(shrubs.rgb), shrubs.a) + developed(texture2D(uLampView, inPicture(atShrubs)).rgb, 4.0) * uGardenLamps;
  if (uGateLamp > 0.01) {
    // It hangs from one hook, and there is a wind.
    vec2 off = atShrubs - vec2(-22.0 + 1.3 * sin(uTime * 1.1), 10.0 + 0.25 * cos(uTime * 2.2));
    float away = length(off);
    seen += vec3(1.0, 0.58, 0.22) * uGateLamp * (3.6 * smoothstep(1.45, 1.05, away) * (1.0 + 0.3 * smoothstep(0.6, 1.1, away)) + 0.55 * exp(-away * 0.42) + 0.5 * exp(-dot(off - vec2(0.0, -5.0), off - vec2(0.0, -5.0)) * 0.03));
  }
  // The sun, in the haze over all of it.
  vec2 fromSun = vec2((atSky.x - uSunAt.x) * cos(radians(atSky.y)), atSky.y - uSunAt.y);
  float away = length(fromSun);
  seen += uGlowColor * uGlow * (0.45 * exp(-away / 9.0) + 0.18 * exp(-away / 34.0) * (0.6 + 0.4 * exp(-abs(atSky.y) / 8.0)));
  // A branch before the glass, that the wind has got hold of. The tips go furthest.
  float loose = smoothstep(60.0, -20.0, atNear.x) * smoothstep(5.0, 30.0, atNear.y);
  vec4 near = texture2D(uNear, inPicture(atNear + loose * vec2(0.9 * sin(uTime * 0.55), 1.3 * sin(uTime * 0.8 + atNear.x * 0.05))));
  seen = mix(seen, atThisHour(near.rgb) * 0.8, near.a) * uTint;
  if (uIsWindow > 0.5) return seen;

  // The child's room is between the hole and that window.
  float shift = isAhead ? 0.0 : 10.5;
  vec3 atWindow = eye + ray * ((TO_WINDOW - eye.x) / out_);
  if (atWindow.z > 0.0) {
    vec4 wall = windowWall(atWindow.yz - vec2(shift, 0.0));
    seen = mix(seen, wall.rgb + seen * 0.08, wall.a);
  } else {
    // The floor, and the light of the sun on it, with the bars of the window.
    vec3 floor_ = eye + ray * (eye.z / max(-ray.z, 0.001));
    vec3 sun = straightenDirection(uSunWay, vHole.z);
    vec3 from = isAhead ? vec3(sun.z, -sun.x, -sun.y) : vec3(-sun.x * side, sun.z, -sun.y);
    vec3 glass = floor_ + from * ((TO_WINDOW - floor_.x) / max(from.x, 0.05));
    float bright = from.x > 0.05 ? (1.0 - windowWall(glass.yz - vec2(shift, 0.0)).a) * smoothstep(7.0, 6.0, glass.z) : 0.0;
    seen = uRoom * 0.7 + uCurtain * uBright * (0.1 + 0.75 * bright);
  }
  if (isAhead) return seen;
  // What stands between the bed and the window goes by at the speed it should.
  float nearest = floor((eye.y + ray.y / out_ * (4.0 - eye.x) - vHole.z) / 15.0);
  vec2 ahead = ray.xy / length(ray.xy);
  for (float i = -1.0; i <= 1.0; i++) {
    float index = nearest + i, seed = index + side * 37.0;
    vec2 stands = vec2(3.6 + hash(seed) * 3.0, (index + 0.3 + 0.4 * hash(seed + 5.0)) * 15.0 + vHole.z) - eye.xy;
    float far_ = dot(stands, ahead);
    vec2 p = vec2(ahead.x * stands.y - ahead.y * stands.x, eye.z + ray.z / length(ray.xy) * far_);
    float blur = 0.14 + 0.012 * far_;
    float outline = furniture(hash(seed + 11.0), p);
    float covers = smoothstep(blur, -blur, outline) * step(0.0, far_);
    // The light curls round it.
    float rim = smoothstep(-blur * 3.4, blur * 0.6, outline);
    seen = mix(seen, uRoom * 0.5 + uCurtain * uBright * 0.4 * rim, covers * 0.95);
  }
  return seen;
}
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
/** How far a shaft stays off whoever looks at it: 1 on the wagon, and next to nothing in a room, which is only a few metres deep. */
uniform float uNear;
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
  #ifdef EYE_INSIDE
    // Past the floor there is nothing to be seen.
    if (way.y < -0.001) leaves = min(leaves, enters + max(0.0, (vOnLine.y + way.y * enters) / -way.y));
  #endif
  #ifndef SEES_SHADOWS
    // Everything in it is soft, so steps can't be seen. A pattern of dots could.
    const float jitter = 0.5;
  #else
  float jitter = 0.2 + 0.6 * fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  #endif
  float sum = 0.0, step2 = (leaves - enters) / float(STEPS);
  float fromEye = distance(vOnLine, uEye);
  for (int i = 0; i < STEPS; i++) {
    float t = enters + (float(i) + jitter) * step2;
    vec3 here = low + by * t;
    // No corners and hardly an edge: a shaft is air, and a slab of it looks like glass.
    vec2 off = here.xy * here.xy;
    float light = (1.0 - smoothstep(0.3, 1.1, dot(off, off))) * step(0.0, here.z);
    if (light < 0.004) continue;
    // Smoke of dust, drifting. Brightest where it comes in.
    light *= 0.5 + 1.1 * smoothstep(0.2, 0.9, texture(uNoise, (vOnLine + way * t) * vec3(0.11, 0.16, 0.09) + vec3(uTime * 0.006, -uTime * 0.005, 0.0)).r);
    // A quilt sags, so a hole in it has no edge to start from. And what is outside can be seen better this way.
    light *= side == 0.0 ? smoothstep(0.0, 0.7, here.z) : mix(0.5, 1.0, smoothstep(0.0, 1.2, here.z));
    light *= mix(1.0, 0.42, smoothstep(0.0, vHole.w, here.z)) * smoothstep(0.4 * uNear, 4.6 * uNear, fromEye + t);
    if (vSize.w > 0.5) light *= sunReaches(vWorld + wayInWorld * t) * mix(1.0, betweenLeaves(uNoise, here.xy, vHole), smoothstep(0.2, 1.4, here.z));
    sum += light;
  }
  // Dust throws light on, more than back.
  float towards = max(0.0, dot(way, -vWay));
  float thrown = 0.45 + 0.75 * towards * towards + 1.1 * pow(towards, 8.0);
  // The sun is what it lands on. What it does to the air always costs contrast, so there is just enough to see its way.
  const float DUSTY = 0.026;
  vec3 seen = vLight * sum * step2 * thrown * uHaze * DUSTY * exp(-fromEye * 0.028);
  #ifdef EYE_INSIDE
    // It is drawn over the wagon, too, which is before most of it.
    seen /= 1.0 + max(seen.r, max(seen.g, seen.b)) * mix(0.5, 2.2, uNear);
    seen *= mix(1.0, mix(0.7, 0.1, smoothstep(0.0, 0.36, -way.y)), uNear);
  #else
    // Nor does it know what stands in it. Near things would lose all of their contrast.
    seen /= 1.0 + max(seen.r, max(seen.g, seen.b)) * mix(0.5, 1.1, uNear);
    seen *= 1.0 - 0.75 * uNear * smoothstep(0.05, 0.4, -way.y) * smoothstep(6.5, 3.0, fromEye);
  #endif
  gl_FragColor = vec4(seen, 1.0);
}
`;

/** The same way through a hole, for the light on whatever stands in it. It goes on behind the wall, to the sides of the hole, and a little under the floor. */
export const SUNLIGHT_VERTEX = /* glsl */ `
${LIGHT_IN_THE_AIR}
attribute vec4 aHole, aSize;
attribute vec3 aWay;
flat varying vec4 vHole, vSize, vBack;
flat varying vec3 vWay, vMiddle, vToSun;
void main() {
  vHole = aHole; vSize = aSize; vWay = aWay; vMiddle = bendPoint(aHole.xyz);
  // Light goes straight on where the line bends.
  vec4 turn = uLineOn < 0.5 ? vec4(0.0, 0.0, 0.0, 1.0) : normalize(lineSample(aHole.z, 1));
  vBack = turn * vec4(-1.0, -1.0, -1.0, 1.0);
  vToSun = mat3(viewMatrix) * lineTurned(turn, -aWay);
  // Through a left wall or a roof the box would come out as its mirror image, with its back where its front should be.
  vec2 corner = position.xy * vec2(aSize.z == 0.0 || aSize.z == -1.0 ? -2.0 : 2.0, 2.0);
  vec3 local = aWay * mix(-0.9, aHole.w + 0.6, position.z + 0.5) + fromAcross(corner * (aSize.xy + 0.5), aSize.z);
  gl_Position = projectionMatrix * viewMatrix * vec4(vMiddle + lineTurned(turn, local), 1.0);
}
`;
/** Lights what has been drawn already, from its paint. This is all of the sun there is, so none of it can get in where there isn't a hole. */
export const SUNLIGHT_FRAGMENT = /* glsl */ `
precision highp sampler3D;
${DRAWN}${LIGHT_IN_THE_AIR}${SUNLIT_PAINT}
uniform vec3 uSunlight;
/** Metres from a surface that its shadow is looked up at, or it would shade itself. */
uniform float uOffSurface;
uniform sampler3D uNoise;
flat varying vec4 vHole, vSize, vBack;
flat varying vec3 vWay, vMiddle, vToSun;
/** What the bars in one direction leave. \`x\` goes from -1 to 1 across a hole that is twice \`halfSize\` wide. */
float betweenBars(float x, float count, float halfSize, float thick, float soft) {
  if (count < 0.5) return 1.0;
  float place = (x + 1.0) * 0.5 * (count + 1.0), off = abs(place - clamp(floor(place + 0.5), 1.0, count));
  return smoothstep(thick - soft, thick + soft, off * 2.0 / (count + 1.0) * halfSize);
}
#ifdef SEES_SHADOWS
/** Askew to the pixels of the shadow, or its edge has their stairs. */
const vec2 ASKEW[4] = vec2[4](vec2(1.08, 0.48), vec2(-0.48, 1.08), vec2(-1.08, -0.48), vec2(0.48, -1.08));
/** How much of the sun gets to a surface. Its edge is as crisp as every other shadow in the drawing. */
float unshadedAt(vec3 world) {
  if (uHasSunShadow < 0.5) return 1.0;
  vec3 at = (uSunMatrix * vec4(world, 1.0)).xyz;
  if (any(greaterThan(abs(at - 0.5), vec3(0.49)))) return 1.0;
  vec2 texel = 1.0 / vec2(textureSize(uSunShadow, 0));
  float sum = 0.0;
  for (int i = 0; i < 4; i++) sum += texture(uSunShadow, vec3(at.xy + ASKEW[i] * texel, at.z - 0.0006));
  return smoothstep(0.3, 0.7, sum * 0.25);
}
#else
/** 0 where something that can be seen stands between a place and the sun. */
float unshaded(vec3 from, float depth) {
  float slack = 0.02 + depth * 0.006, open = 1.0;
  for (int i = 1; i <= 6; i++) {
    float part = float(i) / 6.0;
    vec3 at = from + vToSun * (0.04 + 1.1 * part * part);
    float behind = -at.z - drawnMetresSmoothly(screenOf(at));
    // From one pixel to the next it may jump from in front to behind. What lies between is how much of this one is shaded.
    float jump = 0.6 * fwidth(behind), soft = max(slack * 0.4, jump), thick = 0.14 + 0.35 * part;
    open = min(open, 1.0 - smoothstep(slack - soft, slack + soft, behind) * (1.0 - smoothstep(thick - max(0.02, jump), thick + max(0.02, jump), behind)));
  }
  return open;
}
#endif
void main() {
  ivec2 pixel = ivec2(gl_FragCoord.xy);
  vec2 uv = gl_FragCoord.xy / vec2(textureSize(tDrawnDepth, 0));
  float depth = drawnMetres(uv);
  vec3 view = viewPosition(uv, depth);
  mat3 toWorld = transpose(mat3(viewMatrix));
  vec3 here = lineTurned(vBack, cameraPosition + toWorld * view - vMiddle);
  float side = vSize.z, along = through(here, side) / through(vWay, side);
  vec2 from = across(here - vWay * along, side), past = max(abs(from) - vSize.xy, 0.0);
  // One read is all that a pixel costs that isn't in the light.
  if (along < -0.8 || max(past.x, past.y) > 0.5) discard;
  vec3 paint = texelFetch(tDrawnPaint, pixel, 0).rgb;
  paint *= paint;
  // Lamps, screens and the garden have none.
  if (max(paint.r, max(paint.g, paint.b)) < 0.002) discard;
  vec3 normal = decodeNormal(texelFetch(tDrawnSurface, pixel, 0).xy);
  // In the steps of cartoon.ts.
  float facing = dot(normal, vToSun), lit = 0.5 * smoothstep(0.0, 0.07, facing) + 0.4 * smoothstep(0.4, 0.5, facing);
  // Outside its edge a patch is golden: that light has come past the wood around the hole.
  vec3 light = exp(-dot(past, past) * 22.0) * (1.0 - smoothstep(0.3, 0.5, max(past.x, past.y))) * step(0.0, along) * vec3(0.1, 0.05, 0.012);
  vec2 at = from / vSize.xy;
  float sun = behindHole(at, vSize.xy, max(along, 0.0));
  if (sun > 0.01 && lit > 0.0) {
    float bars = vSize.w - 1.0, soft = 0.02 + max(along, 0.0) * 0.008, thick = 0.05 * min(vSize.x, vSize.y);
    sun *= betweenBars(at.x, mod(bars, 8.0), vSize.x, thick, soft) * betweenBars(at.y, floor(bars / 8.0), vSize.y, thick, soft);
    #ifdef SEES_SHADOWS
      light += sun * unshadedAt(cameraPosition + toWorld * (view + normal * uOffSurface));
    #else
      // Two leaves deep it is still brighter than anything in the shade.
      float leaves = texture(uNoise, vec3(from * 0.11 + vHole.z * 0.37, vHole.y * 0.3)).r;
      sun *= mix(1.0, 0.3 + 0.7 * smoothstep(0.4, 0.46, leaves), smoothstep(0.0, 1.0, along));
      // Further off its shadows are smaller than a pixel or two, and each beam would pay for them.
      if (sun > 0.01) light += depth > 14.0 ? sun : sun * mix(unshaded(view + normal * 0.02, depth), 1.0, smoothstep(10.0, 14.0, depth));
    #endif
  }
  gl_FragColor = vec4(withoutGlare(sunlitPaint(paint) * uSunlight * lit * light) * throughFog(depth), 1.0);
}
`;
