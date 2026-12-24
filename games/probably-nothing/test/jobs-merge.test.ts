import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { isPlugOut } from "../src/play/jobs/merge.ts";
import { HamsterEngine } from "../src/play/machines/hamster-engine.ts";
import type { MachineSounds } from "../src/play/machines/machine.ts";
import type { Quests } from "../src/play/quest.ts";

const DT = 1 / 30;
const silent = new Proxy({}, { get: () => () => {} }) as MachineSounds;
/** A canvas on which nothing is seen. */
const pen = new Proxy({}, { get: () => () => ({ width: 1 }), set: () => true });
beforeEach(() => vi.stubGlobal("document", { fonts: { load: () => Promise.resolve() }, createElement: () => ({ getContext: () => pen }) }));
afterEach(() => vi.unstubAllGlobals());
const run = (engine: HamsterEngine, seconds: number) => {
  for (let time = 0; time < seconds; time += DT) engine.update(DT);
};
const pull = (engine: HamsterEngine) => {
  const [plug] = engine.grips;
  if (plug?.enabled && plug.verb === "pull") plug.onDone?.();
};
const parts = (engine: HamsterEngine) => (engine as unknown as { pieces: { hamsters: { isAsleep: boolean }[]; train: { position: { x: number } }[] } }).pieces;
const look = (engine: HamsterEngine) => {
  const [first] = parts(engine).train;
  const before = first!.position.x;
  engine.update(DT);
  return { asleep: parts(engine).hamsters.filter(({ isAsleep }) => isAsleep).length, trainGoes: first!.position.x !== before, isPaid: engine.isPaid, isOver: engine.isOver };
};

test("the hamsters lie down, the deposits go in, and the train never stops", async () => {
  const engine = await HamsterEngine.load(silent, false);
  run(engine, 1);
  pull(engine);
  const tooEarly = look(engine);
  engine.open();
  pull(engine);
  const seen = [0.5, 1.2, 2.6, 1.2].map((seconds) => (run(engine, seconds), look(engine)));
  expect({ tooEarly, seen }).toEqual({
    tooEarly: { asleep: 0, trainGoes: true, isPaid: false, isOver: false },
    seen: [
      { asleep: 0, trainGoes: true, isPaid: false, isOver: false },
      { asleep: 2, trainGoes: true, isPaid: false, isOver: false },
      { asleep: 2, trainGoes: true, isPaid: true, isOver: false },
      { asleep: 2, trainGoes: true, isPaid: true, isOver: true },
    ],
  });
});

test("the hall's machines stop with the plug, and not before", () => {
  const during = (id: string, step: string) => isPlugOut({ current: { job: { id }, step: { id: step } } } as unknown as Pick<Quests, "current">);
  expect([during("merge-plug", "plug"), during("merge-plug", "see"), during("peg-cupboard", "see"), isPlugOut({ current: null } as Pick<Quests, "current">)]).toEqual([false, true, false, false]);
});
