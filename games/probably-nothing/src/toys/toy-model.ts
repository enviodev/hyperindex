import type * as THREE from "three";
import { Workbench } from "../world/workshop.ts";
import type { PlaythingId } from "./masks.ts";

/** Most that one may cost to draw. */
export const TOY_BUDGET = { triangles: 4000, meshes: 3, pictureSide: 256 };
/** Metres, each way. The hand and the shelf make it as big as they need. */
export const TOY_SIZE = 0.2;
/** Where the two eyes of every mask look out, so that any of them fits the duck, the mirror and the player without being told about it. */
export const MASK_EYES = { y: 0.065, apart: 0.068 };

export interface ToyModel {
  /** Stands on y = 0 with its middle on the y axis, and faces +z. Whoever loaded it frees it with `scrapWithPictures`. */
  group: THREE.Group;
  /** What a tap on it does. Again before it is over does no harm. */
  trick?(): void;
  /** Seconds. Only for a toy that moves. */
  update?(dt: number): void;
  /** Only the wallet: its cover shuts, and opens again. */
  refuse?(): void;
}
/** `isStill` for whoever asked for less motion: a trick then goes straight to how it ends. */
export type MakeToy = (bench: Workbench, isStill: boolean) => Promise<ToyModel>;

/** By name and not by a pattern, so that a toy without a model doesn't compile. */
const MODELS: Record<PlaythingId, () => Promise<{ make: MakeToy }>> = {
  sock: () => import("./models/sock.ts"),
  fox: () => import("./masks/fox.ts"),
  kitten: () => import("./models/kitten.ts"),
  safe: () => import("./models/safe.ts"),
  pizza: () => import("./models/pizza.ts"),
  horse: () => import("./models/horse.ts"),
  shoes: () => import("./models/shoes.ts"),
  glasses: () => import("./masks/glasses.ts"),
  mug: () => import("./models/mug.ts"),
  nobody: () => import("./masks/nobody.ts"),
  cube: () => import("./models/cube.ts"),
  drive: () => import("./models/drive.ts"),
  cap: () => import("./models/cap.ts"),
  keeper: () => import("./models/keeper.ts"),
  me: () => import("./masks/me.ts"),
  squares: () => import("./masks/squares.ts"),
  ghost: () => import("./masks/ghost.ts"),
  toad: () => import("./masks/toad.ts"),
  cow: () => import("./masks/cow.ts"),
};
export async function loadToy(id: PlaythingId, isStill: boolean): Promise<ToyModel> {
  const { make } = await MODELS[id]();
  return make(new Workbench(id), isStill);
}
