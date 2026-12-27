import { join } from "node:path";
import { type Browser, chromium } from "playwright-core";
import { afterAll, expect, inject, test } from "vitest";
import { type Finding, type Hand, type Opening, WholeGame } from "./driver.ts";

/** What the report says about a check, beside whether it passed. */
export interface Told {
  findings: Finding[];
  /** How it was when the check ended, or stopped. */
  picture: string | null;
  log: string;
  /** Seconds of the game that were played. */
  played: number;
}
declare module "vitest" {
  interface TaskMeta {
    told?: Told;
  }
  export interface ProvidedContext {
    /** This run of the file plays every so-manieth check of it, from this one on. */
    share: { nth: number; of: number };
    origin: string;
    folder: string;
    build: string;
  }
}

let browser: Browser | null = null;
let checks = 0;
/** Whether the next check of this file belongs to this run of it. */
export const isInShare = (): boolean => checks++ % inject("share").of === inject("share").nth;
afterAll(async () => {
  await browser?.close();
  browser = null;
});
/** One for a file of checks, and one page in it at a time. */
const openBrowser = async () =>
  (browser ??= await chromium.launch({
    ...(process.env["BROWSER"] ? { executablePath: process.env["BROWSER"] } : {}),
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--mute-audio"],
  }));

/**
 * Plays the game once for each hand, and fails for what `play` expects, for every `game.found`, and for whatever is always
 * wrong: an error or a warning in the console, a file that isn't there, a request to anybody else, an empty picture.
 */
export function check(title: string, play: (game: WholeGame) => Promise<void>, { hands = ["mouse", "touch"], ...opening }: Opening & { hands?: readonly Hand[] } = {}): void {
  for (const hand of hands) {
    const name = `${title}, by ${hand}`;
    test.runIf(isInShare())(name, async ({ task }) => {
      const folder = join(inject("folder"), "pictures", name.replace(/\W+/g, "-"));
      const game = await WholeGame.open(await openBrowser(), { origin: inject("origin"), build: inject("build"), folder, hand, opening });
      const told: Told = { findings: game.findings, picture: null, log: join(folder, "log.txt"), played: 0 };
      task.meta.told = told;
      try {
        await Promise.race([play(game), game.standstill.happens]);
        expect(game.findings, "What was found on the way").toEqual([]);
      } catch (error) {
        game.log(`STOPPED ${error instanceof Error ? error.message : error}`);
        told.picture = game.standstill.isHanging ? null : await game.picture("stopped").catch(() => null);
        throw error;
      } finally {
        told.played = game.lastSecond;
        await game.close();
      }
    });
  }
}
