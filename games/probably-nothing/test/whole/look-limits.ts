import type { Hand } from "./driver.ts";
import type { Misplaced } from "./look-probe.ts";

/**
 * Every limit of the checks of looks, with where it comes from. Measured on 25 December 2026, in the places that were good
 * then. Whoever makes one looser writes why. A bad place is mended, and not let through here.
 */
export const LOOK_LIMITS = {
  /** How sharp the pictures are that show a fault. */
  proofs: 0.5,
  words: {
    /** Pixels that the largest letters on a sign have when it is seen best. The browser's own text is 16, and the smallest of 60 history tags that could be read had 14.8. */
    sign: 14,
    /** Pixels of the letters of what is being said: 46 of 1080, as the Game Accessibility Guidelines ask, or 25 on a phone. Half a pixel is lost in counting. */
    spoken: { mouse: 30, touch: 24.5 } satisfies Record<Hand, number>,
    /** The share of a sign that something may hang over, a leaf for instance, where it is seen best. */
    covered: 0.12,
    /** Halls between two places that a sign is looked at from. The wagon needs about two seconds for that. */
    every: 0.25,
  },
  /** Pixels of a phone that a finger needs. */
  finger: 44,
  /** Shares of a picture, and brightnesses from 0 to 255. */
  picture: { burntOut: 0.04, black: 0.25, contrast: 60, oneColor: 0.3, stairs: 0.08 },
  /** Changes to and fro in one second. WCAG 2.3.1 allows three, our own rule one. */
  flashes: 1,
  /** What one picture may cost, by quality. */
  costs: { low: { drawCalls: 450, triangles: 1_500_000, textures: 220, geometries: 900, shaders: 160 } },
  /** What may still be there after a ride that wasn't before it, on average over the rounds, once everything has been made that is kept. */
  growth: { geometries: 1, textures: 1, shaders: 0, megabytes: 3 },
  /** Seconds that the bytes take over 10 Mbit/s, an ordinary line. Half of what a player may wait: the other half is for the machine. */
  loading: { firstScreen: 1, firstRide: 5 },
  /** Megabytes, for everything up to the first ride. A whole play may have 25. */
  loaded: 12,
};

/** What is where it is on purpose. `why` is for whoever asks. */
export const ON_PURPOSE: readonly { what: Misplaced["what"]; thing: RegExp; /** The only places where it is, as "genesis 7": in others it is a fault. */ halls?: readonly string[]; why: string }[] = [
  { what: "floats", thing: /^lampBulb$/, why: "Hangs inside of its shade, which hides the wire." },
  { what: "floats", thing: /ride's sights/, halls: ["genesis 7", "dao 21", "dao 23"], why: "A pencil that writes by itself." },
  { what: "floats", thing: /^date card$/, why: "Stands a hand's breadth before the arch, or its turned end would be in the wood. Nobody sees it from the side." },
];

/** Halls that are dark or all one colour because that is the point of them: whether a hall is one. */
export const DARK_ON_PURPOSE: Partial<Record<string, (hall: number) => boolean>> = {
  // There is only the torch to work by.
  locks: () => true,
  // The dark room.
  letters: (hall) => hall >= 39,
};
