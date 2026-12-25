import type * as THREE from "three";
import { board, put, type Workbench } from "../world/workshop.ts";
import type { ToyModel } from "./toy-model.ts";

const SIDE = 0.11;
/** Stands in for a toy that nobody has built yet. */
export const plainBlock = async (bench: Workbench, color: THREE.ColorRepresentation): Promise<ToyModel> => ({ group: await bench.add("paint", put(board(SIDE, SIDE, SIDE), 0, SIDE / 2, 0), color, 0.6).glue() });
