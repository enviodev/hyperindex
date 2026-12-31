import { expect, test } from "vitest";
import { paperOf, recordsWords } from "./recording-canvas.ts";
import { drawnWithoutReason, familyOf, LIMITS, secondsFor, type Sign, type TextLine, type WordsJudgeId, wrongWithWords } from "./texts.ts";

// On rides they are tried in judges-on-a-ride.late.ts. Everything that is written on whole rides is read in words.late.ts, and `node scripts/list-words.ts` prints it.
const [FIFTH_OVER, FIFTH_INSIDE] = [1.2, 0.8];

/** One text of a scene, on both screens, which anybody can read. */
const signs = (more: Partial<TextLine>, { name = "sign (a piece of the ride's sights)" }: { name?: string } = {}): Sign[] =>
  (["computer", "phone"] as const).map((screen) => ({ ride: "genesis", screen, hall: 1, side: "left", name, family: familyOf(name), kind: familyOf(name) && "mustBeRead", lines: [{ text: "ONE SMALL SIGN", pixels: 20, seconds: 9, contrast: 9, colors: "", isOnPaper: true, ...more }] }));
const needed = secondsFor("scene", ["ONE SMALL SIGN"]);
const TRIALS: Record<Exclude<WordsJudgeId, "over its paper">, readonly Sign[][]> = {
  "too small": [4, LIMITS.letters.computer / FIFTH_OVER, LIMITS.letters.computer / FIFTH_INSIDE].map((pixels) => signs({ pixels }).slice(0, 1)),
  "too short a time": [0.2, needed / FIFTH_OVER, needed / FIFTH_INSIDE].map((seconds) => signs({ seconds })),
  "never in the picture": [signs({ pixels: 0, seconds: 0 }).slice(1), signs({ pixels: 0, seconds: 0 }).slice(0, 1), signs({})],
  "too pale": [1.5, LIMITS.contrast.usual / FIFTH_OVER, LIMITS.contrast.usual / FIFTH_INSIDE].map((contrast) => signs({ contrast })),
  "on nobody knows what": [signs({ contrast: null }), signs({ contrast: null, pixels: 60 }), signs({})],
  "without a kind": [signs({}, { name: "a letter from the moon" }), signs({}, { name: "" }), signs({}, { name: "tag" })],
};
test("each judge of words finds a fault that is large and one that is a fifth past its limit, no other judge does, and what is a fifth inside is let through", () => {
  const found = Object.fromEntries(Object.entries(TRIALS).map(([id, trials]) => [id, trials.map((one) => [...new Set(wrongWithWords(one).map(({ what }) => what))])]));
  const large = [LIMITS.contrast.large / 2, LIMITS.contrast.large / FIFTH_OVER, LIMITS.contrast.large / FIFTH_INSIDE].map((contrast) => wrongWithWords(signs({ contrast, pixels: LIMITS.contrast.largeFrom })).map(({ what }) => what));
  expect({ found, large, drawnWithoutReason: drawnWithoutReason() }).toEqual({ found: Object.fromEntries(Object.keys(TRIALS).map((id) => [id, [[id], [id], []]])), large: [["too pale"], ["too pale"], []], drawnWithoutReason: [] });
});
test("what hangs in many halls only has to be read in one of them, and what is never read is told of once", () => {
  const [notice] = signs({}).slice(0, 1);
  const inHalls = (seconds: readonly number[]) => wrongWithWords(seconds.map((read, hall) => ({ ...notice!, hall, lines: notice!.lines.map((one) => ({ ...one, seconds: read })) }))).map(({ hall, what }) => `${what} in hall ${hall}`);
  expect({ once: inHalls([0.2, 9, 0.3]), never: inHalls([0.2, 0.4, 0.3]) }).toEqual({ once: [], never: ["too short a time in hall 1"] });
});

// ---- What a canvas tells ----

const written = (draw: (pen: CanvasRenderingContext2D) => void, height = 100) => {
  const sheet = recordsWords({} as HTMLCanvasElement);
  Object.assign(sheet, { width: 200, height });
  const pen = sheet.getContext("2d")!;
  Object.assign(pen, { font: '400 50px "Patrick Hand"', textAlign: "center", textBaseline: "middle", fillStyle: "#ffffff" });
  draw(pen);
  return paperOf(sheet)!.letterings;
};
test("a word knows what it stands on: the middle of a gradient, a tint on paper, a round patch, or nothing", () => {
  const ground = (draw: (pen: CanvasRenderingContext2D) => void) => written((pen) => (draw(pen), (pen.fillStyle = "#000000"), pen.fillText("GM", 100, 50))).map(({ ground: one, isOnNothing }) => (isOnNothing ? "nothing" : one));
  expect({
    gradient: ground((pen) => {
      const shade = pen.createLinearGradient(0, 0, 200, 0);
      shade.addColorStop(0, "#000000");
      shade.addColorStop(1, "#ffffff");
      pen.fillStyle = shade;
      pen.fillRect(0, 0, 200, 100);
    }),
    tint: ground((pen) => (pen.fillRect(0, 0, 200, 100), (pen.fillStyle = "rgba(0,0,0,.2)"), pen.fillRect(0, 0, 200, 100))),
    patch: ground((pen) => (pen.fillRect(0, 0, 200, 100), (pen.fillStyle = "#ff0000"), pen.beginPath(), pen.arc(100, 50, 45, 0, 7), pen.fill())),
    besideAPatch: ground((pen) => (pen.fillRect(0, 0, 200, 100), (pen.fillStyle = "#ff0000"), pen.beginPath(), pen.arc(100, 50, 45, 0, 7), pen.rect(0, 0, 1, 1), pen.fill(), pen.clearRect(0, 0, 200, 100))),
    paintedOver: written((pen) => ((pen.fillStyle = "#000000"), pen.fillText("GM", 100, 50), (pen.fillStyle = "#ffffff"), pen.fillRect(0, 0, 200, 100))),
  }).toEqual({ gradient: ["#808080"], tint: ["#cccccc"], patch: ["#ff0000"], besideAPatch: ["nothing"], paintedOver: [] });
});
test("whoever writes letter by letter has written words", () => {
  const words = written((pen) => {
    pen.fillStyle = "#000000";
    let x = 40;
    for (const letter of "TO GO") {
      if (letter !== " ") pen.fillText(letter, x, 50);
      x += pen.measureText(letter).width + (letter === " " ? 6 : 1);
    }
  });
  expect(words.map(({ text }) => text)).toEqual(["TO GO"]);
});
test("a word that leaves its paper is found, by far and by a hair, and one with room beside it isn't", () => {
  const room = (width: number) => written((pen) => {
    const wide = pen.measureText("HELLO").width * width;
    pen.fillRect(100 - wide / 2, 0, wide, 100);
    pen.fillStyle = "#000000";
    pen.fillText("HELLO", 100, 50);
  })[0]!.room;
  // Each end needs 2% of the word's width.
  expect([0.5, 1 + 0.04 / FIFTH_OVER, 1 + 0.04 / FIFTH_INSIDE].map((width) => room(width) < 0.02)).toEqual([true, true, false]);
});
