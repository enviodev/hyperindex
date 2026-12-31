// The whistle on whole rides: whoever drags its cord, taps it or uses its key gets as far with it, in as many toots.
import { expect, test } from "vitest";
import type { Hand } from "./hands-of.ts";
import { pointerOf, pressKey } from "./hands-of.ts";
import { play } from "./play.ts";
import { openWorld, SCREENS, type World } from "./world.ts";

const opening = openWorld({ size: SCREENS.computer });
const WAYS = ["drag", "tap", "key"] as const;
/** Pictures that a key is down, and that a hand waits after a pull. */
const [DOWN, UP] = [4, 12];

/** Seconds. */
const LONG_ENOUGH = 75;

/** Does everything as a mouse does it, but the whistle in one way. */
function handOf(world: World, way: (typeof WAYS)[number]): Hand {
  const mouse = pointerOf(world);
  const { input } = world.services;
  let picture = 0;
  if (way === "drag") return mouse;
  const letGo = () => pressKey("KeyT", "keyup");
  return {
    rest: () => (letGo(), mouse.rest()),
    lookAhead: () => (letGo(), mouse.lookAhead()),
    do(act, dt, hands) {
      if (!("grip" in act) || act.grip.id !== "whistle") return mouse.do(act, dt, hands);
      const at = picture++ % (DOWN + UP);
      if (way === "key") {
        if (at === 0) pressKey("KeyT", "keydown");
        if (at === DOWN) pressKey("KeyT", "keyup");
        return;
      }
      // Whoever only taps lets go before the cord has moved.
      if (hands.hovered !== act.grip) {
        picture = 0;
        return mouse.do({ do: "shine", at: hands.pointOf(act.grip) }, dt, hands);
      }
      if (at === 0) input.press("press");
      if (at === 1) input.release("press");
    },
  };
}

test.each([["locks", 3, 8], ["morning", 1, 7]] as const)("on the ride %s it takes as many toots, whichever way the cord is pulled", { timeout: 300_000 }, async (id, toots, last) => {
  const world = await opening;
  const came: Record<string, object> = {};
  for (const way of WAYS) {
    world.reseed(1);
    const ride = await world.ride(id);
    const { whistle } = ride as unknown as { whistle: { blow(): void } };
    const { blow } = whistle;
    let blown = 0;
    whistle.blow = () => (blown++, blow.call(whistle));
    // Nobody asks for it any more, and they are on their way: the visit on the ride home takes two minutes.
    const { hall, done } = await play(world, ride, "does it", { hand: handOf(world, way), seconds: LONG_ENOUGH });
    came[way] = { toots: blown, hall, jobs: done.map(({ byHand }) => byHand) };
    ride.dispose();
    world.services.talk.hush();
  }
  const each = { toots, hall: last, jobs: id === "locks" ? [true] : [] };
  expect(came).toEqual({ drag: each, tap: each, key: each });
});
