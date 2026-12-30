import type { CardId } from "../../collapse/cards.ts";

/** Metres into its hall that each of them stands, on the right. The halls are the forks'. */
export const TEMPTING_INTO = { cats: 8, yams: 8, twins: 7.3, doorman: 9, robot: 6.4, snooze: 3.2 } as const satisfies Partial<Record<CardId, number>>;
/** An alarm clock that looks like the one in locks, and brings nothing down. */
export const BIG_SWITCH = { hall: 0, into: 9.4, side: 1, x: 1.62 } as const;
