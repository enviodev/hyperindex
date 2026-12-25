import { expect, test, vi } from "vitest";
import { TEMPTED } from "../src/story/collapse-lines.ts";
import { offerTin } from "../src/story/tin-first.ts";

/** How many seconds the telephone waits for somebody who does these things at these times. Null: it never rings. */
async function waitsFor(player: Record<number, "goes at the tin" | "holds the tin" | "lets go" | "touches the book" | "has left">): Promise<number | null> {
  let now = 0;
  let isGone = false;
  const room = { unlocked: false, isTinOffered: false, isAtTin: false, tinGoes: 0, touches: 0, suggest: () => {} };
  await offerTin({
    room, talk: { say: async () => {} }, hasLeft: () => isGone,
    wait: async (seconds) => {
      now += seconds;
      const does = player[now];
      if (does === "goes at the tin") Object.assign(room, { tinGoes: room.tinGoes + 1, touches: room.touches + 1 });
      if (does === "holds the tin") Object.assign(room, { isAtTin: true, touches: room.touches + 1 });
      if (does === "lets go") room.isAtTin = false;
      if (does === "touches the book") room.touches++;
      if (does === "has left") isGone = true;
    },
  });
  return isGone ? null : now;
}

test("the telephone waits for whoever is busy with the tin, and hardly for anybody else", async () => {
  expect({
    doesNothing: await waitsFor({}),
    stopsAfterOneGo: await waitsFor({ 5: "goes at the tin" }),
    holdsOn: await waitsFor({ 2: "holds the tin", 20: "lets go" }),
    readsTheBook: await waitsFor({ 1: "touches the book" }),
    touchesTheBookLate: await waitsFor({ 7.5: "touches the book" }),
    bringsItDown: await waitsFor({ 3: "goes at the tin", 5: "has left" }),
  }).toEqual({ doesNothing: 8, stopsAfterOneGo: 12.75, holdsOn: 27.5, readsTheBook: 2.75, touchesTheBookLate: 8, bringsItDown: null });
});

test("the tin glows and one short line is said, with the door open, and the glow goes before the telephone rings", async () => {
  const happened: unknown[] = [];
  const room = { unlocked: false, isTinOffered: false, isAtTin: false, tinGoes: 0, touches: 0, suggest: vi.fn((id) => void happened.push({ glows: id, isOpen: room.unlocked, canBePulled: room.isTinOffered })) };
  await offerTin({ room, talk: { say: async (lines) => void happened.push(lines) }, hasLeft: () => false, wait: async () => {} });
  expect(happened).toEqual([{ glows: "biscuits", isOpen: true, canBePulled: true }, [TEMPTED.tin.offer], { glows: null, isOpen: true, canBePulled: true }]);
});
