// Fetches what the forest in front of the holes is made of and packs it: photographs of leaves and bark into two pictures, and scanned stones and a log into one file.
// Poly Haven and ambientCG, all CC0. The results are committed, so this only runs again to change something. A folder as its argument keeps the downloads.
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { inflateRawSync } from "node:zlib";
import { Document, NodeIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { dedup, flatten, meshopt, prune, simplifyPrimitive, weld } from "@gltf-transform/functions";
import { MeshoptEncoder, MeshoptSimplifier } from "meshoptimizer";
import sharp, { type OverlayOptions, type Sharp } from "sharp";
import { Random } from "../src/engine/math.ts";
import { CELLS, PICTURE_SIZE } from "../src/world/forest-pictures.ts";

const OUT = "public/assets/forest";
const KEPT = process.argv[2] ?? ".cache/forest";
mkdirSync(OUT, { recursive: true });
mkdirSync(KEPT, { recursive: true });

async function get(url: string, name: string): Promise<Buffer> {
  const path = `${KEPT}/${name}`;
  if (!existsSync(path)) {
    const response = await fetch(url, { headers: { "user-agent": "probably-nothing-game/1.0" } });
    if (!response.ok) throw new Error(`${url} answered ${response.status}`);
    writeFileSync(path, Buffer.from(await response.arrayBuffer()));
  }
  return readFileSync(path);
}
interface PolyHavenFile {
  url: string;
  include: Record<string, { url: string }>;
}
const polyHaven = async (id: string) => JSON.parse((await get(`https://api.polyhaven.com/files/${id}`, `${id}.json`)).toString()) as Record<string, Record<string, Record<string, PolyHavenFile>>>;
const surface = async (id: string, map: string) => get((await polyHaven(id))[map]!["1k"]!["jpg"]!.url, `${id}-${map}.jpg`);
async function scan(id: string): Promise<{ document: Document; pictures: Record<string, Uint8Array> }> {
  const { url, include } = (await polyHaven(id))["gltf"]!["1k"]!["gltf"]!;
  const resources: Record<string, Uint8Array<ArrayBuffer>> = {};
  for (const [path, file] of Object.entries(include)) resources[path] = new Uint8Array(await get(file.url, `${id}-${path.split("/").pop()}`));
  return { document: await io.readJSON({ json: JSON.parse((await get(url, `${id}.gltf`)).toString()), resources }), pictures: resources };
}
/** Files out of an archive from ambientCG, by the end of their names. */
async function archive(id: string, endings: readonly string[]): Promise<Buffer[]> {
  const bytes = await get(`https://ambientcg.com/get?file=${id}_1K-JPG.zip`, `${id}.zip`);
  const files = new Map<string, Buffer>();
  let at = bytes.readUInt32LE(bytes.lastIndexOf(Buffer.from("PK\x05\x06")) + 16);
  while (bytes.readUInt32LE(at) === 0x02014b50) {
    const [size, nameLength, extraLength, commentLength, start] = [bytes.readUInt32LE(at + 20), bytes.readUInt16LE(at + 28), bytes.readUInt16LE(at + 30), bytes.readUInt16LE(at + 32), bytes.readUInt32LE(at + 42)];
    const name = bytes.toString("utf8", at + 46, at + 46 + nameLength);
    const data = start + 30 + bytes.readUInt16LE(start + 26) + bytes.readUInt16LE(start + 28);
    const packed = bytes.subarray(data, data + size);
    files.set(name, bytes.readUInt16LE(at + 10) === 0 ? packed : inflateRawSync(packed));
    at += 46 + nameLength + extraLength + commentLength;
  }
  return endings.map((ending) => files.get([...files.keys()].find((name) => name.endsWith(ending))!)!);
}
async function leafSet(id: string): Promise<Buffer> {
  const [color, opacity] = await archive(id, ["_Color.jpg", "_Opacity.jpg"]);
  // A little inside of its edge, or every leaf has a pale rim of paper.
  return cutOut(color!, await sharp(opacity).resize(1024, 1024, { fit: "fill" }).extractChannel(0).blur(1.6).linear(3, -300).raw().toBuffer());
}
/** The leaves of a plant that was scanned, as they were photographed. */
const plant = async (id: string) => cutOut(await surface(id, "Diffuse"), await sharp(await surface(id, "Alpha")).resize(1024, 1024).extractChannel(0).raw().toBuffer());
const cutOut = (color: Uint8Array, mask: Uint8Array) => sharp(color).resize(1024, 1024, { fit: "fill" }).joinChannel(Buffer.from(mask), { raw: { width: 1024, height: 1024, channels: 1 } }).png().toBuffer();
type Box = readonly [left: number, top: number, width: number, height: number];
const crop = (picture: Buffer, [left, top, width, height]: Box) => sharp(picture).extract({ left, top, width, height });
const BLANK = { r: 0, g: 0, b: 0, alpha: 0 };
const blank = (width: number, height: number) => sharp({ create: { width, height, channels: 4, background: BLANK } });

/** A branch laid flat, for what is a few steps away: single leaves, each over the shade of the one before. */
async function branch(leaves: readonly Buffer[], size: number, seed: string): Promise<Buffer> {
  const random = new Random(seed);
  const layers: OverlayOptions[] = [];
  const twigs: string[] = [];
  const spots: { x: number; y: number; angle: number; far: number }[] = [];
  const grow = (x: number, y: number, angle: number, length: number, thick: number, depth: number) => {
    const steps = Math.round(length / 18);
    for (let i = 0; i < steps; i++) {
      const [toX, toY] = [x + Math.sin(angle) * 18, y - Math.cos(angle) * 18];
      twigs.push(`<path d="M${x} ${y}L${toX} ${toY}" stroke="${depth === 0 ? "#4b3a2a" : "#5a4a30"}" stroke-width="${Math.max(1.6, thick * (1 - i / steps))}" stroke-linecap="round"/>`);
      [x, y, angle] = [toX, toY, angle + random.range(-0.14, 0.14)];
      const aside = i % 2 ? 1 : -1;
      if (depth < 2 && i > 0 && i < steps - 1) grow(x, y, angle + aside * random.range(0.6, 1.05), length * (depth === 0 ? random.range(0.3, 0.62) * (1.15 - i / steps) : 0.42), thick * 0.5, depth + 1);
      if (depth > 0 || i > steps * 0.6) spots.push({ x, y, angle: angle + aside * random.range(0.5, 1.1), far: depth + i / steps });
    }
    spots.push({ x, y, angle, far: depth + 1 });
  };
  grow(size / 2, size - 4, 0, size * 0.86, 8, 0);
    const inOrder = random.shuffle(spots).sort((a, b) => a.far - b.far);
  for (const [i, { x, y, angle }] of inOrder.entries()) {
    if (random.chance(0.34)) continue;
    const length = random.range(40, 70);
    const turned = await sharp(random.pick(leaves)).resize(Math.round(length * random.range(0.42, 0.78)), Math.round(length), { fit: "fill" }).modulate({ brightness: (0.42 + 0.62 * (i / inOrder.length)) * random.range(0.8, 1.12), saturation: random.range(0.62, 0.95), hue: Math.round(random.range(-10, 6)) }).rotate((angle * 180) / Math.PI, { background: BLANK }).png().toBuffer();
    const { width, height } = await sharp(turned).metadata();
    const [left, top] = [Math.round(x + (Math.sin(angle) * length) / 2 - width / 2), Math.round(y - (Math.cos(angle) * length) / 2 - height / 2)];
    if (left < 3 || top < 3 || left + width > size - 3 || top + height > size - 3) continue;
    const shade = await sharp(turned).linear([0.12, 0.16, 0.1, 0.55], [0, 0, 0, 0]).png().toBuffer();
    // Only on leaves that are there already, or its shade would hang in the air.
    layers.push({ input: shade, left: left + 2, top: top + 5, blend: "atop" }, { input: turned, left, top });
  }
  const wood = Buffer.from(`<svg width="${size}" height="${size}" xmlns="http://www.w3.org/2000/svg">${twigs.join("")}</svg>`);
  return blank(size, size).composite([{ input: wood }, ...layers]).png().toBuffer();
}

/** Leaves behind leaves until no light is left between them. */
async function thicket(leaves: readonly Buffer[], width: number, height: number): Promise<Buffer> {
  const random = new Random("the dark of the wood");
  const layers: OverlayOptions[] = [];
  const COUNT = 800;
  for (let i = 0; i < COUNT; i++) {
    const near = i / COUNT, length = random.range(26, 50);
    const turned = await sharp(random.pick(leaves)).resize(Math.round(length * random.range(0.4, 0.8)), Math.round(length), { fit: "fill" }).modulate({ brightness: 0.16 + 0.8 * near * near * random.range(0.6, 1.1), saturation: random.range(0.6, 0.9), hue: Math.round(random.range(-10, 8)) }).rotate(random.range(0, 360), { background: BLANK }).png().toBuffer();
    const size = await sharp(turned).metadata();
    const [left, top] = [Math.round(random.range(-6, width - size.width + 6)), Math.round(random.range(-6, height - size.height + 6))];
    const [cutLeft, cutTop] = [Math.max(0, -left), Math.max(0, -top)];
    const [right, bottom] = [Math.min(size.width, width - left), Math.min(size.height, height - top)];
    layers.push({ input: await crop(turned, [cutLeft, cutTop, right - cutLeft, bottom - cutTop]).toBuffer(), left: Math.max(0, left), top: Math.max(0, top) });
  }
  return sharp({ create: { width, height, channels: 4, background: { r: 13, g: 17, b: 8, alpha: 1 } } }).composite(layers).png().toBuffer();
}

/** Gives what is see-through the colour of the nearest thing that isn't, or small versions of a picture get dark rims. */
function bleed(pixels: Buffer, size: number): void {
  const levels: Float32Array[] = [Float32Array.from({ length: size * size * 4 }, (_, i) => (i % 4 === 3 ? pixels[i]! / 255 : (pixels[i]! * pixels[i - (i % 4) + 3]!) / 255))];
  for (let side = size / 2; side >= 1; side /= 2) {
    const [above, level] = [levels.at(-1)!, new Float32Array(side * side * 4)];
    for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) for (let c = 0; c < 4; c++) for (const [i, j] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) level[(y * side + x) * 4 + c]! += above[((y * 2 + j) * side * 2 + x * 2 + i) * 4 + c]! / 4;
    levels.push(level);
  }
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const at = (y * size + x) * 4;
    if (pixels[at + 3]! > 200) continue;
    let level = 0;
    const cell = () => ((y >> level) * (size >> level) + (x >> level)) * 4;
    while (level < levels.length - 1 && levels[level]![cell() + 3]! < 0.12) level++;
    const [from, weight] = [levels[level]!, levels[level]![cell() + 3]!];
    for (let c = 0; c < 3; c++) pixels[at + c] = Math.min(255, from[cell() + c]! / Math.max(weight, 1e-3));
  }
}

await MeshoptEncoder.ready;
await MeshoptSimplifier.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ "meshopt.encoder": MeshoptEncoder });

const place = async (picture: Sharp, [left, top, width, height]: Box, options: { rotate?: number; saturation?: number; brightness?: number; inset?: number } = {}): Promise<OverlayOptions> => {
  const inset = options.inset ?? 3;
  const turned = options.rotate ? sharp(await picture.rotate(options.rotate, { background: BLANK }).png().toBuffer()) : picture;
  const input = await turned.resize(width - inset * 2, height - inset * 2, { fit: "fill" }).modulate({ saturation: options.saturation ?? 1, brightness: options.brightness ?? 1 }).png().toBuffer();
  return { input, left: left + inset, top: top + inset };
};

const [beech, ivy, oak, grass, fronds, broad] = await Promise.all([leafSet("LeafSet024"), leafSet("LeafSet017"), leafSet("LeafSet030"), leafSet("Foliage001"), plant("fern_02"), plant("weed_plant_02")]);
const beechLeaves = await Promise.all(([[42, 10, 268, 316], [392, 10, 244, 314], [732, 10, 246, 316], [46, 348, 250, 318], [392, 352, 246, 312], [730, 346, 246, 318]] as const).map((box) => crop(beech, box).png().toBuffer()));
const { leaves: LEAVES, solids: SOLIDS } = CELLS;
const leafLayers = [
  await place(sharp(await branch(beechLeaves, 512, "a branch of beech")), LEAVES.branch),
  await place(sharp(await branch(beechLeaves, 512, "another one")), LEAVES.otherBranch),
  ...(await Promise.all(([[78, 105, 164, 850], [335, 20, 130, 760], [780, 105, 100, 800]] as const).map((box, i) => place(crop(fronds, box), LEAVES.fronds[i]!, { brightness: 1.15, saturation: 0.95 })))),
  await place(crop(broad, [148, 514, 560, 276]), LEAVES.broad[0]!, { rotate: 90, brightness: 1.1 }),
  await place(crop(broad, [350, 794, 600, 226]), LEAVES.broad[1]!, { rotate: 90, brightness: 1.1 }),
  ...(await Promise.all(([[52, 10, 346, 324], [62, 372, 356, 330], [630, 50, 266, 280]] as const).map((box, i) => place(crop(ivy, box), LEAVES.ivy[i]!, { brightness: 0.86 })))),
  ...(await Promise.all([0, 3].map((i, at) => place(sharp(beechLeaves[i]!), LEAVES.beech[at]!, { saturation: 0.85, brightness: 0.92 })))),
  ...(await Promise.all(([[20, 50, 218, 160], [540, 300, 180, 160], [270, 830, 200, 150]] as const).map((box, i) => place(crop(oak, box), LEAVES.dry[i]!, { saturation: 0.75 })))),
  ...(await Promise.all(([[36, 95, 62, 835], [160, 60, 36, 870], [415, 100, 90, 835], [740, 110, 45, 820]] as const).map((box, i) => place(crop(grass, box), LEAVES.blades[i]!, { saturation: 0.78 })))),
];
const leaves = await blank(PICTURE_SIZE, PICTURE_SIZE).composite(leafLayers).raw().toBuffer();
bleed(leaves, PICTURE_SIZE);
await sharp(leaves, { raw: { width: PICTURE_SIZE, height: PICTURE_SIZE, channels: 4 } }).webp({ quality: 74, alphaQuality: 70, effort: 6, exact: true }).toFile(`${OUT}/leaves.webp`);

const [stones, log] = [await scan("rock_moss_set_01"), await scan("dead_tree_trunk")];
const mapOf = (pictures: Record<string, Uint8Array>, kind: string) => sharp(Object.entries(pictures).find(([name]) => name.includes(kind))![1]);
/** Every solid thing in one picture, and once more for the way its surface faces. */
const solids = async (map: "Diffuse" | "nor_gl") => {
  const isColor = map === "Diffuse", scanned = isColor ? "_diff_" : "_nor_gl_";
  return sharp({ create: { width: PICTURE_SIZE, height: PICTURE_SIZE, channels: 3, background: isColor ? "#2c2a18" : "#8080ff" } }).composite([
    await place(sharp(await surface("bark_brown_02", map)), SOLIDS.bark, { inset: 0 }),
    await place(sharp(await surface("forest_leaves_03", map)), SOLIDS.ground, { inset: 0 }),
    ...(isColor ? [await place(sharp(await thicket(beechLeaves, 512, 256)), SOLIDS.thicket, { inset: 0 })] : []),
    await place(sharp(await mapOf(stones.pictures, scanned).extract({ left: 0, top: 0, width: 1024, height: 683 }).png().toBuffer()), SOLIDS.stones, { inset: 0 }),
    await place(mapOf(log.pictures, scanned), SOLIDS.log, { inset: 0, ...(isColor ? { brightness: 1.35 } : {}) }),
  ]).png().toBuffer();
};
await sharp(await solids("Diffuse")).webp({ quality: 70, effort: 6 }).toFile(`${OUT}/solids.webp`);
await sharp(await solids("nor_gl")).resize(512, 512).webp({ quality: 66, effort: 6 }).toFile(`${OUT}/solids-normal.webp`);

/** Two stones and the log, their pictures left behind. */
const document = new Document();
document.createBuffer();
const things = document.createScene();
for (const [{ document: from }, node, name, triangles] of [[stones, "rock_moss_set_01_rock02", "stone", 260], [stones, "rock_moss_set_01_rock06", "otherStone", 260], [log, "dead_tree_trunk", "log", 640]] as const) {
  const primitive = from.getRoot().listNodes().find((one) => one.getName() === node)!.getMesh()!.listPrimitives()[0]!;
  const copy = document.createPrimitive();
  for (const semantic of ["POSITION", "NORMAL", "TEXCOORD_0"]) copy.setAttribute(semantic, document.createAccessor().setType(semantic === "TEXCOORD_0" ? "VEC2" : "VEC3").setArray(primitive.getAttribute(semantic)!.getArray()!.slice()).setBuffer(document.getRoot().listBuffers()[0]!));
  copy.setIndices(document.createAccessor().setType("SCALAR").setArray(primitive.getIndices()!.getArray()!.slice()).setBuffer(document.getRoot().listBuffers()[0]!));
  things.addChild(document.createNode(name).setMesh(document.createMesh(name).addPrimitive(copy)));
  await document.transform(weld());
  const count = copy.getIndices()!.getCount() / 3;
  simplifyPrimitive(copy, { simplifier: MeshoptSimplifier, ratio: triangles / count, error: 0.08 });
}
await document.transform(dedup(), flatten(), prune(), meshopt({ encoder: MeshoptEncoder, level: "high" }));
await io.write(`${OUT}/things.glb`, document);
for (const file of ["leaves.webp", "solids.webp", "solids-normal.webp", "things.glb"]) console.log(file, `${Math.round(statSync(`${OUT}/${file}`).size / 1024)} KB`);
