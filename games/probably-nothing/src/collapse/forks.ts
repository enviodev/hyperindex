import type { RideId } from "../together/lamp-list.ts";
import type { CardId } from "./cards.ts";

/** Where a card was got, for anybody who would like to go and get it. */
export type Fork = { room: "tin" | "rubber" } | { ride: RideId; hall: number };
/** Null: there is no going back to it from its clip, or it would never be over. */
export const FORKS: Record<CardId, Fork | null> = {
  tin: { room: "tin" },
  rubber: { room: "rubber" },
  cats: { ride: "kitties", hall: 24 },
  yams: { ride: "defi", hall: 13 },
  twins: { ride: "merge", hall: 23 },
  doorman: { ride: "letters", hall: 13 },
  robot: { ride: "head", hall: 29 },
  words: null,
  snooze: { ride: "locks", hall: 0 },
  "stayed-up": null,
};

/** Where the biggest tag on a card leads. Saved, so nothing in it may change its name. */
export type WayBack =
  | { to: "room"; beside: "tin" | "rubber" | null; isVisit?: boolean }
  /** The wall with the twelve plates, in the dark. */
  | { to: "wall" }
  | { to: "ride"; ride: string; hall: number; isVisit?: boolean };

/** Enough to see the wrong thing coming. */
const HALLS_BEFORE = 2;
export const beforeHall = (hall: number): number => Math.max(0, hall - HALLS_BEFORE);
export function wayBackTo(card: CardId): WayBack | null {
  const fork = FORKS[card];
  if (!fork) return null;
  return "room" in fork ? { to: "room", beside: fork.room } : { to: "ride", ride: fork.ride, hall: beforeHall(fork.hall) };
}
