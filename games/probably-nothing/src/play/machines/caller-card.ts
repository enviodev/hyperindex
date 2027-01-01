import { Crayon } from "../../cabin/crayon.ts";
import { FONTS } from "../../engine/text.ts";
import type { Caller } from "../../story/script.ts";

/** Whoever rings the Helpline, from left to right on the switchboard. */
export const CALLERS = ["jar", "ticket", "envelope"] as const satisfies readonly Caller[];
/** As GM-9 calls them in the story: whoever reads one thing and is told of another looks for two. */
export const CALLER_WORDS: Record<Caller, string> = { jar: "JAR", ticket: "SLIP", envelope: "ENVELOPE" };
/** Dots of a card, with 250 for the picture. */
export const CALLER_CARD = { wide: 400, high: 336 } as const;
const PICTURES: Record<Caller, (draw: Crayon) => void> = {
  jar: (draw) => {
    draw.shape([[138, 66], [262, 66], [284, 100], [284, 232], [116, 232], [116, 100]], "sky", "blue");
    for (const [x, y] of [[152, 204], [200, 206], [248, 204], [176, 168], [226, 166], [200, 132]] as const) draw.ball(x, y, 25, "yellow", 1, "orange");
    draw.box(130, 30, 140, 36, "red");
  },
  ticket: (draw) => {
    const bite = (x: number, way: number) => [[x, 100], [x + way * 24, 112], [x + way * 32, 134], [x + way * 24, 156], [x, 168]] as const;
    draw.shape([[50, 50], [350, 50], ...bite(350, -1), [350, 218], [50, 218], ...[...bite(50, 1)].reverse()], "pink", "red");
    draw.duck(208, 158, 50);
  },
  envelope: (draw) => {
    draw.box(60, 44, 280, 184, "tan", "brown").line([[60, 44], [200, 150], [340, 44]], "brown", 9);
    draw.box(268, 60, 56, 62, "yellow", "orange");
  },
};

/** The card of a caller, from where the context is now. Somebody who can't read finds the picture, and nobody else is in doubt. */
export function drawCaller(context: CanvasRenderingContext2D, caller: Caller): void {
  const { wide, high } = CALLER_CARD;
  context.fillStyle = "#fbf3df";
  context.fillRect(0, 0, wide, high);
  PICTURES[caller](new Crayon(context, 11 + CALLERS.indexOf(caller) * 17));
  // In ink: wax is too pale to be read in the dark.
  context.font = `400 68px ${FONTS.hand}`;
  context.textAlign = "center";
  context.fillStyle = "#38312d";
  context.globalAlpha = 1;
  context.fillText(CALLER_WORDS[caller], wide / 2, high - 16);
}
