import * as THREE from "three";

/**
 * Makes every opaque material also write down what it is made of, next to its colour. The rays need
 * it: light that bounces onto a thing has to be multiplied by the paint of that thing.
 *
 * Texture 1: normal in view space (octahedral, xy), roughness (z), metalness (w).
 * Texture 2: base colour (square root, rgb), the share of the light on it that is ambient (w).
 */
const OUTPUTS = /* glsl */ `
layout(location = 1) out highp vec4 surfaceOut;
layout(location = 2) out highp vec4 paintOut;
`;
/** Facing the eye and black, so no light bounces onto it. Lamps, screens and the sky. */
const EMITTER = "surfaceOut = vec4(0.5, 0.5, 1.0, 0.0); paintOut = vec4(0.0);";

const WRITE_SURFACE = /* glsl */ `
#if defined(STANDARD) || defined(LAMBERT) || defined(PHONG) || defined(TOON)
{
  vec3 facing = normal / (abs(normal.x) + abs(normal.y) + abs(normal.z));
  if (facing.z < 0.0) facing.xy = (1.0 - abs(facing.yx)) * vec2(facing.x < 0.0 ? -1.0 : 1.0, facing.y < 0.0 ? -1.0 : 1.0);
  vec3 ambient = reflectedLight.indirectDiffuse + reflectedLight.indirectSpecular;
  float ambientShare = clamp(dot(ambient, vec3(0.3, 0.6, 0.1)) / max(dot(outgoingLight, vec3(0.3, 0.6, 0.1)), 1e-5), 0.0, 1.0);
  vec3 paint = diffuseColor.rgb;
  #if defined(STANDARD) && defined(USE_AOMAP)
    paint *= mix(1.0, ambientOcclusion, 0.6);
  #endif
  paintOut = vec4(sqrt(clamp(paint, 0.0, 1.0)), ambientShare);
  #ifdef STANDARD
    surfaceOut = vec4(facing.xy * 0.5 + 0.5, roughnessFactor, metalnessFactor);
  #else
    surfaceOut = vec4(facing.xy * 0.5 + 0.5, 1.0, 0.0);
  #endif
}
#else
  ${EMITTER}
#endif
`;

const chunks = THREE.ShaderChunk as Record<string, string>;
// Every built-in fragment shader includes these two, and no vertex shader does.
chunks["logdepthbuf_pars_fragment"] += OUTPUTS;
chunks["opaque_fragment"] += WRITE_SURFACE;

/** WebGL refuses to draw at all if a shader leaves one of the textures unwritten. */
const asEmitter = (fragmentShader: string) => fragmentShader.replace(/void\s+main\s*\(\s*(?:void)?\s*\)\s*\{/, (main) => `${OUTPUTS}${main}\n${EMITTER}`);

for (const id of ["background", "backgroundCube", "equirect"] as const) THREE.ShaderLib[id]!.fragmentShader = asEmitter(THREE.ShaderLib[id]!.fragmentShader);

const checked = new WeakSet<THREE.Material>();
export function writeSurface(material: THREE.Material): void {
  if (checked.has(material)) return;
  checked.add(material);
  if (!(material instanceof THREE.ShaderMaterial) || material.fragmentShader.includes("opaque_fragment")) return;
  material.fragmentShader = asEmitter(material.fragmentShader);
  material.needsUpdate = true;
}
