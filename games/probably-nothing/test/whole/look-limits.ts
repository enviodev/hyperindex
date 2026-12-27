import { MASK_STOP } from "../../src/toys/where.ts";
import type { Hand } from "./driver.ts";
import type { Misplaced, Sign } from "./look-probe.ts";

/**
 * Every limit of the checks of looks, with where it comes from. Measured on 25 December 2026, in the places that were good
 * then. Whoever makes one looser writes why. A bad place is mended, and not let through here.
 */
export const LOOK_LIMITS = {
  /** How sharp the pictures are that show a fault. */
  proofs: 0.5,
  words: {
    /** Pixels that the largest letters on a sign have when it is seen best. The browser's own text is 16, and the smallest of 60 history tags that could be read had 14.8, and the word on a pizza box 12.9. A phone is held nearer: there the box has 8.9, and the drawings in crayon 9.7 to 12.7. */
    sign: { mouse: 12, touch: 8 } satisfies Record<Hand, number>,
    /** Pixels of the letters of what is being said: 46 of 1080, as the Game Accessibility Guidelines ask, or 25 on a phone. The card swings a little, and had 29.6 at its smallest. */
    spoken: { mouse: 29, touch: 24 } satisfies Record<Hand, number>,
    /** The share of a sign that something may hang over, a leaf for instance, where it is seen best. */
    covered: 0.12,
    /** The share of the dates and the tags that something may be in front of. */
    missed: 0.1,
    /** Halls between two places that a sign is looked at from. The wagon needs about two seconds for that. */
    every: 0.25,
  },
  /** The share of a scene that the wagon and GM-9 may be in front of where the wagon stops for it. On an upright phone the view turns to a scene on the left, and more of the desk comes with it. */
  behindWagon: { mouse: 0.1, touch: 0.25 } satisfies Record<Hand, number>,
  /** Pixels of a phone that a finger needs. */
  finger: 44,
  /** Shares of a picture, and brightnesses from 0 to 255. In 22 good pictures of a ride at the lowest quality: nothing burnt out, 0.024 black, 86 to 154 of contrast, 0.02 of one colour. */
  picture: { burntOut: 0.04, black: 0.25, contrast: 60, oneColor: 0.15 },
  /** The shares of a picture that sunlight is in, on average over every fourth hall of a ride. The quiet ones had 0.11 to 0.2, the others 0.17 to 0.3 and the morning 0.29. A ride whose limit is missed has become flat: `beamOf` in src/world/sunbeams.ts says how wide a beam each hall lets in. */
  sunlit: { usual: 0.13, quiet: 0.07, morning: 0.2 },
  /** The share of the edges that go in stairs, on average over the pictures of a ride, for a single one says little. Drawn well it was 0.09 with a mouse and 0.05 on a phone, and 0.17 with every second pixel left out. */
  stairs: 0.13,
  /** Changes to and fro in one second. WCAG 2.3.1 allows three, our own rule one. */
  flashes: 1,
  /** In an ending something enormous goes past a bright wall, there and back, and in a narrow picture that is all of a quarter. WCAG 2.3.1 allows three. */
  flashesInEndings: 2,
  /** The same where the wagon stands, for changes that are too small for a flash: of a hundredth, where a good hall changes by less than half of that, and as often in one second. A leaf that sways does it once or twice. */
  flickers: { change: 0.01, most: 2 },
  /** What one picture may cost, at any quality: a better one has more light, and not more things. With a mouse a third more than the dearest place, which is the room once somebody has ridden four rides: 376 draw calls, 146 textures, 430 geometries and 133 shaders. A phone gets hot, so there it is a tenth more than the dearest was, which had 321 draw calls and 1,142,524 triangles. */
  costs: {
    mouse: { drawCalls: 500, triangles: 1_300_000, textures: 195, geometries: 575, shaders: 175 },
    touch: { drawCalls: 355, triangles: 1_260_000, textures: 125, geometries: 480, shaders: 175 },
  } satisfies Record<Hand, object>,
  /** What may still be there after a ride that wasn't before it, on average over the rounds, once everything has been made that is kept. */
  growth: { geometries: 0.5, textures: 0.5, shaders: 0, megabytes: 3 },
  /** Seconds that everything takes to come over an ordinary line, 10 Mbit/s. It was 0.03 for the first screen, with 40 kB, and 2.4 for the first ride, with 3.05 MB. */
  loading: { firstScreen: 0.5, firstRide: 4 },
};

const lettersOf = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
/** Whether a sign is the card with this on it. Where its lines break is the card's affair, and whose words they are is written smaller, on a badge. */
export const isCardOf = ({ isSpoken, text }: Sign, saying: string): boolean => isSpoken && lettersOf(saying).includes(lettersOf(text));
/** Why nobody can read what is being said. Nothing, if they can. */
export const wrongWithCard = ({ outside, smallest, covered, by }: Sign, hand: Hand): string[] => {
  const least = LOOK_LIMITS.words.spoken[hand];
  return [
    ...(outside > 0 ? ["hangs over the edge of the picture"] : []),
    ...(smallest < least ? [`has letters of ${smallest.toFixed(1)} pixels, and needs ${least}`] : []),
    ...(covered > 0 ? [`is behind "${by}"`] : []),
  ];
};

/** What is where it is on purpose. `why` is for whoever asks. */
export const ON_PURPOSE: readonly { what: Misplaced["what"]; thing: RegExp; /** The only places where it is, as "genesis 7": in others it is a fault. */ halls?: readonly string[]; why: string }[] = [
  { what: "floats", thing: /^lampBulb$/, why: "Hangs inside of its shade, which hides the wire." },
  { what: "floats", thing: /ride's sights/, halls: ["genesis 7", "dao 21", "dao 23"], why: "A pencil that writes by itself." },
  { what: "floats", thing: /\(plane,/, halls: ["defi 9", "defi 10"], why: "Arrows clipped to a cord, which is only a line and no thing." },
  { what: "floats", thing: /./, halls: [`${MASK_STOP.ride} ${MASK_STOP.hall}`], why: "The board with the masks hangs there from above." },
  { what: "is in the wagon's way", thing: /./, halls: [`${MASK_STOP.ride} ${MASK_STOP.hall}`], why: "The board with the masks is across the line until somebody has chosen one, and swings out of the way." },
  { what: "floats", thing: /ride's sights/, halls: ["halt 1"], why: "It snows." },
  { what: "is in the wagon's way", thing: /ride's sights/, halls: ["halt 1"], why: "It snows." },
  { what: "floats", thing: /ride's (sights|people)/, halls: ["merge 40"], why: "Bits of paper are thrown into the air, and two of them jump for joy." },
  { what: "floats", thing: /^what the radio says/, halls: ["weekend 34"], why: "Three arcs over a radio, as one draws a sound." },
  { what: "floats", thing: /^front of pyjamas/, why: "Buttoned over the belly of a duck, which breathes under it." },
  { what: "is in another thing", thing: /^one of a million yams/, halls: ["defi 13"], why: "The tag of a shelf hangs before the yams of the job." },
  { what: "floats", thing: /^cloud$/, why: "A cloud of paper." },
  { what: "floats", thing: /^jar/, halls: ["dao 8"], why: "The rim and the coins of a jar of glass, and glass counts as nothing here." },
  { what: "is through the wall", thing: /^long arm/, why: "Somebody unseen behind the wall reaches in: see src/ride/sights/long-arm.ts." },
  { what: "is through the wall", thing: /^jam jar/, halls: ["morning 2"], why: "The arm that reaches through the wall takes it along." },
  { what: "floats", thing: /^jam jar/, halls: ["morning 3", "morning 4", "morning 5", "morning 6", "morning 7", "morning 8"], why: "It is passed on, and is in the air between two hands." },
  { what: "is through the floor", thing: /^snow on a quiet path/, why: "A drift of snow has its lower half in the floor." },
  { what: "is through the wall", thing: /ride's sights/, halls: ["genesis 3"], why: "The pizzas, and what is paid for them, go in and out by the arm that reaches through the wall." },
  { what: "is in the wagon's way", thing: /^shed door/, halls: ["locks 19"], why: "The doors that the job there opens." },
  { what: "is in the wagon's way", thing: /^puff \d/, why: "Dust from the wagon itself, when one of its wheels comes off." },
  { what: "is in the wagon's way", thing: /concrete_cat_statue/, why: "Cats sit on the line until they are looked at, and then they trot off." },
  { what: "floats", thing: /^date card$|YOUR MONEY IS ON ITS WAY/, why: "Stands a hand's breadth before the arch, or its turned end would be in the wood. Nobody sees it from the side. The notice of the shop hangs like it." },
];

/** Halls that are dark or all one colour because that is the point of them: whether a hall is one. */
export const DARK_ON_PURPOSE: Partial<Record<string, (hall: number) => boolean>> = {
  // There is only the torch to work by.
  locks: () => true,
  // The dark room.
  letters: (hall) => hall >= 39,
};
