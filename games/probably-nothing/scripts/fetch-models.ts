// Fetches the photoscanned props, surfaces and skies from Poly Haven and ambientCG (all CC0) and
// shrinks them for a browser. The results are committed, so this only runs again to add or change one.
// Names of assets, such as `sweet_potato`, fetch only those.
import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { Document, NodeIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { dedup, flatten, join, meshopt, prune, simplify, textureCompress, weld } from "@gltf-transform/functions";
import { MeshoptEncoder, MeshoptSimplifier } from "meshoptimizer";
import sharp, { type Sharp } from "sharp";
import { unzipSync } from "three/addons/libs/fflate.module.js";

/** Texture size in pixels, how much of the geometry to keep, and how far off its shape may end up. */
const MODELS: Record<string, [size: number, keep: number, error?: number]> = {
  // The cart
  portable_searchlight: [1024, 0.7],
  vintage_radio_transceiver: [1024, 0.3, 0.02],
  Television_01: [1024, 1],
  // The halls
  hanging_industrial_lamp: [512, 0.35, 0.02],
  steel_frame_shelves_01: [1024, 0.25, 0.02],
  worn_metal_rack: [512, 1],
  cardboard_box_01: [512, 0.1, 0.05],
  wooden_crate_01: [512, 0.6],
  old_military_crate: [512, 0.4],
  vintage_wooden_drawer_01: [512, 0.5],
  power_box_01: [512, 0.4],
  modular_industrial_pipes_01: [512, 0.5],
  exterior_aircon_unit: [512, 0.4],
  portable_generator: [512, 0.25, 0.02],
  // The things people wrote down
  book_encyclopedia_set_01: [512, 0.04, 0.06],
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
  mantel_clock_01: [512, 0.3],
  classic_laptop: [512, 0.5],
  garden_gnome: [512, 0.2],
  rubber_duck_toy: [512, 1],
  street_rat: [512, 0.08, 0.05],
  WetFloorSign_01: [512, 1],
  metal_toolbox: [512, 0.5],
  // The room
  metal_office_desk: [1024, 1],
  desk_lamp_arm_01: [512, 0.5],
  barrel_stove: [1024, 0.8],
  korean_public_payphone_01: [1024, 0.12, 0.03],
  standing_chalkboard_01: [512, 1],
  wall_clock: [512, 1],
  GreenChair_01: [512, 0.8],
  rubber_boots: [512, 0.4],
  binder_notebook: [512, 0.5],
  // The toy railway: what plays the big things
  pastic_torch_6v: [1024, 1],
  stationery_supplies: [512, 1],
  alarm_clock_01: [512, 0.5],
  modern_ceiling_lamp_01: [512, 0.6],
  lightbulb_01: [256, 0.6],
  baseball_01: [512, 0.6],
  plastic_crate_03: [512, 0.3, 0.02],
  // and what stands on the shelves and lies around
  carved_wooden_elephant: [512, 1],
  horse_statue_01: [512, 0.25, 0.02],
  chess_set: [512, 0.12, 0.03],
  tea_set_01: [512, 0.2, 0.02],
  wicker_basket_01: [512, 0.3, 0.02],
  gamepad: [512, 0.5],
  Ukulele_01: [512, 0.6],
  cassette_player: [512, 0.8],
  // and the bedroom at the end of it
  vintage_day_bed: [1024, 1],
  throw_pillows_01: [512, 0.7],
  painted_wooden_nightstand: [512, 1],
  painted_wooden_stool: [512, 1],
  wooden_display_shelves_01: [512, 1],
};
const SURFACES = [
  "dark_rock_02", "concrete_wall_006", "factory_brick", "gravel_floor_02", "weathered_planks", "rusty_metal_04", "green_metal_rust", "snow_02", "wooden_planks",
  "plywood", "laminate_floor_02", "fabric_pattern_07", "curly_teddy_checkered", "curly_teddy_natural", "velour_velvet",
];
/** From ambientCG. `grey` ones lose their colour and are made pale, for a material's own colour to tint. */
const AMBIENT_CG_SURFACES: Record<string, "grey" | "coloured"> = {
  PaintedWood008A: "grey",
  Cardboard004: "coloured",
  Fabric034: "grey", // Felt
  Fabric085: "grey", // Knitted wool
  Fabric048: "grey", // Quilt
  Fabric077: "coloured", // Denim
  Fabric080: "coloured", // Tartan
  Carpet016: "grey",
  Paper003: "grey", // Crumpled
};
const SKIES = ["qwantani_moonrise_puresky", "snowy_hillside"];

const OUT = "public/assets";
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
  await document.transform(dedup(), flatten(), join(), weld());
  if (keep < 1) await document.transform(simplify({ simplifier: MeshoptSimplifier, ratio: keep, error }));
  await document.transform(prune(), textureCompress({ encoder: sharp, targetFormat: "webp", resize: [size, size], quality: 78 }), meshopt({ encoder: MeshoptEncoder, level: "high" }));
  await io.write(`${OUT}/models/${id}.glb`, document);
}

async function fetchSurface(id: string): Promise<void> {
  const files = await filesOf(id);
  // Fabrics come in several colours. The first is the one on the asset's page.
  files.Diffuse ??= files.col_1;
  for (const [name, key] of [["color", "Diffuse"], ["normal", "nor_gl"], ["arm", "arm"]] as const) {
    const image = await get(files[key]["1k"].jpg.url);
    writeFileSync(`${OUT}/surfaces/${id}-${name}.webp`, await sharp(image).resize(1024).webp({ quality: name === "normal" ? 82 : 72 }).toBuffer());
  }
}

/** ambientCG serves one zip a material, with a picture for each property. */
async function fetchAmbientCgSurface(id: string, colour: "grey" | "coloured"): Promise<void> {
  const files = unzipSync(new Uint8Array(await get(`https://ambientcg.com/get?file=${id}_1K-JPG.zip`)));
  const picture = (property: string) => {
    const bytes = files[`${id}_1K-JPG_${property}.jpg`];
    return bytes && sharp(bytes).resize(1024, 1024, { fit: "fill" });
  };
  const channel = async (property: string, otherwise: number) => (await picture(property)?.greyscale().raw().toBuffer()) ?? Buffer.alloc(1024 * 1024, otherwise);
  const save = (name: string, image: Sharp, quality: number) => image.webp({ quality }).toFile(`${OUT}/surfaces/${id}-${name}.webp`);
  if (colour === "grey") {
    const pixels = await channel("Color", 255);
    const mean = pixels.reduce((sum, value) => sum + value, 0) / pixels.length;
    await save("color", sharp(pixels, { raw: { width: 1024, height: 1024, channels: 1 } }).linear(215 / mean, 0), 72);
  } else await save("color", picture("Color")!, 72);
  await save("normal", picture("NormalGL")!, 76);
  const [occlusion, roughness, metalness] = await Promise.all([channel("AmbientOcclusion", 255), channel("Roughness", 230), channel("Metalness", 0)]);
  const arm = Buffer.alloc(1024 * 1024 * 3);
  for (let i = 0; i < 1024 * 1024; i++) {
    arm[i * 3] = occlusion[i]!;
    arm[i * 3 + 1] = roughness[i]!;
    arm[i * 3 + 2] = metalness[i]!;
  }
  await save("arm", sharp(arm, { raw: { width: 1024, height: 1024, channels: 3 } }), 72);
}

for (const folder of ["models", "surfaces", "skies"]) mkdirSync(`${OUT}/${folder}`, { recursive: true });
const report = (path: string) => console.log(path, `${Math.round(statSync(path).size / 1024)} KB`);
for (const [id, look] of Object.entries(MODELS)) {
  const path = `${OUT}/models/${id}.glb`;
  if (!wanted(id) || (only.size === 0 && existsSync(path))) continue;
  await fetchModel(id, look);
  report(path);
}
for (const id of SURFACES) {
  if (!wanted(id) || (only.size === 0 && existsSync(`${OUT}/surfaces/${id}-arm.webp`))) continue;
  await fetchSurface(id);
  report(`${OUT}/surfaces/${id}-color.webp`);
}
for (const [id, colour] of Object.entries(AMBIENT_CG_SURFACES)) {
  if (!wanted(id) || (only.size === 0 && existsSync(`${OUT}/surfaces/${id}-arm.webp`))) continue;
  await fetchAmbientCgSurface(id, colour);
  report(`${OUT}/surfaces/${id}-color.webp`);
}
for (const id of SKIES) {
  const path = `${OUT}/skies/${id}.hdr`;
  if (!wanted(id) || (only.size === 0 && existsSync(path))) continue;
  writeFileSync(path, await get((await filesOf(id)).hdri["1k"].hdr.url));
  report(path);
}
