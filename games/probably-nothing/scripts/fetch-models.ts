// Fetches the scanned props from Poly Haven (all CC0) and shrinks them for a browser. The results are committed, so this only runs again to add or change one.
// Names of assets, such as `sweet_potato`, fetch only those.
import { existsSync, mkdirSync, statSync } from "node:fs";
import { Document, NodeIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { dedup, flatten, join, meshopt, prune, simplify, textureCompress, weld } from "@gltf-transform/functions";
import { MeshoptEncoder, MeshoptSimplifier } from "meshoptimizer";
import sharp from "sharp";

/** Texture size in pixels, how much of the geometry to keep, and how far off its shape may end up. */
const MODELS: Record<string, [size: number, keep: number, error?: number]> = {
  // Machines in the halls
  exterior_aircon_unit: [512, 0.4],
  portable_generator: [512, 0.25, 0.02],
  // The things people wrote down
  concrete_cat_statue: [512, 0.2, 0.01],
  bronze_whale_statue: [1024, 1],
  fancy_picture_frame_02: [512, 0.08, 0.01],
  sweet_potato: [512, 1],
  lemon: [256, 0.6],
  croissant: [512, 1],
  bananas: [512, 0.12],
  hamburger_buns: [512, 0.4],
  CashRegister_01: [512, 0.6],
  vintage_suitcase: [512, 0.22, 0.01],
  classic_laptop: [512, 0.15, 0.01],
  garden_gnome: [512, 0.2],
  rubber_duck_toy: [512, 1],
  street_rat: [512, 0.08, 0.05],
  WetFloorSign_01: [512, 1],
  // The room
  desk_lamp_arm_01: [512, 0.5],
  standing_chalkboard_01: [512, 1],
  rubber_boots: [512, 0.4],
  // The toy railway: what plays the big things
  pastic_torch_6v: [1024, 1],
  alarm_clock_01: [512, 0.5],
  baseball_01: [512, 0.6],
  // and what stands on the shelves and lies around
  carved_wooden_elephant: [512, 1],
  horse_statue_01: [512, 0.25, 0.02],
  throw_pillows_01: [512, 0.7],
  painted_wooden_stool: [512, 1],
};

/** What each colour in a photograph becomes. Rust, mud and scratches become the paint they are on, so nothing but the colours of a toy is left. */
const PAINTED: Record<string, readonly (readonly [photographed: string, painted: string])[]> = {
  exterior_aircon_unit: [["#a9a9a9", "#f6ead2"], ["#c9c9c9", "#f6ead2"], ["#7d5a48", "#f6ead2"], ["#8f3a28", "#f6ead2"], ["#7a7a7a", "#f6ead2"], ["#a08a5c", "#e8a94e"], ["#0c0c0c", "#35586b"], ["#333333", "#35586b"]],
  portable_generator: [["#d9a51e", "#f7bf38"], ["#8f7428", "#f7bf38"], ["#5e5030", "#46536e"], ["#2f2f2d", "#46536e"], ["#4c4a46", "#46536e"], ["#8a8a88", "#a9bccb"], ["#c4c4c2", "#f3e6cd"], ["#8a2a22", "#d9483b"]],
  desk_lamp_arm_01: [["#e85a10", "#ee6f2f"], ["#a34212", "#ee6f2f"], ["#6b3a20", "#ee6f2f"], ["#a8a8a8", "#f3e6cd"], ["#6e6e6e", "#f3e6cd"], ["#ffffff", "#fff6e4"], ["#101010", "#3f4a63"]],
  painted_wooden_stool: [["#a3a39b", "#9fc9cf"], ["#77756c", "#9fc9cf"], ["#7c4a34", "#9fc9cf"], ["#4a3a30", "#7fb0ba"]],
  classic_laptop: [["#cfd2c4", "#f3e6cd"], ["#9a9c92", "#e2cfa8"], ["#55554f", "#7c86a0"], ["#0c0c0c", "#3f4a63"]],
  vintage_suitcase: [["#2f3520", "#7f9c58"], ["#4a4d38", "#7f9c58"], ["#23201a", "#5b4030"], ["#54392a", "#b9763f"], ["#8f857d", "#ecd9b4"], ["#6f6862", "#ecd9b4"]],
  rubber_boots: [["#0f3a22", "#3f9a5e"], ["#8d8270", "#ecd9b4"], ["#1f1c1c", "#33503f"], ["#54483c", "#3f9a5e"]],
};

const OUT = "public/assets/models";
const only = new Set(process.argv.slice(2));
const wanted = (name: string) => only.size === 0 || only.has(name);
const get = async (url: string) => {
  const response = await fetch(url, { headers: { "user-agent": "probably-nothing-game/1.0" } });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
};
const filesOf = async (id: string) => JSON.parse((await get(`https://api.polyhaven.com/files/${id}`)).toString());

await MeshoptEncoder.ready;
await MeshoptSimplifier.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ "meshopt.encoder": MeshoptEncoder });

/** Fills a photograph in by number: every place gets the paint of whatever it is nearest to, once its spots are gone. */
async function paintOver(photograph: Uint8Array, id: string): Promise<Buffer> {
  const { data, info } = await sharp(photograph).removeAlpha().median(9).raw().toBuffer({ resolveWithObject: true });
  const bytes = (color: string) => [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16));
  const paints = PAINTED[id]!.map(([photographed, painted]) => ({ seen: bytes(photographed), paint: bytes(painted) }));
  const colorfulness = ([r, g, b]: readonly number[]) => [r! - g!, b! - g!] as const;
  for (let i = 0; i < data.length; i += 3) {
    const here = [data[i]!, data[i + 1]!, data[i + 2]!];
    const [red, blue] = colorfulness(here);
    let [nearest, least] = [paints[0]!, Infinity];
    for (const one of paints) {
      const [itsRed, itsBlue] = colorfulness(one.seen);
      // What colour it is counts for more than how light: a photograph has shade in it.
      const away = 0.35 * here.reduce((sum, value, axis) => sum + (value - one.seen[axis]!) ** 2, 0) + 2 * ((red - itsRed) ** 2 + (blue - itsBlue) ** 2);
      if (away < least) [nearest, least] = [one, away];
    }
    data.set(nearest.paint, i);
  }
  return sharp(data, { raw: { width: info.width, height: info.height, channels: 3 } }).median(7).png().toBuffer();
}

async function fetchModel(id: string, [size, keep, error = 0.004]: [number, number, number?]): Promise<void> {
  const { url, include } = (await filesOf(id)).gltf["1k"].gltf as { url: string; include: Record<string, { url: string }> };
  const resources: Record<string, Uint8Array<ArrayBuffer>> = {};
  await Promise.all(Object.entries(include).map(async ([path, file]) => (resources[path] = new Uint8Array(await get(file.url)))));
  const document: Document = await io.readJSON({ json: JSON.parse((await get(url)).toString()), resources });
  // The cartoon light has no use for scratches and shine.
  for (const material of document.getRoot().listMaterials()) material.setNormalTexture(null).setMetallicRoughnessTexture(null).setOcclusionTexture(null);
  if (PAINTED[id]) for (const texture of new Set(document.getRoot().listMaterials().map((material) => material.getBaseColorTexture()))) texture?.setImage(new Uint8Array(await paintOver(texture.getImage()!, id))).setMimeType("image/png");
  await document.transform(dedup(), flatten(), join(), weld());
  if (keep < 1) await document.transform(simplify({ simplifier: MeshoptSimplifier, ratio: keep, error }));
  await document.transform(prune(), textureCompress({ encoder: sharp, targetFormat: "webp", resize: [size, size], quality: 78 }), meshopt({ encoder: MeshoptEncoder, level: "high" }));
  await io.write(`${OUT}/${id}.glb`, document);
}

mkdirSync(OUT, { recursive: true });
for (const [id, look] of Object.entries(MODELS)) {
  const path = `${OUT}/${id}.glb`;
  if (!wanted(id) || (only.size === 0 && existsSync(path))) continue;
  await fetchModel(id, look);
  console.log(path, `${Math.round(statSync(path).size / 1024)} KB`);
}
