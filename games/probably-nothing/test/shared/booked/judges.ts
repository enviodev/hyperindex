import type { Booked } from "../booked.ts";

const PALE = "Its ink had less contrast with its ground than small letters need, which is 4.5 to 1.";
const RED = { what: "red words on prints, a shade deeper", why: PALE };
const BLUE = { what: "blue words in crayon, a shade darker", why: PALE };
const TITLES = { what: "the titles of the books over the arches: white on dark ones, darker plum on pale ones", why: PALE };
const STAMP = { what: "the 140 on the stamp of the envelope, darker, and its small letters a little larger", why: `${PALE} And they were just too small.` };

export default {
  looks: [
    { ride: "genesis", hall: 1, what: "the word PIZZA on the lid of the box", why: PALE },
    { ride: "genesis", what: "what is written on the pizza box to be taken", why: PALE },
    ...(["genesis", "dao", "defi", "halt"] as const).map((ride) => ({ ride, ...RED })),
    ...(["genesis", "kitties"] as const).map((ride) => ({ ride, ...BLUE })),
    { ride: "morning", what: "gm and gn on the mug, a darker red", why: PALE },
    ...(["defi", "weekend"] as const).map((ride) => ({ ride, ...TITLES })),
    ...(["defi", "halt", "weekend", "locks"] as const).map((ride) => ({ ride, ...STAMP })),
    { ride: "halt", what: "the price on the worn bill, 1 DUCK", why: PALE },
    { ride: "weekend", what: "OPEN on the door of the bank", why: PALE },
    ...(["peg", "weekend"] as const).map((ride) => ({ ride, what: "the word NOW on the dials, larger", why: "It had 6 pixels on a phone, and 8 can be read." })),
  ],
} satisfies Booked;
