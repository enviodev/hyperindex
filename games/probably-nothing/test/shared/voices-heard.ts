import { readFileSync } from "node:fs";
import * as webAudio from "node-web-audio-api";
import type { RecordedRun } from "../../shared/recording.ts";
import { GameAudio } from "../../src/engine/audio.ts";
import { USUAL, volumesOf } from "../../src/settings.ts";
import { CAST, type Speaker } from "../../src/story/cast.ts";
import { everyRecording, voiceKey } from "../../src/story/lines.ts";
import { hear, loudnessOf, peakOf, RATE } from "../heard.ts";

const read = <T>(path: string): T => JSON.parse(readFileSync(new URL(`../../public/${path}`, import.meta.url), "utf8"));
const cues = read<Record<string, Record<string, [start: number, seconds: number]>>>("audio/voices.json");
const answers = Object.fromEntries(Object.entries(read<Record<string, RecordedRun>>("data/indexers.json")).map(([id, run]) => [id, run.frames.at(-1)![3]]));

export interface SpokenLine {
  reel: string;
  who: Speaker;
  text: string;
  start: number;
  seconds: number;
}
const LINES: readonly SpokenLine[] = everyRecording(answers).flatMap(({ reel, who, text }) => {
  // What has no voice yet is test/recordings.test.ts's to say.
  const cue = cues[reel]?.[voiceKey(who, text)];
  return cue ? [{ reel, who, text, start: cue[0], seconds: cue[1] }] : [];
});
export const REELS: readonly string[] = [...new Set(LINES.map(({ reel }) => reel))];
export const linesOf = (name: string): SpokenLine[] => LINES.filter(({ reel }) => reel === name);

const reels = new Map<string, Promise<AudioBuffer>>();
export function reelOf(name: string): Promise<AudioBuffer> {
  let reel = reels.get(name);
  if (!reel) {
    const { buffer } = Uint8Array.from(readFileSync(new URL(`../../public/audio/${name}.mp3`, import.meta.url)));
    reels.set(name, (reel = new webAudio.OfflineAudioContext(2, 1, RATE).decodeAudioData(buffer) as unknown as Promise<AudioBuffer>));
  }
  return reel;
}

/** Between two lines, and at the beginning. */
const REST = 0.5;
/** So many at a time: the library is slower the more there is. */
const TOGETHER = 12;
/** Each line at the usual settings in the hall of the first ride, with nothing else: how loud it is in LUFS, and its highest sample in dBFS. */
export async function said(lines: readonly SpokenLine[]): Promise<(SpokenLine & { whole: number; peak: number })[]> {
  const all: (SpokenLine & { whole: number; peak: number })[] = [];
  for (let first = 0; first < lines.length; first += TOGETHER) {
    const some = lines.slice(first, first + TOGETHER);
    const from = some.map((_, i) => REST + some.slice(0, i).reduce((sum, { seconds }) => sum + seconds + REST, 0));
    const buffers = await Promise.all(some.map(({ reel }) => reelOf(reel)));
    const heard = await hear(GameAudio, from.at(-1)! + some.at(-1)!.seconds + REST, (audio, at) => {
      audio.setVolume(...volumesOf(USUAL));
      audio.setRoom("nursery");
      for (const [i, { who, start, seconds }] of some.entries()) at(from[i]!, () => audio.speak(buffers[i]!, start, seconds, CAST[who].device, 0));
    });
    for (const [i, line] of some.entries()) {
      const its = heard.map((samples) => samples.slice(from[i]! * RATE, (from[i]! + line.seconds + 0.1) * RATE));
      all.push({ ...line, whole: loudnessOf(its).whole, peak: peakOf(its) });
    }
  }
  return all;
}
