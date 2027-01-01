// The notebook at the end of the envelope's journey, on a phone held upright: it says where the money went, and what is to be pressed next.
import * as THREE from "three";
import { expect, test } from "vitest";
import { CHAPTERS } from "../../shared/chapters.ts";
import { EnvelopeStory } from "../../src/envelope/chapters.ts";
import { Ride } from "../../src/ride/ride.ts";
import { Picture } from "./eye.ts";
import { openWorld, SCREENS } from "./world.ts";

const PHONES = [SCREENS.phone, { width: 320, height: 568, isTouched: true }, { width: 360, height: 800, isTouched: true }];
/** Pixels that a tag is high at least, for a finger, and the letters of the page, for eyes. */
const LEAST = { tag: 36, letters: 9 };
/** Seconds that the last hall and her mother take at most. */
const [LASTS, STEP] = [90, 0.5];
const opening = openWorld({ size: SCREENS.phone });

test("the notebook of the envelope is large enough for a finger and for eyes on a phone", { timeout: 120_000 }, async () => {
  const world = await opening;
  const wrong: string[] = [];
  for (const size of PHONES) {
    world.startAgain({ size: { ...size, isTouched: true } });
    const { services } = world, camera = services.gfx.camera as THREE.PerspectiveCamera;
    const ride = await Ride.load(services, CHAPTERS.find(({ id }) => id === "halt")!, await services.backend.level("halt"), "halt", { tale: new EnvelopeStory().chapter("halt") });
    ride.skipTo(ride.tunnel.halls.length - 1);
    const tags = () => ["again", "whole"].map((id) => ride.hands.find(`envelope-${id}`));
    let seconds = 0;
    while (seconds < LASTS && !tags().every((grip) => grip?.enabled)) {
      await world.step(ride, STEP);
      seconds += STEP;
    }
    const name = `${size.width}x${size.height}`;
    if (!tags().every((grip) => grip?.enabled)) wrong.push(`${name}: it never comes`);
    else {
      const picture = new Picture(ride.scene, camera, { height: size.height });
      for (const grip of tags()) {
        const box = new THREE.Box3().setFromObject(grip!.object), at = [box.min, box.max].map((corner) => picture.spotOf(corner));
        const [low, high] = at;
        if (!low || !high || Math.min(low.x, high.x) < 0 || Math.max(low.x, high.x) > size.width || Math.max(low.y, high.y) > size.height) wrong.push(`${name}: ${grip!.id} is out of the picture`);
        else if (Math.abs(low.y - high.y) < LEAST.tag) wrong.push(`${name}: ${grip!.id} is ${Math.abs(low.y - high.y).toFixed(0)} pixels high`);
      }
      const sheet = (tags()[0]!.object.parent as THREE.Group).children[0]!;
      for (const { text, high, share } of picture.letterings.filter(({ mesh }) => mesh === sheet)) {
        if (high < LEAST.letters) wrong.push(`${name}: "${text}" has letters of ${high.toFixed(1)} pixels`);
        if (share < 0.9) wrong.push(`${name}: something is before "${text}"`);
      }
    }
    ride.dispose();
  }
  expect(wrong).toEqual([]);
});
