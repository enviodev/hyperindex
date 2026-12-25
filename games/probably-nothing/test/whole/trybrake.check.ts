import { check } from "./check.ts";
import { Player, savedAtHall } from "./story.ts";
check("try the brake", async (game) => {
  const player = new Player(game);
  await player.start();
  await player.look(3);
  const tell = async (when: string) => {
    const { wagon, held, things, pointedAt, second } = await game.state();
    const brake = things.find(({ id }) => id === "brake");
    game.log(`${second} ${when}: ${JSON.stringify({ braked: wagon?.isBraked, speed: wagon?.speed, held, pointedAt, x: brake?.x, y: brake?.y, way: brake?.way })}`);
  };
  for (let i = 0; i < 4; i++) {
    await tell("before");
    const thing = await game.reachFor("brake");
    await game.down(thing);
    await game.step(0.07);
    await tell("down");
    for (const { x, y } of thing.way) {
      await game.move({ x: thing.x + x - thing.way[0]!.x, y: thing.y + y - thing.way[0]!.y }, true);
      await game.step(0.07);
    }
    await tell("moved");
    await game.step(0.25);
    await game.up();
    await game.step(1);
    await tell("up");
    await game.picture(`pull ${i}`);
    if ((await game.state()).wagon?.isBraked) {
      if (i === 1) await game.pressButton("Less movement: Yes");
      await game.pressButton("Go on");
      await player.look(2);
    }
  }
}, { save: savedAtHall("peg", 4), hands: ["touch"], drawOneOf: 60 });
