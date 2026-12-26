import { DESKTOP } from "../story/desktop-words.ts";
import { FRAME, OPENING, POWER, POWER_LAMP, STICKER } from "../world/television-size.ts";
import { LETTERING } from "./hand.ts";
import type { Spot } from "./layout.ts";
import { dotsPerPixel } from "./picture.ts";

/** What the frame leaves free. */
export interface Opening extends Spot {
  radius: number;
}
interface Size {
  width: number;
  height: number;
}

/** Shares of the window's height above and below the glass. Below there is the button. */
const ABOVE = 0.032;
const BELOW = 0.084;
/** The share of the window that the television's whole picture takes, a little of which is behind the frame. The view starts to go back from there. */
export const TUBE_SHARE = ((1 - ABOVE - BELOW) * 0.197) / OPENING.height;
/** How far the middle of the glass is above the middle of the window, in shares of its height. */
export const GLASS_ABOVE_MIDDLE = (BELOW - ABOVE) / 2;
/** Pixels of the narrowest letters that are still worth drawing. */
const READABLE = 11;

/** Where the glass is in the window: as much of it as can be, and just as high as the television's own. */
export function glassIn({ width, height }: Size): Opening {
  const [y, side] = [height * ABOVE, Math.min(height * ABOVE, width * 0.03)];
  const size = { width: width - side * 2, height: height * (1 - ABOVE - BELOW) };
  return { x: side, y, ...size, radius: Math.min((OPENING.radius * size.height) / OPENING.height, Math.min(size.width, size.height) * 0.13) };
}
/** Pixels to a metre of the television. */
const scaleOf = ({ height }: Spot) => height / OPENING.height;
/** Where the glass is once the frame has the shape that it has in the room. */
export function glassOfSet(glass: Opening): Opening {
  const scale = scaleOf(glass);
  const width = OPENING.width * scale;
  return { ...glass, x: glass.x + (glass.width - width) / 2, width, radius: OPENING.radius * scale };
}
const spotOf = (glass: Opening, { x, y, width, height }: Spot): Spot => {
  const scale = scaleOf(glass);
  return { x: glass.x + glass.width / 2 + (x - width / 2) * scale, y: glass.y + glass.height / 2 - (y + height / 2) * scale, width: width * scale, height: height * scale };
};
export const powerSpot = (glass: Opening): Spot => spotOf(glass, POWER);
export const lampSpot = (glass: Opening): Spot => spotOf(glass, { ...POWER_LAMP, width: POWER_LAMP.radius * 2, height: POWER_LAMP.radius * 2 });

/** The frame of the television round the glass, with the light of the desk lamp on it from the top left, and what the glass itself throws back. */
export function drawCasing(canvas: HTMLCanvasElement, window: Size, opening: Opening): void {
  const dots = dotsPerPixel();
  const [across, down] = [Math.round(window.width * dots), Math.round(window.height * dots)];
  // Giving a canvas a size empties it, and takes long.
  if (canvas.width !== across || canvas.height !== down) Object.assign(canvas, { width: across, height: down });
  Object.assign(canvas.style, { width: `${window.width}px`, height: `${window.height}px` });
  const context = canvas.getContext("2d")!;
  context.setTransform(dots, 0, 0, dots, 0, 0);
  context.clearRect(0, 0, window.width, window.height);
  const scale = scaleOf(opening);
  const { x, y, width, height, radius } = opening;
  const outside = { x: x - ((FRAME.width - OPENING.width) / 2) * scale, y: y - ((FRAME.height - OPENING.height) / 2) * scale, width: width + (FRAME.width - OPENING.width) * scale, height: height + (FRAME.height - OPENING.height) * scale };
  const ring = (grown: number) => {
    context.beginPath();
    context.roundRect(outside.x, outside.y, outside.width, outside.height, FRAME.radius * scale);
    context.roundRect(x - grown, y - grown, width + grown * 2, height + grown * 2, radius + grown);
  };

  // The glass is round towards the edge, and the window of the room is on it.
  context.save();
  context.beginPath();
  context.roundRect(x, y, width, height, radius);
  context.clip();
  context.strokeStyle = "#05070f";
  context.globalAlpha = 0.035;
  for (let wide = 0.0015; wide < 0.036; wide *= 1.17) {
    context.lineWidth = wide * scale;
    context.beginPath();
    context.roundRect(x, y, width, height, radius);
    context.stroke();
  }
  context.globalAlpha = 1;
  const shine = context.createLinearGradient(x, y, x + height * 0.75, y + height * 0.75);
  shine.addColorStop(0, "#ffffff24");
  shine.addColorStop(0.5, "#ffffff0c");
  shine.addColorStop(0.7, "#ffffff00");
  context.fillStyle = shine;
  context.beginPath();
  context.moveTo(x, y);
  context.lineTo(x + height * 0.62, y);
  context.quadraticCurveTo(x + height * 0.36, y + height * 0.2, x, y + height * 0.66);
  context.fill();
  context.restore();

  // Painted wood, warm where the lamp is.
  const paint = context.createLinearGradient(0, 0, window.width * 0.6, window.height);
  paint.addColorStop(0, "#fbd293");
  paint.addColorStop(0.45, "#f0b86d");
  paint.addColorStop(1, "#dc9c50");
  context.fillStyle = paint;
  ring(0);
  context.fill("evenodd");
  context.save();
  ring(0);
  context.clip("evenodd");
  context.strokeStyle = "#945a26";
  // The brush went along the wood.
  for (let i = 0; i < 46; i++) {
    const along = ((i * 0.618034) % 1) * window.height;
    context.globalAlpha = 0.05 + ((i * 7) % 5) * 0.012;
    context.lineWidth = 1 + (i % 3);
    context.beginPath();
    context.moveTo(0, along);
    context.bezierCurveTo(window.width * 0.3, along + 5, window.width * 0.6, along - 5, window.width, along + (i % 7) - 3);
    context.stroke();
  }
  // Its edge falls away towards the glass: in the shade above, in the light below.
  const lip = 0.0042 * scale;
  const edge = context.createLinearGradient(0, y, 0, y + height);
  edge.addColorStop(0, "#8a5a42");
  edge.addColorStop(0.5, "#a8704a");
  edge.addColorStop(1, "#f2c088");
  Object.assign(context, { globalAlpha: 1, strokeStyle: edge, lineWidth: lip * 2 });
  context.beginPath();
  context.roundRect(x, y, width, height, radius);
  context.stroke();
  Object.assign(context, { globalAlpha: 0.5, strokeStyle: "#ffe2b0", lineWidth: Math.max(1, lip * 0.35) });
  context.beginPath();
  context.roundRect(x - lip, y - lip, width + lip * 2, height + lip * 2, radius + lip);
  context.stroke();
  context.restore();

  drawPower(context, powerSpot(opening), scale);
  const sticker = spotOf(opening, STICKER);
  if (sticker.x > lip && sticker.height * 0.62 >= READABLE) drawSticker(context, sticker);
}

function drawPower(context: CanvasRenderingContext2D, { x, y, width, height }: Spot, scale: number): void {
  const sinks = 0.0012 * scale;
  context.save();
  const pill = (top: number, grown: number) => {
    context.beginPath();
    context.roundRect(x - grown, top - grown, width + grown * 2, height + grown * 2, height / 2 + grown);
  };
  context.fillStyle = "#6e4a24";
  pill(y + sinks, sinks * 1.2);
  context.fill();
  const red = context.createLinearGradient(0, y, 0, y + height);
  red.addColorStop(0, "#e8604c");
  red.addColorStop(1, "#b52f22");
  context.fillStyle = red;
  pill(y, 0);
  context.fill();
  drawPowerMark(context, x + width / 2, y + height / 2, height * 0.27, "#fff3dc");
  context.restore();
}
/** A ring with a stroke through its top. */
export function drawPowerMark(context: CanvasRenderingContext2D, x: number, y: number, radius: number, color: string): void {
  Object.assign(context, { strokeStyle: color, lineWidth: radius * 0.34, lineCap: "round" });
  context.beginPath();
  context.arc(x, y, radius, -Math.PI / 2 + 0.7, Math.PI * 1.5 - 0.7);
  context.moveTo(x, y - radius * 1.25);
  context.lineTo(x, y - radius * 0.1);
  context.stroke();
}
/** Somebody has stuck it there. Also for the television in the room. */
export function drawSticker(context: CanvasRenderingContext2D, { x, y, width, height }: Spot): void {
  context.save();
  context.translate(x + width / 2, y + height / 2);
  context.rotate(-STICKER.turn);
  context.fillStyle = "#57995a";
  context.beginPath();
  context.roundRect(-width / 2, -height / 2, width, height, height * 0.24);
  context.fill();
  Object.assign(context, { strokeStyle: "#fff3dc", lineWidth: height * 0.05 });
  context.beginPath();
  context.roundRect(-width / 2 + height * 0.1, -height * 0.4, width - height * 0.2, height * 0.8, height * 0.16);
  context.stroke();
  Object.assign(context, { fillStyle: "#fff3dc", font: `${height * 0.62}px ${LETTERING}`, textAlign: "center", textBaseline: "alphabetic" });
  context.fillText(DESKTOP.sticker, 0, height * 0.21, width * 0.9);
  context.restore();
}
