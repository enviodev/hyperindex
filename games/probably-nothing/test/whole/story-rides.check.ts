import { expect } from "vitest";
import { check } from "./check.ts";
import { isAsked } from "../../src/story/script.ts";
import { Player, RIDES, savedBefore } from "./story.ts";

/** Where somebody comes to after a ride: into the room only where something is told there, and otherwise straight into the next ride. */
const afterRide = (ride: (typeof RIDES)[number]): string => {
  const next = RIDES[RIDES.indexOf(ride) + 1];
  return next === undefined || next === "letters" || next === "locks" || isAsked(next) ? "room" : next;
};
/** To the end of the line and on, by what is lit and with the lamp. */
for (const ride of RIDES) {
  check(`the whole ride ${ride}`, async (game) => {
    const player = new Player(game);
    await player.start();
    const began = await player.leaveRoom();
    await player.rideToTheEnd();
    const isElsewhere = ({ place, ride: now }: { place: string; ride: string | null }) => place === "room" || (place === "ride" && now !== ride);
    const home = await player.until("what comes after it", isElsewhere, { seconds: 60 });
    expect({ rode: began.ride, after: home.ride ?? home.place, completed: home.saved.completed, wasByHand: home.saved.byHand.some((job) => job.startsWith(`${ride}-`)) }).toEqual({ rode: ride, after: afterRide(ride), completed: RIDES.slice(0, RIDES.indexOf(ride) + 1), wasByHand: true });
  }, { save: savedBefore(ride), drawOneOf: 60 });
}
