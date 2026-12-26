import { FONTS } from "../engine/text.ts";
import type { Saying } from "../story/talk.ts";
import { PAINT } from "./workshop.ts";

const INK = "#2a1d14";
/** That of every doll's head, as it looks under a lamp. */
const WOOD = "#efbd88";
/** Each in the colour of its own card, so that who speaks can be told from the side of an eye. */
export const COLOR_OF: Record<Saying["who"], string> = {
  gm9: PAINT.orange, quorum: PAINT.red, rig: PAINT.yellow, max: PAINT.blue, serpent: PAINT.green,
  limiter: "#8d7bb8", gentleman: PAINT.navy, ines: PAINT.pink, robot: "#7fa3b5",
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
const HEAD = { y: 90, radius: 42 };
const CHEEK = "#f2a0a0";
/** A wooden doll as they stand in the rides: a ball on a body turned on a lathe, with two dots for eyes and no mouth. */
const doll = (pen: Pen, coat: string) => {
  for (const side of [-1, 1]) shape(pen, coat, () => pen.ellipse(128 + side * 42, 152, 11, 24, side * -0.35, 0, Math.PI * 2));
  shape(pen, coat, () => {
    pen.moveTo(112, 122);
    pen.bezierCurveTo(98, 134, 88, 158, 86, 178);
    pen.quadraticCurveTo(128, 188, 170, 178);
    pen.bezierCurveTo(168, 158, 158, 134, 144, 122);
    pen.closePath();
  });
  oval(pen, WOOD, 128, HEAD.y, HEAD.radius);
  // The grain goes round it from top to bottom, and never across, where it would be a wrinkle.
  pen.strokeStyle = "#cf945c";
  pen.lineWidth = 4;
  for (const [across, down] of [[0.86, 0.36], [0.62, 0.62]] as const) {
    pen.beginPath();
    pen.ellipse(128, HEAD.y, HEAD.radius * across, HEAD.radius * 0.84, 0, -down, down);
    pen.stroke();
  }
  pen.strokeStyle = INK;
  pen.fillStyle = CHEEK;
  for (const side of [-1, 1]) {
    pen.beginPath();
    pen.ellipse(128 + side * 25, HEAD.y + 18, 7, 5, 0, 0, Math.PI * 2);
    pen.fill();
  }
  eyes(pen, HEAD.y + 6, 16, 8);
};

/** Everybody is a toy, in felt pen, between 30 and 180 down a picture of 256. */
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
    doll(pen, PAINT.red);
    const receiver = (thick: number, color: string) => {
      pen.strokeStyle = color;
      pen.lineWidth = thick;
      pen.beginPath();
      pen.moveTo(172, 56);
      pen.quadraticCurveTo(208, 90, 172, 126);
      pen.stroke();
    };
    receiver(34, INK);
    receiver(20, PAINT.navy);
    pen.strokeStyle = INK;
  },
  rig(pen) {
    // The miner's helmet with its lamp, as he wears it at his machine.
    doll(pen, PAINT.yellow);
    shape(pen, PAINT.yellow, () => {
      pen.arc(128, 78, 48, Math.PI, 0);
      pen.closePath();
    });
    box(pen, PAINT.yellow, 70, 72, 116, 12, 6);
    oval(pen, "#7d6a8a", 128, 52, 18);
    oval(pen, "#fff3b0", 128, 52, 10);
  },
  max(pen) {
    // One coin, and he looks after it himself.
    doll(pen, PAINT.blue);
    oval(pen, PAINT.yellow, 128, 156, 18);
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
    doll(pen, "#8d7bb8");
    box(pen, "#8d7bb8", 92, 36, 72, 30, 12);
    stroke(pen, 11, [84, 68], [172, 68]);
    box(pen, "#fff7e2", 92, 142, 72, 32, 6);
    pen.fillStyle = INK;
    pen.font = `700 28px ${FONTS.sign}`;
    pen.fillText("NO", 128, 168);
  },
  gentleman(pen) {
    // From the office next door: a pencil behind his ear.
    doll(pen, PAINT.navy);
    stroke(pen, 21, [152, 70], [204, 44]);
    pen.strokeStyle = PAINT.yellow;
    stroke(pen, 10, [152, 70], [196, 48]);
    pen.strokeStyle = INK;
  },
  ines(pen) {
    // She brings a letter.
    doll(pen, PAINT.pink);
    box(pen, "#fff7e2", 86, 138, 84, 38, 6);
    stroke(pen, 6, [88, 141], [128, 161], [168, 141]);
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
  pen.save();
  // Clear of the largest name.
  pen.translate(0, -7);
  FACES[who](pen);
  pen.restore();
  let size = 44;
  do pen.font = `700 ${size}px ${FONTS.sign}`;
  while (pen.measureText(name).width > 132 && --size > 20);
  pen.fillStyle = INK;
  pen.fillText(name, 128, 214);
}
