import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { doorsFor, LetterStreet } from "../src/play/machines/letter-street.ts";
import type { MachineSounds } from "../src/play/machines/machine.ts";
import { paperOnly } from "./paper-only.ts";

const DT = 1 / 30;
/** Of the three real letters that lie on the tray. */
const SEALS = ["c4e6c2fa", "918ccc77", "ad8f5a9e"];
const silent = new Proxy({}, { get: () => () => {} }) as MachineSounds;
beforeEach(paperOnly);
afterEach(() => vi.unstubAllGlobals());

/** What hands do with the next letter. */
const post = (street: LetterStreet) => {
  const task = street.next;
  if (task?.do !== "carry" || task.grip.verb !== "carry") return;
  task.to.on.attach(task.grip.object);
  task.grip.object.position.copy(task.to.at);
  task.grip.onDrop(task.to, new THREE.Vector3());
};

test("no two letters are for the same door, whatever is on them", () => {
  expect([doorsFor(SEALS), doorsFor(["00aa", "05aa", "0aaa"])]).toEqual([[1, 0, 3], [0, 1, 2]]);
});

test("every door sees every letter, only its own lights up for it, and afterwards all of them look the same", async () => {
  const street = await LetterStreet.load(silent, SEALS);
  post(street);
  const tooEarly = street.posted;
  street.open();
  for (let i = 0; i < SEALS.length; i++) post(street);
  const seen: { sees: number; knows: number | null }[] = [];
  let mostWhoLook = 0;
  let seconds = 0;
  for (; !street.isOver && seconds < 60; seconds += DT) {
    street.update(DT);
    mostWhoLook = Math.max(mostWhoLook, street.peeking);
    const { lit } = street;
    if (lit === null || seen.at(-1)?.knows === lit) continue;
    seen.push({ sees: mostWhoLook, knows: lit });
    mostWhoLook = 0;
  }
  expect({ tooEarly, seen, after: { lit: street.lit, peeking: street.peeking }, isShort: seconds < 16 }).toEqual({
    tooEarly: 0,
    seen: [{ sees: 5, knows: 1 }, { sees: 5, knows: 0 }, { sees: 5, knows: 3 }],
    after: { lit: null, peeking: 0 },
    isShort: true,
  });
});

test("a street that somebody has left has no letters in it, and every door is shut", async () => {
  const street = await LetterStreet.load(silent, SEALS);
  street.open();
  post(street);
  for (let time = 0; time < 2; time += DT) street.update(DT);
  street.finish();
  for (let time = 0; time < 2; time += DT) street.update(DT);
  expect({ posted: street.posted, next: street.next, lit: street.lit, peeking: street.peeking, lying: street.grips.filter(({ object }) => object.visible).length, isOver: street.isOver }).toEqual({ posted: 3, next: null, lit: null, peeking: 0, lying: 0, isOver: true });
});
