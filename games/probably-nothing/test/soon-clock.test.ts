import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { MachineSounds } from "../src/play/machines/machine.ts";
import { SoonClock } from "../src/play/machines/soon-clock.ts";
import { paperOnly } from "./paper-only.ts";

beforeEach(paperOnly);
afterEach(() => vi.unstubAllGlobals());

test("the clock that is only for an engine can be put off for ever, and the one for the locks once", async () => {
  const silent = new Proxy({}, { get: () => () => {} }) as MachineSounds;
  const putOff = async (most: number) => {
    const clock = await SoonClock.load(silent, false, { what: "", most });
    clock.isOpen = true;
    for (let time = 0; time < 60; time += 1 / 30) {
      clock.update(1 / 30);
      const [grip] = clock.grips;
      if (grip!.enabled && grip!.verb === "press") grip!.onPress();
    }
    return { goes: clock.goes, isFalling: clock.since !== null };
  };
  expect([await putOff(Infinity), await putOff(2)]).toEqual([{ goes: 11, isFalling: false }, { goes: 2, isFalling: true }]);
});
