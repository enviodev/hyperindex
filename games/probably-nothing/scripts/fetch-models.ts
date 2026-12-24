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
  concrete_cat_statue: [512, 0.4],
  bronze_whale_statue: [1024, 1],
  fancy_picture_frame_02: [512, 0.25],
  sweet_potato: [512, 1],
  lemon: [256, 0.6],
  croissant: [512, 1],
  bananas: [512, 0.12],
  hamburger_buns: [512, 0.4],
  CashRegister_01: [512, 0.6],
  vintage_suitcase: [512, 0.5],
  classic_laptop: [512, 0.5],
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

async function fetchModel(id: string, [size, keep, error = 0.004]: [number, number, number?]): Promise<void> {
  const { url, include } = (await filesOf(id)).gltf["1k"].gltf as { url: string; include: Record<string, { url: string }> };
  const resources: Record<string, Uint8Array<ArrayBuffer>> = {};
  await Promise.all(Object.entries(include).map(async ([path, file]) => (resources[path] = new Uint8Array(await get(file.url)))));
  const document: Document = await io.readJSON({ json: JSON.parse((await get(url)).toString()), resources });
  // The cartoon light has no use for scratches and shine.
  for (const material of document.getRoot().listMaterials()) material.setNormalTexture(null).setMetallicRoughnessTexture(null).setOcclusionTexture(null);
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
