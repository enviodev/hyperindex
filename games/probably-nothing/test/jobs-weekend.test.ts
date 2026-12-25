import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { MachineSounds } from "../src/play/machines/machine.ts";
import { RolyPoly } from "../src/play/machines/roly-poly.ts";
import { paperOnly } from "./paper-only.ts";

const DT = 1 / 30;
const silent = new Proxy({}, { get: () => () => {} }) as MachineSounds;
beforeEach(paperOnly);
afterEach(() => vi.unstubAllGlobals());

const run = (coin: RolyPoly, seconds: number) => {
  for (let time = 0; time < seconds; time += DT) coin.update(DT);
};
/** How far it leans, in degrees. */
const lean = ({ grips: [grip] }: RolyPoly) => Math.round((-grip!.object.parent!.rotation.z * 180) / Math.PI);
const stand = ({ grips: [grip] }: RolyPoly) => {
  if (grip?.enabled && grip.verb === "pull") grip.onDone();
};

test("it leans again, a little less each day, and on Monday it stands up by itself", async () => {
  const coin = await RolyPoly.load(silent, true);
  coin.open();
  run(coin, 0.1);
  const leans = [lean(coin)];
  for (let day = 0; day < 2; day++) {
    stand(coin);
    run(coin, 0.1);
    leans.push(lean(coin));
    run(coin, 2.5);
    leans.push(lean(coin));
  }
  stand(coin);
  run(coin, 4.2);
  expect({ leans, stoodUp: coin.stoodUp, isOver: coin.isOver, ends: lean(coin) }).toEqual({ leans: [64, 0, 45, 0, 24], stoodUp: 2, isOver: true, ends: 0 });
});

test("let go of halfway, it goes back slowly", async () => {
  const coin = await RolyPoly.load(silent, true);
  coin.open();
  run(coin, 0.1);
  const [grip] = coin.grips;
  if (grip?.verb !== "pull") throw new Error("nothing to pull");
  grip.onMove?.(0.5);
  run(coin, 0.1);
  const held = lean(coin);
  grip.onMove?.(0);
  run(coin, 0.1);
  const soon = lean(coin);
  run(coin, 4);
  expect({ held, soonIsBetween: soon > 32 && soon < 50, back: lean(coin) }).toEqual({ held: 32, soonIsBetween: true, back: 64 });
});

test("left alone, it stands on Monday", async () => {
  const coin = await RolyPoly.load(silent);
  run(coin, 1);
  coin.finish();
  run(coin, 1);
  expect({ lean: lean(coin), isOver: coin.isOver, enabled: coin.grips[0]!.enabled }).toEqual({ lean: 0, isOver: true, enabled: false });
});
