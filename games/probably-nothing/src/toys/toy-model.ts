import type * as THREE from "three";
import { Workbench } from "../world/workshop.ts";
import type { ToyId } from "./toys.ts";

/** Most that one may cost to draw. */
export const TOY_BUDGET = { triangles: 4000, meshes: 3, pictureSide: 256 };
/** Metres, each way. The hand and the shelf make it as big as they need. */
export const TOY_SIZE = 0.2;

export interface ToyModel {
  /** Stands on y = 0 with its middle on the y axis, and faces +z. Whoever loaded it frees it with `scrapWithPictures`. */
  group: THREE.Group;
  /** What a tap on it does. Again before it is over does no harm. */
  trick?(): void;
  /** Seconds. Only for a toy that moves. */
  update?(dt: number): void;
}
/** `isStill` for whoever asked for less motion: a trick then goes straight to how it ends. */
export type MakeToy = (bench: Workbench, isStill: boolean) => Promise<ToyModel>;

/** By name and not by a pattern, so that a toy without a model doesn't compile. */
const MODELS: Record<ToyId, () => Promise<{ make: MakeToy }>> = {
  sock: () => import("./models/sock.ts"),
  fox: () => import("./models/fox.ts"),
  safe: () => import("./models/safe.ts"),
  horse: () => import("./models/horse.ts"),
  shoes: () => import("./models/shoes.ts"),
  glasses: () => import("./models/glasses.ts"),
  wool: () => import("./models/wool.ts"),
  scout: () => import("./models/scout.ts"),
  mug: () => import("./models/mug.ts"),
  nobody: () => import("./models/nobody.ts"),
  cube: () => import("./models/cube.ts"),
  drive: () => import("./models/drive.ts"),
  cap: () => import("./models/cap.ts"),
};
export async function loadToy(id: ToyId, isStill: boolean): Promise<ToyModel> {
  const { make } = await MODELS[id]();
  return make(new Workbench(id), isStill);
}
