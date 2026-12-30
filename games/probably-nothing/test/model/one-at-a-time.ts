import { AFTER_WORDS, BEFORE_STORY, type Begun, type Kind, KINDS, type OneAtATime, REST } from "../../src/engine/one-at-a-time.ts";
import { type Recorder, recordRide, type SaidLine } from "./recording.ts";
import type { World } from "./world.ts";

/** What the referee let begin on a ride, by the clock of its recording, and what was told meanwhile. */
export interface Watched {
  place: OneAtATime["place"];
  begun: readonly Begun[];
  /** Seconds at which a hand took hold of something. */
  touches: readonly number[];
  lines: readonly Pick<SaidLine, "kind" | "text" | "from" | "seconds" | "stoppedAt">[];
}
/** Seconds that they ask for. */
const LASTS = { least: 0.6, most: 3 };
/** Half a picture: both clocks go by pictures. */
const SLACK = 1 / 60;

/** Everybody who may ever ask does so in every picture of a ride, and never gets enough. */
export async function rideWithGreedy(world: World, playing: Recorder, each?: Recorder["each"]): Promise<Watched & { refused: OneAtATime["refused"]; isOver: boolean }> {
  const kinds = Object.keys(KINDS) as Kind[];
  let [picture, startsAt] = [0, 0];
  let attention!: OneAtATime;
  const { lines, touched, isOver } = await recordRide(world, {
    ...playing,
    put(_, ride) {
      attention = ride.attention;
      const { update } = attention;
      attention.update = (dt, now) => {
        update.call(attention, dt, now);
        picture++;
        for (const at of kinds.keys()) {
          const kind = kinds[(at + picture) % kinds.length]!;
          attention.asks({ kind, id: `${kind} ${ride.hallIndex}`, seconds: LASTS.least + (((picture * 7 + at) % 10) / 10) * (LASTS.most - LASTS.least) });
        }
      };
    },
    each: (now) => {
      startsAt = now.second - attention.second;
      each?.(now);
    },
  });
  const { begun, refused, place } = attention;
  return { place, begun: begun.map((one) => ({ ...one, second: one.second + startsAt, ends: one.ends + startsAt })), touches: touched.map(({ second }) => second), lines, refused, isOver };
}

/** Everything that began when it shouldn't have. A remark is about what the player has just done, and may come at any time. */
export function outOfTurn({ place, begun, touches, lines }: Watched): string[] {
  const rest = REST[place];
  const faults: string[] = [];
  for (const [i, { id, kind: what, second, ends }] of begun.entries()) {
    const before = begun[i - 1];
    if (before && second < before.ends - SLACK) faults.push(`${id} begins while ${before.id} is still on, at ${second.toFixed(1)} s`);
    else if (before && second - before.ends < rest - SLACK) faults.push(`${id} begins ${(second - before.ends).toFixed(1)} s after ${before.id}, at ${second.toFixed(1)} s`);
    // The picture of the story has no time to lose, and only has to let the hand finish.
    const calm = what === "story-once" ? 0 : rest;
    for (const touch of touches) {
      if (second < touch - SLACK && ends > touch + SLACK) faults.push(`${id} goes on after a hand took something, at ${touch.toFixed(1)} s`);
      else if (second > touch - SLACK && second - touch < calm - SLACK) faults.push(`${id} begins ${(second - touch).toFixed(1)} s after a hand took something, at ${second.toFixed(1)} s`);
    }
    for (const { kind, text, from, seconds, stoppedAt } of lines) {
      const saidUntil = Math.min(from + seconds, stoppedAt ?? Infinity);
      if (kind === "remark" || ends <= from - BEFORE_STORY + SLACK || second >= saidUntil + AFTER_WORDS.story - SLACK) continue;
      faults.push(`${id}, from ${second.toFixed(1)} to ${ends.toFixed(1)} s, is too near to "${text}", from ${from.toFixed(1)} to ${saidUntil.toFixed(1)} s`);
    }
  }
  return faults;
}
