import type { IndexerRun } from "../data/backend.ts";
import { CRUISE } from "../ride/driving.ts";
import { HALL_LENGTH } from "../world/hall-light.ts";

/** People lost savings there, and nobody boasts beside them. */
const NO_BOASTING = ["peg", "halt", "weekend"];

const UNITS = [["day", 86_400], ["hour", 3600], ["minute", 60]] as const;

function spelled(seconds: number): string {
  const [unit, length] = UNITS.find(([, length]) => seconds >= 1.5 * length) ?? ["second", 1];
  const count = length === 1 ? Number(seconds.toFixed(1)) : Math.round(seconds / length);
  return `${count.toLocaleString("en-US")} ${unit}${count === 1 ? "" : "s"}`;
}

/** The run against the cart, which passes one block in every hall. */
export function byWagon({ spec, progress }: Pick<IndexerRun, "spec" | "progress">): string | null {
  if (progress.status === "failed" || NO_BOASTING.includes(spec.id.split("-")[0]!)) return null;
  const halls = progress.endBlock - progress.startBlock + 1;
  return `By wagon: ${spelled((halls * HALL_LENGTH) / CRUISE)}. This machine: ${spelled(progress.elapsed / 1000)}.`;
}
