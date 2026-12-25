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

/** Beads side by side in so many rows round the whole picture. */
function beadsRound(pencil: Pencil, { width, height, edge }: { width: number; height: number; edge: number }, rows: number, colorOf: (fromEdge: number, x: number, y: number) => string, isMissing: (x: number, y: number) => boolean = () => false): (x: number, y: number, color: string) => void {
  const [across, down] = [Math.round(width / (edge * 0.46)), Math.round(height / (edge * 0.46))];
  const [wide, high] = [width / across, height / down];
  const bead = (x: number, y: number, color: string) => {
    pencil.beginPath();
    pencil.roundRect(x + wide * 0.04, y + high * 0.04, wide * 0.92, high * 0.92, Math.min(wide, high) * 0.36);
    pencil.fillStyle = color;
    pencil.fill();
  };
  for (let x = 0; x < across; x++) for (let y = 0; y < down; y++) {
    const [fromSide, fromEnd] = [Math.min(x, across - 1 - x), Math.min(y, down - 1 - y)];
    const fromEdge = Math.min(fromSide, fromEnd, Math.max(0, fromSide + fromEnd - rows));
    if (fromEdge < rows && !isMissing(x, y)) bead(x * wide, y * high, colorOf(fromEdge, x, y));
  }
  return bead;
}

const NEARLY_BLACK = "#2b2b2d";
/** Round the picture is what whoever has it on would see of it, in its own colours. */
export const VIEWS: Readonly<Record<MaskId, View>> = {
  me: {
    seconds: 2.2,
    draw(pencil, size, age) {
      if (age !== null) says(pencil, "It's only me.", size.width / 2, size.height * 0.24, lettersFor(size), age, [0.1, 2.1]);
    },
  },
  fox: {
    seconds: 3,
    draw(pencil, size, age) {
      const { width, height, edge } = size;
      pencil.beginPath();
      pencil.rect(-4, -4, width + 8, height + 8);
      // Flat pieces, and no two at the same angle.
      const [side, top, bottom] = [edge * 0.75, edge * 0.7, edge * 0.8];
      const hole = [[side * 2.6, top], [width / 2, top * 1.35], [width - side * 2.6, top], [width - side, top * 2.6], [width - side * 1.15, height - bottom * 2.6], [width - side * 3, height - bottom], [side * 3, height - bottom], [side * 1.15, height - bottom * 2.6], [side, top * 2.6]] as const;
      const facet = (color: string, ...corners: readonly (readonly [number, number])[]) => {
        pencil.beginPath();
        for (const [i, [x, y]] of corners.entries()) i ? pencil.lineTo(x, y) : pencil.moveTo(x, y);
        pencil.closePath();
        pencil.fillStyle = color;
        pencil.fill();
      };
      const rim = [[side * 1.4, -4], [width / 2, -4], [width - side * 1.4, -4], [width + 4, top * 1.4], [width + 4, height - bottom * 1.4], [width - side * 1.4, height + 4], [side * 1.4, height + 4], [-4, height - bottom * 1.4], [-4, top * 1.4]] as const;
      const colors = ["#ff8a55", "#ff8a55", "#fb661f", "#dd4a0c", "#fb661f", "#fbf7ef", "#fb661f", "#dd4a0c", "#fb661f"];
      for (const [i, corner] of hole.entries()) {
        const next = (i + 1) % hole.length;
        facet(colors[i]!, corner, hole[next]!, rim[next]!, rim[i]!);
      }
      for (const [x, y, outer, inner] of [[-4, -4, rim[0], rim[8]], [width + 4, -4, rim[2], rim[3]], [width + 4, height + 4, rim[5], rim[4]], [-4, height + 4, rim[6], rim[7]]] as const) facet("#5c1c08", [x, y], outer, inner);
      // The tip of a long nose, which is always in the picture.
      facet("#5c1c08", [width / 2 - edge * 0.62, height - edge * 0.62], [width / 2 + edge * 0.62, height - edge * 0.62], [width / 2 + edge * 0.9, height + 4], [width / 2 - edge * 0.9, height + 4]);
      if (age === null) return;
      const letters = lettersFor(size);
      says(pencil, "Can this shop take your coins?", width / 2, height * 0.24, letters * 0.72, age, [0, 2.9]);
      says(pencil, "No.", width / 2, height * 0.44, letters * 1.25, age, [1.2, 2.9]);
    },
  },
  glasses: {
    seconds: 1.4,
    draw(pencil, size, age) {
      const { width, height, edge } = size;
      // They slip down the nose, and somebody pushes them up again.
      const slips = age === null ? 0 : smoothstep(0, 0.5, age) * (1 - smoothstep(0.85, 1.05, age)) * height * 0.05;
      pencil.save();
      pencil.translate(0, slips);
      pencil.fillStyle = "#f3322c";
      const [side, bar] = [edge * 0.55, Math.max(edge * 0.7, width * 0.06)];
      pencil.beginPath();
      pencil.rect(-4, -height * 0.1, width + 8, height * 1.2);
      for (const x of [side, width / 2 + bar / 2]) pencil.roundRect(x, side, (width - bar) / 2 - side, height - side * 2, edge * 0.3);
      // Glass next to glass: only a bar over the nose is between them.
      pencil.rect(width / 2 - bar / 2 - edge * 0.3, height * 0.08 + side, bar + edge * 0.6, height * 0.92 - side * 2);
      pencil.fill("evenodd");
      pencil.restore();
    },
  },
  nobody: {
    seconds: 2.8,
    draw(pencil, size, age) {
      const { width, height, edge } = size;
      edgeOf(pencil, size, "#5e6b86", [edge * 0.75, edge * 0.7, edge * 0.35, Math.min(width, height) * 0.3]);
      // Its two cords, and the coin on its edge.
      for (const side of [-1, 1]) {
        const x = width / 2 + side * width * 0.2;
        pencil.beginPath();
        pencil.moveTo(x, height + 4);
        pencil.lineTo(x - side * edge * 0.1, height - edge * 0.75);
        pencil.lineCap = "round";
        pencil.lineWidth = edge * 0.2;
        pencil.strokeStyle = WHITE;
        pencil.stroke();
      }
      blob(pencil, width - edge * 0.8, height - edge * 0.8, edge * 0.55, edge * 0.55, "#f7931a");
      pencil.font = `700 ${edge * 0.8}px ${FONTS.typed}`;
      pencil.textAlign = "center";
      pencil.textBaseline = "middle";
      pencil.fillStyle = WHITE;
      pencil.fillText("B", width - edge * 0.8, height - edge * 0.75);
      if (age !== null) says(pencil, "It could be you.", width / 2, height * 0.24, lettersFor(size), age, [0.2, 2.7]);
    },
  },
  squares: {
    seconds: 3,
    draw(pencil, size, age) {
      const { width, height, edge } = size;
      const loose = Math.round(width / (edge * 0.46) * 0.3);
      const isLoose = age !== null && age < 2.7;
      const bead = beadsRound(pencil, size, 2, (fromEdge, x, y) => (fromEdge === 1 ? NEARLY_BLACK : (x + y) % 2 ? "#638596" : "#6d90a2"), (x, y) => isLoose && y === 0 && x === loose);
      if (!isLoose) return;
      const falls = clamp((age - 0.25) / 0.7, 0, 1);
      bead((loose * width) / Math.round(width / (edge * 0.46)), Math.max(0, (falls ** 2 - smoothstep(2, 2.7, age)) * (height - edge * 1.2)), "#638596");
    },
  },
  ghost: {
    seconds: 2.4,
    draw(pencil, size, age) {
      const { width, height, edge } = size;
      const up = thereAndBack(age, 2.2, 0.6) * edge * 0.5;
      const feet = height - edge * 0.55 - up;
      pencil.fillStyle = "#a294f0";
      pencil.fillRect(-4, height - edge * 1.3, width + 8, edge * 1.4);
      pencil.beginPath();
      pencil.rect(-4, -4, width + 8, feet + 4);
      pencil.roundRect(edge * 0.6, edge * 0.55, width - edge * 1.2, feet - edge * 1.1, Math.min(width, height) * 0.26);
      // Three round waves for feet.
      for (const share of [1 / 6, 1 / 2, 5 / 6]) {
        pencil.moveTo(width * (share + 1 / 6), feet);
        pencil.ellipse(width * share, feet, width / 6, edge * 0.45, 0, 0, Math.PI);
      }
      pencil.fillStyle = "#fdfcf8";
      pencil.fill("evenodd");
      if (age !== null) says(pencil, "Boo.", width / 2, height * 0.27, lettersFor(size) * 1.3, age, [0.4, 2.3]);
    },
  },
  toad: {
    seconds: 2.6,
    draw(pencil, size, age) {
      const spots = (x: number, y: number) => (x * 7 + y * 11) % 5 === 0;
      beadsRound(pencil, size, 3, (fromEdge, x, y) => (fromEdge !== 1 ? NEARLY_BLACK : spots(x, y) ? "#c7a559" : "#f98f30"));
      if (age === null) return;
      const { width, height } = size;
      says(pencil, "Croak.", width * 0.35, height * 0.3, lettersFor(size) * 1.1, age, [0.2, 1.6]);
      says(pencil, "Croak.", width * 0.66, height * 0.46, lettersFor(size) * 0.8, age, [1.3, 2.5]);
    },
  },
  cow: {
    seconds: 2.6,
    draw(pencil, size, age) {
      const { width, height, edge } = size;
      edgeOf(pencil, size, "#ffedec", [edge * 0.7, edge * 0.62, edge * 0.7, edge * 2.2]);
      // The end of its own nose.
      blob(pencil, width / 2, height + edge * 0.35, edge * 2.4, edge * 1.3, "#ffedec", true);
      for (const side of [-1, 1]) blob(pencil, width / 2 + side * edge * 0.75, height - edge * 0.42, edge * 0.17, edge * 0.2, "#2a2022");
      if (age === null) return;
      const letters = lettersFor(size);
      says(pencil, "Moo.", width * 0.27, height * 0.42, letters, age, [0.2, 2.3]);
      says(pencil, "Moo.", width * 0.73, height * 0.34, letters, age, [0.9, 2.5]);
    },
  },
};
