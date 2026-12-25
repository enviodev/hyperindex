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
import { cueCardLayout, twoLines } from "../src/world/cue-card.ts";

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

/** The child built a train, somebody missed whoever rides it, and a duck shop gives tickets. */
test("only three lines speak of the line, and the rest of what stands beside it", () => {
  const spoken = everyRecording(answers).map(({ text }) => text);
  const aboutTheLine = spoken.filter((text) => /\b(railways?|stations?|engines?|signals?|timetables?|platforms?|conductors?|trains?|tickets?)\b/i.test(text));
  expect(aboutTheLine).toEqual([
    "Years later, another shop. You give them your duck. You get a ticket.",
    "I never saw you on the train.",
    "So I made a train. Then somebody would come and look. And you did.",
  ]);
});

test("the card shows one part at a time, as it is said, and goes once it is quiet", async () => {
  const talk = new Talk({ say: async () => ({ seconds: 4, stop() {} }) } as unknown as Voices);
  const written: [number, string | null][] = [];
  let now = 0;
  talk.onSaying = (saying) => void written.push([Math.round(now), saying && `${saying.name}: ${saying.text}`]);
  void talk.say([["gm9", "This is a sentence that takes up half of all there is to say. This is the other half of it, and it is as long as the first."]]);
  for (; now < 6; now += 0.1) {
    talk.update(0.1);
    await Promise.resolve();
    await Promise.resolve();
  }
  expect(written).toEqual([[0, "GM-9: This is a sentence that takes up half of all there is to say."], [2, "GM-9: This is the other half of it, and it is as long as the first."], [4, null]]);
});

/** The room as the first call sees it, with a player who does what they like. */
function room(player: { picksUp: boolean; leavesAfter?: number }) {
  const happened: unknown[] = [];
  let said = 0;
  const talk = { say: async (lines: unknown[]) => void (said++, happened.push(lines)), hush: () => void happened.push("hush") };
  const things = { unlocked: false, ringing: false, isAnswered: false, suggest: (id: unknown) => void happened.push(`look at the ${String(id)}`), lookAt: () => {}, whenRubbed: () => Promise.resolve() };
  const pickedUp = () => {
    happened.push({ isOpen: things.unlocked, rings: things.ringing });
    return player.picksUp ? Promise.resolve() : new Promise<void>(() => {});
  };
  const call = firstCall({ room: things, talk, audio: { pickUp() {} }, pickedUp, hasLeft: () => said > (player.leavesAfter ?? Infinity), wait: () => Promise.resolve() });
  return { happened, call };
}

test("the telephone rings and the door is open before anybody has said a word, and leaving ends the call", async () => {
  const [stays, leaves, ignores] = [room({ picksUp: true }), room({ picksUp: true, leavesAfter: 1 }), room({ picksUp: false })];
  const heard = [await stays.call, await leaves.call];
  const start = [WAKE, { isOpen: true, rings: true }];
  expect({ heard, stays: stays.happened, leaves: leaves.happened, ignores: ignores.happened }).toEqual({
    heard: [true, false],
    stays: [...start, "hush", FIRST_CALL.hello, FIRST_CALL.notebook, "look at the rubber", "look at the door", FIRST_CALL.way],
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

test("a line is broken where a sentence ends, unless that leaves one of the two too long", () => {
  const broken = ["Good morning. I'm GM-9. I'm the radio.", "Nobody has ever read it. So it's you.", "Now. The notebook with everything that anybody ever did in it.", "That's you fully trained."].map((text) => twoLines(text, ({ length }) => length, 32));
  expect(broken).toEqual([
    ["Good morning. I'm GM-9.", "I'm the radio."],
    ["Nobody has ever read it.", "So it's you."],
    ["Now. The notebook with everything", "that anybody ever did in it."],
    ["That's you fully trained."],
  ]);
});

test("somebody who doesn't find a thing is told twice, in other words, and then it moves for as long as they take", async () => {
  vi.useFakeTimers();
  const happened: string[] = [];
  let isOver = false;
  const told = nudge({
    words: [["gm9", "Pull it."], ["gm9", "The red one."]], talk: { busy: false, say: async (lines) => void happened.push(...lines.map(([, text]) => text)) },
    stir: () => void happened.push("moves"), isOver: () => isOver, wait: (seconds) => new Promise((done) => setTimeout(done, seconds * 1000)),
  });
  await vi.advanceTimersByTimeAsync(60_000);
  isOver = true;
  await vi.runAllTimersAsync();
  await told;
  vi.useRealTimers();
  expect(happened).toEqual(["Pull it.", "The red one.", "moves", "moves", "moves"]);
});
