import { expect } from "vitest";
import { check } from "./check.ts";
import { Player, RIDES, savedBefore } from "./story.ts";

/** From the room through the door to the end of the line and back, by what is lit and with the lamp. */
for (const ride of RIDES) {
  check(`the whole ride ${ride}`, async (game) => {
    const player = new Player(game);
    await player.start();
    const began = await player.leaveRoom();
    await player.rideToTheEnd();
    const home = await player.until("the room after it", ({ place }) => place === "room", { seconds: 60 });
    expect({ rode: began.ride, completed: home.saved.completed, wasByHand: home.saved.byHand.some((job) => job.startsWith(`${ride}-`)) }).toEqual({ rode: ride, completed: RIDES.slice(0, RIDES.indexOf(ride) + 1), wasByHand: true });
  }, { save: savedBefore(ride), drawOneOf: 60 });
}
