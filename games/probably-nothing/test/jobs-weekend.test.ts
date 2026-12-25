import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { MachineSounds } from "../src/play/machines/machine.ts";
import { WeekendBank } from "../src/play/machines/weekend-bank.ts";
import { paperOnly } from "./paper-only.ts";

const DT = 1 / 30;
const silent = new Proxy({}, { get: () => () => {} }) as MachineSounds;
beforeEach(paperOnly);
afterEach(() => vi.unstubAllGlobals());

const run = (bank: WeekendBank, seconds: number) => {
  for (let time = 0; time < seconds; time += DT) bank.update(DT);
};
/** Pulls the cord all the way, if there is anything to pull. */
const pull = (bank: WeekendBank) => {
  const [cord] = bank.grips;
  if (!cord?.enabled || cord.verb !== "pull") return;
  cord.onMove?.(1);
  cord.onDone();
};

test("the blind comes down again on Saturday and on Sunday, and on Monday it stays up", async () => {
  const bank = await WeekendBank.load(silent);
  bank.open();
  run(bank, 0.1);
  const pulls: { days: number; whileItIsUp: number; mayPullAgain: boolean }[] = [];
  for (let day = 0; day < 3; day++) {
    pull(bank);
    run(bank, 0.5);
    pull(bank);
    const whileItIsUp = bank.daysSeen;
    run(bank, 5);
    pulls.push({ days: day + 1, whileItIsUp, mayPullAgain: bank.grips[0]!.enabled });
  }
  expect({ pulls, isOver: bank.isOver }).toEqual({
    pulls: [
      { days: 1, whileItIsUp: 1, mayPullAgain: true },
      { days: 2, whileItIsUp: 2, mayPullAgain: true },
      { days: 3, whileItIsUp: 3, mayPullAgain: false },
    ],
    isOver: true,
  });
});

test("whoever goes on without it, even while the blind is coming down, leaves it open", async () => {
  const bank = await WeekendBank.load(silent);
  bank.open();
  run(bank, 0.1);
  pull(bank);
  run(bank, 2.3);
  bank.finish();
  run(bank, 3);
  expect({ days: bank.daysSeen, isOver: bank.isOver, mayPull: bank.grips[0]!.enabled }).toEqual({ days: 3, isOver: true, mayPull: false });
});
