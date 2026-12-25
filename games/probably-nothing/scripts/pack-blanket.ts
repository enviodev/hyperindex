// Knits `public/data/days/blanket.json` out of the days beside it. `pnpm record:days` does the same whenever it packs them.
//
//   node scripts/pack-blanket.ts
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { PackedMonth } from "../src/together/any-day.ts";
import { knit } from "../src/together/blanket.ts";

const DAYS = resolve(import.meta.dirname, "..", "public", "data", "days");
const MONTH = /^(\d{4}-\d{2})\.json$/;

/** From the files of the months, by their names. Others are left alone. */
export const packBlanket = (files: ReadonlyMap<string, string>): string => JSON.stringify(knit(new Map([...files].flatMap(([file, text]) => (MONTH.test(file) ? [[MONTH.exec(file)![1]!, JSON.parse(text) as PackedMonth] as const] : [])))));

if (import.meta.main) {
  const packed = packBlanket(new Map(readdirSync(DAYS).map((file) => [file, readFileSync(join(DAYS, file), "utf8")])));
  writeFileSync(join(DAYS, "blanket.json"), packed);
  console.log(`${(packed.length / 1000).toFixed(1)} kB, before it is zipped.`);
}
