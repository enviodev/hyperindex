// Whether a passenger sees the papers that the wagon stirs: on the real floor of a ride, with everything that is before them. About a minute.
import * as THREE from "three";
import { expect, test } from "vitest";
import { load } from "../../src/ride/extras/papers-in-the-draught.ts";
import { line } from "../../src/world/line.ts";
import { Picture } from "./eye.ts";
import { play } from "./play.ts";
import { openWorld, PICTURE, SCREENS } from "./world.ts";

/** Radians from which one is up, pixels of it that are seen then in a picture so many high, and the share of all sheets of which that is so. A letter that can be read is 8 high, and this is two of them. */
const SEEN = { from: 0.2, pixels: 128, high: 720, share: 0.75 };

test.each(["merge", "peg"] as const)("most papers beside the track on the ride %s are seen as they lift, on a phone as well", async (look) => {
  const world = await openWorld({ size: SCREENS.phone });
  const ride = await world.ride(look);
  ride.scene.children.find(({ userData }) => userData["extra"] === "papers-in-the-draught")?.removeFromParent();
  const papers = (await load(ride, look))!;
  papers.update(0);
  const mesh = ride.scene.children.at(-1)!.children[0] as THREE.InstancedMesh;
  const seen = new Map<number, number>();
  const matrix = new THREE.Matrix4();
  await play(world, ride, "only looks", { each: () => {
    papers.update(PICTURE);
    for (let i = 0; i < mesh.count; i++) {
      mesh.getMatrixAt(i, matrix);
      const isUp = new THREE.Vector3(0, 1, 0).transformDirection(matrix).y < Math.cos(SEEN.from);
      if (!isUp || seen.has(i)) continue;
      const camera = world.services.gfx.camera as THREE.PerspectiveCamera;
      const at = line.toWorld(new THREE.Vector3().setFromMatrixPosition(matrix)).project(camera);
      const isInPicture = Math.abs(at.x) < 1 && Math.abs(at.y) < 1 && at.z < 1;
      const picture = isInPicture ? new Picture(ride.scene, camera, { height: SEEN.high }) : null;
      seen.set(i, picture ? picture.shareOf((one, nth) => one === mesh && nth === i) * picture.width * picture.height : 0);
    }
  } });
  papers.dispose();
  const share = [...seen.values()].filter((pixels) => pixels >= SEEN.pixels).length / mesh.count;
  expect({ many: mesh.count >= 6, areSeen: share >= SEEN.share }).toEqual({ many: true, areSeen: true });
});
