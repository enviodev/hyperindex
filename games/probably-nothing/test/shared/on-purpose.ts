import { MASK_STOP } from "../../src/toys/where.ts";
import type { Misplaced } from "./misplaced.ts";

/** What is where it is on purpose. `why` is for whoever asks. */
const ON_PURPOSE: readonly { what: Misplaced["what"]; thing: RegExp; /** The only places where it is, as "genesis 7": in others it is a fault. */ halls?: readonly string[]; why: string }[] = [
  { what: "floats", thing: /^lampBulb$/, why: "Hangs inside of its shade, which hides the wire." },
  { what: "floats", thing: /ride's sights/, halls: ["genesis 3", "dao 5", "dao 6"], why: "A pencil that writes by itself." },
  { what: "floats", thing: /^egg on a computer/, halls: ["genesis 2"], why: "It is tossed out of its pan." },
  { what: "floats", thing: /\(plane,/, halls: ["defi 2", "defi 3"], why: "Arrows clipped to a cord, which is only a line and no thing." },
  { what: "floats", thing: /./, halls: [`${MASK_STOP.ride} ${MASK_STOP.hall}`], why: "The board with the masks hangs there from above." },
  { what: "is in the wagon's way", thing: /./, halls: [`${MASK_STOP.ride} ${MASK_STOP.hall}`], why: "The board with the masks is across the line until somebody has chosen one, and swings out of the way." },
  { what: "floats", thing: /ride's sights/, halls: ["halt 1"], why: "It snows." },
  { what: "is in the wagon's way", thing: /ride's sights/, halls: ["halt 1"], why: "It snows." },
  { what: "is through the wall", thing: /ride's sights/, halls: ["halt 1"], why: "It snows, and a flake may fall into a gap of the wall." },
  { what: "floats", thing: /rubber_duck_toy/, halls: ["halt 2"], why: "It is handed over, and is in the air between two ducks." },
  { what: "floats", thing: /ride's people/, halls: ["peg 7"], why: "They look out of windows, and what they stand on is behind the wall." },
  { what: "floats", thing: /ride's (sights|people)/, halls: ["merge 8"], why: "Bits of paper are thrown into the air, and two of them jump for joy." },
  { what: "floats", thing: /^what the radio says/, halls: ["weekend 5"], why: "Three arcs over a radio, as one draws a sound." },
  { what: "is in another thing", thing: /^one of a million yams/, halls: ["defi 5"], why: "The tag of a shelf hangs before the yams of the job." },
  { what: "floats", thing: /^cloud$/, why: "A cloud of paper." },
  { what: "floats", thing: /^jar|^dust on an old jar/, halls: ["dao 1", "dao 2", "locks 6"], why: "The rim and the coins of a jar of glass, and glass counts as nothing here." },
  { what: "floats", thing: /^jar for a roof of with "ROOF"/, halls: ["peg 1", "peg 3"], why: "The label of a jar of glass, of which only the rims are drawn." },
  { what: "floats", thing: /^jam jar/, halls: ["morning 1", "morning 2", "morning 3", "morning 4", "morning 5"], why: "It is passed on, and is in the air between two ducks." },
  { what: "is through the floor", thing: /^snow on a quiet path/, why: "A drift of snow has its lower half in the floor." },
  { what: "floats", thing: /^with "1 DUCK"/, halls: ["halt 7"], why: "A slip on its way from one duck to the other." },
  { what: "is in the wagon's way", thing: /^shed door/, halls: ["locks 5"], why: "The doors that the job there opens." },
  { what: "is in the wagon's way", thing: /^the switchboard/, halls: ["locks 8"], why: "The wagon stops before it, within reach of its plug, and goes no further." },
  { what: "is in the wagon's way", thing: /^puff \d/, why: "Dust from the wagon itself, when one of its wheels comes off." },
  { what: "is in the wagon's way", thing: /concrete_cat_statue/, why: "Cats sit on the line until they are looked at, and then they trot off." },
  { what: "floats", thing: /^date card$|YOUR MONEY|STOPPED/, why: "Stands a hand's breadth before the arch, or its turned end would be in the wood. Nobody sees it from the side. The notice of the shop hangs like it." },
];

/** Metres into the last hall, from which on there is the wall that the line ends at, with a plate on it. */
const END = 11;
export const isOnPurpose = (wrong: Misplaced, { ride, hall, isLast }: { ride: string; hall: number; isLast: boolean }): boolean =>
  (isLast && wrong.at[2] > END) || ON_PURPOSE.some(({ what, thing, halls }) => what === wrong.what && thing.test(wrong.thing) && (!halls || halls.includes(`${ride} ${hall}`)));
