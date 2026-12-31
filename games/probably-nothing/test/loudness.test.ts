// Everything is as loud as src/engine/loudness.ts says. What to do when something isn't: `node scripts/set-loudness.ts`.
import { expect, test } from "vitest";
import { GameAudio, type SongId } from "../src/engine/audio.ts";
import { GIVE_OR_TAKE, MUSIC, VOICE } from "../src/engine/loudness.ts";
import { STEPS, STEPS_AWAY } from "../src/ride/good-ending/visit-film.ts";
import { USUAL, volumesOf } from "../src/settings.ts";
import { hear, loudnessOf, onPaper, RATE, shareOf, whyNothingIsHeard } from "./heard.ts";
import { ALL_EFFECTS, howLoud, onAPhone } from "./shared/how-loud.ts";
import { linesOf, REELS, said } from "./shared/voices-heard.ts";

const HASH = "0x9b1a7c30e5f2d4c8b6a19e3f7d5c2b4a68091f3e";
const SONGS = ["bright", "silly", "grand", "grief", "engine", "uneasy", "together"] as const satisfies SongId[];
const isOff = (is: number, meant: number, most = GIVE_OR_TAKE) => !(Math.abs(is - meant) <= most);

test.skipIf(whyNothingIsHeard)("every effect is as loud as it is meant to be", async () => {
  const loud = await howLoud(GameAudio, ALL_EFFECTS);
  const faults = ALL_EFFECTS.filter(({ name, target }) => isOff(loud[name]!.most, target)).map(({ name, target }) => `${name}: ${loud[name]!.most.toFixed(1)} LUFS instead of ${target}`);
  const clipped = Object.entries(loud).filter(([, { peak }]) => peak > -1).map(([name, { peak }]) => `${name}: ${peak.toFixed(1)} dBFS`);
  expect({ faults, clipped }).toEqual({ faults: [], clipped: [] });
}, 180_000);

test.skipIf(whyNothingIsHeard)("a crowd that pops up at once is no bang, and nothing at all gets over the top", async () => {
  const crowd = [1, 5].map((many) => ({ name: `${many}`, plays: (audio: GameAudio) => Array.from({ length: many }, () => audio.pop()) }));
  const loud = await howLoud(GameAudio, [...crowd, { name: "all at once", plays: (audio) => [audio.giantStep(1), audio.stomp(), audio.fanfare(), audio.roll(), audio.toot(), audio.thump()] }]);
  expect({ more: loud["5"]!.most - loud["1"]!.most < 6, isUnderTheTop: loud["all at once"]!.peak <= -1 }).toEqual({ more: true, isUnderTheTop: true });
});

test("on a ride on which people lost something the world holds back by 3 dB, and nobody else does", async () => {
  const paper = onPaper();
  const audio = new GameAudio(paper.context);
  await audio.whenToysSound;
  const faults: string[] = [];
  const always = [...paper.sources];
  // In the wide open: what goes on all the time is only heard while it is turned up.
  const louder = (level: number) => {
    for (const { role, name, plays } of ALL_EFFECTS) if (role === "world" && /^(set|cryo|hum)/.test(name)) plays(audio);
    paper.clock.now += level;
  };
  louder(20);
  const shares = new Map(always.map((source) => [source, shareOf(source, paper.clock.now)]));
  audio.setQuiet(true);
  paper.clock.now += 5;
  const world = [...shares].filter(([, share]) => share > 0).map(([source, share]) => shareOf(source, paper.clock.now) / share);
  if (world.length === 0 || world.some((left) => Math.abs(left - 0.71) > 0.01)) faults.push(`what goes on all the time: ${world.map((left) => left.toFixed(2)).join(", ")}`);
  for (const { name, role, plays } of ALL_EFFECTS) {
    if (/^(set|cryo|hum)/.test(name)) continue;
    const heard = [false, true].map((isQuiet) => {
      audio.setQuiet(isQuiet);
      // Longer than two impacts have to be apart.
      paper.clock.now += 5;
      const before = paper.sources.length;
      const { random } = Math;
      Math.random = () => 0.5;
      plays(audio);
      Math.random = random;
      const level = (source: (typeof paper.sources)[number]) => shareOf(source, source.startsAt! + 0.03);
      return paper.sources.slice(before).reduce((sum, source) => sum + level(source), 0);
    });
    const left = heard[1]! / heard[0]!;
    // A bell that says yes to what somebody did is a bell, and rings as softly as any.
    if (name !== "confirm" && name !== "thump" && Math.abs(left - (role === "world" ? 0.71 : 1)) > 0.01) faults.push(`${name}: ${left.toFixed(2)}`);
  }
  expect(faults).toEqual([]);
});

test("rigs make way for a voice, and come back", () => {
  const paper = onPaper();
  const audio = new GameAudio(paper.context, { isLoading: true });
  audio.setRigs(0.3);
  paper.clock.now = 10;
  const motors = paper.sources.filter(({ type }) => type === "sawtooth");
  const all = () => motors.reduce((sum, motor) => sum + shareOf(motor, paper.clock.now), 0);
  const before = all();
  audio.speak(audio.context.createBuffer(1, 3000, 1000), 0, 2, "radio", 0);
  paper.clock.now = 11;
  const [during] = [all() / before];
  paper.clock.now = 13;
  paper.ends.tell(13);
  paper.clock.now = 17;
  expect({ during: during.toFixed(2), after: (all() / before).toFixed(2), areThere: motors.length }).toEqual({ during: "0.50", after: "1.00", areThere: 4 });
});

test.skipIf(whyNothingIsHeard)("every song leads as loudly as the others, and goes on softly under a voice", async () => {
  const faults: string[] = [];
  const [speaks, seconds] = [13, 24];
  for (const song of SONGS) {
    const heard = await hear(GameAudio, seconds, (audio, at) => {
      audio.setVolume(...volumesOf(USUAL));
      audio.setRoom("nursery");
      audio.setHash(HASH);
      audio.play(song);
      at(speaks, () => audio.speak(audio.context.createBuffer(1, seconds * RATE, RATE), 0, seconds, "intercom", 0));
    });
    const [leads, under] = [loudnessOf(heard, 3, speaks).whole, loudnessOf(heard, speaks + 1, seconds).whole];
    if (isOff(leads, MUSIC.leads) || isOff(under, MUSIC.underAVoice)) faults.push(`${song}: ${leads.toFixed(1)} LUFS, and ${under.toFixed(1)} under a voice`);
  }
  expect(faults).toEqual([]);
}, 120_000);

test.skipIf(whyNothingIsHeard)("the voices of all reels are equally loud", async () => {
  const lines = await said(REELS.flatMap((reel) => linesOf(reel).filter((_, i, { length }) => i === 0 || i === length >> 1)));
  // All of them are measured in test/model/voices.late.ts.
  expect(lines.filter(({ whole }) => isOff(whole, VOICE)).map(({ text, whole }) => `${whole.toFixed(1)} LUFS: ${text}`)).toEqual([]);
}, 120_000);

test.skipIf(whyNothingIsHeard)("the giant comes nearer with each step and goes with each step, on a phone too", async () => {
  const steps = [...STEPS, ...STEPS_AWAY].map(({ near }, i) => ({ name: `step ${i + 1}`, near, plays: (audio: GameAudio) => audio.giantStep(near) }));
  const inTheDen = (audio: GameAudio) => audio.setRoom("den");
  const heard = { "for ears": await howLoud(GameAudio, steps, { before: inTheDen }), "on a phone": await howLoud(GameAudio, steps, { before: inTheDen, through: onAPhone }) };
  const faults = Object.entries(heard).flatMap(([by, loud]) => {
    const levels = steps.map(({ name }) => loud[name]!.most);
    const apart = levels.slice(1).map((level, i) => (i < STEPS.length - 1 ? level - levels[i]! : levels[i]! - level));
    return apart.every((more) => more >= 5) && (by === "for ears" || levels[0]! > -46) ? [] : [`${by}: ${levels.map((level) => level.toFixed(1)).join(", ")}`];
  });
  expect({ faults, peak: Math.max(...steps.map(({ name }) => heard["for ears"][name]!.peak)) < -1 }).toEqual({ faults: [], peak: true });
}, 60_000);
