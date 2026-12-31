import * as THREE from "three";
import { expect, test } from "vitest";
import type { Splash } from "../../src/world/daylight.ts";
import { SplashLights } from "../../src/world/splash-lights.ts";

// The lamps that stand in for patches of sun. Whole rides are listened to by "calm-light" in test/model/judges.ts.

const STEP = 1 / 60;
/** Lets patches come and go every so many seconds, and tells when a lamp turned from brighter to darker or back. */
function turnsOf(seconds: number): number[] {
  const lamps = new SplashLights("#c08040"), eye = new THREE.Vector3();
  const patches = [-4, -8].map((z): Splash => ({ position: new THREE.Vector3(0, 0, z), normal: new THREE.Vector3(0, 1, 0), power: 30, color: new THREE.Color("#fff"), isFloor: true }) as Splash);
  const [lamp] = lamps.group.children as THREE.PointLight[];
  const turns: number[] = [];
  let [was, way] = [0, 0];
  lamps.update(STEP, { splashes: [] }, eye);
  for (let i = 0; i < 12 / STEP; i++) {
    const turn = Math.floor((i * STEP) / seconds);
    lamps.update(STEP, { splashes: turn % 2 === 0 ? [patches[(turn / 2) % 2]!] : [] }, eye);
    const now = Math.abs(lamp!.intensity - was) < 1e-3 ? way : Math.sign(lamp!.intensity - was);
    if (now !== way && now < 0) turns.push(i * STEP);
    [was, way] = [lamp!.intensity, now];
  }
  lamps.dispose();
  return turns;
}
test("a lamp goes from patch to patch no more often than once a second, however fast they come and go", () => {
  const least = [0.1, 0.2, 0.35, 0.45, 0.8].map((seconds) => {
    const turns = turnsOf(seconds);
    return { goesOn: turns.length > 3, isCalm: Math.min(...turns.slice(1).map((turn, i) => turn - turns[i]!)) >= 1 };
  });
  expect(least).toEqual(least.map(() => ({ goesOn: true, isCalm: true })));
});
