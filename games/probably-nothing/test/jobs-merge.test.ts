import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { isNewEngineOn, jobs } from "../src/play/jobs/merge.ts";
import { MagnetTrain } from "../src/play/machines.ts";
import { paperOnly } from "./paper-only.ts";

const DT = 1 / 30;
beforeEach(paperOnly);
afterEach(() => vi.unstubAllGlobals());

test("magnets push the engine away from the wrong end for ever, and click at the other", async () => {
  const sounds = new Proxy({}, { get: () => () => {} }) as Parameters<typeof MagnetTrain.load>[0];
  const made = await MagnetTrain.load(sounds);
  made.open();
  const wait = (seconds: number) => {
    for (let i = 0; i < seconds / DT; i++) made.update(DT);
  };
  const [engine] = made.grips;
  if (engine?.verb !== "carry") throw new Error("Nobody can carry it");
  const home = engine.object.position.x;
  const seen = ["front", "front", "behind"].map((id) => {
    const to = made.sockets.find((socket) => socket.id === id)!;
    engine.object.position.copy(to.at);
    engine.onDrop(to, new THREE.Vector3());
    wait(2);
    return { id, isBackHome: Math.abs(engine.object.position.x - home) < 0.01, canTry: engine.enabled, isOn: made.since !== null };
  });
  wait(4);
  expect({ seen, isOver: made.isOver }).toEqual({
    seen: [
      { id: "front", isBackHome: true, canTry: true, isOn: false },
      { id: "front", isBackHome: true, canTry: true, isOn: false },
      { id: "behind", isBackHome: false, canTry: false, isOn: true },
    ],
    isOver: true,
  });
}, 30_000);

test("the machines of the hall stop once the new engine is on, and not when somebody has left", () => {
  const job = jobs[0]!();
  expect([null, ...job.steps.map((step) => ({ job, step }))].map((current) => isNewEngineOn({ current } as Parameters<typeof isNewEngineOn>[0]))).toEqual([false, false, true]);
});
