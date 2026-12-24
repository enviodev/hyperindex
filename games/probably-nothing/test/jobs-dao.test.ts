import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { MarbleMachine } from "../src/play/machines.ts";
import { paperOnly } from "./paper-only.ts";

const DT = 1 / 30;
beforeEach(paperOnly);
afterEach(() => vi.unstubAllGlobals());

async function machine() {
  const heard: string[] = [];
  const sounds = new Proxy({}, { get: (_, name) => () => heard.push(String(name)) }) as Parameters<typeof MarbleMachine.load>[0];
  const made = await MarbleMachine.load(sounds);
  const bell = made.grips[0]!;
  const ring = () => bell.enabled && bell.verb === "press" && bell.onPress();
  const wait = (seconds: number) => {
    for (let i = 0; i < seconds / DT; i++) made.update(DT);
  };
  /** Marbles that can be seen, and what it says it has paid. */
  const books = () => ({ out: made.out, paid: made.paid });
  return { made, bell, ring, wait, books };
}

test("three rings, however fast, give three marbles before one is written down", async () => {
  const played = async (apart: number) => {
    const { made, ring, wait, books } = await machine();
    made.open();
    const seen = [];
    for (let i = 0; i < 3; i++) {
      ring();
      wait(apart);
      seen.push(books());
    }
    wait(1.6);
    seen.push(books());
    wait(6);
    return { seen, end: books(), isOver: made.isOver };
  };
  const end = { end: { out: 3, paid: 1 }, isOver: true };
  expect({ slow: await played(1.5), fast: await played(0) }).toEqual({
    slow: { seen: [{ out: 1, paid: 0 }, { out: 2, paid: 0 }, { out: 3, paid: 0 }, { out: 3, paid: 0 }], ...end },
    fast: { seen: [{ out: 0, paid: 0 }, { out: 0, paid: 0 }, { out: 0, paid: 0 }, { out: 3, paid: 0 }], ...end },
  });
});

test("the bell can only be rung while the wagon stands there, and three times", async () => {
  const { made, bell, ring, wait } = await machine();
  const could = [bell.enabled];
  made.open();
  for (let i = 0; i < 4; i++) {
    could.push(bell.enabled);
    ring();
    wait(0.5);
  }
  made.open();
  expect({ could, rung: made.rung }).toEqual({ could: [false, true, true, true, false], rung: 3 });
});

test("somebody who goes on without it leaves it as it would have ended, in the middle of a marble too", async () => {
  const { made, bell, ring, wait, books } = await machine();
  made.open();
  ring();
  wait(0.2);
  made.finish();
  expect({ ...books(), rung: made.rung, canRing: bell.enabled, isOver: made.isOver }).toEqual({ out: 3, paid: 1, rung: 3, canRing: false, isOver: true });
});
