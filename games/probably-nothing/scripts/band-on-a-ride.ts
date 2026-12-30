// A ride as the band hears it, without the ride: when there is a new hall, when somebody speaks, and when the wagon stands.
import { Band, type Hears, type Score, type Silence, type Sounding, type Voice, WORDS_COME_AFTER } from "../src/engine/score.ts";

export interface Drive {
  /** When each hall begins, from the first. */
  halls: readonly { starts: number; seed: string }[];
  /** The halls that have a scene, in order. */
  scenes: readonly number[];
  /** From the first word to the last. */
  lines: readonly { from: number; to: number; bandStops?: boolean }[];
  stands: readonly { from: number; to: number }[];
  seconds: number;
}
export interface Heard {
  notes: Sounding[];
  silences: Silence[];
}
interface Page {
  /** Seconds between two pictures. */
  picture?: number;
  /** Seconds that notes are handed out ahead of time. As in audio.ts, while nothing loads. */
  ahead?: number;
  /** While the page does nothing. */
  standsStill?: (second: number) => boolean;
}
export const PICTURE = 1 / 30;
export const AHEAD = 1.2;
/** Of quiet after the last word, as in talk.ts. */
const REST_SECONDS = 3.5;

/** What is really heard: what was taken back isn't in it. */
export function heardOn(drive: Drive, score: Score, { picture = PICTURE, ahead = AHEAD, standsStill = () => false }: Page = {}): Heard {
  const band = new Band(score, { scenes: drive.scenes, starts: 0.1 });
  let notes: Sounding[] = [];
  const silences: Silence[] = [];
  for (let now = 0; now < drive.seconds; now += picture) {
    if (standsStill(now)) continue;
    const { notes: handed, takesBackFrom, silence } = band.next(now, now + ahead, hearsAt(drive, now, picture));
    if (takesBackFrom !== null) notes = notes.filter(({ starts }) => starts < takesBackFrom);
    if (silence) {
      silences.push(silence);
      notes = notes.filter(({ part, starts }) => starts < silence.from || (silence.parts === "tune" && part !== "tune"));
    }
    notes.push(...handed);
  }
  // What was handed out for after the end belongs to nobody.
  return { notes: notes.filter(({ starts }) => starts < drive.seconds).sort((one, other) => one.starts - other.starts), silences };
}
function hearsAt({ halls, lines, stands }: Drive, now: number, picture: number): Hears {
  // In the last picture that is early enough.
  const line = lines.findLast(({ from }) => from - WORDS_COME_AFTER - picture < now);
  const since = line ? now - line.to : Infinity;
  const voice: Voice = since < 0 ? "speaks" : since < REST_SECONDS ? "rests" : "free";
  const hall = Math.max(0, halls.findLastIndex(({ starts }) => starts <= now));
  return { voice, ...(line?.bandStops ? { bandStops: true } : {}), hall, seed: halls[hall]!.seed, isStanding: stands.some(({ from, to }) => now >= from && now < to) };
}
