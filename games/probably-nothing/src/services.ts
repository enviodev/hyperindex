import type * as THREE from "three";
import type { Backend } from "./data/backend.ts";
import type { GameAudio } from "./engine/audio.ts";
import type { Gfx } from "./engine/gfx.ts";
import type { Input } from "./engine/input.ts";
import type { Voices } from "./engine/voices.ts";
import type { Save } from "./save.ts";
import { isStill, setStill, type Settings } from "./settings.ts";
import type { Talk } from "./story/talk.ts";
import type { Together } from "./together/together.ts";
import type { CueCard } from "./world/cue-card.ts";

/** What every place in the game shares. */
export interface Services {
  gfx: Gfx;
  input: Input;
  audio: GameAudio;
  voices: Voices;
  talk: Talk;
  /** Where what is said can be read. Every place has it in its scene. */
  cueCard: CueCard;
  backend: Backend;
  save: Save;
  /** What can be sent to a friend, and where a link leads. */
  together: Together;
  /** Something faint for metal to reflect. */
  environment: THREE.Texture;
}

/** Everything sounds and looks as somebody has just chosen, or as they did before. */
export function applySettings({ gfx, audio, cueCard, save: { data } }: Pick<Services, "gfx" | "audio" | "cueCard" | "save">, change: Partial<Settings>): void {
  audio.setVolume(data.music, data.effects, data.voices);
  // Only then: a picture that has been chosen by hand is never made plainer by itself.
  if (change.quality !== undefined) gfx.choose(change.quality);
  gfx.hasSoftBackground = data.hasSoftBackground;
  setStill(data.isStill);
  cueCard.isStill = isStill();
}

/** One place: a ride, the cabin, or outside. */
export interface Place {
  readonly scene: THREE.Scene;
  update(dt: number): void;
  /** Right after each picture, for whoever draws on it or keeps it. */
  afterPicture?(dt: number): void;
  dispose(): void;
}
