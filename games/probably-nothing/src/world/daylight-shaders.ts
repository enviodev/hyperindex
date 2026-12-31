import { SUNLIT_PAINT } from "../engine/cartoon.ts";
import { DRAWN } from "../engine/raytrace-shaders.ts";
import { IS_WRITTEN_ON } from "../engine/raytrace-surface.ts";
import { HALL_LENGTH } from "./hall-light.ts";
import { LINE_GLSL } from "./line.ts";

/** Holes that light the dust. The nearest ones are enough: a mote further off can't be seen. */
export const NEAR_HOLES = 14;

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
uniform sampler2D uLeafShadow;
uniform float uLeafTime;
/** The sun that the leaves outside let through: what is in the air, on the floor and on the shelves comes past the same ones. \`from\` is metres from the middle of a hole, across the light. The edge of their shadow gets softer on the way. */
float betweenLeaves(vec2 from, vec4 hole, float along) {
  // The whole branch goes to and fro, and its twigs a little by themselves.
  vec2 blown = vec2(0.05 * sin(uLeafTime * 0.43 + hole.z) + 0.012 * sin(uLeafTime * 0.9 + from.y * 3.0), 0.035 * sin(uLeafTime * 0.31 + hole.z * 2.0));
  float shade = textureLod(uLeafShadow, (from + blown) * 0.4 + vec2(hole.z * 0.37, hole.y * 0.3 + hole.x * 0.21), 2.0 + 0.45 * along).r;
  return 1.0 - 0.82 * smoothstep(0.25, 0.75, shade);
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
  vec3 middle = bendPoint(aHole.xyz);
  vEye = straightenDirection(cameraPosition - middle, aHole.z);
  vec2 across = position.xy * 2.0 * (aSize.xy + vec2(abs(aHole.w) == 1.0 ? 9.0 : 4.0, 1.6) * aSize.z);
  vec3 out_ = aHole.w == 0.0 ? vec3(0.0, 1.0, 0.0) : aHole.w == 2.0 ? vec3(0.0, 0.0, -1.0) : vec3(aHole.w, 0.0, 0.0);
  float past = (aHole.w == 0.0 ? 0.9 : 1.15) * aSize.z, before = max(-dot(vEye, out_), 0.0);
  vOnLine = aHole.xyz + out_ * past + (aHole.w == 0.0 ? vec3(across.y, 0.0, across.x) : aHole.w == 2.0 ? vec3(across, 0.0) : vec3(0.0, across.y, across.x));
  vWorld = bendPoint(vOnLine);
  // The same pixels, and further off than every tree that stands before it: see forest-models.ts. But no further than that, or in a bend the dark back of another hall would stand in front of it.
  gl_Position = projectionMatrix * vec4((viewMatrix * vec4(vWorld, 1.0)).xyz * (before + 6.0) / (before + past), 1.0);
}
`;
/** The layers of photographs of the wood. */
export const LAYER_OF_THE_WOOD = /* glsl */ `
uniform sampler2D uFar, uTrunks, uUnder;
/** The same layers in all their detail. */
uniform sampler2D uFarSharp, uTrunksSharp, uUnderSharp;
/** 0 is a wood behind whatever is looked at, and 1 one that is looked at. */
uniform float uSharpness;
const float ALL_ROUND = 2.4435;
/** Where a layer begins and ends, from below to above. */
const vec2 FAR = vec2(-0.28, 0.94), UNDER = vec2(-0.8, 0.12);
/** As soft as it is now. The small picture takes over before the smaller copies of the detailed one get coarse. */
vec4 layer(sampler2D soft, sampler2D detailed, vec2 at, vec2 ends, float sharpness) {
  vec2 uv = vec2(at.x / ALL_ROUND, (at.y - ends.x) / (ends.y - ends.x));
  vec4 blurred = texture2D(soft, uv);
  if (uSharpness <= 0.0) return blurred;
  return mix(blurred, texture2D(detailed, uv, (1.0 - sharpness) * 3.0), smoothstep(0.0, 0.3, sharpness));
}
`;
/** What the hour makes of them. */
export const ATMOSPHERE_OF_AN_HOUR = /* glsl */ `
uniform vec3 uTint;
/** What an hour does to photographs of an afternoon. Colour is how much of it is left. */
uniform float uContrast, uColor, uGlow;
uniform vec3 uGain, uGlowColor;
/** Puts a photograph of a sunny afternoon into this hour. */
vec3 atThisHour(vec3 kept) {
  vec3 seen = pow(kept, vec3(2.2));
  float light = dot(seen, vec3(0.2126, 0.7152, 0.0722));
  return pow(max(mix(vec3(light), seen, uColor), 0.0) / 0.18, vec3(uContrast)) * 0.18 * uGain * uTint;
}
vec3 shown(vec3 seen) { return seen * 1.1 / (1.0 + 0.26 * max(seen.r, max(seen.g, seen.b))); }
`;
/**
 * The wood, in layers cut out of photographs. Each lies on a cylinder of its own around the hole, and is looked up where
 * the ray from the eye gets that far: that is what makes them slide past each other. \`u\` is the angle to the side, and
 * \`v\` how far up it goes for each metre away. They come again after 140 degrees, so that nothing is ever empty.
 */
export const OUTSIDE_FRAGMENT = /* glsl */ `
${LINE_GLSL}
varying vec3 vOnLine, vWorld;
flat varying vec4 vHole;
flat varying vec2 vSize;
flat varying vec3 vEye;
${LAYER_OF_THE_WOOD}${ATMOSPHERE_OF_AN_HOUR}uniform float uTime, uHouseLamp;
uniform vec3 uSunWay;
/** How much more of the wood a hole shows than one of its size would. */
const float ZOOM = 2.2, EYES = 1.6;
/** Metres past the wall to each layer. */
const float TO_UNDER = 5.5, TO_TRUNKS = 11.0, TO_FAR = 60.0;

void main() {
  float side = vHole.w;
  bool isAhead = side == 2.0;
  // Every hole has its own panel. What is seen through the next one is up to that.
  vec3 way = straightenDirection(normalize(vWorld - cameraPosition), vHole.z);
  if (side == 0.0) {
    // Into the crowns of the trees.
    vec2 from = way.xz / max(way.y, 0.25);
    gl_FragColor = vec4(shown(atThisHour(layer(uFar, uFarSharp, vec2(2.05 + from.x * 0.45 + 0.12 * sin(vHole.z), 0.62 + from.y * 0.32), FAR, uSharpness).rgb)), 1.0);
    return;
  }
  // From here on: how far out, how far to the right for whoever looks out, and how high.
  vec3 ray = isAhead ? vec3(-way.z, way.xy) : vec3(way.x * side, way.z * side, way.y);
  vec3 eye = isAhead ? vec3(-vEye.z, vEye.xy) : vec3(vEye.x * side, vEye.z * side, vEye.y);
  vec2 slope = ray.yz / max(ray.x, 0.02), crossed = eye.yz - slope * eye.x;
  // Wool bulges, so its hole isn't quite where it was cut: somebody who looks along the wall sees through further on.
  if (any(greaterThan(abs(crossed), vSize + 0.35 + 0.3 * min(abs(slope), vec2(6.0))))) discard;
  crossed = clamp(crossed, -vSize - 0.4, vSize + 0.4);

  // Three different parts of the wood take turns from hall to hall. All holes in one wall of a hall look out on the same trees, each from where it is, so what is seen through one goes on in the next.
  float hall = floor(-vHole.z / ${HALL_LENGTH.toFixed(1)}), turn = fract(hall * 0.381966 + side * 0.31), part = floor(turn * 3.0), odd = fract(turn * 3.0);
  float aim = (part == 0.0 ? 0.49 : part == 1.0 ? 1.2 : 2.05) + (odd - 0.5) * 0.3;
  // The light in the photographs comes from the right.
  vec3 sun = straightenDirection(-uSunWay, vHole.z);
  float along = crossed.x + (isAhead ? 0.0 : (vHole.z + (hall + 0.5) * ${HALL_LENGTH.toFixed(1)}) * side), turns = !isAhead && sun.z * side < 0.0 ? -1.0 : 1.0;
  float angle = atan(ray.y, max(ray.x, 0.02)), high = ray.z / length(ray.xy);
  // Down there everything is closer, and nobody ever looks past the last fern.
  #define SEEN_AT(FAR_, SHRINKS) vec2(aim + turns * ZOOM * (angle + along * cos(angle) / FAR_), ZOOM * (high + (vHole.y + crossed.y - EYES) / FAR_)); if (at.y < 0.0) at.y = -0.76 * tanh(-at.y * SHRINKS / 0.76)
  vec2 at = SEEN_AT(TO_FAR, 0.62);
  // Only one of seven such parts has the house in it, and the others more trees.
  float noHouse = smoothstep(1.13, 1.16, at.x) * smoothstep(1.4, 1.37, at.x) * step(1.0 / 7.0, fract(turn * 21.0));
  vec3 kept = layer(uFar, uFarSharp, at, FAR, uSharpness).rgb;
  if (noHouse > 0.0) kept = mix(kept, layer(uFar, uFarSharp, at + vec2(0.27, 0.0), FAR, uSharpness).rgb, noHouse);
  vec3 seen = atThisHour(kept);
  vec2 fromLamp = (at - vec2(1.239, -0.032)) / vec2(0.013, 0.03);
  seen += vec3(1.0, 0.5, 0.16) * uHouseLamp * (1.0 - noHouse) * (0.9 * exp(-pow(dot(fromLamp, fromLamp), 2.0) * 8.0) + 0.12 * exp(-dot(fromLamp, fromLamp) * 0.12));
  // The sun, in the haze between the trunks.
  seen += uGlowColor * uTint * uGlow * 0.16 * pow(max(dot(way, sun), 0.0), 6.0);
  at = SEEN_AT(TO_TRUNKS, 0.62);
  vec4 trunks = layer(uTrunks, uTrunksSharp, at, FAR, uSharpness);
  seen = mix(seen, atThisHour(trunks.rgb), trunks.a * smoothstep(-0.28, -0.27, at.y));
  at = SEEN_AT(TO_UNDER, 0.62);
  at.x += 0.004 * sin(uTime * 0.5 + at.x * 11.0) * smoothstep(-0.17, 0.05, at.y);
  vec4 under = layer(uUnder, uUnderSharp, at, UNDER, uSharpness);
  seen = mix(seen, atThisHour(under.rgb), under.a * smoothstep(0.12, 0.11, at.y));
  gl_FragColor = vec4(shown(seen), 1.0);
}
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
${DRAWN}${IS_WRITTEN_ON}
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
  // Only the air before a thing is before it. What is behind a note would wash out its words.
  float fromEye = distance(vWorld, cameraPosition);
  leaves = min(leaves, drawnMetres(gl_FragCoord.xy / vec2(textureSize(tDrawnDepth, 0))) / max(-(viewMatrix * vec4(wayInWorld, 0.0)).z, 0.01) - fromEye);
  if (leaves <= enters) discard;
  #ifndef SEES_SHADOWS
    // Everything in it is soft, so steps can't be seen. A pattern of dots could.
    const float jitter = 0.5;
  #else
  float jitter = 0.2 + 0.6 * fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  #endif
  float sum = 0.0, step2 = (leaves - enters) / float(STEPS);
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
    light *= side == 0.0 ? smoothstep(0.0, 0.7, here.z) : mix(0.25, 1.0, smoothstep(0.0, 1.6, here.z));
    light *= mix(1.0, 0.42, smoothstep(0.0, vHole.w, here.z)) * smoothstep(0.4 * uNear, 4.6 * uNear, fromEye + t);
    if (vSize.w > 0.5) light *= sunReaches(vWorld + wayInWorld * t) * betweenLeaves(here.xy * vSize.xy, vHole, here.z);
    sum += light;
  }
  // Dust throws light on, more than back.
  float towards = max(0.0, dot(way, -vWay));
  float thrown = 0.45 + 0.75 * towards * towards + 1.1 * pow(towards, 8.0);
  // The sun is what it lands on. What it does to the air always costs contrast, so there is just enough to see its way.
  const float DUSTY = 0.026;
  vec3 seen = vLight * sum * step2 * thrown * uHaze * DUSTY * exp(-fromEye * 0.028);
  #ifdef EYE_INSIDE
    // Whoever sits in the light still wants to see the ride.
    seen /= 1.0 + max(seen.r, max(seen.g, seen.b)) * mix(0.5, 2.2, uNear);
    seen *= mix(1.0, 0.6, uNear);
  #else
    seen /= 1.0 + max(seen.r, max(seen.g, seen.b)) * mix(0.5, 1.1, uNear);
  #endif
  ivec2 pixel = ivec2(gl_FragCoord.xy);
  vec3 paint = texelFetch(tDrawnPaint, pixel, 0).rgb;
  paint *= paint;
  float brightest = max(paint.r, max(paint.g, paint.b));
  // As if it landed there: paper is as bright in it as the air beside it, and ink stays dark.
  if (isWrittenOn(texelFetch(tDrawnSurface, pixel, 0))) seen *= paint;
  // And whatever stands near keeps its colour in it, or a duck in the sun would be a ghost. Lamps, screens and the wood have no paint.
  else if (brightest > 0.002) seen *= mix(vec3(1.0), 0.62 * paint / brightest, 0.85 * smoothstep(14.0, 9.0, drawnMetres(gl_FragCoord.xy / vec2(textureSize(tDrawnDepth, 0)))));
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
${DRAWN}${IS_WRITTEN_ON}${LIGHT_IN_THE_AIR}${SUNLIT_PAINT}
uniform vec3 uSunlight, uSpill;
/** Metres from a surface that its shadow is looked up at, or it would shade itself. */
uniform float uOffSurface;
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
/** 0 where something that can be seen stands between a place and the sun. The wall itself doesn't count: the beam has the shape of its hole, and six looks at a curtain would be six stairs. */
float unshaded(vec3 from, float depth, float along, float slant) {
  float slack = 0.02 + depth * 0.006, open = 1.0;
  for (int i = 1; i <= 6; i++) {
    float part = float(i) / 6.0;
    float toward = 0.04 + 1.1 * part * part;
    vec3 at = from + vToSun * toward;
    float behind = -at.z - drawnMetresSmoothly(screenOf(at));
    // From one pixel to the next it may jump from in front to behind. What lies between is how much of this one is shaded.
    float jump = 0.6 * fwidth(behind), soft = max(slack * 0.4, jump), thick = 0.14 + 0.35 * part;
    open = min(open, 1.0 - smoothstep(0.35, 0.6, (along - toward) * slant) * smoothstep(slack - soft, slack + soft, behind) * (1.0 - smoothstep(thick - max(0.02, jump), thick + max(0.02, jump), behind)));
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
  // Lamps, screens and the wood have none.
  if (max(paint.r, max(paint.g, paint.b)) < 0.002) discard;
  vec4 surface = texelFetch(tDrawnSurface, pixel, 0);
  vec3 normal = decodeNormal(surface.xy);
  // In the steps of cartoon.ts.
  float facing = dot(normal, vToSun), lit = 0.5 * smoothstep(0.0, 0.07, facing) + 0.4 * smoothstep(0.4, 0.5, facing);
  // Outside its edge a patch is golden: that light has come past the wood around the hole.
  vec3 light = exp(-dot(past, past) * 22.0) * (1.0 - smoothstep(0.3, 0.5, max(past.x, past.y))) * step(0.0, along) * vec3(0.1, 0.05, 0.012);
  // The wood is bright by itself, whichever way the sun shines, and its light creeps round the edges of a hole.
  vec2 aside = max(abs(across(here, side)) - vSize.xy, 0.0);
  float spill = exp(-length(aside) * 5.0) * smoothstep(0.5, 0.2, length(aside)) * exp(-abs(through(here, side)) * 2.5);
  vec2 at = from / vSize.xy;
  float sun = vSize.w < 0.5 ? 0.0 : behindHole(at, vSize.xy, max(along, 0.0));
  if (sun > 0.01 && lit > 0.0) {
    float bars = vSize.w - 1.0, soft = 0.02 + max(along, 0.0) * 0.008, thick = 0.05 * min(vSize.x, vSize.y);
    sun *= betweenBars(at.x, mod(bars, 8.0), vSize.x, thick, soft) * betweenBars(at.y, floor(bars / 8.0), vSize.y, thick, soft);
    sun *= betweenLeaves(from, vHole, max(along, 0.0));
    #ifdef SEES_SHADOWS
      light += sun * unshadedAt(cameraPosition + toWorld * (view + normal * uOffSurface));
    #else
      // Further off its shadows are smaller than a pixel or two, and each beam would pay for them.
      if (sun > 0.01) light += depth > 14.0 ? sun : sun * mix(unshaded(view + normal * 0.02, depth, along, abs(through(vWay, side))), 1.0, smoothstep(10.0, 14.0, depth));
    #endif
  }
  // So much light on orange wood would be a lamp: bright things are paler.
  // Paper with writing on it gets what white paint does, and its ink as much less as it is darker: lifted like dark cloth, ink would be as bright as paper.
  vec3 sunny = isWrittenOn(surface) ? paint * 0.3 : sunlitPaint(paint);
  gl_FragColor = vec4(withoutGlare(mix(vec3(dot(sunny, vec3(0.3, 0.6, 0.1))), sunny, 0.7) * (uSunlight * lit * light + uSpill * spill)) * throughFog(depth), 1.0);
}
`;
