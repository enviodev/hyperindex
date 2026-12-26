// The silly things in the room: each does its own small act, is over by itself, and can be done again.
import { beforeAll, expect, test } from "vitest";
import { ColdFridge, GloveButton, SockDrawer, type Surprise, TearOffCalendar } from "../src/cabin/room-surprises.ts";
import { paperOnly } from "./paper-only.ts";

beforeAll(paperOnly);

/** Plays an act to its end, and says how many seconds it took and which sounds it made. */
function play(surprise: Surprise, heard: string[]): { lasted: number; heard: string[] } {
  heard.length = 0;
  surprise.press();
  let frames = 0;
  while (!surprise.isResting && frames < 600) {
    surprise.update(1 / 60);
    // Whoever presses again in the middle of it changes nothing.
    if (!surprise.isResting) surprise.press();
    frames++;
  }
  return { lasted: Math.round(frames / 6) / 10, heard: [...heard] };
}

test.each([false, true])("the drawer shuts itself, the fridge is shut from inside, the button is put to bed at the third press, and there is a duck under the ninth leaf (less movement: %s)", async (isCalm) => {
  const heard: string[] = [];
  const sounds = new Proxy({}, { get: (_, name) => () => void heard.push(String(name)) }) as never;
  const [drawer, button, fridge, calendar] = await Promise.all([SockDrawer.load(sounds, () => isCalm), GloveButton.load(sounds, () => isCalm), ColdFridge.load(sounds, () => isCalm), TearOffCalendar.load(sounds, () => isCalm)]);
  const [shut, closed] = [drawer.group.position.z, fridge.handle.rotation.y];
  drawer.press();
  fridge.press();
  for (let i = 0; i < 90; i++) for (const one of [drawer, fridge]) one.update(1 / 60);
  const isOpen = [drawer.group.position.z > shut + 0.2, fridge.handle.rotation.y > 1.5];
  while (!drawer.isResting || !fridge.isResting) for (const one of [drawer, fridge]) one.update(1 / 60);
  const isShut = [drawer.group.position.z === shut, fridge.handle.rotation.y === closed];
  const button4 = Array.from({ length: 4 }, () => (play(button, heard), button.isCovered));
  const leaves = Array.from({ length: 11 }, () => {
    const { says } = calendar;
    play(calendar, heard);
    return says;
  });
  expect({ isOpen, isShut, button4, leaves, drawer: play(drawer, heard), fridge: play(fridge, heard) }).toEqual({
    isOpen: [true, true], isShut: [true, true],
    button4: [false, false, true, false],
    leaves: [...Array.from({ length: 9 }, () => "TODAY"), "a duck", "TODAY"],
    drawer: { lasted: 4.2, heard: ["creak", "squeak", "creak", "clunk"] },
    fridge: { lasted: 4, heard: ["creak", "pop", "pop", "thump"] },
  });
});
