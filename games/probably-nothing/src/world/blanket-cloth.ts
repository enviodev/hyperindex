// The blanket of days, knitted on a canvas: a square of stocking stitch for every day, a garter edge, and the years in darning.
import * as THREE from "three";
import { download } from "../engine/download.ts";
import { Random } from "../engine/math.ts";
import { canvasTexture } from "../engine/text.ts";
import { daysSince, HARD_DAYS } from "../together/any-day.ts";
import { type Blanket, cornerOf, endsOf, lastDay, placeOf, ROWS, SEAM, sizeOf, stripsOf, unfinished, WEEK, woolOf, yearOf } from "../together/blanket.ts";
import { patch, toySurface } from "./toys.ts";

/** From a lunchtime with nobody in it to one with a crowd: cold to warm, as in a blanket of the weather. */
export const YARN = ["#33456f", "#4a76a8", "#6fb0b4", "#a5cfae", "#f3dc94", "#f2b35e", "#ea8458", "#d5505a", "#a23a68"] as const;
const PLAIN = "#f5e9d0";
/** What a hard day is mended with, whatever was sent on it. */
const DARNING = "#a99f92";
const NUMBERS = "#4a4468";
const SEWN_WITH = "#c9785f";

/** Pixels of a patch, and the stitches in it. A stitch is wider than it is high. */
export const PATCH = 18;
const STITCH = { across: 2, down: 3 } as const;
const [WIDE, HIGH] = [PATCH / STITCH.across, PATCH / STITCH.down];
/** A row of stitches reaches into the one above it and the one below. */
const REACH = 4;
/** No two squares of the same wool are quite the same. */
const VARIANTS = 5;

type Pen = CanvasRenderingContext2D;
function paper(width: number, height: number): { canvas: HTMLCanvasElement; pen: Pen } {
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = [Math.round(width), Math.round(height)];
  const pen = canvas.getContext("2d")!;
  pen.lineCap = pen.lineJoin = "round";
  return { canvas, pen };
}
/** Darker below 0, paler above it. Wool goes towards plum in its shade, and towards cream in the light. */
const shade = (color: string, by: number): string => `#${new THREE.Color(color).lerp(new THREE.Color(by < 0 ? "#2c1a35" : "#fff6e0"), Math.abs(by)).getHexString()}`;

/** One stitch: two plump legs that lean on each other. `x` is its middle and `y` its top. */
function stitch(pen: Pen, x: number, y: number, wide: number, high: number, color: string): void {
  for (const side of [-1, 1]) {
    pen.strokeStyle = color;
    pen.lineWidth = wide * 0.37;
    pen.beginPath();
    pen.moveTo(x + side * wide * 0.33, y - high * 0.12);
    pen.quadraticCurveTo(x + side * wide * 0.3, y + high * 0.5, x + side * wide * 0.12, y + high * 0.94);
    pen.stroke();
    pen.strokeStyle = shade(color, 0.34);
    pen.lineWidth = wide * 0.11;
    pen.beginPath();
    pen.moveTo(x + side * wide * 0.33 - wide * 0.06, y);
    pen.lineTo(x + side * wide * 0.25 - wide * 0.06, y + high * 0.52);
    pen.stroke();
  }
}
/** Hairs that stand off the wool. */
function fuzz(pen: Pen, random: Random, count: number, wide: number, high: number, color: string): void {
  pen.strokeStyle = color;
  pen.lineWidth = 0.6;
  for (let i = 0; i < count; i++) {
    const [x, y, lean] = [random.range(0, wide), random.range(0, high), random.range(-4, 4)];
    pen.beginPath();
    pen.moveTo(x, y);
    pen.quadraticCurveTo(x + lean, y - 1, x + lean * 1.4, y - random.range(1, 4));
    pen.stroke();
  }
}
/** A square of one wool, with its reach above and below. */
function square(color: string, random: Random): HTMLCanvasElement {
  const { canvas, pen } = paper(PATCH, PATCH + REACH * 2);
  const dyed = shade(color, random.range(-0.06, 0.04));
  pen.fillStyle = shade(dyed, -0.5);
  pen.fillRect(0, REACH, PATCH, PATCH);
  for (let row = 0; row < STITCH.down; row++) for (let i = 0; i < STITCH.across; i++) stitch(pen, (i + 0.5) * WIDE, REACH + row * HIGH + random.range(-0.3, 0.3), WIDE, HIGH * 1.1, shade(dyed, random.range(-0.05, 0.05)));
  fuzz(pen, random, 3, PATCH, PATCH + REACH, `${shade(color, 0.5)}66`);
  return canvas;
}
/** Somebody has mended it: over one thread, and under the next. */
function darned(random: Random): HTMLCanvasElement {
  const { canvas, pen } = paper(PATCH, PATCH + REACH * 2);
  const [threads, step] = [5, PATCH / 5];
  pen.fillStyle = shade(DARNING, -0.4);
  pen.fillRect(0, REACH, PATCH, PATCH);
  pen.lineWidth = step * 0.78;
  for (let i = 0; i < threads; i++) for (let k = 0; k < threads; k++) {
    const [x, y] = [(i + 0.5) * step, REACH + (k + 0.5) * step];
    const [along, up] = (i + k) % 2 ? [step * 0.42, 0] : [0, step * 0.42];
    pen.strokeStyle = shade(DARNING, random.range(-0.03, 0.12) + (up ? 0.1 : 0));
    pen.beginPath();
    pen.moveTo(x - along, y - up);
    pen.lineTo(x + along, y + up);
    pen.stroke();
  }
  return canvas;
}
/** Ridges, as knitting has that isn't to curl up at its edges. */
function garter(random: Random): HTMLCanvasElement {
  const { canvas, pen } = paper(WIDE * 10, HIGH * 6);
  pen.fillStyle = shade(PLAIN, -0.24);
  pen.fillRect(0, 0, canvas.width, canvas.height);
  for (let row = 0; row < 4; row++) for (let i = -1; i <= 10; i++) {
    const [x, y] = [(i + (row % 2) / 2) * WIDE, (row + 0.5) * HIGH * 1.5];
    pen.strokeStyle = shade(PLAIN, i === -1 || i === 10 ? 0 : random.range(-0.05, 0.12));
    pen.lineWidth = HIGH * 0.62;
    pen.beginPath();
    pen.moveTo(x + 1, y + 1.4);
    pen.quadraticCurveTo(x + WIDE / 2, y - 3, x + WIDE - 1, y + 1.4);
    pen.stroke();
  }
  return canvas;
}

/** Three stitches wide and five high: a digit a row, and in it 4 for the left one, 2 for the middle one and 1 for the right one. */
const DIGITS = ["75557", "26227", "71747", "71717", "55711", "74717", "74757", "71122", "75757", "75717"] as const;
/** A year, darned on over the plain wool. `middle` is of all four digits. */
function year(pen: Pen, text: string, middle: number, top: number, high: number): void {
  const [wide, rows] = [(WEEK * PATCH * 0.94) / (text.length * 4 - 1), 10];
  const left = middle - (wide * (text.length * 4 - 1)) / 2;
  for (const [i, digit] of [...text].entries()) for (let row = 0; row < rows; row++) for (let k = 0; k < 3; k++) {
    if (Number(DIGITS[Number(digit)]![row >> 1]) & (4 >> k)) stitch(pen, left + (i * 4 + k + 0.5) * wide, top + (row * high) / rows, wide * 1.12, (high / rows) * 1.1, NUMBERS);
  }
}

/** All of it, as if it were finished: what isn't knitted yet is in plain wool. */
export function drawBlanket(blanket: Blanket): HTMLCanvasElement {
  const { across, down } = sizeOf(blanket);
  const { canvas, pen } = paper(across * PATCH, down * PATCH);
  const random = new Random("the blanket of days");
  pen.fillStyle = pen.createPattern(garter(random), "repeat")!;
  pen.fillRect(0, 0, canvas.width, canvas.height);
  const several = (make: () => HTMLCanvasElement) => Array.from({ length: VARIANTS }, make);
  const plain = several(() => square(PLAIN, random));
  const wools = YARN.map((color) => several(() => square(color, random)));
  const mended = several(() => darned(random));
  const put = (squares: HTMLCanvasElement[], strip: number, column: number, row: number) => {
    const { x, y } = cornerOf({ strip, column, row });
    pen.drawImage(random.pick(squares), Math.round(x * PATCH), Math.round(y * PATCH) - REACH);
  };
  for (let strip = 0; strip < stripsOf(blanket); strip++) {
    const [first, last] = endsOf(blanket, strip);
    const { column: weekday, row: week } = placeOf(first);
    // One row after the other, as each reaches over the last.
    for (let row = 0; row < ROWS; row++) for (let column = 0; column < WEEK; column++) {
      const day = daysSince(first) + (row - week) * WEEK + column - weekday;
      const wool = day < daysSince(first) || day > daysSince(last) ? null : woolOf(blanket, day);
      put(wool === null ? plain : wools[wool]!, strip, column, row);
    }
    const { x, y } = cornerOf({ strip, column: 0, row: 0 });
    // The strips are sewn together, with a stitch over the seam here and there.
    if (strip > 0) {
      const seam = (x - SEAM / 2) * PATCH;
      pen.fillStyle = "#6b4a5033";
      pen.fillRect(seam - 1, y * PATCH, 2, ROWS * PATCH);
      pen.strokeStyle = SEWN_WITH;
      pen.lineWidth = 2.2;
      for (let at = y * PATCH + 6; at < (y + ROWS) * PATCH - 6; at += 13) {
        pen.beginPath();
        pen.moveTo(seam - 5 + random.range(-1, 1), at + 4);
        pen.lineTo(seam + 5 + random.range(-1, 1), at - 3 + random.range(-1, 1));
        pen.stroke();
      }
    }
    year(pen, yearOf(strip), (x + WEEK / 2) * PATCH, 0.95 * PATCH, 2.95 * PATCH);
  }
  for (const day of Object.keys(HARD_DAYS)) {
    const { strip, column, row } = placeOf(day);
    if (day <= lastDay(blanket)) put(mended, strip, column, row);
  }
  return canvas;
}

export interface Cloth {
  blanket: Blanket;
  picture: THREE.CanvasTexture;
}
let cloth: Promise<Cloth | null> | undefined;
/** Fetched and drawn once. Null when it can't be had, and then the next to ask tries again. */
export function blanketCloth(folder = "./data/days"): Promise<Cloth | null> {
  cloth ??= make(folder).catch((error: unknown) => {
    console.warn("There is no blanket today.", error);
    cloth = undefined;
    return null;
  });
  return cloth;
}
async function make(folder: string): Promise<Cloth> {
  const response = await download(`${folder}/blanket.json`);
  if (!response.ok) throw new Error(`blanket.json: ${response.status}`);
  const blanket = (await response.json()) as Blanket;
  const picture = canvasTexture(drawBlanket(blanket));
  picture.wrapS = picture.wrapT = THREE.RepeatWrapping;
  return { blanket, picture };
}

const wool = (picture: THREE.Texture): THREE.MeshStandardMaterial => {
  const material = toySurface("knit", { rough: 0.95, fuzz: 0.7 });
  material.map = picture;
  material.side = THREE.DoubleSide;
  return material;
};
/** Which strip lies in the light, from its left to its right in shares of the width, and how dark the others are, from 0 to 1. */
export type Lit = THREE.Vector3;
/** As it hangs: without what isn't knitted yet. */
export function hangingWool({ blanket, picture }: Cloth, lit: Lit): THREE.MeshStandardMaterial {
  const { row, below } = unfinished(blanket);
  const { across, down } = sizeOf(blanket);
  const material = wool(picture);
  material.vertexColors = true;
  return patch(material, "unfinished", (shader) => {
    shader.uniforms["uUnfinished"] = { value: new THREE.Vector4(row.x / across, 1 - row.y / down, below.x / across, 1 - below.y / down) };
    shader.uniforms["uLit"] = { value: lit };
    shader.fragmentShader = shader.fragmentShader.replace("#include <common>", "#include <common>\nuniform vec4 uUnfinished; uniform vec3 uLit;").replace("#include <map_fragment>", `
      if ((vMapUv.x > uUnfinished.x && vMapUv.y < uUnfinished.y) || (vMapUv.x > uUnfinished.z && vMapUv.y < uUnfinished.w)) discard;
      #include <map_fragment>
      diffuseColor.rgb *= 1.0 - uLit.z * (1.0 - smoothstep(-0.002, 0.002, min(vMapUv.x - uLit.x, uLit.y - vMapUv.x)));`);
  });
}
/** For a roof that has metres for its UV: the whole blanket goes on it once, `width` metres wide, with its upper edge at `near`. Null like the cloth itself. */
export async function roofWool({ width, near }: { width: number; near: number }): Promise<THREE.Material | null> {
  const made = await blanketCloth();
  if (!made) return null;
  const { across, down } = sizeOf(made.blanket);
  const picture = made.picture.clone();
  picture.repeat.set(1 / width, across / down / width);
  picture.offset.set(0.5, -near * picture.repeat.y);
  return wool(picture);
}
