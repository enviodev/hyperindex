import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { DuckShop } from "../src/play/machines/duck-shop.ts";
import type { MachineSounds } from "../src/play/machines/machine.ts";
import { paperOnly } from "./paper-only.ts";

vi.mock("../src/world/assets.ts", async (original) => ({ ...(await original<object>()), place: async () => new THREE.Group() }));

const DT = 1 / 30;
const silent = new Proxy({}, { get: () => () => {} }) as MachineSounds;
beforeEach(paperOnly);
afterEach(() => vi.unstubAllGlobals());

const run = (shop: DuckShop, seconds: number) => {
  for (let time = 0; time < seconds; time += DT) shop.update(DT);
};
/** Puts the ticket on the counter, if anybody lets you. */
const handIn = (shop: DuckShop) => {
  const [grip] = shop.grips;
  if (!grip?.enabled || grip.verb !== "carry") return;
  const [counter] = shop.sockets;
  grip.object.position.copy(counter!.at);
  grip.onDrop(counter!, new THREE.Vector3());
};

test("the ticket goes in once, and comes back to where a duck ought to be", async () => {
  const shop = await DuckShop.load(silent);
  const [grip] = shop.grips;
  const start = grip!.object.position.clone();
  handIn(shop);
  const tooEarly = shop.isGiven;
  shop.open();
  handIn(shop);
  run(shop, 2);
  const wasTaken = grip!.object.position.z < -0.3;
  run(shop, 4.9);
  shop.open();
  expect({ tooEarly, wasTaken, isOver: shop.isOver, mayTryAgain: grip!.enabled, isBack: grip!.object.position.distanceTo(start) < 1e-6 }).toEqual({ tooEarly: false, wasTaken: true, isOver: true, mayTryAgain: false, isBack: true });
});

test("left alone, it stands as if he had been", async () => {
  const [asked, left] = [await DuckShop.load(silent), await DuckShop.load(silent)];
  asked.open();
  handIn(asked);
  run(asked, 12);
  left.finish();
  run(left, 6);
  const pose = (shop: DuckShop) => {
    const { position, visible } = shop.grips[0]!.object;
    return { ticket: position.toArray().map((metres) => metres.toFixed(6)), visible, isOver: shop.isOver, isGiven: shop.isGiven, isEnabled: shop.grips[0]!.enabled };
  };
  expect(pose(left)).toEqual(pose(asked));
});
