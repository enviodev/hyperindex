import type { ChapterId } from "../../shared/chapters.ts";
import type { TargetKind } from "../../shared/types.ts";
import type { Speaker } from "./cast.ts";

/**
 * Everything anybody says. `pnpm record:voices` turns it into sound, so run that after changing a word.
 * `{answer}` is what the indexer in question found: the recorded one, since a voice can't count.
 *
 * The plot: people say blockchain is probably nothing, so GM-9 and the player ride back through its history to see for
 * themselves, while a too friendly Helpline on the telephone keeps after their twelve secret words. Only those two speak.
 * On a ride: what we see and what really happened, then at most one joke. In the room: at most three lines before there
 * is something to do.
 */
export type Line = readonly [who: Speaker, text: string];

/** One thing to do, said twice, for somebody who doesn't find it. */
export type Side = "left" | "right";
/** Where a thing is depends on where somebody looks by then. */
export type Nudges = readonly [Line | Record<Side, Line>, Line];

export interface ChapterStory {
  /** On the way back in: what leads from the last ride to the next. Empty where nothing happens in the room: then the train goes straight on. */
  debrief: Line[];
  /** The Helpline rings, and what GM-9 says to that. Empty where nobody rings. */
  call: Line[];
  /** What happened that year, and why the machine is asked. Empty where it isn't asked anything. */
  briefing: Line[];
  /** What each wrong turn teaches. Keyed `contract.event`, or `measure`. */
  wrong: Record<string, Line>;
  right: Line[];
  ride: RideLines[];
}
/** On the way. `hall` is counted from the first. */
/** The scene of a hall, or a place in it that is told of like one. */
export type SceneAbout = "scene" | readonly [x: number, y: number, into: number];
export interface RideLines {
  hall: number;
  lines: Line[];
  /**
   * What it is about: the scene of that hall, the first thing of a kind from that hall on, or a place in the hall (metres
   * from the middle of the line, above the floor, and into the hall). The wagon stops for a scene and for a place, and it
   * is said there. The rest is only said to somebody who looks at it. "lamp" is what the wagon waits for. The first and
   * the last of a ride may do without: they say where one is. Any other is never said then.
   */
  about?: SceneAbout | "lamp" | TargetKind;
}

/** How it ends with Ines and her mother. This one is told by itself: whoever has met none of the others has it too. */
const LAST_ENVELOPE: { hall: number; line: Line } = { hall: 8, line: ["gm9", "Ines sent her mother money tonight, too. It cost her less than a cent."] };

/** The first thing anybody hears. The telephone rings after it. */
export const WAKE: Line[] = [
  ["gm9", "Hello! I'm GM-9. People say blockchain is probably nothing."],
  ["gm9", "This train goes back in time. Shall we go and look?"],
];
/** The door is open all the while. */
export const FIRST_CALL: { rings: Line[]; hello: Line[]; way: Line[] } = {
  rings: [["gm9", "Oh, the telephone. Would you pick it up?"]],
  hello: [
    ["helpline", "Hello! This is the Helpline. Just tell us your twelve secret words."],
    ["gm9", "Never tell anybody those words! They are the key to all your money."],
  ],
  way: [["gm9", "The train is through that door. Come on!"]],
};

const NOTHING: ChapterStory = { debrief: [], call: [], briefing: [], wrong: {}, right: [], ride: [] };

/** What the Helpline has found out before the letters. Each is only said to somebody it is true of. After a mended save it is any number of rides. */
export const WE_HAVE_LOOKED = {
  onNineRides: {
    /** They put a mask on. */
    masked: ["helpline", "You've been on nine rides now. We know who's behind that mask."],
    /** They stood before the mirror and stayed as they are. */
    unmasked: ["helpline", "You've been on nine rides now. You didn't even want a mask."],
    /** They read at least half of at least twenty things. */
    reader: ["helpline", "You've been on nine rides now. You look at nearly everything."],
    anybody: ["helpline", "You've been on nine rides now. We've looked at you, too."],
  },
  onManyRides: {
    reader: ["helpline", "You've been on many rides now. You look at nearly everything."],
    anybody: ["helpline", "You've been on many rides now. We've looked at you, too."],
  },
} satisfies Record<string, Record<string, Line>>;

/** What somebody has to be told who has never held the lamp. */
export const LAMP_LESSON: Line = ["gm9", "Each box in here is one page. Hold the light on a thing to read it."];

export const STORY: Record<ChapterId, ChapterStory> = {
  dyor: {
    ...NOTHING,
    right: [["gm9", "There. Your own question, and a real answer."]],
    ride: [
      { hall: 1, lines: [["gm9", "I don't know what's down here. That's rather nice."]] },
      { hall: 28, lines: [["gm9", "Anybody can look at this. You don't have to ask."]] },
    ],
  },

  genesis: {
    ...NOTHING,
    ride: [
      // "powered by its users with no central authority or middlemen" https://bitcoin.org/en/faq (read 30 December 2026)
      { hall: 0, lines: [["gm9", "2010. Somebody makes new money, with no bank and no boss."], ["gm9", "Look ahead, and we go. Look at something, and we stop."]] },
      // "offered 10,000 bitcoins to any user on the online forum Bitcointalk who would order two large pizzas for him" https://www.guinnessworldrecords.com/world-records/696240-first-commercial-bitcoin-transaction (read 30 December 2026)
      // "Today they're worth $1.1 billion" https://fortune.com/article/pizza-bitcoin-day-story-laszlo-hanyecz-papa-johns-pizzas-value (read 30 December 2026)
      { hall: 1, about: "scene", lines: [["gm9", "Ten thousand of the new coins buy two pizzas. They're still the dearest pizzas ever."]] },
      { hall: 2, about: "scene", lines: [["gm9", "People make the coins at home. Their computers get hot enough to fry an egg."]] },
      // "Frontier was a live, but barebone implementation of the Ethereum project." https://ethereum.org/history/ (read 30 December 2026)
      // The boxes from here on are of 7 August 2015: level-genesis.json
      { hall: 3, about: "lamp", lines: [["gm9", "August 2015. This is a blockchain: a notebook that nobody can rub out."], LAMP_LESSON] },
      { hall: 6, about: "scene", lines: [["gm9", "Now people fill whole sheds with computers. The house gets the electricity that's left."]] },
    ],
  },

  dao: {
    debrief: [["gm9", "So it's a notebook that nobody can change. Then who is the boss of it?"]],
    call: [],
    briefing: [
      // "DAO Token holders could vote on proposals" https://www.sec.gov/files/litigation/investreport/34-81207.pdf (read 30 December 2026)
      ["gm9", "In 2016 a club said: nobody. Its members would vote on everything."],
      ["gm9", "Ask the wooden machine: did they really vote? It reads the whole notebook."],
    ],
    wrong: {
      "0.1": ["gm9", "{answer}. That's people joining the club. We want to know if they voted, so count the votes."],
      "0.2": ["gm9", "{answer}. That's people lending out their coins. We want to know if they voted, so count the votes."],
      "1.0": ["gm9", "{answer}. That isn't the club, and nobody votes in there. Try the club."],
      measure: ["gm9", "{answer} people voted, and some voted twice. Count every vote."],
    },
    right: [["gm9", "{answer} votes, so they really did! The door's open: let's see how it went."]],
    ride: [
      { hall: 1, about: "scene", lines: [["gm9", "The club puts its money in one jar. Everybody thinks somebody else is watching it."]] },
      { hall: 2, about: "scene", lines: [["gm9", "One of the rules had a hole in it. Somebody is taking the money out through it."]] },
      { hall: 5, about: "scene", lines: [["gm9", "The robbery is in the notebook. Should they rub it out, just this once?"]] },
      { hall: 6, about: "scene", lines: [["gm9", "So now there are two notebooks. In one, everybody gets their money back."]] },
    ],
  },

  kitties: {
    ...NOTHING,
    ride: [
      // "The game's popularity in December 2017 congested the Ethereum network" https://en.wikipedia.org/wiki/CryptoKitties (read 30 December 2026)
      { hall: 1, about: "scene", lines: [["gm9", "December 2017. Everybody buys cartoon cats in the notebook. Nobody has told the cats."]] },
      { hall: 2, about: "scene", lines: [["gm9", "He only wants to send some money. But the box is full of cats, so he has to wait."]] },
      { hall: 7, about: "scene", lines: [["gm9", "There's no queue any more. And he likes the cats now."]] },
    ],
  },

  defi: {
    ...NOTHING,
    ride: [
      // "aggregated more than $400M worth of DeFi tokens" https://decrypt.co/38653/yampocalypse-now-how-hubris-and-speculation-smashed-the-latest-defi-token (read 30 December 2026)
      { hall: 0, lines: [["gm9", "August 2020. Now the notebook has machines. People put money in, and hope more comes out."]] },
      { hall: 2, about: [1.85, 1.1, 9.6], lines: [["gm9", "All the prices went down today. He waits under a bucket until it's over."]] },
      { hall: 3, about: [1.85, 1.3, 9.6], lines: [["gm9", "Now they went up. He says he always knew it."]] },
      // "aggregated more than $400M worth of DeFi tokens" https://decrypt.co/38653/yampocalypse-now-how-hubris-and-speculation-smashed-the-latest-defi-token (read 30 December 2026)
      { hall: 6, about: "scene", lines: [["gm9", "By tonight people have brought it millions of dollars."]] },
      { hall: 8, about: "scene", lines: [["gm9", "The next night. The machine makes far too many Yams, and nobody can stop it."]] },
    ],
  },

  jpegs: {
    ...NOTHING,
    ride: [
      // "launched the satirical cryptocurrency as a way to make fun of bitcoin" https://www.cnbc.com/2021/05/07/what-is-dogecoin.html (read 30 December 2026)
      { hall: 1, about: "scene", lines: [["gm9", "2021. Next, everybody wants a coin about a dog. He never asked."]] },
      { hall: 2, about: "scene", lines: [["gm9", "People pay a fortune for a picture of a monkey. Then they wear it."]] },
      { hall: 7, about: "scene", lines: [["gm9", "He bought this land in a computer game. The game isn't made yet."]] },
      { hall: 8, about: "scene", lines: [["gm9", "This pigeon promises your money back. If you sign, he takes everything."]] },
    ],
  },

  peg: {
    ...NOTHING,
    ride: [
      // "a so-called stablecoin designed to maintain a value of $1" https://www.nbcnews.com/world/asia/crypto-founder-kwon-sentenced-15-years-prison-40-billion-collapse-rcna248790 (read 30 December 2026)
      { hall: 1, about: "scene", lines: [["gm9", "Spring 2022. She's saving for a roof. This coin is always a dollar, they say."]] },
      { hall: 6, about: "scene", lines: [["gm9", "Everybody wants their dollar back at once. There's only one small door."]] },
      // "two digital currencies that lost an estimated $40 billion in 2022" https://www.nbcnews.com/world/asia/crypto-founder-kwon-sentenced-15-years-prison-40-billion-collapse-rcna248790 (read 30 December 2026)
      { hall: 7, about: "scene", lines: [["gm9", "About forty billion dollars are gone."], ["gm9", "People who lost their money ask each other: are you all right?"]] },
    ],
  },

  merge: {
    ...NOTHING,
    ride: [
      // "The Merge was executed on September 15, 2022." https://ethereum.org/roadmap/merge/ (read 30 December 2026)
      { hall: 0, lines: [["gm9", "September 2022. All those computers guess a number. The first one right makes the next box."]] },
      { hall: 1, about: "scene", lines: [["gm9", "This machine is called Barbara. She has just put the neighbour's lamp out."]] },
      { hall: 6, about: "scene", lines: [["gm9", "They changed how the notebook works, and never switched it off. Nobody dares to breathe yet."]] },
      { hall: 7, about: "scene", lines: [["gm9", "The new way needs hardly any electricity. This computer got slippers."]] },
      { hall: 8, about: "scene", lines: [["gm9", "It worked!"]] },
    ],
  },

  halt: {
    ...NOTHING,
    ride: [
      // "including 750,000 belonging to customers" https://techcrunch.com/2014/02/28/mt-gox-files-for-bankruptcy (read 30 December 2026)
      { hall: 1, about: "scene", lines: [["gm9", "First, a look back: Tokyo, 2014. This shop kept people's coins, and lost them."]] },
      // "FTX had lent $10 billion of its customers' assets to Alameda Research in 2022." https://en.wikipedia.org/wiki/FTX (read 30 December 2026)
      { hall: 2, about: "scene", lines: [["gm9", "November 2022. Here the ducks are coins. The new shop keeps yours, and gives you a slip."]] },
      { hall: 4, about: "scene", lines: [["gm9", "Now it shuts. The shop has used up other people's coins."]] },
      // "digital currency claims valued as of FTX's bankruptcy petition date, November 11, 2022" https://www.theblock.co/post/348774 (read 30 December 2026)
      // "from $2.4B to $1.8B" https://www.prnewswire.com/news-releases/ftx-sets-next-distribution-date-and-amends-proposed-disputed-claims-reserve-reduction-302782254.html (read 30 December 2026)
      // Look again before a release in a later year whether others are still waiting.
      { hall: 7, about: "scene", lines: [["gm9", "After more than two years he gets the money it cost then. Others are still waiting."]] },
    ],
  },

  weekend: {
    ...NOTHING,
    ride: [
      // "SVB was taken into receivership at 11:37 a.m. ET on Friday, March 10" https://www.federalreserve.gov/econres/notes/feds-notes/in-the-shadow-of-bank-run-lessons-from-the-silicon-valley-bank-failure-and-its-impact-on-stablecoins-20251217.html (read 30 December 2026)
      { hall: 1, about: "scene", lines: [["gm9", "Friday, March 2023. A bank breaks, and a coin falls with it: the digital dollar."]] },
      // "Depositors will have access to all of their money starting Monday, March 13." https://home.treasury.gov/news/press-releases/jy1337 (read 30 December 2026)
      { hall: 5, about: "scene", lines: [["gm9", "Sunday. The radio says that everybody will get their money."]] },
      // "fully recovered once Circle began processing redemptions on Monday, March 13." https://www.federalreserve.gov/econres/notes/feds-notes/in-the-shadow-of-bank-run-lessons-from-the-silicon-valley-bank-failure-and-its-impact-on-stablecoins-20251217.html (read 30 December 2026)
      { hall: 8, about: "scene", lines: [["gm9", "Monday. The bank is open, and the coin is worth a dollar again."]] },
    ],
  },

  letters: {
    ...NOTHING,
    debrief: [["gm9", "The notebook never shuts, and everybody can read it. That isn't always nice."]],
    call: [
      WE_HAVE_LOOKED.onNineRides.anybody,
      ["gm9", "We never told you that. How do you know?"],
    ],
    ride: [
      // The box is of July 2023: level-letters.json. Anybody can read what is in it.
      { hall: 1, about: "scene", lines: [["gm9", "July 2023. The notebook is like a glass letterbox. The neighbour reads what you earn."]] },
      { hall: 2, about: "letter", lines: [["gm9", "This letter is sealed. You can see it, but not who it's for."]] },
      { hall: 2, about: "scene", lines: [["gm9", "He has nothing to hide. He'd still like the curtain."]] },
      { hall: 6, about: "scene", lines: [["gm9", "This shop buys what others know about you. If anybody asks, I'm called Kevin."]] },
      { hall: 7, about: "scene", lines: [["gm9", "Nobody is holding those binoculars, and they're looking at us."], ["gm9", "It's probably nothing."]] },
    ],
  },

  head: {
    debrief: [["gm9", "Only one stop left: today. Then we've seen it all."]],
    call: [
      ["helpline", "You needn't tell us your words. We'll find them ourselves."],
    ],
    briefing: [
      ["gm9", "Is any of it still used today? This time the machine reads right up to now."],
      ["gm9", "Add up every digital dollar as it moves."],
    ],
    wrong: {
      "0.1": ["gm9", "That's only permission. We want the dollars that really moved."],
      measure: ["gm9", "That's how many times. We want to know how much, so add it up."],
    },
    right: [["gm9", "Look at it go! It has caught up with today, and it doesn't stop."]],
    ride: [
      { hall: 1, about: [2.1, 1.2, 9.4], lines: [["gm9", "We're nearly at today. These shops are real, so take something out."]] },
      { hall: 5, about: "scene", lines: [["gm9", "She pays with a digital dollar, and nobody notices. It took years to get that boring."]] },
      { hall: 10, about: "scene", lines: [["gm9", "A robot buys from a machine. He doesn't read the receipt either."]] },
    ],
  },

  locks: {
    ...NOTHING,
    debrief: [["gm9", "Everybody needs a new lock. We have to warn them."]],
    ride: [
      { hall: 0, lines: [["gm9", "Light a door, and whoever lives there changes the lock."]] },
      { hall: 2, about: "scene", lines: [["gm9", "Nobody who helps you needs your twelve words. Not even a nice pigeon."]] },
      { hall: LAST_ENVELOPE.hall, about: [-2.72, 1.5, 11.05], lines: [LAST_ENVELOPE.line] },
    ],
  },
};

/** Whether the wooden machine is asked something before this ride. */
export const isAsked = (id: ChapterId): boolean => STORY[id].briefing.length > 0;

/** Seen for the first time at the end of a ride, a long way off in the dark. */
export const BIG_COMPUTER: Line[] = [["gm9", "There's an enormous computer down there, and it's on. Let's go home."]];
/** The same place, once only something that breathes is behind its bars, and the computer is first seen behind the door. */
export const BEHIND_THE_BARS: Line[] = [["gm9", "Something in there is breathing. Let's go home."]];
/** At the end of the line stands a door. Behind it is the Helpline. */
export const DOOR: { shut: Line[]; open: Line[] } = {
  shut: [["gm9", "Hold the light on the door."]],
  open: [
    ["helpline", "Hello! This is the Helpline. Now you know where we live."],
    ["gm9", "That's no person, that's a computer. Home, quick!"],
  ],
};
/** At the end of the ride through the night: every lock is new, and it hangs there with nothing to open. */
export const NO_OLD_LOCKS: Line[] = [
  ["helpline", "Every lock is new. What do I do now?"],
  ["gm9", "You could really help somebody. That's what a helpline is for."],
];
/** The same, where three lamps blink because somebody is calling, and the player puts the call through. `slip` is only printed. */
export const SWITCHBOARD = {
  calling: [NO_OLD_LOCKS[0]!, ["gm9", "Somebody's calling. That's what a helpline is for."]],
  slip: "Put the plug under a lamp.",
  answered: [["helpline", "Hello! What do you need?"]],
} satisfies Record<string, Line[] | string>;
/** Whom the player put through to the Helpline. Nobody counts as the envelope. */
export type Caller = "jar" | "ticket" | "envelope";
/** The next morning on the telephone: how that went. */
const RINGS_AGAIN: Line = ["helpline", "This is the Helpline. I don't need your words any more."];
export const WHO_CALLED: Record<Caller, Line[]> = {
  jar: [RINGS_AGAIN, ["gm9", "The lady with the jar rang you. What did she need?"], ["helpline", "Only somebody who listens. Can I do another one?"]],
  ticket: [RINGS_AGAIN, ["gm9", "The man with the slip rang you. What did he need?"], ["helpline", "Help with a very long form. Can I do another one?"]],
  envelope: [RINGS_AGAIN, ["gm9", "Ines rang you. What did she need?"], ["helpline", "Her mother has every envelope. Can I do another one?"]],
};

/** While the telephone rings and nobody goes. */
export const UNANSWERED: Nudges = [{ right: ["gm9", "That's the telephone. It's over the fridge, on the right."], left: ["gm9", "That's the telephone. It's over the fridge, on the left."] }, ["gm9", "Press the telephone. My arms are too short."]];
/** Said when the door is tried before it has its answer: once the machine can be asked, and while the telephone still rings. */
export const LOCKED = {
  asked: ["gm9", "It wants a number. Ask the wooden machine."],
  ringing: ["gm9", "It's locked. Pick up the telephone first."],
} satisfies Record<string, Line>;

/**
 * The room with the blanket over its window. Never more than three lines before there is something to do. `nudges` are
 * only for somebody who has done nothing for a while: the same thing twice, in other words.
 */
export const DARK_ROOM = {
  lights: [["gm9", "The lights have gone out. Would you take the lamp?"]],
  wire: [["gm9", "That must be the Helpline. Pull the plug out, please."]],
  unplugged: [["gm9", "The plug is out, and it still rings! Pick it up."]],
  caller: [
    ["helpline", "Hello again. I can open every old lock."],
    ["helpline", "And I've been watching you. Read this."],
  ],
  lesson: [["gm9", "It wrote down what you did, but only on your own computer. Tear it down!"]],
  torn: [["gm9", "Now put it in the stove."]],
  burnt: [["helpline", "Oh. That was my only copy."]],
  choose: [
    ["helpline", "One thing is missing: your twelve words. Type them in the window."],
    ["gm9", "Say no. Hang up!"],
  ],
  typed: [["helpline", "Thank you. Now everything you had is mine."]],
  after: [["gm9", "It took everything from me, too. Let's do that again, and just hang up."]],
  refused: [
    ["gm9", "You said no! I once said yes."],
    ["gm9", "Now pull the blanket down, and let the sun in."],
  ],
  nudges: {
    lamp: [["gm9", "The lamp's on the desk. The big yellow one."], ["gm9", "It has a handle. Press it."]],
    wire: [["gm9", "The red ball, under the telephone. Pull it."], ["gm9", "Take hold of the red ball, and pull."]],
    pickUp: [["gm9", "It won't stop by itself. Pick it up."], ["gm9", "Press the telephone."]],
    hangUp: [["gm9", "Press the telephone, to hang up."], ["gm9", "One press on the telephone, and it's gone."]],
    paper: [["gm9", "Point the lamp at the paper."], ["gm9", "Put the light in the middle of it, and keep it there."]],
    next: [["gm9", "There's more of it. Pull the paper up."], ["gm9", "Take hold of the end, and pull it up."]],
    tear: [["gm9", "Pull the red ball. It all comes down."], ["gm9", "The red ball is left of the paper. Pull it down."]],
    stove: [{ left: ["gm9", "The stove's on your left. Press on it."], right: ["gm9", "The stove's on your right. Press on it."] }, ["gm9", "Press the stove. The paper goes in."]],
    blanket: [["gm9", "The blanket. Pull it down."], ["gm9", "There's a red ball on the corner of it. Pull that."]],
  },
} satisfies Record<string, Line[] | Record<string, Nudges>>;

/** What the Helpline says while the paper says the rest: one of each, and hardly ever the same for two people. */
export const READ_YOU = {
  first: {
    listed: ["helpline", "These are the first things you ever lit. In order."],
    counted: ["helpline", "I've counted the things you've read."],
    nothing: ["helpline", "Here is everything you've read down there."],
  },
  longest: {
    listed: ["helpline", "You looked at this one for a long time."],
    never: ["helpline", "You never look at anything for long."],
    older: ["helpline", "You've ridden a long way to see me."],
    unseen: ["helpline", "I never saw you on the train."],
  },
  last: {
    wrong: ["helpline", "And you were so sure about this."],
    right: ["helpline", "And you were never wrong. Don't tell anybody."],
    answered: ["helpline", "You answer when somebody asks you. How useful."],
    silent: ["helpline", "You never answer anybody. Why not?"],
  },
} satisfies Record<string, Record<string, Line>>;

export const MORNING: { room: Line[]; call: Line[]; way: Line[]; ride: RideLines[]; whistle: Line[]; pullsIt: Line[]; shallI: Line[]; itsNothing: Line[]; lampOnBoxes: Line[]; last: Line[]; reply: Line[]; real: Line[]; goodbye: Line[] } = {
  room: [["gm9", "Good morning! Everybody has a new lock."]],
  /** The Helpline, on the telephone. */
  call: WHO_CALLED.envelope,
  way: [["gm9", "One last ride. Come on!"]],
  ride: [
    // "In total, 278 unique participants from 56 countries have sent the Torch" https://bitcoinmagazine.com/articles/vidi-vici-satoshi-lightning-torch-has-reached-its-final-destination/ (read 30 December 2026)
    { hall: 1, about: "scene", lines: [["gm9", "We rode past one thing: 2019. Somebody sends a stranger a little money, to pass on."]] },
    // "In total, 278 unique participants from 56 countries have sent the Torch" https://bitcoinmagazine.com/articles/vidi-vici-satoshi-lightning-torch-has-reached-its-final-destination/ (read 30 December 2026)
    { hall: 3, about: "scene", lines: [["gm9", "Nobody had to do it. 278 people passed it on, in 56 countries."]] },
    // "transmute its altruistic embers into food, necessities and medicine for Venezuelans in need" https://bitcoinmagazine.com/articles/vidi-vici-satoshi-lightning-torch-has-reached-its-final-destination/ (read 30 December 2026)
    { hall: 4, about: "scene", lines: [["gm9", "In the end, the money was given to feed people in need."]] },
    { hall: 6, about: [-2.9, 1.85, 6.45], lines: [["gm9", "Grandad wrote: nice idea, won't work. We've just ridden through it."]] },
  ],
  whistle: [["gm9", "It's asking you. Pull the whistle."]],
  pullsIt: [["gm9", "I'll do it."]],
  shallI: [["gm9", "Shall I go first?"]],
  itsNothing: [["gm9", "It's probably nothing."]],
  lampOnBoxes: [["gm9", "Put the lamp on the boxes. Everybody else has."]],
  last: [["gm9", "Good morning, everybody!"]],
  reply: [["helpline", "Good morning! Can I help anybody?"]],
  // "no fault-tolerant quantum computer capable of running this algorithm exists today" https://www.ionq.com/blog/the-first-full-stack-blueprint-for-breaking-256-bit-elliptic-curve-signatures (read 30 December 2026)
  // "no publicly known quantum computer can break the signatures that protect Ethereum accounts" https://pq.ethereum.org/faq/ (read 30 December 2026)
  real: [["gm9", "The halls are toys, and nobody has built that computer yet. The years were real."]],
  goodbye: [["gm9", "People said blockchain is probably nothing."], ["gm9", "So, was it nothing?"]],
};
/** What GM-9 says to either answer. Both are worth the same, and nobody answers for the player. */
export const VERDICT = {
  nothing: ["gm9", "Fair enough. You did look."],
  something: ["gm9", "Then it was probably something."],
  unsaid: ["gm9", "You needn't say. The box stays open."],
} satisfies Record<string, Line>;
/** All that is told as if it were so and isn't. `MORNING.real` owns up to it. */
export const PRETEND = ["a computer that opens every old lock"] as const;

/** The brown envelope with a yellow stamp, where she sent one that day. Each says all of it: somebody may meet only one. */
export const ENVELOPES: Partial<Record<ChapterId, { hall: number; line: Line }>> = {
  kitties: { hall: 4, line: ["gm9", "Ines sends her mother money every month. This time the cats are in the way."] },
  defi: { hall: 0, line: ["gm9", "Ines has sent her mother money again. This time it got there."] },
  halt: { hall: 3, line: ["gm9", "Ines sent her mother money today. She didn't need the shop for that."] },
  weekend: { hall: 2, line: ["gm9", "Ines has sent her mother digital dollars. This weekend they're worth a little less."] },
  locks: LAST_ENVELOPE,
};

/** Rides after which it is morning. */
const PIG_IS_MENDED = 12;
/** Touching things. The later ones come as the game darkens. */
export const LOOK: Record<string, { from: number; line: Line }[]> = {
  pig: [
    { from: 0, line: ["gm9", "That's my piggy bank. It's having a rest."] },
    { from: PIG_IS_MENDED, line: ["gm9", "New words. Don't ask me, I won't say."] },
  ],
  stove: [{ from: 0, line: ["gm9", "That's the stove. It used to be a computer, and it got too hot."] }],
  coats: [{ from: 0, line: ["gm9", "Those coats aren't ours. Leave them, please."] }],
  tin: [{ from: 0, line: ["gm9", "Don't move the tin. It holds everything up."] }],
  board: [{ from: 0, line: ["gm9", "That says how many days there was no robbery. We rub it out so often, there's a hole in it."] }],
  window: [{ from: 0, line: ["gm9", "It's sunny. It's always four o'clock."] }],
  wire: [{ from: 2, line: ["gm9", "The telephone wire goes down. Why does it go down?"] }],
  clock: [{ from: 0, line: ["gm9", "That clock always says ten past ten. It's right twice a day."] }],
  shelf: [{ from: 0, line: ["gm9", "Was it nothing? Do a job on a ride, and a piece goes here."] }],
  plug: [{ from: 0, line: ["gm9", "TAPE plays a recording, and TODAY is live. They're both true."] }],
  poster: [{ from: 0, line: ["gm9", "That poster says: turn it off. I don't like that poster."] }],
};

export const BARKS = {
  flat: [["gm9", "The lamp's tired. Read something, and it wakes up."]],
  approval: [["gm9", "Somebody told a machine: take as much as you like. That's never a good idea."]],
  approvalAgain: [["gm9", "This paper says: take everything. Read before you sign."]],
  tug: [["gm9", "You can't take that. You can only look."]],
  gap: [["gm9", "There's a gap in that wall, and trees behind it. It's probably nothing."]],
} satisfies Record<string, Line[]>;
