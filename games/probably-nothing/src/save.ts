import { type CardId, CARDS } from "./collapse/cards.ts";
import type { WayBack } from "./collapse/forks.ts";
import type { Quality } from "./engine/gfx.ts";
import { isNoticed, type Noticed } from "./story/quorum-has-read-you.ts";
import { RIDES } from "./together/lamp-list.ts";

const KEY = "probably-nothing-2";

/** A right answer, and what it took to get it. */
export interface Found {
  /** A decimal string, because it may be a BigInt. */
  answer: string;
  blocks: number;
  milliseconds: number;
}
const isFound = (value: unknown): value is Found => {
  const { answer, blocks, milliseconds } = (value ?? {}) as Record<string, unknown>;
  return typeof answer === "string" && /^-?\d+$/.test(answer) && Number.isInteger(blocks) && Number.isFinite(milliseconds);
};

export interface SaveData {
  /** Chapters ridden to the end, in order. */
  completed: string[];
  /** Chapters whose question has the right indexer on it. */
  answered: string[];
  /** What the player's own runs found, by chapter. A recorded run isn't theirs. */
  found: Partial<Record<string, Found>>;
  /** Scenes in the cabin that have been played. */
  heard: string[];
  read: number;
  halls: number;
  indexers: number;
  eventsIndexed: number;
  finished: boolean;
  music: number;
  effects: number;
  voices: number;
  /** What is said comes up on a card as well. */
  cueCard: boolean;
  quality: Quality | null;
  /** Metres from a socket that count as in it. */
  catchRadius: number;
  /** Jobs in which the player did something themselves. */
  byHand: string[];
  /** Chapters whose keepsake is on its shelf. */
  keepsakes: string[];
  /** What has fallen down so far, and the one time that it didn't, in the order it was found. */
  cards: CardId[];
  /** Rides on which Ines's envelope was read. */
  stamps: string[];
  /** Rides on which the thing that doesn't match the rest was found. */
  oddOnes: string[];
  /** Asked the machine something that wasn't on anybody's list. */
  hasAsked: boolean;
  /** A card that nobody has answered yet: a closed tab comes back to it, and so to the way back. */
  showing: { card: CardId; back: WayBack } | null;
  /** What Quorum reads out in the dark. It is never sent anywhere, and is gone once the player has torn it up. */
  noticed: Noticed | null;
}

const EMPTY: SaveData = {
  completed: [], answered: [], found: {}, heard: [],
  read: 0, halls: 0, indexers: 0, eventsIndexed: 0,
  finished: false, music: 0.7, effects: 0.8, voices: 0.9, cueCard: true, quality: null,
  catchRadius: 0.35, byHand: [], keepsakes: [], cards: [], stamps: [], oddOnes: [], hasAsked: false, showing: null, noticed: null,
};

/** Said once, however often somebody starts again. */
const ONCE_EVER = ["first-card", "back-up", "on-the-string", "stayed-up"];

const isCard = (value: unknown): value is CardId => CARDS.some(({ id }) => id === value);
const isWayBack = (value: unknown): value is WayBack => {
  const { to, beside, ride, hall } = (value ?? {}) as Record<string, unknown>;
  if (to === "room") return beside === null || beside === "tin" || beside === "rubber";
  return to === "wall" || (to === "ride" && (RIDES as readonly unknown[]).includes(ride) && Number.isInteger(hall) && (hall as number) >= 0);
};
/** What a field has to look like, where it is more than being of the same kind as in an empty save. */
const LOOKS_RIGHT: { [Field in keyof SaveData]?: (value: unknown) => boolean } = {
  found: (value) => typeof value === "object" && value !== null && Object.values(value).every(isFound),
  quality: (value) => value === null || value === "low" || value === "medium" || value === "high",
  noticed: (value) => value === null || isNoticed(value),
  showing: (value) => value === null || (isCard((value as SaveData["showing"])!.card) && isWayBack((value as SaveData["showing"])!.back)),
};
type Stored = Partial<Record<string, unknown>>;
/** Whatever of it this version understands. A newer one may have written it, or somebody with a text editor. */
function understood(stored: Stored): SaveData {
  const fields = (Object.keys(EMPTY) as (keyof SaveData)[]).map((field) => {
    const [empty, value] = [EMPTY[field], stored[field]];
    if (Array.isArray(empty)) return [field, Array.isArray(value) ? value.filter(field === "cards" ? isCard : (entry) => typeof entry === "string") : []];
    const isRight = LOOKS_RIGHT[field] ?? ((given: unknown) => typeof given === typeof empty && !Number.isNaN(given));
    return [field, value !== undefined && isRight(value) ? value : empty];
  });
  return structuredClone(Object.fromEntries(fields)) as SaveData;
}

/** Kept in this browser. Self-custody. */
export class Save {
  readonly data: SaveData;
  /** What was in the drawer when this tab last looked. Another tab may have been there since. */
  private known: SaveData;
  constructor() {
    this.data = understood(this.look());
    this.known = structuredClone(this.data);
  }
  private look(): Stored {
    try {
      const stored: unknown = JSON.parse(localStorage.getItem(KEY) ?? "{}");
      return typeof stored === "object" && stored !== null ? (stored as Stored) : {};
    } catch {
      // Private browsing, a sandbox, or half a save. The game plays the same without it.
      return {};
    }
  }
  /** Lays what this tab has changed over what is there now, so that two tabs don't undo each other. */
  write(): void {
    const { data, known } = this;
    const stored = this.look();
    // From a drawer that forgets, there is nothing to lay it over.
    const isThere = Object.keys(stored).length > 0;
    const there = understood(stored);
    const next: Stored = { ...stored };
    for (const field of Object.keys(EMPTY) as (keyof SaveData)[]) {
      const [mine, before] = [data[field], known[field]];
      if (Array.isArray(mine) && isThere) {
        const [now, then] = [mine as string[], before as string[]];
        // Also what this version has never heard of stays.
        const kept = (Array.isArray(stored[field]) ? (stored[field] as string[]) : []).filter((entry) => now.includes(entry) || !then.includes(entry));
        next[field] = [...kept, ...now.filter((entry) => !then.includes(entry) && !kept.includes(entry))];
      } else next[field] = isThere && JSON.stringify(mine) === JSON.stringify(before) ? there[field] : mine;
    }
    try {
      localStorage.setItem(KEY, JSON.stringify(next));
    } catch {
      // As above.
    }
    Object.assign(data, understood(next));
    this.known = structuredClone(data);
  }
  /** Forgets the story and keeps the settings. */
  reset(): void {
    const { music, effects, voices, cueCard, quality } = this.data;
    Object.assign(this.data, structuredClone(EMPTY), { music, effects, voices, cueCard, quality });
    try {
      localStorage.removeItem(KEY);
    } catch {
      // As above.
    }
    this.write();
  }
  /** From the beginning, for somebody who has been here: their cards, their score, their shelf and their settings stay. */
  startAgain(): void {
    Object.assign(this.data, { completed: [], answered: [], found: {}, heard: this.data.heard.filter((scene) => ONCE_EVER.includes(scene)), finished: false, showing: null, noticed: null });
    this.write();
  }
  /** They have been in the room. A card alone says only that a friend's link was opened. */
  get started(): boolean {
    return this.data.heard.some((scene) => !ONCE_EVER.includes(scene));
  }
}
