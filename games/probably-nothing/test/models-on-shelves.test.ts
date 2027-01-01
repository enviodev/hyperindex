// What stands on a shelf and was photographed is as bright as what is painted beside it: who rides past has a second to see what it is.
import { readFileSync } from "node:fs";
import sharp from "sharp";
import { expect, test } from "vitest";
import { type ModelId, PALER } from "../src/world/assets.ts";
import { JOKE_THINGS } from "../src/world/joke-things.ts";

/** The least light that paint sends back, of all that falls on it, on average. A croissant, which is as dark as anything there that can be told, sends back 0.21. */
const LEAST = 0.2;
const MODELS = new URL("../public/assets/models/", import.meta.url);
/** Where the first part of a .glb begins, and how long the head of each is. */
const [FIRST, HEAD] = [12, 8];

const linear = (part: number): number => (part / 255 <= 0.04045 ? part / 255 / 12.92 : ((part / 255 + 0.055) / 1.055) ** 2.4);
/** The mean of the picture that a model is wrapped in. */
async function paintOf(id: ModelId): Promise<number> {
  const file = readFileSync(new URL(`${id}.glb`, MODELS)), long = file.readUInt32LE(FIRST);
  const { bufferViews, images } = JSON.parse(file.subarray(FIRST + HEAD, FIRST + HEAD + long).toString()) as { bufferViews: { byteOffset?: number; byteLength: number }[]; images: { bufferView: number }[] };
  const { byteOffset = 0, byteLength } = bufferViews[images[0]!.bufferView]!, from = FIRST + HEAD + long + HEAD + byteOffset;
  const { data, info } = await sharp(file.subarray(from, from + byteLength)).resize(64, 64).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  let sum = 0;
  for (let i = 0; i < data.length; i += info.channels) sum += 0.2126 * linear(data[i]!) + 0.7152 * linear(data[i + 1]!) + 0.0722 * linear(data[i + 2]!);
  return sum / (info.width * info.height);
}
test("no model on a shelf is a dark lump", async () => {
  const ids = [...new Set(Object.values(JOKE_THINGS).flatMap(({ shape }) => ("model" in shape ? [shape.model] : [])))];
  const paints = await Promise.all(ids.map(async (id) => ({ id, sendsBack: Number(((await paintOf(id)) * (PALER[id] ?? 1)).toFixed(3)) })));
  expect({ looked: ids.length > 0, dark: paints.filter(({ sendsBack }) => sendsBack < LEAST) }).toEqual({ looked: true, dark: [] });
});
