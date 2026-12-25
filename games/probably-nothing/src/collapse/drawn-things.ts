import { Sheet, type Color, type Point } from "./wax.ts";

// Whatever turns up in more than one drawing, the way the same child draws it every time. What matters is drawn biggest.
// Only people, animals and robots have a face, as in the world.

export type Mood = "pleased" | "worried" | "asleep" | "oh" | "smug" | "proud";

/** A thing is gone round with its own crayon, or with the next one in the box where that wouldn't be seen. Black is for people, wheels and letters. */
const ROUND: Partial<Record<Color, Color>> = { white: "pencil", yellow: "orange", tan: "brown", grey: "pencil", pink: "red", lime: "green", sky: "blue", ice: "sky", lilac: "purple", peach: "brown", orange: "brown", black: "black" };
export const round = (color: Color): Color => ROUND[color] ?? color;

/** Eyes and a mouth. `size` is how far the eyes are apart. */
export function face(sheet: Sheet, x: number, y: number, size: number, mood: Mood = "pleased", { ink = "black" as Color, cheeks = false, look = 0 } = {}): void {
  const small = Math.max(1.7, size * 0.12);
  const thick = Math.max(2.4, size * 0.1);
  // One eye always comes out bigger than the other.
  const bigger = sheet.random.next() < 0.5 ? -1 : 1;
  for (const side of [-1, 1]) {
    const ex = x + (side * size) / 2;
    const eye = small * (side === bigger ? 1.22 : 0.86);
    if (mood === "asleep") sheet.line([[ex - size * 0.17, y - size * 0.02], [ex, y + size * 0.1], [ex + size * 0.17, y - size * 0.02]], ink, thick, 0.95, 0.8);
    else if (mood === "oh" || mood === "worried") {
      sheet.ball(ex, y, eye * 2.1, eye * 2.3, "white", { width: thick * 0.8, press: 1, edge: ink }).dot(ex + look * eye, y + eye * 0.3, eye * 1.5, ink);
      if (mood === "worried") sheet.line([[ex - side * size * 0.2, y - size * 0.46], [ex + side * size * 0.2, y - size * 0.32]], ink, thick * 0.9, 0.95, 0.8);
    } else sheet.dot(ex + look * eye, y, eye * 2, ink);
    if (cheeks) sheet.ball(ex + side * size * 0.22, y + size * 0.42, size * 0.16, size * 0.13, "pink", { edge: "pink", width: 3, press: 0.45 });
  }
  const my = y + size * 0.5;
  if (mood === "proud") {
    // A tooth at a time, until there is no more room.
    let along = x - size * 0.5;
    while (along < x + size * 0.46) {
      const [wide, high] = [size * (0.15 + sheet.random.next() * 0.09), size * (0.24 + sheet.random.next() * 0.14)];
      sheet.box(along, my, wide, high, "white", { width: thick * 0.62, press: 1, edge: ink });
      along += wide;
    }
  } else if (mood === "oh") sheet.ball(x, my + size * 0.1, size * 0.13, size * 0.18, "red", { width: thick * 0.8, edge: ink });
  else if (mood === "worried") sheet.line([[x - size * 0.3, my + size * 0.1], [x - size * 0.15, my], [x, my + size * 0.1], [x + size * 0.15, my], [x + size * 0.3, my + size * 0.1]], ink, thick, 0.95, 0.6);
  else if (mood === "smug") sheet.line([[x - size * 0.28, my], [x, my + size * 0.12], [x + size * 0.34, my - size * 0.14]], ink, thick, 0.95, 0.6);
  else sheet.line([[x - size * 0.34, my - size * 0.1], [x, my + size * (mood === "asleep" ? 0.06 : 0.2)], [x + size * 0.34, my - size * 0.1]], ink, thick, 0.95, 0.6);
}

/** Sitting up and looking out. `size` is the width of its head. */
export function cat(sheet: Sheet, x: number, y: number, size: number, color: Color, { mood = "pleased" as Mood, tail = 1, body = true, stripes = false } = {}): void {
  const w = size / 2;
  if (body) {
    sheet.line([[x + tail * w * 0.7, y + w * 2], [x + tail * w * 1.7, y + w * 1.9], [x + tail * w * 1.8, y + w * 1.1], [x + tail * w * 1.45, y + w * 0.7]], color, Math.max(6, size * 0.17), 0.9);
    sheet.shape([[x - w * 0.6, y + w * 0.5], [x - w * 0.85, y + w * 1.6], [x - w * 0.7, y + w * 2.2], [x + w * 0.7, y + w * 2.2], [x + w * 0.85, y + w * 1.6], [x + w * 0.6, y + w * 0.5]], color, { edge: round(color), width: Math.max(4, size * 0.07), press: 0.75 });
  }
  sheet.sides([[x - w, y + w * 0.15], [x - w * 0.92, y - w * 1.25], [x - w * 0.32, y - w * 0.78], [x + w * 0.32, y - w * 0.8], [x + w * 0.9, y - w * 1.3], [x + w, y + w * 0.12], [x + w * 0.6, y + w * 0.82], [x - w * 0.6, y + w * 0.82]], color, { edge: round(color), width: Math.max(4, size * 0.07), press: 0.75 });
  if (stripes) for (const dx of [-0.26, 0, 0.26]) sheet.line([[x + dx * w, y - w * 0.72], [x + dx * w * 0.9, y - w * 0.42]], "brown", Math.max(3, size * 0.06));
  face(sheet, x, y - w * 0.05, w * 0.95, mood);
  sheet.dot(x, y + w * 0.17, Math.max(3, size * 0.05), "pink");
  for (const side of [-1, 1]) for (const tilt of [-0.05, 0.2]) sheet.line([[x + side * w * 0.55, y + w * 0.22], [x + side * w * 1.3, y + w * (0.22 + tilt)]], "black", Math.max(2, size * 0.026), 0.9, 1);
}

/** Facing left, unless `way` is -1. `size` is half as long as it is. */
export function duck(sheet: Sheet, x: number, y: number, size: number, { mood = "pleased" as Mood, way = 1 } = {}): void {
  const at = (dx: number, dy: number): Point => [x + dx * size * way, y + dy * size];
  sheet.shape([at(-0.78, -0.12), at(-0.2, -0.2), at(0.5, -0.22), at(1.12, -0.62), at(1.02, 0.1), at(0.62, 0.55), at(-0.1, 0.66), at(-0.7, 0.46), at(-0.95, 0.14)], "yellow", { edge: "orange", press: 0.85, isLoose: false, width: Math.max(4, size * 0.07) });
  sheet.sides([at(-1.02, -0.78), at(-1.62, -0.6), at(-1.04, -0.42)], "orange", { edge: "red", width: Math.max(4, size * 0.06), press: 0.95 });
  sheet.ball(...at(-0.62, -0.62), size * 0.52, size * 0.5, "yellow", { edge: "orange", press: 0.85, isLoose: false, width: Math.max(4, size * 0.07) });
  const eye = at(-0.76, -0.74);
  if (mood === "asleep") sheet.line([[eye[0] - size * 0.14, eye[1]], [eye[0], eye[1] + size * 0.09], [eye[0] + size * 0.14, eye[1]]], "black", size * 0.07, 1, 0.6);
  else if (mood === "worried" || mood === "oh") sheet.ball(eye[0], eye[1], size * 0.15, size * 0.17, "white", { press: 1, width: size * 0.05 }).dot(eye[0] + size * 0.05 * way, eye[1] + size * 0.02, size * 0.11);
  else sheet.dot(eye[0], eye[1], size * 0.14);
  sheet.line([at(0.02, 0.02), at(0.28, 0.3), at(0.66, 0.02)], "orange", Math.max(4, size * 0.07));
}

/** A round head and a body like a bean. `size` is how tall. */
export function person(sheet: Sheet, x: number, foot: number, size: number, { top = "red" as Color, hair = "brown" as Color | null, skin = "peach" as Color, mood = "pleased" as Mood, arms = [[-0.27, 0.14], [0.27, 0.14]] as readonly Point[], legs = 0 } = {}): void {
  const thick = Math.max(4, size * 0.05);
  const head = size * 0.21;
  const y = (up: number) => foot - size * up;
  for (const side of [-1, 1]) sheet.line([[x + side * size * 0.07, y(0.32)], [x + side * size * (0.09 + legs), y(0.16)], [x + side * size * 0.1, y(0.01)], [x + side * size * 0.19, y(0)]], "black", thick);
  sheet.sides([[x - size * 0.1, y(0.6)], [x + size * 0.1, y(0.6)], [x + size * 0.17, y(0.3)], [x - size * 0.17, y(0.3)]], top, { width: thick, press: 0.8 });
  for (const [side, [dx, dy]] of arms.entries()) {
    const from: Point = [x + (side ? 1 : -1) * size * 0.1, y(0.54)];
    const hand: Point = [x + dx * size, y(0.54) + dy * size];
    sheet.line([from, [(from[0] + hand[0]) / 2, (from[1] + hand[1]) / 2 + size * 0.03], hand], "black", thick);
    // Fingers, and somebody has counted them.
    for (const spread of [-0.7, 0, 0.7]) {
      const angle = Math.atan2(hand[1] - from[1], hand[0] - from[0]) + spread;
      sheet.line([hand, [hand[0] + Math.cos(angle) * size * 0.06, hand[1] + Math.sin(angle) * size * 0.06]], "black", thick * 0.7, 0.9, 0.8);
    }
  }
  sheet.ball(x, y(0.79), head, head * 0.98, skin, { width: thick, press: 0.7 });
  if (hair) for (let i = 0; i < 7; i++) {
    const angle = Math.PI * (1.08 + (i / 6) * 0.84);
    sheet.line([[x + Math.cos(angle) * head * 0.8, y(0.79) + Math.sin(angle) * head * 0.8], [x + Math.cos(angle) * head * 1.3, y(0.79) + Math.sin(angle) * head * 1.22]], hair, thick * 1.1, 0.95, 1);
  }
  face(sheet, x, y(0.8), head * 0.85, mood);
}

/** Whoever takes things, as every child draws them: a striped jumper, something over the eyes and a woolly hat. */
export function burglar(sheet: Sheet, x: number, foot: number, size: number, { hat = "blue" as Color, hasMask = true, mood = "smug" as Mood, arms, legs }: { hat?: Color; hasMask?: boolean; mood?: Mood; arms: readonly Point[]; legs: number }): void {
  const y = (up: number) => foot - size * up;
  person(sheet, x, foot, size, { top: "white", hair: null, mood, arms, legs });
  for (const up of [0.52, 0.43, 0.34]) sheet.line([[x - size * (0.225 - up * 0.2), y(up)], [x + size * (0.225 - up * 0.2), y(up) - 1]], "black", size * 0.035);
  if (hasMask) sheet.line([[x - size * 0.2, y(0.827)], [x - size * 0.09, y(0.773)], [x + size * 0.08, y(0.773)], [x + size * 0.2, y(0.833)]], "black", size * 0.033);
  sheet.shape([[x - size * 0.21, y(0.9)], [x - size * 0.17, y(1.02)], [x, y(1.07)], [x + size * 0.17, y(1.02)], [x + size * 0.21, y(0.9)]], hat, { press: 0.9, width: size * 0.035 });
  sheet.line([[x - size * 0.23, y(0.89)], [x, y(0.91)], [x + size * 0.23, y(0.89)]], hat, size * 0.07, 0.95);
}

export function hamster(sheet: Sheet, x: number, y: number, size: number, color: Color, { mood = "pleased" as Mood } = {}): void {
  for (const side of [-1, 1]) sheet.ball(x + side * size * 0.62, y - size * 0.68, size * 0.25, size * 0.25, "pink", { edge: "red", press: 0.8 });
  sheet.ball(x, y, size, size * 0.92, color, { edge: round(color), press: 0.8, width: 7 });
  sheet.ball(x, y + size * 0.42, size * 0.52, size * 0.42, "white", { edge: "white", press: 0.9, width: 3 });
  face(sheet, x, y - size * 0.2, size * 0.62, mood, { cheeks: true });
  // Two teeth. There are always two teeth.
  const thick = Math.max(2.4, size * 0.05);
  sheet.box(x - size * 0.15, y + size * 0.21, size * 0.3, size * 0.26, "white", { width: thick, press: 1 }).line([[x, y + size * 0.21], [x, y + size * 0.46]], "black", thick, 0.95, 0.5);
  for (const side of [-1, 1]) sheet.line([[x + side * size * 0.82, y + size * 0.3], [x + side * size * 0.5, y + size * 0.46]], "brown", 6);
}

/** A woolly hat with a bobble. It sits on `y`. */
export function bobbleHat(sheet: Sheet, x: number, y: number, size: number, color: Color, band: Color): void {
  sheet.shape([[x - size * 0.7, y - size * 0.12], [x - size * 0.52, y - size * 0.7], [x, y - size * 0.98], [x + size * 0.52, y - size * 0.7], [x + size * 0.7, y - size * 0.12]], color, { press: 0.85, width: 6 });
  sheet.box(x - size * 0.8, y - size * 0.22, size * 1.6, size * 0.28, band, { press: 0.9, width: 6 });
  sheet.ball(x, y - size * 1.14, size * 0.24, size * 0.22, band, { press: 0.9, width: 5 });
}

export function house(sheet: Sheet, x: number, foot: number, size: number, { wall = "yellow" as Color, roof = "blue" as Color, tilt = 0 } = {}): void {
  const [c, s] = [Math.cos(tilt), Math.sin(tilt)];
  const at = (dx: number, up: number): Point => [x + dx * size * c + up * size * s, foot - up * size * c + dx * size * s];
  sheet.sides([at(-0.5, 0), at(-0.5, 0.66), at(0.5, 0.66), at(0.5, 0)], wall, { edge: round(wall), press: 0.75 });
  sheet.sides([at(-0.64, 0.64), at(0, 1.16), at(0.64, 0.64)], roof, { edge: round(roof), press: 0.8 });
  // A chimney stands square on the roof, whichever way the roof goes.
  sheet.sides([at(0.24, 0.98), at(0.36, 1.16), at(0.5, 1.02), at(0.4, 0.84)], "red", { width: 6, press: 0.8 });
  sheet.sides([at(-0.12, 0), at(-0.12, 0.3), at(0.12, 0.3), at(0.12, 0)], "red", { width: 6, press: 0.8 });
  for (const side of [-1, 1]) sheet.sides([at(side * 0.3 - 0.11, 0.36), at(side * 0.3 - 0.11, 0.56), at(side * 0.3 + 0.11, 0.56), at(side * 0.3 + 0.11, 0.36)], "ice", { edge: round(wall), width: Math.max(4, size * 0.045), press: 0.9 });
}

/** The sun lives in a corner. */
export function cornerSun(sheet: Sheet, x: number, y: number, size: number): void {
  const toLeft = x > 200 ? -1 : 1;
  for (let i = 0; i < 6; i++) {
    const angle = 0.1 + i * 0.27;
    const [dx, dy] = [Math.cos(angle) * toLeft, Math.sin(angle)];
    sheet.line([[x + dx * size * 1.16, y + dy * size * 1.16], [x + dx * size * (i % 2 ? 1.45 : 1.62), y + dy * size * (i % 2 ? 1.45 : 1.62)]], i % 2 ? "yellow" : "orange", 11, 0.9);
  }
  sheet.ball(x, y, size, size, "yellow", { edge: "orange", press: 0.85 });
}

export function cloud(sheet: Sheet, x: number, y: number, size: number, color: Color = "sky"): void {
  sheet.line([[x - size, y], [x - size * 0.9, y - size * 0.4], [x - size * 0.5, y - size * 0.4], [x - size * 0.3, y - size * 0.75], [x + size * 0.2, y - size * 0.7], [x + size * 0.35, y - size * 0.4], [x + size * 0.8, y - size * 0.45], [x + size, y], [x + size * 0.4, y + size * 0.14], [x, y + size * 0.04], [x - size * 0.5, y + size * 0.14], [x - size, y]], color, 8, 0.8);
}

/** The ground is a stripe at the bottom, with grass on it. */
export function ground(sheet: Sheet, y: number, color: Color = "green", grass: Color | null = "green"): void {
  sheet.fill([[4, y + 4], [220, y - 3], [460, y + 5], [676, y], [676, 512], [4, 512]], color, { lean: 0.05, press: 0.66, gap: 8, width: 12 });
  if (grass) for (let x = 14; x < 670; x += 17 + sheet.random.next() * 20) sheet.line([[x, y + 8], [x + 3, y - 12 - sheet.random.next() * 9]], grass, 5, 0.85, 1);
}

/** A bent arrow from the words to the thing. */
export function arrow(sheet: Sheet, points: readonly Point[], color: Color = "red", width = 6): void {
  sheet.line(points, color, width, 0.9);
  const [tip, before] = [points.at(-1)!, points.at(-2)!];
  const angle = Math.atan2(tip[1] - before[1], tip[0] - before[0]);
  for (const side of [-0.62, 0.62]) sheet.line([[tip[0] - Math.cos(angle + side) * width * 3.4, tip[1] - Math.sin(angle + side) * width * 3.4], tip], color, width, 0.9, 0.8);
}

/** Short lines beside something that shakes. */
export function wobbles(sheet: Sheet, x: number, y: number, size: number, way: 1 | -1, color: Color = "black"): void {
  for (const i of [0, 1, 2]) sheet.line([[x + way * i * size * 0.34, y - size * (0.6 - i * 0.12)], [x + way * (i * size * 0.34 + size * 0.16), y], [x + way * i * size * 0.34, y + size * (0.6 - i * 0.12)]], color, 5, 0.85);
}

export function drops(sheet: Sheet, points: readonly Point[], size = 9): void {
  for (const [x, y] of points) sheet.shape([[x, y - size * 1.5], [x + size * 0.75, y + size * 0.2], [x, y + size], [x - size * 0.75, y + size * 0.2]], "sky", { edge: "blue", width: 4, press: 0.8 });
}

/** Where something was: a line of dashes, all the way round it. */
export function dashes(sheet: Sheet, points: readonly Point[], color: Color, { width = 6, long = 13, gap = 11 } = {}): void {
  for (const [i, from] of points.entries()) {
    const to = points[i + 1];
    if (!to) break;
    const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
    const at = (along: number): Point => [from[0] + ((to[0] - from[0]) * along) / length, from[1] + ((to[1] - from[1]) * along) / length];
    for (let along = 0; along < length - 3; along += long + gap) sheet.line([at(along), at(Math.min(length, along + long))], color, width, 0.95, 1);
  }
}

export function yam(sheet: Sheet, x: number, y: number, size: number, color: Color, turn: number): void {
  const [c, s] = [Math.cos(turn), Math.sin(turn)];
  sheet.shape(([[-1, 0.05], [-0.62, -0.42], [0, -0.5], [0.6, -0.34], [1.06, 0.02], [0.55, 0.4], [-0.1, 0.52], [-0.66, 0.4]] as const).map(([dx, dy]) => [x + (dx * c - dy * s) * size, y + (dx * s + dy * c) * size] as const), color, { edge: round(color), press: 0.8, width: 6, lean: turn - 0.7 });
  for (const dx of [-0.35, 0.3]) sheet.line([[x + (dx * c - 0.1 * s) * size, y + (dx * s + 0.1 * c) * size], [x + ((dx + 0.2) * c - 0.1 * s) * size, y + ((dx + 0.2) * s + 0.1 * c) * size]], "brown", 4);
}
