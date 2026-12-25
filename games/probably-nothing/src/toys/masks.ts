import { OFFICIAL } from "./official.ts";
import type { Plaything } from "./plaything.ts";
import { type ToyId, toyOf, TOYS } from "./toys.ts";
import type { MASK_IDS } from "./where.ts";

// What hangs on the hooks of the dressing-up corner: `MASK_STOP` in where.ts says where that is.

/** Some lie about by themselves too. They are one thing, with one card. */
type FoundElsewhere = Extract<ToyId, "fox" | "nobody">;
export type MaskId = (typeof MASK_IDS)[number];
export type Mask = Plaything<MaskId>;
/** Whatever can be held, has a card and is shown to somebody. */
export type PlaythingId = ToyId | MaskId;

const CHECKED = "2026-12-25";
const alsoAToy = (id: FoundElsewhere): Mask => ({ ...toyOf(id), id });

/** In the order of the hooks. The first is for whoever doesn't want one, so that nobody is held up. */
export const MASKS: readonly Mask[] = [
  {
    id: "me",
    name: "Just me",
    looks: "A hook with only a small round mirror on a string. Whoever looks in sees their own face.",
    trick: "The duck comes very close and looks at you.",
    card: {
      title: "Just me",
      story: "I tried them all. Then I came as me. That was the best one.",
      really: "In 2021 many people used a drawing as their face online. You never had to.",
      drawing: "A round mirror on a string. In it is a bare, smiling face. A duck looks in too.",
    },
    share: [
      "I tried on every mask and came as me.",
      "I looked at all the masks. I like my own face best.",
      "My mask is my face. It's the only one that fits.",
      "Everybody came as somebody else. I came as me.",
    ],
    nod: {
      kind: "nobody",
      sources: ["https://cointelegraph.com/learn/what-are-nft-profile-pictures"],
      checked: CHECKED,
      why: "Nobody is meant.",
    },
    isOn: true,
  },
  alsoAToy("fox"),
  {
    id: "glasses",
    name: "Nouns glasses",
    looks: "A mask: square red glasses made of big dots. Each glass is half white and half black.",
    trick: "The duck gets the same ones.",
    card: {
      title: "Nouns glasses",
      story: "These glasses belong to everybody. You can put them on anything. I put them on the duck.",
      really: "Nouns gives its pictures to everybody (CC0). Anyone may use them for anything.",
      drawing: "Large square red glasses. Each glass is half white and half black. Under them a cat and a duck wear the same ones.",
    },
    share: [
      "These square glasses belong to everybody. They look good on the duck.",
      "I found your glasses. They're everybody's, so they're yours.",
      "I put square red glasses on a duck.",
      "Square red glasses. Now everything has corners.",
    ],
    nod: {
      kind: "company",
      official: OFFICIAL.nouns,
      isTagged: true,
      sources: ["https://nouns.world/", "https://opensea.io/blog/articles/nouns"],
      checked: CHECKED,
    },
    isOn: true,
  },
  alsoAToy("nobody"),
  {
    id: "squares",
    name: "A CryptoPunk",
    looks: "A small face made of 24 by 24 beads on a blue-grey board. It has a red woolly hat and looks a little to the right.",
    trick: "For a moment the whole mirror is made of beads.",
    card: {
      title: "A CryptoPunk",
      story: "There were ten thousand small faces. They were free. Now some hang in a museum. I made this one out of beads.",
      really: "In June 2017 two artists gave away the CryptoPunks. After eight days all were taken. In 2025 a museum in New York took in eight. This face is none of the ten thousand.",
      drawing: "A small face made of dots, in a red woolly hat, in a gold frame. It says free. A duck looks at it.",
    },
    share: [
      "My face is made of beads today. It took all afternoon.",
      "I'm made of dots. You can count them.",
      "I look best from the other side of the room.",
      "Twenty-four dots wide, and one woolly hat.",
    ],
    nod: {
      kind: "company",
      official: OFFICIAL.cryptopunks,
      isTagged: true,
      sources: ["https://www.larvalabs.com/cryptopunks", "https://techcrunch.com/?p=2134079", "https://www.theblock.co/post/383446/"],
      checked: CHECKED,
    },
    isOn: true,
  },
  {
    id: "ghost",
    name: "The Phantom ghost",
    looks: "A smooth white ghost on a round purple board, with two tall dark eyes and three waves for feet.",
    trick: "It says boo once and floats up a bit.",
    card: {
      title: "The Phantom ghost",
      story: "Boo. This ghost is friendly. It carries your coins and pictures.",
      really: "Phantom is a wallet for coins and pictures that began on Solana. A ghost is its sign.",
      drawing: "A smooth white ghost on purple. A duck in the same mask says boo.",
    },
    share: [
      "Boo. It's only me.",
      "I'm a friendly ghost today. I only say boo once.",
      "I said boo to a duck. She said nothing.",
      "I put on a ghost and floated up a bit.",
    ],
    nod: {
      kind: "company",
      official: OFFICIAL.phantom,
      isTagged: true,
      sources: ["https://phantom.com/", "https://phantom.com/terms", "https://techcrunch.com/2024/02/13/solana-crypto-wallet-phantom-userbase/"],
      checked: CHECKED,
    },
    isOn: true,
  },
  {
    id: "toad",
    name: "A CrypToad",
    looks: "A wide flat orange toad made of beads, with its belly on the ground and a mouth from side to side.",
    trick: "It croaks, and the duck croaks back.",
    card: {
      title: "A CrypToad",
      story: "This toad belongs to everybody. You may copy him. So I did.",
      really: "The artist of the CrypToadz gave them to everybody in 2021. Anyone may use them for anything. This is number 2.",
      drawing: "A wide orange toad made of dots, its belly on the ground. The toad says croak, and a duck says it back.",
    },
    share: [
      "I'm a toad. You can be the same toad. Anybody can.",
      "I croaked, and the duck croaked back.",
      "This toad belongs to everybody. Today he's on my face.",
      "I copied a toad. That's allowed.",
    ],
    nod: {
      kind: "company",
      official: OFFICIAL.cryptoadz,
      isTagged: true,
      sources: ["https://www.bankless.com/croak-an-intro-to-cryptoadz-", "https://opensea.io/collection/cryptoadz-by-gremplin/overview"],
      checked: CHECKED,
    },
    isOn: true,
  },
  {
    id: "cow",
    name: "The CoW Swap cow",
    looks: "A cream cow's head on a dark disc, with two horns, two ears and two dark dots for eyes. It is narrow at the nose.",
    trick: "You and the duck swap masks. Moo.",
    card: {
      title: "The CoW Swap cow",
      story: "I had what the duck wanted. The duck had what I wanted. So we swapped.",
      really: "CoW Swap is a place to swap coins. It looks for two people who each have what the other one wants, and lets them swap.",
      drawing: "A cream cow's head on black. A duck in the same mask says moo.",
    },
    share: [
      "I wanted the duck's mask. The duck wanted mine. So we swapped.",
      "I swapped with a duck. Now we both have what we wanted. Moo.",
      "I had a yam and wanted a lemon. The duck had a lemon. Moo.",
      "I'm a cow today. The duck is, too.",
    ],
    nod: {
      kind: "company",
      official: OFFICIAL.cowSwap,
      isTagged: true,
      sources: ["https://cow.fi/learn/what-are-cows-on-cow-swap"],
      checked: CHECKED,
    },
    isOn: true,
  },
];
export const maskOf = (id: MaskId): Mask => MASKS.find((mask) => mask.id === id)!;
/** Everything that can be held up, once each: some masks lie about as toys too. */
export const FOUND: readonly Plaything<PlaythingId>[] = [...TOYS, ...MASKS.filter((mask) => !TOYS.some(({ id }) => id === mask.id))];
