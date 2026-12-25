import { OFFICIAL, type Official } from "../toys/official.ts";
import type { Plaything } from "../toys/plaything.ts";
import type { WARE_IDS } from "../toys/where.ts";

// What is for sale in the street: one shop for each company, with its name over the window. The scripts read this list without a page, so nothing here may load a picture or a shape.

export type WareId = (typeof WARE_IDS)[number];
export interface Ware extends Plaything<WareId> {
  /** Their own pages, or Envio's about them, say so. Where only a logo does, the card doesn't. */
  usesEnvio: boolean;
}

const CHECKED = "2026-12-25";
const company = (who: Official, sources: readonly string[]) => ({ kind: "company", official: who, isTagged: true, sources, checked: CHECKED }) as const;

/** In the order in which one rides past them. */
export const WARES: readonly Ware[] = [
  {
    id: "sushi",
    name: "Katana",
    looks: "A toy sword on a stand. Before it are three pieces of sushi: salmon, prawn, and a roll that is cut clean in two.",
    trick: "The sushi hops.",
    card: {
      title: "Katana",
      story: "A toy sword cuts sushi. Snip. Every piece is the same size.",
      really: "Katana is a blockchain for swapping and lending. A katana is a long sword. In 2026 it moved the list of its Sushi swaps to Envio.",
      drawing: "A toy sword cuts a long sushi roll into pieces of the same size.",
    },
    share: [
      "A toy sword cut the sushi. Every piece is the same size.",
      "I saw a sword in a shop window. It was cutting sushi.",
      "Three pieces of sushi and one sword. Nobody was hurt.",
      "Snip. The sushi roll is two sushi rolls now.",
    ],
    nod: company(OFFICIAL.katana, ["https://envio.dev/blog/case-study-katana-sushiswap", "https://docs.katana.network"]),
    usesEnvio: true,
    isOn: true,
  },
  {
    id: "judge",
    name: "Kleros",
    looks: "A small court with two white columns and a wooden hammer. A picture of a dog hangs in it. Three ducks hold up signs: yes, yes, no.",
    trick: "The court leans over, to have a better look at you.",
    card: {
      title: "Kleros",
      story: "Is this a dog? The ducks vote. Two say yes. So it is a dog.",
      really: "Kleros is a court on a blockchain, where strangers are the jury. In 2018 they really voted on pictures: is this a dog?",
      drawing: "A picture of a dog. Three ducks hold up signs: yes, yes, no. A wooden hammer comes down.",
    },
    share: [
      "Three ducks voted on whether that's a dog. Two said yes.",
      "There was a real vote on whether this is a dog.",
      "The ducks have decided. It's a dog.",
      "One duck still says it isn't a dog.",
    ],
    nod: company(OFFICIAL.kleros, ["https://blog.kleros.io/observations-from-our-decentralized-curated-list-pilot", "https://docs.kleros.io"]),
    usesEnvio: true,
    isOn: true,
  },
  {
    id: "passenger",
    name: "Pimlico",
    looks: "A round violet petrol pump with a window that says PAID. Beside it a duck sits in a small red car.",
    trick: "The duck leans back a bit further.",
    card: {
      title: "Pimlico",
      story: "The duck needs petrol. Somebody has paid already. The duck just drives.",
      really: "Using a blockchain costs a small fee, which is called gas. Pimlico lets an app pay it for you.",
      drawing: "A duck in a small red car at a petrol pump. The window of the pump says PAID.",
    },
    share: [
      "The duck needed petrol. Somebody had paid already.",
      "This duck has never paid for petrol in its life.",
      "The pump said PAID. The duck didn't ask by whom.",
      "I want to drive like that duck. Somebody else pays.",
    ],
    nod: company(OFFICIAL.pimlico, ["https://www.pimlico.io/", "https://envio.dev"]),
    usesEnvio: true,
    isOn: true,
  },
  {
    id: "pieces",
    name: "Blocksquare",
    looks: "A toy house, sawn into blocks, with a green roof. One block is pulled out.",
    trick: "It squashes and springs back.",
    card: {
      title: "Blocksquare",
      story: "This house comes in pieces. Many people each have one.",
      really: "Blocksquare writes one building down as 100,000 pieces on a blockchain. Many people can each hold some.",
      drawing: "A toy house in blocks. Two people carry one block each.",
    },
    share: [
      "Somebody walked past me with a piece of a house.",
      "This house comes in pieces. I counted them twice.",
      "They cut the house up so that everybody could have some.",
      "One piece of the house has a window. I looked out.",
    ],
    nod: company(OFFICIAL.blocksquare, ["https://envio.dev/blog/tokenizing-real-world-assets", "https://docs.blocksquare.io/infrastructure/tokenization-protocol/corporate-resolution"]),
    usesEnvio: true,
    isOn: true,
  },
  {
    id: "plane",
    name: "Aero",
    looks: "A fat round toy plane with a red and a blue stripe, two seats and two ducks as pilots.",
    trick: "It flies a very small curve.",
    card: {
      title: "Aero",
      story: "Two planes became one. It has two pilots. They take turns.",
      really: "Aerodrome and Velodrome, two places for swapping coins, became one in October 2026: Aero.",
      drawing: "A round toy plane with a red and a blue stripe. Two ducks fly it together.",
    },
    share: [
      "Two pilots, one plane, and it's in a shop window.",
      "Two planes became one. Now it has two pilots.",
      "I saw a plane in a shop window. Two ducks fly it.",
      "One duck flies. The other one waits for its turn.",
    ],
    nod: company(OFFICIAL.aero, ["https://aero.xyz/"]),
    usesEnvio: false,
    isOn: true,
  },
  {
    id: "owl",
    name: "Gnosis",
    looks: "One round dark blue owl. She has a white brow like a V and half-round eyes.",
    trick: "She puffs herself up.",
    card: {
      title: "Gnosis",
      story: "This owl looks and says nothing. She never blinks. I blinked first.",
      really: "Gnosis began in 2015. An owl is its sign. It stands for watching carefully.",
      drawing: "A round dark blue owl with a white brow, wide awake. A small duck looks up at her.",
    },
    share: [
      "I looked at an owl. She looked longer.",
      "The owl in the shop window saw me. She didn't blink.",
      "I tried to out-stare an owl. I lost.",
      "A dark blue owl is watching. She's very good at it.",
    ],
    nod: company(OFFICIAL.gnosis, ["https://www.gnosis.io/", "https://www.gnosis.io/press"]),
    usesEnvio: false,
    isOn: true,
  },
  {
    id: "curtain",
    name: "zkPass",
    looks: "A large open passport. The photo and every line are under sticky tape, but for one: over 18, yes.",
    trick: "The passport shakes. The tape holds.",
    card: {
      title: "zkPass",
      story: "This passport says one thing. I am old enough. It won't tell you the rest.",
      really: "zkPass lets you prove one thing about yourself, such as your age, without showing the rest.",
      drawing: "An open passport with sticky tape over the photo and the name. One line is free: over 18, yes.",
    },
    share: [
      "My passport says I'm old enough. It won't say anything else.",
      "Sticky tape over my photo. One line is free: yes.",
      "It proved one thing about me. The rest is under tape.",
      "Old enough. That's all you get.",
    ],
    nod: company(OFFICIAL.zkPass, ["https://envio.dev/blog/zkpass-shaping-future-of-data-privacy"]),
    usesEnvio: true,
    isOn: true,
  },
];

export const openShops = (wares = WARES): readonly Ware[] => {
  const on = wares.filter(({ isOn }) => isOn);
  // With fewer it is no street.
  return on.length < 3 ? [] : on;
};

/** The small print of their cards. */
export const theyDidntAsk = ({ usesEnvio }: Ware): string => `${usesEnvio ? "They use Envio. " : ""}They didn't ask for this, and didn't pay for it.`;
