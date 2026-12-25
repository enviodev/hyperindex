// How it went, for a friend: which goes were wrong and which was right, and nothing about the question.
import { Sheet } from "../collapse/wax.ts";
import { signsFor } from "./any-day.ts";
import { GOES } from "./todays-question.ts";

/** Whether each go was right. At most three, and nothing comes after a right one. */
export type Marks = readonly boolean[];
export const isOver = (marks: Marks): boolean => marks.length === GOES || marks.at(-1) === true;

const LINES = ["First go!", "Second go.", "Third go. Phew."];
/** The signs are for whoever sees them, and the words for whoever has them read out. */
export const textFor = (today: string, marks: Marks): string => `Today's box, ${signsFor(today)[0]}: ${marks.map((isRight) => (isRight ? "✓" : "✗")).join(" ")} ${marks.at(-1) ? LINES[marks.length - 1] : "The box won."}`;

/** Three squares under or beside each other, and in each what became of that go. */
export function drawMarks(sheet: Sheet, marks: Marks, { x, y, size, step }: { x: number; y: number; size: number; step: { x: number; y: number } }): void {
  for (let go = 0; go < GOES; go++) {
    const [left, top] = [x + step.x * go, y + step.y * go];
    sheet.box(left, top, size, size, "white", { width: size * 0.07, press: 0.5 });
    const at = (dx: number, dy: number) => [left + dx * size, top + dy * size] as const;
    const isRight = marks[go];
    if (isRight) sheet.line([at(0.16, 0.5), at(0.42, 0.82), at(1.02, -0.02)], "green", size * 0.17, 1);
    else if (isRight === false) sheet.line([at(0.2, 0.2), at(0.82, 0.84)], "red", size * 0.15, 1).line([at(0.84, 0.16), at(0.18, 0.86)], "red", size * 0.15, 1);
  }
}

const PICTURE = { width: 1200, height: 630 };
/** A box with its lid open and three squares on the front. Without `marks` it is still shut: that is the picture of the link itself. */
export function drawTodaysBox({ today, marks, address }: { today: string | null; marks: Marks; address: string }): HTMLCanvasElement {
  const sheet = new Sheet({ ...PICTURE, seed: "today's box", paper: "#fbf1d4" });
  const isOpen = marks.length > 0;
  sheet.fill([[40, 540], [1160, 520], [1160, 575], [40, 590]], "orange", { press: 0.35, gap: 12, width: 18 });
  if (isOpen) {
    sheet.sides([[330, 226], [196, 150], [252, 120], [372, 190]], "tan", { width: 9 }).sides([[870, 226], [1004, 150], [948, 120], [828, 190]], "tan", { width: 9 });
    sheet.sides([[330, 226], [372, 190], [828, 190], [870, 226]], "brown", { width: 9, press: 0.9 });
  } else {
    sheet.sides([[330, 226], [392, 168], [808, 168], [870, 226]], "tan", { width: 9, press: 0.75 }).line([[600, 170], [600, 226]], "red", 20, 1);
    sheet.ball(562, 146, 36, 20, "red", { press: 0.9, isLoose: false }, 0.35).ball(638, 146, 36, 20, "red", { press: 0.9, isLoose: false }, -0.35);
  }
  sheet.box(330, 226, 540, 316, "tan", { width: 10, press: 0.75 });
  sheet.write("TODAY", 600, 322, 92, "black", { align: "center", press: 1 });
  if (isOpen) drawMarks(sheet, marks, { x: 412, y: 370, size: 112, step: { x: 132, y: 0 } });
  else sheet.write("?", 600, 508, 176, "red", { align: "center", press: 1 });
  sheet.write(today ? signsFor(today)[0]! : "One question. Three goes.", 600, 92, 66, "blue", { align: "center" });
  sheet.write(address, 600, 616, 34, "pencil", { align: "center" });
  return sheet.canvas();
}
