import { OFFICIAL, type Official } from "../toys/official.ts";
import type { Plaything } from "../toys/plaything.ts";

// What the other train carries: one wagon for each company that builds with Envio. The scripts read this list without a page, so nothing here may load a picture or a shape.

export type LoadId = "sushi" | "judge" | "passenger" | "pieces" | "tortoise" | "plane" | "owl" | "curtain";
export interface Load extends Plaything<LoadId> {
  /** Their own pages, or Envio's about them, say so. Where only a logo does, the card doesn't. */
  usesEnvio: boolean;
}

const CHECKED = "2026-12-25";
const official = (name: string, website: Official["website"], account: Official["account"]): Official => ({ name, website, account });
const company = (who: Official, sources: readonly string[]) => ({ kind: "company", official: who, isTagged: true, sources, checked: CHECKED, yes: null }) as const;

/** From the engine back. */
export const LOADS: readonly Load[] = [
  {
    id: "sushi",
    name: "the fish that moved house",
    looks: "Five wooden pieces of sushi on plates, on two steps. Four look about. The prawn in the middle is asleep under a checked napkin.",
    trick: "They all hop. The prawn sleeps on.",
    card: {
      title: "The fish moved house.",
      story: "The sushi had to move to a new shelf. Everybody held their breath. Nothing fell off. The prawn didn't wake up. Now it wants to know who turned the room round.",
      really: "Katana, a blockchain for swapping and lending, moved the list of its Sushi swaps to Envio. Envio wrote about it on 28 May 2026.",
      drawing: "Four pieces of sushi carry the fifth, a prawn asleep under a napkin, from one shelf to another. They all hold their breath.",
    },
    share: [
      "All the sushi moved house. One of them slept through it.",
      "A prawn went past me on a train, fast asleep.",
      "I watched five pieces of sushi move house by train.",
      "Don't wake the prawn. It doesn't know they've moved.",
    ],
    nod: company(official("Katana", "https://katana.network/", "@katana"), ["https://envio.dev/blog/case-study-katana-sushiswap", "https://docs.katana.network"]),
    usesEnvio: true,
    isOn: true,
  },
  {
    id: "judge",
    name: "the judge who may be a dog",
    looks: "A grey cat in a judge's wig on a tall red chair, wearing a dog's nose made of paper. Three small ducks are the jury. Beside the chair stands a picture of something with ears.",
    trick: "The judge leans over, to have a better look at you.",
    card: {
      title: "Is it a dog?",
      story: "Somebody says it's a dog. Somebody says it's a cat. So strangers are asked to vote. The cat is the judge, and says there's nothing odd about that.",
      really: "Kleros is a court on a blockchain, where strangers are the jury. In 2018 it held Doges on Trial: 1,035 pictures were sent in, and people argued about whether they were dogs.",
      drawing: "A cat in a judge's wig has a paper dog's nose tied on. Three ducks look at a picture of something with ears. Each holds up a different sign: dog, cat, duck.",
    },
    share: [
      "There was a real court for whether this is a dog.",
      "The judge says it's a dog. The judge is a cat.",
      "Three ducks are voting on whether that's a dog.",
      "I met a cat in a paper nose. It's very sure about dogs.",
    ],
    nod: company(official("Kleros", "https://kleros.io/", "@kleros_io"), ["https://blog.kleros.io/observations-from-our-decentralized-curated-list-pilot", "https://docs.kleros.io"]),
    usesEnvio: true,
    isOn: true,
  },
  {
    id: "passenger",
    name: "the duck who never pays",
    looks: "A round yellow duck, sunk in an armchair for grand people, with its feet up. In its beak is a ticket: PAID.",
    trick: "It leans back a bit further.",
    card: {
      title: "It's been paid.",
      story: "The duck gets on without any money. The ticket's paid already, by whoever runs the train. The duck thinks that all trains are like this.",
      really: "Everything done on a blockchain costs a fee. Pimlico lets an app pay it for the people who use the app.",
      drawing: "A duck lies in an armchair with its feet on a cushion and a ticket in its beak that says PAID. Behind it, the driver turns out his empty pockets.",
    },
    share: [
      "This duck has never bought a ticket in its life.",
      "A duck went past in first class. Somebody else had paid.",
      "The ticket said PAID. The duck didn't ask by whom.",
      "I want to travel like that duck.",
    ],
    nod: company(official("Pimlico", "https://www.pimlico.io/", "@pimlicoHQ"), ["https://www.pimlico.io/", "https://envio.dev"]),
    usesEnvio: true,
    isOn: true,
  },
  {
    id: "pieces",
    name: "a bit of a house",
    looks: "A doll's house sawn into blocks and held together by a red rubber band. One block is pulled out like a drawer, and a mouse stands on it, very proud.",
    trick: "It squashes and springs back, and the mouse stays up.",
    card: {
      title: "A bit of a house.",
      story: "One house, cut in a hundred thousand pieces, so that lots of people can have some. The mouse has one piece. He's asked everybody to wipe their feet.",
      really: "Blocksquare writes the ownership of a building down as 100,000 pieces on a blockchain, so that many people can share one.",
      drawing: "A house in blocks with a rubber band round it. A proud mouse stands on the smallest block with a flag. A long queue of people wipe their feet on a tiny mat.",
    },
    share: [
      "I own a bit of a house. I think it's the doorknob.",
      "A mouse owns one block of that house. He's very proud.",
      "They cut the house up so that everybody could have some.",
      "Wipe your feet. The mouse has just moved in.",
    ],
    nod: company(official("Blocksquare", "https://blocksquare.io/", "@blocksquare_io"), ["https://envio.dev/blog/tokenizing-real-world-assets", "https://blocksquare.io/"]),
    usesEnvio: true,
    isOn: true,
  },
  {
    id: "tortoise",
    name: "the nearly there tortoise",
    looks: "A tortoise on roller skates with a dusty party hat and a slice of cake on its back. The flag beside it says 70.",
    trick: "It rolls off, and rolls back.",
    card: {
      title: "Nearly there.",
      story: "He got to seventy and stopped for two years. Everybody was very polite about it. Then he got new wheels, and he was there in ten days. The cake was still good.",
      really: "Revert Finance's list of one swap shop stood at 70% for over two years. With Envio it was finished in 10 days. Envio wrote about it on 6 May 2026.",
      drawing: "A tortoise on roller skates crosses a finishing line, leaning back, in a party hat. Everybody there has fallen asleep waiting. There are cobwebs on the cake.",
    },
    share: [
      "Two years of \"nearly there\". Then ten days.",
      "A tortoise overtook my whole week today. It had skates on.",
      "He's late for his own party, and the cake's still good.",
      "Somebody gave the tortoise wheels.",
    ],
    nod: company(official("Revert Finance", "https://revert.finance/", "@revertfinance"), ["https://envio.dev/blog/revert-finance-pancakeswap-bnb-hyperindex"]),
    usesEnvio: true,
    isOn: true,
  },
  {
    id: "plane",
    name: "the plane that took the train",
    looks: "One big paper plane, half white and half blue, folded from two sheets. Two wooden pilots sit in it and hold the same map, one of them upside down.",
    trick: "It flies a very small curve.",
    card: {
      title: "Two pilots.",
      story: "There were two planes. Now there's one, with two pilots. Each of them says that the other one is holding the map upside down. So they took the train.",
      really: "Aerodrome and Velodrome, two places for swapping coins, became one in October 2026. It is called Aero.",
      drawing: "A paper plane in two colours rides on a railway wagon. Two pilots in goggles pull at one map. A bird overtakes them, looking puzzled.",
    },
    share: [
      "Two pilots, one plane, and it's on a train.",
      "I saw a plane go past on a train. Neither pilot could read the map.",
      "They had two planes and one map. Now it's one plane and still one map.",
      "The plane took the train today.",
    ],
    nod: company(OFFICIAL.aero, ["https://aero.xyz/"]),
    usesEnvio: false,
    isOn: true,
  },
  {
    id: "owl",
    name: "the owl who minds the others",
    looks: "A round knitted owl, wide awake, with a small safe under one wing and a small cow under the other.",
    trick: "She puffs herself up.",
    card: {
      title: "She waits up.",
      story: "She brought up a safe and a cow. They've both left home and they're doing very well. She still waits up for them.",
      really: "Safe, where several people keep one lock, and CoW Swap, a place for swapping coins, both began at Gnosis.",
      drawing: "A knitted owl sits up in bed with a lamp on, wide awake. In a frame on the wall are a small safe with a school bag and a small cow with a suitcase.",
    },
    share: [
      "She hasn't blinked since the cow moved out.",
      "This owl brought up a safe and a cow. She's very proud.",
      "The owl is still up. The cow hasn't rung.",
      "She knitted them both scarves. One of them is a safe.",
    ],
    nod: company(OFFICIAL.gnosis, ["https://www.gnosis.io/"]),
    usesEnvio: false,
    isOn: true,
  },
  {
    id: "curtain",
    name: "whoever is tall enough",
    looks: "A stick for measuring children, with a striped curtain on a rail. Two enormous red shoes stick out below. A green flag is up.",
    trick: "The curtain giggles.",
    card: {
      title: "Tall enough.",
      story: "Somebody's behind the curtain. The stick says: tall enough. It won't say how tall, and it won't say who. Those are very big shoes, though.",
      really: "zkPass lets you prove one thing about yourself, such as your age, without showing the rest.",
      drawing: "A striped curtain with two enormous shoes under it, beside a measuring stick with a green flag. Somebody small and a duck try to look round the back.",
    },
    share: [
      "Tall enough. That's all it'll say.",
      "There's somebody behind that curtain, and they've got very big shoes.",
      "It proved it's tall enough. It won't say who it is.",
      "I asked who's in there. The flag went up.",
    ],
    nod: company(official("zkPass", "https://zkpass.org/", "@zkPass"), ["https://envio.dev/blog/zkpass-shaping-future-of-data-privacy"]),
    usesEnvio: true,
    isOn: true,
  },
];

export const loadsOnTheTrain = (loads = LOADS): readonly Load[] => {
  const on = loads.filter(({ isOn }) => isOn);
  // With fewer it isn't a train.
  return on.length < 3 ? [] : on;
};

/** The small print of their cards. */
export const theyDidntAsk = ({ usesEnvio }: Load): string => `A child drew this in a game by Envio. ${usesEnvio ? "They use Envio. " : ""}They didn't ask for this, and didn't pay for it.`;
