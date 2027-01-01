// What the checks of whole rides may take together is counted in what they make a processor do, so that it is the same beside somebody else's work.
import { expect, test } from "vitest";
import { MOST, secondsUsed, tooSlow } from "./model/not-too-slow.ts";

test("too many checks are found, with the dearest first, and a fifth less than the most is let through", () => {
  const says = (share: number) => tooSlow({ "cheap.check.ts": MOST * share * 0.2, "dear.check.ts": MOST * share * 0.8 })?.match(/The dearest are (\S+)/)?.[1] ?? null;
  expect({ twice: says(2), aFifthOver: says(1.2), aFifthUnder: says(0.8) }).toEqual({ twice: "dear.check.ts", aFifthOver: "dear.check.ts", aFifthUnder: null });
});
test("whoever works is counted, and whoever waits for the machine isn't", async () => {
  const during = async (does: () => unknown) => {
    const before = secondsUsed();
    await does();
    return secondsUsed() - before;
  };
  const waits = await during(() => new Promise((resolve) => setTimeout(resolve, 400)));
  const works = await during(() => {
    for (const until = secondsUsed() + 0.4; secondsUsed() < until; );
  });
  expect({ waits: waits < 0.2, works: works >= 0.4 }).toEqual({ waits: true, works: true });
});
