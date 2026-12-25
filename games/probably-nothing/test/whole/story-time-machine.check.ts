import { expect } from "vitest";
import { CHAPTERS } from "../../shared/chapters.ts";
import { STORY } from "../../src/story/script.ts";
import { check } from "./check.ts";
import type { Seen } from "./driver.ts";
import { Player, savedAtHall } from "./story.ts";

const SCENE_LINES = new Set(CHAPTERS.flatMap(({ id }) => STORY[id]?.ride ?? []).filter(({ about }) => about === "scene").map(({ lines }) => lines[0]![1]));
const saidOfScenes = ({ said }: Seen): string[] => said.map(({ text }) => text).filter((text) => [...SCENE_LINES].some((line) => line.startsWith(text)));

/** Over the first halls, on which somebody pays with 10,000 coins, plays with a computer and reads the first line. */
for (const looks of [true, false]) {
  check(`the screen has the year of the arch, and scenes are spoken of ${looks ? "to whoever looks at them" : "to nobody who looks away"}`, async (game) => {
    const player = new Player(game);
    await player.start();
    const wrongYears = new Set<string>();
    const spokenUnseen = new Set<string>();
    const isThere = (seen: Seen): boolean => (seen.hall ?? 0) >= 6;
    await player.until("the seventh hall", isThere, {
      seconds: 150,
      meanwhile: async ({ wagon, saying, hall }) => {
        if (!wagon) return;
        const { year, scene, isSpokenOfInPicture } = wagon;
        if (!year.isRunning && year.onScreen !== year.ofHall) wrongYears.add(`hall ${hall}: ${year.onScreen} on the screen, ${year.ofHall} on the arch`);
        if (isSpokenOfInPicture === false && saying) spokenUnseen.add(saying.text);
        await game.move(looks && scene?.isInPicture ? scene : { x: 4, y: 4 });
      },
    });
    const seen = await player.look();
    await game.picture("the seventh hall");
    expect({ wrongYears: [...wrongYears], spokenUnseen: [...spokenUnseen], isTold: saidOfScenes(seen).length > 0 }).toEqual({ wrongYears: [], spokenUnseen: [], isTold: looks });
  }, { save: savedAtHall("genesis", 2), drawOneOf: 60 });
}
