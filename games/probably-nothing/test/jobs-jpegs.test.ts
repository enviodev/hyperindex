import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { PictureStamp } from "../src/play/machines.ts";
import { paperOnly } from "./paper-only.ts";

const DT = 1 / 30;
beforeEach(paperOnly);
afterEach(() => vi.unstubAllGlobals());

test("any three places will do, each of them once, and the gold label takes no picture", async () => {
  const sounds = new Proxy({}, { get: () => () => {} }) as Parameters<typeof PictureStamp.load>[0];
  const made = await PictureStamp.load(sounds);
  made.open();
  const wait = (seconds: number) => {
    for (let i = 0; i < seconds / DT; i++) made.update(DT);
  };
  const [stamp] = made.grips;
  const seen = ["label", "folded", "folded", "tummy", "label", "sheet", "corner"].map((id) => {
    const to = made.sockets.find((socket) => socket.id === id)!;
    const isTaken = stamp!.enabled && to.accepts(stamp!);
    if (isTaken && stamp!.verb === "carry") stamp!.onDrop(to, new THREE.Vector3());
    wait(3.5);
    return [id, isTaken, made.goes];
  });
  wait(4);
  expect({ seen, stamped: made.stamped, isOver: made.isOver }).toEqual({
    seen: [["label", true, 0], ["folded", true, 1], ["folded", false, 1], ["tummy", true, 2], ["label", true, 2], ["sheet", true, 3], ["corner", false, 3]],
    stamped: ["folded", "tummy", "sheet"],
    isOver: true,
  });
}, 30_000);
