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
}

const EMPTY: SaveData = {
  completed: [], answered: [], heard: [],
  read: 0, halls: 0, indexers: 0, eventsIndexed: 0,
  finished: false, music: 0.7, effects: 0.8, voices: 0.9, captions: false, quality: null,
  catchRadius: 0.35, byHand: [], keepsakes: [],
};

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
  get started(): boolean {
    return this.data.heard.length > 0;
  }
}
