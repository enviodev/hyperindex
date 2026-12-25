import type { LoadId } from "../ride/other-train-loads.ts";
import type { PlaythingId } from "./masks.ts";

// For whoever builds, draws or asks. Only scripts/check-release.ts reads it, so none of it is in the game that players download.

export interface BeforeAsking {
  /** What of theirs a model or a drawing must not look like. */
  keepClearOf?: string;
  /** What to know before asking, or before showing it. */
  caution?: string;
}

export const BEFORE_ASKING: Partial<Record<PlaythingId, BeforeAsking>> = {
  sock: {
    caution: "He is a person, so it takes his yes in writing. Without it, SOCK_STANDS_IN leaves him out.",
  },
  fox: {
    keepClearOf: "Their drawing itself: the facets are ours, not traced. Never beside a box to type in.",
    caution: "The flat orange facets are their mark, and they want to be asked in writing: https://metamask.com/terms-of-use . It is leaving Consensys by the end of 2026, so ask who can say yes.",
  },
  kitten: {
    keepClearOf: "Any one of their cats: ours have stripes of their own. Each of theirs belongs to somebody.",
    caution: "Their terms would not open. Look at the account @CryptoKitties before naming it.",
  },
  safe: {
    keepClearOf: "Their black brackets with a dot, and their lettering: https://safefoundation.org/trademark . Never \"unbreakable\", and nothing about thefts.",
  },
  horse: {
    keepClearOf: "Their sign: the head by itself from the side, and the star in the mane. Also any pony that is for sale: no lashes, no picture on the hip, no comb, and never the word pony. Never write its first name, which is a coin now.",
    caution: "She is pink like theirs, on purpose, so it needs their yes. Their page about it would not open.",
  },
  glasses: {
    keepClearOf: "Nothing of theirs: the pictures are for everybody. Never write \"one a day\", which stopped in 2026.",
  },
  keeper: {
    keepClearOf: "Their name and their corner brackets on the toy itself.",
    caution: "It is recognised as theirs, and their terms forbid that without a yes: https://shop.ledger.com/pages/website-terms-of-use . If they say no: isOn: false, and nothing that looks like it. Cheats write to people in their name just now, so never a picture of it by itself in our own posts.",
  },
  cap: {
    caution: "Its founders are close by. Ask them which account to name, if any.",
  },
  squares: {
    keepClearOf: "Every one of theirs: this face was compared with all 10,000, and the nearest differs in 86 dots.",
    caution: "Each owner has the rights to his own. The licence would not open: https://licenseterms.cryptopunks.app/ .",
  },
  ghost: {
    keepClearOf: "Their drawing: theirs leans to one side and trails off, ours stands upright. Never their lettering.",
    caution: "They count the name, the ghost and the colours as their marks: https://phantom.com/terms . It takes their yes.",
  },
  toad: {
    keepClearOf: "Nothing of theirs: the pictures are for everybody. Never number 1, which smokes.",
    caution: "Its page names no account. Bankless gave @cryptoadzNFT in 2021: look before putting it in.",
  },
  cow: {
    keepClearOf: "Their drawing itself: the outline is ours, with round horns and a nose.",
    caution: "Their kit is on https://cow.fi/ . Its address was taken over for some hours in April 2026: open the link on the day.",
  },
};

/** The same for what the other train carries. */
export const BEFORE_ASKING_FOR_LOADS: Record<LoadId, BeforeAsking> = {
  sushi: {
    keepClearOf: "Their sword and their K, and the pink and blue roll of the sushi shop.",
  },
  judge: {
    keepClearOf: "Their K of triangles, and the dog from the internet.",
  },
  passenger: {
    keepClearOf: "Their P. The violet is close to theirs, on purpose.",
  },
  pieces: {
    keepClearOf: "Their square mark. Never a word on what it earns.",
  },
  plane: {
    keepClearOf: "Their A. The red and the blue are theirs, on purpose.",
  },
  owl: {
    keepClearOf: "Their owl in the letter O: ours is a whole one, and stands beside the name.",
    caution: "The owl is their mark, so it needs their yes: https://www.gnosis.io/press . Customers of its cards had their details stolen in November 2026, so \"she sees everything\" may be the wrong joke just now. isOn: false takes it away.",
  },
  curtain: {
    keepClearOf: "Their mark, and their lettering. The green on black is theirs, on purpose. Never like a real passport of any country.",
  },
};
