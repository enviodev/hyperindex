import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";
import { placesOf } from "../src/collapse/wax.ts";

/** How wide the letters of the crayon are, for letters one pixel high, out of the font that the page loads: no browser is needed to lay something out. */
export function crayonLetters(): (text: string) => number {
  const file = readFileSync(new URL("../node_modules/@fontsource/patrick-hand/files/patrick-hand-latin-400-normal.woff", import.meta.url));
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
    throw new Error(`The crayon font has no letter for ${String.fromCodePoint(code)}.`);
  };
  return (text) => placesOf(text, (letter) => widths.readUInt16BE(Math.min(glyphOf(letter.codePointAt(0)!), wideOnes - 1) * 4) / high).at(-1)!;
}
