import * as THREE from "three";

// Everything somebody made is a drawing: light falls on it in steps, and it has ink round it. What is
// outside the house is real. It has shaders of its own, which nothing here touches.

export function change(chunk: string, from: string, to: string): void {
  const chunks = THREE.ShaderChunk as Record<string, string>;
  if (!chunks[chunk]!.includes(from)) throw new Error(`three's shader chunk "${chunk}" no longer has "${from}" in it. Change src/engine/cartoon.ts to match.`);
  chunks[chunk] = chunks[chunk]!.replaceAll(from, to);
}

// Lit, half lit, or not. The light itself still fades with distance. In a narrow fold a step is less than a pixel wide, so it is made as wide as one.
change("lights_physical_pars_fragment", "float dotNL = saturate( dot( geometryNormal, directLight.direction ) );", `float facesLight = dot( geometryNormal, directLight.direction );
	float onePixel = 0.5 * fwidth( facesLight );
	float dotNL = 0.5 * smoothstep( - onePixel, 0.07 + onePixel, facesLight ) + 0.4 * smoothstep( 0.4 - onePixel, 0.5 + onePixel, facesLight );`);
// A shine is a spot with an edge, and only on what is glossy.
change("lights_physical_pars_fragment", "reflectedLight.directSpecular += irradiance * specularBRDF * material.multiScatteringCompensation;", `float shine = specularBRDF.g * 3.0;
	reflectedLight.directSpecular += irradiance * smoothstep( 0.5, 0.75, shine ) * smoothstep( 0.62, 0.4, material.roughness ) * 0.32;`);
for (const kind of ["getPointShadow", "getShadow", "getSunShadow"]) change("lights_fragment_begin", `? ${kind}(`, `? cartoonShadow( ${kind}(`);
change("lights_fragment_begin", " ) : 1.0;", " ) ) : 1.0;");
change("lights_pars_begin", "uniform vec3 ambientLightColor;", "uniform vec3 ambientLightColor;\nfloat cartoonShadow( float seen ) { return smoothstep( 0.3, 0.7, seen ); }");

// Three turns its five reads of a shadow another way for each pixel, which is grain along every edge. These stay where they
// are, the four corners of a square that is askew to the pixels of the shadow, and leave the least stairs there are for five.
change("shadowmap_pars_fragment", "float r = sqrt( ( float( sampleIndex ) + 0.5 ) / float( samplesCount ) );", "if ( sampleIndex == 0 ) return vec2( 0.0 );");
change("shadowmap_pars_fragment", "float theta = float( sampleIndex ) * goldenAngle + phi;", "float theta = float( sampleIndex ) * 1.5707963 + 0.42;");
change("shadowmap_pars_fragment", "return vec2( cos( theta ), sin( theta ) ) * r;", "return vec2( cos( theta ), sin( theta ) ) * 0.66;");
change("shadowmap_pars_fragment", "float phi = interleavedGradientNoise( gl_FragCoord.xy ) * PI2;", "const float phi = 0.0;");

/** Paint as the sun shows it: a patch on dark cloth is still a patch, and one on snow still has a drawing in it. What is nearly black is writing, and stays that way. */
export const SUNLIT_PAINT = /* glsl */ `
vec3 sunlitPaint( vec3 paint ) {
	float most = max( paint.r, max( paint.g, paint.b ) ), least = min( paint.r, min( paint.g, paint.b ) );
	float lifted = max( most, 0.3 * smoothstep( 0.015, 0.06, most ) );
	return mix( paint / max( most, 1e-4 ), vec3( 1.0 ), 0.3 * ( 1.0 - most / max( lifted, 1e-4 ) ) ) * lifted * ( 1.0 - 0.7 * smoothstep( 0.4, 0.8, least ) );
}
`;
change("lights_pars_begin", "uniform vec3 ambientLightColor;", `uniform vec3 ambientLightColor;${SUNLIT_PAINT}`);
// A lamp that is out stays in its scene, or lighting it would make another shader of everything. The sun of a ride is one too: it has shadows and no light, which
// daylight.ts lays over the picture in the shape of the holes. A dot asks each of them whether it is out, and pays for no more. It asks the lamp, and not the
// light that arrives, for all dots have to have the same answer: the steps of light above compare a dot with the one beside it.
for (const kind of ["Point", "Spot", "Sun", "Directional"]) change("lights_fragment_begin", `get${kind}LightInfo(`, `if ( ${kind.toLowerCase()}Light.color != vec3( 0.0 ) ) {\n\t\tget${kind}LightInfo(`);
const LIGHTS_A_DOT = "RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );";
change("lights_fragment_begin", LIGHTS_A_DOT, `${LIGHTS_A_DOT}\n\t\t}`);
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

// Seen edge on, it is anybody's guess which side of a cloth a pixel is on, and a row of wrong guesses would be stitches.
change("normal_fragment_begin", "float faceDirection = gl_FrontFacing ? 1.0 : - 1.0;", `#if defined( DOUBLE_SIDED ) && ! defined( FLAT_SHADED ) && ( defined( STANDARD ) || defined( LAMBERT ) || defined( PHONG ) || defined( TOON ) )
	float faceDirection = ! gl_FrontFacing && dot( normalize( vNormal ), normalize( vViewPosition ) ) < - 0.25 ? - 1.0 : 1.0;
#else
	float faceDirection = gl_FrontFacing ? 1.0 : - 1.0;
#endif`);

/** Ink, for the pass that puts the picture together. It wants `tColor`, `tSurface` and what raytrace-shaders.ts shares. */
export const INK = /* glsl */ `
uniform float uInk, uInkPixels;
uniform mat4 uCameraWorld;
float inkNoise(vec3 p) {
  vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  #define CORNER(x, y, z) fract(sin(dot(i + vec3(x, y, z), vec3(127.1, 311.7, 74.7))) * 43758.5453)
  return mix(mix(mix(CORNER(0, 0, 0), CORNER(1, 0, 0), f.x), mix(CORNER(0, 1, 0), CORNER(1, 1, 0), f.x), f.y),
    mix(mix(CORNER(0, 0, 1), CORNER(1, 0, 1), f.x), mix(CORNER(0, 1, 1), CORNER(1, 1, 1), f.x), f.y), f.z);
}
/** One over the distance. On a flat thing it goes up and down evenly, so what bends it is an edge. */
float nearnessAt(vec2 uv) { return texture(tColor, uv).a; }
const vec2 INK_WAYS[4] = vec2[4](vec2(0.955, 0.296), vec2(0.466, 0.885), vec2(-0.296, 0.955), vec2(-0.885, 0.466));
/** How far two opposite places are in front of a plane, and how far behind it. */
vec2 offPlane(float one, float other) { return vec2(max(one, other) + min(min(one, other), 0.0), min(one, other) + max(max(one, other), 0.0)); }
/** 0 to 1: how much ink there is here. mean is how near the pixel is all together, and depth where one sample of it is. Round what is no drawing itself there is only the line of what stands in front of it. */
float inkAt(vec2 uv, float mean, float depth, vec3 normal, vec3 view, bool isDrawing) {
  // A brush is pressed harder in some places. They stay where they are when the eye moves.
  float press = mix(0.72, 1.3, inkNoise((uCameraWorld * vec4(view, 1.0)).xyz * 2.2));
  float wanted = uInkPixels * press * mix(1.45, 0.75, smoothstep(2.0, 16.0, depth));
  // Thinner than a pixel it would be dots. There it gets lighter instead.
  float width = max(wanted, 0.7);
  vec2 pixel = 1.0 / vec2(textureSize(tColor, 0));
  // Where the flat thing that is here would go on to. An edge is whatever is not on it, and it shows on both of its sides alike.
  vec3 middle = viewPosition(vec2(0.0), 1.0);
  float facing = max(-dot(normal, normalize(view)), 0.08);
  vec2 slope = -vec2(dot(normal, viewPosition(vec2(1.0, 0.0), 1.0) - middle), dot(normal, viewPosition(vec2(0.0, 1.0), 1.0) - middle)) / (facing * length(view));
  float here = 1.0 / depth, nearest = mean, furthest = mean, turned = 0.0, groove = 0.0;
  vec4 ones, others;
  vec2 around = pixel;
  for (int i = 0; i < 4; i++) {
    vec2 way = INK_WAYS[i] * pixel * width;
    ones[i] = nearnessAt(uv + way) - dot(slope, way); others[i] = nearnessAt(uv - way) + dot(slope, way);
    nearest = max(nearest, max(ones[i], others[i])); furthest = min(furthest, min(ones[i], others[i]));
    vec3 first = decodeNormal(texture(tSurface, uv + way).xy), second = decodeNormal(texture(tSurface, uv - way).xy);
    float turn = distance(first, second);
    if (turn > turned) { turned = turn; around = INK_WAYS[i] * pixel; }
    // Narrower than the line itself.
    groove = max(groove, distance(first + second, normal * 2.0));
  }
  // One sample may be the only one that is over the edge, and that would be a dot.
  if (abs(here - mean) > 0.6 * (nearest - furthest)) here = mean;
  // The axis across which most stands in front of here, and the one across which most is behind it. What goes up on one side as
  // it goes down on the other is no edge: a normal is never quite that of the cloth it is on.
  vec3 before = vec3(-1e3, 0.0, 0.0), behind = vec3(1e3, 0.0, 0.0);
  for (int i = 0; i < 4; i++) {
    vec2 off = offPlane(ones[i] - here, others[i] - here);
    if (off.x > before.x) before = vec3(off.x, INK_WAYS[i]);
    if (off.y < behind.x) behind = vec3(off.y, INK_WAYS[i]);
  }
  bool isBehind = before.x > -behind.x;
  float off = isBehind ? before.x : -behind.x;
  // A little further out it is past the edge, wherever between two pixels that is. That says how strong a line is, all along it,
  // and what is close says how much of this pixel it covers. One measure for both would be dashes.
  vec2 further = (isBehind ? before.yz : behind.yz) * pixel * (width + 1.2);
  around *= width + 1.2;
  vec2 offFurther = offPlane(nearnessAt(uv + further) - dot(slope, further) - here, nearnessAt(uv - further) + dot(slope, further) - here);
  float most = max(off, isBehind ? offFurther.x : -offFurther.y);
  vec3 first = decodeNormal(texture(tSurface, uv + around).xy), second = decodeNormal(texture(tSurface, uv - around).xy);
  float turnedFully = max(distance(first, second), turned);
  // What is round turns evenly, and has no more of its turn close by than its share. A corner has all of it.
  float share = width / (width + 1.2), corner = max(turned / max(turnedFully, 1e-3) - share, 0.0) / (1.0 - share);
  float crease = max(corner * smoothstep(0.35, 1.0, turnedFully), smoothstep(0.6, 1.8, groove));
  // Seen edge on, a floor goes away fast without there being an edge. So does cloth where it turns away, and what is behind that has the line.
  float slack = 0.012 + (isBehind ? 0.05 : 0.05 + 0.4 * (1.0 - facing)) * (1.0 - facing);
  float outline = off / max(most, 1e-6) * smoothstep(slack, slack * 2.5, most * depth);
  float ink = isDrawing ? max(outline, crease * 0.75) : isBehind ? outline : 0.0;
  return ink * min(wanted / width, 1.0) * smoothstep(34.0, 12.0, depth);
}
`;
