import type { RideId } from "../together/lamp-list.ts";
import type { CardId } from "./cards.ts";

/** Where a card was got, for anybody who would like to go and get it. */
export type Fork = { room: "tin" | "rubber" } | { ride: RideId; hall: number };
/** Null: there is no going back to it from its clip, or it would never be over. */
export const FORKS = {
  tin: { room: "tin" },
  rubber: { room: "rubber" },
  cats: { ride: "kitties", hall: 27 },
  yams: { ride: "defi", hall: 31 },
  twins: { ride: "merge", hall: 22 },
  doorman: { ride: "letters", hall: 11 },
  robot: { ride: "head", hall: 15 },
  words: null,
  snooze: { ride: "locks", hall: 2 },
  /** Straight to the end of the line. */
  "stayed-up": { ride: "morning", hall: 20 },
} satisfies Record<CardId, Fork | null>;

/** Where the biggest tag on a card leads. Saved, so nothing in it may change its name. */
export type WayBack =
  | { to: "room"; beside: "tin" | "rubber" | null; isVisit?: boolean }
  /** The wall with the twelve plates, in the dark. */
  | { to: "wall" }
  | { to: "ride"; ride: string; hall: number; isVisit?: boolean };

/** Enough to see the wrong thing coming. */
const HALLS_BEFORE = 2;
export const beforeHall = (hall: number): number => Math.max(0, hall - HALLS_BEFORE);

/** These would give the story away. They open once the player has been there. */
const SPOILS: readonly RideId[] = ["head", "locks", "morning"];
export const spoils = (ride: RideId, completed: readonly string[]): boolean => SPOILS.includes(ride) && !completed.includes(ride === "morning" ? "locks" : ride);

/** How far somebody has got: the rides they have ridden, and what can bring the room down now. */
export interface Been {
  completed: readonly string[];
  tempts: ReadonlySet<CardId>;
}
/** Where a card on the string leads, or null when it can't lead anywhere yet. A ride that hasn't had its turn is only visited. */
export function wayBackTo(card: CardId, { completed, tempts }: Been): WayBack | null {
  const fork: Fork | null = FORKS[card];
  if (!fork) return null;
  if ("room" in fork) return tempts.has(card) ? { to: "room", beside: fork.room } : null;
  if (spoils(fork.ride, completed)) return null;
  return { to: "ride", ride: fork.ride, hall: beforeHall(fork.hall), ...(!completed.includes(fork.ride) && { isVisit: true }) };
}
