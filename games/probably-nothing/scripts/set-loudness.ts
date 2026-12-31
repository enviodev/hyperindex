// Says how loud every effect is, how loud it is meant to be, and what to multiply the gains beside it in src/engine/audio.ts by:
// node scripts/set-loudness.ts [names, or how they begin]
// It changes no file. The targets are in src/engine/loudness.ts, and test/loudness.test.ts holds the gains to them.
import { GameAudio } from "../src/engine/audio.ts";
import { GIVE_OR_TAKE } from "../src/engine/loudness.ts";
import { ALL_EFFECTS, howLoud, onAPhone } from "../test/shared/how-loud.ts";

const names = process.argv.slice(2);
const asked = ALL_EFFECTS.filter(({ name }) => names.length === 0 || names.some((wanted) => name.startsWith(wanted)));
if (asked.length === 0) throw new Error(`No effect is called that. There are: ${ALL_EFFECTS.map(({ name }) => name).join(", ")}.`);
// Many of them are never twice the same.
const SEEDS = [1, 2, 3];
const often = await Promise.all(SEEDS.map((seed) => howLoud(GameAudio, asked, { seed })));
const small = await howLoud(GameAudio, asked, { through: onAPhone });

const cell = (value: number | string, width: number) => (typeof value === "number" ? value.toFixed(1) : value).padStart(width);
console.log(`${"effect".padEnd(14)}${["is", "gives", "meant", "times", "peak", "phone"].map((title) => cell(title, 8)).join("")}`);
for (const { name, target } of asked) {
  const all = often.map((loud) => loud[name]!.most);
  const mean = all.reduce((sum, one) => sum + one, 0) / all.length;
  const isOff = Math.abs(mean - target) > GIVE_OR_TAKE;
  console.log(`${name.padEnd(14)}${[mean, Math.max(...all) - Math.min(...all), target].map((value) => cell(value, 8)).join("")}${cell((10 ** ((target - mean) / 20)).toFixed(2), 8)}${[Math.max(...often.map((loud) => loud[name]!.peak)), small[name]!.most].map((value) => cell(value, 8)).join("")}${isOff ? "  off" : ""}`);
}
