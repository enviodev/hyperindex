// Nothing is left behind by a ride. Ten times out of the door and back, and as much is held at the end as at the start.
import { check } from "./check.ts";
import { savedBefore, Player } from "./story.ts";
import { LOOK_LIMITS } from "./look-limits.ts";
import type { GameState } from "./probe.ts";

const ROUNDS = Number(process.env["WHOLE_ROUNDS"] ?? 10);
/** In the first of them, what is kept for good is made. */
const SETTLES_AFTER = 2;
const HELD = ["geometries", "textures", "shaders", "megabytes"] as const;

check("ten rides leave nothing behind", async (game) => {
  const player = new Player(game);
  await player.start();
  const held: GameState["costs"][] = [];
  for (let round = 0; round < ROUNDS; round++) {
    await player.leaveRoom();
    await game.step(1);
    await game.drag("brake");
    await player.pressDrawn(/to the room/i);
    await player.until("the room again", ({ place }) => place === "room", { seconds: 60 });
    await game.step(1);
    const costs = { ...(await game.state()).costs, megabytes: await game.neededMemory() };
    held.push(costs);
    game.log(`room after ride ${round + 1}: ${JSON.stringify(costs)}`);
  }
  const [from, to] = [held[SETTLES_AFTER - 1]!, held.at(-1)!];
  for (const what of HELD) {
    const each = (to[what] - from[what]) / (ROUNDS - SETTLES_AFTER);
    if (each > LOOK_LIMITS.growth[what]) await game.found(`Each ride leaves ${each.toFixed(1)} ${what} behind, and ${LOOK_LIMITS.growth[what]} may be. After each: ${held.map((costs) => costs[what]).join(", ")}.`);
  }
}, { save: savedBefore("defi"), hands: ["mouse"], size: { width: 640, height: 360 }, sharpness: 0.25, drawOneOf: 100_000 });
