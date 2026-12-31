// What test/model works out in plain code is what a browser draws: the same eye, the same words, the same things lit, everything as far away, and whatever hangs loose is there.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, inject } from "vitest";
import { check } from "./check.ts";
import { boardRide, goToHall, onto, UNDRAWN } from "./look-around.ts";
import { changedAt } from "./measure.ts";
import { GRID, LETTERS, MOMENTS, RESTS, type ToldMoment } from "./moments.ts";

const ROOT = join(import.meta.dirname, "../..");
/** Metres that the eye may be off, degrees that it may look elsewhere, and the share by which something may be nearer or further. */
const OFF = { metres: 0.05, degrees: 1, share: 0.05 };
/** The share of the places in the picture that may differ all the same: leaves are full of holes, and a scene moves. */
const DISAGREES = 0.1;
/** The share of the places that both have to know something about. */
const TOLD_OF = 0.9;

/** The share of the places of something loose that have to look otherwise without it, and that may do so when nothing is taken away. */
const DRAWN = { least: 0.7, still: 0.1 };

/** The model works out all of them at once, for the first who asks. A run begins by throwing the folder of its pictures away, and this with it. */
function workedOut(): ToldMoment[] {
  const into = join(inject("folder"), "pictures", "moments.json");
  if (existsSync(into)) return JSON.parse(readFileSync(into, "utf8")) as ToldMoment[];
  const { NODE_ENV: _, VITEST: __, ...env } = process.env;
  const run = spawnSync("pnpm", ["exec", "vitest", "run", "--config", "test/whole/model-moments.config.ts", "--maxWorkers=1"], { cwd: ROOT, encoding: "utf8", env: { ...env, INTO: into } });
  if (run.status !== 0) throw new Error(`The model didn't get to the end of its moments:\n${run.stdout}${run.stderr}`);
  return workedOut();
}

for (const ride of [...new Set(MOMENTS.map(({ ride }) => ride))]) {
  const { address, save } = onto(ride);
  check(`the model sees what is drawn in the ride ${ride}`, async (game) => {
    await boardRide(game);
    const { width, height } = game.size;
    const wrong: string[] = [];
    for (const [i, { ride: its, halls }] of MOMENTS.entries()) {
      if (its !== ride) continue;
      await goToHall(game, halls);
      await game.page.evaluate(() => window.wholeLooks!.hold(true));
      await game.move({ x: ((RESTS.x + 1) / 2) * width, y: ((1 - RESTS.y) / 2) * height });
      await game.step(RESTS.seconds);
      await game.picture(`${ride} ${halls}`);
      // How far away things are is told a few pictures later.
      for (let picture = 0; picture < 3; picture++) {
        await game.step(0, 1);
        await game.page.evaluate(() => window.wholeLooks!.finishDrawing());
      }
      const state = await game.state();
      const [drawn, eye, signs] = await game.page.evaluate(({ grid, letters }) => [window.wholeLooks!.drawnMetres(grid), window.wholeLooks!.eye(), window.wholeLooks!.signs(letters)] as const, { grid: GRID, letters: LETTERS });
      const model = workedOut()[i]!;
      const looked = model.metres.flatMap((metres, at) => (metres === null || drawn[at] == null ? [] : [{ at, metres, drawn: drawn[at] }]));
      const others = looked.filter(({ metres: [least, most], drawn }) => drawn < least * (1 - OFF.share) || drawn > most * (1 + OFF.share));
      const apart = Math.hypot(...eye.at.map((value, axis) => value - model.eye.at[axis]!));
      const turned = (Math.acos(Math.min(1, eye.ahead.reduce((sum, value, axis) => sum + value * model.eye.ahead[axis]!, 0))) * 180) / Math.PI;
      const read = signs.filter(({ covered, outside }) => covered < 0.2 && outside < 0.2).map(({ text }) => text).join(" ");
      const lit = state.things.filter(({ isLit }) => isLit).map(({ id }) => id).sort();
      const unread = model.words.filter((word) => !read.includes(word));
      const loose: Record<string, { drawn: number; still: number }> = {};
      // One after another: without all of them the lights of the strings would still change what is behind them.
      const shows = async (hidden: string[]) => {
        await game.page.evaluate((names) => window.wholeLooks!.drawWithout(names), hidden);
        return game.page.screenshot();
      };
      const names = Object.keys(model.loose);
      const [before, again] = [await shows([]), await shows([])];
      for (const name of names) loose[name] = { drawn: +(await changedAt(before, await shows([name]), model.loose[name]!)).toFixed(2), still: +(await changedAt(before, again, model.loose[name]!)).toFixed(2) };
      await shows([]);
      const told = { ride, halls, loose, apart: +apart.toFixed(3), turned: +turned.toFixed(2), high: +(eye.high - model.eye.high).toFixed(2), looked: looked.length, differ: others.length, lit, modelLit: model.lit, words: model.words.length, unread, saying: state.saying?.text ?? null, modelSaying: model.saying };
      game.log(`MOMENT ${JSON.stringify(told)}`);
      writeFileSync(join(inject("folder"), "pictures", `moment-${ride}-${halls}.json`), JSON.stringify({ ...told, others: others.map(({ at, metres, drawn }) => ({ ...GRID[at]!, metres, drawn })) }, null, 1));
      if (apart > OFF.metres || turned > OFF.degrees || Math.abs(told.high) > OFF.degrees) wrong.push(`${halls}: the eye is ${told.apart} m away, looks ${told.turned} degrees elsewhere, and its picture is ${told.high} degrees higher`);
      if (looked.length < GRID.length * TOLD_OF) wrong.push(`${halls}: only ${looked.length} of ${GRID.length} places could be compared`);
      if (others.length > looked.length * DISAGREES) wrong.push(`${halls}: ${others.length} of ${looked.length} places are nearer or further`);
      if (lit.join() !== model.lit.join()) wrong.push(`${halls}: lit are ${lit.join(", ") || "none"}, and in the model ${model.lit.join(", ") || "none"}`);
      for (const [name, { drawn, still }] of Object.entries(loose)) if (drawn < DRAWN.least || still > DRAWN.still) wrong.push(`${halls}: "${name}" is drawn at ${Math.round(drawn * 100)} % of the places where the model has it, and ${Math.round(still * 100)} % of them move by themselves`);
      await game.page.evaluate(() => window.wholeLooks!.hold(false));
    }
    expect(wrong).toEqual([]);
  }, { address, save, ...UNDRAWN, sharpness: 1, hands: ["mouse"] });
}
