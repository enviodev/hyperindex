// The whole game in one go, by nothing but what is lit, and how long that takes.
import { expect } from "vitest";
import { check } from "./check.ts";
import { Player } from "./story.ts";

/** Minutes of the game from START to the good ending, for somebody who hears everything out and does every quest. About twenty: it was 20.3 once the robot left three and a half seconds of quiet after everything he says, and that quiet is worth more than the last few seconds. */
const MOST_MINUTES = 20.5;

check("a new player gets from START to the good ending, in about twenty minutes", async (game) => {
  const player = new Player(game);
  const from = (await player.start(/START/)).second;
  let last = from;
  for (;;) {
    const seen = await game.state();
    if (seen.place === "card") break;
    if (seen.place === "room") await player.leaveRoom();
    else if (seen.place === "ride") await player.until("somewhere else", ({ place, ride }) => place !== "ride" || ride !== seen.ride, { seconds: 400, meanwhile: player.goAlong });
    else await player.look();
    await player.stopShining();
    const now = await game.state();
    if (now.place === seen.place && now.ride === seen.ride) continue;
    game.log(`TOOK ${Math.round(now.second - last)} s: ${seen.place} ${seen.ride ?? `before ${now.ride}`}`);
    last = now.second;
  }
  const end = await game.state();
  const minutes = (end.second - from) / 60;
  game.log(`TOOK ${minutes.toFixed(1)} minutes in all`);
  expect({ cards: end.saved.cards, isShortEnough: minutes <= MOST_MINUTES || minutes }).toEqual({ cards: ["stayed-up"], isShortEnough: true });
}, { hands: ["mouse"], drawOneOf: 120 });
