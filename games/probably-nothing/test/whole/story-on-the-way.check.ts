import { expect } from "vitest";
import { MOST_ACCELERATION, MOST_JERK } from "../../src/ride/driving.ts";
import { STREET } from "../../src/ride/street.ts";
import { MASK_STOP, WHERE } from "../../src/toys/where.ts";
import { CRUISE } from "../../src/world/pace.ts";
import { check } from "./check.ts";
import { Player, savedAtHall } from "./story.ts";

check("the mirror stops the wagon until somebody has a mask on, and goes out of the way", async (game) => {
  const player = new Player(game);
  await player.start();
  const stands = await player.rideUntil("the masks", ({ buttons }) => buttons.some(({ text }) => text === "mask fox"));
  await player.pressDrawn("mask ghost");
  const first = await player.look(1.5);
  await player.pressDrawn("mask cow");
  const second = await player.look(1.5);
  await game.picture("with a mask on");
  await player.pressDrawn("Its card");
  const card = await player.cardInFront();
  await game.pressButton("Close the card");
  await player.pressDrawn("Photo, please");
  await game.pressButton("Share");
  await game.step(0.5);
  await game.pressButton("Close");
  await game.pressButton("Back to the mirror");
  await player.pressDrawn("Go on");
  const gone = await player.rideUntil("the wagon going on", ({ wagon }) => (wagon?.speed ?? 0) > 1, 25);
  expect({ hall: stands.hall, worn: [first.saved.worn, second.saved.worn, gone.saved.worn], card }).toEqual({ hall: MASK_STOP.hall, worn: ["ghost", "cow", "cow"], card: "cow" });
}, { save: savedAtHall(MASK_STOP.ride, MASK_STOP.hall), drawOneOf: 60 });

check("a forgotten toy is taken and looked at, and is kept", async (game) => {
  const player = new Player(game);
  await player.start();
  await player.rideUntil("the lost sock beside the line", ({ things }) => things.some(({ id, isInPicture }) => id === "lying-sock" && isInPicture));
  await game.press("lying-sock");
  await player.pressDrawn("Turn it round");
  await player.look(1);
  await player.pressDrawn("Its card");
  const card = await player.cardInFront();
  const unreadable = await player.unreadableOnCard();
  await game.pressButton("Close the card");
  const held = await player.look(1);
  await player.pressDrawn("Take it");
  const kept = await player.rideUntil("the wagon going on", ({ wagon, buttons }) => buttons.length === 0 && (wagon?.speed ?? 0) > 1);
  expect({ card, stoodMeanwhile: held.wagon!.speed, unreadable, whenKept: kept.saved.toys, isStillThere: kept.things.some(({ id }) => id === "lying-sock") }).toEqual({ card: "sock", stoodMeanwhile: 0, unreadable: [], whenKept: ["sock"], isStillThere: false });
}, { save: savedAtHall(WHERE.sock.ride, WHERE.sock.hall - 1), drawOneOf: 60 });

/** Seconds that the wagon takes from its usual pace to a stand at most: it brakes as softly as `MOST_ACCELERATION` and `MOST_JERK` in src/ride/driving.ts. */
const STANDS_AFTER = CRUISE / MOST_ACCELERATION + MOST_ACCELERATION / MOST_JERK;
check("something is taken out of a shop window, and goes back when it has been looked at", async (game) => {
  const player = new Player(game);
  await player.start();
  const passing = await player.rideUntil("a shop beside the line", ({ things }) => things.some(({ id, isInPicture }) => id.startsWith("shop-") && isInPicture));
  const { id } = passing.things.find(({ id, isInPicture }) => id.startsWith("shop-") && isInPicture)!;
  await game.press(id);
  await player.until("the tags beside what was taken", ({ buttons }) => buttons.some(({ text }) => text === "Done"));
  const inHand = await player.look(STANDS_AFTER);
  await game.picture("out of the shop window");
  await player.pressDrawn("Its card");
  const isItsOwn = `shop-${await player.cardInFront()}` === id;
  await game.pressButton("Close the card");
  await player.pressDrawn("Done");
  await player.rideUntil("it back in its window", ({ buttons, wagon }) => buttons.length === 0 && (wagon?.speed ?? 0) > 0.5);
  const past = await player.rideUntil("the hall behind the street", ({ hall }) => hall! >= STREET[1] + 2);
  expect({ firstSeenIn: passing.hall! >= STREET[0] - 2 && passing.hall! <= STREET[1], stoodMeanwhile: inHand.wagon!.speed < 0.3, ride: past.ride, isItsOwn }).toEqual({ isItsOwn: true, firstSeenIn: true, stoodMeanwhile: true, ride: "head" });
}, { save: savedAtHall("head", STREET[0] - 1), drawOneOf: 60 });

check("the television of the wagon has the settings, and the way home", async (game) => {
  const player = new Player(game);
  await player.start();
  await player.rideUntil("the wagon rolling", ({ wagon }) => (wagon?.speed ?? 0) > 1);
  await game.press("television");
  // A finger gets real buttons before the picture. A mouse presses what is on the glass.
  const press = (name: string) => (game.hand === "touch" ? game.pressButton(name) : player.pressDrawn(name));
  await press("Music: off");
  await press("Less movement: Yes");
  const standing = await player.look(1);
  await game.picture("settings on the wagon");
  // With a finger the page is before the whole picture. A mouse has to see it on the glass, past the frame.
  const covered: string[] = [];
  if (game.hand === "mouse") for (const { text, x, y } of standing.buttons) {
    const names = await game.page.evaluate((spot) => window.wholeProbe!.seenAt(spot)?.names ?? [], { x, y });
    if (names.length > 0) covered.push(`${text}, by the ${names[0]}`);
  }
  await press("Go on");
  const rolling = await player.rideUntil("the wagon going on", ({ wagon }) => !wagon?.isPaused && (wagon?.speed ?? 0) > 1);
  await game.press("television");
  // What has only just come up doesn't listen yet.
  await player.look(1);
  await press("Back to the room");
  await player.until("the room", ({ place }) => place === "room", { seconds: 60 });
  const kept = await game.page.evaluate(() => {
    const { music, isStill, onTheWay } = JSON.parse(localStorage.getItem("probably-nothing-2")!);
    return { music, isStill, onTheWay };
  });
  expect({ hadSettings: standing.wagon!.isPaused, stood: standing.wagon!.speed < 0.1, covered, ride: rolling.ride, kept }).toEqual({ covered: [], hadSettings: true, stood: true, ride: "peg", kept: { music: 0, isStill: true, onTheWay: null } });
}, { save: savedAtHall("peg", 4), drawOneOf: 60 });

check("a page closed in the middle of a ride goes on from there", async (game) => {
  const player = new Player(game);
  await player.start();
  const before = await player.rideUntil("the fifth hall", ({ hall }) => hall! >= 5);
  await game.goTo("");
  await player.start("GO ON");
  const after = await player.look(0.5);
  expect({ ride: after.ride, isWhereItWas: after.hall! >= before.hall! - 2 && after.hall! <= before.hall!, completed: after.saved.completed }).toEqual({ ride: "dao", isWhereItWas: true, completed: ["genesis"] });
}, { save: savedAtHall("dao", 5), drawOneOf: 60 });
