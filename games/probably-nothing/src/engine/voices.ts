import { CAST } from "../story/cast.ts";
import { voiceKey } from "../story/lines.ts";
import type { Line } from "../story/script.ts";
import type { GameAudio } from "./audio.ts";

type Index = Record<string, Record<string, [start: number, length: number]>>;

/** Finds and plays the recording of a line. A line without one still gets the time it takes to read. */
export class Voices {
  private readonly audio: GameAudio;
  private readonly index: Promise<Index>;
  private readonly reels = new Map<string, Promise<AudioBuffer | null>>();
  constructor(audio: GameAudio) {
    this.audio = audio;
    this.index = fetch("./audio/voices.json").then((response) => (response.ok ? response.json() : {})).catch(() => ({}));
  }

  private async reel(name: string): Promise<AudioBuffer | null> {
    let reel = this.reels.get(name);
    if (!reel) {
      reel = fetch(`./audio/${name}.mp3`)
        .then(async (response) => (response.ok ? this.audio.context.decodeAudioData(await response.arrayBuffer()) : null))
        .catch(() => null);
      this.reels.set(name, reel);
    }
    return reel;
  }
  /** Loads the reels that are about to be needed and lets go of the rest. */
  async prepare(...names: string[]): Promise<void> {
    for (const name of [...this.reels.keys()]) if (!names.includes(name) && name !== "cabin") this.reels.delete(name);
    await Promise.all(names.map((name) => this.reel(name)));
  }

  /** Starts a line. Resolves once it is playing, with how long it lasts. */
  async say([who, text]: Line, pan: number): Promise<{ seconds: number; stop: () => void }> {
    const key = voiceKey(who, text);
    for (const [name, cues] of Object.entries(await this.index)) {
      const cue = cues[key];
      if (!cue) continue;
      const reel = await this.reel(name);
      if (!reel) break;
      return { seconds: cue[1], stop: this.audio.speak(reel, cue[0], cue[1], CAST[who].device, pan) };
    }
    return { seconds: 1 + text.length * 0.055, stop: () => {} };
  }
}
