import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";

const FOLDER = new URL("../../node_modules/@fontsource/", import.meta.url);
/** The files of the typefaces that the page loads, by the start of their name in a canvas font and by weight. */
const FILES: Record<string, (weight: number) => string> = {
  "Barlow Condensed": (weight) => `barlow-condensed/files/barlow-condensed-latin-${weight}-normal.woff`,
  "Courier Prime": (weight) => `courier-prime/files/courier-prime-latin-${weight >= 600 ? 700 : 400}-normal.woff`,
  "IBM Plex Mono": (weight) => `ibm-plex-mono/files/ibm-plex-mono-latin-${weight}-normal.woff`,
  "Patrick Hand": () => "patrick-hand/files/patrick-hand-latin-400-normal.woff",
};
/** Of a letter that the typeface doesn't have, for letters one pixel high: whatever draws it instead is about as wide as this. */
const UNKNOWN = 0.6;

type LetterWidth = (letter: string) => number;
const read = new Map<string, LetterWidth>();

/** How wide each letter of a typeface is, for letters one pixel high. */
function widthsIn(path: string): LetterWidth {
  const file = readFileSync(new URL(path, FOLDER));
  const tables = new Map<string, Buffer>();
  for (let i = 0, at = 44; i < file.readUInt16BE(12); i++, at += 20) {
    const [from, packed, size] = [4, 8, 12].map((offset) => file.readUInt32BE(at + offset)) as [number, number, number];
    const table = file.subarray(from, from + packed);
    tables.set(file.toString("latin1", at, at + 4), packed < size ? inflateSync(table) : table);
  }
  const [cmap, widths] = [tables.get("cmap")!, tables.get("hmtx")!];
  const high = tables.get("head")!.readUInt16BE(18);
  const wideOnes = tables.get("hhea")!.readUInt16BE(34);
  const maps = Array.from({ length: cmap.readUInt16BE(2) }, (_, i) => cmap.readUInt32BE(4 + i * 8 + 4));
  const map = maps.find((at) => cmap.readUInt16BE(at) === 4)!;
  const twice = cmap.readUInt16BE(map + 6);
  const glyphOf = (code: number): number => {
    for (let i = 0; i < twice; i += 2) {
      if (cmap.readUInt16BE(map + 14 + i) < code) continue;
      const from = cmap.readUInt16BE(map + 16 + twice + i);
      if (from > code) break;
      const shift = cmap.readUInt16BE(map + 16 + twice * 2 + i);
      const at = map + 16 + twice * 3 + i;
      const range = cmap.readUInt16BE(at);
      return ((range ? cmap.readUInt16BE(at + range + (code - from) * 2) : code) + shift) % 65536;
    }
    return 0;
  };
  return (letter) => {
    const glyph = glyphOf(letter.codePointAt(0)!);
    return glyph === 0 ? UNKNOWN : widths.readUInt16BE(Math.min(glyph, wideOnes - 1) * 4) / high;
  };
}

/** What a canvas says of a font such as `600 40px "Barlow Condensed", sans-serif`. */
export function parseFont(font: string): { weight: number; pixels: number; family: string } {
  const pixels = Number(/([\d.]+)px/.exec(font)?.[1] ?? 10);
  const weight = Number(/\b([1-9]00)\b/.exec(font.split(/[\d.]+px/)[0]!)?.[1] ?? (/bold/.test(font) ? 700 : 400));
  return { weight, pixels, family: Object.keys(FILES).find((name) => font.includes(name)) ?? "another typeface" };
}
export function widthOf(text: string, font: string): number {
  const { weight, pixels, family } = parseFont(font);
  const file = FILES[family]?.(weight);
  if (!file) return [...text].length * UNKNOWN * pixels;
  let width = read.get(file);
  if (!width) read.set(file, (width = widthsIn(file)));
  return [...text].reduce((sum, letter) => sum + width(letter), 0) * pixels;
}
