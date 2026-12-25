import type * as THREE from "three";
import { board, PAINT, put, turned, type Workbench } from "../world/workshop.ts";
import { MASK_EYES, type ToyModel } from "./toy-model.ts";

const SIDE = 0.11;
const block = (bench: Workbench, color: THREE.ColorRepresentation) => bench.add("paint", put(board(SIDE, SIDE, SIDE), 0, SIDE / 2, 0), color, 0.6);
/** Stands in for a toy that nobody has built yet. */
export const plainBlock = async (bench: Workbench, color: THREE.ColorRepresentation): Promise<ToyModel> => ({ group: await block(bench, color).glue() });
/** The same for a mask, with its eyes where they have to be. */
export async function plainMask(bench: Workbench, color: THREE.ColorRepresentation): Promise<ToyModel> {
  block(bench, color);
  for (const side of [-1, 1]) bench.add("paint", put(turned(0.014, 0.014, 0.01), (side * MASK_EYES.apart) / 2, MASK_EYES.y, SIDE / 2, { tilt: Math.PI / 2 }), PAINT.navy, 0);
  return { group: await bench.glue() };
}
