// What is said, and what of it can be read when.
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { RecordedRun } from "../shared/recording.ts";
import type { Voices } from "../src/engine/voices.ts";
import { firstCall } from "../src/story/first-call.ts";
import { everyRecording } from "../src/story/lines.ts";
import { nudge } from "../src/story/nudge.ts";
import { FIRST_CALL, WAKE } from "../src/story/script.ts";
import { inParts, MOST_LETTERS } from "../src/story/spoken-parts.ts";
import { Talk } from "../src/story/talk.ts";
import { cueCardLayout, cueLines } from "../src/world/cue-card.ts";

const runs = JSON.parse(readFileSync(new URL("../public/data/indexers.json", import.meta.url), "utf8")) as Record<string, RecordedRun>;
const answers = Object.fromEntries(Object.entries(runs).map(([id, { frames }]) => [id, frames.at(-1)![3]]));

beforeEach(() => void vi.stubGlobal("document", { querySelector: () => ({ append() {}, childElementCount: 1 }), createElement: () => ({}) }));
afterEach(() => void vi.unstubAllGlobals());

test("nothing that anybody says is too long for the card, and no word of it is lost", () => {
  const lines = everyRecording(answers).map(({ text }) => text);
  const wrong = lines.filter((text) => inParts(text).some((part) => part.length > MOST_LETTERS) || inParts(text).join(" ") !== text.replace(/\s+/g, " "));
  expect({ wrong, some: inParts("Now. People once wrote down who paid whom in one enormous notebook, and everybody has a copy. Nobody can rub anything out.") }).toEqual({
    wrong: [],
    some: ["Now.", "People once wrote down who paid whom in one enormous notebook,", "and everybody has a copy. Nobody can rub anything out."],
  });
});

test("the train is spoken of to say where we are going, and nothing else of what stands beside the line", () => {
  const spoken = everyRecording(answers).map(({ text }) => text);
  const aboutTheLine = spoken.filter((text) => /\b(railways?|stations?|engines?|signals?|timetables?|platforms?|conductors?|trains?|tickets?)\b/i.test(text));
  expect(aboutTheLine).toEqual(["This train goes back in time. Shall we go and look?", "The train is through that door. Come on!", "I never saw you on the train."]);
});

test("the card shows each part for as long as it is said, or as it takes to read where no voice is heard, and the last one stays until the player goes on", async () => {
  const written: Record<string, [number, string | null][]> = {};
  const stays: unknown[] = [];
  for (const seconds of [4, 0]) {
    const talk = new Talk({ say: async () => ({ seconds, stop() {} }) } as unknown as Voices);
    let [now, isOver] = [0, false];
    talk.onSaying = (saying) => void (written[seconds] ??= []).push([Math.round(now), saying && `${saying.name}: ${saying.text}`]);
    void talk.say([["gm9", "This is a sentence that takes up half of all there is to say. This is the other half of it, and it is as long as the first."]]).then(() => void (isOver = true));
    for (; now < 30; now += 0.1) {
      talk.update(0.1);
      await Promise.resolve();
      await Promise.resolve();
    }
    const before = { isOver, isBusy: talk.busy, isUp: talk.isUp };
    talk.goOn();
    stays.push({ before, after: talk.isUp });
  }
  const parts = ["GM-9: This is a sentence that takes up half of all there is to say.", "GM-9: This is the other half of it, and it is as long as the first."] as const;
  const stay = { before: { isOver: true, isBusy: false, isUp: true }, after: false };
  expect({ written, stays }).toEqual({ written: { 4: [[0, parts[0]], [2, parts[1]], [30, null]], 0: [[0, parts[0]], [5, parts[1]], [30, null]] }, stays: [stay, stay] });
});

/** The room as the first call sees it, with a player who does what they like. */
function room(player: { picksUp: boolean; leavesAfter?: number }) {
  const happened: unknown[] = [];
  let said = 0;
  const talk = { say: async (lines: unknown[]) => void (said++, happened.push(lines)), hush: () => void happened.push("hush") };
  const things = { unlocked: false, ringing: false, isAnswered: false, suggest: (id: unknown) => void happened.push(`look at the ${String(id)}`) };
  const pickedUp = () => {
    happened.push({ isOpen: things.unlocked, rings: things.ringing });
    return player.picksUp ? Promise.resolve() : new Promise<void>(() => {});
  };
  const call = firstCall({ room: things, talk, audio: { pickUp() {} }, pickedUp, hasLeft: () => said > (player.leavesAfter ?? Infinity), wait: () => Promise.resolve() });
  return { happened, call };
}

test("the door is open before anybody has said a word, then the telephone rings, and leaving ends the call", async () => {
  const [stays, leaves, ignores] = [room({ picksUp: true }), room({ picksUp: true, leavesAfter: 2 }), room({ picksUp: false })];
  const heard = [await stays.call, await leaves.call];
  const start = [WAKE, FIRST_CALL.rings, { isOpen: true, rings: true }];
  expect({ heard, stays: stays.happened, leaves: leaves.happened, ignores: ignores.happened }).toEqual({
    heard: [true, false],
    stays: [...start, "hush", FIRST_CALL.hello, "look at the door", FIRST_CALL.way],
    leaves: [...start, "hush", FIRST_CALL.hello],
    ignores: start,
  });
});

test("the lettering is as big as is asked of subtitles, and the card fits the picture", () => {
  const sizes = [[1280, 720], [1920, 1080], [390, 844], [844, 390], [768, 1024]] as const;
  const seen = sizes.map(([width, height]) => {
    const { letter, isTall } = cueCardLayout(width, height);
    return { size: `${width}x${height}`, letter: Math.round(letter), isTall };
  });
  expect(seen).toEqual([
    { size: "1280x720", letter: 31, isTall: false },
    { size: "1920x1080", letter: 46, isTall: false },
    { size: "390x844", letter: 28, isTall: true },
    { size: "844x390", letter: 25, isTall: false },
    { size: "768x1024", letter: 44, isTall: true },
  ]);
});

test("what is said gets a little smaller rather than being broken in the middle of something", () => {
  const usual = cueLines("a", () => 1).size;
  const written = ["2010. Somebody makes new money, with no bank and no boss.", "Nobody has ever read it. So it's you.", "That's you fully trained."].map((text) => {
    const { lines, size } = cueLines(text, ({ length }, size) => length * size, 30 * usual);
    return [...lines, Math.round((size / usual) * 100)];
  });
  expect(written).toEqual([
    ["2010. Somebody makes new money,", "with no bank and no boss.", 96],
    ["Nobody has ever read it.", "So it's you.", 100],
    ["That's you fully trained.", 100],
  ]);
});

test("somebody who doesn't find a thing is told twice, in other words, on which side of them it is by then, and then it moves for as long as they take", async () => {
  vi.useFakeTimers();
  const happened: string[] = [];
  let isOver = false;
  const told = nudge({
    words: [{ left: ["gm9", "On the left."], right: ["gm9", "On the right."] }, ["gm9", "The red one."]], talk: { busy: false, say: async (lines) => void happened.push(...lines.map(([, text]) => text)) },
    side: () => "left", stir: () => void happened.push("moves"), isOver: () => isOver, wait: (seconds) => new Promise((done) => setTimeout(done, seconds * 1000)),
  });
  await vi.advanceTimersByTimeAsync(60_000);
  isOver = true;
  await vi.runAllTimersAsync();
  await told;
  vi.useRealTimers();
  expect(happened).toEqual(["On the left.", "The red one.", "moves", "moves", "moves"]);
});
