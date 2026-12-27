// The light, the sharp part of the picture and what glows are where the pointer is, and nowhere else.
import { check } from "./check.ts";
import type { WholeGame } from "./driver.ts";
import { boardRide, goToHall } from "./look-around.ts";
import type { Spot } from "./probe.ts";
import { savedBefore } from "./story.ts";

/** What may be off: heights of the picture for the middle of the light, more of them while the wagon rolls and an arch may only just have come under the pointer, and the softness of what is pointed at. */
const MOST = { lampOff: 0.015, lampOffGoing: 0.04, soft: 0.05 };
/** Seconds after a pointer has come to a place. */
const SOON = 0.15;
/** And after the head, which turns a little longer than that, has brought something else under it. */
const THEN = 0.05;
/** A finger that slides turns the head. It shines where it stays, once the lamp has swung there. */
const SWINGS = 1.4;
const GRID = [0.06, 0.28, 0.5, 0.72, 0.94].flatMap((x) => [0.16, 0.4, 0.62].map((y) => ({ x, y })));
/** Heights of the picture beside the pointer: where that is something nearer or further by this share, there is an edge, and either is right. */
const EDGE = { beside: 0.012, by: 0.1 };
/** Leaves and what moves: a ray and a picture don't always agree on what is there. */
const DISAGREES = 0.08;

/** Drawn as fast as they are shown, which a machine without a graphics card never does by itself. */
async function onePicture(game: WholeGame): Promise<void> {
  await game.step(0);
  await game.page.evaluate(() => window.wholeLooks!.finishDrawing());
}

async function isAtEdge(game: WholeGame, { x, y }: Spot, metres: number): Promise<boolean> {
  const by = EDGE.beside * game.size.height;
  const beside = [[by, 0], [-by, 0], [0, by], [0, -by]].map(([dx, dy]) => ({ x: x + dx!, y: y + dy! }));
  const found = await game.page.evaluate((spots) => spots.map((spot) => window.wholeLooks!.light(spot)?.metres ?? Infinity), beside);
  return found.some((other) => Math.abs(1 - other / metres) > EDGE.by);
}

/** Goes over the picture and looks, wherever the pointer has come to, whether everything is there soon after. */
async function lookAround(game: WholeGame, where: string, grid = GRID, most = MOST.lampOff): Promise<void> {
  const { width, height } = game.size;
  const isTouch = game.hand === "touch";
  const isAboard = (await game.state()).place === "ride";
  const wrong: string[] = [];
  let [looked, lit] = [0, 0];
  let was: Spot | null = null;
  // From one side to the other each time, so that everything has the furthest to go.
  for (const share of grid.flatMap((_, i) => (i % 2 ? [] : [grid[i]!, grid[grid.length - 1 - i]!])).slice(0, grid.length)) {
    const at = { x: Math.round(width * share.x), y: Math.round(height * share.y) };
    if (isTouch && (isAboard || !was)) {
      if (was) await game.up();
      await game.step(0.1, 60);
      await game.down(at);
      if (isAboard) await game.step(SWINGS, 60);
      was = at;
    }
    // Not even a quick hand is on the other side at once.
    for (const share of was ? [0.2, 0.4, 0.6, 0.8, 1] : [1]) {
      await game.move({ x: at.x + ((was?.x ?? at.x) - at.x) * (1 - share), y: at.y + ((was?.y ?? at.y) - at.y) * (1 - share) }, true);
      if (share < 1) await onePicture(game);
    }
    was = at;
    const lightAfter = async (seconds: number) => {
      for (let since = 0; since < seconds - 1e-6; since += game.pictureSeconds) await onePicture(game);
      return game.page.evaluate((spot) => window.wholeLooks!.light(spot), at);
    };
    let light = await lightAfter(SOON);
    if (light?.lampOff && light.lampOff > most) light = await lightAfter(THEN);
    if (!light) continue;
    looked++;
    if (light.lampOff !== null) lit++;
    const { on, metres, sharpAt, lampOff, soft, thing, glows } = light;
    const told = `${share.x} x ${share.y} on ${on.slice(0, 50)} at ${metres.toFixed(1)} m`;
    if (lampOff !== null && lampOff > most && !(await isAtEdge(game, at, metres))) wrong.push(`${told}: the light is ${(lampOff * 100).toFixed(1)}% of the height away`);
    if (soft > MOST.soft) wrong.push(`${told}: it is soft (${soft.toFixed(2)}), and sharp is what is at ${sharpAt.toFixed(1)} m`);
    if (!isTouch && thing !== null && glows !== thing) wrong.push(`${told}: that is "${thing}", and what glows is ${glows ?? "nothing"}`);
  }
  if (isTouch) await game.up();
  for (const words of wrong) game.log(`${where}: ${words}`);
  game.log(`${where}: ${wrong.length} wrong of ${looked}, and ${lit} have the light on them`);
  if (looked < grid.length / 2) await game.found(`${where}: only ${looked} of ${grid.length} places could be looked at.`);
  if (wrong.length > looked * DISAGREES) await game.found(`${where}: ${wrong.length} of ${looked} are wrong. ${wrong.slice(0, 4).join("; ")}`);
}
const hold = (game: WholeGame, isHeld: boolean) => game.page.evaluate((isHeld) => window.wholeLooks!.hold(isHeld), isHeld);

for (const quality of ["low", "high"]) {
  // Without a graphics card a picture in high quality takes as long as twenty others, so there are fewer.
  const isHigh = quality === "high";
  const grid = GRID.filter((_, i) => i % (isHigh ? 4 : 2) === 0);
  check(`the light on the line is where the pointer is, in ${quality} quality`, async (game) => {
    await boardRide(game);
    for (const [where, hall] of [["at the start", 1], ["on a bend", 12.4]] as const) {
      await goToHall(game, hall);
      await hold(game, true);
      await game.step(isHigh ? 0.2 : 0.6);
      await lookAround(game, `${where}, standing`, grid);
      if (isHigh) continue;
      await hold(game, false);
      await game.step(1);
      await lookAround(game, `${where}, going`, grid, MOST.lampOffGoing);
    }
  }, { address: `?ride=kitties&hall=0&quality=${quality}`, save: savedBefore("kitties"), drawOneOf: 1, pictureSeconds: isHigh ? 1 / 30 : 1 / 60, hands: isHigh ? ["mouse"] : ["mouse", "touch"] });
}
check("the light in the room is where the pointer is", async (game) => {
  await game.step(1);
  await game.pressButton(/START|GO ON/);
  await game.until("the room", ({ place }) => place === "room", 60);
  await game.step(4);
  await lookAround(game, "in the room");
  await game.page.evaluate(() => window.wholeLooks!.takeTorch());
  await lookAround(game, "in the room with the torch");
}, { save: savedBefore("kitties"), drawOneOf: 1, pictureSeconds: 1 / 60 });
