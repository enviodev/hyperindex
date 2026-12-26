import { expect } from "vitest";
import { MORNING } from "../../src/story/script.ts";
import { check } from "./check.ts";
import { Player, RIDES, savedBefore } from "./story.ts";

const inRoom = async (player: Player) => {
  await player.start();
  await player.until("the room", ({ place, things }) => place === "room" && things.length > 0);
  await player.look(3);
};

check("the toys in the room: one that lies about, the chest and the small mirror", async (game) => {
  const player = new Player(game);
  await inRoom(player);
  await game.press("toy-drive");
  await player.pressDrawn("Its card");
  const card = await player.cardInFront();
  await game.pressButton("Close the card");
  await player.pressDrawn("Put it back");
  const isPutDown = ({ buttons }: { buttons: object[] }) => buttons.length === 0;
  await player.until("the toy where it was", isPutDown);
  await game.press("toy-chest");
  await player.until("the tray out of the chest", ({ buttons }) => buttons.some(({ text }) => text === "Shut the chest"));
  const tray = await player.look(1);
  await player.pressDrawn(tray.buttons.find(({ text }) => text !== "Shut the chest")!.text);
  await player.pressDrawn("Put it back");
  await player.pressDrawn("Shut the chest");
  await player.until("the chest shut", isPutDown);
  // The tray is still on its way back.
  await player.until("the small mirror within reach", ({ things }) => things.some(({ id }) => id === "mirror"));
  await game.press("mirror");
  await player.pressDrawn("mask cow");
  await player.look(1);
  await player.pressDrawn("That's me");
  const end = await player.until("the mirror on its nail", isPutDown);
  expect({ card, inChest: tray.buttons.length - 1, toys: end.saved.toys, worn: end.saved.worn }).toEqual({ card: "drive", inChest: 2, toys: ["sock", "fox", "drive"], worn: "cow" });
}, { save: savedBefore("dao", { toys: ["sock", "fox"], worn: "ghost" }), drawOneOf: 60 });

check("the telephone book, from its nail to the ride over what was asked", async (game) => {
  const player = new Player(game);
  await inRoom(player);
  await game.press("phone-book");
  await player.pressDrawn("Pepe");
  const events = await player.until("what can be counted", ({ buttons }) => buttons.some(({ text }) => text === "Back"));
  await player.pressDrawn(events.buttons[0]!.text);
  const ride = await player.until("the ride there", ({ place }) => place === "ride", { seconds: 90 });
  await player.look(4);
  expect({ ride: ride.ride, canBeCounted: events.buttons.length > 1 }).toEqual({ ride: "dyor", canBeCounted: true });
}, { save: savedBefore("dao"), drawOneOf: 60 });

check("the television in the room: settings, and all the rides from the start", async (game) => {
  const player = new Player(game);
  await inRoom(player);
  await game.press("terminal");
  await player.pressDrawn("Settings");
  const press = (name: string) => (game.hand === "touch" ? game.pressButton(name) : player.pressDrawn(name));
  await press("Subtitles: No");
  await press("Back");
  await player.pressDrawn("From the start");
  await player.pressDrawn("Yes, from the start");
  await player.until("the room from the start", ({ place, saved }) => place === "room" && saved.completed.length === 0, { seconds: 60 });
  const kept = await game.page.evaluate(() => {
    const { cueCard, completed, cards } = JSON.parse(localStorage.getItem("probably-nothing-2")!);
    return { cueCard, completed, cards };
  });
  expect(kept).toEqual({ cueCard: false, completed: [], cards: ["cats"] });
}, { save: savedBefore("peg", { cards: ["cats"] }), drawOneOf: 60 });

/** The way of a new player, by nothing but what is lit. Nothing falls down on it. */
check("a new player gets from the first screen to the end of the second ride", async (game) => {
  const player = new Player(game);
  await player.start(/START/);
  const first = await player.leaveRoom();
  await player.rideToTheEnd();
  await player.until("the room after the first ride", ({ place }) => place === "room", { seconds: 60 });
  const second = await player.leaveRoom();
  await player.rideToTheEnd();
  const { saved } = await player.until("the room after the second ride", ({ place }) => place === "room", { seconds: 60 });
  expect({ rides: [first.ride, second.ride], completed: saved.completed, answered: saved.answered, cards: saved.cards }).toEqual({ rides: ["genesis", "dao"], completed: ["genesis", "dao"], answered: ["dao"], cards: [] });
}, { drawOneOf: 60 });

/** Every other room between two rides, with everything that is told there and the question for the wooden machine. */
for (const ride of RIDES.slice(2, -1)) {
  check(`the room before the ride ${ride}, from the telephone to the door`, async (game) => {
    const player = new Player(game);
    await player.start();
    const out = await player.leaveRoom();
    expect({ ride: out.ride, answered: out.saved.answered.includes(ride) }).toEqual({ ride, answered: true });
  }, { save: savedBefore(ride, { answered: (savedBefore(ride) as { completed: string[] }).completed, heard: ["wake", "first-card", "back-up", "on-the-string", "brief-genesis"] }), drawOneOf: 60 });
}

check("the last morning's room: the Helpline asks how it can help, and the door is open", async (game) => {
  const player = new Player(game);
  await player.start();
  const { ride, said } = await player.leaveRoom();
  // A long line is shown a sentence at a time.
  expect({ ride, helpline: said.filter(({ who }) => who === "helpline").map(({ text }) => text).join(" ") }).toEqual({ ride: "head", helpline: MORNING.call.filter(([who]) => who === "helpline").map(([, text]) => text).join(" ") });
}, { save: savedBefore("morning"), drawOneOf: 60 });
