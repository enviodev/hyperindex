import { expect, test } from "vitest";
import { type Caller, SWITCHBOARD } from "../../src/story/script.ts";
import { pointerOf } from "./hands-of.ts";
import { tap } from "./play.ts";
import type { PageSize } from "./page.ts";
import { openWorld, SCREENS } from "./world.ts";

/** Seconds from when the plug may be taken to when it is in. */
const AT_MOST = 5;
test("on the ride itself a finger on a picture puts that one through, and so does the key that goes on, however often it is pressed", async () => {
  const world = await openWorld();
  const answered = SWITCHBOARD.answered[0]![1];
  const ends = async (size: PageSize, how: Caller | "goes on") => {
    world.startAgain({ size });
    const { save } = world.services;
    const ride = await world.ride("locks");
    ride.skipTo(ride.tunnel.halls.length - 1);
    const hand = pointerOf(world);
    let [isOver, isOpenFor] = [false, 0];
    ride.onDone = () => (isOver = true);
    for (let second = 0; !isOver && second < 60; second += 1 / 30) {
      const card = ride.hands.find(`helpline-${how}`);
      const isOpen = ride.hands.breathing.some(({ id }) => id === "helpline-plug");
      isOpenFor += isOpen ? 1 / 30 : 0;
      if (isOpen && how === "goes on") tap(world, "go");
      else if (isOpen && card) hand.do({ do: "press", grip: card }, 1 / 30, ride.hands);
      else hand.rest();
      await world.step(ride, 1 / 30);
    }
    ride.dispose();
    return { helps: save.data.helps, isOver, isSoon: isOpenFor < AT_MOST, wasAnswered: world.spoken.some(({ line, stoppedAt }) => line[1] === answered && stoppedAt === null) };
  };
  const [finger, key] = [await ends(SCREENS.phone, "jar"), await ends(SCREENS.computer, "goes on")];
  const well = { isOver: true, isSoon: true, wasAnswered: true };
  expect({ finger, key }).toEqual({ finger: { helps: "jar", ...well }, key: { helps: "envelope", ...well } });
});
