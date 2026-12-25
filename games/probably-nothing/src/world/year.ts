import type { LevelBlock } from "../../shared/types.ts";

/** The year that a hall shows: of its box, or of the day that is drawn in it. */
export const yearOf = ({ drawn, time }: Pick<LevelBlock, "drawn" | "time">): number => drawn?.year ?? new Date(time * 1000).getUTCFullYear();
