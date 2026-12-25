import { FORKS } from "../../src/collapse/forks.ts";
import { check } from "./check.ts";
import { Player, savedAtHall, savedBefore } from "./story.ts";
check("try the yams", async (game) => {
  const player = new Player(game);
  await player.start();
  let i = 0;
  for (let at = 0; at < 60; at++) {
    const { things, wagon, hall, second, held } = await player.look(0.4);
    const yams = things.find(({ id }) => id === "free-yams");
    game.log(`${second} hall ${hall} speed ${wagon?.speed} quest ${wagon?.quest} held ${held} ${JSON.stringify(yams)}`);
    if (yams && at % 4 === 3) {
      if (i++ < 6) await game.picture(`before press ${i}`);
      await game.press("free-yams");
    }
  }
}, { save: savedAtHall("defi", FORKS.yams.hall), hands: ["touch"], drawOneOf: 60 });
check("try the rubber", async (game) => {
  const player = new Player(game);
  await player.start();
  await player.look(3);
  const page = await game.reachFor("rubber");
  for (let round = 0; round < 2; round++) {
    const grip = await game.reachFor("rubber");
    game.log(`rubber ${JSON.stringify(grip)} page ${page.x},${page.y}`);
    await game.down(grip);
    for (let i = 0; i < 40; i++) {
      await game.move({ x: page.x + Math.sin(i * 1.1) * game.size.width * 0.05, y: page.y - game.size.height * 0.015 * (1 + Math.cos(i * 0.7)) }, true);
      await game.step(0.1);
      const { held, things, said } = await game.state();
      const rubber = things.find(({ id }) => id === "rubber");
      if (i % 5 === 0) game.log(`${i} held ${held} rubber ${rubber?.x},${rubber?.y} said ${said.length}`);
    }
    await game.picture(`rubbing ${round}`);
    await game.up();
    await player.look(8);
    await game.picture(`put down ${round}`);
  }
}, { save: savedBefore("kitties"), hands: ["mouse"], drawOneOf: 60 });
check("try the box", async (game) => {
  const player = new Player(game);
  await player.start();
  await player.until("things", ({ things }) => things.some(({ id }) => id.startsWith("first-")), { seconds: 120, meanwhile: player.goAlong });
  for (let round = 0; round < 3; round++) {
    const { things } = await player.look(1);
    game.log(JSON.stringify(things.filter(({ id }) => id.startsWith("first-"))));
    const grip = things.find(({ id }) => id.startsWith("first-"));
    if (!grip) break;
    const thing = await game.reachFor(grip.id);
    await game.down(thing);
    for (let i = 0; i <= 14; i++) {
      const now = (await game.state()).things.find(({ id }) => id === thing.id);
      const goal = now?.goesTo[0];
      if (i % 3 === 0) game.log(`${i} ${JSON.stringify(now)} held ${(await game.state()).held}`);
      if (goal) await game.move({ x: thing.x + (goal.x - thing.x) * Math.min(1, i / 10), y: thing.y + (goal.y - thing.y) * Math.min(1, i / 10) }, true);
      await game.step(0.1);
    }
    await game.picture(`over the hole ${round}`);
    await game.up();
    await player.look(1);
    await game.picture(`let go ${round}`);
  }
}, { save: savedAtHall("morning", 20), hands: ["mouse"], drawOneOf: 60 });
