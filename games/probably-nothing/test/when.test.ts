// Which year every hall shows, and which of them show a day that is only drawn.
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import type { LevelData } from "../shared/types.ts";
import { OTHER_DAYS, drawOtherDays } from "../src/ride/when.ts";
import { type RideId, RIDES } from "../src/together/lamp-list.ts";
import { HallPlan } from "../src/world/hall-plan.ts";
import { glyphIndex } from "../src/world/prints.ts";
import { LOOKS } from "../src/ride/ride.ts";
import { STYLES } from "../src/world/looks.ts";
import { startsAnotherYear, yearOf } from "../src/world/year.ts";
import { PRETEND_YEAR, YearCounter } from "../src/ride/year-counter.ts";

const levelOf = (ride: RideId): LevelData => {
  const level = JSON.parse(readFileSync(new URL(`../public/data/level-${ride === "morning" ? "head" : ride}.json`, import.meta.url), "utf8")) as LevelData;
  if (ride === "morning") level.blocks = level.blocks.slice(-20);
  drawOtherDays(level, ride);
  return level;
};
const LEVELS = RIDES.map((ride) => [ride, levelOf(ride)] as const);

test("every ride shows its years, and says where one ends", () => {
  const years = LEVELS.map(([ride, { blocks }]) => [ride, blocks.flatMap((block, hall) => (hall === 0 || yearOf(block) !== yearOf(blocks[hall - 1]!) ? [`${hall}: ${yearOf(block)}`] : [])).join(", ")]);
  expect(Object.fromEntries(years)).toEqual({
    genesis: "0: 2010, 5: 2011, 7: 2015",
    dao: "0: 2016",
    kitties: "0: 2017, 38: 2018",
    defi: "0: 2020",
    jpegs: "0: 2021, 7: 2022",
    peg: "0: 2022",
    merge: "0: 2022",
    halt: "0: 2014, 2: 2022, 40: 2025",
    weekend: "0: 2023",
    letters: "0: 2023",
    head: "0: 2026",
    locks: "0: 2026",
    morning: "0: 2019, 10: 2026",
  });
});

test("the entrance that one rolls towards says the same year as the screen, or none where another year begins", () => {
  // The screen has the year of the hall that the wagon is in.
  const signs = LEVELS.flatMap(([ride, { blocks }]) => blocks.slice(1).flatMap((data, i) => {
    const index = i + 1;
    const style = STYLES[LOOKS[ride].style];
    const plan = new HallPlan({ data, index, startsAnotherYear: startsAnotherYear(blocks, index), along: index / blocks.length, open: false, quiet: false, claimed: false, walked: false, sunny: 1, shelved: [], kept: style.keptBays(index), taken: [] }, style);
    style.build(plan);
    const sign = plan.placed.filter(({ part }) => part === "digit").map(({ extra }) => extra[0]);
    const screen = [...String(yearOf(blocks[i]!))].map(glyphIndex);
    return sign.join() === screen.join() ? [] : [`${ride} ${i}: ${sign.length === 0 ? "none" : "another"}`];
  }));
  expect(signs).toEqual(["genesis 4: none", "genesis 6: none", "kitties 37: none", "jpegs 6: none", "halt 1: none", "halt 39: none", "morning 9: none"]);
});

test("time never goes backwards within a ride", () => {
  const backwards = LEVELS.flatMap(([ride, { blocks }]) => blocks.flatMap((block, hall) => (hall > 0 && yearOf(block) < yearOf(blocks[hall - 1]!) ? [`${ride} ${hall}`] : [])));
  expect(backwards).toEqual([]);
});

test("nothing real stands in a hall that is only drawn", () => {
  const real = LEVELS.flatMap(([ride, { blocks }]) => blocks.flatMap(({ drawn, targets, graffiti }, hall) => (drawn && (targets.length > 0 || graffiti) ? [`${ride} ${hall}`] : [])));
  const outside = LEVELS.flatMap(([ride]) => (OTHER_DAYS[ride] ?? []).filter(({ halls: [from, to] }) => from > to).map(() => ride));
  expect([real, outside]).toEqual([[], []]);
});

test("the year on the screen runs to the next one, ticks on the way, lands once, and stands still for whoever wants that", () => {
  const run = (isStill: boolean) => {
    const counter = new YearCounter(PRETEND_YEAR, isStill);
    counter.runTo(2016, 2);
    const years = [counter.year];
    const heard: string[] = [];
    for (let i = 0; i < 90; i++) {
      const sound = counter.update(1 / 30);
      if (sound) heard.push(sound);
      years.push(counter.year);
    }
    return { from: years[0], to: years.at(-1), fallsOnly: years.every((year, i) => i === 0 || year <= years[i - 1]!), ticks: heard.filter((sound) => sound === "tick").length > 5, lands: heard.filter((sound) => sound === "lands").length };
  };
  expect([run(false), run(true)]).toEqual([
    { from: 2140, to: 2016, fallsOnly: true, ticks: true, lands: 1 },
    { from: 2016, to: 2016, fallsOnly: true, ticks: false, lands: 0 },
  ]);
});
