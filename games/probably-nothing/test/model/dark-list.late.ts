// The list about yourself in the dark room, on phones of any shape: it is read, and torn down by a handle that a finger has to reach.
import * as THREE from "three";
import { expect, test } from "vitest";
import type { CabinEvents, CabinState } from "../../src/cabin/cabin.ts";
import { NEVER_LEFT, whatHelplineKnows } from "../../src/story/helpline-has-read-you.ts";
import { Picture } from "./eye.ts";
import { openWorld } from "./world.ts";

/** Pixels from the middle of what a finger is to take hold of to the side of the picture. Any nearer, and a phone takes it for a way back. */
const FROM_THE_SIDE = 36;
const PHONES = [[390, 844], [360, 640], [320, 568], [768, 1024], [844, 390]] as const;
const opening = openWorld({ size: { width: 390, height: 844, isTouched: true } });

test("nothing hides a word of it, and its handle is well inside of the picture", { timeout: 120_000 }, async () => {
  const world = await opening;
  const { Cabin } = await import("../../src/cabin/cabin.ts");
  const wrong: string[] = [];
  for (const [width, height] of PHONES) {
    world.startAgain({ size: { width, height, isTouched: true } });
    const state: CabinState = { completed: [], progress: 0, mood: "dark", isOver: false, kept: new Set(), fresh: null, leadsTo: null, asks: null, pages: [], oddOnes: [], cards: [], tempts: new Set(), hasTodaysBox: false, hasBlanket: false, hasPhoneBook: false, sentFor: null, isAfterTin: false, score: {} as CabinState["score"] };
    const room = await Cabin.load(world.services, state, new Proxy({}, { get: () => () => {} }) as CabinEvents);
    const { list } = room.dark!;
    room.dark!.isReading = true;
    const papers = [...whatHelplineKnows(world.services.save.data).map(({ paper }) => paper), NEVER_LEFT];
    for (const paper of papers) {
      list.add(paper);
      await world.step(room, 2);
    }
    list.offerHandle();
    await world.step(room, 0.5);
    const { camera } = world.services.gfx, picture = new Picture(room.scene, camera, { height });
    const isOfList = (object: THREE.Object3D): boolean => object === list.group || (object.parent !== null && isOfList(object.parent));
    const words = picture.letterings.filter(({ mesh }) => isOfList(mesh));
    // Whatever has gone up out of the picture has been read long ago.
    for (const { text, share, at } of words) if (at.y > 0 && share < 1) wrong.push(`${width}x${height}: "${text}" is seen to ${share}`);
    const handle = picture.spotOf(list.handle.getWorldPosition(new THREE.Vector3()), false)!;
    const inside = Math.min(handle.x, picture.width - handle.x, handle.y, picture.height - handle.y);
    if (words.length < papers.length || inside < FROM_THE_SIDE) wrong.push(`${width}x${height}: the handle is ${Math.round(inside)} pixels from the side`);
    room.dispose();
  }
  expect(wrong).toEqual([]);
});
