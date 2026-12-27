import type { CardId } from "../../src/collapse/cards.ts";
import { FORKS } from "../../src/collapse/forks.ts";
import type { Seen, WholeGame } from "./driver.ts";
import type { Spot } from "./probe.ts";
import { type Player, type RideId, savedAtHall, savedBefore } from "./story.ts";

/** Metres from which somebody goes for it. From farther away it is small. */
const PRESSED_FROM = 10;

/** How somebody gets to an ending. */
export interface WayToEnding {
  /** What the browser remembers of them. */
  save: object;
  /** From the first screen until its card is there. */
  bringDown(game: WholeGame, player: Player): Promise<Seen>;
}

/** What brings each ride down. */
const ON_THE_WAY = {
  cats: { thing: "bigger" },
  yams: { thing: "free-yams" },
  twins: { thing: "same-hamster" },
  doorman: { thing: "not-today" },
  robot: { thing: "own-key", to: "robot-hook" },
  snooze: { thing: "five-more-minutes" },
} as const satisfies Partial<Record<CardId, { thing: string; to?: string }>>;

function onTheWay(card: keyof typeof ON_THE_WAY): WayToEnding {
  const { thing, to }: { thing: string; to?: string } = ON_THE_WAY[card];
  const { ride, hall } = FORKS[card];
  return {
    save: savedAtHall(ride, hall),
    async bringDown(game, player) {
      await player.start();
      let triedAt = -Infinity;
      let hasSeenIt = false;
      return player.until(`the card "${card}", by using "${thing}" twice`, ({ place }) => place === "card", {
        seconds: 150,
        meanwhile: async (seen) => {
          // In an upright window it is soon out of the picture, and the head goes after it.
          const tempting = seen.things.find(({ id, isInPicture }) => id === thing && (isInPicture || hasSeenIt));
          hasSeenIt ||= tempting !== undefined;
          // Whoever has done it once hears the warning first, and stays for the second time.
          const isWaiting = triedAt > -Infinity && seen.wagon?.speed === 0;
          if (!tempting || tempting.metres > PRESSED_FROM) return isWaiting ? undefined : player.goOn(seen);
          if (seen.second - triedAt < 0.8 || (to && !tempting.goesTo.some(({ id }) => id === to))) return;
          if (game.hand === "mouse" && seen.pointedAt !== thing) return game.move(tempting);
          await player.use(tempting, to);
          triedAt = (await game.state()).second;
        },
      });
    },
  };
}

const tin: WayToEnding = {
  save: savedBefore("dao"),
  async bringDown(game, player) {
    await player.start();
    await player.until("the room with the tin in it", ({ place, things }) => place === "room" && things.some(({ id }) => id === "biscuits"));
    await player.look(3);
    await game.drag("biscuits");
    await player.look(8);
    await game.drag("biscuits");
    return player.until("the card of the tin", ({ place }) => place === "card");
  },
};

const rubber: WayToEnding = {
  save: savedBefore("kitties"),
  async bringDown(game, player) {
    await player.start();
    await player.until("the room with the rubber in it", ({ place, things }) => place === "room" && things.some(({ id }) => id === "rubber"));
    await player.look(3);
    /** To and fro over the notebook, wherever that is as the head turns, until somebody says something or it all goes. */
    const rub = async () => {
      await game.takeHold("rubber");
      game.log("rubs in the notebook");
      const { said } = await game.state();
      const over = async (away: Spot) => {
        const rubber = (await game.state()).things.find(({ id }) => id === "rubber");
        const page = rubber?.goesTo[0];
        if (page) await game.move({ x: page.x + away.x, y: page.y + away.y }, true);
        await game.step(0.1);
      };
      for (let i = 0; i < 80; i++) {
        const now = await game.state();
        if (now.place !== "room" || now.said.length > said.length) break;
        await over({ x: Math.sin(i * 1.1) * game.size.width * 0.05, y: Math.cos(i * 0.7) * game.size.height * 0.012 });
      }
      // Whatever is let go in the middle of a stroke flies across the room.
      for (let i = 0; i < 8; i++) await over({ x: 0, y: 0 });
      await game.up();
      const after = await player.look(1);
      if (after.place === "room" && !after.isFalling && after.said.length === said.length) await game.found("Somebody rubs to and fro on the open notebook for eight seconds, and nothing is rubbed out.");
    };
    await rub();
    await player.look(8);
    await rub();
    return player.until("the card of the rubber", ({ place }) => place === "card");
  },
};

/** In the dark, by what is lit, up to the television that asks for the twelve words. */
export const DARK = savedBefore("locks", { answered: savedAnswers("locks") });
function savedAnswers(ride: RideId): string[] {
  return (savedBefore(ride) as { completed: string[] }).completed;
}
const words: WayToEnding = {
  save: DARK,
  async bringDown(game, player) {
    await player.start();
    // The telephone can be put down as soon as it asks, so nobody does what is lit any more once the list has burnt.
    await player.until("the list burnt", ({ said }) => said.some(({ text }) => /my only copy/.test(text)), { seconds: 400, meanwhile: player.doWhatIsLitNow });
    await player.until("the television that asks for the words", ({ said }) => said.some(({ text }) => /twelve words/.test(text)), { seconds: 60 });
    await player.until("somebody who has said what there is to choose", ({ saying }) => saying === null, { seconds: 60 });
    await game.press("terminal");
    await player.pressDrawn("Type them in");
    return player.until("the card of the words", ({ place }) => place === "card", { seconds: 90 });
  },
};

const stayedUp: WayToEnding = {
  save: savedBefore("morning"),
  async bringDown(_, player) {
    await player.start();
    await player.leaveRoom();
    const end = await player.rideToTheEnd();
    return end.place === "card" ? end : player.until("the good card", ({ place }) => place === "card", { seconds: 60 });
  },
};

/** All ten. */
export const ENDINGS: Readonly<Record<CardId, WayToEnding>> = {
  cats: onTheWay("cats"), yams: onTheWay("yams"), twins: onTheWay("twins"), doorman: onTheWay("doorman"), robot: onTheWay("robot"), snooze: onTheWay("snooze"),
  tin, rubber, words, "stayed-up": stayedUp,
};
