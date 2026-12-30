// The little of a saved game that the first screen shows. Apart from src/save.ts, which brings half of the story along.
import { RIDES, type RideId } from "./rides.ts";

/** Where a game is kept in this browser. */
export const SAVE_KEY = "probably-nothing-2";

/** Whether there is such a ride in this version. */
export const isRide = (value: unknown): value is RideId => (RIDES as readonly unknown[]).includes(value);
/** The same without the last morning, which goes over one of them again and is saved as `finished`. */
export const isRideOfStory = (value: unknown): value is Exclude<RideId, "morning"> => isRide(value) && value !== "morning";

/** As if nobody had ever been here. The page has to begin again afterwards. */
export function forgetEverything(): void {
  try {
    localStorage.removeItem(SAVE_KEY);
  } catch {
    // Private browsing or a sandbox: there is nothing to forget.
  }
}

export interface LastTime {
  completed: string[];
  cards: number;
  boxes: number;
}

/** Null for somebody who has never been in the room. */
export function lastTime(): LastTime | null {
  let stored: Record<string, unknown>;
  try {
    stored = (JSON.parse(localStorage.getItem(SAVE_KEY) ?? "{}") as Record<string, unknown> | null) ?? {};
  } catch {
    // Private browsing, a sandbox, or half a save.
    return null;
  }
  const list = (field: string): string[] => {
    const value = stored[field];
    return Array.isArray(value) ? [...new Set(value.filter((entry) => typeof entry === "string"))] : [];
  };
  const [completed, cards, boxes] = [list("completed").filter(isRideOfStory), list("cards").length, list("boxes").length];
  return list("heard").includes("wake") || completed.length + cards + boxes > 0 ? { completed, cards, boxes } : null;
}
