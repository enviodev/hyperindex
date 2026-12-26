import { expect } from "vitest";
import { CHAPTERS } from "../../shared/chapters.ts";
import { STORY } from "../../src/story/script.ts";
import { check } from "./check.ts";
import type { Seen } from "./driver.ts";
import { Player, savedAtHall } from "./story.ts";

const SCENE_LINES = new Set(CHAPTERS.flatMap(({ id }) => STORY[id]?.ride ?? []).filter(({ about }) => about === "scene").map(({ lines }) => lines[0]![1]));
const saidOfScenes = ({ said }: Seen): string[] => said.map(({ text }) => text).filter((text) => [...SCENE_LINES].some((line) => line.startsWith(text)));

/** Over the first halls, on which somebody pays with 10,000 coins, plays with a computer and reads the first line. */
check("the screen has the year of the arch, and what is spoken of is in the picture", async (game) => {
  const player = new Player(game);
  await player.start();
  const wrongYears = new Set<string>();
  const spokenUnseen: string[] = [];
  let lastSaid: string | null = null;
  const seen = await player.until("the seventh hall", ({ hall }) => (hall ?? 0) >= 6, {
    seconds: 240,
    meanwhile: async (seen) => {
      const { wagon, saying, hall } = seen;
      if (!wagon) return;
      const { year, wasInPictureWhenSpokenOf } = wagon;
      if (!year.isRunning && year.onScreen !== year.ofHall) wrongYears.add(`hall ${hall}: ${year.onScreen} on the screen, ${year.ofHall} on the arch`);
      if (saying && saying.text !== lastSaid && wasInPictureWhenSpokenOf === false) spokenUnseen.push(saying.text);
      lastSaid = saying?.text ?? null;
      await player.goOn(seen);
    },
  });
  await game.picture("the seventh hall");
  expect({ wrongYears: [...wrongYears], spokenUnseen, isTold: saidOfScenes(seen).length > 0 }).toEqual({ wrongYears: [], spokenUnseen: [], isTold: true });
}, { save: savedAtHall("genesis", 2), drawOneOf: 60 });
