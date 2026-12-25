// The little of a saved game that the first screen shows. Apart from src/save.ts, which brings half of the story along.

/** Where a game is kept in this browser. */
export const SAVE_KEY = "probably-nothing-2";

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
    return Array.isArray(value) ? value.filter((entry) => typeof entry === "string") : [];
  };
  const [completed, cards, boxes] = [list("completed"), list("cards").length, list("boxes").length];
  return list("heard").includes("wake") || completed.length + cards + boxes > 0 ? { completed, cards, boxes } : null;
}
