import { loadModel, place } from "../world/assets.ts";
import { toySurface } from "../world/toys.ts";
import { PAINT } from "../world/workshop.ts";
import type { SetPiece } from "./set-piece.ts";
import { Fork, Cats, Yam, GasLeak } from "./set-pieces-early.ts";
import { Dials, Bank, Rigs, Withdrawals, OtherReader, ManyLamps, EverybodyElse } from "./set-pieces-late.ts";

export async function loadSetPiece(look: string): Promise<SetPiece> {
  switch (look) {
    case "dao":
      return new Fork(toySurface("paint", { color: PAINT.red }), toySurface("rug"), toySurface("paint", { color: PAINT.blue }), toySurface("wood"));
    case "kitties":
      return new Cats(await loadModel("concrete_cat_statue"));
    case "defi":
      return new Yam(await place("sweet_potato"), toySurface("wood"));
    case "jpegs":
      return new GasLeak();
    case "peg":
      return new Dials(toySurface("paint", { color: PAINT.blue }), true);
    case "weekend":
      return new Bank(toySurface("paint", { color: PAINT.green }), toySurface("paint", { color: PAINT.blue }));
    case "merge":
      return new Rigs(await loadModel("portable_generator", (material) => material === "portable_generator"), await loadModel("exterior_aircon_unit", (material) => material === "exterior_aircon_unit_rusted_01"));
    case "halt":
      return new Withdrawals(await loadModel("vintage_suitcase", (material) => material === "vintage_suitcase_02"), toySurface("paint", { color: PAINT.blue }));
    case "letters":
      return new OtherReader();
    case "head":
      return (await (await import("./other-train.ts")).OtherTrain.load()) ?? {};
    case "locks":
      return new ManyLamps();
    case "morning":
      return new EverybodyElse();
  }
  return {};
}
