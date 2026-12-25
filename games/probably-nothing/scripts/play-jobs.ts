/**
 * Plays the jobs of each chapter in a browser, faster than anybody could, and fails if one keeps the
 * wagon standing for too long or makes the graphics card compile something on the way.
 *
 *   node scripts/play-jobs.ts [chapter...] [--play act,idle,mash,leave] [--seed 1] [--size 480x270] [--pictures folder] [--from hall]
 *
 * It needs `pnpm dev` running, or PLAY_URL. BROWSER is a Chromium to use in place of Playwright's own.
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { chromium, type Page } from "playwright-core";
import { CHAPTERS } from "../shared/chapters.ts";

const PLAYS = ["act", "idle", "mash", "leave"] as const;
type Play = (typeof PLAYS)[number];
const VITE_CLIENT = `
export const createHotContext = () => ({ accept() {}, dispose() {}, prune() {}, on() {}, data: {} });
export const updateStyle = (_, css) => document.head.append(Object.assign(document.createElement("style"), { textContent: css }));
export const removeStyle = () => {};
export const injectQuery = (url) => url;`;
/** Game seconds the wagon may stand still for one job. Nobody is driven away from what is being shown to them, so an idle one is longer than what `quest.ts` waits. */
const LONGEST_STAND: Record<Play, number> = { act: 20, idle: 60, mash: 130, leave: 10 };

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    play: { type: "string", default: PLAYS.join() },
    seed: { type: "string", default: "1" },
    size: { type: "string", default: "480x270" },
    pictures: { type: "string" },
    from: { type: "string", default: "0" },
  },
});
const [width = 480, height = 270] = values.size.split("x").map(Number);
const plays = PLAYS.filter((play) => values.play.split(",").includes(play));
const chapters = positionals.length ? positionals : [...CHAPTERS.map(({ id }) => id), "morning"];
const url = process.env["PLAY_URL"] ?? "http://localhost:5199/";
if (values.pictures) mkdirSync(values.pictures, { recursive: true });

interface Report {
  isOver: boolean;
  /** What is being done now, once the wagon stands there. */
  doing: string | null;
  finished: { job: string; byHand: boolean }[];
  longestStand: number;
  /** The materials whose shaders were compiled since the first picture, and where. */
  compiled: string[];
  hall: number;
}

/** Runs in the page, for as long as the same thing is being done. Leaves what it has counted on `window`. */
async function playOn({ play, seconds }: { play: Play; seconds: number }): Promise<Report> {
  const { game, playing } = window as any;
  const ride = game.current;
  const { gfx, input } = game.shared();
  const DT = 1 / 30;
  const doing = () => {
    const current = ride.quests.current;
    return current && ride.speed < 0.02 ? `${current.job.id} ${current.step.id}` : null;
  };
  const before = doing();
  const isOver = () => ride.remaining < 30;
  for (let i = 0; i < seconds / DT && !isOver() && doing() === before; i++) {
    const act = ride.quests.current?.step.act();
    if (play === "leave" && ride.quests.mayLeave) ride.quests.leave();
    if (play === "act") act ? input.perform(act, DT, ride.hands) : input.release("press");
    if (playing.braked > 2) {
      // Somebody has found the brake, and lets it go again.
      input.press("pause");
      input.release("pause");
    } else if (play === "mash") {
      const random = () => (playing.random = (playing.random * 16807) % 2147483647) / 2147483647;
      if (random() < 0.2) {
        input.aim.x = input.finger.x = random() * 2 - 1;
        input.aim.y = input.finger.y = random() * 2 - 1;
      }
      if (random() < 0.12) input.held.has("press") ? input.release("press") : input.press("press");
      if (random() < 0.02) input.held.has("fast") ? input.release("fast") : input.press("fast");
    }
    game.step(DT);
    playing.steps++;
    // Standing with the brake on is the player's own choice.
    playing.braked = ride.braked ? playing.braked + DT : 0;
    if (!ride.braked) playing.stand = ride.speed < 0.02 ? playing.stand + DT : 0;
    playing.longestStand = Math.max(playing.longestStand, playing.stand);
    if (playing.steps % 45 === 1) {
      gfx.render(DT);
      const { programs } = gfx.renderer.info;
      if (playing.known) for (const { cacheKey, name, type } of programs) if (!playing.known.has(cacheKey)) playing.compiled.push(`${name || type} in hall ${ride.hallIndex}`);
      playing.known = new Set(programs.map(({ cacheKey }: { cacheKey: string }) => cacheKey));
    }
    // Voices load and promises settle in between, as they would between two frames.
    await new Promise<void>((done) => {
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = () => done();
      port2.postMessage(null);
    });
  }
  return { isOver: isOver(), doing: doing(), finished: playing.finished, longestStand: playing.longestStand, compiled: playing.compiled, hall: ride.hallIndex };
}

async function playChapter(page: Page, chapter: string, play: Play): Promise<string[]> {
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(error.stack ?? error.message));
  // Without this, the page starts again whenever somebody saves a file.
  await page.route("**/@vite/client", (route) => route.fulfill({ contentType: "text/javascript", body: VITE_CLIENT }));
  // Once it is being played, the game only moves when it is told to. Before that the curtain needs frames to open.
  await page.addInitScript(() => (window.requestAnimationFrame = (draw) => ("playing" in window ? 0 : window.setTimeout(() => draw(performance.now()), 16))));
  await page.goto(`${url}?skip&quality=low&capture`);
  await page.waitForFunction(() => (window as any).game?.current, null, { timeout: 120_000, polling: 200 });
  await page.evaluate(
    async ({ chapter, seed, from }) => {
      const { game } = window as any;
      const ride = await (chapter === "morning" ? game.jump("head", "morning") : game.jump(chapter));
      game.shared().gfx.cut(1);
      if (from > 0) ride.skipTo(from);
      const playing = { random: seed, steps: 0, stand: 0, braked: 0, longestStand: 0, finished: [] as object[], compiled: [] as string[] };
      const { onFinished } = ride.quests;
      ride.quests.onFinished = (job: { id: string }, byHand: boolean) => {
        playing.finished.push({ job: job.id, byHand });
        onFinished?.(job, byHand);
      };
      Object.assign(window, { playing });
    },
    { chapter, seed: Number(values.seed), from: Number(values.from) },
  );
  let report: Report;
  let pictures = 0;
  const until = Date.now() + 20 * 60_000;
  do {
    report = await page.evaluate(playOn, { play, seconds: 10 });
    if (report.doing && values.pictures) {
      // A moment later, when everything it begins with has come to rest.
      const { doing } = report;
      report = await page.evaluate(playOn, { play, seconds: 0.7 });
      await page.evaluate(() => (window as any).game.shared().gfx.render(1 / 30));
      await page.screenshot({ path: join(values.pictures, `${chapter}-${play}-${String(pictures++).padStart(2, "0")}-${doing.replace(/\W+/g, "-")}.png`), timeout: 120_000 });
    }
    if (report.longestStand > LONGEST_STAND[play]) break;
  } while (!report.isOver && Date.now() < until && problems.length === 0);

  if (report.longestStand > LONGEST_STAND[play]) problems.push(`the wagon stood for ${report.longestStand.toFixed(0)} s, still doing "${report.doing}"`);
  else if (!report.isOver && problems.length === 0) problems.push(`it only got to hall ${report.hall}`);
  if (report.compiled.length > 0) problems.push(`shaders were compiled on the way, each of them a hitch: ${report.compiled.join(", ")}`);
  const jobs = report.finished.map(({ job, byHand }) => `${job}${byHand ? "" : " (done for them)"}`).join(", ") || "no jobs";
  console.log(`${problems.length ? "FAIL" : "ok  "} ${chapter} ${play}: ${jobs}; longest stand ${report.longestStand.toFixed(1)} s`);
  for (const problem of problems) console.log(`     ${problem}`);
  return problems;
}

const browser = await chromium.launch({
  ...(process.env["BROWSER"] ? { executablePath: process.env["BROWSER"] } : {}),
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--autoplay-policy=no-user-gesture-required"],
});
let failed = 0;
for (const chapter of chapters) {
  for (const play of plays) {
    const page = await browser.newPage({ viewport: { width, height } });
    if ((await playChapter(page, chapter, play)).length > 0) failed++;
    await page.close();
  }
}
await browser.close();
process.exitCode = failed ? 1 : 0;
