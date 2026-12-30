// The speed of the wagon carries the story: it rolls into each scene, and never brakes because the robot begins to speak.
import { expect } from "vitest";
import { STORY } from "../../src/story/script.ts";
import { check } from "./check.ts";
import { Player, savedAtHall } from "./story.ts";

/** Metres a second that it may lose from a second before the first word about a scene to two seconds after it. It lost 2.1 when it hurried there and braked. */
const MOST_LOST = 1.1;
const AROUND = { before: 1, after: 2 };

for (const ride of ["genesis", "dao", "defi", "merge", "weekend"] as const) {
  check(`the wagon doesn't brake as a scene begins to be told, in the ride ${ride}`, async (game) => {
    const firsts = STORY[ride].ride.filter(({ about }) => about === "scene" || Array.isArray(about)).map(({ lines }) => lines[0]![1]);
    const player = new Player(game);
    await player.start();
    const looks: { second: number; speed: number; text: string | null }[] = [];
    let seen = await player.look(0.25);
    for (const began = seen.second; seen.second - began < 200 && (seen.place === "ride" || looks.length === 0); seen = await player.look(0.25)) {
      if (seen.wagon) looks.push({ second: seen.second, speed: seen.wagon.quest ? 0 : seen.wagon.speed, text: seen.saying?.text ?? null });
      await player.goAlong(seen);
    }
    const lost = firsts.flatMap((first) => {
      const begins = looks.find(({ text }) => text !== null && first.startsWith(text))?.second;
      if (begins === undefined) return [`never told: ${first}`];
      const near = looks.filter(({ second }) => second >= begins - AROUND.before && second <= begins + AROUND.after);
      const fastest = Math.max(...near.map(({ speed }) => speed));
      const after = near.slice(near.findIndex(({ speed }) => speed === fastest));
      const loses = fastest - Math.min(...after.map(({ speed }) => speed));
      game.log(`${loses.toFixed(1)} m/s lost at "${first}"`);
      return loses > MOST_LOST ? [`${loses.toFixed(1)} m/s at "${first}"`] : [];
    });
    expect(lost).toEqual([]);
  }, { save: savedAtHall(ride, 0), drawOneOf: 1000 });
}
