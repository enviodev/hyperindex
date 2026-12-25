import { FONTS } from "../engine/text.ts";
import type { Saying } from "../story/talk.ts";
import { PAINT } from "./workshop.ts";

const INK = "#2a1d14";
/** Each in the colour of its own card, so that who speaks can be told from the side of an eye. */
export const COLOR_OF: Record<Saying["who"], string> = {
  gm9: PAINT.orange, quorum: PAINT.red, rig: PAINT.yellow, max: PAINT.blue, serpent: PAINT.green,
  limiter: "#8d7bb8", gentleman: PAINT.navy, ines: PAINT.pink, robot: "#7fa3b5", child: PAINT.teal,
};

type Pen = CanvasRenderingContext2D;
const shape = (pen: Pen, color: string, trace: () => void, thick = 7) => {
  pen.beginPath();
  trace();
  pen.fillStyle = color;
  pen.fill();
  pen.lineWidth = thick;
  pen.stroke();
};
const oval = (pen: Pen, color: string, x: number, y: number, wide: number, high = wide) => shape(pen, color, () => pen.ellipse(x, y, wide, high, 0, 0, Math.PI * 2));
const box = (pen: Pen, color: string, x: number, y: number, width: number, height: number, round = 14) => shape(pen, color, () => pen.roundRect(x, y, width, height, round));
const stroke = (pen: Pen, thick: number, ...points: [number, number][]) => {
  pen.lineWidth = thick;
  pen.beginPath();
  for (const point of points) pen.lineTo(...point);
  pen.stroke();
};
const eyes = (pen: Pen, y: number, apart = 24, size = 7) => {
  pen.fillStyle = INK;
  for (const side of [-1, 1]) {
    pen.beginPath();
    pen.arc(128 + side * apart, y, size, 0, Math.PI * 2);
    pen.fill();
  }
};
const mouth = (pen: Pen, y: number, wide: number, bend: number) => {
  pen.lineWidth = 7;
  pen.beginPath();
  pen.moveTo(128 - wide, y);
  pen.quadraticCurveTo(128, y + bend, 128 + wide, y);
  pen.stroke();
};

/** A face for everybody, in felt pen, between 30 and 180 down a picture of 256. */
const FACES: Record<Saying["who"], (pen: Pen) => void> = {
  gm9(pen) {
    // One block speaks, and the knobs of the other are eyes.
    stroke(pen, 8, [168, 62], [184, 30]);
    oval(pen, PAINT.red, 186, 30, 9);
    box(pen, PAINT.orange, 70, 118, 116, 58);
    box(pen, PAINT.orange, 66, 56, 124, 58);
    for (const side of [-1, 1]) oval(pen, "#fff6df", 128 + side * 30, 85, 21);
    eyes(pen, 85, 30, 8);
    oval(pen, "#7a4a2f", 128, 147, 20);
  },
  quorum(pen) {
    // Always on the telephone.
    oval(pen, "#e8b48c", 128, 118, 48, 54);
    shape(pen, "#5a4238", () => {
      pen.arc(128, 98, 50, Math.PI, 0);
      pen.closePath();
    });
    eyes(pen, 118);
    pen.fillStyle = "#5a4238";
    for (const side of [-1, 1]) {
      pen.beginPath();
      pen.ellipse(128 + side * 15, 144, 18, 8, side * 0.35, 0, Math.PI * 2);
      pen.fill();
    }
    pen.lineWidth = 34;
    pen.strokeStyle = INK;
    const receiver = () => {
      pen.beginPath();
      pen.moveTo(176, 84);
      pen.quadraticCurveTo(212, 122, 178, 160);
      pen.stroke();
    };
    receiver();
    pen.lineWidth = 20;
    pen.strokeStyle = PAINT.red;
    receiver();
    pen.strokeStyle = INK;
  },
  rig(pen) {
    // A miner, helmet and all.
    oval(pen, "#e8b48c", 128, 122, 50, 54);
    shape(pen, PAINT.yellow, () => {
      pen.arc(128, 100, 60, Math.PI, 0);
      pen.closePath();
    });
    oval(pen, "#fff7d6", 128, 68, 17);
    eyes(pen, 122);
    mouth(pen, 154, 18, -8);
  },
  max(pen) {
    oval(pen, "#f0c9a0", 128, 112, 56, 62);
    // Eyebrows that have been disappointed.
    stroke(pen, 9, [90, 84], [114, 92]);
    stroke(pen, 9, [166, 84], [142, 92]);
    eyes(pen, 106);
    oval(pen, PAINT.yellow, 128, 158, 15);
  },
  serpent(pen) {
    pen.lineWidth = 46;
    pen.strokeStyle = INK;
    const body = () => {
      pen.beginPath();
      pen.moveTo(66, 158);
      pen.bezierCurveTo(120, 190, 190, 160, 140, 122);
      pen.quadraticCurveTo(108, 98, 134, 72);
      pen.stroke();
    };
    body();
    pen.lineWidth = 32;
    pen.strokeStyle = PAINT.green;
    body();
    pen.strokeStyle = INK;
    oval(pen, PAINT.green, 138, 68, 40, 30);
    // Sunglasses.
    box(pen, INK, 106, 52, 28, 17, 5);
    box(pen, INK, 144, 52, 28, 17, 5);
    stroke(pen, 6, [106, 56], [172, 56]);
    pen.strokeStyle = PAINT.red;
    stroke(pen, 6, [176, 80], [198, 86], [208, 78]);
    pen.strokeStyle = INK;
  },
  limiter(pen) {
    // Stands at the door, and lets nobody in.
    oval(pen, "#c98f68", 128, 112, 46, 50);
    box(pen, "#8d7bb8", 82, 42, 92, 34, 12);
    stroke(pen, 11, [76, 78], [180, 78]);
    eyes(pen, 106, 19);
    stroke(pen, 7, [112, 126], [144, 126]);
    box(pen, "#fff7e2", 92, 142, 72, 30, 6);
    pen.fillStyle = INK;
    pen.font = `700 28px ${FONTS.sign}`;
    pen.fillText("NO", 128, 167);
  },
  gentleman(pen) {
    oval(pen, "#f4dcc0", 128, 126, 48, 50);
    box(pen, PAINT.navy, 92, 26, 72, 58, 6);
    stroke(pen, 13, [72, 84], [184, 84]);
    eyes(pen, 116, 20);
    pen.lineWidth = 6;
    pen.beginPath();
    pen.arc(148, 116, 17, 0, Math.PI * 2);
    pen.stroke();
    mouth(pen, 154, 14, 0);
  },
  ines(pen) {
    // She brings a letter.
    oval(pen, "#4a3328", 128, 100, 58, 62);
    oval(pen, "#f0c9a0", 128, 104, 42, 48);
    eyes(pen, 94, 17);
    mouth(pen, 113, 12, 8);
    box(pen, "#fff7e2", 78, 128, 100, 44, 6);
    stroke(pen, 6, [80, 131], [128, 154], [176, 131]);
  },
  robot(pen) {
    // A biscuit tin with a hook on, and very good manners.
    stroke(pen, 8, [128, 60], [128, 34]);
    oval(pen, PAINT.yellow, 128, 32, 9);
    box(pen, "#9db8c4", 72, 58, 112, 104, 12);
    for (const side of [-1, 1]) oval(pen, "#fff7d6", 128 + side * 26, 98, 17);
    eyes(pen, 98, 26, 6);
    mouth(pen, 130, 26, 18);
  },
  child(pen) {
    pen.fillStyle = PAINT.teal;
    pen.font = `700 170px ${FONTS.hand}`;
    pen.fillText("?", 128, 164);
  },
};

/** On a paper plate, with the name under it. */
export function drawPlateFace(canvas: HTMLCanvasElement, { who, name }: Saying): void {
  const pen = canvas.getContext("2d")!;
  pen.setTransform(canvas.width / 256, 0, 0, canvas.height / 256, 0, 0);
  pen.lineCap = pen.lineJoin = "round";
  pen.textAlign = "center";
  pen.textBaseline = "alphabetic";
  pen.fillStyle = COLOR_OF[who];
  pen.fillRect(0, 0, 256, 256);
  pen.fillStyle = "#fffaf0";
  pen.beginPath();
  pen.arc(128, 128, 108, 0, Math.PI * 2);
  pen.fill();
  pen.strokeStyle = INK;
  FACES[who](pen);
  let size = 44;
  do pen.font = `700 ${size}px ${FONTS.sign}`;
  while (pen.measureText(name).width > 132 && --size > 20);
  pen.fillStyle = INK;
  pen.fillText(name, 128, 214);
}
