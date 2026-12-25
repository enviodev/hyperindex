import type { RideId } from "../together/lamp-list.ts";

// Everything the child lost along the line, and every word about it. The scripts read this list without a page, so nothing here may load a picture or a shape.

/** Also its address, so it is never used again for something else. */
export type ToyId = "sock" | "fox" | "safe" | "horse" | "shoes" | "glasses" | "wool" | "scout" | "mug" | "nobody" | "cube" | "drive" | "cap";

export interface Toy {
  id: ToyId;
  name: string;
  /** Halls are counted from the first. In the room it turns up after that ride. */
  at: { ride: RideId; hall: number; on: "floor" | "nail" | "shelf" | "crate" } | { room: "door" | "cushion" | "rug" | "television"; after: RideId };
  weight: "light" | "heavy";
  /** `faces` is the way the secret looks, one long, from the middle of a toy that faces +z. `says` is for whoever cannot see it. */
  secret: { faces: readonly [x: number, y: number, z: number]; says: string };
  /** `drawing` says what to draw, and is read to whoever cannot see it. */
  card: { title: string; story: string; really: string; drawing: string };
  /** What goes with the link when somebody shows it. */
  share: string;
  isMask?: true;
  nod: {
    to: string;
    kind: "nobody" | "company" | "person";
    sources: readonly string[];
    /** The day the sources were last read. */
    checked: string;
    /** Who said yes and when, or why nobody has to be asked. Null while a yes is missing. */
    yes: string | null;
  };
  /** Off, it is gone from the ride, the shelf, the pages and the count. */
  isOn: boolean;
}

/** True tells the sock's other story, without the person. Two objects would then name one shop, so the horse stops naming it. */
const SOCK_STANDS_IN = false;
const CHECKED = "2026-12-25";

const SOCK = { id: "sock", at: { ride: "genesis", hall: 12, on: "floor" }, weight: "light", isOn: true } as const;
const HIS_SOCK: Toy = {
  ...SOCK,
  name: "the sock with the hole",
  secret: { faces: [0, 0, -1], says: "Your finger comes out of the hole and waves. A second sock is folded in the top. Its tag says: the same one again." },
  card: {
    title: "This sock is finished.",
    story: "Somebody wrote a whole page about packing socks. He said buy lots of the same one, then a hole doesn't matter. This one got a hole. He was right. It doesn't matter.",
    really: "In 2022 one of the inventors of Ethereum wrote a packing guide, with a whole part about socks. In January 2026 he went to a conference with a hole in one.",
    drawing: "A fat grey sock with a red heel, standing up by itself. A finger waves out of a hole in its toe. Beside it is a hill of socks that are all the same.",
  },
  share: "I found a sock with a hole in it. There's a whole plan behind it.",
  nod: {
    to: "Vitalik Buterin",
    kind: "person",
    sources: ["https://vitalik.eth.limo/general/2022/06/20/backpack.html", "https://www.tribuneindia.com/news/trending/why-did-this-millionaires-sock-draw-more-attention-than-billion-dollar-crypto-conversations-in-thailand/"],
    checked: CHECKED,
    yes: null,
  },
};
const SOCK_WITH_A_SLOT: Toy = {
  ...SOCK,
  name: "the sock with the slot",
  secret: { faces: [0, 0, -1], says: "The hole in the toe is a slot for coins. A tag in the top says: one of a pair." },
  card: {
    title: "One of a pair.",
    story: "You could send for these socks with a coin. Then the coin was gone and you had socks. This is one. I don't know who has the other one.",
    really: "In 2019 Uniswap made 500 coins. Each could be swapped for one real pair of socks, and then the coin was destroyed.",
    drawing: "One fat grey sock with a red heel and a slot in its toe. A coin is halfway in. Beside it is the dotted shape of another sock, and a question mark.",
  },
  share: "I found one sock. It has a slot for coins.",
  nod: { to: "Uniswap", kind: "company", sources: ["https://defiprime.com/unisocks-explained"], checked: CHECKED, yes: null },
};

const HORSE: Toy = {
  id: "horse",
  name: "the nearly unicorn",
  at: { ride: "defi", hall: 7, on: "crate" },
  weight: "light",
  secret: { faces: [0, 0, -1], says: "On this side there is no wing. There is a dotted line, and: wing goes here." },
  card: {
    title: "It couldn't decide.",
    story: "It was going to be a unicorn and a horse with wings at the same time. They finished one wing. Then somebody thought of a better name, and it was too late.",
    really: "Uniswap was first going to have another name, half unicorn and half Pegasus. Somebody said it sounded more like a Uniswap. It opened on 2 November 2018.",
    drawing: "A brown sock horse with button eyes, a carrot tied on for a horn, and one cardboard wing. It is trying to fly, and goes round in a circle.",
  },
  share: "This was nearly a unicorn. They ran out of wing.",
  nod: { to: "Uniswap", kind: "company", sources: ["https://blog.uniswap.org/uniswap-history"], checked: CHECKED, yes: null },
  isOn: true,
};
const HORSE_WITHOUT_A_NAME: Toy = {
  ...HORSE,
  card: { ...HORSE.card, really: "A place for swapping coins was first going to have another name, half unicorn and half Pegasus. Somebody thought of a better one. It opened on 2 November 2018." },
};

/** In the order of the line, and then those in the room. */
export const toysWith = (isSockStandingIn: boolean): readonly Toy[] => [
  isSockStandingIn ? SOCK_WITH_A_SLOT : HIS_SOCK,
  {
    id: "fox",
    name: "the fox who asks",
    at: { ride: "dao", hall: 8, on: "nail" },
    weight: "light",
    secret: { faces: [0, 0, -1], says: "Inside, where your face goes, it says: me, crossed out. Fox, crossed out. Me." },
    card: {
      title: "Are you sure?",
      story: "I put it on and everything asked me, are you sure? The lamp asked. The duck asked. So I took it off. I wasn't sure.",
      really: "MetaMask, a wallet from 2016, has a fox because foxes are clever and live by themselves. The mask is about identity: one person can have many.",
      drawing: "Somebody small in a round paper plate fox mask, brown and cream, one ear higher than the other. A lamp, a duck and a chair all ask: sure?",
    },
    share: "I put on a paper fox and now everything asks if I'm sure.",
    isMask: true,
    nod: { to: "MetaMask", kind: "company", sources: ["https://metamask.com/news/how-did-metamask-come-to-life-the-origin-story-revealed"], checked: CHECKED, yes: null },
    isOn: true,
  },
  {
    id: "safe",
    name: "the biscuit safe",
    at: { ride: "kitties", hall: 19, on: "floor" },
    weight: "light",
    secret: { faces: [0, 0, -1], says: "On the back it says: keys: me, my sister, the duck. Any two. Something rattles. It's biscuits." },
    card: {
      title: "The duck says no.",
      story: "You need two people to open it. Me and my sister, or me and the duck. My sister's asleep. The duck says no. So there are still biscuits in it.",
      really: "In 2017 the people at Gnosis needed a place for coins that one person alone couldn't open, so one of them wrote it. Safe grew out of that a year later.",
      drawing: "A cardboard safe with an enormous door and three keyholes in three colours. Somebody small holds up one key. A duck stands beside it with another key, looking the other way.",
    },
    share: "There are biscuits in this safe. The duck won't sign.",
    nod: { to: "Safe", kind: "company", sources: ["https://safefoundation.org/blog/history-of-safe"], checked: CHECKED, yes: null },
    isOn: true,
  },
  isSockStandingIn ? HORSE_WITHOUT_A_NAME : HORSE,
  {
    id: "shoes",
    name: "the shoes that had a baby",
    at: { ride: "jpegs", hall: 23, on: "floor" },
    weight: "light",
    secret: { faces: [0, 0, -1], says: "A very small left shoe looks out of the big one, half orange and half teal. Its sole says: never been outside." },
    card: {
      title: "They had a baby.",
      story: "These are two left shoes. They've never been outside. I put them in a box together for one night. Now there are three. They're all left. I don't know who to tell.",
      really: "In 2019 a very big shoe company got a patent for shoes that live on a blockchain. It says two of them can have a baby shoe.",
      drawing: "Two enormous left shoes, one orange and one teal, look proudly at a tiny left shoe between them that is half of each.",
    },
    share: "I had two left shoes. Now I've got three.",
    nod: { to: "nobody, on purpose", kind: "nobody", sources: ["https://patents.google.com/patent/US10505726B1/en"], checked: CHECKED, yes: "Nobody is named, and it is only a patent." },
    isOn: true,
  },
  {
    id: "glasses",
    name: "the everybody glasses",
    at: { ride: "merge", hall: 9, on: "shelf" },
    weight: "light",
    secret: { faces: [0.8, 0, -0.6], says: "Inside the arm it says: belongs to: everybody." },
    card: {
      title: "These are yours.",
      story: "These glasses don't belong to anybody, so they belong to everybody. You can draw them on anything and nobody minds. I drew them on the cat. The cat minded.",
      really: "The square glasses come from Nouns. Its pictures are given to the public, so anybody may use them for anything.",
      drawing: "A cat, a duck, a house and the moon, all in big square red glasses. Only the cat is cross about it.",
    },
    share: "These glasses belong to everybody. They look good on the duck.",
    isMask: true,
    nod: { to: "Nouns", kind: "company", sources: ["https://opensea.io/blog/articles/nouns", "https://decrypt.co/113076/what-are-nouns-the-nft-dao-building-open-source-ip?amp=1"], checked: CHECKED, yes: "Given to the public (CC0), so nobody has to be asked." },
    isOn: true,
  },
  {
    id: "wool",
    name: "the ball nobody can guess",
    at: { ride: "letters", hall: 6, on: "floor" },
    weight: "light",
    secret: { faces: [0, 0, -1], says: "Between the threads is a little window with a number in it. Every turn makes a new one." },
    card: {
      title: "Nobody can guess a cat.",
      story: "They needed a number that nobody could guess. Not even them. So they gave a cat a ball, and mixed it in with everybody else's numbers. Nobody can guess a cat.",
      really: "In 2023 Ethereum collected 141,416 bits of luck for one secret. Some came from cats playing with a knitted ball.",
      drawing: "A cat, very pleased with itself, in a huge tangle of orange wool. Numbers fall out of the wool in every direction.",
    },
    share: "They needed a secret number. They asked a cat.",
    nod: { to: "the Ethereum Foundation", kind: "company", sources: ["https://blog.ethereum.org/2023/08/02/kzg-special-contributions", "https://blog.ethereum.org/en/2024/01/23/kzg-wrap"], checked: CHECKED, yes: "Only what they published themselves, about Ethereum and not about them." },
    isOn: true,
  },
  {
    id: "scout",
    name: "the scout who is a chair",
    at: { ride: "head", hall: 5, on: "shelf" },
    weight: "light",
    secret: { faces: [0, 0.6, -0.8], says: "A duckling sits on its back, with a ticket: seat taken." },
    card: {
      title: "I call it Chair.",
      story: "It's a scout. It looks at everything and tells you what it saw. It never runs. Other animals sit on it. Nobody told me its name, so I call it Chair.",
      really: "Blockscout lets anybody look up what happened on a blockchain. Its scout is a capybara. In 2024 they asked people to help choose its name.",
      drawing: "A round brown capybara in a scout's hat and scarf, perfectly calm. A duckling, a cat and a hamster are all sitting on it.",
    },
    share: "This is a scout. Other animals use it as a chair.",
    nod: { to: "Blockscout", kind: "company", sources: ["https://www.blog.blockscout.com/legend-blockscout-capybara-nft-badges/"], checked: CHECKED, yes: null },
    isOn: true,
  },
  {
    id: "mug",
    name: "the good morning mug",
    at: { ride: "morning", hall: 7, on: "shelf" },
    weight: "light",
    secret: { faces: [0, 0, -1], says: "The other side says gn. A duck is painted on the bottom, inside." },
    card: {
      title: "You say it back.",
      story: "If you say gm, they say gm back. You don't have to know them. I said it to the stove. I think it said it back.",
      really: "People who like crypto say gm to each other. It means good morning, and they say it all day.",
      drawing: "Somebody small in pyjamas holds up a thick yellow mug that says gm. The stove, the sun and a duck all say gm.",
    },
    share: "gm",
    nod: { to: "everybody", kind: "nobody", sources: ["https://ledger.com/academy/glossary/gm", "https://changehero.io/blog/gm-in-crypto-meaning/"], checked: CHECKED, yes: "It's a greeting." },
    isOn: true,
  },
  {
    id: "nobody",
    name: "the nobody mask",
    at: { room: "door", after: "genesis" },
    weight: "light",
    secret: { faces: [0, 0, -1], says: "Inside is a name tape. It says name, and then there is only a line." },
    card: {
      title: "This one is nobody.",
      story: "This one is nobody. Nobody made Bitcoin. Nobody wrote it all down and gave it to everybody. Then Nobody had other things to do. Anybody can wear it.",
      really: "Bitcoin was made by somebody who used the name Satoshi Nakamoto and left the project in late 2010. Many people have been guessed. None of them is proved.",
      drawing: "A brown paper bag with two eyeholes, waving goodbye. Behind it stands a long row of people and a duck, all in the same paper bag.",
    },
    share: "I'm wearing a paper bag. It says I'm nobody.",
    isMask: true,
    nod: { to: "Satoshi Nakamoto, a pen name", kind: "nobody", sources: ["https://bitcoin.org/en/faq", "https://cointelegraph.com/news/satoshi-nakamoto-final-email-revisited-after-13-years"], checked: CHECKED, yes: "Nobody knows who to ask, and no name is hinted at." },
    isOn: true,
  },
  {
    id: "drive",
    name: "the thing not to throw away",
    at: { room: "cushion", after: "dao" },
    weight: "light",
    secret: { faces: [0, -1, 0], says: "Through the one gap in the tape it says: there's another one at Grandma's." },
    card: {
      title: "DO NOT THROW AWAY.",
      story: "I wrote do not throw away on it. Then I wrote it nine more times. Then I put tape round so the writing can't fall off. There's a song on it.",
      really: "Bitcoin's own website says to keep copies of your wallet in more than one place.",
      drawing: "A small box wound in so much tape that it is nearly a ball, on a cushion like a king. All over it is written: do not throw away. A note comes out of it, singing.",
    },
    share: "It says DO NOT THROW AWAY ten times. So I didn't.",
    nod: { to: "nobody", kind: "nobody", sources: ["https://bitcoin.org/en/secure-your-wallet"], checked: CHECKED, yes: "Nobody is meant." },
    isOn: true,
  },
  {
    id: "cube",
    name: "the thing you can't lift",
    at: { room: "rug", after: "jpegs" },
    weight: "heavy",
    secret: { faces: [0, -1, 0], says: "Underneath is a mitten, squashed flat, and in crayon: probably nothing." },
    card: {
      title: "It's very small.",
      story: "It's very small and you can't lift it. I used both hands. Somebody made a joke about it and then everybody wanted one. Now there's a dent in our floor.",
      really: "In October 2021 somebody joked that crypto people had caused a shortage of tungsten, a very heavy metal, and wrote \"probably nothing\". One shop's cube sales rose over 300 percent in a week.",
      drawing: "A tiny grey cube in a very deep dent. Somebody small pulls at it with both hands and a rope, and so do a duck, a cat and Mum.",
    },
    share: "I found a very small thing and I can't lift it. Can you?",
    nod: { to: "Neeraj Agrawal, Nic Carter and Midwest Tungsten Service", kind: "nobody", sources: ["https://www.coindesk.com/business/2021/10/15/crypto-traders-to-blame-for-300-sales-spike-at-midwest-tungsten-service"], checked: CHECKED, yes: "The card names nobody, neither the people nor the shop." },
    isOn: true,
  },
  {
    id: "cap",
    name: "the cap that's too small",
    at: { room: "television", after: "merge" },
    weight: "light",
    secret: { faces: [0, -1, 0], says: "Inside is a name tape: Morgan. Under it: not allowed to give advice." },
    card: {
      title: "It's Morgan's.",
      story: "A monkey had this cap. You could choose his clothes yourself. He wasn't allowed to give advice, so he never did. That's why everybody liked him.",
      really: "A.P. Morgan was the monkey of Float Capital, made by people who now make Envio. Float is closed. It has no coin, and there's nothing to buy.",
      drawing: "A very small captain's cap with a gold anchor and two knitted monkey ears, on a lemon. The lemon looks proud.",
    },
    share: "I found a monkey's cap. He isn't allowed to give advice.",
    nod: {
      to: "Float Capital",
      kind: "company",
      sources: ["https://raw.githubusercontent.com/Float-Capital/docs-hosting/HEAD/docs/branding/index.html", "https://raw.githubusercontent.com/Float-Capital/docs-hosting/HEAD/blog/intro-ap-morgan-sailing-club/index.html", "https://float.capital"],
      checked: CHECKED,
      yes: null,
    },
    isOn: true,
  },
];

export const TOYS = toysWith(SOCK_STANDS_IN);
export const toyOf = (id: ToyId): Toy => TOYS.find((toy) => toy.id === id)!;
export const waitsForYes = ({ isOn, nod }: Toy): boolean => isOn && nod.yes === null;
