import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { isBatteryOn, jobs } from "../src/play/jobs/merge.ts";
import { LampThatStaysOn } from "../src/play/machines.ts";
import { paperOnly } from "./paper-only.ts";

const DT = 1 / 30;
beforeEach(paperOnly);
afterEach(() => vi.unstubAllGlobals());

test("magnets push the battery away from the wrong end for ever, click at the lamp, and the hamsters lie down before their box", async () => {
  const sounds = new Proxy({}, { get: () => () => {} }) as Parameters<typeof LampThatStaysOn.load>[0];
  const made = await LampThatStaysOn.load(sounds);
  made.open();
  const wait = (seconds: number) => {
    for (let i = 0; i < seconds / DT; i++) made.update(DT);
  };
  const [battery] = made.grips;
  if (battery?.verb !== "carry") throw new Error("Nobody can carry it");
  const home = battery.object.position.x;
  const seen = ["box", "box", "lamp"].map((id) => {
    const to = made.sockets.find((socket) => socket.id === id)!;
    battery.object.position.copy(to.at);
    battery.onDrop(to, new THREE.Vector3());
    wait(2);
    return { id, isBackHome: Math.abs(battery.object.position.x - home) < 0.01, canTry: battery.enabled, isOn: made.since !== null };
  });
  wait(4);
  expect({ seen, isOver: made.isOver }).toEqual({
    seen: [
      { id: "box", isBackHome: true, canTry: true, isOn: false },
      { id: "box", isBackHome: true, canTry: true, isOn: false },
      { id: "lamp", isBackHome: false, canTry: false, isOn: true },
    ],
    isOver: true,
  });
}, 30_000);

test("the machines of the hall stop once the battery is on, and not when somebody has left", () => {
  const job = jobs[0]!();
  expect([null, ...job.steps.map((step) => ({ job, step }))].map((current) => isBatteryOn({ current } as Parameters<typeof isBatteryOn>[0]))).toEqual([false, false, true]);
});
