import { loadModel, loadSurface, place } from "../world/assets.ts";
import type { SetPiece } from "./set-piece.ts";
import { Fork, Cats, Yam, GasLeak } from "./set-pieces-early.ts";
import { Dials, Bank, Rigs, Withdrawals, OtherReader, ManyLamps, EverybodyElse } from "./set-pieces-late.ts";

export async function loadSetPiece(look: string): Promise<SetPiece> {
  switch (look) {
    case "dao":
      return new Fork(await loadSurface("factory_brick"), await loadSurface("gravel_floor_02"), await loadSurface("rusty_metal_04"), await loadSurface("weathered_planks"));
    case "kitties":
      return new Cats(await loadModel("concrete_cat_statue"));
    case "defi":
      return new Yam(await place("sweet_potato"), await loadSurface("wooden_planks"));
    case "jpegs":
      return new GasLeak();
    case "peg":
      return new Dials(await loadSurface("rusty_metal_04"), true);
    case "weekend":
      return new Bank(await loadSurface("green_metal_rust"), await loadSurface("rusty_metal_04"));
    case "merge":
      return new Rigs(await loadModel("portable_generator", (material) => material === "portable_generator"), await loadModel("exterior_aircon_unit", (material) => material === "exterior_aircon_unit_rusted_01"));
    case "halt":
      return new Withdrawals(await loadModel("vintage_suitcase", (material) => material === "vintage_suitcase_02"), await loadSurface("rusty_metal_04"));
    case "letters":
      return new OtherReader();
    case "locks":
      return new ManyLamps();
    case "morning":
      return new EverybodyElse();
  }
  return {};
}
