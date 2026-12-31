import { chapterById, MORNING_HALLS } from "../../shared/chapters.ts";
import type { LevelBlock } from "../../shared/types.ts";
import { LOOKS } from "../../src/ride/looks-of-rides.ts";
import { sightSides } from "../../src/ride/sights/index.ts";
import type { RideId } from "../../src/together/rides.ts";
import { HallPlan, type HallSite } from "../../src/world/hall-plan.ts";
import { STYLES, type StyleId } from "../../src/world/looks.ts";

const block = (number: number): LevelBlock => ({ number, hash: `0x${(number * 7919).toString(16)}`, time: 1438269973, fullness: 0.6, baseFee: 0, graffiti: "", transactions: 9, logs: 9, targets: [] });
/** What a hall is made of, without a railway around it. `from` is the number of the first block. */
export function planOf(styleId: StyleId, index: number, { from = 46147, ...more }: Partial<HallSite> & { from?: number } = {}): HallPlan {
  const style = STYLES[styleId];
  const plan = new HallPlan({ data: block(from + index), index, along: index / 40, open: false, quiet: false, claimed: false, walked: false, sunny: 1, shelved: [], kept: style.keptBays(index), taken: [], ...more }, style);
  style.build(plan);
  return plan;
}
export const countHalls = (ride: RideId): number => (ride === "morning" ? MORNING_HALLS : chapterById(ride)!.boxes.length);
/** Every hall of a ride, with its scenes in it. */
export function plansOf(ride: RideId, more: (hall: number) => Partial<HallSite> = () => ({})): HallPlan[] {
  const sides = sightSides(ride);
  return Array.from({ length: countHalls(ride) }, (_, hall) => planOf(LOOKS[ride].style, hall, { scenes: sides.get(hall) ?? [], ...more(hall) }));
}
