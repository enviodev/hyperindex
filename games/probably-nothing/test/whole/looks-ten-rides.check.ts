// Nothing is left behind by a ride or by a fall. Ten times there and back, and as much is held at the end as at the start.
import { check } from "./check.ts";
import type { WholeGame } from "./driver.ts";
import { savedBefore, Player } from "./story.ts";
import { LOOK_LIMITS } from "./look-limits.ts";
import type { GameState } from "./probe.ts";

const ROUNDS = Number(process.env["WHOLE_ROUNDS"] ?? 10);
/** In the first of them, what is kept for good is made. */
const SETTLES_AFTER = 2;
const HELD = ["geometries", "textures", "shaders", "megabytes"] as const;
/** What there is more of, by where it was made: the same line makes things that go by many names. The worst first. */
function whatGrew(game: WholeGame, before: Record<string, number>, after: Record<string, number>): string[] {
  const more = new Map<string, { count: number; called: string }>();
  for (const [held, sign] of [[after, 1], [before, -1]] as const) for (const [named, count] of Object.entries(held)) {
    const [called = "", made] = game.whereMade(named).split(", made at ");
    const place = made ?? called;
    const one = more.get(place) ?? { count: 0, called };
    more.set(place, { ...one, count: one.count + sign * count });
  }
  return [...more].filter(([, { count }]) => count > 0).sort(([, a], [, b]) => b.count - a.count).map(([place, { count, called }]) => `${count} of ${called}, made at ${place}`);
}
const SMALL = { save: savedBefore("defi"), size: { width: 640, height: 360 }, sharpness: 0.25, drawOneOf: 100_000 };

/** `away` leaves the room by one way or another and comes back to it. */
async function goAndCount(game: WholeGame, what: "ride" | "fall", away: (player: Player) => Promise<void>): Promise<void> {
  const player = new Player(game);
  await player.start();
  const held: GameState["costs"][] = [];
  const byName: { geometries: Record<string, number>; textures: Record<string, number> }[] = [];
  for (let round = 0; round < ROUNDS; round++) {
    await away(player);
    await player.until("the room again", ({ place }) => place === "room", { seconds: 60 });
    await game.step(1);
    const costs = { ...(await game.state()).costs, megabytes: await game.neededMemory() };
    held.push(costs);
    byName.push(await game.page.evaluate(() => window.wholeProbe!.held()));
    game.log(`room after ${what} ${round + 1}: ${JSON.stringify(costs)}`);
  }
  const [from, to] = [held[SETTLES_AFTER - 1]!, held.at(-1)!];
  for (const kind of HELD) {
    const each = (to[kind] - from[kind]) / (ROUNDS - SETTLES_AFTER);
    const more = kind !== "geometries" && kind !== "textures" ? [] : whatGrew(game, byName[SETTLES_AFTER - 1]![kind], byName.at(-1)![kind]);
    if (each > LOOK_LIMITS.growth[kind]) await game.found(`Each ${what} leaves ${each.toFixed(1)} ${kind} behind, and ${LOOK_LIMITS.growth[kind]} may be. After each: ${held.map((costs) => costs[kind]).join(", ")}.${more.length > 0 ? ` There are more of these: ${more.join("; ")}.` : ""}`);
  }
}

check("ten rides leave nothing behind", (game) =>
  goAndCount(game, "ride", async (player) => {
    await player.leaveRoom();
    await game.step(1);
    await game.press("television");
    await player.pressDrawn(/to the room/i);
  }), { ...SMALL, hands: ["mouse"] });

check("ten falls leave nothing behind", (game) =>
  goAndCount(game, "fall", async (player) => {
    await player.until("the tin", ({ place, things }) => place === "room" && things.some(({ id }) => id === "biscuits"), { seconds: 60 });
    await player.look(3);
    await game.drag("biscuits");
    // Nothing falls the first time.
    await player.look(8);
    await game.drag("biscuits");
    await player.until("the card of the tin", ({ place }) => place === "card");
    await player.cardInFront();
    await game.pressButton("Go back a bit");
  // What has never been drawn isn't held by the graphics card yet, and a fall is over in a hundred pictures.
  }), { ...SMALL, save: savedBefore("dao"), drawOneOf: 15, hands: ["mouse"] });
