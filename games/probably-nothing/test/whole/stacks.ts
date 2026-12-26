import { existsSync, readFileSync } from "node:fs";
import { SourceMap } from "node:module";
import { join, relative, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "../..");
/** The end of a line of a stack: which file of the build, and where in it, counted from 1. */
const PLACE = /https?:\/\/[^\s/()]+\/([^\s()?]+\.js)(?:\?[^\s():]*)?:(\d+):(\d+)/g;

/** Says of every place in a build which line of the source it was made from, or whoever reads a stack learns nothing. */
export class Stacks {
  private readonly build: string;
  private readonly maps = new Map<string, SourceMap | null>();
  constructor(build: string) {
    this.build = build;
  }
  readable(stack: string): string {
    return stack.replace(PLACE, (built, file: string, row: string, column: string) => this.sourceOf(file, Number(row), Number(column)) ?? built);
  }
  /** `src/play/hands.ts:120`, or null for a build without maps. */
  sourceOf(file: string, row: number, column: number): string | null {
    let map = this.maps.get(file);
    if (map === undefined) {
      const path = join(this.build, `${file}.map`);
      map = existsSync(path) ? new SourceMap(JSON.parse(readFileSync(path, "utf8"))) : null;
      this.maps.set(file, map);
    }
    const from = map?.findOrigin(row, column);
    if (!from || !("fileName" in from)) return null;
    // Written from the folder of the script, wherever the build was put.
    const path = relative(ROOT, resolve(this.build, file, "..", from.fileName)).replace(/^(?:\.\.\/)+/, "");
    return `${path.replace(/^.*?((?:src|shared|node_modules)\/)/, "$1")}:${from.lineNumber}`;
  }
}
