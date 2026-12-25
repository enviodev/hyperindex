import type * as THREE from "three";
import { FONTS } from "../engine/text.ts";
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
  poster: { x: 0, y: 0, width: 3, height: 2.2 },
  chair: { x: 0, y: 1420, width: 0.86, height: 0.3 },
  duck: { x: 560, y: 1420, width: 0.86, height: 0.3 },
  letter: { x: 1120, y: 1420, width: 1.2, height: 0.82 },
  asleep: { x: 0, y: 1634, width: 0.4, height: 0.26 },
} as const satisfies Record<string, Place>;
export type SignId = keyof typeof SIGNS;
export function signCell(id: SignId): Cell {
  const { x, y, width, height } = SIGNS[id];
  return [x / SIZE, y / SIZE, (x + width * FINE) / SIZE, (y + height * FINE) / SIZE];
}

const PAPER = "#fbf3df";
const INK = "#241a12";
const RED = "#b8372a";
const NIGHT = "#1d2436";
/** What the big board says first, about the indexers with the right answer. */
export function headline(built: number): readonly [string, string] {
  if (built === 0) return ["No indexers yet.", "You can build one."];
  return built === 1 ? ["You built 1 indexer.", "It's real."] : [`You built ${built} indexers.`, "They're real."];
}

export function drawSigns(built: number): THREE.MeshStandardMaterial {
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

  // Three things, so that they can be read from the wagon and on a phone.
  paper("poster");
  const [middle, room] = [960, 1800];
  const [what, why] = headline(built);
  write(what, middle, 290, 290, { room, align: "center" });
  write(why, middle, 580, 290, { room, align: "center", color: RED });
  context.fillStyle = NIGHT;
  context.fillRect(60, 690, 1800, 300);
  write("pnpx envio init", middle, 897, 200, { font: FONTS.screen, weight: 600, color: "#9be3b4", room: 1700, align: "center" });
  write("envio.dev", middle, 1310, 400, { room, align: "center" });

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
