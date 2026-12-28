import { expect } from "vitest";
import type { OptionId, StopId } from "../../src/envelope/journey.ts";
import { Journey, optionsAt } from "../../src/envelope/journey.ts";
import { check } from "./check.ts";
import type { Seen } from "./driver.ts";
import { Player } from "./story.ts";

interface Route {
  /** Which booth the envelope goes into, from the left, at each stop. */
  booths: Record<StopId, number>;
  /** Presses the pot this many halls after the yam has gone in. */
  takesOutAfter?: number;
  ends: string;
  isIn: string[];
}
const boothOf = (stop: StopId, id: OptionId, journey = new Journey()) => optionsAt(stop, journey).findIndex((option) => option.id === id);
const withMoneyInShop = Object.assign(new Journey(), { atShop: 80 });
const empty = Object.assign(new Journey(), { inEnvelope: 0 });
const ROUTES: Record<string, Route> = {
  "careful and kind": { booths: { cats: boothOf("cats", "wait"), machines: boothOf("machines", "keep"), shop: boothOf("shop", "keep"), loan: boothOf("loan", "lend") }, ends: "The stove is warm, and the roof is dry. And Ines can come home!", isIn: ["Her mother couldn't wait. She borrowed ten dollars from the neighbour."] },
  "greedy, and out in time": { booths: { cats: boothOf("cats", "fast"), machines: boothOf("machines", "yam"), shop: boothOf("shop", "coupons"), loan: boothOf("loan", "sorry") }, takesOutAfter: 0.5, ends: "", isIn: ["Out it comes! That was brave. It was also luck."] },
  "trusting": { booths: { cats: boothOf("cats", "kitten"), machines: boothOf("machines", "shop"), shop: boothOf("shop", "leave", withMoneyInShop), loan: boothOf("loan", "let-him", empty) }, ends: "It's empty. She keeps it anyway, for Ines wrote on it.", isIn: ["Our envelope is still in there. All we have is the slip."] },
};
const stopOf = ({ wagon }: Seen) => wagon?.quest?.replace("envelope-", "") as StopId | undefined;

for (const [name, { booths, takesOutAfter, ends, isIn }] of Object.entries(ROUTES)) {
  check(`the envelope goes to Ines's mother, ${name}`, async (game) => {
    const player = new Player(game);
    await player.start();
    const asked = new Set<StopId>();
    const isDone = new Set<StopId>();
    let putInAt: number | null = null;
    const end = await player.until("the notebook at the end", ({ things }) => things.some(({ id }) => id === "envelope-again"), {
      seconds: 900,
      meanwhile: async (seen) => {
        const stop = stopOf(seen);
        if (seen.wagon?.step === "choose" && stop && !isDone.has(stop)) {
          const envelope = seen.things.find(({ id }) => id === "the-envelope");
          if (!envelope?.isLit) return;
          if (!asked.has(stop)) {
            asked.add(stop);
            await player.look(1.5);
            await game.picture(`${stop}, before anybody has asked`);
            await game.press(`ask-${booths[stop]}`);
            await player.look(1.5);
            await game.picture(`${stop}, asked`);
            return;
          }
          isDone.add(stop);
          await game.drag("the-envelope", `booth-${booths[stop]}`);
          await player.look(1.5);
          putInAt = stop === "machines" ? seen.wagon.toGo : putInAt;
          return;
        }
        const pot = seen.things.find(({ id }) => id === "yam-pot");
        if (takesOutAfter && putInAt && pot && seen.wagon && putInAt - seen.wagon.toGo > takesOutAfter * 13) {
          putInAt = null;
          await game.picture("the pot");
          await game.press("yam-pot");
          return;
        }
        await player.goAlong(seen);
      },
    });
    await player.look(2);
    await game.picture("the end");
    const said = end.said.map(({ text }) => text).join(" ");
    game.log(`From the first ride to the notebook: ${end.second} s`);
    expect({ chose: [...isDone], misses: [...isIn, ...(ends ? [ends] : [])].filter((text) => !said.includes(text)) }).toEqual({ chose: ["cats", "machines", "shop", "loan"], misses: [] });
    await game.press(name === "trusting" ? "envelope-whole" : "envelope-again");
    const after = await player.until("whatever comes after it", ({ place, ride }) => place === "room" || (place === "ride" && ride === "kitties"), { seconds: 60 });
    expect({ place: after.place, isStillItsPage: await game.page.evaluate(() => location.search.includes("envelope")), completed: after.saved.completed }).toEqual({ place: name === "trusting" ? "room" : "ride", isStillItsPage: name !== "trusting", completed: [] });
  }, { address: "?envelope", drawOneOf: 60 });
}

check("the envelope is in the settings of the first screen, too", async (game) => {
  const player = new Player(game);
  await game.step(1);
  await game.pressButton("Settings");
  await game.step(0.5);
  await game.picture("the settings");
  await game.pressButton("The envelope");
  const { ride } = await player.until("the first of its rides", ({ place }) => place === "ride", { seconds: 60 });
  await player.until("Ines", ({ things }) => things.some(({ id }) => id === "ines-envelope"), { meanwhile: player.goOn });
  expect(ride).toBe("kitties");
}, { drawOneOf: 60 });
