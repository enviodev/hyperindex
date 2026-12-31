import { readdirSync, readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { blow, stringLift } from "../../src/life/air.ts";
import { stirAt } from "../../src/world/dust.ts";
import { airAt, CRUISE } from "../../src/world/pace.ts";

const ROOT = new URL("../../", import.meta.url).pathname;
const code = ["src", "test"].flatMap((folder) => readdirSync(ROOT + folder, { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".ts")).map((name) => `${folder}/${name}`));
/** The speed that some of the code once took for the usual one. */
const OLD_PACE = /\b(speed|pace|CRUISE)\b[^\n;,]*[=:]\s*6\.4\b/i;

test("there is one pace in the whole code", () => {
  const found = code.filter((name) => name !== "test/light/pace.test.ts").map((name) => ({ name, text: readFileSync(ROOT + name, "utf8") }));
  expect({ isAt: found.filter(({ text }) => /\bconst CRUISE\b/.test(text)).map(({ name }) => name), stillOld: found.filter(({ text }) => OLD_PACE.test(text)).map(({ name }) => name) }).toEqual({ isAt: ["src/world/pace.ts"], stillOld: [] });
});

test("the air is felt at walking pace, does not storm at any speed, and rises all the way", () => {
  const stirs = Array.from({ length: 121 }, (_, tenth) => stirAt(tenth / 10));
  expect({ still: airAt(0), isFelt: stirAt(CRUISE) >= 0.9 && stirAt(CRUISE) <= 1.1, isNoStorm: Math.max(...stirs) <= 1.4, isRising: stirs.every((stir, i) => i === 0 || stir > stirs[i - 1]!) }).toEqual({ still: 0, isFelt: true, isNoStorm: true, isRising: true });
});

test("no string of lights is ever lifted into the view, however fast the wagon goes", () => {
  /** What the strings were lifted by at the most when all of this was approved. */
  const APPROVED = 0.03;
  const lifts = [0, 1, CRUISE, 10].map((speed) => {
    let most = 0;
    for (let seconds = 0; seconds < 3; seconds += 0.05) {
      blow(0, speed, 0.05);
      for (let ahead = 0; ahead < 12; ahead += 0.1) most = Math.max(most, stringLift(-ahead));
    }
    return most;
  });
  blow(0, 0, 0);
  expect({ still: lifts[0], isRising: lifts.every((lift, i) => i === 0 || lift > lifts[i - 1]!), isLow: Math.max(...lifts) <= APPROVED }).toEqual({ still: 0, isRising: true, isLow: true });
});
