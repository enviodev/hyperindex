import * as THREE from "three";
import { BACK, CEILING, DESK, FRONT, HALF } from "../cabin/floor-plan.ts";
import { desk, shell } from "../cabin/furniture.ts";
import type { Gfx } from "../engine/gfx.ts";
import { Daylight } from "../world/daylight.ts";
import { Dust } from "../world/dust.ts";
import { hallLamps } from "../world/hall-light.ts";
import { line } from "../world/line.ts";
import { SplashLights } from "../world/splash-lights.ts";

/** The part of the room that light lands in: from the top of the desk up. */
const ROOM = new THREE.Box3(new THREE.Vector3(-HALF, DESK, BACK), new THREE.Vector3(HALF, CEILING, FRONT));
/** A gap in the curtain, and one between the slats: neither can be seen from here, but what comes in through them can. */
const HOLES = [{ x: -1.3, y: 1.62, z: BACK, width: 0.24, height: 0.74, side: "ahead", bars: [0, 0] }, { x: -1.75, y: CEILING + 0.05, z: -1.12, width: 0.24, height: 0.42, side: 0, bars: [0, 0] }] as const;
/** Degrees. It comes in along the wall, and passes behind what is held up: a shaft before that would be milk on it. */
const SUN_SIDE = -80;

/** Of the desk, from left to right. */
export const MIDDLE = 0.5;

/** The same room as in the game, with the same sun coming in, and nothing in it but its desk. */
export async function makeCorner(gfx: Gfx) {
  const scene = new THREE.Scene();
  line.off();
  hallLamps.on = false;
  scene.background = new THREE.Color("#0b0806");
  const [{ group: walls }, table, daylight] = await Promise.all([shell(), desk(DESK), Daylight.forWindow(gfx, scene, HOLES, "afternoon", ROOM, { showsWood: false })]);
  daylight.sunSide = SUN_SIDE;
  table.position.set(MIDDLE, 0, -0.98);
  // Its slats and planks lie where these holes are.
  walls.traverse((part) => (part.castShadow = false));
  const dust = new Dust();
  dust.room = ROOM;
  const splashes = new SplashLights("#d8a873");
  /** Over the left shoulder of whoever plays, as the sun comes in. */
  const sun = new THREE.SpotLight("#ffd592", 11, 6, 0.36, 0.75, 2);
  sun.castShadow = true;
  sun.shadow.mapSize.setScalar(1024);
  sun.shadow.camera.near = 0.12;
  sun.shadow.normalBias = 0.01;
  scene.add(walls, table, dust.points, splashes.group, sun, sun.target, new THREE.HemisphereLight("#ffe6c4", "#8a5b3a", 0.02));
  return {
    scene,
    exposure: 0.95,
    /** `lifted` is how far the machine is up before the eye, 0 to 1. Otherwise the sun is on everything that stands on the desk. */
    update(dt: number, camera: THREE.PerspectiveCamera, lifted: number): void {
      sun.angle = 0.36 + (1 - lifted) * 0.12;
      sun.intensity = 11 + (1 - lifted) * 22;
      sun.position.set(-0.95, 0.8, 0.1).add(camera.position);
      sun.target.position.set((1 - lifted) * 0.1, -0.02, -1.2).add(camera.position);
      daylight.update(dt, 0, camera);
      splashes.update(dt, daylight, camera.position);
      dust.update(dt, camera.position, null, gfx.drawnHeight);
    },
  };
}
