import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { beforeAll, expect, test } from "vitest";
import { RIDES } from "../../src/together/rides.ts";
import { openWorld, SCREENS } from "../model/world.ts";
import { asText, drifted, entered, type Ledger, MOST_DRIFT, moved } from "./ledger.ts";
import { type LookOfARide, lookOfARide, lookOfPaints } from "./look-of-rides.ts";

// What light makes of walls, floors, scenes, ducks and gold is worked out from the shaders themselves and compared with what was approved. Whoever
// means a change writes it down: `UPDATE_LEDGER=1 pnpm vitest run test/light/look-ledger.test.ts`, and BECAUSE="…" for the air at the
// end of the tunnel, the sun and gold, which may each change once. The diff says what has moved.

const FILE = new URL("./look-ledger.json", import.meta.url);
let now: Pick<Ledger, "rides" | "paints">;
let written: Ledger;
beforeAll(async () => {
  // With less motion there are no clouds and nothing flickers.
  const size = { ...SCREENS.computer, isStill: true }, world = await openWorld({ size });
  const rides: Record<string, LookOfARide> = {};
  for (const id of RIDES) {
    world.startAgain({ size });
    const ride = await world.ride(id);
    rides[id] = lookOfARide(ride, id);
    ride.dispose();
  }
  now = { rides, paints: await lookOfPaints() };
  if (process.env["UPDATE_LEDGER"]) writeFileSync(FILE, asText(entered(existsSync(FILE) ? (JSON.parse(readFileSync(FILE, "utf8")) as Ledger) : null, now, process.env["BECAUSE"])));
  written = JSON.parse(readFileSync(FILE, "utf8")) as Ledger;
}, 60_000);

test("light falls as it was approved", () => {
  expect(moved(written, now).map(({ says }) => says)).toEqual([]);
});
test("all changes together leave walls and floors what they were at first", () => {
  expect(drifted(written)).toEqual([]);
});

const brighter = (ledger: Ledger, by: number): Ledger => {
  const other = structuredClone(ledger);
  const { wall } = other.rides["defi"]!.first;
  wall["4 m"] = wall["4 m"].map((part) => part + by) as unknown as typeof wall["4 m"];
  return other;
};
test("a wall that is a little brighter is told of, and a rounding isn't", () => {
  const says = (by: number) => moved(written, brighter(written, by)).map(({ line }) => line);
  expect([says(0.0005), says(0.01)]).toEqual([[], ["defi, first, wall, 4 m"]]);
});
test("small steps can't add up to more than anybody approved", () => {
  // Each of them alone is less than the most.
  const step = 0.02;
  const once = entered(written, brighter(written, step));
  expect(() => entered(once, brighter(once, step))).toThrow(`and ${MOST_DRIFT} is the most`);
});
test("the air, the sun and gold change once, each with a reason", () => {
  const golden = (red: number) => {
    const other = structuredClone(written);
    other.changed = [];
    other.paints["gold, coin"]!.low = [red, 0.6, 0.2];
    return other;
  };
  const before = golden(0.6), once = entered(before, golden(0.7), "gold is gold");
  expect({ changed: once.changed, twice: () => entered(once, golden(0.8), "again"), silent: () => entered(before, golden(0.7)) }).toEqual({ changed: [{ what: "gold", because: "gold is gold" }], twice: expect.toSatisfy(throwsWith("was changed already")), silent: expect.toSatisfy(throwsWith("Say why")) });
});
const throwsWith = (words: string) => (act: () => unknown): boolean => {
  try {
    act();
  } catch (error) {
    return String(error).includes(words);
  }
  return false;
};
