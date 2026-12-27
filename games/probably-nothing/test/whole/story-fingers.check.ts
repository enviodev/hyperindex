// A finger comes down out of nowhere, and the head turns after it. On a slow phone that is a long way from one picture to the next.
import { check } from "./check.ts";
import type { WholeGame } from "./driver.ts";
import { Fingers } from "./look-fingers.ts";
import type { Spot } from "./probe.ts";
import { Player, savedBefore } from "./story.ts";

/** Seconds from one picture to the next. */
const SLOW_PHONE = 1 / 8;
/** Pixels beside the middle of a thing that nobody means anything else by. The hand in src/play/hands.ts forgives 48. */
const BESIDE = 40;

/** Comes down on the side of a thing that the view is about to turn away from, and tells whether that thing is what somebody gets. */
async function getsHoldOf(game: WholeGame, id: string): Promise<boolean> {
  const { x, y } = await game.reachFor(id);
  const { pressed } = await game.state();
  const at: Spot = { x: x + Math.sign(x - game.size.width / 2) * BESIDE, y };
  await game.down(at);
  await game.step(SLOW_PHONE);
  const { held, waitedFor } = await game.state();
  await game.up();
  await game.step(1);
  // A button is pressed by a finger that lets go of it again.
  const now = { ...(await game.state()), held, waitedFor };
  const isTaken = now.held === id || now.waitedFor === id || now.pressed.slice(pressed.length).includes(id);
  if (!isTaken) await game.found(`A finger comes down ${BESIDE} pixels beside the middle of "${id}" on a slow phone, and gets ${now.held ?? now.waitedFor ?? now.pressed[pressed.length] ?? "nothing"}.`, { id, ...at });
  return isTaken;
}

check("on a slow phone somebody gets hold of what is under the finger, on the wagon", async (game) => {
  const player = new Player(game);
  await player.start();
  // At a quest the head hardly turns.
  await player.rideUntil("the wagon rolling along", ({ wagon }) => wagon?.quest === null && wagon.speed > 1);
  for (const id of ["whistle", "television"]) await getsHoldOf(game, id);
}, { address: "?ride=genesis&hall=3", hands: ["touch"], pictureSeconds: SLOW_PHONE, drawOneOf: 60 });

check("on a slow phone somebody gets hold of what is under the finger, in the room", async (game) => {
  const player = new Player(game);
  await player.start();
  await player.look(3);
  for (const id of ["button", "fridge", "phone-book"]) await getsHoldOf(game, id);
}, { save: savedBefore("kitties"), hands: ["touch"], pictureSeconds: SLOW_PHONE, drawOneOf: 60 });

check("the duck that has come down is far enough from everything else for a finger", async (game) => {
  const player = new Player(game);
  await player.start();
  await player.rideUntil("the duck on the wagon", ({ things }) => things.some(({ id, isLit }) => id === "duck" && isLit));
  const seen = await player.look(1);
  for (const { words, at } of new Fingers(game).look(seen)) await game.found(words, at);
  await game.drag("duck", "perch");
  await player.until("the duck on her seat", ({ things }) => !things.some(({ id }) => id === "duck"), { seconds: 5 });
  await game.picture("the duck on her seat");
}, { address: "?ride=genesis", hands: ["touch"], drawOneOf: 60 });
