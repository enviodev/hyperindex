import type * as THREE from "three";
import { FONTS } from "../engine/text.ts";
import type { Built } from "./what-they-built.ts";
import { paperMaterial, type Cell } from "./den-pages.ts";

const SIZE = 2048;
/** Dots to a metre. */
const FINE = 640;
interface Place {
  x: number;
  y: number;
  /** Metres. */
  width: number;
  height: number;
}
/** Everything there is to read around the last stop, on one canvas, so that it is drawn at once. */
export const SIGNS = {
  poster: { x: 0, y: 0, width: 3, height: 1.56 },
  notices: { x: 0, y: 1004, width: 3, height: 0.62 },
  chair: { x: 0, y: 1406, width: 0.86, height: 0.3 },
  duck: { x: 560, y: 1406, width: 0.86, height: 0.3 },
  letter: { x: 1120, y: 1406, width: 1.2, height: 0.82 },
  asleep: { x: 0, y: 1620, width: 0.4, height: 0.26 },
} as const satisfies Record<string, Place>;
export type SignId = keyof typeof SIGNS;
export function signCell(id: SignId): Cell {
  const { x, y, width, height } = SIGNS[id];
  return [x / SIZE, y / SIZE, (x + width * FINE) / SIZE, (y + height * FINE) / SIZE];
}

const PAPER = "#fbf3df";
const INK = "#241a12";
const RED = "#b8372a";
const GREEN = "#2c6b4c";
const NIGHT = "#1d2436";
/** What fits under the headline. The rest is counted. */
const ROWS = 4;

const NOTICES = [
  ["WHAT WAS REAL", "Every number. Every date.", "Everything on every shelf.", "Read from the chain by HyperSync."],
  ["WHAT WE MADE UP", "The railway. The hats. The year.", "Ines and Lucía. But people do send", "money home like that, every week."],
  ["BEFORE YOU GO", "Send NOTHING to the twelve words.", "Never type your own words", "into a window that asks you first."],
] as const;

/** 19,537,182 is "19.5 million". */
export const roughly = (count: number): string => (count >= 1e6 ? `${(Math.floor(count / 1e5) / 10).toLocaleString("en-US")} million` : count.toLocaleString("en-US"));

export function drawSigns({ count, extra, counted, blocks, seconds, isRecorded, code }: Built): THREE.MeshStandardMaterial {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = SIZE;
  const context = canvas.getContext("2d")!;
  const paper = (id: SignId, color = PAPER) => {
    const { x, y, width, height } = SIGNS[id];
    context.fillStyle = color;
    context.fillRect(x, y, width * FINE, height * FINE);
    return { x, y };
  };
  /** As big as `size`, or as fits in `room`. */
  const write = (text: string, x: number, y: number, size: number, { color = INK, font = FONTS.hand, weight = 400, room = Infinity, align = "left" as CanvasTextAlign } = {}): number => {
    const set = (now: number) => (context.font = `${weight} ${now}px ${font}`);
    set(size);
    const wide = context.measureText(text).width;
    if (wide > room) set((size * room) / wide);
    context.fillStyle = color;
    context.textAlign = align;
    context.fillText(text, x, y);
    return context.measureText(text).width;
  };

  paper("poster");
  const left = 56;
  const room = 860;
  write(count ? `YOU BUILT ${count}` : "NO INDEXERS YET.", left, 150, 156, { room });
  write(count ? `${count === 1 ? "INDEXER" : "INDEXERS"}. ${count === 1 ? "It's" : "They're"} real.` : "The first one is small.", left, 280, 122, { room, color: RED });
  write("An indexer reads the notebook for you,", left, 354, 50, { room });
  write("and keeps the answer ready.", left, 408, 50, { room });
  if (count) {
    const shown = counted.slice(0, ROWS);
    for (const [i, { answer, what }] of shown.entries()) {
      const y = 494 + i * 72;
      const along = write(answer, left, y, 62, { font: FONTS.sign, weight: 600, color: GREEN });
      write(what, left + along + 18, y, 46, { room: room - along - 18 });
    }
    const y = 494 + shown.length * 72;
    const others = count - shown.length;
    if (others > 0) write(`and ${others} more${extra ? `, and ${extra} for practice` : ""}.`, left, y - 8, 44);
    write(`${roughly(blocks)} blocks looked through`, left, y + 82, 66, { room, color: RED });
    write(`in ${seconds} ${seconds === 1 ? "second" : "seconds"}.${isRecorded ? " Timed when we recorded it." : ""}`, left, y + 144, 56, { room });
  } else {
    write("Most of one fits on this board.", left, 560, 62, { room, color: GREEN });
    write("You can stop the wagon and build one", left, 660, 50, { room });
    write("on any ride. The television helps.", left, 716, 50, { room });
  }

  const [screen, wide] = [960, 904];
  context.fillStyle = NIGHT;
  context.fillRect(screen, 44, wide, 592);
  for (const [i, line] of code.entries()) write(line, screen + 24, 92 + i * 46, 36, { font: FONTS.screen, weight: 600, color: line.startsWith("    ") ? "#ffd98a" : "#e8eefc", room: wide - 44 });
  write("That's the whole brain of one.", screen, 706, 58, { room: wide });
  write(count ? "BUILD THE NEXT ONE AT HOME:" : "YOU CAN BUILD ONE TOO:", screen, 776, 60, { room: wide, color: RED });
  context.fillStyle = NIGHT;
  context.fillRect(screen, 806, 500, 88);
  write("pnpx envio init", screen + 26, 864, 48, { font: FONTS.screen, weight: 600, color: "#9be3b4", room: 450 });
  write("envio.dev", screen + wide, 886, 112, { room: 380, align: "right" });

  const notices = paper("notices", "#f6ead0");
  for (const [column, [title, ...lines]] of NOTICES.entries()) {
    const x = notices.x + 40 + column * 632;
    write(title, x, notices.y + 82, 74, { font: FONTS.sign, weight: 700, room: 590, color: column === 2 ? RED : INK });
    for (const [i, line] of lines.entries()) write(line, x, notices.y + 162 + i * 66, 52, { font: FONTS.sign, weight: 600, room: 590 });
  }

  const chair = paper("chair", "#e8cf9a");
  write("THE BOSS'S CHAIR", chair.x + 275, chair.y + 88, 76, { room: 500, align: "center" });
  write("Nobody needed one.", chair.x + 275, chair.y + 156, 56, { room: 500, align: "center" });
  const ticket = paper("duck", "#ffd9cf");
  write("ONE DUCK. PAID IN FULL,", ticket.x + 275, ticket.y + 84, 60, { room: 500, align: "center" });
  write("at the price on the day we filed.", ticket.x + 275, ticket.y + 146, 42, { room: 500, align: "center" });

  const asleep = paper("asleep", "#cfe3ee");
  write("Zzz", asleep.x + 128, asleep.y + 122, 130, { room: 220, align: "center", color: "#33518c" });

  // Shut, so that what is in it is still to come.
  const letter = paper("letter");
  context.strokeStyle = "#a98a62";
  context.lineWidth = 9;
  context.lineJoin = "round";
  context.strokeRect(letter.x + 8, letter.y + 8, 752, 508);
  context.beginPath();
  for (const [x, y] of [[8, 8], [384, 206], [760, 8]] as const) context.lineTo(letter.x + x, letter.y + y);
  context.stroke();
  context.fillStyle = RED;
  context.beginPath();
  context.arc(letter.x + 384, letter.y + 196, 54, 0, Math.PI * 2);
  context.fill();
  for (const [i, text] of ["PULL THE LEVER", "WITH THE HARE"].entries()) write(text, letter.x + 384, letter.y + 366 + i * 112, 124, { room: 630, align: "center", color: RED });
  return paperMaterial(canvas, 0.1);
}
