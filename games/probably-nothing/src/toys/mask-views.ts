import { clamp, smoothstep } from "../engine/math.ts";
import { FONTS } from "../engine/text.ts";
import type { MaskId } from "./masks.ts";

// How the ride looks from behind each mask: the edge of it all round the picture, and what it does there. All of it
// is drawn, and the middle stays free, since somebody has a ride to look at.

export type Pencil = CanvasRenderingContext2D;
export interface View {
  /** How long its trick takes. */
  seconds: number;
  /** `edge` is a comfortable width for whatever is at the edge, in pixels. `age` counts the seconds of its trick, and is null while there is none. */
  draw(pencil: Pencil, size: { width: number; height: number; edge: number }, age: number | null): void;
}

const INK = "#4b2f22";
const WHITE = "#fffaf0";

/** The mask all round, with a soft hole to look through. */
function edgeOf(pencil: Pencil, { width, height }: { width: number; height: number }, color: string, [side, top, bottom, round]: readonly [number, number, number, number]): void {
  const hole = () => pencil.roundRect(side, top, width - side * 2, height - top - bottom, round);
  pencil.beginPath();
  pencil.rect(-4, -4, width + 8, height + 8);
  hole();
  pencil.fillStyle = color;
  pencil.fill("evenodd");
  crayon(pencil, { width, height }, hole);
  pencil.beginPath();
  hole();
  pencil.strokeStyle = INK;
  pencil.lineWidth = 3;
  pencil.stroke();
}
/** Strokes across the paper, always the same ones, lighter and darker. Round the hole it is a bit darker, since it is thick. */
function crayon(pencil: Pencil, { width, height }: { width: number; height: number }, hole: () => void): void {
  pencil.save();
  pencil.beginPath();
  pencil.rect(0, 0, width, height);
  hole();
  pencil.clip("evenodd");
  pencil.beginPath();
  hole();
  pencil.lineWidth = 22;
  pencil.strokeStyle = "rgba(75,47,34,0.1)";
  pencil.stroke();
  pencil.lineCap = "round";
  for (const color of ["rgba(255,255,255,0.2)", "rgba(75,47,34,0.07)"]) {
    pencil.beginPath();
    const step = color.startsWith("rgba(255") ? 17 : 23;
    for (let x = -height; x < width; x += step) {
      const wobble = Math.sin(x * 12.9) * 6;
      pencil.moveTo(x + wobble, height);
      pencil.lineTo(x + height + wobble * 2, 0);
    }
    pencil.lineWidth = step * 0.36;
    pencil.strokeStyle = color;
    pencil.stroke();
  }
  pencil.restore();
}
function blob(pencil: Pencil, x: number, y: number, wide: number, high: number, color: string, isDrawnRound = false): void {
  pencil.beginPath();
  pencil.ellipse(x, y, Math.max(0, wide), Math.max(0, high), 0, 0, Math.PI * 2);
  pencil.fillStyle = color;
  pencil.fill();
  if (!isDrawnRound) return;
  pencil.strokeStyle = INK;
  pencil.lineWidth = 3;
  pencil.stroke();
}
/** A word in a bubble. It comes with a hop and goes when its time is over. */
function says(pencil: Pencil, text: string, x: number, y: number, letters: number, age: number, [from, to]: readonly [number, number]): void {
  if (age < from || age > to) return;
  const size = 0.7 + 0.3 * smoothstep(0, 0.15, age - from);
  pencil.save();
  pencil.translate(x, y);
  pencil.scale(size, size);
  pencil.font = `${letters}px ${FONTS.hand}`;
  pencil.textAlign = "center";
  pencil.textBaseline = "middle";
  const wide = pencil.measureText(text).width + letters;
  pencil.beginPath();
  pencil.roundRect(-wide / 2, -letters * 0.75, wide, letters * 1.5, letters * 0.6);
  pencil.fillStyle = WHITE;
  pencil.fill();
  pencil.strokeStyle = INK;
  pencil.lineWidth = 3;
  pencil.stroke();
  pencil.fillStyle = INK;
  pencil.fillText(text, 0, letters * 0.06);
  pencil.restore();
}
/** Up to one and down again, both in `ease` seconds. */
const thereAndBack = (age: number | null, seconds: number, ease = 0.3): number => (age === null ? 0 : smoothstep(0, ease, age) * (1 - smoothstep(seconds - ease, seconds, age)));
const lettersFor = ({ width, height }: { width: number; height: number }): number => clamp(Math.min(width, height) * 0.085, 26, 64);

/** Feathers, squares or teeth, side by side round the whole picture. `offset` moves all of them on by so many of their places. */
function allRound({ width, height }: { width: number; height: number }, wide: number, offset: number, draw: (x: number, y: number, inward: number, i: number) => void): void {
  const long = 2 * (width + height);
  const count = Math.round(long / wide);
  for (let i = 0; i < count; i++) {
    let along = ((((i + offset) % count) + count) % count) * (long / count);
    if (along < width) draw(along, 0, 0, i);
    else if ((along -= width) < height) draw(width, along, Math.PI / 2, i);
    else if ((along -= height) < width) draw(width - along, height, Math.PI, i);
    else draw(0, height - (along - width), -Math.PI / 2, i);
  }
}

export const VIEWS: Readonly<Record<MaskId, View>> = {
  me: {
    seconds: 2.8,
    draw(pencil, { width, height }, age) {
      const part = age === null ? 0 : smoothstep(0, 0.8, age);
      if (part === 0) return;
      pencil.globalAlpha = 1 - smoothstep(2.3, 2.8, age!);
      pencil.beginPath();
      pencil.arc(width / 2, height * 0.42, Math.min(width, height) * 0.36, Math.PI * 0.82, Math.PI * (0.82 - 0.64 * part), true);
      pencil.strokeStyle = "#e2483b";
      pencil.lineWidth = Math.min(width, height) * 0.028;
      pencil.lineCap = "round";
      pencil.stroke();
      pencil.globalAlpha = 1;
    },
  },
  fox: {
    seconds: 4,
    draw(pencil, size, age) {
      const { width, height, edge } = size;
      edgeOf(pencil, size, "#f08a35", [edge * 0.7, edge * 0.62, edge * 0.75, edge * 2.6]);
      for (const side of [-1, 1]) {
        const x = width / 2 + side * width * 0.5;
        for (const [far, up, round] of [[0.1, 1.5, 0.95], [1, 0.72, 0.85], [1.95, 0.3, 0.75], [0.2, 2.6, 0.6]] as const) blob(pencil, x - side * far * edge, height - up * edge, round * edge, round * edge * 0.85, WHITE);
      }
      // The tip of a long nose, which is always in the picture.
      blob(pencil, width / 2, height + edge * 0.12, edge * 1.5, edge * 1.08, "#f08a35", true);
      blob(pencil, width / 2, height - edge * 0.66, edge * 0.46, edge * 0.34, INK);
      blob(pencil, width / 2 - edge * 0.14, height - edge * 0.76, edge * 0.11, edge * 0.08, "#fff");
      if (age === null) return;
      const letters = lettersFor(size);
      for (const [i, [x, y, big]] of ([[0.3, 0.6, 0.9], [0.7, 0.42, 0.9], [0.48, 0.24, 1.25]] as const).entries()) says(pencil, "sure?", width * x, height * y, letters * big, age, [i * 0.6, 4 - i * 0.15]);
    },
  },
  glasses: {
    seconds: 2,
    draw(pencil, size) {
      const { width, edge } = size;
      const [side, top] = [edge * 0.5, edge * 0.85];
      edgeOf(pencil, size, "#e8483c", [side, top, side, edge * 1.1]);
      // What sits on the nose.
      pencil.beginPath();
      pencil.moveTo(width / 2 - edge * 1.7, top - 2);
      pencil.quadraticCurveTo(width / 2 - edge * 0.62, top, width / 2 - edge * 0.55, top + edge * 0.95);
      pencil.quadraticCurveTo(width / 2, top + edge * 1.35, width / 2 + edge * 0.55, top + edge * 0.95);
      pencil.quadraticCurveTo(width / 2 + edge * 0.62, top, width / 2 + edge * 1.7, top - 2);
      pencil.fillStyle = "#e8483c";
      pencil.fill();
      pencil.strokeStyle = INK;
      pencil.lineWidth = 3;
      pencil.stroke();
      pencil.fillStyle = "#ff8d7c";
      for (const x of [0.1, 0.62]) {
        pencil.beginPath();
        pencil.roundRect(width * x, edge * 0.18, width * 0.24, edge * 0.16, edge * 0.08);
        pencil.fill();
      }
    },
  },
  nobody: {
    seconds: 3.6,
    draw(pencil, size, age) {
      const { width, height, edge } = size;
      const looks = age === null ? 0 : Math.sin(clamp((age - 0.2) / 3, 0, 1) * Math.PI * 2) * edge * 0.55;
      pencil.save();
      pencil.translate(looks, 0);
      edgeOf(pencil, { width, height }, "#e6bb82", [edge * 0.72, edge * 0.8, edge * 0.8, edge * 2]);
      pencil.fillStyle = "#e6bb82";
      pencil.fillRect(-edge, 0, edge * 1.05, height);
      pencil.fillRect(width - edge * 0.05, 0, edge * 1.05, height);
      // Folds, as a bag has them.
      pencil.strokeStyle = "#bd8c53";
      pencil.lineWidth = 2.5;
      pencil.lineCap = "round";
      for (const [x1, y1, x2, y2] of [[0.2, 0.2, 1.5, 0.55], [0.3, 1.7, 0.42, 4.4], [2.4, 0.3, 4.6, 0.4]] as const) for (const side of [0, 1]) {
        pencil.beginPath();
        pencil.moveTo(side ? width - x1 * edge : x1 * edge, side ? height - y1 * edge : y1 * edge);
        pencil.lineTo(side ? width - x2 * edge : x2 * edge, side ? height - y2 * edge : y2 * edge);
        pencil.stroke();
      }
      pencil.restore();
      if (age !== null) says(pencil, "nobody here", width / 2, height * 0.24, lettersFor(size), age, [1, 3.5]);
    },
  },
  squares: {
    seconds: 3.4,
    draw(pencil, size, age) {
      const { width, height } = size;
      const [across, down] = [Math.round(width / (size.edge * 0.72)), Math.round(height / (size.edge * 0.72))];
      const [wide, side] = [width / across, height / down];
      const square = (x: number, y: number, color: string) => {
        pencil.fillStyle = color;
        pencil.fillRect(x, y, wide + 0.5, side + 0.5);
        pencil.fillStyle = "rgba(255,255,255,0.3)";
        pencil.fillRect(x + wide * 0.1, y + side * 0.1, wide * 0.78, side * 0.12);
      };
      const colors = ["#ffd23f", "#ffc02e", "#ffdf6b"];
      const loose = Math.round(across * 0.3);
      const isLoose = age !== null && age < 3.1;
      for (let x = 0; x < across; x++) for (let y = 0; y < down; y++) {
        const [fromSide, fromEnd] = [Math.min(x, across - 1 - x), Math.min(y, down - 1 - y)];
        // Stairs in the corners.
        if (fromSide > 0 && fromEnd > 0 && fromSide + fromEnd > 3) continue;
        if (isLoose && x === loose && y === 0) continue;
        square(x * wide, y * side, fromSide + fromEnd === 3 ? "#ff9a3d" : colors[(x * 7 + y * 5) % 3]!);
      }
      if (!isLoose) return;
      const falls = clamp((age - 0.25) / 0.7, 0, 1);
      const back = smoothstep(2.4, 3.1, age);
      square(loose * wide, Math.max(0, (falls ** 2 - back) * (height - side * 2)), colors[0]!);
    },
  },
  ghost: {
    seconds: 4.2,
    draw(pencil, size, age) {
      const { width, height, edge } = size;
      const sway = age === null ? 0 : Math.sin(age * 3.6) * thereAndBack(age, 3) * edge * 0.35;
      const wave = Math.max(edge * 1.5, width / 12);
      pencil.beginPath();
      pencil.rect(-4, -4, width + 8, height + 8);
      // Cloth hangs in waves.
      pencil.moveTo(edge * 0.75 + sway, height - edge);
      pencil.quadraticCurveTo(edge * 0.35, height / 2, edge * 0.85 + sway * 0.4, edge * 1.1);
      const count = Math.round((width - edge * 1.7) / wave);
      const each = (width - edge * 1.7) / count;
      for (let i = 0; i < count; i++) pencil.quadraticCurveTo(edge * 0.85 + (i + 0.5) * each + sway, edge * (i % 2 ? 0.25 : 0.05), edge * 0.85 + (i + 1) * each, edge * (i === count - 1 ? 1.1 : 0.68));
      pencil.quadraticCurveTo(width - edge * 0.35, height / 2, width - edge * 0.75 + sway, height - edge);
      for (let i = count; i > 0; i--) pencil.quadraticCurveTo(edge * 0.75 + (i - 0.5) * each + sway, height - edge * (i % 2 ? 0.1 : 0.45), edge * 0.75 + (i - 1) * each + sway, height - edge * (i === 1 ? 1 : 0.72));
      pencil.closePath();
      pencil.fillStyle = "#fff8ec";
      pencil.fill("evenodd");
      pencil.strokeStyle = "#a99bc4";
      pencil.lineWidth = 3;
      pencil.stroke();
      if (age === null) return;
      const letters = lettersFor(size);
      says(pencil, "boo", width * 0.5, height * 0.3, letters * 1.5, age, [0.5, 3]);
      says(pencil, "sorry", width * 0.62, height * 0.56, letters * 0.85, age, [2.2, 4.1]);
    },
  },
  honey: {
    seconds: 4.6,
    draw(pencil, size, age) {
      const { width, height, edge } = size;
      edgeOf(pencil, size, "#f3a82b", [edge * 0.4, edge * 0.5, edge * 0.45, edge * 1.5]);
      const drips = [[0.06, 1.9], [0.16, 1.05], [0.29, 1.55], [0.44, 0.8], [0.6, 1.25], [0.74, 0.85], [0.86, 2.1], [0.95, 1.2]] as const;
      for (const [x, long] of drips) {
        const wide = edge * 0.36;
        pencil.beginPath();
        pencil.moveTo(width * x - wide * 1.9, edge * 0.48);
        pencil.quadraticCurveTo(width * x - wide, edge * 0.55, width * x - wide, long * edge);
        pencil.arc(width * x, long * edge, wide, Math.PI, 0, true);
        pencil.quadraticCurveTo(width * x + wide, edge * 0.55, width * x + wide * 1.9, edge * 0.48);
        pencil.fillStyle = "#f3a82b";
        pencil.fill();
        pencil.strokeStyle = INK;
        pencil.lineWidth = 3;
        pencil.stroke();
        blob(pencil, width * x - wide * 0.35, long * edge - wide * 0.1, wide * 0.17, wide * 0.42, "#ffe08a");
      }
      if (age === null) return;
      // Along the lower edge, stuck, a bow, and off again.
      const stands = height - edge * 0.45;
      const comes = smoothstep(0, 1.6, age);
      const leaves = smoothstep(3.3, 4.6, age);
      const bows = thereAndBack(age - 2.4, 0.9);
      const walks = (comes > 0 && comes < 1) || (leaves > 0 && leaves < 1);
      robot(pencil, width * (1.08 - 0.42 * comes + 0.42 * leaves), stands, edge * 1.2, walks ? Math.sin(age * 9) * 0.1 : bows * 0.5);
    },
  },
  dinosaur: {
    seconds: 3.2,
    draw(pencil, size, age) {
      const { width, height, edge } = size;
      // Flat at once, and slowly out again.
      const flat = age === null ? 0 : smoothstep(0, 0.12, age) * (1 - smoothstep(0.5, 3, age));
      const [side, top, bottom] = [edge * (0.6 - flat * 0.35), edge * (0.55 + flat * 0.9), edge * (0.6 + flat * 0.9)];
      edgeOf(pencil, size, "#7cc36a", [side, top, bottom, edge * 1.8]);
      for (const [x, y, round] of [[0.03, 0.12, 0.3], [0.97, 0.2, 0.26], [0.985, 0.82, 0.32], [0.02, 0.76, 0.24], [0.3, 0.02, 0.2], [0.66, 0.985, 0.22]] as const) blob(pencil, width * x, height * y, round * edge, round * edge, "#4fa257");
      // Teeth, but round ones.
      const each = edge * 0.95;
      const count = Math.floor((width - edge * 5) / each);
      for (let i = 0; i < count; i++) {
        const x = width / 2 + (i - (count - 1) / 2) * each;
        for (const [y, down] of [[top, 1], [height - bottom, -1]] as const) {
          pencil.beginPath();
          pencil.moveTo(x - each * 0.32, y - down * 2);
          pencil.quadraticCurveTo(x, y + down * edge * 1.05, x + each * 0.32, y - down * 2);
          pencil.closePath();
          pencil.fillStyle = WHITE;
          pencil.fill();
          pencil.strokeStyle = INK;
          pencil.lineWidth = 2.5;
          pencil.stroke();
        }
      }
      if (age !== null) says(pencil, "rar", width / 2, height * 0.34, lettersFor(size), age, [0.9, 3]);
    },
  },
  toad: {
    seconds: 2.6,
    draw(pencil, size, age) {
      const { width, height, edge } = size;
      const puff = age === null ? 0 : Math.sin(clamp(age / 1.8, 0, 1) * Math.PI);
      edgeOf(pencil, size, "#8fce5a", [edge * 0.6, edge * 0.6, edge * 0.7, edge * 2.4]);
      // It looks over its own cheeks and its own throat.
      for (const side of [-1, 1]) blob(pencil, width / 2 + (side * width) / 2, height - edge * 0.5, edge * 1.5, edge * 1.25, "#ffb3a1");
      blob(pencil, width / 2, height + edge * 0.5, width * 0.26 + puff * edge * 1.6, edge * (1 + puff * 1.7), "#c9e88d", true);
      if (age !== null) says(pencil, "croak", width / 2, height * 0.42, lettersFor(size) * 1.1, age, [0.6, 2.5]);
    },
  },
  cow: {
    seconds: 3.4,
    draw(pencil, size, age) {
      const { width, height, edge } = size;
      edgeOf(pencil, size, "#fff6e6", [edge * 0.7, edge * 0.62, edge * 0.7, edge * 2.2]);
      for (const [x, y, wide, high] of [[0, 0.16, 0.9, 1.6], [1, 0.44, 0.75, 1.9], [0.24, 0, 1.7, 0.5], [0.8, 0, 1.1, 0.6], [0.01, 0.84, 0.62, 1.2]] as const) {
        pencil.save();
        pencil.beginPath();
        pencil.rect(0, 0, width, height);
        pencil.roundRect(edge * 0.7, edge * 0.62, width - edge * 1.4, height - edge * 1.32, edge * 2.2);
        pencil.clip("evenodd");
        blob(pencil, width * x, height * y, wide * edge, high * edge, "#5a3b2c");
        pencil.restore();
      }
      const chews = age === null ? 0 : Math.sin(age * 4) * thereAndBack(age, 3) * edge * 0.18;
      blob(pencil, width / 2 + chews, height + edge * 0.35, edge * 2.5, edge * 1.3, "#ffb9ac", true);
      for (const side of [-1, 1]) blob(pencil, width / 2 + chews + side * edge * 0.75, height - edge * 0.42, edge * 0.24, edge * 0.17, "#a3574e");
      if (age === null) return;
      const letters = lettersFor(size);
      says(pencil, "Moo", width * 0.27, height * 0.42, letters, age, [0.2, 3]);
      says(pencil, "Moo", width * 0.73, height * 0.34, letters, age, [0.75, 3.3]);
    },
  },
  owl: {
    seconds: 9,
    draw(pencil, size, age) {
      const { edge } = size;
      // Five seconds of nothing. Then the whole head goes round.
      const turned = age === null ? 0 : smoothstep(5, 9, age);
      edgeOf(pencil, size, "#d8a566", [edge * 0.3, edge * 0.3, edge * 0.3, edge * 1.5]);
      const wide = edge * 1.15;
      const count = Math.round((2 * (size.width + size.height)) / wide);
      for (const [row, colors] of [[0.95, ["#c98a4b", "#e9c79a"]], [0.5, ["#fff1d3", "#f2dcb2"]]] as const) {
        allRound(size, wide, turned * count + (row > 0.6 ? 0 : 0.5), (x, y, inward, i) => {
          pencil.save();
          pencil.translate(x, y);
          pencil.rotate(inward);
          pencil.beginPath();
          pencil.moveTo(-wide * 0.56, -2);
          pencil.quadraticCurveTo(-wide * 0.4, row * edge, 0, row * edge * 1.12);
          pencil.quadraticCurveTo(wide * 0.4, row * edge, wide * 0.56, -2);
          pencil.fillStyle = colors[i % 2]!;
          pencil.fill();
          pencil.strokeStyle = "#8a5a34";
          pencil.lineWidth = 2;
          pencil.stroke();
          pencil.restore();
        });
      }
    },
  },
  horn: {
    seconds: 4.2,
    draw(pencil, size, age) {
      const { width, height, edge } = size;
      const fog = age === null ? 0 : smoothstep(0.25, 0.8, age);
      const wiped = age === null ? 0 : smoothstep(2, 3.6, age);
      if (fog > 0 && wiped < 1) {
        // Breath on a window, and a mitten that goes over it once.
        const mitten = wiped * (width + edge * 6) - edge * 3;
        const shade = pencil.createRadialGradient(width / 2, height * 0.72, 0, width / 2, height * 0.72, Math.max(width, height) * 0.62);
        shade.addColorStop(0, `rgba(240,248,246,${0.86 * fog})`);
        shade.addColorStop(1, `rgba(240,248,246,${0.25 * fog})`);
        pencil.fillStyle = shade;
        pencil.fillRect(Math.max(0, wiped > 0 ? mitten : 0), 0, width, height);
        if (wiped > 0) {
          blob(pencil, mitten, height * 0.6, edge * 1.6, edge * 1.9, "#e2483b", true);
          blob(pencil, mitten + edge * 1.3, height * 0.6 - edge * 0.9, edge * 0.6, edge * 0.85, "#e2483b", true);
        }
      }
      edgeOf(pencil, size, "#ffc6d6", [edge * 0.55, edge * 0.75, edge * 0.6, edge * 1.9]);
      // The end of the spork that it has for a horn, seen from underneath.
      const turn = age === null ? 0 : smoothstep(0.4, 2.4, age) * Math.PI * 2;
      pencil.save();
      pencil.translate(width / 2, edge * 0.55);
      blob(pencil, 0, 0, edge * 0.95, edge * 0.7, "#ffe07a", true);
      pencil.rotate(turn);
      pencil.beginPath();
      pencil.roundRect(-edge * 0.2, -edge * 0.5, edge * 0.4, edge, edge * 0.16);
      pencil.fillStyle = "#8fd3dc";
      pencil.fill();
      pencil.lineWidth = 3;
      pencil.stroke();
      pencil.restore();
    },
  },
};

/** The same small one that is seen in the mirror. */
function robot(pencil: Pencil, x: number, y: number, high: number, lean: number): void {
  pencil.save();
  pencil.translate(x, y);
  pencil.rotate(lean);
  const box = (left: number, up: number, wide: number, tall: number, color: string) => {
    pencil.beginPath();
    pencil.roundRect(left * high, -up * high, wide * high, tall * high, high * 0.1);
    pencil.fillStyle = color;
    pencil.fill();
    pencil.strokeStyle = INK;
    pencil.lineWidth = 3;
    pencil.stroke();
  };
  box(-0.3, 0.16, 0.24, 0.18, "#ffcf45");
  box(0.06, 0.16, 0.24, 0.18, "#ffcf45");
  box(-0.36, 0.62, 0.72, 0.5, "#7fb6d6");
  box(-0.3, 1.02, 0.6, 0.44, "#a9d3e8");
  for (const side of [-1, 1]) {
    blob(pencil, side * high * 0.14, -high * 0.8, high * 0.075, high * 0.085, INK);
    blob(pencil, side * high * 0.14 - high * 0.025, -high * 0.83, high * 0.025, high * 0.025, "#fff");
  }
  blob(pencil, 0, -high * 1.14, high * 0.075, high * 0.075, "#e2483b", true);
  pencil.restore();
}
