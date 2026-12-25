import type * as THREE from "three";
import { FONTS } from "../engine/text.ts";
import { paperMaterial } from "./den-pages.ts";

/** Metres, and dots to a metre. */
export const POSTER = { width: 3, height: 2.2 } as const;
const FINE = 640;
const PAPER = "#fbf3df";
const INK = "#241a12";
const RED = "#b8372a";
const NIGHT = "#1d2436";
/** What the big board says first, about the indexers with the right answer. */
export function headline(built: number): readonly [string, string] {
  if (built === 0) return ["No machine yet.", "You can build one."];
  return built === 1 ? ["You built 1 machine.", "It's real."] : [`You built ${built} machines.`, "They're real."];
}

/** The big board: three things, so that they can be read from the wagon and on a phone. */
export function drawPoster(built: number): THREE.MeshStandardMaterial {
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = [POSTER.width * FINE, POSTER.height * FINE];
  const context = canvas.getContext("2d")!;
  context.fillStyle = PAPER;
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.textAlign = "center";
  /** As big as `size`, or as fits in `room`. */
  const write = (text: string, y: number, size: number, { color = INK, room = 1800 } = {}) => {
    const set = (now: number) => (context.font = `400 ${now}px ${FONTS.hand}`);
    set(size);
    const wide = context.measureText(text).width;
    if (wide > room) set((size * room) / wide);
    context.fillStyle = color;
    context.fillText(text, canvas.width / 2, y);
  };
  const [what, why] = headline(built);
  write(what, 290, 290);
  write(why, 580, 290, { color: RED });
  context.fillStyle = NIGHT;
  context.fillRect(60, 690, 1800, 300);
  write("You can have one at home.", 897, 200, { color: "#9be3b4", room: 1700 });
  write("envio.dev", 1310, 400);
  return paperMaterial(canvas, 0.1);
}
