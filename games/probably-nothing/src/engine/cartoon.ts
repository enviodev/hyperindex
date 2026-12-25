import * as THREE from "three";

// Everything somebody made is a drawing: light falls on it in steps, and it has ink round it. What is
// outside the house is real. It has shaders of its own, which nothing here touches.

function change(chunk: string, from: string, to: string): void {
  const chunks = THREE.ShaderChunk as Record<string, string>;
  if (!chunks[chunk]!.includes(from)) throw new Error(`three's shader chunk "${chunk}" no longer has "${from}" in it. Change src/engine/cartoon.ts to match.`);
  chunks[chunk] = chunks[chunk]!.replaceAll(from, to);
}

// Lit, half lit, or not. The light itself still fades with distance.
change("lights_physical_pars_fragment", "float dotNL = saturate( dot( geometryNormal, directLight.direction ) );", `float facesLight = dot( geometryNormal, directLight.direction );
	float dotNL = 0.5 * smoothstep( 0.0, 0.07, facesLight ) + 0.4 * smoothstep( 0.4, 0.5, facesLight );`);
// A shine is a spot with an edge, and only on what is glossy.
change("lights_physical_pars_fragment", "reflectedLight.directSpecular += irradiance * specularBRDF * material.multiScatteringCompensation;", `float shine = specularBRDF.g * 3.0;
	reflectedLight.directSpecular += irradiance * smoothstep( 0.5, 0.75, shine ) * smoothstep( 0.62, 0.4, material.roughness ) * 0.32;`);
for (const kind of ["getPointShadow", "getShadow"]) change("lights_fragment_begin", `? ${kind}(`, `? cartoonShadow( ${kind}(`);
change("lights_fragment_begin", " ) : 1.0;", " ) ) : 1.0;");
change("lights_pars_begin", "uniform vec3 ambientLightColor;", "uniform vec3 ambientLightColor;\nfloat cartoonShadow( float seen ) { return smoothstep( 0.3, 0.7, seen ); }");

/** Paint as the sun shows it: a patch on dark cloth is still a patch, and one on snow still has a drawing in it. What is nearly black is writing, and stays that way. */
export const SUNLIT_PAINT = /* glsl */ `
vec3 sunlitPaint( vec3 paint ) {
	float most = max( paint.r, max( paint.g, paint.b ) ), least = min( paint.r, min( paint.g, paint.b ) );
	float lifted = max( most, 0.3 * smoothstep( 0.015, 0.06, most ) );
	return mix( paint / max( most, 1e-4 ), vec3( 1.0 ), 0.3 * ( 1.0 - most / max( lifted, 1e-4 ) ) ) * lifted * ( 1.0 - 0.7 * smoothstep( 0.4, 0.8, least ) );
}
`;
change("lights_pars_begin", "uniform vec3 ambientLightColor;", `uniform vec3 ambientLightColor;${SUNLIT_PAINT}`);
// The sun of a ride has shadows and no light: daylight.ts lays that over the picture, in the shape of the holes. Nobody should pay for looking those shadows up.
change("lights_pars_begin", "light.direction = directionalLight.direction;\n\t\tlight.visible = true;", "light.direction = directionalLight.direction;\n\t\tlight.visible = light.color != vec3( 0.0 );");
// The sun is the only directional light there is.
change("lights_fragment_begin", "#if ( NUM_DIR_LIGHTS > 0 ) && defined( RE_Direct )", `#if ( NUM_DIR_LIGHTS > 0 ) && defined( STANDARD )
	vec3 paintInShade = material.diffuseContribution;
	material.diffuseContribution = sunlitPaint( paintInShade );
#endif
#if ( NUM_DIR_LIGHTS > 0 ) && defined( RE_Direct )`);
change("lights_fragment_begin", "#if ( NUM_RECT_AREA_LIGHTS > 0 ) && defined( RE_Direct_RectArea )", `#if ( NUM_DIR_LIGHTS > 0 ) && defined( STANDARD )
	material.diffuseContribution = paintInShade;
#endif
#if ( NUM_RECT_AREA_LIGHTS > 0 ) && defined( RE_Direct_RectArea )`);

/** Ink, for the pass that puts the picture together. It wants `tDepth`, `tSurface`, `tPaint` and what raytrace-shaders.ts shares. */
export const INK = /* glsl */ `
uniform float uInk;
uniform mat4 uCameraWorld;
float inkNoise(vec3 p) {
  vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  #define CORNER(x, y, z) fract(sin(dot(i + vec3(x, y, z), vec3(127.1, 311.7, 74.7))) * 43758.5453)
  return mix(mix(mix(CORNER(0, 0, 0), CORNER(1, 0, 0), f.x), mix(CORNER(0, 1, 0), CORNER(1, 1, 0), f.x), f.y),
    mix(mix(CORNER(0, 0, 1), CORNER(1, 0, 1), f.x), mix(CORNER(0, 1, 1), CORNER(1, 1, 1), f.x), f.y), f.z);
}
float metresAt(vec2 uv) { return uNearFar.x * uNearFar.y / (uNearFar.y - texture(tDepth, uv).r * (uNearFar.y - uNearFar.x)); }
/** 0 to 1: how much ink there is here. */
float inkAt(vec2 uv, float depth, vec3 normal, vec3 view) {
  // A hand presses harder in some places. They stay where they are when the eye moves.
  float press = mix(0.55, 1.45, inkNoise((uCameraWorld * vec4(view, 1.0)).xyz * 2.6));
  vec2 pixel = 1.0 / vec2(textureSize(tDepth, 0));
  float width = float(textureSize(tDepth, 0).y) / 900.0 * press * mix(1.5, 0.7, smoothstep(2.0, 16.0, depth));
  float outline = 0.0, crease = 0.0;
  // Seen edge on, a floor goes away fast without there being an edge.
  float slack = 0.012 + 0.05 * (1.0 - clamp(dot(normal, normalize(-view)), 0.0, 1.0));
  for (int i = 0; i < 4; i++) {
    float angle = float(i) * 0.7853982 + 0.3;
    vec2 off = vec2(cos(angle), sin(angle)) * pixel * width;
    float one = metresAt(uv + off), other = metresAt(uv - off);
    // The nearer thing is drawn round on its outside, so what counts is that something in front starts here.
    outline = max(outline, smoothstep(slack, slack * 2.2, abs(one + other - 2.0 * depth) / depth));
    vec3 first = decodeNormal(texture(tSurface, uv + off * 0.8).xy), second = decodeNormal(texture(tSurface, uv - off * 0.8).xy);
    crease = max(crease, smoothstep(0.35, 0.8, 1.0 - dot(first, second)));
  }
  return max(outline, crease * 0.75) * smoothstep(34.0, 12.0, depth);
}
`;
