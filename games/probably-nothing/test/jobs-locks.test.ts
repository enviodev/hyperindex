import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { helpersAfter, helpersIn, jobs } from "../src/play/jobs/locks.ts";
import type { Quests } from "../src/play/quest.ts";
import type { Ride } from "../src/ride/ride.ts";
import type { Line } from "../src/story/script.ts";
import { paperOnly } from "./paper-only.ts";

const DT = 1 / 30;
beforeEach(paperOnly);
afterEach(() => vi.unstubAllGlobals());

test("nobody, then one, then six, then everybody, and the rest of the ride finds them all there", () => {
  const steps = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "see" }];
  const at = (id: string, step: number) => ({ current: { job: { id, steps }, step: steps[step] } }) as unknown as Pick<Quests, "current">;
  const nothing: Pick<Quests, "current"> = { current: null };
  expect({ after: [0, 1, 2, 3, 4].map(helpersAfter), during: steps.map((_, i) => helpersIn(at("locks-whistle", i), 19)), before: helpersIn(nothing, 18), later: helpersIn(nothing, 25) }).toEqual({ after: [0, 1, 6, 40, 40], during: [0, 1, 6, 40], before: 0, later: 40 });
});

/** A ride with nothing drawn and nothing heard, that writes down what is done to it. */
async function stand() {
  const [job] = jobs.map((make) => make());
  const happened: string[] = [];
  const quiet = new Proxy({}, { get: () => () => {} });
  const put = new Set<number>();
  let cast = 0;
  const ride = {
    z: job!.stopAt!,
    charge: 1,
    camera: new THREE.PerspectiveCamera(),
    scene: new THREE.Scene(),
    borrowedLights: [new THREE.PointLight("#fff", 0), new THREE.PointLight("#fff", 0)],
    quests: { current: { job } },
    onWhistle: null,
    hands: { find: (id: string) => ({ id }), pointOf: (_: unknown, into: THREE.Vector3) => into },
    services: { audio: quiet, talk: { say: (lines: Line[]) => (happened.push(...lines.map((line) => line.join(": "))), Promise.resolve()) } },
    damage: { lose: () => happened.push("wheel off"), sendMend: () => happened.push("bun"), putOn: () => happened.push("wheel on") },
    tunnel: { halls: Array.from({ length: 40 }, (_, index) => ({ index, lit: false })), switchOn: (hall: { index: number }) => happened.push(`hall ${hall.index}`), switchOff: () => {} },
    life: { cast: () => ((id) => ({ at: new THREE.Vector3(), hold: () => {}, look: () => {}, go: () => {}, do: () => {}, put: () => put.add(id) }))(cast++) },
  };
  await job!.load(ride as unknown as Ride);
  const run = (seconds: number) => {
    for (let time = 0; time < seconds; time += DT) job!.update(DT);
  };
  return { job: job!, run, whistle: () => (ride.onWhistle as (() => void) | null)?.(), here: () => put.size, happened };
}

test("each call is answered by more than the one before, and with the last one the wheel is back on", async () => {
  const { job, run, whistle, here, happened } = await stand();
  const seen: object[] = [];
  const look = () => seen.push({ here: here(), done: job.steps.map(({ isDone }) => isDone()), act: job.steps[0]!.act().do });
  whistle();
  run(1);
  look();
  run(2);
  look();
  for (const seconds of [3, 3, 7]) {
    whistle();
    run(seconds);
    look();
  }
  whistle();
  expect({ seen, happened }).toEqual({
    seen: [
      { here: 0, done: [false, false, false, false], act: "wait" },
      { here: 0, done: [false, false, false, false], act: "pull" },
      { here: 1, done: [true, false, false, false], act: "pull" },
      { here: 6, done: [true, true, false, false], act: "pull" },
      { here: 20, done: [true, true, true, true], act: "wait" },
    ],
    happened: ["wheel off", "nonce: Kid? Behind you. That's me. I've got my old helmet on.", "gm9: That's the postie. And the stoker. You've met this lot.", "hall 19", "hall 20", "hall 21", "hall 22", "bun", "nonce: You dropped this. Two rides back.", "wheel on"],
  });
});

test("whoever would rather go finds the wheel on and everybody there", async () => {
  const { job, run, here, happened } = await stand();
  run(3);
  job.leave();
  run(3);
  expect({ here: here(), happened }).toEqual({ here: 20, happened: ["wheel off", "hall 19", "hall 20", "hall 21", "hall 22", "wheel on"] });
});

test("somebody who can't wait is still answered every time", async () => {
  const { job, run, whistle, here } = await stand();
  run(1);
  for (let i = 0; i < 5; i++) whistle();
  run(7);
  expect({ here: here(), done: job.steps.map(({ isDone }) => isDone()) }).toEqual({ here: 20, done: [true, true, true, true] });
});
