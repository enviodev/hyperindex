import { expect, test } from "vitest";
import { Journey, mothersThings, optionsAt, type StopId } from "../src/envelope/journey.ts";

/** Takes the envelope through every stop, and does what is said at each. */
function travel(choices: Record<StopId, string>, { yamOutAt }: { yamOutAt?: number } = {}) {
  const journey = new Journey({ yamBreaksAt: 0.8 });
  for (const stop of ["cats", "machines", "shop", "loan"] as const) {
    const option = optionsAt(stop, journey).find(({ id }) => id === choices[stop]);
    if (!option) throw new Error(`At ${stop} nobody offers "${choices[stop]}", only ${optionsAt(stop, journey).map(({ id }) => id)}.`);
    journey.choose(option);
    if (stop !== "machines") continue;
    for (const share of [0.2, 0.4, 0.6, 0.8, 1]) {
      if (yamOutAt !== undefined && share >= yamOutAt) journey.takeOutOfYam();
      journey.rideWithYam(share);
    }
  }
  journey.arrive();
  return { brought: journey.inEnvelope, owedByShop: journey.atShop, things: mothersThings(journey), kitten: journey.hasKitten };
}

test("what her mother gets comes from what was chosen on the way, and kindness and care are worth more than either alone", () => {
  expect({
    careful: travel({ cats: "wait", machines: "keep", shop: "keep", loan: "sorry" }),
    carefulAndKind: travel({ cats: "wait", machines: "keep", shop: "keep", loan: "lend" }),
    luckyWithTheYam: travel({ cats: "fast", machines: "yam", shop: "keep", loan: "lend" }, { yamOutAt: 0.6 }),
    greedyWithTheYam: travel({ cats: "fast", machines: "yam", shop: "keep", loan: "let-him" }),
    fetchedInTime: travel({ cats: "fast", machines: "shop", shop: "fetch", loan: "sorry" }),
    trustedTheShop: travel({ cats: "kitten", machines: "shop", shop: "leave", loan: "take" }),
    trustedTheHelpline: travel({ cats: "fast", machines: "keep", shop: "helpline", loan: "sorry" }),
  }).toEqual({
    careful: { brought: 89, owedByShop: 0, things: ["soup", "stove", "roof"], kitten: false },
    carefulAndKind: { brought: 94, owedByShop: 0, things: ["soup", "stove", "roof", "visit"], kitten: false },
    luckyWithTheYam: { brought: 104, owedByShop: 0, things: ["soup", "stove", "roof", "visit"], kitten: false },
    greedyWithTheYam: { brought: 1, owedByShop: 0, things: [], kitten: false },
    fetchedInTime: { brought: 75, owedByShop: 0, things: ["soup", "stove", "roof"], kitten: false },
    trustedTheShop: { brought: 5, owedByShop: 80, things: [], kitten: true },
    trustedTheHelpline: { brought: 35, owedByShop: 0, things: ["soup"], kitten: false },
  });
});

test("every step is written down, and they add up to what is in the envelope", () => {
  const journey = new Journey({ yamBreaksAt: 1 });
  for (const [stop, id] of [["cats", "fast"], ["machines", "shop"], ["shop", "fetch"], ["loan", "lend"]] as const) journey.choose(optionsAt(stop, journey).find((option) => option.id === id)!);
  journey.arrive();
  expect({ steps: journey.steps, sum: journey.steps.reduce((sum, { change }) => sum + change, 0) }).toEqual({
    steps: [
      { what: "from Ines", change: 100 },
      { what: "to go first", change: -30 },
      { what: "into the shop", change: -70 },
      { what: "out of the shop", change: 75 },
      { what: "lent to a duck", change: -20 },
      { what: "paid back", change: 25 },
    ],
    sum: journey.inEnvelope,
  });
});
