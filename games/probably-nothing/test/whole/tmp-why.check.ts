import { check } from "./check.ts";
import { Player, savedAtHall, savedBefore } from "./story.ts";
for (const [ride, hall, id] of [["dao", 12, "dao-bell"], ["merge", 25, "merge-engine"]] as const) {
  check(`why ${id}`, async (game) => {
    const player = new Player(game);
    await player.start();
    await player.rideUntil("quest", ({ wagon, things }) => wagon?.quest === id && things.some(({ id, isLit }) => id !== "duck" && isLit));
    await player.look(3);
    await game.picture(`${id} why`);
    for (let i = 0; i < 40; i++) {
      const { wagon, things } = await game.state();
      if (wagon?.quest !== id) break;
      const lit = things.find((t) => t.isLit && t.id !== "duck");
      if (lit) await player.use(lit); else await player.look(0.7);
      if (i % 2 && !lit) await game.picture(`${id} ${i}`);
    }
  }, { save: savedAtHall(ride, hall - 1), drawOneOf: 60, sharpness: 1 });
}
check("the shelf", async (game) => {
  const player = new Player(game);
  await player.start();
  await game.move({ x: game.size.width * 0.99, y: game.size.height * 0.5 });
  await player.look(4);
  await game.picture("shelf");
  await player.look(10);
  await game.picture("shelf later");
}, { save: savedBefore("defi", { byHand: ["genesis-blocks", "dao-bell", "kitties-envelope"], keepsakes: ["genesis", "dao"] }), sharpness: 1 });
