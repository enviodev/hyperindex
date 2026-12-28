import * as THREE from "three";
import { TessellateModifier } from "three/addons/modifiers/TessellateModifier.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { Random } from "../engine/math.ts";
import { stuckOnSmoothly } from "../engine/raytrace-surface.ts";
import { canvasTexture, FONTS } from "../engine/text.ts";
import { loadModel, type Model, type ModelId } from "./assets.ts";
import { FAIRY_LIGHTS } from "./bounce-plan.ts";
import { drawnSurface, type SurfaceId } from "./drawn-surfaces.ts";
import { HALL_LENGTH, litByHalls } from "./hall-light.ts";
import { decalAtlas, GLYPH_SIDE, glyphAtlas } from "./prints.ts";
import { fittedLines } from "../engine/line-breaks.ts";

// What the railway is built from. A metre of the game is about four centimetres of toy: a building
// block is 0.65 m, a book as tall as a door. Everything longer than a metre along the line has
// points in between, because the line bends.

// ---- Paint and cloth ----

type Shader = THREE.WebGLProgramParametersWithUniforms;
/** Changes a material's shader after whatever has changed it already. */
export function patch<T extends THREE.Material>(material: T, name: string, change: (shader: Shader) => void): T {
  const before = material.onBeforeCompile;
  const key = Object.hasOwn(material, "customProgramCacheKey") ? material.customProgramCacheKey() : "";
  material.onBeforeCompile = (shader, renderer) => {
    before.call(material, shader, renderer);
    change(shader);
  };
  material.customProgramCacheKey = () => `${key}|${name}`;
  return material;
}

/** Paper with writing on it never gets brighter than can be read, even with a torch on it. */
export function readable<T extends THREE.Material>(material: T): T {
  return patch(material, "readable", (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace("#include <opaque_fragment>", "outgoingLight = min(outgoingLight, diffuseColor.rgb * 1.1 + totalEmissiveRadiance);\n#include <opaque_fragment>");
  });
}

export interface Look {
  color?: THREE.ColorRepresentation;
  rough?: number;
  /** 0 to 1: how much light its hairs catch at the edges. */
  fuzz?: number;
}
/** A surface in a colour of its own. Parts that bring an `aOwn` colour keep it: see `painted`. */
export function toySurface(id: SurfaceId, { color = "#fff", rough = 0.9, fuzz = 0 }: Look = {}): THREE.MeshStandardMaterial {
  const material = new THREE.MeshStandardMaterial({ map: drawnSurface(id), roughness: rough, color, envMapIntensity: 0.5 });
  litByHalls(material);
  keepOwnColor(material);
  if (fuzz > 0) {
    patch(material, `fuzz-${fuzz}`, (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace("#include <opaque_fragment>", `outgoingLight *= 1.0 + ${(fuzz * 0.9).toFixed(3)} * smoothstep(0.5, 0.62, 1.0 - saturate(abs(dot(normal, normalize(vViewPosition)))));\n#include <opaque_fragment>`);
    });
  }
  return material;
}
/** Smooth plastic, wax, lacquer or glass, in the colour of the part. */
export function plastic(roughness: number, metalness = 0): THREE.MeshStandardMaterial {
  const material = new THREE.MeshStandardMaterial({ roughness, metalness, envMapIntensity: 0.8 });
  litByHalls(material);
  return keepOwnColor(material);
}
/** `aOwn` is a colour and how much of the shared one still shows: 0 for none, and 1 where a part has no `aOwn` at all. */
function keepOwnColor(material: THREE.MeshStandardMaterial): THREE.MeshStandardMaterial {
  return patch(material, "own-colour", (shader) => {
    shader.vertexShader = shader.vertexShader.replace("#include <common>", "#include <common>\nattribute vec4 aOwn; varying vec4 vOwn;").replace("#include <uv_vertex>", "#include <uv_vertex>\nvOwn = aOwn;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying vec4 vOwn;")
      .replace("vec4 diffuseColor = vec4( diffuse, opacity );", "vec4 diffuseColor = vec4(diffuse, opacity);\nvec3 ownTint = diffuse;")
      .replace("#include <color_fragment>", `#include <color_fragment>
        #if defined(USE_COLOR) || defined(USE_INSTANCING_COLOR)
          ownTint *= vColor.rgb;
        #endif
        diffuseColor.rgb = mix(vOwn.rgb * diffuseColor.rgb / max(ownTint, vec3(0.001)), diffuseColor.rgb, vOwn.a);`);
  });
}
/** Gives a whole part a colour that the instance's doesn't change. */
function painted(geometry: THREE.BufferGeometry, color: THREE.ColorRepresentation): THREE.BufferGeometry {
  const { r, g, b } = new THREE.Color(color);
  return withConstant(geometry, "aOwn", [r, g, b, 0]);
}
const tinted = (geometry: THREE.BufferGeometry) => withConstant(geometry, "aOwn", [0, 0, 0, 1]);
/** The same numbers for every point. */
export function withConstant(geometry: THREE.BufferGeometry, name: string, value: readonly number[]): THREE.BufferGeometry {
  const array = new Float32Array(geometry.getAttribute("position").count * value.length);
  if (array.length > 0) array.set(value);
  for (let filled = value.length; filled < array.length; filled *= 2) array.copyWithin(filled, 0, filled);
  return geometry.setAttribute(name, new THREE.BufferAttribute(array, value.length));
}
/** Puts parts together that were made in different ways. */
function merged(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  return mergeGeometries(
    parts.map((part) => {
      const geometry = part.index ? part.toNonIndexed() : part;
      if (!geometry.getAttribute("aOwn")) tinted(geometry);
      for (const name of Object.keys(geometry.attributes)) if (!["position", "normal", "uv", "aOwn"].includes(name)) geometry.deleteAttribute(name);
      geometry.clearGroups();
      return geometry;
    }),
  );
}

/** Where the edges of a block catch the light, its paint is paler. It is done with the good brush. */
export const PALE_EDGES = /* glsl */ `
vec3 paleEdge(vec3 color, vec3 box, vec3 halfSize, float width) {
  vec3 side = max(halfSize - abs(box), 0.0);
  // How far the nearest edge is: the middle one of the three distances.
  float edge = max(min(side.x, side.y), min(max(side.x, side.y), side.z));
  return mix(color, mix(color, vec3(1.0, 0.95, 0.84), 0.42), smoothstep(width * 1.25, width, edge));
}
`;
/**
 * Painted wood, paler along the edges. `aExtra` is which letter is printed on it, or -1, and how
 * badly it has been treated, from 0 to 1: that is how much of it is scratched. A quarter more than
 * a letter is printed on all sides but the back: a word of blocks would be read backwards there.
 */
function paint(): THREE.MeshStandardMaterial {
  const material = new THREE.MeshStandardMaterial({ map: drawnSurface("paint"), roughness: 0.75, envMapIntensity: 0.6 });
  litByHalls(material);
  return patch(material, "paint", (shader) => {
    shader.uniforms["uGlyphs"] = { value: glyphAtlas() };
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute vec2 aExtra; attribute vec3 aHalf; varying vec3 vBox, vBoxNormal; varying vec2 vMarks; flat varying vec3 vHalf;")
      .replace("#include <uv_vertex>", `#include <uv_vertex>
        // Every block is cut from another place in the plank.
        vMapUv += fract(instanceMatrix[3].xz * 0.37 + instanceMatrix[3].y * 0.71);
        vBox = position; vBoxNormal = normal; vMarks = aExtra; vHalf = aHalf;`);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>
        varying vec3 vBox, vBoxNormal; varying vec2 vMarks; flat varying vec3 vHalf;
        uniform sampler2D uGlyphs;${PALE_EDGES}`)
      .replace("#include <color_fragment>", `#include <color_fragment>
        diffuseColor.rgb = paleEdge(diffuseColor.rgb, vBox, vHalf, 0.05);
        // Between the corners it is off by a hair, and the glyphs at the start of a row would come from two rows. A flat one would mend that, but Safari draws slowly with it.
        float mark = floor(vMarks.x + 0.5);
        bool isOnlyInFront = fract(vMarks.x + 0.5) > 0.62;
        if (mark > -0.5 && !(isOnlyInFront && vBoxNormal.z < -0.5)) {
          vec3 n = abs(vBoxNormal);
          vec2 face = n.x > n.y && n.x > n.z ? vec2(-vBox.z * sign(vBoxNormal.x), vBox.y) / vHalf.zy : n.y > n.z ? vec2(vBox.x, -vBox.z * sign(vBoxNormal.y)) / vHalf.xz : vec2(vBox.x * sign(vBoxNormal.z), vBox.y) / vHalf.xy;
          vec2 cell = vec2(mod(mark, ${GLYPH_SIDE}.0), ${GLYPH_SIDE - 1}.0 - floor(mark / ${GLYPH_SIDE}.0));
          vec4 ink = texture2D(uGlyphs, (cell + 0.5 + face * 0.5) / ${GLYPH_SIDE}.0);
          // Plum on pale paint, cream on the rest: whichever stands out more, and never less than three to one.
          vec3 inkColor = dot(vColor.rgb, vec3(0.2126, 0.7152, 0.0722)) > 0.23 ? vec3(0.045, 0.028, 0.09) : vec3(1.0, 0.89, 0.72);
          diffuseColor.rgb = mix(diffuseColor.rgb, inkColor, max(ink.r, ink.g));
        }`);
  });
}

/** Quilt squares, each its own colour or print. The texture has eight by eight of them. */
function patchwork(colors: readonly string[]): THREE.MeshStandardMaterial {
  const material = toySurface("quilt", { fuzz: 0.4 });
  material.side = THREE.DoubleSide;
  return patch(material, `patchwork-${colors.length}`, (shader) => {
    shader.uniforms["uPatches"] = { value: colors.map((color) => new THREE.Color(color)) };
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>
        uniform vec3 uPatches[${colors.length}];
        float patchHash(vec2 p) { return fract(sin(dot(p, vec2(41.7, 289.3))) * 9437.17); }`)
      .replace("#include <color_fragment>", `#include <color_fragment>
        vec2 at = vMapUv * 8.0 + 0.5; vec2 square = floor(at); vec2 inside = fract(at);
        float pick = patchHash(square);
        vec3 cloth = uPatches[int(pick * ${colors.length}.0)];
        vec3 second = uPatches[int(patchHash(square + 7.0) * ${colors.length}.0)];
        float kind = patchHash(square + 3.0);
        vec2 dots = fract(inside * 4.0) - 0.5; vec2 checks = step(0.5, fract(inside * 3.0));
        float pattern = kind < 0.2 ? smoothstep(0.24, 0.2, length(dots)) : kind < 0.36 ? step(0.5, fract(inside.x * 4.0)) * 0.8 : kind < 0.5 ? (checks.x + checks.y) * 0.4 : 0.0;
        diffuseColor.rgb *= mix(cloth, second, pattern);
        // Running stitches just inside each seam.
        vec2 rim = min(inside, 1.0 - inside);
        float stitch = step(abs(min(rim.x, rim.y) - 0.07), 0.009) * step(0.45, fract((rim.x < rim.y ? inside.y : inside.x) * 9.0));
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.95, 0.9, 0.8), stitch * 0.8);`);
  });
}

/** Shows a piece of one shared picture: `aExtra` is that piece, as left, bottom, width and height. */
export function fromAtlas<T extends THREE.Material>(material: T): T {
  return patch(material, "atlas", (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute vec4 aExtra;")
      .replace("#include <uv_vertex>", "#include <uv_vertex>\n#ifdef USE_MAP\n  vMapUv = aExtra.xy + vMapUv * aExtra.zw;\n#endif");
  });
}
async function stuckOn(): Promise<THREE.MeshStandardMaterial> {
  await document.fonts.load(`400 40px ${FONTS.hand}`);
  const material = new THREE.MeshStandardMaterial({ map: decalAtlas(), alphaTest: 0.4, roughness: 0.82, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, envMapIntensity: 0.4 });
  litByHalls(material);
  return readable(fromAtlas(stuckOnSmoothly(material)));
}

const QUILT = ["#d9574a", "#f0b84a", "#f5e6c8", "#6fa9c9", "#7fb58a", "#f2a9a0", "#6f93cf", "#f5e6c8"];
/** Each is loaded once, when something made of it first comes along. */
const MATERIALS = {
  paint,
  wood: () => toySurface("wood"),
  card: () => toySurface("card"),
  oak: () => toySurface("oak"),
  rug: () => toySurface("rug", { fuzz: 0.5 }),
  felt: () => toySurface("felt", { fuzz: 0.7 }),
  cloth: () => doubleSided(toySurface("felt", { fuzz: 0.5 })),
  knit: () => doubleSided(toySurface("knit", { fuzz: 0.7 })),
  plush: () => toySurface("plush", { fuzz: 0.9 }),
  velvet: () => doubleSided(toySurface("velvet", { fuzz: 1 })),
  gingham: () => doubleSided(toySurface("gingham", { fuzz: 0.3 })),
  tartan: () => doubleSided(toySurface("tartan", { fuzz: 0.4 })),
  mint: () => doubleSided(toySurface("mint", { fuzz: 0.8 })),
  denim: () => doubleSided(toySurface("denim", { fuzz: 0.3 })),
  paper: () => doubleSided(toySurface("paper")),
  quilt: () => patchwork(QUILT),
  gloss: () => plastic(0.36),
  matt: () => plastic(0.9),
  gold: () => plastic(0.3, 0.85),
  decals: stuckOn,
  /** Gives light and takes none. The instance's colour says how much. */
  glow: () => new THREE.MeshBasicMaterial({ fog: false }),
} satisfies Record<string, () => THREE.Material | Promise<THREE.Material>>;
export type MaterialId = keyof typeof MATERIALS;
const loaded = new Map<MaterialId, Promise<THREE.Material>>();
export function toyMaterial(id: MaterialId): Promise<THREE.Material> {
  let material = loaded.get(id);
  if (!material) loaded.set(id, (material = Promise.resolve<THREE.Material>(MATERIALS[id]())));
  return material;
}
function doubleSided(material: THREE.MeshStandardMaterial): THREE.MeshStandardMaterial {
  material.side = THREE.DoubleSide;
  return material;
}

// ---- Shapes ----
// A ride makes hundreds of shapes while somebody waits for it, so what is done to every point is done on plain numbers.
// Three's way has a method and a vector for each of them, and takes several times as long.

/** UVs in metres, from whichever side each face is on. `along` turns the grain to run up instead. */
export function metreUv(source: THREE.BufferGeometry, metres: number, along = false): THREE.BufferGeometry {
  const geometry = source.index ? source.toNonIndexed() : source;
  const { array } = geometry.getAttribute("position");
  const uv = new Float32Array((array.length / 3) * 2);
  for (let i = 0, to = 0; i < array.length; i += 9) {
    const x = array[i]!, y = array[i + 1]!, z = array[i + 2]!;
    const ax = array[i + 3]! - x, ay = array[i + 4]! - y, az = array[i + 5]! - z;
    const bx = array[i + 6]! - x, by = array[i + 7]! - y, bz = array[i + 8]! - z;
    const facesX = Math.abs(ay * bz - az * by), facesY = Math.abs(az * bx - ax * bz), facesZ = Math.abs(ax * by - ay * bx);
    const [across, up] = facesX > facesY && facesX > facesZ ? [2, 1] : facesY > facesZ ? [2, 0] : [0, 1];
    const [u, v] = along ? [up, across] : [across, up];
    for (let point = i; point < i + 9; point += 3) {
      uv[to++] = array[point + u]! / metres;
      uv[to++] = array[point + v]! / metres;
    }
  }
  return geometry.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
}
/** The triangles of a box of one metre that is cut into so many squares each way. */
const squaredBoxes = new Map<number, Float32Array>();
/** Three's RoundedBoxGeometry to the last bit, without the UVs, which `metreUv` replaces. */
export function roundedCorners(width: number, height: number, depth: number, smooth: number, radius: number): THREE.BufferGeometry {
  const squares = smooth * 2 + 1;
  let from = squaredBoxes.get(squares);
  if (!from) squaredBoxes.set(squares, (from = new THREE.BoxGeometry(1, 1, 1, squares, squares, squares).toNonIndexed().getAttribute("position").array as Float32Array));
  const round = Math.min(width / 2, height / 2, depth / 2, radius);
  const [flatX, flatY, flatZ, halfSquare] = [width * 0.5 - round, height * 0.5 - round, depth * 0.5 - round, 0.5 / squares];
  const [position, normal] = [new Float32Array(from.length), new Float32Array(from.length)];
  for (let i = 0; i < from.length; i += 3) {
    const x = from[i]!, y = from[i + 1]!, z = from[i + 2]!;
    const sideX = Math.sign(x), sideY = Math.sign(y), sideZ = Math.sign(z);
    const outX = x - sideX * halfSquare, outY = y - sideY * halfSquare, outZ = z - sideZ * halfSquare;
    const shorter = 1 / (Math.sqrt(outX * outX + outY * outY + outZ * outZ) || 1);
    position[i] = flatX * sideX + outX * shorter * round;
    position[i + 1] = flatY * sideY + outY * shorter * round;
    position[i + 2] = flatZ * sideZ + outZ * shorter * round;
    normal[i] = outX * shorter;
    normal[i + 1] = outY * shorter;
    normal[i + 2] = outZ * shorter;
  }
  return new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(position, 3)).setAttribute("normal", new THREE.BufferAttribute(normal, 3));
}
/** Cuts long triangles up, so that they can bend. */
const bendable = (geometry: THREE.BufferGeometry, longest = 0.95) => new TessellateModifier(longest, 6).modify(geometry.index ? geometry.toNonIndexed() : geometry);

export function roundedBox(width: number, height: number, depth: number, bevel = 0.04, metres = 1.7, smooth = 1): THREE.BufferGeometry {
  return metreUv(roundedCorners(width, height, depth, smooth, Math.min(bevel, width / 2.01, height / 2.01, depth / 2.01)), metres);
}
/** A box for the paint to wear off. */
export const block = (width: number, height: number, depth: number, bevel = 0.04, smooth = 1) => withConstant(roundedBox(width, height, depth, bevel, 1.7, smooth), "aHalf", [width / 2, height / 2, depth / 2]);
/** The same box with sharp corners, for where a round one is no more than a pixel. A ninth of the triangles. Null for whatever isn't a box. */
export function plainBlock(rounded: THREE.BufferGeometry): THREE.BufferGeometry | null {
  const half = rounded.getAttribute("aHalf");
  rounded.computeBoundingBox();
  const [size, middle] = [rounded.boundingBox!.getSize(new THREE.Vector3()), rounded.boundingBox!.getCenter(new THREE.Vector3())];
  if (!half || Math.max(Math.abs(size.x - half.getX(0) * 2), Math.abs(size.y - half.getY(0) * 2), Math.abs(size.z - half.getZ(0) * 2)) > 1e-3) return null;
  return withConstant(metreUv(new THREE.BoxGeometry(size.x, size.y, size.z).translate(middle.x, middle.y, middle.z), 1.7), "aHalf", [half.getX(0), half.getY(0), half.getZ(0)]);
}
/** Painted, but not a box: it only wears in patches. */
const lacquered = (geometry: THREE.BufferGeometry, metres = 1.7) => withConstant(metreUv(geometry, metres), "aHalf", [99, 99, 99]);

export interface ArchSize {
  /** From the middle to each side, and up. */
  half: number;
  height: number;
  radius: number;
  /** Where the round part starts. */
  spring: number;
  depth: number;
}
const ARCH_CORNER = 0.12;
function archGeometry({ half, height, radius, spring, depth }: ArchSize): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(-half, 0).lineTo(-half, height).lineTo(half, height).lineTo(half, 0).lineTo(radius, 0).lineTo(radius, spring);
  shape.absarc(0, spring, radius, 0, Math.PI, false);
  shape.lineTo(-radius, 0);
  // Its corners are cut out of the arch, all but a finger's width, or the wagon would have less room.
  return new THREE.ExtrudeGeometry(shape, { depth: depth - ARCH_CORNER * 2, bevelSize: ARCH_CORNER, bevelThickness: ARCH_CORNER, bevelOffset: 0.035 - ARCH_CORNER, bevelSegments: 3, curveSegments: 28 }).translate(0, 0, ARCH_CORNER - depth / 2);
}

interface Hole {
  /** The middle and the half-widths, in metres along the cloth. */
  u: number;
  v: number;
  across: number;
  along: number;
}
/** Cloth of this many metres each way, wherever `at` hangs it. A hole gets a hem, so it has an edge to look at. */
function cloth(at: (u: number, v: number) => THREE.Vector3, size: readonly [u: number, v: number], cells: readonly [u: number, v: number], uvAt: (u: number, v: number) => readonly [number, number], hole?: Hole): THREE.BufferGeometry {
  const [columns, rows] = cells;
  const positions: number[] = [];
  const uvs: number[] = [];
  const inside: boolean[] = [];
  for (let row = 0; row <= rows; row++) {
    for (let column = 0; column <= columns; column++) {
      let [u, v] = [(column / columns) * size[0], (row / rows) * size[1]];
      if (hole) {
        const [x, y] = [(u - hole.u) / hole.across, (v - hole.v) / hole.along];
        const reach = Math.hypot(x, y);
        inside.push(reach < 1);
        // What is just inside moves out to the rim, so the hole is round however coarse the cloth.
        if (reach < 1 && reach > 1e-3) [u, v] = [hole.u + (x / reach) * hole.across, hole.v + (y / reach) * hole.along];
      } else inside.push(false);
      positions.push(...at(u, v).toArray());
      uvs.push(...uvAt(u, v));
    }
  }
  const index: number[] = [];
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const corner = row * (columns + 1) + column;
      for (const triangle of [[corner, corner + columns + 1, corner + 1], [corner + 1, corner + columns + 1, corner + columns + 2]]) if (!triangle.every((point) => inside[point])) index.push(...triangle);
    }
  }
  const geometry = new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(positions, 3)).setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2)).setIndex(index);
  geometry.computeVertexNormals();
  if (!hole) return geometry;
  const rim = Array.from({ length: 30 }, (_, i) => at(hole.u + Math.cos((i / 30) * Math.PI * 2) * hole.across, hole.v + Math.sin((i / 30) * Math.PI * 2) * hole.along));
  return merged([geometry, metreUv(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(rim, true), 48, 0.055, 6, true).toNonIndexed(), 1.5)]);
}

/** Where a sheet has its hole: this far to the right, and this far into the hall. */
export const ROOF_HOLE = { x: 1.25, into: 8.67, across: 0.95, along: 0.8 };
/** A sheet lying over beams, one hall long. It starts and ends hanging, so the next one can go on. */
function drapedSheet(metres: number, sag: number, crumple: number, torn = false): THREE.BufferGeometry {
  const [width, length] = [9.2, HALL_LENGTH + 0.5];
  const at = (u: number, v: number) => {
    const [x, z] = [u - width / 2, 0.25 - v];
    const between = Math.min(...BEAMS.map((beam) => Math.abs(z + beam)), 2.17) / 2.17;
    const hang = sag * (1 - (1 - between) ** 2) * (1 - Math.min(1, (x / 5) ** 2) * 0.7);
    const wounded = torn ? 0.22 * Math.exp(-(((x - ROOF_HOLE.x) / 1.3) ** 2) - ((z + ROOF_HOLE.into) / 1.1) ** 2) : 0;
    return new THREE.Vector3(x, 0.16 - hang - wounded + crumple * (Math.sin(x * 2.3 + z) + 0.6 * Math.sin(z * 5 + x * 3)), z);
  };
  const hole = torn ? { u: ROOF_HOLE.x + width / 2, v: ROOF_HOLE.into + 0.25, across: ROOF_HOLE.across, along: ROOF_HOLE.along } : undefined;
  return cloth(at, [width, length], [34, 52], (u, v) => [u / metres, v / metres], hole);
}
/** How far into a hall its three beams lie. */
export const BEAMS = [2.17, 6.5, 10.83] as const;

/** The end of a blanket that didn't stay up. It hangs from the origin. */
function hangingCorner(): THREE.BufferGeometry {
  const geometry = new THREE.PlaneGeometry(2.2, 1.9, 24, 12).translate(0, -0.95, 0);
  const [position, uv] = [geometry.getAttribute("position"), geometry.getAttribute("uv")];
  for (let i = 0; i < position.count; i++) {
    const [x, down] = [position.getX(i), -position.getY(i)];
    const narrow = 1 - (down / 1.9) * 0.45;
    position.setXYZ(i, x * narrow, -down * (1 - Math.abs(x) * 0.24), (Math.sin(x * 5.5) * 0.13 + Math.sin(x * 11 + 1) * 0.04) * (0.3 + down * 0.6));
    uv.setXY(i, x / 3, down / 3);
  }
  geometry.computeVertexNormals();
  return geometry;
}
/** A curtain, gathered, 1.35 m wide and 1 m tall before it is stretched. */
function curtain(gathered: boolean): THREE.BufferGeometry {
  const geometry = new THREE.PlaneGeometry(1.35, 1, 40, 12).translate(0, 0.5, 0);
  const [position, uv] = [geometry.getAttribute("position"), geometry.getAttribute("uv")];
  for (let i = 0; i < position.count; i++) {
    const [x, y] = [position.getX(i), position.getY(i)];
    // Tied back a third of the way up.
    const waist = gathered ? 1 - 0.66 * Math.exp(-(((y - 0.34) / 0.2) ** 2)) : 1;
    position.setX(i, gathered ? (x + 0.67) * waist - 0.67 : x);
    position.setZ(i, (Math.sin(x * 23) * 0.075 + Math.sin(x * 9 + y * 2) * 0.04) * (0.6 + (1 - y) * 0.5));
    uv.setXY(i, x * 1.4, y * 2);
  }
  geometry.computeVertexNormals();
  if (!gathered) return geometry;
  // The band that it is tied back with, deeper than any fold, or the cloth would come through it in places. The cloth is stretched to four times its height, and this with it.
  return merged([geometry, painted(roundedBox(0.5, 0.034, 0.27, 0.016, 1, 2).translate(-0.44, 0.34, 0), "#8fd0bd")]);
}

/** One side of a cardboard box, 4.3 by 4.6 m, seen from inside: it faces -z. `cut` makes holes in it. */
const PANEL = { width: HALL_LENGTH / 3 - 0.03, height: 4.6 };
function panel(cut?: (shape: THREE.Shape) => void, seed = 1): THREE.BufferGeometry {
  const { width, height } = PANEL;
  const shape = new THREE.Shape([[-width / 2, 0], [width / 2, 0], [width / 2, height], [-width / 2, height]].map(([x, y]) => new THREE.Vector2(x, y)));
  cut?.(shape);
  const solid = new THREE.ExtrudeGeometry(shape, { depth: 0.09, bevelEnabled: false, curveSegments: 20 });
  const edges = solid.groups[1]!;
  solid.clearGroups();
  const [tint, edge] = [[0, 0, 0, 1], [...new THREE.Color("#b98a52").toArray(), 0]];
  const own = new Float32Array(solid.getAttribute("position").count * 4);
  for (let i = 0; i < own.length / 4; i++) own.set(i >= edges.start && i < edges.start + edges.count ? edge : tint, i * 4);
  solid.setAttribute("aOwn", new THREE.BufferAttribute(own, 4));
  // The modifier only knows about colours it has heard of.
  solid.setAttribute("color", new THREE.BufferAttribute(own.slice().filter((_, i) => i % 4 !== 3), 3));
  const flat = new Float32Array((own.length / 4) * 2);
  for (let i = 0; i < flat.length / 2; i++) flat[i * 2] = own[i * 4 + 3]!;
  solid.setAttribute("uv", new THREE.BufferAttribute(flat, 2));
  const geometry = bendable(solid, 0.8);
  const [position, colors, tints] = [geometry.getAttribute("position"), geometry.getAttribute("color"), geometry.getAttribute("uv")];
  const kept = new Float32Array(position.count * 4);
  for (let i = 0; i < position.count; i++) {
    kept.set([colors.getX(i), colors.getY(i), colors.getZ(i), tints.getX(i)], i * 4);
    const [x, y] = [position.getX(i), position.getY(i)];
    // It has been sat on.
    const dent = Math.sin(x * 1.3 + seed * 2.1) * Math.sin(y * 1.1 + seed) * 0.07 + Math.sin(x * 3.1 + y * 2.3 + seed) * 0.02;
    position.setZ(i, position.getZ(i) + dent * Math.min(1, (PANEL.width / 2 - Math.abs(x)) * 2));
  }
  geometry.deleteAttribute("color");
  geometry.setAttribute("aOwn", new THREE.BufferAttribute(kept, 4));
  geometry.computeVertexNormals();
  return metreUv(geometry, 3.25);
}
const holeOf = (points: (readonly [number, number])[]) => new THREE.Path(points.map(([x, y]) => new THREE.Vector2(x, y)));
const starHole = (shape: THREE.Shape) => shape.holes.push(ringOf(0, 2.75, (i) => (i % 2 ? 0.24 : 0.55), 10));
/** Four panes, cut with the kitchen scissors. */
const paneHoles = (shape: THREE.Shape) => shape.holes.push(...[-0.88, 0.06].flatMap((x) => [2.05, 2.72].map((y) => holeOf([[x, y], [x + 0.8, y + 0.03], [x + 0.78, y + 0.58], [x + 0.02, y + 0.56]]))));
const ringOf = (x: number, y: number, radius: (i: number) => number, count: number) => holeOf(Array.from({ length: count }, (_, i) => [x + Math.cos((i / count) * Math.PI * 2 + 1.57) * radius(i), y + Math.sin((i / count) * Math.PI * 2 + 1.57) * radius(i)]));

/** A ring of a knitted tunnel, an eighth of a hall long, a little fatter in the middle. */
export const KNIT = { half: 3.35, wall: 2.1, apex: 4.3, bands: 8 };
/** Where somebody dropped a stitch, on the left or in the roof. */
export const KNIT_HOLES = { wall: { y: 2.45, high: 0.75, along: 0.62 }, roof: { x: 0.9, across: 0.85, along: 0.62 } } as const;
function knitBand(dropped?: keyof typeof KNIT_HOLES): THREE.BufferGeometry {
  const { half, wall, apex, bands } = KNIT;
  const length = HALL_LENGTH / bands;
  // Both ends go a little way behind the bands next to it, wherever those bulge, so that no seam lets anybody look out.
  const under = 0.22;
  const arch = Math.PI * 0.5 * (half + apex - wall);
  const at = (s: number, v: number) => {
    const angle = Math.PI * (1 - (s - wall) / arch);
    const [x, y] = s < wall ? [-half, s] : s > wall + arch ? [half, wall * 2 + arch - s] : [Math.cos(angle) * half, wall + Math.sin(angle) * (apex - wall)];
    const past = Math.max(0, -v, v - length);
    const puff = 1 + 0.055 * Math.abs(Math.sin((v / length) * Math.PI)) + Math.min(0.014, past * 0.2) + 0.012 * Math.cos((s - wall - arch / 2) * 2.1);
    return new THREE.Vector3(x * puff, y * puff, -v);
  };
  const middle = length / 2 + under;
  const holes = {
    wall: { u: KNIT_HOLES.wall.y, v: middle, across: KNIT_HOLES.wall.high, along: KNIT_HOLES.wall.along },
    roof: { u: wall + arch / 2 + KNIT_HOLES.roof.x, v: middle, across: KNIT_HOLES.roof.across, along: KNIT_HOLES.roof.along },
  };
  return cloth((s, v) => at(s, v - under), [wall * 2 + arch, length + under * 2], dropped ? [84, 14] : [44, 8], (s, v) => [v / 2, s / 2], dropped && holes[dropped]);
}
/** Two rails of red wool, each of three strands, and felt sleepers under them. */
function yarnRails(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const steps = 78;
  for (const side of [-1, 1]) {
    for (const strand of [0, 1, 2]) {
      const points = Array.from({ length: steps + 1 }, (_, i) => {
        const angle = (i / steps) * Math.PI * 2 * 12 + strand * 2.094;
        return new THREE.Vector3(side * 0.45 + Math.cos(angle) * 0.034, 0.165 + Math.sin(angle) * 0.034, (-i / steps) * HALL_LENGTH);
      });
      parts.push(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points), 100, 0.038, 4));
    }
  }
  return merged(parts);
}
function feltSleepers(): THREE.BufferGeometry {
  return merged(Array.from({ length: 20 }, (_, i) => roundedBox(1.55, 0.11, 0.3, 0.05, 1).rotateY(Math.sin(i * 7) * 0.05).translate(Math.sin(i * 3) * 0.03, 0.07, -0.325 - i * 0.65)));
}

/** Wooden toy track: a plank with two grooves for the wheels, in pieces that lock together. */
export const TRACK = { width: 1.42, height: 0.2, piece: HALL_LENGTH / 4, groove: 0.075 };
function trackPiece(): THREE.BufferGeometry {
  const { width, height, piece, groove } = TRACK;
  const [half, wide, round] = [width / 2, 0.065, 0.035];
  const shape = new THREE.Shape().moveTo(-half, 0).lineTo(-half, height - round).quadraticCurveTo(-half, height, -half + round, height);
  for (const x of [-0.45, 0.45]) shape.lineTo(x - wide - 0.015, height).lineTo(x - wide, height - 0.02).lineTo(x - wide, height - groove).lineTo(x + wide, height - groove).lineTo(x + wide, height - 0.02).lineTo(x + wide + 0.015, height);
  shape.lineTo(half - round, height).quadraticCurveTo(half, height, half, height - round).lineTo(half, 0);
  const plank = metreUv(new THREE.ExtrudeGeometry(shape, { depth: piece - 0.05, steps: 4, bevelSize: 0.012, bevelThickness: 0.012, bevelSegments: 1, curveSegments: 3 }).translate(0, 0, 0.025), 2.2);
  // The round peg and the slot of the joint, which from above are dark lines.
  const ring = new THREE.TorusGeometry(0.13, 0.012, 4, 20, Math.PI * 1.7).rotateX(-Math.PI / 2).rotateY(Math.PI * 0.85).translate(0, height + 0.001, 0.26);
  const slot = [-1, 1].map((side) => new THREE.BoxGeometry(0.02, 0.01, 0.16).translate(side * 0.055, height + 0.001, 0.07));
  return merged([plank, ...[ring, ...slot].map((part) => painted(part.toNonIndexed(), "#6b431f"))]).translate(0, 0, -piece);
}

const cylinder = (top: number, bottom: number, height: number, sides = 14, x = 0, y = 0) => new THREE.CylinderGeometry(top, bottom, height, sides).translate(x, y, 0);
/** A sharpened pencil along x, chewed at the other end. */
function pencil(length: number, radius: number): THREE.BufferGeometry {
  const body = length * 0.86;
  const chewed = new THREE.CylinderGeometry(radius, radius, body, 6, Math.max(8, Math.round(body / 0.35))).toNonIndexed();
  const position = chewed.getAttribute("position");
  for (let i = 0; i < position.count; i++) {
    const fromEnd = position.getY(i) + body / 2;
    if (fromEnd > 1.3 || fromEnd < 0.05) continue;
    const bite = 1 - 0.13 * Math.max(0, Math.sin(position.getY(i) * 17 + position.getX(i) * 9));
    position.setX(i, position.getX(i) * bite);
    position.setZ(i, position.getZ(i) * bite);
  }
  chewed.computeVertexNormals();
  return merged([
    chewed,
    painted(cylinder(radius * 0.26, radius * 0.99, radius * 3, 8, 0, body / 2 + radius * 1.5), "#e2b684"),
    cylinder(0.008, radius * 0.27, radius * 0.9, 8, 0, body / 2 + radius * 3.45),
    painted(cylinder(radius * 1.03, radius * 1.03, radius * 1.4, 14, 0, -body / 2 - radius * 0.7), "#c9b27c"),
    painted(cylinder(radius * 0.86, radius * 0.96, radius * 1.4, 14, 0, -body / 2 - radius * 2.1), "#e58a8a"),
  ]).rotateZ(-Math.PI / 2);
}
/** A book lying down with its spine towards +z, one metre each way before it is stretched. */
function book(): THREE.BufferGeometry {
  const spine = new THREE.CylinderGeometry(0.5, 0.5, 1, 12, 1, false, -Math.PI / 2, Math.PI).rotateZ(Math.PI / 2).scale(1, 1, 0.1).translate(0, 0, 0.44);
  return merged([
    metreUv(new THREE.BoxGeometry(1, 0.09, 0.94).translate(0, 0.455, -0.03), 0.6),
    metreUv(new THREE.BoxGeometry(1, 0.09, 0.94).translate(0, -0.455, -0.03), 0.6),
    metreUv(spine, 0.6),
    painted(metreUv(new THREE.BoxGeometry(0.96, 0.84, 0.88).translate(0, 0, -0.02), 0.6), "#efe3c8"),
  ]);
}
/** How thick a shelf is. The tops of the shelves are where they are, whatever this says. */
export const SHELF_THICK = 0.1;
export const SHELF_DEEP = 0.52;
/** How far a board that has had enough hangs down, so many metres beside its middle. */
export const shelfSag = (along: number): number => 0.09 * (1 - (along / 0.75) ** 2);
export const RULER_THICK = 0.07;
/** Ticks and all, along x. */
function ruler(length: number): THREE.BufferGeometry {
  const parts = [bendable(roundedBox(length, RULER_THICK, 0.78, 0.02))];
  for (let i = 1; i < length * 5; i++) {
    const long = i % 5 === 0 ? 0.3 : 0.17;
    for (const y of [0.037, -0.037]) parts.push(painted(new THREE.BoxGeometry(0.018, 0.006, long).translate(i * 0.2 - length / 2, y, 0.37 - long / 2), "#5b3a1e"));
  }
  return merged(parts);
}
/** A lost sock, lying on its side, striped. */
function sock(): THREE.BufferGeometry {
  const path = new THREE.CatmullRomCurve3([[-0.1, 1.15], [-0.08, 0.7], [0, 0.28], [0.22, 0.07], [0.6, 0.06], [0.86, 0.12]].map(([x, y]) => new THREE.Vector3(x, y, 0)));
  const tube = new THREE.TubeGeometry(path, 26, 0.2, 10).toNonIndexed();
  const position = tube.getAttribute("position");
  const own = new Float32Array(position.count * 4);
  const [toe, stripe] = [new THREE.Color("#d9483b"), new THREE.Color("#f3e3c3")];
  for (let i = 0; i < position.count; i += 3) {
    const along = Math.floor(Math.floor(i / 60) / 2);
    const color = along > 10 || along === 5 ? toe : along % 2 ? stripe : null;
    for (let j = i; j < i + 3; j++) {
      own.set(color ? [color.r, color.g, color.b, 0] : [0, 0, 0, 1], j * 4);
      position.setZ(j, position.getZ(j) * 0.42);
    }
  }
  tube.setAttribute("aOwn", new THREE.BufferAttribute(own, 4));
  tube.rotateX(-Math.PI / 2).translate(-0.3, 0.09, 0.5);
  tube.computeVertexNormals();
  return tube;
}
/** Something round that isn't quite: dust, paper, biscuit. */
function lump(radius: number, detail: number, rough: number, seed: number): THREE.BufferGeometry {
  const geometry = new THREE.IcosahedronGeometry(radius, detail);
  const position = geometry.getAttribute("position");
  for (let i = 0; i < position.count; i++) {
    // The same point of two triangles has to move the same way.
    const key = [position.getX(i), position.getY(i), position.getZ(i)].map((value) => Math.round((value / radius) * 500)).join();
    const grow = 1 + (new Random(`${key}${seed}`).next() - 0.5) * rough;
    position.setXYZ(i, position.getX(i) * grow, position.getY(i) * grow, position.getZ(i) * grow);
  }
  return softened(geometry);
}
/** Lit as one round thing, where triangles of its own would make a stone of it. */
export function softened(geometry: THREE.BufferGeometry): THREE.BufferGeometry {
  const [position, normal] = [geometry.getAttribute("position"), geometry.getAttribute("normal")];
  const out = new THREE.Vector3();
  for (let i = 0; i < position.count; i++) normal.setXYZ(i, ...out.fromBufferAttribute(position, i).normalize().toArray());
  return geometry;
}
/** Chocolate money, in piles. */
function coins(count: number): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < count; i++) {
    const [x, z] = [Math.sin(i * 5.1) * 0.025, Math.cos(i * 3.7) * 0.025];
    parts.push(new THREE.CylinderGeometry(0.14, 0.14, 0.03, 22).translate(x, 0.02 + i * 0.04, z), new THREE.CylinderGeometry(0.11, 0.11, 0.038, 22).translate(x, 0.02 + i * 0.04, z));
  }
  return merged(parts);
}
function button(): THREE.BufferGeometry {
  const holes = [-1, 1].flatMap((x) => [-1, 1].map((z) => painted(new THREE.CylinderGeometry(0.035, 0.035, 0.012, 6).translate(x * 0.07, 0.062, z * 0.07), "#3a2a20")));
  return merged([new THREE.CylinderGeometry(0.27, 0.27, 0.05, 24).translate(0, 0.03, 0), new THREE.TorusGeometry(0.235, 0.035, 4, 24).rotateX(Math.PI / 2).translate(0, 0.05, 0), ...holes]);
}
function crayonStick(): THREE.BufferGeometry {
  return merged([cylinder(0.09, 0.09, 1), painted(cylinder(0.094, 0.094, 0.72), "#f3e3c3"), cylinder(0.097, 0.097, 0.03, 14, 0, 0.3), cylinder(0.097, 0.097, 0.03, 14, 0, -0.3), cylinder(0.03, 0.085, 0.16, 12, 0, 0.58)]).rotateZ(Math.PI / 2).translate(0, 0.09, 0);
}
function domino(): THREE.BufferGeometry {
  const dots = [[-0.07, 0.14], [0.07, 0.26], [0, 0.2], [-0.07, 0.42], [0.07, 0.54]] as const;
  return merged([roundedBox(0.3, 0.66, 0.1, 0.045).translate(0, 0.33, 0), ...[-1, 1].flatMap((side) => dots.map(([x, y]) => painted(new THREE.CylinderGeometry(0.03, 0.03, 0.006, 10).rotateX(Math.PI / 2).translate(x, y, side * 0.052), "#f3e3c3")))]);
}
/** A lampshade: half a ping-pong ball that somebody painted, on a cord from the ceiling. */
function lampshade(): THREE.BufferGeometry {
  const shade = new THREE.SphereGeometry(0.3, 26, 10, 0, Math.PI * 2, 0, Math.PI * 0.52);
  const inside = shade.clone().scale(0.96, 0.96, 0.96);
  const index = inside.index!;
  for (let i = 0; i < index.count; i += 3) [index.array[i], index.array[i + 1]] = [index.array[i + 1]!, index.array[i]!];
  inside.computeVertexNormals();
  return merged([shade.translate(0, 0.02, 0), painted(inside.translate(0, 0.02, 0), "#fff0d8"), painted(cylinder(0.012, 0.012, 1.1, 6, 0, 0.85), "#4a3a2c"), painted(cylinder(0.05, 0.075, 0.12, 12, 0, 0.36), "#c9a35c")]);
}
/** The wire of a string of lights a hall long, with a socket for each bulb. */
export const STRING = { x: FAIRY_LIGHTS.x, y: FAIRY_LIGHTS.y, bulbs: FAIRY_LIGHTS.perSide };
const bulbSag = (z: number) => 0.13 * Math.abs(Math.sin((z / HALL_LENGTH) * Math.PI * 6)) ** 0.7;
export const stringY = (z: number) => STRING.y + 0.06 - bulbSag(z);
function lightString(): THREE.BufferGeometry {
  const points = Array.from({ length: 53 }, (_, i) => -(i / 52) * HALL_LENGTH).map((z) => new THREE.Vector3(Math.sin(z * 2) * 0.02, stringY(z) - STRING.y, z));
  const sockets = Array.from({ length: STRING.bulbs }, (_, i) => -((i + 0.5) / STRING.bulbs) * HALL_LENGTH).map((z) => new THREE.CylinderGeometry(0.03, 0.03, 0.07, 6).translate(0, stringY(z) - STRING.y - 0.03, z));
  return merged([new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points), 60, 0.012, 4), ...sockets]);
}
const bulb = () => new THREE.LatheGeometry([[0, -1.7], [0.35, -1.45], [0.72, -0.9], [0.95, -0.2], [0.8, 0.4], [0.45, 0.8]].map(([x, y]) => new THREE.Vector2(x! * 0.072, y! * 0.072)), 12);

/** A square with its middle at the origin that faces +z. Peeled, its top right corner has come away. */
function sticker(peeled: boolean): THREE.BufferGeometry {
  const geometry = new THREE.PlaneGeometry(1, 1, 8, 8);
  if (!peeled) return geometry;
  const position = geometry.getAttribute("position");
  for (let i = 0; i < position.count; i++) {
    const past = Math.max(0, position.getX(i) + position.getY(i) - 0.35);
    // It rolls up along its diagonal.
    position.setXYZ(i, position.getX(i) - past * past * 0.55, position.getY(i) - past * past * 0.55, past * past * 0.75);
  }
  geometry.computeVertexNormals();
  return geometry;
}
/** A sheet of paper with a tunnel cut out of it, the simplest shapes there are for hills, waves, teeth and clouds. */
function paperSheet(kind: number): THREE.BufferGeometry {
  const waves = [(a: number) => Math.abs(Math.sin(a * 11)) * 0.3, (a: number) => Math.sin(a * 5) * 0.2, (a: number) => Math.asin(Math.sin(a * 26)) * 0.08, (a: number) => Math.abs(Math.sin(a * 7 + 1)) * 0.36];
  const shape = new THREE.Shape().moveTo(-6, -0.1).lineTo(-6, 5.6).lineTo(6, 5.6).lineTo(6, -0.1);
  for (let i = 0; i < 80; i++) {
    const angle = (i / 79) * Math.PI;
    const r = 2.75 - waves[kind]!(angle) * 0.8;
    const [x, y] = [Math.cos(angle) * r * 1.16, 0.95 + Math.sin(angle) * (r + 0.35)];
    if (i === 0) shape.lineTo(x, -0.1);
    shape.lineTo(x, y);
    if (i === 79) shape.lineTo(x, -0.1);
  }
  return metreUv(new THREE.ExtrudeGeometry(shape, { depth: 0.035, bevelEnabled: false }), 3);
}
function paperCloud(): THREE.BufferGeometry {
  const shape = new THREE.Shape().moveTo(-0.8, 0);
  for (const [x, r] of [[-0.5, 0.3], [0, 0.42], [0.5, 0.28]] as const) shape.absarc(x, 0.1, r, Math.PI, 0, true);
  shape.lineTo(0.8, 0);
  return merged([metreUv(new THREE.ExtrudeGeometry(shape, { depth: 0.03, bevelEnabled: false }), 2), painted(new THREE.CylinderGeometry(0.006, 0.006, 1.4, 4).translate(0, 1.1, 0.015), "#fff4e0")]);
}
/** A long strip of floor, one hall of it, that has been walked on. */
function floorStrip(width: number, metres: number, wrinkle: number, thick = 0): THREE.BufferGeometry {
  const geometry = new THREE.PlaneGeometry(width, HALL_LENGTH, 14, 26).rotateX(-Math.PI / 2).translate(0, 0, -HALL_LENGTH / 2);
  const [position, uv] = [geometry.getAttribute("position"), geometry.getAttribute("uv")];
  for (let i = 0; i < position.count; i++) {
    const [x, z] = [position.getX(i), position.getZ(i)];
    const edge = Math.abs(x) > width / 2 - 0.01;
    const wave = Math.sin((z / HALL_LENGTH) * Math.PI * 6 + x) * Math.sin((z / HALL_LENGTH) * Math.PI * 2 + x * 2.1);
    position.setY(i, edge ? -0.02 : thick + wrinkle * Math.max(0, wave));
    uv.setXY(i, x / metres, z / metres);
  }
  geometry.computeVertexNormals();
  return geometry;
}
/** Paper bunting along x, 6 m of it. */
function bunting(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const colors = ["#d9483b", "#f2bd3c", "#4a86c5", "#5fa364", "#ee9aa2"];
  const sag = (x: number) => -0.5 * (1 - (x / 3) ** 2);
  for (let i = 0; i < 12; i++) {
    const x = -2.75 + i * 0.5;
    const flag = new THREE.ShapeGeometry(new THREE.Shape().moveTo(0.2, 0).lineTo(-0.2, 0).lineTo(-0.07, -0.3).quadraticCurveTo(0, -0.46, 0.07, -0.3), 4);
    parts.push(painted(flag.rotateZ(Math.atan(x / 9)).translate(x, sag(x), 0), colors[i % colors.length]!));
  }
  const string = Array.from({ length: 13 }, (_, i) => new THREE.Vector3(-3 + i * 0.5, sag(-3 + i * 0.5), 0));
  parts.push(painted(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(string), 24, 0.012, 4), "#efe3c8"));
  return merged(parts);
}
/** Wool that has come loose, hanging from the ceiling. */
function looseYarn(): THREE.BufferGeometry {
  const points = Array.from({ length: 22 }, (_, i) => new THREE.Vector3(Math.sin(i * 0.9) * 0.05 * i * 0.3, -i * 0.075, Math.cos(i * 0.9) * 0.05 * i * 0.3));
  return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points), 60, 0.022, 5);
}
/** With tea in it, or not. */
function mug(): THREE.BufferGeometry {
  const profile = [[0, 0], [0.17, 0], [0.19, 0.03], [0.19, 0.4], [0.165, 0.4], [0.165, 0.06], [0, 0.05]].map(([x, y]) => new THREE.Vector2(x, y));
  return merged([new THREE.LatheGeometry(profile, 24), new THREE.TorusGeometry(0.11, 0.028, 8, 18, Math.PI).rotateZ(-Math.PI / 2).translate(0.18, 0.21, 0)]);
}
/** For winding up something that has been lost since. */
function tinKey(): THREE.BufferGeometry {
  return merged([cylinder(0.05, 0.05, 0.6, 12, 0, 0.3), ...[-1, 1].map((side) => new THREE.TorusGeometry(0.2, 0.05, 8, 24).translate(side * 0.22, 0.72, 0))]);
}

// ---- Toys that stand for a record ----
// About 0.4 m tall, with whatever they look at along +z.

/** Metres. Nobody sees the corners of a part that is smaller, and a coin with twenty round crumbs had eight thousand triangles. */
const CRUMB = 0.06;
const ball = (radius: number, x: number, y: number, z: number, [wide, tall, deep]: readonly [number, number, number] = [1, 1, 1]) => new THREE.SphereGeometry(radius, ...(radius < CRUMB ? [9, 6] : [16, 11])).scale(wide, tall, deep).translate(x, y, z);
const HAND_INK = "#2a1a1c";
const stitched = (parts: THREE.BufferGeometry[]) => metreUv(merged(parts), 0.8);
const softBox = (width: number, height: number, depth: number, x: number, y: number, z: number, bevel = Math.min(width, height, depth) * 0.3) => roundedBox(width, height, depth, bevel, 1, Math.min(width, height, depth) < CRUMB ? 1 : 2).translate(x, y, z);
const disc = (radius: number, thick: number, x: number, y: number, z: number) => new THREE.CylinderGeometry(radius, radius * 1.06, thick, 22).rotateX(Math.PI / 2).translate(x, y, z);

const till = () => stitched([
  painted(softBox(0.46, 0.24, 0.36, 0, 0.13, 0, 0.07), "#f7cf5a"), painted(softBox(0.38, 0.05, 0.03, 0, 0.07, 0.175), "#f3e3c3"), painted(ball(0.022, 0, 0.07, 0.2), "#ee7f6d"),
  painted(softBox(0.34, 0.2, 0.15, 0, 0.32, -0.07, 0.06), "#f3e3c3"), painted(softBox(0.27, 0.12, 0.02, 0, 0.33, 0.008), "#3f6f62"), ...[-0.075, 0, 0.075].map((x) => painted(softBox(0.04, 0.065, 0.012, x, 0.33, 0.02), "#fff6e4")), painted(disc(0.055, 0.05, 0, 0.17, 0.185), "#ee7f6d"), painted(ball(0.05, 0.27, 0.25, -0.02), "#7fc4ae"),
]);
const laptop = () => stitched([
  painted(softBox(0.46, 0.08, 0.32, 0, 0.04, 0.03, 0.036), "#8fd0bd"), painted(softBox(0.36, 0.03, 0.2, 0, 0.078, 0.05), "#f3e3c3"),
  ...[painted(softBox(0.46, 0.34, 0.08, 0, 0.17, 0, 0.036), "#a9dccb"), painted(softBox(0.38, 0.25, 0.03, 0, 0.175, 0.034), "#fff3da"), ...[0.235, 0.185, 0.135].map((y, i) => painted(softBox(0.26 - i * 0.07, 0.022, 0.012, i * -0.035, y, 0.052), "#7fa99c"))].map((part) => part.rotateX(-0.28).translate(0, 0.06, -0.12)),
]);
/** The yellow sign for a floor that is wet. */
const wetFloorSign = () => stitched([
  ...[painted(softBox(0.36, 0.5, 0.06, 0, 0.26, 0, 0.028), "#f7cf4a"), painted(softBox(0.055, 0.2, 0.02, 0, 0.32, 0.032), "#dd5f4c"), painted(ball(0.034, 0, 0.16, 0.034, [1, 1, 0.5]), "#dd5f4c")].map((part) => part.rotateX(-0.2).translate(0, 0, 0.09)),
  painted(softBox(0.36, 0.5, 0.06, 0, 0.26, 0, 0.028).rotateX(0.2).translate(0, 0, -0.09), "#efb93c"),
]);
/** Its cloth is the colour of the instance. */
const trunk = () => stitched([
  softBox(0.5, 0.34, 0.24, 0, 0.2, 0, 0.085), painted(softBox(0.52, 0.045, 0.255, 0, 0.23, 0, 0.02), "#f3e3c3"),
  ...[-1, 1].flatMap((side) => [painted(softBox(0.06, 0.355, 0.26, side * 0.15, 0.2, 0, 0.025), "#c98d5c"), painted(ball(0.045, side * 0.17, 0.03, 0), "#c98d5c")]),
  painted(disc(0.055, 0.04, 0, 0.23, 0.135), "#f7cf5a"), painted(new THREE.TorusGeometry(0.07, 0.022, 7, 16, Math.PI).translate(0, 0.365, 0), "#c98d5c"),
]);
/** Its foil is the colour of the instance. Somebody couldn't wait. */
const chocolateCoin = () => stitched([
  disc(0.21, 0.075, 0, 0.27, 0), ...Array.from({ length: 20 }, (_, i) => i / 20 * Math.PI * 2).filter((turn) => turn < 0.45 || turn > 1.35).map((turn) => ball(0.026, Math.cos(turn) * 0.207, 0.27 + Math.sin(turn) * 0.207, 0, [1, 1, 1.5])),
  painted(disc(0.17, 0.092, 0, 0.27, 0), "#f7cf5a"), painted(ball(0.088, 0.13, 0.445, 0, [1, 0.9, 0.62]), "#6b3d28"), painted(ball(0.05, 0.055, 0.45, 0, [1, 0.8, 1.05]), "#7d4a32"),
  ...Array.from({ length: 5 }, (_, i) => painted(softBox(0.034, 0.1, 0.02, 0, 0.045, 0.05).rotateZ((i / 5) * Math.PI * 2).translate(-0.01, 0.255, 0), "#fff3da")),
  painted(softBox(0.3, 0.075, 0.17, 0, 0.035, 0, 0.025), "#c98d5c"),
]);
const alarmClock = () => stitched([
  painted(disc(0.19, 0.15, 0, 0.22, 0), "#7fb8dc"), painted(new THREE.TorusGeometry(0.18, 0.035, 8, 26).translate(0, 0.22, 0.06), "#7fb8dc"), painted(disc(0.16, 0.02, 0, 0.22, 0.078), "#fff3da"),
  painted(softBox(0.022, 0.1, 0.015, 0, 0.262, 0.09), "#dd5f4c"), painted(softBox(0.075, 0.022, 0.015, 0.03, 0.22, 0.09), "#dd5f4c"), painted(ball(0.018, 0, 0.22, 0.095), HAND_INK),
  ...[[0, 0.125], [0, -0.125], [0.125, 0], [-0.125, 0]].map(([x, y]) => painted(ball(0.012, x!, 0.22 + y!, 0.088), HAND_INK)),
  ...[-1, 1].flatMap((side) => [painted(ball(0.075, side * 0.12, 0.415, 0, [1, 0.75, 1]).rotateZ(side * -0.12), "#f7cf5a"), painted(ball(0.045, side * 0.11, 0.03, 0.02), "#c98d5c")]),
]);
/** Four fat rolls round a picture, 0.42 m by 0.52 with its middle 0.38 m up. */
const pictureFrame = () => stitched([
  ...[-1, 1].flatMap((side) => [new THREE.CapsuleGeometry(0.055, 0.52, 4, 10).translate(side * 0.235, 0.383, 0), new THREE.CapsuleGeometry(0.055, 0.42, 4, 10).rotateZ(Math.PI / 2).translate(0, 0.383 + side * 0.285, 0)]).map((roll) => painted(roll, "#f7cf5a")),
  ...[-1, 1].flatMap((x) => [-1, 1].map((y) => painted(ball(0.075, x * 0.235, 0.383 + y * 0.285, 0), "#f0b84a"))),
]);

// ---- Toys that only stand about on a shelf ----
// About 0.3 m tall. What isn't painted has the colour of the one that stands there.

const upright = (radius: number, height: number, x: number, y: number, z: number, top = radius) => new THREE.CylinderGeometry(top, radius, height, 18).translate(x, y, z);
const hoop = (radius: number, thick: number, x: number, y: number, z: number) => new THREE.TorusGeometry(radius, thick, 8, 22).translate(x, y, z);
const lying = (radius: number, thick: number, y: number) => new THREE.TorusGeometry(radius, thick, 9, 22).rotateX(Math.PI / 2).translate(0, y, 0);
const evenly = (count: number, make: (turn: number, i: number) => THREE.BufferGeometry) => Array.from({ length: count }, (_, i) => make((i / count) * Math.PI * 2, i));

const spinningTop = () => stitched([
  upright(0.15, 0.09, 0, 0.17, 0, 0.17), painted(upright(0.02, 0.13, 0, 0.065, 0, 0.15), "#f7cf5a"), painted(upright(0.17, 0.05, 0, 0.235, 0, 0.05), "#fff3da"), painted(upright(0.02, 0.1, 0, 0.3, 0), "#c98d5c"), painted(ball(0.035, 0, 0.36, 0), "#dd5f4c"),
]);
const stackingRings = () => stitched([
  painted(upright(0.17, 0.04, 0, 0.02, 0), "#c98d5c"), painted(upright(0.03, 0.34, 0, 0.19, 0), "#f3e3c3"), lying(0.11, 0.045, 0.085), painted(lying(0.09, 0.042, 0.165), "#f7cf5a"), painted(lying(0.07, 0.038, 0.24), "#7fb8dc"), painted(ball(0.055, 0, 0.33, 0), "#dd5f4c"),
]);
const toyCar = () => stitched([
  softBox(0.4, 0.11, 0.2, 0, 0.12, 0, 0.04), painted(softBox(0.2, 0.11, 0.17, -0.02, 0.215, 0, 0.04), "#cfe6f2"), painted(softBox(0.21, 0.025, 0.18, -0.02, 0.275, 0), "#fff3da"),
  ...[-0.12, 0.12].flatMap((x) => [-0.1, 0.1].flatMap((z) => [painted(disc(0.055, 0.04, x, 0.055, z), HAND_INK), painted(disc(0.025, 0.05, x, 0.055, z), "#f7cf5a")])), painted(ball(0.022, 0.2, 0.13, 0.06), "#fff6c8"), painted(ball(0.022, 0.2, 0.13, -0.06), "#fff6c8"),
]);
const abacus = () => stitched([
  ...[-1, 1].map((side) => painted(softBox(0.03, 0.36, 0.05, side * 0.19, 0.18, 0), "#c98d5c")), ...[0.02, 0.35].map((y) => painted(softBox(0.41, 0.03, 0.05, 0, y, 0), "#c98d5c")),
  ...[0.1, 0.18, 0.26].flatMap((y, row) => [painted(new THREE.CylinderGeometry(0.006, 0.006, 0.38, 6).rotateZ(Math.PI / 2).translate(0, y, 0), HAND_INK), ...[-0.14, -0.08, 0.02 + row * 0.03, 0.14].map((x) => painted(ball(0.029, x, y, 0, [0.8, 1.2, 1.2]), ["#dd5f4c", "#f7cf5a", "#7fb8dc"][row]!))]),
]);
/** A die of the kind that decides things. */
const dice = () => stitched([
  roundedBox(0.2, 0.2, 0.2, 0.035, 1, 3).translate(0, 0.1, 0),
  ...[[-0.05, 0.05], [0.05, 0.15], [0, 0.1]].map(([x, y]) => painted(disc(0.018, 0.008, x!, y!, 0.1), "#fff6e4")), ...[[-0.05, -0.05], [0.05, 0.05], [-0.05, 0.05], [0.05, -0.05]].map(([x, z]) => painted(upright(0.018, 0.008, x!, 0.2, z!), "#fff6e4")), ...[[0.05, -0.05], [0.15, 0.05]].map(([y, z]) => painted(new THREE.CylinderGeometry(0.018, 0.018, 0.008, 12).rotateZ(Math.PI / 2).translate(0.1, y!, z!), "#fff6e4")),
]);
const gavel = () => stitched([
  painted(upright(0.14, 0.045, 0, 0.022, 0), "#8a5a3a"), painted(new THREE.CylinderGeometry(0.018, 0.024, 0.36, 10).rotateZ(Math.PI / 2 - 0.35).translate(0.12, 0.17, 0), "#c98d5c"), disc(0.07, 0.2, -0.04, 0.12, 0), ...[-0.07, 0.07].map((z) => painted(disc(0.077, 0.03, -0.04, 0.12, z), "#f7cf5a")),
]);
const pocketWatch = () => stitched([
  disc(0.14, 0.05, 0, 0.16, 0), painted(disc(0.115, 0.055, 0, 0.16, 0.003), "#fff6e4"), painted(softBox(0.014, 0.08, 0.01, 0, 0.19, 0.034), HAND_INK), painted(softBox(0.06, 0.014, 0.01, 0.025, 0.16, 0.034), HAND_INK), painted(hoop(0.04, 0.012, 0, 0.345, 0), "#f0b84a"), painted(upright(0.022, 0.04, 0, 0.31, 0), "#f0b84a"), painted(softBox(0.16, 0.03, 0.12, 0, 0.015, 0), "#8a5a3a"),
]);
const yoyo = () => stitched([disc(0.12, 0.05, 0, 0.125, 0.04), disc(0.12, 0.05, 0, 0.125, -0.04), painted(disc(0.03, 0.14, 0, 0.125, 0), "#f7cf5a"), painted(new THREE.TorusGeometry(0.09, 0.008, 5, 26).rotateX(Math.PI / 2).translate(0.13, 0.012, 0.09), "#fff6e4")]);
const xylophone = () => stitched([
  ...[-1, 1].map((side) => painted(softBox(0.42, 0.04, 0.03, 0, 0.03, side * 0.07).rotateY(side * 0.09), "#c98d5c")), ...["#dd5f4c", "#f0a04b", "#f7cf5a", "#7fc4ae", "#7fb8dc", "#a68be0"].map((color, i) => painted(softBox(0.052, 0.022, 0.3 - i * 0.026, -0.165 + i * 0.066, 0.062, 0), color)), new THREE.CylinderGeometry(0.01, 0.01, 0.3, 8).rotateZ(1.3).translate(0, 0.1, 0.06), ball(0.032, 0.14, 0.14, 0.06),
]);
const bowlOfMilk = () => stitched([upright(0.09, 0.1, 0, 0.05, 0, 0.16), painted(upright(0.14, 0.012, 0, 0.097, 0), "#fffdf6"), painted(softBox(0.13, 0.05, 0.01, 0, 0.05, 0.128), "#fff3da")]);
const jamJar = () => stitched([upright(0.1, 0.19, 0, 0.1, 0), painted(upright(0.108, 0.045, 0, 0.215, 0), "#fff3da"), painted(upright(0.112, 0.02, 0, 0.2, 0), "#dd5f4c"), painted(softBox(0.12, 0.08, 0.012, 0, 0.1, 0.1), "#fff6e4"), painted(softBox(0.08, 0.012, 0.014, 0, 0.115, 0.104), HAND_INK), painted(softBox(0.05, 0.012, 0.014, 0, 0.088, 0.104), HAND_INK)]);
const whisk = () => stitched([painted(upright(0.09, 0.03, 0, 0.015, 0), "#c98d5c"), upright(0.022, 0.16, 0, 0.1, 0), ...evenly(4, (turn) => painted(new THREE.TorusGeometry(0.065, 0.007, 5, 20).scale(1, 1.5, 1).rotateY(turn / 2).translate(0, 0.27, 0), "#d8dfe8"))]);
const scales = () => stitched([
  painted(upright(0.1, 0.035, 0, 0.018, 0), "#8a5a3a"), painted(upright(0.016, 0.32, 0, 0.18, 0), "#f0b84a"), painted(new THREE.CylinderGeometry(0.012, 0.012, 0.36, 8).rotateZ(Math.PI / 2 - 0.2).translate(0, 0.33, 0), "#f0b84a"), painted(ball(0.028, 0, 0.35, 0), "#f0b84a"),
  ...[-1, 1].flatMap((side) => [upright(0.045, 0.03, side * 0.175, 0.15 + side * 0.035, 0, 0.085), ...[-0.06, 0.06].map((x) => painted(new THREE.CylinderGeometry(0.004, 0.004, 0.145, 4).rotateZ(x * 6).translate(side * 0.175 + x / 2, 0.235 + side * 0.035, 0), HAND_INK))]),
]);
const paintPot = () => stitched([painted(upright(0.1, 0.17, 0, 0.085, 0), "#e8e2d4"), upright(0.092, 0.02, 0, 0.172, 0), softBox(0.05, 0.09, 0.012, 0.03, 0.12, 0.1), painted(new THREE.CylinderGeometry(0.014, 0.012, 0.26, 8).rotateZ(-0.35).translate(0.03, 0.27, 0), "#c98d5c"), painted(new THREE.CylinderGeometry(0.024, 0.02, 0.05, 8).rotateZ(-0.35).translate(-0.02, 0.18, 0), "#d8dfe8")]);
const trumpet = () => stitched([
  new THREE.CylinderGeometry(0.018, 0.018, 0.34, 10).rotateZ(Math.PI / 2).translate(-0.05, 0.2, 0), new THREE.CylinderGeometry(0.1, 0.02, 0.14, 18).rotateZ(-Math.PI / 2).translate(0.17, 0.2, 0), painted(ball(0.03, -0.23, 0.2, 0), "#fff3da"), hoop(0.05, 0.014, -0.02, 0.14, 0), ...[-0.06, 0, 0.06].map((x) => painted(upright(0.013, 0.08, x - 0.03, 0.25, 0), "#fff3da")), painted(softBox(0.2, 0.09, 0.1, 0, 0.045, 0), "#8a5a3a"),
]);
const toyBoat = () => stitched([
  softBox(0.38, 0.1, 0.16, 0, 0.07, 0, 0.045), painted(softBox(0.34, 0.02, 0.13, 0, 0.125, 0), "#e9c48e"), painted(upright(0.01, 0.34, 0.02, 0.3, 0), "#8a5a3a"),
  painted(new THREE.ExtrudeGeometry(new THREE.Shape().moveTo(0, 0).lineTo(0.15, 0.01).quadraticCurveTo(0.09, 0.14, 0, 0.27).closePath(), { depth: 0.012, bevelEnabled: false }).translate(0.035, 0.17, 0), "#fff6e4"), painted(new THREE.ExtrudeGeometry(new THREE.Shape().moveTo(0, 0).lineTo(-0.11, 0.01).quadraticCurveTo(-0.07, 0.1, 0, 0.2).closePath(), { depth: 0.012, bevelEnabled: false }).translate(0.005, 0.17, 0), "#f5b0b8"),
]);
const fan = () => stitched([
  painted(upright(0.1, 0.035, 0, 0.018, 0), "#5a6484"), painted(upright(0.02, 0.1, 0, 0.08, 0), "#5a6484"), hoop(0.14, 0.014, 0, 0.27, 0.02), hoop(0.14, 0.014, 0, 0.27, -0.02), painted(ball(0.035, 0, 0.27, 0), "#f7cf5a"),
  ...evenly(4, (turn) => painted(softBox(0.055, 0.1, 0.012, 0, 0.07, 0).rotateZ(turn + 0.3).translate(0, 0.27, 0), "#fff6e4")),
]);
const snowGlobe = () => stitched([
  upright(0.13, 0.06, 0, 0.03, 0, 0.11), painted(ball(0.13, 0, 0.16, 0), "#dbeaf8"), painted(new THREE.ConeGeometry(0.05, 0.11, 12).translate(0, 0.16, 0.105), "#4f9a72"), painted(softBox(0.14, 0.03, 0.02, 0, 0.095, 0.11), "#ffffff"), ...evenly(6, (turn, i) => painted(ball(0.01, Math.cos(turn) * 0.09, 0.2 + (i % 3) * 0.03, 0.09 - Math.abs(Math.sin(turn)) * 0.02), "#ffffff")),
]);
const umbrellaStand = () => stitched([upright(0.08, 0.2, 0, 0.1, 0, 0.1), painted(upright(0.09, 0.012, 0, 0.2, 0), HAND_INK), painted(new THREE.ConeGeometry(0.05, 0.24, 9).rotateX(Math.PI).rotateZ(0.2).translate(0.02, 0.26, 0), "#7fb8dc"), painted(new THREE.CylinderGeometry(0.01, 0.01, 0.12, 6).rotateZ(0.2).translate(-0.02, 0.42, 0), "#8a5a3a")]);
const stamp = () => stitched([softBox(0.2, 0.05, 0.12, 0, 0.045, 0), painted(softBox(0.19, 0.02, 0.11, 0, 0.01, 0), HAND_INK), painted(upright(0.025, 0.13, 0, 0.13, 0, 0.018), "#c98d5c"), painted(ball(0.045, 0, 0.21, 0), "#c98d5c")]);
const toyTelephone = () => stitched([
  softBox(0.26, 0.13, 0.2, 0, 0.065, 0, 0.05), painted(new THREE.CylinderGeometry(0.075, 0.075, 0.02, 18).rotateX(Math.PI / 2 - 0.5).translate(0, 0.1, 0.09), "#fff6e4"), ...evenly(8, (turn) => painted(ball(0.012, Math.cos(turn) * 0.052, 0.107 + Math.sin(turn) * 0.045, 0.1 - Math.sin(turn) * 0.024), HAND_INK)),
  painted(new THREE.CylinderGeometry(0.022, 0.022, 0.24, 10).rotateZ(Math.PI / 2).translate(0, 0.19, -0.02), "#dd5f4c"), ...[-1, 1].map((side) => painted(ball(0.045, side * 0.13, 0.17, -0.02, [1, 0.9, 1]), "#dd5f4c")),
]);
const rocket = () => stitched([
  upright(0.075, 0.2, 0, 0.17, 0), painted(new THREE.ConeGeometry(0.075, 0.13, 18).translate(0, 0.335, 0), "#dd5f4c"), painted(disc(0.035, 0.02, 0, 0.2, 0.07), "#cfe6f2"), painted(hoop(0.036, 0.009, 0, 0.2, 0.08), "#f7cf5a"), painted(upright(0.05, 0.05, 0, 0.05, 0, 0.065), "#5a6484"), ...evenly(3, (turn) => painted(softBox(0.07, 0.12, 0.02, 0.095, 0.07, 0).rotateY(turn + 0.5), "#dd5f4c")),
]);
const teapot = () => stitched([ball(0.13, 0, 0.13, 0, [1.05, 0.9, 1.05]), painted(upright(0.075, 0.02, 0, 0.245, 0), "#fff3da"), painted(ball(0.025, 0, 0.275, 0), "#dd5f4c"), new THREE.CylinderGeometry(0.018, 0.035, 0.15, 10).rotateZ(-0.8).translate(0.17, 0.17, 0), hoop(0.06, 0.016, -0.155, 0.14, 0), painted(lying(0.135, 0.01, 0.13), "#fff3da")]);
const padlock = () => stitched([softBox(0.22, 0.18, 0.09, 0, 0.09, 0, 0.035), painted(new THREE.TorusGeometry(0.07, 0.02, 8, 18, Math.PI).translate(0, 0.21, 0), "#c4ccd8"), ...[-0.07, 0.07].map((x) => painted(upright(0.02, 0.05, x, 0.19, 0), "#c4ccd8")), painted(disc(0.024, 0.01, 0, 0.105, 0.046), HAND_INK), painted(softBox(0.016, 0.05, 0.01, 0, 0.075, 0.046), HAND_INK)]);
const torch = () => stitched([disc(0.045, 0.24, 0, 0.09, -0.04), new THREE.CylinderGeometry(0.09, 0.05, 0.09, 18).rotateX(Math.PI / 2).translate(0, 0.09, 0.12), painted(disc(0.08, 0.012, 0, 0.09, 0.166), "#fff6c8"), painted(softBox(0.03, 0.02, 0.06, 0, 0.142, -0.02), "#dd5f4c")]);

// ---- What there is ----

interface PartKind {
  shape: () => THREE.BufferGeometry;
  material: MaterialId;
  /** Throws a shadow: in the lamp and the sun, or only in the lamp. */
  shadow?: boolean | "lamp";
}
const shaded = (material: MaterialId, shape: () => THREE.BufferGeometry): PartKind => ({ shape, material, shadow: true });
/** Walls, roofs and what goes across the line. The light of the sun has the shape of the hole that it came through already, and their edges would only make crumbs of it. */
const shell = (material: MaterialId, shape: () => THREE.BufferGeometry): PartKind => ({ shape, material, shadow: "lamp" });
const flat = (material: MaterialId, shape: () => THREE.BufferGeometry): PartKind => ({ shape, material });
export const ARCH: ArchSize = { half: 3.1, height: 3.28, radius: 2.42, spring: 0.66, depth: 0.6 };
const BLOCK_CORNER = 0.09;
const PARTS = {
  // Blocks. The numbers are in units of 0.65 m
  cube: shell("paint", () => block(0.64, 0.64, 0.64, BLOCK_CORNER)),
  brick: shell("paint", () => block(0.64, 0.64, 1.29, BLOCK_CORNER)),
  looseCube: shaded("paint", () => block(0.62, 0.62, 0.62, BLOCK_CORNER, 2)),
  slab: shaded("paint", () => block(1.29, 0.31, 0.64, 0.07)),
  digit: shaded("paint", () => block(0.44, 0.44, 0.44, 0.065)),
  arch: shell("paint", () => lacquered(archGeometry(ARCH), 1.9)),
  column: shaded("paint", () => lacquered(merged([cylinder(0.3, 0.3, 2.3, 22, 0, 1.4), roundedBox(0.8, 0.25, 0.8, 0.08, 1, 2).translate(0, 0.125, 0), roundedBox(0.8, 0.22, 0.8, 0.08, 1, 2).translate(0, 2.66, 0)]))),
  pediment: shell("paint", () => lacquered(new THREE.ExtrudeGeometry(new THREE.Shape().moveTo(-2.9, 0).lineTo(2.9, 0).quadraticCurveTo(3.3, 0, 2.9, 0.12).lineTo(0.35, 0.68).quadraticCurveTo(0, 0.76, -0.35, 0.68).lineTo(-2.9, 0.12).quadraticCurveTo(-3.3, 0, -2.9, 0), { depth: 0.4, bevelSize: 0.08, bevelThickness: 0.08, bevelOffset: -0.05, bevelSegments: 2, curveSegments: 6 }).translate(0, 0, -0.2))),
  lintel: shell("paint", () => block(6.6, 0.42, 0.62)),
  dowel: shaded("paint", () => lacquered(cylinder(0.095, 0.095, 1, 14, 0, 0.5))),
  box: shaded("paint", () => block(0.24, 0.26, 0.24, 0.036).translate(0, 0.13, 0)),
  /** The dark behind a wall. It keeps the daylight out wherever there isn't a hole. */
  board: shell("matt", () => new THREE.BoxGeometry(0.04, 1, 1, 1, 1, 4)),
  // Wood
  track: flat("wood", trackPiece),
  shelf: shaded("wood", () => roundedBox(1.5, SHELF_THICK, SHELF_DEEP, 0.04)),
  saggingShelf: shaded("wood", () => {
    const board = bendable(roundedBox(1.5, SHELF_THICK, SHELF_DEEP, 0.04), 0.3);
    const position = board.getAttribute("position");
    for (let i = 0; i < position.count; i++) position.setY(i, position.getY(i) - shelfSag(position.getX(i)));
    board.computeVertexNormals();
    return board;
  }),
  plank: shaded("wood", () => bendable(roundedBox(0.42, 0.06, 2.6, 0.02))),
  lollyStick: shaded("wood", () => roundedBox(0.2, 2.5, 0.05, 0.024).translate(0, 1.25, 0)),
  ruler: shaded("gloss", () => ruler(6.8)),
  // Cardboard
  panel: shell("card", () => panel(undefined, 1)),
  panelStar: shell("card", () => panel(starHole, 2)),
  panelHoles: shell("card", () => panel((shape) => shape.holes.push(ringOf(-0.9, 2.8, () => 0.24, 20), ringOf(0.7, 2.95, () => 0.3, 20)), 3)),
  panelDoor: shell("card", () => panel((shape) => shape.holes.push(holeOf([[-0.95, 0.02], [0.95, 0.04], [0.92, 2.3], [-0.9, 2.42]])), 4)),
  panelTorn: shell("card", () => panel((shape) => shape.holes.push(holeOf([[0.5, 3.95], [0.35, 3.2], [0.75, 2.9], [0.7, 2.4], [1.2, 2.7], [1.35, 2.25], [1.75, 2.75], [2.1, 3.9]])), 5)),
  panelWindow: shell("card", () => panel(paneHoles, 6)),
  lid: shell("card", () => bendable(roundedBox(7, 0.09, PANEL.width, 0.01, 3.25))),
  flap: shell("card", () => metreUv(bendable(new THREE.BoxGeometry(1.9, 0.07, PANEL.width - 0.2).translate(-0.95, 0, 0)), 3.25)),
  doorFlap: shell("card", () => metreUv(new THREE.BoxGeometry(1.82, 2.25, 0.07, 4, 4, 1).translate(0.91, 1.15, 0), 3.25)),
  parcel: shaded("card", () => roundedBox(0.32, 0.27, 0.32, 0.03, 1.4).translate(0, 0.135, 0)),
  bigParcel: shaded("card", () => roundedBox(0.85, 0.7, 0.75, 0.06, 2).translate(0, 0.35, 0)),
  // Cloth
  quilt: shell("quilt", () => drapedSheet(6.5, 0.5, 0.05)),
  tornQuilt: shell("quilt", () => drapedSheet(6.5, 0.5, 0.05, true)),
  mintBlanket: shell("mint", () => drapedSheet(3.4, 0.55, 0.04)),
  tornMintBlanket: shell("mint", () => drapedSheet(3.4, 0.55, 0.04, true)),
  tartanBlanket: shell("tartan", () => drapedSheet(3.6, 0.55, 0.05)),
  tornTartanBlanket: shell("tartan", () => drapedSheet(3.6, 0.55, 0.05, true)),
  denimSheet: shell("denim", () => drapedSheet(3, 0.4, 0.05)),
  tornDenimSheet: shell("denim", () => drapedSheet(3, 0.4, 0.05, true)),
  awning: shell("gingham", () => drapedSheet(2.4, 0.6, 0.03)),
  tornAwning: shell("gingham", () => drapedSheet(2.4, 0.6, 0.03, true)),
  plainSheet: shell("cloth", () => drapedSheet(2.6, 0.55, 0.06)),
  tornPlainSheet: shell("cloth", () => drapedSheet(2.6, 0.55, 0.06, true)),
  quiltCorner: flat("quilt", hangingCorner),
  mintCorner: flat("mint", hangingCorner),
  ginghamCorner: flat("gingham", hangingCorner),
  clothCorner: flat("cloth", hangingCorner),
  curtain: shell("velvet", () => curtain(false)),
  tiedCurtain: shell("velvet", () => curtain(true)),
  knitBand: shell("knit", () => knitBand()),
  knitBandWallHole: shell("knit", () => knitBand("wall")),
  knitBandRoofHole: shell("knit", () => knitBand("roof")),
  plushArch: shell("plush", () => merged([metreUv(new THREE.TorusGeometry(2.95, 0.3, 12, 36, Math.PI).toNonIndexed(), 1.4).translate(0, 0.75, 0), ...[-1, 1].map((side) => metreUv(cylinder(0.3, 0.34, 0.85, 14, side * 2.95, 0.37), 1.4))])),
  yarnRails: flat("knit", yarnRails),
  sleepers: flat("felt", feltSleepers),
  woolBall: shaded("knit", () => metreUv(new THREE.SphereGeometry(0.16, 14, 9), 0.9).translate(0, 0.155, 0)),
  looseYarn: flat("knit", looseYarn),
  feltPatch: flat("felt", () => roundedBox(0.8, 0.8, 0.04, 0.02, 1)),
  sock: shaded("felt", sock),
  pole: flat("gloss", () => new THREE.CylinderGeometry(0.055, 0.055, HALL_LENGTH, 10, 13).rotateX(Math.PI / 2).translate(0, 0, -HALL_LENGTH / 2)),
  // Paper
  // Whole sheets across the line, with an opening for it.
  paper0: shell("paper", () => paperSheet(0)),
  paper1: shell("paper", () => paperSheet(1)),
  paper2: shell("paper", () => paperSheet(2)),
  paper3: shell("paper", () => paperSheet(3)),
  paperPanel: shell("paper", () => panel(undefined, 7)),
  paperPanelStar: shell("paper", () => panel(starHole, 8)),
  paperPanelWindow: shell("paper", () => panel(paneHoles, 9)),
  paperLid: shell("paper", () => bendable(roundedBox(9, 0.05, PANEL.width + 0.03, 0.01, 3))),
  cloud: shaded("paper", paperCloud),
  paperBall: shaded("paper", () => metreUv(lump(0.24, 2, 0.12, 4), 1)),
  drift: flat("paper", () => metreUv(new THREE.SphereGeometry(1, 18, 8, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, 0.22, 0.8), 1.5)),
  // Floors
  floor: flat("oak", () => floorStrip(15, 5, 0)),
  rug: flat("rug", () => floorStrip(5.9, 3.2, 0.05, 0.03)),
  feltFloor: flat("felt", () => floorStrip(8, 2.6, 0.09, 0.03)),
  paperFloor: flat("paper", () => floorStrip(12, 3, 0.04, 0.01)),
  runner: flat("gingham", () => floorStrip(3.3, 2.6, 0.05, 0.02)),
  denimRunner: flat("denim", () => floorStrip(3.6, 2.6, 0.06, 0.02)),
  // Toys and lost things
  pencil: flat("gloss", () => pencil(8.4, 0.15)),
  shortPencil: shaded("gloss", () => pencil(3.2, 0.11)),
  book: shaded("cloth", book),
  longBook: shell("cloth", () => bendable(book().scale(6.9, 0.36, 1.15), 2)),
  standingBook: shaded("cloth", () => book().scale(0.36, 0.13, 0.46).rotateX(-Math.PI / 2 + 0.16).translate(0, 0.24, 0)),
  smallBook: shaded("cloth", () => book().scale(0.34, 0.09, 0.27).translate(0, 0.045, 0)),
  marble: shaded("gloss", () => new THREE.SphereGeometry(0.18, 18, 12).translate(0, 0.18, 0)),
  coin: shaded("gold", () => coins(1)),
  coins: shaded("gold", () => coins(7)),
  button: shaded("gloss", button),
  crayon: shaded("matt", crayonStick),
  crumb: shaded("matt", () => lump(0.13, 1, 0.15, 7)),
  fluff: flat("matt", () => lump(0.2, 3, 0.2, 9)),
  domino: shaded("gloss", domino),
  bunting: flat("matt", bunting),
  key: shaded("gold", tinKey),
  doorKey: shaded("gold", () => merged([new THREE.TorusGeometry(0.06, 0.018, 8, 18), new THREE.BoxGeometry(0.03, 0.22, 0.02).translate(0, -0.17, 0), new THREE.BoxGeometry(0.07, 0.03, 0.02).translate(0.035, -0.25, 0), new THREE.BoxGeometry(0.055, 0.03, 0.02).translate(0.03, -0.2, 0)])),
  /** Sticks out of a wall that it is on, along +z. */
  hook: shaded("gold", () => merged([new THREE.CylinderGeometry(0.035, 0.035, 0.015, 12).rotateX(Math.PI / 2), new THREE.TorusGeometry(0.045, 0.01, 6, 12, Math.PI * 1.3).rotateY(Math.PI / 2).rotateX(Math.PI).translate(0, -0.01, 0.05)])),
  mug: shaded("gloss", mug),
  // Toys that stand for a record
  till: shaded("felt", till),
  laptop: shaded("felt", laptop),
  wetFloorSign: shaded("felt", wetFloorSign),
  trunk: shaded("felt", trunk),
  chocolateCoin: shaded("felt", chocolateCoin),
  alarmClock: shaded("felt", alarmClock),
  pictureFrame: shaded("felt", pictureFrame),
  // Toys that only stand about on a shelf
  spinningTop: shaded("gloss", spinningTop), stackingRings: shaded("gloss", stackingRings), toyCar: shaded("gloss", toyCar), abacus: shaded("gloss", abacus), dice: shaded("gloss", dice),
  gavel: shaded("gloss", gavel), pocketWatch: shaded("gloss", pocketWatch), yoyo: shaded("gloss", yoyo), xylophone: shaded("gloss", xylophone), bowlOfMilk: shaded("gloss", bowlOfMilk),
  jamJar: shaded("gloss", jamJar), whisk: shaded("gloss", whisk), scales: shaded("gloss", scales), paintPot: shaded("gloss", paintPot), trumpet: shaded("gloss", trumpet),
  toyBoat: shaded("gloss", toyBoat), fan: shaded("gloss", fan), snowGlobe: shaded("gloss", snowGlobe), umbrellaStand: shaded("gloss", umbrellaStand), stamp: shaded("gloss", stamp),
  toyTelephone: shaded("gloss", toyTelephone), rocket: shaded("gloss", rocket), teapot: shaded("gloss", teapot), padlock: shaded("gloss", padlock), torch: shaded("gloss", torch),
  // Lights
  lampshade: flat("gloss", lampshade),
  lampBulb: flat("glow", () => new THREE.SphereGeometry(0.15, 16, 12)),
  string: flat("matt", lightString),
  bulb: flat("glow", bulb),
  /** Beside a tag. It lights when the thing has been read. */
  tagBulb: flat("glow", () => new THREE.SphereGeometry(0.028, 10, 8)),
  // Drawn, printed or stuck on
  sticker: flat("decals", () => sticker(false)),
  peeledSticker: flat("decals", () => sticker(true)),
} satisfies Record<string, PartKind>;
export type PartId = keyof typeof PARTS;

/** How many numbers an instance of a material hands its shader. */
const EXTRAS: Partial<Record<MaterialId, number>> = { paint: 2, decals: 4 };
export interface LoadedPart extends Pick<Model, "parts"> {
  shadow: boolean | "lamp";
  extra: number;
}
const shapes = new Map<PartId, THREE.BufferGeometry>();
export async function loadPart(id: PartId): Promise<LoadedPart> {
  const { shape, material, shadow = false }: PartKind = PARTS[id];
  let geometry = shapes.get(id);
  if (!geometry) shapes.set(id, (geometry = shape()));
  return { parts: [{ geometry, material: (await toyMaterial(material)) as THREE.MeshStandardMaterial }], shadow, extra: EXTRAS[material] ?? 0 };
}
const remadeModels = new Map<string, THREE.BufferGeometry>();
/** One of the models, made of something else. */
export async function loadToyModel(id: ModelId, material?: MaterialId, only?: (material: string) => boolean): Promise<LoadedPart> {
  const model = await loadModel(id, only);
  if (!material) return { parts: model.parts, shadow: true, extra: 0 };
  const made = (await toyMaterial(material)) as THREE.MeshStandardMaterial;
  const name = `${id} of ${material}`;
  let geometry = remadeModels.get(name);
  if (!geometry) remadeModels.set(name, (geometry = metreUv(model.parts[0]!.geometry, Math.max(model.size.y, 0.1) * 1.6)));
  return { parts: [{ geometry, material: made }], shadow: true, extra: 0 };
}
/** One of something, for a place that has no crowds of it. */
export async function placePart(id: PartId, color: THREE.ColorRepresentation = "#fff"): Promise<THREE.InstancedMesh> {
  const { parts, shadow, extra } = await loadPart(id);
  const { geometry, material } = parts[0]!;
  const mesh = new THREE.InstancedMesh(extra ? geometry.clone() : geometry, material, 1);
  if (extra) mesh.geometry.setAttribute("aExtra", new THREE.InstancedBufferAttribute(new Float32Array(extra).fill(extra === 2 ? -1 : 0), extra));
  mesh.setMatrixAt(0, new THREE.Matrix4());
  mesh.setColorAt(0, new THREE.Color(color));
  mesh.castShadow = shadow !== false;
  mesh.receiveShadow = true;
  return mesh;
}

// ---- Sticky notes ----

export interface StickyNote {
  title: string;
  text: string;
  color: "yellow" | "pink" | "blue" | "green";
}
const NOTE_PAPER: Record<StickyNote["color"], string> = { yellow: "#ffe27a", pink: "#ffb3bd", blue: "#a9d8f5", green: "#c3e88f" };
export const NOTE_SIZE = 1.45;
/**
 * A note in crayon, NOTE_SIZE metres wide, that faces +z. Its glue is along the top,
 * at y = 0, and its lower corners have started to curl.
 */
export function stickyNote({ title, text, color }: StickyNote): THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial> {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1024;
  const g = canvas.getContext("2d")!;
  g.fillStyle = NOTE_PAPER[color];
  g.fillRect(0, 0, 1024, 1024);
  // The glued strip is a little darker, and so is where a thumb has been.
  g.fillStyle = "rgba(120,80,20,.08)";
  g.fillRect(0, 0, 1024, 120);
  // Darker, or the sun would light it like paint: see `SUNLIT_PAINT`.
  g.fillStyle = "#1f1a17";
  g.textAlign = "center";
  g.textBaseline = "alphabetic";
  let size = 150;
  do g.font = `400 ${(size -= 6)}px ${FONTS.hand}`;
  while (g.measureText(title).width > 900);
  g.fillText(title, 512, 160);
  g.strokeStyle = "#d1433a";
  g.lineWidth = 9;
  g.lineCap = "round";
  g.beginPath();
  const half = g.measureText(title).width / 2;
  for (let x = -half; x <= half; x += 40) g.lineTo(512 + x, 196 + Math.sin(x * 0.05) * 6);
  g.stroke();
  const written = fittedLines(text, (part, letter) => {
    g.font = `400 ${letter}px ${FONTS.hand}`;
    return g.measureText(part).width;
  }, { largest: 120, least: 40, most: 900, linesAt: (letter) => Math.floor(760 / (letter * 1.02)) });
  const { lines } = written;
  size = written.size;
  g.font = `400 ${size}px ${FONTS.hand}`;
  const top = 250 + (760 - lines.length * size * 1.02) / 2 + size * 0.7;
  for (const [i, line] of lines.entries()) g.fillText(line, 512 + Math.sin(i * 2.4) * 6, top + i * size * 1.02);

  const geometry = new THREE.PlaneGeometry(NOTE_SIZE, NOTE_SIZE, 12, 12).translate(0, -NOTE_SIZE / 2, 0);
  const position = geometry.getAttribute("position");
  for (let i = 0; i < position.count; i++) {
    const down = Math.max(0, -position.getY(i) / NOTE_SIZE);
    const across = Math.abs(position.getX(i)) / (NOTE_SIZE / 2);
    position.setZ(i, 0.015 + 0.16 * down ** 2.4 + 0.12 * down ** 3 * across ** 3);
  }
  geometry.computeVertexNormals();
  const map = canvasTexture(canvas);
  const material = new THREE.MeshStandardMaterial({ map, roughness: 0.92, side: THREE.DoubleSide, emissive: "#fff", emissiveMap: map, emissiveIntensity: 0.12, envMapIntensity: 0.4 });
  litByHalls(material);
  readable(material);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.castShadow = mesh.receiveShadow = true;
  return mesh;
}
