import { STAGE_LEVELS } from "../../../src/ride/extras/stage-light.ts";
import type { RideId } from "../../../src/together/rides.ts";
import type { Booked } from "../booked.ts";

const lampsOver = Object.entries(STAGE_LEVELS).flatMap(([ride, levels]) => Object.keys(levels).map((place) => ({ ride: ride as RideId, hall: Number(place.split(" ")[0]), what: `a lamp over the scene on the ${place.split(" ")[1]}`, why: "It could not be made out in the dark." })));
/** A lamp over a scene is some numbers more for a shader that is there already, and the dust draws with specks that it had. Nobody waits for any of it. */
export default {
  looks: [
    ...lampsOver,
    { ride: "merge", hall: 6, what: "the lamps go down and come back, and are never out", why: "The hall holds its breath. Nobody had switched the notebook off." },
    { ride: "head", hall: 3, what: "for a moment the dust is an egg", why: "Something to have seen." },
    { ride: "morning", hall: 7, what: "for a moment the dust is a duck", why: "Something to have seen." },
    { ride: "peg", what: "$1 NOW on the dials, in large letters", why: "ONE DOLLAR and NOW were gone before anybody had read them." },
    { ride: "weekend", what: "$1 NOW on the dials, and larger notices on the shutters", why: "They were gone before anybody had read them." },
    { ride: "halt", hall: 2, what: "the paper about the money hangs up on the arch and is larger", why: "On a phone it was out of the picture before anybody had read it." },
    { ride: "halt", hall: 5, what: "the paper about lunch hangs up on the arch and is larger", why: "On a phone it was out of the picture before anybody had read it." },
    { ride: "halt", what: "suitcases roll at their own pace, jump at the joints, and come and go little by little", why: "They were there all of a sudden, and suddenly gone." },
  ],
} satisfies Booked;
