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
    caution: "He is a person, so it takes his yes in writing. Without it, SOCK_STANDS_IN tells the other story.",
  },
  fox: {
    keepClearOf: "Their fox: flat orange planes, sharp corners. Ours is round and scribbled on a paper plate. Never beside a box to type in.",
    caution: "It is leaving Consensys by the end of 2026, so ask who can say yes.",
  },
  safe: {
    keepClearOf: "Their square mark, and green on black. Never \"unbreakable\", and nothing about thefts.",
  },
  horse: {
    keepClearOf: "Any pony that is for sale: names, colours, hip pictures, lettering, a pink or rainbow mane. Also their pink unicorn. Never write its first name, which is a coin now.",
    caution: "Their terms are strict: say that she is oatmeal and has one wing.",
  },
  glasses: {
    keepClearOf: "Nothing of theirs: the pictures are for everybody. Never write \"one a day\", which stopped in 2026.",
  },
  wool: {
    keepClearOf: "The Ethereum diamond.",
  },
  scout: {
    keepClearOf: "Their own drawing of their capybara.",
    caution: "The likeliest yes, so ask them first. Ask whether it has a name now.",
  },
  keeper: {
    keepClearOf: "Their name in letters, their corner brackets, and a long stick with a steel cover that swings.",
    caution: "Cheats write to people in their name just now. Ask them before anybody else sees it, and don't post about this toy until it is quiet.",
  },
  aeroplane: {
    keepClearOf: "Their blue circle and their wing. Nothing about rewards, votes, or changing old coins for new.",
  },
  cap: {
    caution: "Its founders are close by. Ask them which account to name, if any.",
  },
  squares: {
    keepClearOf: "Any of theirs: 24 by 24 dots, a mohawk, a cap, a pipe, 3D glasses, blue or green skin, turned a bit to the side.",
    caution: "\"Free\" is their own word: there was a fee for the network. The licence was only seen in a search.",
  },
  ghost: {
    keepClearOf: "Their ghost: purple, one smooth drop, two bare oval eyes.",
  },
  honey: {
    keepClearOf: "Their portraits, and their own post about it, which has a rude word. Never a sum of money. Never spell it the way a certain bear does.",
    caution: "Its page names two accounts, so press both and choose. How they were doing in autumn 2026 was only searched for, not read.",
  },
  dinosaur: {
    keepClearOf: "Their own four, their shapes and their names.",
    caution: "Likely to enjoy it. Ask early.",
  },
  toad: {
    keepClearOf: "A certain sad green frog: no heavy eyelids, no red lips. Draw our own toad all the same.",
    caution: "Its page names no account. Bankless gave @cryptoadzNFT in 2021: look before putting it in.",
  },
  cow: {
    keepClearOf: "Their cow's head in blue.",
    caution: "Its address was taken over for some hours in April 2026: open the link on the day.",
  },
  owl: {
    keepClearOf: "Their owl: round like an O, and purple.",
    caution: "Customers of its cards had their details stolen in November 2026, so an owl that never blinks may be the wrong joke just now. isOn: false takes it away.",
  },
  horn: {
    keepClearOf: "The whole animal. Only ever its horn.",
    caution: "Ask by early February: the festival is on 24 and 25 March 2027.",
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
    keepClearOf: "Their purple, and their P.",
  },
  pieces: {
    keepClearOf: "Their square mark. Never a word on what it earns.",
  },
  tortoise: {
    keepClearOf: "Their mark. Never name the older machine.",
    caution: "The wagon that is most like an advert, so the first to drop.",
  },
  plane: {
    keepClearOf: "Their A, and their red and blue together.",
  },
  owl: {
    keepClearOf: "Their drawn owl: ours is round, brown and knitted.",
    caution: "The owl is their mark, so this one needs a yes in any case. What it says for the owl mask goes for her, too.",
  },
  curtain: {
    keepClearOf: "Their mark, and their green on black.",
  },
};
