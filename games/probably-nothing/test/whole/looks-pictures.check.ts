// Pictures of the halls and the room, measured: nothing burnt out or too dark to see, no edges in stairs, no more to draw than a small machine can.
import { check } from "./check.ts";
import type { WholeGame } from "./driver.ts";
import { boardRide, goToHall, LOOKED_AT, onto } from "./look-around.ts";
import { DARK_ON_PURPOSE, LOOK_LIMITS } from "./look-limits.ts";
import { largestPatch, measure, stairsIn } from "./measure.ts";

const { picture: most, stairs: mostStairs } = LOOK_LIMITS;
const percent = (share: number) => `${(share * 100).toFixed(1)}%`;

/** Measures one picture, notes whatever is beyond the limits, and tells the share of its edges that go in stairs. `isDark` is for a place that is meant to be, and `isCloseUp` for one thing held before the eyes. */
async function judge(game: WholeGame, name: string, { isDark = false, isCloseUp = false } = {}): Promise<number> {
  const path = await game.picture(name);
  const [{ burntOut, black, contrast, brightness }, patch, stairs] = await Promise.all([measure(path), largestPatch(path), stairsIn(path)]);
  const costs = LOOK_LIMITS.costs[game.hand];
  const isTooMuch = (cost: Record<keyof typeof costs, number>) => (Object.keys(costs) as (keyof typeof costs)[]).some((what) => cost[what] > costs[what]);
  let { costs: cost } = await game.state();
  if (isTooMuch(cost)) {
    // A shadow that stays where it is is drawn once, and is no part of what the next picture costs.
    await game.picture(`${name} again`);
    ({ costs: cost } = await game.state());
  }
  game.log(`${name}: ${JSON.stringify({ brightness, contrast, burntOut, black, patch: Math.round(patch * 1000) / 1000, stairs: Math.round(stairs.share * 1000) / 1000, ...cost })}`);
  const wrong = [
    ...(burntOut > most.burntOut ? [`${percent(burntOut)} of it is burnt out, and ${percent(most.burntOut)} may be`] : []),
    ...(!isDark && black > most.black ? [`${percent(black)} of it is black, and ${percent(most.black)} may be`] : []),
    ...(!isDark && contrast < most.contrast ? [`it is murky: its darkest and its brightest parts are only ${contrast} of 255 apart, and need ${most.contrast}`] : []),
    ...(!isCloseUp && patch > most.oneColor ? [`one patch without any drawing on it takes up ${percent(patch)} of it, and ${percent(most.oneColor)} may be`] : []),
    ...(Object.keys(costs) as (keyof typeof costs)[]).flatMap((what) => (cost[what] > costs[what] ? [`it takes ${cost[what]} ${COSTS[what]}, and ${costs[what]} may be`] : [])),
  ];
  if (wrong.length > 0) await game.found(`In the picture "${name}" ${wrong.join(". And ")}.`);
  return stairs.share;
}
const COSTS = { drawCalls: "draw calls", triangles: "triangles", textures: "textures", geometries: "geometries", shaders: "shaders" };

/** Every fourth hall, and others for each hand: a picture takes seconds without a graphics card. `WHOLE_HALLS=all` takes all of them. */
const EVERY = process.env["WHOLE_HALLS"] === "all" ? 1 : 4;
const FIRST = { mouse: 0, touch: EVERY >> 1 };

for (const ride of LOOKED_AT) {
  check(`pictures of the ride ${ride} are neither burnt, murky, jagged nor too much to draw`, async (game) => {
    const halls = await boardRide(game);
    await game.step(COMES_OUT_IN);
    const stairs: number[] = [];
    for (let hall = FIRST[game.hand]; hall < halls; hall += EVERY) {
      await goToHall(game, hall);
      // The eye gets used to a place, and whatever comes into sight has come.
      await game.step(0.5);
      stairs.push(await judge(game, `hall ${hall}`, { isDark: DARK_ON_PURPOSE[ride]?.(hall) }));
    }
    const mean = stairs.reduce((sum, share) => sum + share, 0) / stairs.length;
    if (mean > mostStairs) await game.found(`In the pictures of this ride ${percent(mean)} of the edges go in stairs, and ${percent(mostStairs)} may.`);
  }, { ...onto(ride), drawOneOf: 100_000, sharpness: 1 });
}

check("pictures of the room are neither burnt, murky, jagged nor too much to draw", async (game) => {
  await judge(game, "the first screen", { isDark: true });
  await game.pressButton(/START/);
  await game.until("the room", ({ place }) => place === "room", 40);
  await game.step(COMES_OUT_IN);
  const { width, height } = game.size;
  for (const [name, share] of [["the room ahead", 0.5], ["the room to the left", 0.03], ["the room to the right", 0.97]] as const) {
    const at = { x: width * share, y: height / 2 };
    if (game.hand === "mouse") await game.move(at);
    else if (share !== 0.5) await game.down(at);
    await game.step(2);
    // Whoever holds a finger there leans in to what is under it.
    await judge(game, name, { isCloseUp: game.hand === "touch" && share !== 0.5 });
    if (game.hand === "touch" && share !== 0.5) await game.up();
  }
}, { drawOneOf: 100_000, sharpness: 1 });

for (const quality of ["medium", "high"]) {
  check(`the quality ${quality} doesn't draw more things`, async (game) => {
    await boardRide(game);
    await judge(game, `hall 0 at the quality ${quality}`);
  }, { address: `?quality=${quality}&ride=jpegs&hall=0`, drawOneOf: 100_000, sharpness: 0.25, hands: ["mouse"] });
}

/** Seconds until nothing of the first screen hangs before the place any more. */
const COMES_OUT_IN = 5;
