import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { MachineSounds } from "../src/play/machines/machine.ts";
import { PullAlongDuck } from "../src/play/machines/pull-along-duck.ts";
import { paperOnly } from "./paper-only.ts";

const DT = 1 / 30;
const silent = new Proxy({}, { get: () => () => {} }) as MachineSounds;
beforeEach(paperOnly);
afterEach(() => vi.unstubAllGlobals());

const run = (duck: PullAlongDuck, seconds: number) => {
  for (let time = 0; time < seconds; time += DT) duck.update(DT);
};
/** Pulls the string as far as it goes, if anybody lets you. */
const pull = (duck: PullAlongDuck) => {
  const [string] = duck.grips;
  if (!string?.enabled || string.verb !== "pull") return;
  string.onMove?.(1);
  string.object.position.copy(string.path(1));
  string.onDone();
};
const poseOf = (duck: PullAlongDuck) => ({ things: duck.group.children.map(({ position, visible }) => ({ at: position.toArray().map((metres) => metres.toFixed(3)), visible })), isPulled: duck.isPulled, isOver: duck.isOver });

test("nothing comes out before anybody may pull, knocking brings nobody, and the string brings a ticket", async () => {
  const duck = await PullAlongDuck.load(silent);
  pull(duck);
  const tooEarly = duck.isPulled;
  duck.open();
  const shutter = duck.grips[1]!;
  if (shutter.verb === "press") shutter.onPress();
  run(duck, 1);
  const knocked = duck.isPulled;
  pull(duck);
  const pulled = duck.isPulled;
  run(duck, 4);
  expect({ tooEarly, knocked, pulled, isOver: duck.isOver }).toEqual({ tooEarly: false, knocked: false, pulled: true, isOver: true });
});

test("left alone, it stands as if the string had been pulled", async () => {
  const [asked, left] = [await PullAlongDuck.load(silent), await PullAlongDuck.load(silent)];
  asked.open();
  pull(asked);
  run(asked, 14);
  left.finish();
  run(left, 10);
  expect(poseOf(left)).toEqual(poseOf(asked));
});
