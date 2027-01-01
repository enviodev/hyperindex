// The settings on the wagon's television: whoever has a mouse must see what is to be pressed there, past the frame.
import * as THREE from "three";
import { expect, test } from "vitest";
import type { Page } from "../../src/desktop/pages.ts";
import type { Ride } from "../../src/ride/ride.ts";
import { nameOf, onSurface, Picture } from "./eye.ts";
import { line } from "../../src/world/line.ts";
import { TELEVISION } from "./play.ts";
import { openWorld, PICTURE } from "./world.ts";

const opening = openWorld();
/** Seconds after which the driver has leant in. */
const LEANS_IN = 3;
/** Shares of a button, from its left and from its top, that have to be seen: nearly all of it, up to its corners. */
const PARTS = [0.04, 0.5, 0.96];
/** Windows of a computer, wide and nearly square. */
const WINDOWS = [[1280, 720], [1920, 1080], [2560, 1080], [1024, 768], [800, 760]] as const;

/** What the frame, or the edge of the picture, takes of every button on the glass. */
function hiddenOn(ride: Ride, camera: THREE.PerspectiveCamera): string[] {
  const { glass } = (ride as unknown as { console: { glass: { presses: Page["presses"]; size: { width: number; height: number } } } }).console;
  const { mesh } = ride.cart.screen;
  const picture = new Picture(ride.scene, camera, { height: 540 });
  return glass.presses.flatMap(({ name, x, y, width, height }) => {
    const hidden = PARTS.flatMap((down) => PARTS.map((across) => ({ down, across }))).flatMap(({ down, across }) => {
      const { at } = onSurface(mesh, (x + width * across) / glass.size.width, 1 - (y + height * down) / glass.size.height)!;
      const spot = picture.spotOf(at);
      if (picture.sees(at, 0.002)) return [];
      const seen = spot && picture.at(spot.x, spot.y);
      return [`${across},${down}: ${seen ? nameOf(seen.mesh) : "out of the picture"}`];
    });
    return hidden.length > 0 ? [`${name} (${hidden.join("; ")})`] : [];
  });
}

test("all that is to be pressed on the wagon's television is seen past its frame, in a window of any shape", { timeout: 120_000 }, async () => {
  const world = await opening;
  const wrong: string[] = [];
  for (const [width, height] of WINDOWS) {
    world.startAgain({ size: { width, height, isTouched: false } });
    const ride = await world.ride("peg");
    ride.skipTo(4);
    await world.step(ride, 2);
    const at = line.toWorld(ride.hands.pointOf(ride.hands.find(TELEVISION)!)).project(world.services.gfx.camera);
    world.point(at.x, at.y);
    await world.step(ride, PICTURE);
    world.point(at.x, at.y, "pointerdown");
    await world.step(ride, PICTURE);
    world.point(at.x, at.y, "pointerup");
    await world.step(ride, LEANS_IN);
    if (!ride.isPaused) wrong.push(`${width}x${height}: a press doesn't open them`);
    const hidden = hiddenOn(ride, world.services.gfx.camera);
    wrong.push(...hidden.map((what) => `${width}x${height}: ${what}`));
    ride.dispose();
  }
  expect(wrong).toEqual([]);
});
