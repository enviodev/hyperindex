import { OFFICIAL } from "./official.ts";
import type { Plaything } from "./plaything.ts";
import { type ToyId, toyOf } from "./toys.ts";

// What hangs on the hooks of the dressing-up corner: `MASK_STOP` in toys.ts says where that is.

/** Some lie about by themselves too. They are one thing, with one card. */
type FoundElsewhere = Extract<ToyId, "fox" | "glasses" | "nobody">;
export type MaskId = FoundElsewhere | "me" | "squares" | "ghost" | "honey" | "dinosaur" | "toad" | "cow" | "owl" | "horn";
export type Mask = Plaything<MaskId>;
/** Whatever can be held, has a card and is shown to somebody. */
export type PlaythingId = ToyId | MaskId;

const CHECKED = "2026-12-25";
const alsoAToy = (id: FoundElsewhere): Mask => ({ ...toyOf(id), id });

/** In the order of the hooks. The first is for whoever doesn't want one, so that nobody is held up. */
export const MASKS: readonly Mask[] = [
  {
    id: "me",
    name: "nothing at all",
    looks: "A hook with only a small round mirror on a string. The label says: me.",
    trick: "The mirror smiles first.",
    card: {
      title: "Just me.",
      story: "I tried the others. They were too hot, or they had honey in them. So I came as me. The duck didn't recognise me at first. Then she did.",
      really: "In 2021 many people used a drawing as their face online. You never had to.",
      drawing: "Somebody small with a bare face, waving. A row of masks hangs behind. A duck with a bare face looks very closely.",
    },
    share: [
      "I tried on every mask and came as me.",
      "I came as me. The duck needed a moment.",
      "My mask is my face. It was the only one that fitted.",
      "The mirror smiled first. I think it knows me.",
    ],
    nod: {
      kind: "nobody",
      to: "nobody",
      sources: ["https://cointelegraph.com/learn/what-are-nft-profile-pictures"],
      checked: CHECKED,
      yes: "Nobody is meant.",
    },
    isOn: true,
  },
  alsoAToy("fox"),
  alsoAToy("glasses"),
  alsoAToy("nobody"),
  {
    id: "squares",
    name: "the face made of squares",
    looks: "The duck's face in seven by seven squares, cut out of cereal boxes and glued on a tray, looking straight at you. One square has come off and is back on with tape.",
    trick: "The mirror goes to big squares. One drops off, and you hear it.",
    card: {
      title: "Free to anybody.",
      story: "They made ten thousand faces out of little squares and said, take one, they're free. Hardly anybody came. After eight days they were all gone. Now some live in a museum. This one's cereal.",
      really: "In June 2017 two artists gave away the CryptoPunks. It took eight days until all were claimed. In 2025 a museum in New York took in eight of them.",
      drawing: "Somebody small and a duck, each with a face made of big cereal box squares. One square lies on the floor. The duck looks at it.",
    },
    share: [
      "My face is made of squares. One fell off. I put it back.",
      "I'm forty-nine squares of cereal box today.",
      "I look better from far away. It's the squares.",
      "One of my squares fell off. The duck pretended not to see.",
    ],
    nod: {
      kind: "company",
      official: OFFICIAL.cryptopunks,
      isTagged: true,
      sources: ["https://www.larvalabs.com/cryptopunks", "https://techcrunch.com/?p=2134079", "https://www.theblock.co/post/383446/"],
      checked: CHECKED,
      yes: null,
    },
    isOn: true,
  },
  {
    id: "ghost",
    name: "the friendly pillowcase",
    looks: "A real pillowcase with a border of flowers, two uneven holes, and a felt smile sewn on. Then a second smile. It still has its washing label, and socks show below.",
    trick: "The mirror shows a pillowcase with nobody in it. It waves before you do.",
    card: {
      title: "Even friendlier.",
      story: "I made a ghost. Mum said, make him a bit friendlier. I said he's already friendly. So I gave him a second smile. Now he says boo and then he says sorry.",
      really: "Phantom is a wallet that began on Solana. In 2023 it got a new look, with what it called an even friendlier ghost.",
      drawing: "A flowered pillowcase with two smiles, saying boo, and then smaller: sorry. A duck in a small pillowcase says it too.",
    },
    share: [
      "I'm a ghost. I said boo, and then I said sorry.",
      "I'm a pillowcase with two smiles. It's a lot, but it works.",
      "Boo. Sorry. Was that too much?",
      "The mirror waved before I did. I'm a ghost, so that's fine.",
    ],
    nod: {
      kind: "company",
      official: OFFICIAL.phantom,
      isTagged: true,
      sources: ["https://phantom.com/learn/blog/introducing-phantom-s-new-brand-identity", "https://phantom.com/terms"],
      checked: CHECKED,
      yes: null,
    },
    isOn: true,
  },
  {
    id: "honey",
    name: "the honey pot",
    looks: "A round paper honey pot for the whole head, with two eyeholes and a drip of yellow felt. It says jam, crossed out, honey. A paper bee wobbles on a wire.",
    trick: "Small wind-up robots walk up and stick to the drip. Take it off: they drop, bow, and walk away.",
    card: {
      title: "The other door.",
      story: "Too many robots came to the party. So they painted a second door and put honey behind it. The robots all went in there. Then everybody got their money back, even the robots.",
      really: "In April 2023 the makers of Mad Lads, on Solana, built a pretend shop to catch robots that pushed in. They sent all the money back.",
      drawing: "Somebody small and a duck, both in paper honey pots. Four wind-up robots are stuck to them and look happy. Beside them are two doors. One is only painted.",
    },
    share: [
      "I'm wearing a honey pot. The robots like me now.",
      "Four robots are stuck to me. They're very polite.",
      "There's a door that's only painted. I've got the honey.",
      "I took off my honey pot and the robots bowed.",
    ],
    nod: {
      kind: "company",
      official: OFFICIAL.madLads,
      isTagged: true,
      sources: ["https://decrypt.co/137730/honeypot-bitch-how-mad-lads-tricked-bots-spending-250k-fake-nfts"],
      checked: CHECKED,
      yes: null,
    },
    isOn: true,
  },
  {
    id: "dinosaur",
    name: "the soft dinosaur",
    looks: "A fat green lump of clay on a paper plate, with thumbprints everywhere, five horns of five sizes, two button eyes, one tooth, and a real leaf stuck in it.",
    trick: "Press the nose: it squashes flat, and pops out slowly with your thumbprint in it.",
    card: {
      title: "He's soft.",
      story: "I made him out of clay. Then I sat on him by mistake. Now he's a different dinosaur. Some other people made clay dinosaurs, and now theirs are on television. Mine's still drying.",
      really: "Claynosaurz began as clay dinosaurs by two animators in 2021, then came to Solana. In July 2026 their first tiny films came out on television services.",
      drawing: "A flat green clay dinosaur, very pleased. Somebody small wears one just like it, and a duck wears a tiny one. A television watches them.",
    },
    share: [
      "I sat on my dinosaur. Now I'm wearing him.",
      "He's a different dinosaur now. I like him better.",
      "Mine's still drying. Don't lean on him.",
      "I pressed his nose and he kept my thumb. Only the print.",
    ],
    nod: {
      kind: "company",
      official: OFFICIAL.claynosaurz,
      isTagged: true,
      sources: ["https://www.claynosaurz.com", "https://egamers.io/from-solana-mint-to-streaming-claynosaurz-debuts-on-prime-video-ahead-of-a-39-episode-show/"],
      checked: CHECKED,
      yes: null,
    },
    isOn: true,
  },
  {
    id: "toad",
    name: "everybody's toad",
    looks: "A toad cut out of a fat green washing-up sponge, with a wide mouth and two ping-pong eyes that look different ways.",
    trick: "Croak once: the duck, the lamp and the wagon turn into toads, one after another, and back.",
    card: {
      title: "You can have him too.",
      story: "Somebody copied my toad. I went to tell him off. Then I remembered I said anybody can. So now there are two toads. His is better at jumping. Mine's better at sitting.",
      really: "The artist of the CrypToadz gave them to everybody in 2021: anyone may copy them. Within weeks, somebody on Solana did.",
      drawing: "Two sponge toads, side by side. One jumps, one sits. Somebody small in a toad mask points at the sitting one. The duck is a toad too.",
    },
    share: [
      "I'm a toad. You can be one too. Anybody can.",
      "There are two of my toad now. That's allowed.",
      "I croaked once and the lamp turned into a toad.",
      "My toad is very good at sitting. So am I.",
    ],
    nod: {
      kind: "company",
      official: OFFICIAL.cryptoadz,
      isTagged: true,
      sources: ["https://www.bankless.com/croak-an-intro-to-cryptoadz-"],
      checked: CHECKED,
      yes: "Given to the public (CC0), so nobody has to be asked.",
    },
    isOn: true,
  },
  {
    id: "cow",
    name: "the cow with a yam",
    looks: "A round grey cow made of egg boxes, with patches of brown paper, long felt eyelids, a bell, and a yam in her mouth.",
    trick: "You and the duck swap masks. Moo, said both.",
    card: {
      title: "Moo, said both.",
      story: "This cow has a yam and wants a lemon. The other cow has a lemon and wants a yam. They looked at each other for a bit. Then they swapped. Moo.",
      really: "The cow of CoW Swap stands for Coincidence of Wants: two people who each have what the other one wants.",
      drawing: "Two round cows, one with a yam and one with a lemon, each looking at what the other one has. Behind them somebody small and a duck, both in cow masks.",
    },
    share: [
      "I wanted the duck's mask. The duck wanted mine. Moo.",
      "I had a yam. Somebody had a lemon. We looked at each other.",
      "Moo, I said. Moo, said the duck. So that's settled.",
      "We swapped, and now everybody has what they wanted. Moo.",
    ],
    nod: {
      kind: "company",
      official: OFFICIAL.cowSwap,
      isTagged: true,
      sources: ["https://cow.fi/learn/what-are-cows-on-cow-swap"],
      checked: CHECKED,
      yes: null,
    },
    isOn: true,
  },
  {
    id: "owl",
    name: "the owl in the hole",
    looks: "A tall soft owl of brown paper, with feathers of envelope corners, eyes of toilet rolls, and one eyebrow.",
    trick: "A staring match. After five seconds the owl has won, and its head goes slowly all the way round.",
    card: {
      title: "Don't blink.",
      story: "The O fell out of a word. It was windy. So they put an owl in the hole, because owls are round and don't mind. Now nobody can win at staring with that word.",
      really: "Gnosis writes its name with an owl instead of the O. The wind is made up.",
      drawing: "The word window, very big, with a brown paper owl where the O was. The O runs away on two legs. Somebody small and a duck, both in owl masks, stare. The duck has blinked.",
    },
    share: [
      "I had a staring match with an owl. I was the owl.",
      "I'm an owl. I haven't blinked since breakfast.",
      "There was a hole in a word. I'm sitting in it.",
      "The duck blinked first. The duck always blinks first.",
    ],
    nod: {
      kind: "company",
      official: OFFICIAL.gnosis,
      isTagged: true,
      sources: ["https://www.gnosis.io/press"],
      checked: CHECKED,
      yes: null,
    },
    isOn: true,
  },
  {
    id: "horn",
    name: "the lost horn",
    looks: "A fat cardboard horn on elastic, with brown wool round the bottom, and a spork tied on.",
    trick: "Stamp: the wagon hops, your snort fogs the mirror, and the spork turns once.",
    card: {
      title: "She'll want this back.",
      story: "A buffalo and a unicorn made friends. Then there was a bufficorn. She lost this running to a party. I'm looking after it. It's also a spoon.",
      really: "The Bufficorn is the animal of ETHDenver, a festival for people who build on Ethereum. Its legend has a marmot with a spork.",
      drawing: "A big woolly animal, seen from behind, runs to a party with balloons and has no horn. Somebody small holds it up and calls. A duck with a horn on eats yoghurt.",
    },
    share: [
      "I found half a unicorn. The other half is a buffalo.",
      "Lost: one horn. Found: one horn. It's also a spoon.",
      "I stamped and the mirror went foggy. That was me.",
      "Is this your horn? There's a bit of yoghurt on it.",
    ],
    nod: {
      kind: "company",
      official: OFFICIAL.ethDenver,
      isTagged: true,
      sources: ["https://ethdenver.com/", "https://assets-global.website-files.com/6509ee7744afed1c907f8f97/65b1341a9d50fa7128f1a8a0_20261010_ETHDenver_BrandGuidelines_V1.pdf"],
      checked: CHECKED,
      yes: null,
    },
    isOn: true,
  },
];
export const maskOf = (id: MaskId): Mask => MASKS.find((mask) => mask.id === id)!;
