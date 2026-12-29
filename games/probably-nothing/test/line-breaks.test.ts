import { expect, test } from "vitest";
import { brokenLines, halved } from "../src/engine/line-breaks.ts";

const letters = ({ length }: string) => length;
const broken = (text: string, most: number) => brokenLines(text, letters, most);

test("lines are about as long as each other, and end where somebody would breathe", () => {
  expect([
    broken("Good morning. I'm GM-9. I'm the radio.", 32),
    broken("Now. The notebook with everything that anybody ever did in it.", 34),
    broken("The plug is out, and it still rings! Pick it up.", 40),
    broken("That's you fully trained.", 32),
    broken("One thing somebody did. Like: I gave Sam two dollars.", 18),
    broken("People laughed at this coin for years and years and now they bow to it", 30),
  ]).toEqual([
    ["Good morning. I'm GM-9.", "I'm the radio."],
    ["Now. The notebook with everything", "that anybody ever did in it."],
    ["The plug is out,", "and it still rings! Pick it up."],
    ["That's you fully trained."],
    ["One thing somebody", "did. Like: I gave", "Sam two dollars."],
    ["People laughed at this coin", "for years and years", "and now they bow to it"],
  ]);
});

test("a break in the text stays, a word that is longer than a line is on its own, and two words are two lines", () => {
  expect([broken("One.\nTwo and three", 9), broken("a Donaudampfschifffahrt b", 10), halved("HODL TOGETHER"), halved("GM")]).toEqual([["One.", "Two", "and three"], ["a", "Donaudampfschifffahrt", "b"], ["HODL", "TOGETHER"], ["GM"]]);
});

test("the first word of a sentence isn't left behind on its own", () => {
  expect([broken("Try the same trick. Drop the ball in.", 18)]).toEqual([
    ["Try the", "same trick.", "Drop the ball in."],
  ]);
});
