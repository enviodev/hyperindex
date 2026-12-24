import type { CardId } from "./collapse/cards.ts";
import type { WayBack } from "./collapse/forks.ts";
import type { Quality } from "./engine/gfx.ts";

const KEY = "probably-nothing-2";

export interface SaveData {
  /** Chapters ridden to the end, in order. */
  completed: string[];
  /** Chapters whose question has the right indexer on it. */
  answered: string[];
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
  /** Words on the picture as well as on the paper. */
  captions: boolean;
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
  /** Asked the machine something that wasn't on anybody's list. */
  hasAsked: boolean;
  /** A card that nobody has answered yet: a closed tab comes back to it, and so to the way back. */
  showing: { card: CardId; back: WayBack } | null;
}

const EMPTY: SaveData = {
  completed: [], answered: [], heard: [],
  read: 0, halls: 0, indexers: 0, eventsIndexed: 0,
  finished: false, music: 0.7, effects: 0.8, voices: 0.9, captions: false, quality: null,
  catchRadius: 0.35, byHand: [], keepsakes: [], cards: [], stamps: [], hasAsked: false, showing: null,
};

/** Said once, however often somebody starts again. */
const ONCE_EVER = ["first-card", "back-up", "stayed-up"];

/** Kept in this browser. Self-custody. */
export class Save {
  data: SaveData = structuredClone(EMPTY);
  constructor() {
    try {
      const stored = localStorage.getItem(KEY);
      if (stored) this.data = { ...this.data, ...JSON.parse(stored) };
    } catch {
      // Private browsing, or a sandbox. The game plays the same without it.
    }
  }
  write(): void {
    try {
      localStorage.setItem(KEY, JSON.stringify(this.data));
    } catch {
      // As above.
    }
  }
  /** Forgets the story and keeps the settings. */
  reset(): void {
    const { music, effects, voices, captions, quality } = this.data;
    this.data = { ...structuredClone(EMPTY), music, effects, voices, captions, quality };
    this.write();
  }
  /** From the beginning, for somebody who has been here: their cards, their score, their shelf and their settings stay. */
  startAgain(): void {
    this.data = { ...this.data, completed: [], answered: [], heard: this.data.heard.filter((scene) => ONCE_EVER.includes(scene)), finished: false, showing: null };
    this.write();
  }
  get started(): boolean {
    return this.data.heard.length > 0;
  }
}
