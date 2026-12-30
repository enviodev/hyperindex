// The band on real rides: with the halls, the lines and the stops that each player really has.
import { expect, test } from "vitest";
import { type Drive, heardOn } from "../../scripts/band-on-a-ride.ts";
import { SCORES, type Sounding, turnOf } from "../../src/engine/score.ts";
import { STORY } from "../../src/story/script.ts";
import { play, type Player } from "./play.ts";
import { openWorld } from "./world.ts";

type RideId = keyof typeof SCORES;
const rides = Object.keys(SCORES) as RideId[];
const players: Player[] = ["does it", "only looks", "hurries on"];
/** Seconds without tune around a word, and the longest without any note. */
const LIMITS = { beforeWord: 0.1, afterWord: 0.5, hole: 4 };
const opening = openWorld();

async function driven(id: RideId, player: Player): Promise<Drive> {
  const world = await opening;
  const [began, said] = [world.second, world.spoken.length];
  const ride = await world.ride(id);
  const { blocks } = await world.services.backend.level(id);
  const halls: Drive["halls"][number][] = [];
  const stands: { from: number; to: number }[] = [];
  await play(world, ride, player, { each: () => {
    const now = world.second - began;
    if (ride.hallIndex >= halls.length) halls.push({ starts: now, seed: blocks[ride.hallIndex]!.hash });
    if (ride.speed !== 0) return;
    const last = stands.at(-1);
    if (last && now - last.to < 0.05) last.to = now;
    else stands.push({ from: now, to: now });
  } });
  ride.dispose();
  world.services.talk.hush();
  // Lines that follow each other in one breath are one.
  const lines: { from: number; to: number }[] = [];
  for (const { second, seconds } of world.spoken.slice(said)) {
    const [from, last] = [second - began, lines.at(-1)];
    if (last && from - last.to < 0.5) last.to = from + seconds;
    else lines.push({ from, to: from + seconds });
  }
  return { halls, lines, stands, scenes: STORY[id].ride.filter(({ about }) => about === "scene").map(({ hall }) => hall), seconds: world.second - began };
}

function wrongWith(lines: Drive["lines"], notes: readonly Pick<Sounding, "part" | "starts">[]): string[] {
  const over = notes.filter(({ part, starts }) => part === "tune" && lines.some(({ from, to }) => starts > from - LIMITS.beforeWord && starts < to + LIMITS.afterWord));
  const holes = notes.slice(1).filter(({ starts }, i) => starts - notes[i]!.starts > LIMITS.hole);
  return [...over.map(({ starts }) => `tune over a voice at ${starts.toFixed(2)}`), ...holes.map(({ starts }) => `a hole until ${starts.toFixed(2)}`)];
}
/** What of its twist somebody hears who really rides. */
const HEARS_TWIST: Record<RideId, (drive: Drive, notes: readonly Sounding[]) => boolean> = {
  // At least three sizes of what is known, and all of a bar in the end.
  genesis: ({ halls }, notes) => {
    const lead = notes.filter(({ part, plays }) => part === "tune" && plays === "tine");
    let inARow = 0;
    const tries = lead.map(({ at, starts }, i) => ({ starts, size: (inARow = i > 0 && at > lead[i - 1]!.at ? inARow + 1 : 1) }));
    const sizes = halls.map(({ starts }, i) => Math.max(0, ...tries.filter((attempt) => attempt.starts >= starts && attempt.starts < (halls[i + 1]?.starts ?? Infinity)).map(({ size }) => size)));
    return new Set(sizes.filter(Boolean)).size >= 3 && Math.max(...sizes) >= 5;
  },
  // Three in the queue, and then two at once.
  kitties: ({ halls, scenes }, notes) => {
    const turns = halls[turnOf(SCORES.kitties, scenes)]!.starts;
    const sides = (from: number, to: number) => new Set(notes.filter(({ part, starts }) => part === "tune" && starts >= from && starts < to).map(({ side }) => side)).size;
    return sides(0, turns) === 3 && sides(turns + 2.2, Infinity) === 2;
  },
  peg: (_drive, notes) => Math.min(...notes.slice(-8).map(({ midi, degree, octave }) => midi - octave * 12 - SCORES.peg.scale[((degree % 7) + 7) % 7]! - 12 * Math.floor(degree / 7) - SCORES.peg.root)) === -2,
};

test.each(rides.flatMap((id) => players.map((player) => [id, player] as const)))("in %s nothing is played over a voice, there is no hole, and somebody who %s hears what the ride does with the tune", async (id, player) => {
  const drive = await driven(id, player);
  const { notes } = heardOn(drive, SCORES[id]);
  expect({ wrong: wrongWith(drive.lines, notes), hearsTwist: HEARS_TWIST[id](drive, notes) }).toEqual({ wrong: [], hearsTwist: true });
});

test("this judge sees a note in the middle of a line and one a little too close, and lets a small thing pass", () => {
  const lines = [{ from: 10, to: 14 }];
  const ground = [0, 3, 6, 9, 12, 15, 18].map((starts) => ({ part: "ground" as const, starts }));
  const withTune = (starts: number) => wrongWith(lines, [...ground, { part: "tune" as const, starts }].sort((one, other) => one.starts - other.starts)).length;
  const withHole = (seconds: number) => wrongWith(lines, [...ground, { part: "ground" as const, starts: 18 + seconds }]).length;
  expect({ over: withTune(12.5), close: withTune(10 - LIMITS.beforeWord / 1.2), farEnough: withTune(10 - LIMITS.beforeWord / 0.8), gap: withHole(12), long: withHole(4.8), short: withHole(3.2) }).toEqual({ over: 1, close: 1, farEnough: 0, gap: 1, long: 1, short: 0 });
});
