import { statSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { type CardId, CARDS } from "../src/collapse/cards.ts";
import { NoteClock } from "../src/collapse/note-clock.ts";
import { type Box, labelFrom, type Lettering, LINE, noteLayout, peepsOut } from "../src/collapse/note-layout.ts";
import { sharedLayout } from "../src/collapse/shared-picture.ts";
import { markOf } from "../src/collapse/score.ts";
import { FOUND } from "../src/toys/masks.ts";
import { sharedFoundLayout } from "../src/toys/shared-picture.ts";
import { WAYS_BACK } from "../src/story/collapse-lines.ts";
import { childsLetters } from "./letter-widths.ts";

const all = CARDS.map(({ id }) => id);
const widthOf = childsLetters();

describe("the note about how it ended", () => {
  // The second as big as they get, the third as long as they get.
  const ways = [
    [{ text: WAYS_BACK.back, icon: "back" }, { text: WAYS_BACK.show, icon: "dart" }, { text: WAYS_BACK.again, icon: null }],
    [{ text: WAYS_BACK.railway, icon: "back" }, { text: WAYS_BACK.show, icon: "dart" }, { text: WAYS_BACK.back, icon: "back" }],
    [{ text: WAYS_BACK.show, icon: "dart" }, { text: WAYS_BACK.backToTheRoom, icon: "back" }, { text: WAYS_BACK.again, icon: null }],
  ] as const;
  const longest = [0, 20, 40, 60, 80].map((score) => ({ score: score + 19, mark: markOf(score), cards: 10, of: 10 })).reduce((a, b) => (widthOf(b.mark) > widthOf(a.mark) ? b : a));

  test.each([
    [{ width: 1280, height: 720 }, { paper: [1189, 669], really: 21, rows: [78, 60] }],
    [{ width: 844, height: 390 }, { paper: [820, 376], really: 16, rows: [54, 44] }],
    [{ width: 390, height: 844 }, { paper: [376, 830], really: 16, rows: [64, 52] }],
    [{ width: 360, height: 640 }, { paper: [344, 628], really: 15, rows: [54, 44] }],
  ])("fits on its paper, with letters that can be read, in a window of %o", (window, asked) => {
    const wrong: string[] = [];
    for (const card of CARDS) {
      for (const on of ways) {
        const { paper, isWide, page, drawing, title, cuts, words, punchline, really, cut, places, score, ways: buttons } = noteLayout({ card, score: longest, ways: on, window, widthOf });
        const says = (what: string, isRight: boolean) => isRight || wrong.push(`${card.id}: ${what}`);
        const taken = ({ lines, letters, y }: Lettering, line: number): Box => ({ x: 14, y, width: Math.max(...lines.map(widthOf)) * letters, height: lines.length * letters * line });
        const below = [taken(punchline, LINE.punchline), really, { ...places[0]!, height: places.at(-1)!.y + places.at(-1)!.height - places[0]!.y }, taken(score!, LINE.score), buttons[0]!, { ...buttons[1]!, width: buttons[2]!.x + buttons[2]!.width - buttons[1]!.x }];
        for (const [i, box] of below.entries()) {
          says(`part ${i} is over the edge`, box.x >= 0 && box.x + box.width <= words.width + 0.5 && box.y >= 0 && box.y + box.height <= words.height + 0.5);
          const next = below[i + 1];
          if (next) says(`part ${i} is over the next`, box.y + box.height <= next.y + 1);
        }
        const drawn: Box = { x: drawing.x, y: drawing.y, width: drawing.width, height: drawing.width * 0.75 };
        const named = taken(title, LINE.title);
        says("the title is over the drawing", named.y >= drawn.y + drawn.height - 1 || named.y + named.height <= drawn.y + 1);
        says("the title is over the edge", named.y >= 0 && named.x + named.width <= page.width && Math.max(named.y + named.height, drawn.y + drawn.height) <= page.height + 1);
        says("the page and the words are over each other", isWide ? page.x + page.width === words.x : page.y + page.height === words.y);
        says("the fold goes through the words", cut > below[0]!.y + below[0]!.height - 1 && cut < really.y + 1);
        says("the folds aren't one after the other", cuts.every((at, i) => i < 2 || Math.sign(at - cuts[i - 1]!) === Math.sign(cuts[1]! - cuts[0]!)));
        says("the paper isn't in the window", paper.x >= 0 && paper.y >= 0 && paper.x + paper.width <= window.width && paper.y + paper.height <= window.height);
        for (const [i, { width, height, letters, icon }] of buttons.entries()) {
          says(`label ${i} is small`, letters >= 16);
          says(`label ${i} is over its icon`, labelFrom(icon, height) + widthOf(on[i]!.text) * letters <= width);
        }
        says("the sizes", JSON.stringify({ paper: [paper.width, paper.height], really: really.letters, rows: [buttons[0]!.height, buttons[1]!.height] }) === JSON.stringify(asked));
      }
    }
    expect([...new Set(wrong)]).toEqual([]);
  });

  test("opens by itself or by a press, and never lets a press through that was meant for something else", () => {
    const after = (clock: NoteClock, seconds: number) => {
      const opened: number[] = [];
      for (let i = 0; i < Math.round(seconds * 100); i++) for (const beat of clock.advance(0.01)) if (beat.what === "opens") opened.push(beat.fold);
      return { isOpen: clock.isOpen, isReady: clock.isReady, opened };
    };
    const fresh = () => new NoteClock({ folds: 3, isOwned: false, isStill: false });
    const [byItself, early, twice, owned, still] = [fresh(), fresh(), fresh(), new NoteClock({ folds: 3, isOwned: true, isStill: false }), new NoteClock({ folds: 3, isOwned: false, isStill: true })];
    const pressed = (clock: NoteClock, seconds: number) => {
      clock.press();
      return after(clock, seconds);
    };
    expect({
      byItself: [after(byItself, 1.95), after(byItself, 2.4), after(byItself, 0.2)],
      early: [after(early, 0.5), pressed(early, 0.4), pressed(early, 0.1)],
      twice: [after(twice, 1), pressed(twice, 0.5), pressed(twice, 0.1), after(twice, 0.4)],
      owned: [after(owned, 0.6), after(owned, 0.2)],
      still: [after(still, 2.1), after(still, 2)],
    }).toEqual({
      byItself: [{ isOpen: false, isReady: false, opened: [] }, { isOpen: true, isReady: false, opened: [0, 1, 2, 3, 4] }, { isOpen: true, isReady: true, opened: [] }],
      early: [{ isOpen: false, isReady: false, opened: [] }, { isOpen: false, isReady: false, opened: [] }, { isOpen: true, isReady: false, opened: [0] }],
      twice: [{ isOpen: false, isReady: false, opened: [] }, { isOpen: true, isReady: false, opened: [0, 1] }, { isOpen: true, isReady: false, opened: [4] }, { isOpen: true, isReady: true, opened: [] }],
      owned: [{ isOpen: true, isReady: false, opened: [] }, { isOpen: true, isReady: true, opened: [] }],
      still: [{ isOpen: true, isReady: false, opened: [0] }, { isOpen: true, isReady: true, opened: [3, 4] }],
    });
  });

  test("shows a corner of one that hasn't been found, and never of one that would give the story away", () => {
    const spoils: CardId[] = ["robot", "words", "snooze", "stayed-up"];
    expect([["tin"], ["tin", "rubber", "yams"], all.filter((id) => !spoils.includes(id)), all].map((found) => peepsOut(found as CardId[]))).toEqual([
      { place: "rubber", isBlank: false },
      { place: "cats", isBlank: false },
      { place: "robot", isBlank: true },
      null,
    ]);
  });
});

test("the picture for a friend can be cut square, and is small enough for every chat", () => {
  const wrong = CARDS.filter(({ id }) => {
    const { title, punchline, drawing } = sharedLayout(id, widthOf);
    const isInside = [title, punchline].every(({ lines, letters }) => lines.every((line) => widthOf(line) * letters <= 630));
    const clear = title.lines.length * title.letters * LINE.title + punchline.lines.length * punchline.letters * LINE.punchline;
    return !isInside || drawing.y < clear || title.letters < 56 || statSync(new URL(`../public/cards/${id}.png`, import.meta.url)).size > 150_000;
  });
  expect(wrong).toEqual([]);
});

test("the picture of a toy or a mask can be cut square with its whole name, and is small enough for every chat", () => {
  const wrong = FOUND.filter(({ id }) => {
    const { title, drawing } = sharedFoundLayout(id, widthOf);
    const isInside = title.lines.every((line) => widthOf(line) * title.letters <= 630);
    return !isInside || drawing.y < title.lines.length * title.letters * LINE.title || title.letters < 56 || statSync(new URL(`../public/cards/${id}.png`, import.meta.url)).size > 150_000;
  });
  expect(wrong.map(({ id }) => id)).toEqual([]);
});
