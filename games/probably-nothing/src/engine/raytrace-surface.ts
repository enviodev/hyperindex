import * as THREE from "three";
import { change } from "./cartoon.ts";

/**
 * Makes every opaque material also write down what it is made of, next to its colour. The rays need
 * it: light that bounces onto a thing has to be multiplied by the paint of that thing.
 *
 * Texture 0: its colour, as `DRAWN_COLOR` keeps it, and in w one over its distance.
 * Texture 1: normal in view space (octahedral, xy), roughness (z), metalness (w), which for paper with writing on it is `WRITING`.
 * Texture 2: base colour (square root, rgb). In w, as one byte is all there is: the share of the light
 * on it that is ambient, below a half, and a half more if it moves by itself. raytrace-shaders.ts takes it apart.
 * All of it is the world outside, which daylight-shaders.ts writes down itself.
 */
/** So little metal that nobody sees it, in bytes: light in the air spares the ink of what has it. Nothing else has as much. */
const WRITING = 5;
const OUTPUTS = /* glsl */ `
layout(location = 1) out highp vec4 surfaceOut;
layout(location = 2) out highp vec4 paintOut;
`;
/** For a material that has `HAS_WRITING` defined. */
export const IS_WRITTEN_ON = /* glsl */ `bool isWrittenOn(vec4 surface) { return abs(surface.w * 255.0 - ${WRITING}.0) < 0.6; }`;
/** Facing the eye and black, so no light bounces onto it. Lamps, screens and the sky. */
const EMITTER = "surfaceOut = vec4(0.5, 0.5, 1.0, 0.0); paintOut = vec4(0.0);";

const WRITE_SURFACE = /* glsl */ `
#if defined(STANDARD) || defined(LAMBERT) || defined(PHONG) || defined(TOON)
{
  // The sheet it is unfolded onto is torn where one of the two is 0. Upright cloth is just there where it turns away, so it is turned first.
  vec3 facing = vec3(vec2(normal.x - normal.y, normal.x + normal.y) * 0.70710678, normal.z);
  facing /= abs(facing.x) + abs(facing.y) + abs(facing.z);
  if (facing.z < 0.0) facing.xy = (1.0 - abs(facing.yx)) * vec2(facing.x < 0.0 ? -1.0 : 1.0, facing.y < 0.0 ? -1.0 : 1.0);
  vec3 ambient = reflectedLight.indirectDiffuse + reflectedLight.indirectSpecular;
  float ambientShare = clamp(dot(ambient, vec3(0.3, 0.6, 0.1)) / max(dot(outgoingLight, vec3(0.3, 0.6, 0.1)), 1e-5), 0.0, 1.0);
  vec3 paint = diffuseColor.rgb;
  #if defined(STANDARD) && defined(USE_AOMAP)
    paint *= mix(1.0, ambientOcclusion, 0.6);
  #endif
  paintOut = vec4(sqrt(clamp(paint, 0.0, 1.0)), ambientShare * 0.49);
  #ifdef MOVES_BY_ITSELF
    paintOut.w += 0.5;
  #endif
  #ifdef STANDARD
    surfaceOut = vec4(facing.xy * 0.5 + 0.5, roughnessFactor, metalnessFactor);
    #ifdef HAS_WRITING
      surfaceOut.w = ${WRITING}.0 / 255.0;
    #endif
  #else
    surfaceOut = vec4(facing.xy * 0.5 + 0.5, 1.0, 0.0);
  #endif
}
#else
  ${EMITTER}
#endif
`;

/**
 * The graphics card takes the mean of the samples along an edge. Of a lamp and a dark wall that is a lamp, with stairs, so
 * the mean is taken of what the eye would see. One over the distance is even across a flat thing, and is drawn smooth like the rest.
 */
export const DRAWN_COLOR = /* glsl */ `
vec4 keepDrawn(vec3 color, float nearness) { color = max(color, 0.0); color *= 4.0; return vec4(color / (1.0 + max(color.r, max(color.g, color.b))), nearness); }
vec3 drawnColor(vec3 kept) { return kept / max(1.0 - max(kept.r, max(kept.g, kept.b)), 0.002) * 0.25; }
`;

const chunks = THREE.ShaderChunk as Record<string, string>;
// Every built-in fragment shader includes these, and no vertex shader does. After the last one nothing touches the colour.
chunks["logdepthbuf_pars_fragment"] += OUTPUTS + DRAWN_COLOR;
chunks["opaque_fragment"] += WRITE_SURFACE;
chunks["premultiplied_alpha_fragment"] += `
#ifdef OPAQUE
  gl_FragColor = keepDrawn(gl_FragColor.rgb, gl_FragCoord.w);
#elif defined(ALPHA_TO_COVERAGE)
  gl_FragColor = keepDrawn(gl_FragColor.rgb, gl_FragColor.a);
#endif
`;

/** WebGL refuses to draw at all if a shader leaves one of the textures unwritten. */
const asEmitter = (fragmentShader: string, nearness = "gl_FragCoord.w", paint = EMITTER) =>
  `${OUTPUTS}${DRAWN_COLOR}${fragmentShader.replace(/void\s+main\s*\(\s*(?:void)?\s*\)/, "void drawEmitter()")}
void main() { drawEmitter(); gl_FragColor = keepDrawn(gl_FragColor.rgb, ${nearness}); ${paint} }`;

for (const id of ["background", "backgroundCube", "equirect"] as const) THREE.ShaderLib[id]!.fragmentShader = asEmitter(THREE.ShaderLib[id]!.fragmentShader, "0.0");

const outside = new WeakSet<THREE.Material>();
/**
 * For what is outside of the walls, which is a photograph and no drawing: it gets no ink and no light of ours, and stays as
 * sharp as whoever looks out sees it. Where only a share of the samples is covered, what is behind says the rest: walls
 * have to be drawn first, then what is solid, then leaves.
 */
export function belongsOutside<T extends THREE.ShaderMaterial>(material: T): T {
  outside.add(material);
  return material.alphaToCoverage ? stuckOnSmoothly(material) : material;
}
const checked = new WeakSet<THREE.Material>();
export function writeSurface(material: THREE.Material): void {
  if (checked.has(material)) return;
  checked.add(material);
  if (!(material instanceof THREE.ShaderMaterial) || material.fragmentShader.includes("opaque_fragment")) return;
  // As good as endlessly far, so that no line is drawn between two leaves.
  material.fragmentShader = outside.has(material) ? asEmitter(material.fragmentShader, material.alphaToCoverage ? "gl_FragColor.a" : "0.0", "surfaceOut = vec4(0.5, 0.5, 1.0, 0.0); paintOut = vec4(0.0, 0.0, 0.0, 1.0);") : asEmitter(material.fragmentShader);
  material.needsUpdate = true;
}

// Close by, an edge is a pixel wide. Far off, writing is thinner than a pixel, and a share of one is all there is of it.
change("alphatest_fragment", "smoothstep( alphaTest, alphaTest + fwidth( diffuseColor.a ), diffuseColor.a )", "saturate( ( diffuseColor.a - 0.5 ) / clamp( 2.0 * fwidth( diffuseColor.a ), 0.01, 1.0 ) + 0.5 )");
/** What is cut out of its texture, such as writing on a box: as smooth along its edge as the edge of a shape, and not one pixel or none. */
export function stuckOnSmoothly<T extends THREE.Material>(material: T): T {
  // Its alpha says how many samples it covers. How near it is stays that of what it is stuck on.
  return Object.assign(material, { alphaToCoverage: true, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.ZeroFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor });
}

const movingCopies = new WeakMap<THREE.Material, THREE.Material>();
/** The copy of a material for things that move by themselves: what is known about light on them is soon out of date. */
export function movingMaterial<T extends THREE.Material>(material: T): T {
  // Shaders of our own don't write what they are made of.
  if (material instanceof THREE.ShaderMaterial || material.defines?.["MOVES_BY_ITSELF"] !== undefined) return material;
  const known = movingCopies.get(material);
  if (known) return known as T;
  const copy = material.clone();
  copy.defines = { ...material.defines, MOVES_BY_ITSELF: "" };
  // Three leaves these behind when it copies.
  copy.onBeforeCompile = material.onBeforeCompile;
  if (Object.hasOwn(material, "customProgramCacheKey")) copy.customProgramCacheKey = material.customProgramCacheKey;
  // Nobody else knows of it.
  material.addEventListener("dispose", () => copy.dispose());
  movingCopies.set(material, copy);
  return copy;
}
/** For whatever isn't still and doesn't stand on the wagon. Call it once, when it is made. */
export function markMoving(root: THREE.Object3D): void {
  root.traverse((node) => {
    if (!(node instanceof THREE.Mesh)) return;
    node.material = Array.isArray(node.material) ? node.material.map(movingMaterial) : movingMaterial(node.material);
  });
}
