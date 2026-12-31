import type { RideId } from "../together/rides.ts";
import type { CardId } from "./cards.ts";
import { type Fork, FORKS } from "./forks.ts";

/** The halls of a ride that the player has brought down. They stand again, and it shows: see `mend` in src/world/looks.ts. The cards are what remembers it, so nothing else is saved. */
export const mendedHalls = (ride: RideId, cards: readonly CardId[]): readonly number[] =>
  cards.flatMap((card) => {
    const fork: Fork | null = FORKS[card];
    return fork && "ride" in fork && fork.ride === ride ? [fork.hall] : [];
  });
