// Each place echoes for as long as what it is made of lets it, and one is enormous.
import { expect, test, vi } from "vitest";
import { GameAudio, type SongId } from "../src/engine/audio.ts";
import { atOnce } from "../src/engine/in-slices.ts";
import { clapIn, DARK_HALL_STEPS, darkHallAt, MADE_FROM, type RoomId, ROOMS } from "../src/engine/room.ts";
import { LOOKS } from "../src/ride/looks-of-rides.ts";
import { RideSounds } from "../src/ride/ride-sounds.ts";
import { STYLES, type StyleId } from "../src/world/looks.ts";
import { hear, listOfPaths, loudnessOf, onPaper, PaperSetting, RATE, whyNothingIsHeard } from "./heard.ts";
import { KeepsRooms } from "./shared/keeps-rooms.ts";

const ALL = Object.keys(ROOMS) as RoomId[];
const HALLS = Object.keys(MADE_FROM) as StyleId[];
const power = (samples: Float32Array) => samples.reduce((sum, sample) => sum + sample * sample, 0);
const inDecibels = (share: number) => 10 * Math.log10(share);

/** Seconds until it is 60 dB down: how fast what is still to come gets less between 5 and 35 dB under all of it. */
function decayOf(ears: readonly Float32Array[]): number {
  const left = new Float64Array(ears[0]!.length);
  let sum = 0;
  for (let i = left.length - 1; i >= 0; i--) left[i] = sum += ears.reduce((all, ear) => all + ear[i]! ** 2, 0);
  const at = (decibels: number) => left.findIndex((rest) => inDecibels(rest / sum) < decibels) / RATE;
  return (at(-35) - at(-5)) * 2;
}

test("each place echoes for as long as it should, as strongly as any other, and ends in silence", () => {
  const faults = ALL.flatMap((id) => {
    const ears = atOnce(clapIn(id, RATE));
    const [is, meant] = [decayOf(ears), ROOMS[id].seconds];
    const strength = ears.reduce((sum, ear) => sum + power(ear), 0) / ears.length;
    const mean = Math.max(...ears.map((ear) => Math.abs(ear.reduce((sum, sample) => sum + sample, 0) / Math.sqrt(ear.length))));
    return Math.abs(is / meant - 1) < 0.15 && Math.abs(strength - 1) < 0.001 && mean < 0.01 && ears.every((ear) => ear.at(-1) === 0) ? [] : [`${id}: ${is.toFixed(2)} s instead of ${meant.toFixed(2)}, ${strength.toFixed(3)} strong, ${mean.toFixed(3)} beside nothing`];
  });
  expect(faults).toEqual([]);
});

test("a hall sounds like what it is made of, and only the dark hall is enormous", () => {
  const seconds = Object.fromEntries(HALLS.map((id) => [id, Number(ROOMS[id].seconds.toFixed(2))]));
  // The dark hall comes nearer in steps, and all of them are that one place.
  const others = ALL.filter((id) => !DARK_HALL_STEPS.includes(id)).map((id) => ROOMS[id].seconds);
  expect({ seconds, isEnormous: ROOMS.darkHall.seconds >= 3 * Math.max(...others), asWideAsBuilt: HALLS.filter((id) => MADE_FROM[id].half !== STYLES[id].wall) }).toEqual({
    seconds: { nursery: 0.62, courthouse: 0.62, wool: 0.36, market: 0.66, theatre: 0.47, towers: 0.62, winter: 0.36, makeBelieve: 0.7, bank: 0.62, cutouts: 0.72, unfinished: 0.76, lightsOn: 0.76, denim: 0.66, morning: 0.62 },
    isEnormous: true,
    asWideAsBuilt: [],
  });
});

test("a hall that nobody has said the materials of doesn't compile", () => {
  const { wool, ...others } = MADE_FROM;
  // @ts-expect-error: wool is missing.
  const forgotten: typeof MADE_FROM = others;
  expect({ ...forgotten, wool }).toEqual(MADE_FROM);
});

test("GM-9 is easy to understand everywhere: what comes 50 ms late is at least 10 dB softer than his words", () => {
  const unclear: string[] = [];
  for (const id of ALL) {
    const paper = onPaper();
    const audio = new GameAudio(paper.context, { isLoading: true });
    audio.setRoom(id);
    paper.clock.now = 1;
    audio.speak(audio.context.createBuffer(1, 2000, 1000), 0, 1, "radio", 0);
    // The last one is the crackle of his speaker.
    const ways = listOfPaths(paper.sources.at(-2)!, 1).filter(({ nodes }) => nodes.at(-1)!.kind === "Destination");
    const shareOf = (isEcho: boolean) => ways.filter(({ nodes }) => nodes.some(({ kind }) => kind === "Convolver") === isEcho).reduce((sum, { share }) => sum + share, 0);
    const [ear] = atOnce(clapIn(id, RATE));
    const late = Math.round(0.05 * RATE);
    const clear = inDecibels((shareOf(false) ** 2 + shareOf(true) ** 2 * power(ear.subarray(0, late))) / (shareOf(true) ** 2 * power(ear.subarray(late))));
    if (!(clear >= 10)) unclear.push(`${id}: ${clear.toFixed(1)} dB`);
  }
  expect(unclear).toEqual([]);
});

test("a room that is left before it was all there makes no click, also where a browser won't say what a value is on its way", () => {
  const paper = onPaper();
  vi.spyOn(PaperSetting.prototype, "value", "get").mockReturnValue(0);
  const audio = new GameAudio(paper.context, { isLoading: true });
  audio.tock();
  const strength = () => Math.sqrt(listOfPaths(paper.sources.at(-1)!, paper.clock.now).filter(({ nodes }) => nodes.some(({ kind }) => kind === "Convolver")).reduce((sum, { share }) => sum + share ** 2, 0));
  audio.setRoom("nursery");
  paper.clock.now = 5;
  const whole = strength();
  const rooms: readonly RoomId[] = ["courthouse", "bank", "nursery", "morning"];
  const heard: number[] = [];
  for (let picture = 0; picture < 90; picture++) {
    paper.clock.now = 5 + picture / 60;
    // Every quarter of a second, and a change takes longer. That costs the echo a little, but never half of its strength.
    if (picture % 15 === 0 && rooms[picture / 15]) audio.setRoom(rooms[picture / 15]!);
    heard.push(strength() / whole);
  }
  vi.restoreAllMocks();
  const steps = heard.slice(1).map((now, i) => Math.abs(now - heard[i]!));
  expect({ isEven: Math.max(...steps) < 0.06, isNeverGone: Math.min(...heard) > 0.7, inTheEnd: heard.at(-1)!.toFixed(2) }, heard.map((one) => one.toFixed(2)).join(" ")).toEqual({ isEven: true, isNeverGone: true, inTheEnd: "1.00" });
});

/** Everywhere that an evening leads to, one after the other. */
const EVENING: readonly RoomId[] = [
  ...Object.entries(LOOKS).filter(([ride]) => ride !== "head" && ride !== "locks" && ride !== "morning").flatMap(([, { style }]) => ["cabin", style] as const),
  "cabin", "unfinished", "darkHallAhead", "darkHallNear", "darkHall", "cabin", "lightsOn", "darkHallAhead", "darkHallNear", "darkHall", "cabin", "morning", "den", "denWithoutRoof", "cabin",
];
/** Changes at a time, and seconds between them. */
const [TOGETHER, APART] = [9, 1.6];
test.skipIf(whyNothingIsHeard)("going from one place to the next makes neither a click nor a dip", async () => {
  const faults: string[] = [];
  const song: SongId = "engine";
  for (let first = 0; first < EVENING.length - 1; first += TOGETHER - 1) {
    const rooms = EVENING.slice(first, first + TOGETHER);
    const seconds = rooms.length * APART + 2;
    const play = (goes: boolean) => hear(KeepsRooms, seconds, (audio, at) => {
      audio.setVolume(1, 1, 1);
      audio.setRigs(1, 0);
      audio.play(song);
      for (const [i, id] of rooms.entries()) if (goes || i === 0) at(i * APART, () => audio.setRoom(id));
    });
    const [still, goes] = [await play(false), await play(true)];
    const steps = (heard: Float32Array[], from: number, to: number) => Math.max(...heard.map((samples) => samples.subarray(from * RATE, to * RATE).reduce((most, sample, i, all) => (i > 0 ? Math.max(most, Math.abs(sample - all[i - 1]!)) : 0), 0)));
    for (const [i, id] of rooms.entries()) {
      if (i === 0) continue;
      const [from, to] = [i * APART, (i + 1) * APART];
      const piece = (heard: Float32Array[], start: number) => loudnessOf(heard.map((samples) => samples.slice(start * RATE, (start + 0.4) * RATE + 1))).most;
      const moved = Array.from({ length: 12 }, (_, step) => from + step * 0.1).map((start) => Math.abs(piece(goes, start) - piece(still, start)));
      const click = steps(goes, from, to) / steps(goes, from - APART, from);
      if (Math.max(...moved) > 1.5 || click > 2) faults.push(`${rooms[i - 1]} to ${id}: ${Math.max(...moved).toFixed(1)} LU, a step ${click.toFixed(1)} times as large as any before`);
    }
  }
  expect(faults).toEqual([]);
}, 120_000);

test("a ride is heard in its own hall, the dark hall comes nearer in three steps, and so it goes back", () => {
  const rooms: Record<string, unknown[]> = {};
  for (const [ride, { song, style }] of Object.entries(LOOKS)) {
    const asked: unknown[] = [];
    const audio = new Proxy({}, { get: (_, name) => (...given: unknown[]) => (name === "setRoom" ? asked.push(given[0]) : undefined) }) as GameAudio;
    const sounds = new RideSounds(audio);
    sounds.begin(song, ride as keyof typeof LOOKS);
    for (const metres of [40, 25, 17, 9, 17, 25, 40]) sounds.nearDarkHall(metres);
    rooms[style] = asked;
  }
  expect(rooms).toEqual(Object.fromEntries(HALLS.map((style) => [style, [style, style, "darkHallAhead", "darkHallNear", "darkHall", "darkHallNear", "darkHallAhead", style]])));
  expect(darkHallAt(26)).toBe(null);
});
