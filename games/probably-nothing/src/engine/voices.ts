import { CAST } from "../story/cast.ts";
import { voiceKey } from "../story/lines.ts";
import type { Line } from "../story/script.ts";
import type { GameAudio } from "./audio.ts";
import { download } from "./download.ts";

type Cue = [start: number, length: number];
type Index = Record<string, Record<string, Cue>>;
/** Milliseconds until a line is only shown. */
const WAITS_FOR_VOICE = 1500;

/** Finds and plays the recording of a line. A line without one still gets the time it takes to read. */
export class Voices {
  private readonly audio: GameAudio;
  private index: Promise<Index | null> | null = null;
  private readonly reels = new Map<string, Promise<AudioBuffer | null>>();
  constructor(audio: GameAudio) {
    this.audio = audio;
    void this.whereLinesAre();
  }

  /** Null while the line is down. The next to ask tries again. */
  private whereLinesAre(): Promise<Index | null> {
    return (this.index ??= download("./audio/voices.json").then((response) => (response.ok ? response.json() : {})).catch(() => (this.index = null)));
  }
  private async reel(name: string): Promise<AudioBuffer | null> {
    let reel = this.reels.get(name);
    if (!reel) {
      reel = download(`./audio/${name}.mp3`)
        .then(async (response) => (response.ok ? this.audio.context.decodeAudioData(await response.arrayBuffer()) : null))
        .catch(() => {
          this.reels.delete(name);
          return null;
        });
      this.reels.set(name, reel);
    }
    return reel;
  }
  /** Starts to load the reels that are about to be needed and lets go of the rest. Nobody waits for them: whatever is said can be read as well. */
  prepare(...names: string[]): void {
    for (const name of [...this.reels.keys()]) if (!names.includes(name) && name !== "cabin") this.reels.delete(name);
    for (const name of names) void this.reel(name);
  }

  /** Starts a line. Resolves once it is playing, or once its voice has kept everybody waiting, with how long it lasts. */
  async say([who, text]: Line, pan: number): Promise<{ seconds: number; stop: () => void }> {
    const found = await Promise.race([this.find(voiceKey(who, text)), new Promise<null>((done) => setTimeout(done, WAITS_FOR_VOICE, null))]);
    if (!found) return { seconds: 1 + text.length * 0.055, stop: () => {} };
    const { reel, cue: [start, seconds] } = found;
    return { seconds, stop: this.audio.speak(reel, start, seconds, CAST[who].device, pan) };
  }
  private async find(key: string): Promise<{ reel: AudioBuffer; cue: Cue } | null> {
    const [name, cues] = Object.entries((await this.whereLinesAre()) ?? {}).find(([, there]) => there[key]) ?? [];
    const reel = name && (await this.reel(name));
    return reel ? { reel, cue: cues![key]! } : null;
  }
}
