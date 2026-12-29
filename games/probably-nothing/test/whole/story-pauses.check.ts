// The robot leaves time to look round, and whatever somebody touches, the story is told to its end.
import { expect } from "vitest";
import { STORY } from "../../src/story/script.ts";
import { check } from "./check.ts";
import { Player, savedBefore } from "./story.ts";

/** Between two pieces of the story: about three and a half seconds, seen from one look to the next. */
const LEAST_QUIET = 2.8;
const PIECES = STORY.genesis.ride.map(({ lines }) => lines.map(([, text]) => text).join(" "));

check("in the first ride it is quiet after each piece of the story, and touching ducks cuts off none of it", async (game) => {
  const player = new Player(game);
  await player.start();
  await player.leaveRoom();
  /** What was up at each look. */
  const looks: { second: number; text: string | null }[] = [];
  const { look } = player;
  player.look = async (seconds) => {
    const seen = await look.call(player, seconds);
    const { second, saying, place, wagon, things } = seen;
    if (place !== "ride") return seen;
    looks.push({ second, text: saying?.text ?? null });
    const duck = !wagon?.quest && saying && things.find(({ id, isInPicture }) => id.startsWith("duck-") && isInPicture);
    if (duck) await game.tap(duck);
    return seen;
  };
  await player.rideToTheEnd();
  const pieceOf = (text: string) => PIECES.findIndex((piece) => piece.includes(text));
  const tooSoon: string[] = [];
  let [last, before] = [-1, 0];
  for (const [i, { second, text }] of looks.entries()) {
    // While the next line is being fetched, the last one is up for a moment more.
    if (text === null || (looks[i - 1]?.text === null && looks[i + 1]?.text !== text)) continue;
    const piece = pieceOf(text);
    if (piece > last) {
      if (last >= 0 && second - before < LEAST_QUIET) tooSoon.push(`${text} after ${(second - before).toFixed(1)} s`);
      last = piece;
    }
    before = second;
  }
  const heard = new Set(looks.map(({ text }) => text));
  const { said } = await game.state();
  expect({ tooSoon, pieces: last, cutOff: STORY.genesis.ride.flatMap(({ lines }) => lines.map(([, text]) => text)).filter((text) => !said.map((one) => one.text).join(" ").includes(text)), hasHeard: heard.size > PIECES.length }).toEqual({ tooSoon: [], pieces: PIECES.length - 1, cutOff: [], hasHeard: true });
}, { save: savedBefore("genesis"), drawOneOf: 1000 });
