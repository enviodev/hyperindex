import { FONTS } from "../engine/text.ts";
import type { Saying } from "../story/talk.ts";
import { PAINT } from "./workshop.ts";

const INK = "#2a1d14";
/** Each in the colour of its own card, so that who speaks can be told from the side of an eye. */
export const COLOR_OF: Record<Saying["who"], string> = {
  gm9: PAINT.orange, quorum: PAINT.red, nonce: PAINT.yellow, max: PAINT.blue, serpent: PAINT.green,
  limiter: "#8d7bb8", gentleman: PAINT.navy, ines: PAINT.pink, robot: "#7fa3b5", child: PAINT.teal, lamp: PAINT.yellow,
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
    stroke(pen, 8, [160, 70], [184, 30]);
    oval(pen, PAINT.red, 186, 30, 9);
    box(pen, PAINT.orange, 66, 66, 124, 106);
    oval(pen, "#7a4a2f", 128, 136, 27);
    eyes(pen, 90, 32, 9);
  },
  quorum(pen) {
    // A telephone with a moustache.
    shape(pen, PAINT.red, () => {
      pen.moveTo(84, 88);
      pen.lineTo(172, 88);
      pen.lineTo(198, 172);
      pen.lineTo(58, 172);
      pen.closePath();
    });
    box(pen, PAINT.blue, 54, 50, 148, 34, 17);
    eyes(pen, 112);
    pen.fillStyle = INK;
    for (const side of [-1, 1]) {
      pen.beginPath();
      pen.ellipse(128 + side * 21, 144, 25, 10, side * 0.35, 0, Math.PI * 2);
      pen.fill();
    }
  },
  nonce(pen) {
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
    // A door that has been told not to.
    box(pen, "#8d7bb8", 76, 36, 104, 138, 10);
    eyes(pen, 76);
    stroke(pen, 7, [104, 104], [152, 104]);
    box(pen, "#fff7e2", 88, 122, 80, 32, 6);
    pen.fillStyle = INK;
    pen.font = `700 28px ${FONTS.sign}`;
    pen.fillText("NO", 128, 148);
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
    // An envelope, smiling a little.
    box(pen, "#fff7e2", 58, 64, 140, 102, 8);
    stroke(pen, 7, [60, 68], [128, 116], [196, 68]);
    eyes(pen, 128, 26);
    mouth(pen, 144, 15, 12);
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
  lamp(pen) {
    box(pen, PAINT.red, 102, 130, 52, 44, 8);
    oval(pen, "#ffe27a", 128, 92, 48);
    eyes(pen, 86, 18);
    mouth(pen, 104, 16, 14);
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
