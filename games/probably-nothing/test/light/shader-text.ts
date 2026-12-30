import * as THREE from "three";
import "../../src/engine/raytrace-surface.ts";
import { litByHalls } from "../../src/world/hall-light.ts";

/** How many lamps of each kind there are, which three writes into the text of a shader as numbers. */
export interface Lamps {
  hemispheres: number;
  points: number;
}
const COUNTED = /\bNUM_(\w+?)(?=\W)/g;
const UNROLLED = /#pragma unroll_loop_start\s+for\s*\(\s*int\s+i\s*=\s*(\d+)\s*;\s*i\s*<\s*(\d+)\s*;\s*i\s*\+\+\s*\)\s*{([\s\S]+?)}\s+#pragma unroll_loop_end/g;

/** Text as a graphics card gets it, with everything put in that is only named. */
export function finished(text: string, { hemispheres, points }: Lamps): string {
  const included = (part: string): string => part.replace(/^[ \t]*#include +<([\w/.]+)>/gm, (_, name: string) => {
    const chunk = (THREE.ShaderChunk as Record<string, string>)[name];
    if (chunk === undefined) throw new Error(`Three has no shader chunk "${name}".`);
    return included(chunk);
  });
  const counts: Record<string, number> = { HEMI_LIGHTS: hemispheres, POINT_LIGHTS: points };
  return included(text)
    .replace(COUNTED, (_, of: string) => String(counts[of] ?? 0))
    .replace(UNROLLED, (_, from: string, to: string, body: string) => Array.from({ length: Number(to) - Number(from) }, (_, i) => body.replace(/\[\s*i\s*\]/g, `[ ${Number(from) + i} ]`).replace(/UNROLLED_LOOP_INDEX/g, String(Number(from) + i))).join(""));
}

/** What three puts before the shader of an ordinary material that is lit, solid and in fog. */
export const BEFORE_THREE = "precision highp float;\nvec4 linearToOutputTexel( vec4 value ) { return value; }\n";
export const DRAWN_SOLID = { USE_FOG: "", FOG_EXP2: "", OPAQUE: "" } as const;
/** What walls, floors, shelves and toys are drawn with, and the textures that it reads. */
export function litSurface(lamps: Lamps): { text: string; uniforms: Record<string, THREE.IUniform> } {
  const material = new THREE.MeshStandardMaterial();
  litByHalls(material);
  const shader = { uniforms: {}, vertexShader: "", fragmentShader: THREE.ShaderLib.standard.fragmentShader };
  material.onBeforeCompile(shader as unknown as THREE.WebGLProgramParametersWithUniforms, null as unknown as THREE.WebGLRenderer);
  return { text: BEFORE_THREE + finished(shader.fragmentShader, lamps), uniforms: shader.uniforms };
}
