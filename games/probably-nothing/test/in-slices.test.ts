// The tune and the sounds of the toys are worked out in the page itself, between its pictures. Nobody may feel it, and nobody may hear it.
import { createHash } from "node:crypto";
import { expect, test, vi } from "vitest";
import { GameAudio } from "../src/engine/audio.ts";
import { atOnce, inSlices } from "../src/engine/in-slices.ts";
import { drawTheme, Theme } from "../src/engine/theme.ts";
import { MADE_OF, type MadeOf, TOY_SOUNDS, type ToySound } from "../src/engine/toy-sounds.ts";
import { goOnPaper, onPaper, shareOf } from "./heard.ts";

const RATE = 48_000;
type Work = () => Generator<void, Float32Array>;
function* tune(): Generator<void, Float32Array> {
  return (yield* drawTheme()).samples;
}
const works: Record<string, Work> = { tune, ...Object.fromEntries(Object.entries(TOY_SOUNDS).map(([name, { make, rate = RATE }]) => [name, () => make(rate)])) };
const printOf = (samples: Float32Array) => createHash("sha1").update(new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength)).digest("hex").slice(0, 12);

test("what is made in slices, all of it at the same time, is bit for bit what is made in one go, and the tune is the one it has always been", async () => {
  const whole = Object.fromEntries(Object.entries(works).map(([name, work]) => [name, printOf(atOnce(work()))]));
  const sliced = Object.fromEntries(await Promise.all(Object.entries(works).map(async ([name, work]) => [name, printOf(await inSlices(work(), 2))] as const)));
  expect({ sliced, tune: whole["tune"] }).toEqual({ sliced: whole, tune: "e8d665b47581" });
}, 60_000);

/** Milliseconds of each piece of a work. The least of a few goes, for whatever else the machine did in between isn't part of it. */
function piecesOf(work: Work): number[] {
  const least: number[] = [];
  for (let go = 0; go < 4; go++) {
    const making = work();
    for (let piece = 0, isDone = false; !isDone; piece++) {
      const before = performance.now();
      isDone = making.next().done === true;
      least[piece] = Math.min(least[piece] ?? Infinity, performance.now() - before);
    }
  }
  return least;
}
/** A piece this long is felt by nobody, not even on a phone that is four times slower: 12 of the 500 ms that all of the tune takes when it is worked out for the first time. */
const MOST = 1 / 40;
/** What is made on the spot is made once, and is a small part of a picture. */
const MOST_AT_ONCE = 1 / 20;

test("no piece of it takes longer than a fortieth of the whole tune, and neither does any sound that is made on the spot", () => {
  const all = Object.fromEntries(Object.entries(works).map(([name, work]) => [name, piecesOf(work)]));
  const sumOf = (name: string) => all[name]!.reduce((sum, piece) => sum + piece, 0);
  const paper = onPaper();
  const audio = new GameAudio(paper.context, { isLoading: true });
  /** What answers although nothing has been made yet. */
  const madeAtOnce = Object.entries({
    tock: () => audio.tock(), pop: () => audio.pop(), creak: () => audio.creak(), tooth: () => audio.ratchet(0), tape: () => audio.tape(), squeak: () => audio.squeak(), toot: () => audio.toot(), boing: () => audio.boing(), stomp: () => audio.stomp(), roll: () => audio.roll(), tear: () => audio.tear(), sigh: () => audio.giantBreath(),
    ...Object.fromEntries((Object.keys(MADE_OF) as MadeOf[]).map((madeOf) => [madeOf, () => audio.impact(0.2, 3, madeOf)])),
  } satisfies Partial<Record<ToySound, () => void>>).flatMap(([name, ask]) => {
    const before = paper.sources.length;
    ask();
    return paper.sources.length > before ? [name] : [];
  });
  const tooLong = [...Object.entries(all).flatMap(([name, pieces]) => (Math.max(...pieces) > sumOf("tune") * MOST ? [`a piece of ${name}`] : [])), ...madeAtOnce.filter((name) => sumOf(name) > sumOf("tune") * MOST_AT_ONCE)];
  expect({ tooLong, madeAtOnce: madeAtOnce.sort() }).toEqual({ tooLong: [], madeAtOnce: ["box", "creak", "felt", "glass", "paper", "pop", "rubber", "tape", "tock", "tooth", "wood"] });
}, 60_000);

test("the sounds of the toys wait until the place is there, and the hum joins in once it can", async () => {
  const paper = onPaper();
  const audio = new GameAudio(paper.context, { isLoading: true });
  const alwaysThere = paper.sources.length;
  audio.hum(1);
  const pause = () => new Promise((done) => setTimeout(done, 60));
  await pause();
  // By then its level is where it was asked to be.
  paper.clock.now = 1;
  audio.squeak();
  const whileLoading = paper.sources.length - alwaysThere;
  audio.isLoading = false;
  await audio.whenToysSound;
  audio.squeak();
  const [hum, squeak] = paper.sources.slice(alwaysThere);
  const level = () => shareOf(hum!, paper.clock.now);
  const atFirst = level();
  goOnPaper(paper, audio, 0.25, () => {});
  const halfway = level();
  goOnPaper(paper, audio, 0.75, () => {});
  expect({ whileLoading, hums: hum!.loop, squeaks: squeak !== undefined, atFirst, halfway: Math.round((halfway / level()) * 10) / 10, isHeard: level() > 0.02 }).toEqual({ whileLoading: 0, hums: true, squeaks: true, atFirst: 0, halfway: 0.5, isHeard: true });
});

const BEAT = 60 / 84;
test("a tune that isn't ready in time comes in on a beat, softly, and not at all if nobody wants it any more", async () => {
  const [late, unwanted] = [onPaper(), onPaper()];
  const themes = [late, unwanted].map((paper) => {
    const theme = new Theme(paper.context);
    theme.leadTo(paper.context.destination);
    paper.clock.now = 0.4;
    void theme.play();
    return theme;
  });
  themes[1]!.fade(1);
  late.clock.now = unwanted.clock.now = 1.7;
  await vi.waitFor(() => expect(late.sources.length).toBe(1), 20_000);
  // The other one began to be worked out a moment later, and one that begins now is ready after both.
  await inSlices(drawTheme());
  const [source] = late.sources;
  const level = [...source!.leadsTo][0]!;
  const at = (seconds: number) => ("setting" in level ? level.setting("gain").valueAt(source!.startsAt! + seconds) : NaN);
  const beats = (source!.startsAt! - 0.4) / BEAT;
  expect({ isOnABeat: Math.abs(beats - Math.round(beats)) < 1e-6, isInTheFuture: source!.startsAt! >= 1.7 && source!.startsAt! < 1.7 + BEAT, fadesIn: [at(0), at(0.15), at(0.3)].map((share) => Math.round(share * 100) / 100), unwanted: unwanted.sources.length }).toEqual({ isOnABeat: true, isInTheFuture: true, fadesIn: [0, 0.5, 1], unwanted: 0 });
}, 60_000);
