import type { CardId } from "../../collapse/cards.ts";

/** Metres into its hall that each of them stands, on the right. The halls are the forks'. */
export const TEMPTING_INTO = { cats: 8, yams: 8, twins: 7.3, doorman: 9, robot: 6.4, snooze: 3.2 } as const satisfies Partial<Record<CardId, number>>;
