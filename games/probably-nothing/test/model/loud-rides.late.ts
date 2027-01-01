// The sounds and the voices of whole rides, worked out from what a player hears on them.
import { expect, test, vi } from "vitest";
import { PLAYS } from "../../src/collapse/smash/smash.ts";
import { SMASHES } from "../../src/collapse/smash/smashes.ts";
import type { GameAudio } from "../../src/engine/audio.ts";
import { MUSIC, VOICE } from "../../src/engine/loudness.ts";
import { USUAL, volumesOf } from "../../src/settings.ts";
import { CAST } from "../../src/story/cast.ts";
import { type RideId, RIDES } from "../../src/together/rides.ts";
import { hear, loudnessOf, peakOf, RATE } from "../heard.ts";
import { KeepsRooms } from "../shared/keeps-rooms.ts";
import { linesOf, reelOf, REELS, said, type SpokenLine } from "../shared/voices-heard.ts";
import { play } from "./play.ts";
import { openWorld, type Sound } from "./world.ts";

/** The page has events of its own, and what renders wants those of the machine. */
const EVENTS = { machine: globalThis.Event, page: globalThis.Event };
const opening = openWorld().then((world) => ((EVENTS.page = globalThis.Event), world));
const turnTo = (whose: keyof typeof EVENTS) => {
  globalThis.Event = EVENTS[whose];
  // A ride needs no real time, and rendering does.
  if (whose === "machine") vi.useRealTimers();
  else if (!vi.isFakeTimers()) vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance"] });
};
/** What goes on under a voice by itself, whatever anybody does. */
const GOES_ON = /^(set|cryo|hum|play|stop|gateMusic|hushMusic|musicBox)/;
const LIMITS = { peak: -1, voiceOverTheRest: 14, jump: 18 };
/** LUFS that a line may be off: more than other sounds, because a very short one is hard to weigh before it is heard. */
const LINE_GIVE_OR_TAKE = 2.2;
/** What is under this many LUFS, as a horn at the end of the line is, makes nobody jump, however still it was before. */
const NOBODY_JUMPS = -24;

interface Timeline {
  seconds: number;
  sounds: Sound[];
  lines: { spoken: SpokenLine; from: number; stoppedAt: number | null }[];
}
const LINES = new Map(REELS.flatMap((reel) => linesOf(reel)).map((line) => [`${line.who}: ${line.text}`, line]));
async function timelineOf(id: RideId): Promise<Timeline> {
  const world = await opening;
  turnTo("page");
  world.startAgain({ seed: 1 });
  const ride = await world.ride(id);
  await play(world, ride, "does it");
  const timeline = {
    seconds: world.second,
    sounds: world.sounds.filter(({ name }) => name !== "setVolume" && name !== "voiceLoudness" && name !== "update"),
    lines: world.spoken.flatMap(({ line: [who, text], second, stoppedAt }) => (LINES.has(`${who}: ${text}`) ? [{ spoken: LINES.get(`${who}: ${text}`)!, from: second, stoppedAt }] : [])),
  };
  ride.dispose();
  world.services.talk.hush();
  return timeline;
}
/** Without voices they still make everything else go down. */
async function render({ seconds, sounds, lines }: Timeline, { hasVoices }: { hasVoices: boolean }): Promise<Float32Array[]> {
  const buffers = await Promise.all(lines.map(({ spoken }) => reelOf(spoken.reel)));
  return hear(KeepsRooms, seconds, (audio, at) => {
    audio.setVolume(...volumesOf(USUAL));
    for (const { name, second, given } of sounds) at(second, () => (audio as unknown as Record<string, (...given: unknown[]) => unknown>)[name]!(...given));
    for (const [i, { spoken: { who, start, seconds: lasts }, from, stoppedAt }] of lines.entries()) {
      let stop: ReturnType<GameAudio["speak"]> | undefined;
      const buffer = hasVoices ? buffers[i]! : null;
      at(from, () => (stop = audio.speak(buffer ?? audio.context.createBuffer(1, Math.ceil(lasts * RATE), RATE), buffer ? start : 0, lasts, CAST[who].device, 0)));
      if (stoppedAt !== null) at(stoppedAt, () => stop?.());
    }
  });
}

async function wrongWith(timeline: Timeline): Promise<string[]> {
  turnTo("machine");
  const [all, under, alone] = [await render(timeline, { hasVoices: true }), await render({ ...timeline, sounds: timeline.sounds.filter(({ name }) => GOES_ON.test(name)) }, { hasVoices: false }), await said(timeline.lines.map(({ spoken }) => spoken))];
  const faults: string[] = [];
  const peak = peakOf(all);
  if (peak > LIMITS.peak) faults.push(`the highest sample is at ${peak.toFixed(1)} dBFS`);
  for (const [i, { spoken, from, stoppedAt }] of timeline.lines.entries()) {
    const until = Math.min(from + spoken.seconds, stoppedAt ?? Infinity, timeline.seconds);
    if (until - from < 1) continue;
    const over = alone[i]!.whole - loudnessOf(under.map((samples) => samples.slice(from * RATE, until * RATE))).whole;
    if (over < LIMITS.voiceOverTheRest) faults.push(`${from.toFixed(1)} s: only ${over.toFixed(1)} LU over the rest: ${spoken.text}`);
  }
  const isGiants = (second: number) => timeline.sounds.some(({ name, second: at }) => (name.startsWith("giant") || name === "stomp") && at > second - 0.2 && at < second + 0.5);
  // Somebody who begins to speak is no fright.
  const speaks = (second: number) => timeline.lines.some(({ spoken, from, stoppedAt }) => second + 0.4 > from && second < Math.min(from + spoken.seconds, stoppedAt ?? Infinity) + 0.2);
  let last = -1;
  for (let second = 3; second + 0.4 <= timeline.seconds; second += 0.2) {
    const piece = (from: number, to: number) => loudnessOf(all.map((samples) => samples.slice(from * RATE, to * RATE + 1)));
    const now = piece(second, second + 0.4).most;
    if (now < NOBODY_JUMPS || isGiants(second) || speaks(second) || second - last < 1) continue;
    const jump = now - piece(second - 3, second).whole;
    if (jump > LIMITS.jump) {
      last = second;
      faults.push(`${second.toFixed(1)} s: ${jump.toFixed(1)} LU louder than before, at ${now.toFixed(1)}: ${timeline.sounds.filter(({ name, second: at }) => !GOES_ON.test(name) && at > second - 0.4 && at < second + 0.5).map(({ name }) => name).join(", ")}`);
    }
  }
  return faults;
}

test.each(RIDES)("in the ride %s every word is well above what goes on under it, nothing is cut off, and only a giant makes anybody jump", async (id) => {
  expect(await wrongWith(await timelineOf(id))).toEqual([]);
});

test("nothing is cut off in any smash", async () => {
  await opening;
  turnTo("machine");
  const peaks: [id: string, peak: number][] = [];
  for (const [id, { sounds, over }] of Object.entries(SMASHES)) {
    const heard = await hear(KeepsRooms, over + 2, (audio, at) => {
      audio.setVolume(...volumesOf(USUAL));
      audio.setRoom("nursery");
      for (const { at: second, plays, volume = 1, pitch = 1 } of sounds) at(second, () => PLAYS[plays](audio, volume, pitch));
    });
    peaks.push([id, peakOf(heard)]);
  }
  expect(peaks.filter(([, peak]) => !(peak > -40 && peak <= LIMITS.peak))).toEqual([]);
});

test("rigs that drown him and a whistle out of nowhere are found, and a little less of both isn't", async () => {
  await opening;
  const spoken = linesOf(REELS[0]!).find(({ seconds }) => seconds > 3)!;
  const sound = (name: string, second: number, ...given: unknown[]): Sound => ({ name, second, given, from: null });
  const under = (rigs: number): Timeline => ({ seconds: 9, sounds: [sound("setRigs", 0, rigs)], lines: [{ spoken, from: 4, stoppedAt: null }] });
  const after = (toot: number, rigs: number): Timeline => ({ seconds: 6, sounds: [sound("setRigs", 0, rigs), sound("toot", 5, toot)], lines: [] });
  const found: Record<string, number[]> = {};
  // Far over the limit, a fifth over it, and four fifths of it.
  for (const [name, timelines] of Object.entries({ voice: [under(8), under(0.9), under(0.45)], jump: [after(3, 0.05), after(1.5, 0.125), after(1.5, 0.29)] })) found[name] = (await Promise.all(timelines.map(wrongWith))).map(({ length }) => length);
  expect(found).toEqual({ voice: [1, 1, 0], jump: [1, 1, 0] });
});

test("every line that was ever recorded is as loud as a voice is meant to be", async () => {
  await opening;
  turnTo("machine");
  const lines = await said([...LINES.values()]);
  expect(lines.filter(({ whole, peak }) => !(Math.abs(whole - VOICE) <= LINE_GIVE_OR_TAKE) || whole - MUSIC.underAVoice < LIMITS.voiceOverTheRest || peak > LIMITS.peak).map(({ who, text, whole }) => `${whole.toFixed(1)} LUFS, ${who}: ${text}`)).toEqual([]);
});
