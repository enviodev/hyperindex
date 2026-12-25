import type { LevelBlock } from "../../shared/types.ts";

/** The year that a hall shows: of its box, or of the day that is drawn in it. */
export const yearOf = ({ drawn, time }: Pick<LevelBlock, "drawn" | "time">): number => drawn?.year ?? new Date(time * 1000).getUTCFullYear();
/** Whether the hall behind an entrance shows another year than the one before it. Whoever rolls towards it is still in the old one. */
export const startsAnotherYear = (blocks: readonly Pick<LevelBlock, "drawn" | "time">[], index: number): boolean => index > 0 && yearOf(blocks[index]!) !== yearOf(blocks[index - 1]!);
