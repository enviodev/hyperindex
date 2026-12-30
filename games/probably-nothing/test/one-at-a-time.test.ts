// What happens by itself: one thing at a time, a rest after it, and never into the story.
import { expect, test } from "vitest";
import { type Asking, type Kind, KINDS, type Now, OneAtATime } from "../src/engine/one-at-a-time.ts";

const QUIET: Now = { hall: 0, isStanding: false, says: null, untilStory: () => Infinity, eyesOn: null };
/** Lets so many seconds go by, eight pictures in each. Everybody who wants something asks in each of them, in this order. */
function hall(seconds: number, wants: readonly Asking[], { place = "ride", now = () => ({}), does = () => {} }: { place?: ConstructorParameters<typeof OneAtATime>[0]; now?: (second: number) => Partial<Now>; does?: (second: number, referee: OneAtATime) => void } = {}) {
  const referee = new OneAtATime(place);
  for (let picture = 0; picture < seconds * 8; picture++) {
    const second = picture / 8;
    referee.update(picture ? 1 / 8 : 0, { ...QUIET, ...now(second) });
    does(second, referee);
    for (const wish of wants) referee.asks(wish);
  }
  return { began: referee.begun.map(({ id, second, ends }) => `${id} ${second.toFixed(1)} to ${ends.toFixed(1)}`), refused: referee.refused };
}
const wish = (kind: Kind, more: { id?: string; seconds?: number } = {}): Asking => ({ kind, id: kind, seconds: 1, ...more });

test("whoever asks all the time still leaves six seconds between any two, and no kind comes twice in a row while others want to", () => {
  expect(hall(28, [wish("bird"), wish("wire")], { now: (second) => ({ hall: Math.floor(second / 14) }) })).toEqual({
    began: ["bird 0.0 to 1.0", "wire 7.0 to 8.0", "bird 14.0 to 15.0", "wire 21.0 to 22.0"],
    refused: {
      bird: { "something else is on": 4, "too soon after the last": 4, "the same again": 2 },
      wire: { "something else is on": 4, "too soon after the last": 4 },
    },
  });
});

test("where people lost what they had it is half as often, and nothing is only for fun", () => {
  expect(hall(27, [wish("bird"), wish("look")], { place: "quietRide" })).toEqual({
    began: ["look 0.0 to 1.0", "look 13.0 to 14.0", "look 26.0 to 27.0"],
    refused: { bird: { "not on this ride": 1 }, look: { "something else is on": 3, "too soon after the last": 2 } },
  });
});

test("nothing begins while somebody tells the story, before it, or until the eyes are back from it", () => {
  const says = (second: number) => (second >= 5 && second < 8 ? "story" : null);
  expect(hall(12, [wish("bird", { seconds: 2 })], { now: (second) => ({ says: says(second), untilStory: () => (second < 5 ? 5 - second : Infinity), eyesOn: second < 2 ? "stir" : null }) })).toEqual({
    began: ["bird 11.4 to 13.4"],
    refused: { bird: { "nobody has eyes for it": 1, "the story comes": 1, "somebody speaks": 1, "something else is on": 1 } },
  });
});

test("what the player does always goes first, and ends whatever was on", () => {
  expect(hall(9, [wish("bird", { seconds: 4 })], { does: (second, referee) => void (second === 1 && referee.answers(1)) })).toEqual({
    began: ["bird 0.0 to 1.0", "bird 8.0 to 12.0"],
    refused: { bird: { "something else is on": 2, "too soon after the last": 1, "too soon after the player": 1 } },
  });
});

test("a picture of the story that comes only once has its hall for itself until it has been", () => {
  const scene = wish("story-once", { id: "the lamp goes on" });
  expect(hall(14, [wish("bird"), scene], { now: (second) => ({ says: second < 2 ? "remark" : null, hall: second < 12 ? 0 : 1 }) })).toEqual({
    began: ["the lamp goes on 3.4 to 4.4", "bird 10.4 to 11.4"],
    refused: {
      bird: { "somebody speaks": 1, "kept for the story": 1, "something else is on": 2, "too soon after the last": 2 },
      "story-once": { "somebody speaks": 1, "it has been": 1 },
    },
  });
});

test("even what comes only once leaves a rest after the one before, and waits until the player is done", () => {
  const scenes = ["the lamp goes on", "the bell stops"].map((id) => wish("story-once", { id }));
  expect(hall(10, scenes, { does: (second, referee) => void (second === 6.5 && referee.answers(2)) }).began).toEqual(["the lamp goes on 0.0 to 1.0", "the bell stops 8.5 to 9.5"]);
});

test("the hall is free again when the picture of the story gives up", () => {
  const scene = wish("story-once", { id: "the lamp goes on" });
  // It only asks while somebody holds something.
  const does = (second: number, referee: OneAtATime) => void (second < 2 && referee.asks(scene));
  expect(hall(5, [wish("bird")], { does, now: (second) => ({ eyesOn: second < 2 ? "something else" : null }) }).began).toEqual(["bird 3.0 to 4.0"]);
});

test("three in a hall are enough, unless somebody stands there for a while", () => {
  const all = (Object.keys(KINDS) as Kind[]).filter((kind) => kind !== "story-once").map((kind) => wish(kind));
  expect([hall(41, all), hall(41, all, { now: () => ({ isStanding: true }) })].map(({ began }) => began.length)).toEqual([3, 5]);
});
