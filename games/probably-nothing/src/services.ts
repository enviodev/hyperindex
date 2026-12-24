import type * as THREE from "three";
import type { Backend } from "./data/backend.ts";
import type { GameAudio } from "./engine/audio.ts";
import type { Gfx } from "./engine/gfx.ts";
import type { Input } from "./engine/input.ts";
import type { Voices } from "./engine/voices.ts";
import type { Save } from "./save.ts";
import type { Talk } from "./story/talk.ts";
import type { Together } from "./together/together.ts";

/** What every place in the game shares. */
export interface Services {
  gfx: Gfx;
  input: Input;
  audio: GameAudio;
  voices: Voices;
  talk: Talk;
  backend: Backend;
  save: Save;
  /** Other people: lamps in links, postcards and company on the line. */
  together: Together;
  /** Something faint for metal to reflect. */
  environment: THREE.Texture;
}

/** One place: a ride, the cabin, or outside. */
export interface Place {
  readonly scene: THREE.Scene;
  update(dt: number): void;
  dispose(): void;
}
