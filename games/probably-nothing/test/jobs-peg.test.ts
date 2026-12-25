import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { KnobPuzzle } from "../src/play/machines.ts";
import { paperOnly } from "./paper-only.ts";

beforeEach(paperOnly);
afterEach(() => vi.unstubAllGlobals());

test("the coin comes off and fits back on, as often as somebody likes, and it has been looked under once", async () => {
  const sounds = new Proxy({}, { get: () => () => {} }) as Parameters<typeof KnobPuzzle.load>[0];
  const made = await KnobPuzzle.load(sounds);
  made.open();
  const [coin] = made.grips;
  const now = (where: string) => ({ where, isLifted: made.isLifted, goesTo: made.sockets.filter((socket) => socket.accepts(coin!)).map(({ id }) => id) });
  const seen = [now("at first")];
  for (const id of ["beside", "place", "beside"]) {
    const to = made.sockets.find((socket) => socket.id === id)!;
    if (coin!.verb !== "carry") throw new Error("Nobody can carry it");
    coin!.object.position.copy(to.at);
    coin!.onDrop(to, new THREE.Vector3());
    made.update(1 / 30);
    seen.push(now(id));
  }
  expect(seen).toEqual([
    { where: "at first", isLifted: false, goesTo: ["beside"] },
    { where: "beside", isLifted: true, goesTo: ["place"] },
    { where: "place", isLifted: true, goesTo: ["beside"] },
    { where: "beside", isLifted: true, goesTo: ["place"] },
  ]);
}, 30_000);
