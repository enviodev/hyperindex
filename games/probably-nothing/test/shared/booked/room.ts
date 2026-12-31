import type { Booked } from "../booked.ts";

export default {
  seconds: [
    { where: "locks", adds: -1.2, why: "Shorter pauses in the dark: after the lamp has gone out, and before the telephone rings with no wire", isWaiting: true },
    { where: "locks", adds: 1, why: "GM-9 looks at the piggy bank before he says that he said yes once", isWaiting: true },
  ],
  costs: [{ ride: "room", triangles: 8_600, draws: 8, programs: 1 }],
  looks: [
    { ride: "room", what: "A piggy bank on the fridge under the telephone", why: "It has been empty since GM-9 said yes once, and is mended once everybody has been told" },
    { ride: "room", what: "One mended or misplaced thing for every ending that has been seen", why: "The room remembers that it fell, and was built up again" },
    { ride: "room", what: "The poster about the stove hangs 26 cm nearer to the player", why: "Somebody has asked for another one, and it needs the wall beside it" },
    { ride: "room", what: "A large shadow with horns when the lamp is taken, and a paper duck on a thread after it", why: "A start and then a laugh, once, while the telephone rings" },
    { ride: "room", what: "The drawer, the button, the fridge and the calendar stir now and then", why: "Somebody lives in there, and whoever plays may find out" },
  ],
} satisfies Booked;
