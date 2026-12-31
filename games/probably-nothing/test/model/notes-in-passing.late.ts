// What the difficult words mean, from the seat of the wagon with a phone held upright: whoever rolls past can read it. test/whole/looks-lessons.check.ts asks a real picture the same, and has the same limit.
import * as THREE from "three";
import { expect, test } from "vitest";
import { RIDE_NOTES } from "../../src/story/notes.ts";
import { Picture, type SeenLettering } from "./eye.ts";
import { openWorld, PICTURE, SCREENS } from "./world.ts";

const { width, height } = SCREENS.phone;
/** Halls from one look to the next, before and past the start of the note's own: 0.65 m. */
const LOOKS = { from: -0.8, to: 0.9, step: 0.05 };
/** Places that it has to be read from, pixels that its largest letters have there, and the share of it that something may hang over. */
const LEAST = 5, LARGE = 8, COVERED = 0.12;
/** The picture is worked out at half its size, and everything in it counts twice. */
const TIMES = 2;
const opening = openWorld({ size: SCREENS.phone });

const isIn = (picture: Picture, { at, width: wide, high, pixels, facing }: SeenLettering): boolean => {
  const half = (wide / 2) * (high / pixels) * facing;
  return at.x > half - 0.5 && at.x < picture.width - half + 0.5 && at.y > 0 && at.y < picture.height;
};
/** A long title stands on two lines, and is found by its first. */
function isRead(picture: Picture, title: string): boolean {
  const { letterings } = picture;
  const sheet = letterings.find(({ text }) => title.startsWith(text))?.mesh;
  const words = letterings.filter(({ mesh }) => mesh === sheet);
  const seen = words.reduce((sum, { share }) => sum + share, 0) / words.length;
  return words.length > 0 && Math.max(...words.map(({ high }) => high)) * TIMES >= LARGE && words.every((one) => isIn(picture, one)) && seen >= 1 - COVERED;
}

for (const [ride, notes] of Object.entries(RIDE_NOTES)) if (ride !== "dyor") test(`every note on ${ride} can be read in passing on a phone`, async () => {
  const world = await opening;
  world.startAgain({ size: { width, height, isTouched: true } });
  const there = await world.ride(ride);
  const { camera } = world.services.gfx;
  const readFrom: Record<string, number> = {};
  for (const { hall, note: { title } } of notes) {
    readFrom[title] = 0;
    for (let at = Math.max(0, hall + LOOKS.from); at < hall + LOOKS.to && at <= there.tunnel.halls.length - 1; at += LOOKS.step) {
      there.skipTo(at);
      await world.step(there, PICTURE);
      if (isRead(new Picture(there.scene, camera as THREE.PerspectiveCamera, { height: height / TIMES }), title)) readFrom[title]++;
    }
  }
  there.dispose();
  expect(Object.entries(readFrom).filter(([, places]) => places < LEAST)).toEqual([]);
});
