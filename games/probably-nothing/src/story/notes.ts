import type { ChapterId } from "../../shared/chapters.ts";
import type { TargetKind } from "../../shared/types.ts";

/**
 * Whoever built the railway has overheard the grown-ups, and wrote down what their words mean.
 * Everything here is true. The spelling is their own.
 */
export interface Note {
  /** The grown-up word. */
  title: string;
  text: string;
  color: "yellow" | "pink" | "blue" | "green";
}

const note = (hall: number, color: Note["color"], title: string, text: string) => ({ hall, note: { title, text, color } });

/** Stuck up just before the word matters. `hall` is counted from the first. */
export const RIDE_NOTES: Record<ChapterId, { hall: number; note: Note }[]> = {
  dyor: [
    note(2, "yellow", "ADDRESS", "Where something lives. 0x and then forty letters and numbers. You'd think they'd just say Steve's house."),
    note(9, "pink", "DO YOUR OWN RESEARCH", "Grown-up for \"don't blame me\". But it IS a good idea."),
    note(18, "blue", "VERIFIED", "The machine's recipe is up where anybody can read it. Doesn't mean it's a GOOD recipe."),
    note(30, "green", "NOT FINANCIAL ADVICE", "What they say just before giving you some."),
  ],
  genesis: [
    note(5, "pink", "TRANSACTION", "One thing somebody did. Like \"I gave Sam two pounds.\" It has three sylables so it sounds like work."),
    note(10, "yellow", "BLOCKCHAIN", "A block is a box of things people did. Each points at the one before."),
    note(18, "green", "MINER", "Makes the next block and gets paid for it. No digging. They just liked the hats."),
  ],
  dao: [
    note(2, "blue", "DAO", "A club that runs on votes and a machine. No boss."),
    note(12, "yellow", "SMART CONTRACT", "A machine that does exactly what its rules say. It never stops to think."),
    note(18, "green", "FORK", "Nobody could rub the robbery out. Enough people agreed to give the money back, so the railway split in two."),
  ],
  kitties: [
    note(2, "pink", "TOKEN", "A coin or ticket that somebody made up. Anybody can make one. That's the good part AND the bad part."),
    note(13, "green", "FAILED", "It didn't work, but the computers still did the trying. So you still pay."),
    note(24, "yellow", "GAS", "What you pay to get into a box. Here, it's buttons. Six places."),
  ],
  defi: [
    note(2, "green", "DEFI", "Banks, but with robots instead of people in ties. The robots don't go home. They don't say sorry either."),
    note(13, "yellow", "LIQUIDITY POOL", "Two piles and no shopkeeper. Yams go in. Lemons come out."),
    note(35, "blue", "YIELD", "Extra money for leaving your money somewhere. If you can't see who pays it, it might be you."),
  ],
  jpegs: [
    note(21, "green", "MINT DAY", "When the new ones come out and everybody pushes. Like the last bus."),
    note(30, "blue", "APPROVAL", "You tell a robot \"you may take my things.\" Always read how MANY things."),
    note(41, "yellow", "NFT", "Anybody can copy the picture. The gold label says which one is yours."),
  ],
  peg: [
    note(9, "blue", "PEG", "The promise that one coin is one dollar. Like a coat peg. It's only as good as the wall."),
    note(16, "pink", "BACKED BY", "What's in the cupboard behind the promise. You're allowed to ask to see the cupboard."),
    note(24, "yellow", "STABLECOIN", "A coin that promises to be worth one dollar. Always ask what's behind it."),
  ],
  merge: [
    note(3, "yellow", "PROOF OF WORK", "Lots of computers guess a number. First one right makes the next box. Then they all start AGAIN."),
    note(23, "green", "PROOF OF STAKE", "You leave a deposit to help run the railway. Cheat, and you lose some."),
    note(30, "blue", "THE MERGE", "The day they stopped the guessing. It saved more than 99% of the electricity. Nobody even got cake."),
  ],
  halt: [
    note(3, "blue", "EXCHANGE", "A shop where you swap coins. It'll mind yours for you. Then it's the shop that has them. You have a promise."),
    note(12, "yellow", "WITHDRAWAL", "Asking for your own money back. You shouldn't have to ask nicely."),
    note(20, "pink", "COLLATERAL", "Something you hand over to prove you'll pay. It's cheating if you drew it yourself."),
    note(37, "green", "YOUR OWN WALLET", "No shop. You keep the keys, so nobody can say no. It's good advice. But NOT to somebody who's crying. Not today."),
  ],
  weekend: [
    note(2, "yellow", "USDC", "A digital dollar. A company keeps a real dollar's worth of stuff for every one. Some was in THAT bank."),
    note(8, "blue", "BANK RUN", "Everybody wants their money at once and it isn't all in the building. There's not much actual running."),
    note(16, "pink", "RESERVES", "The real dollars in the cupboard. Good if you can see them. Better if they're not all in one cupboard."),
    note(31, "green", "OPENING HOURS", "The notebook hasn't got any. It was open on Saturday. It was open on CHRISTMAS."),
  ],
  letters: [
    note(3, "pink", "PRIVACY", "It's not having something to hide. It's having a door on the bathroom."),
    note(8, "yellow", "PUBLIC KEY", "The half of your lock that everybody can see. It's meant to be out. It's just a picture of a lock."),
    note(14, "blue", "PRIVATE KEY", "A huge secret number. Whoever knows it IS you. They call it private because it's REALLY private."),
    note(22, "green", "SIGNATURE", "A sum that proves you have the key, without showing the key. No pen. No squiggle."),
    note(30, "pink", "QUANTUM COMPUTER", "A very cold computer that could do one special sum backwards. Locks are made of that sum. Uh oh."),
  ],
  head: [
    note(2, "yellow", "HEAD OF THE CHAIN", "The newest box. There's a newer one about every twelve seconds. So, not this one any more."),
    note(7, "blue", "REORG", "Sometimes the newest box gets swapped, before the glue's dry. Good indexers notice and fix their answer."),
    note(13, "pink", "MEMECOIN", "A coin that's a joke. People buy it because it's funny. Then it isn't, then it is."),
    note(18, "green", "RATE LIMIT", "\"You're asking too much, go away for a bit.\" My sister has one."),
    note(25, "blue", "LAYER TWO", "A quicker railway next door. It does the work there and posts the notes back here. Much cheaper."),
    note(31, "yellow", "INDEXER", "A friend who reads EVERYTHING once and remembers, so nobody has to read it all again. I want one for homework."),
    note(37, "pink", "SEED PHRASE", "Twelve words that make all your keys. Never tell ANYBODY. Especially if they ask nicely."),
  ],
  locks: [
    note(3, "blue", "POST-QUANTUM LOCK", "A lock made of a different sum, that the cold computer isn't known to be any good at."),
    note(9, "yellow", "SMART ACCOUNT", "An account that's a little robot, so you can teach it new tricks. Like a new lock. Same name on the door."),
    note(15, "pink", "OPEN SOURCE", "The recipe's on the fridge. Anybody can read it, or fix it, or take it home."),
    note(24, "green", "DECENTRALISED", "Nobody's in charge. So everybody has to be, a bit. It's a lot of sylables for sharing."),
    note(36, "yellow", "ONCHAIN", "It's written in the notebook. That's it. That's all it means. They say it like it's a spell."),
  ],
};

/** Stuck on things in the room. Keyed by what they are stuck to. */
export const ROOM_NOTES: Record<string, Note> = {
  notebook: { title: "BLOCKCHAIN", text: "One notebook. Everybody has the same copy. You can't rub things out. Go on. Try.", color: "yellow" },
  terminal: { title: "TERMINAL", text: "Ask it a question about the notebook. You pick three things. You can't break it. I tried.", color: "yellow" },
  phone: { title: "TELEPHONE", text: "When it rings it's the man with the long words. He means well. I think.", color: "pink" },
  door: { title: "THE MINE", text: "Opens when you've got the answer. Then you ride and look at things. That's the game.", color: "green" },
  stove: { title: "MINING RIG", text: "A computer for guessing numbers. It got so hot you could make toast. Best thing it ever did.", color: "yellow" },
  window: { title: "WINDOW", text: "A window is only for looking OUT of. If one asks YOU something, don't answer.", color: "blue" },
  plates: { title: "SEED PHRASE", text: "Twelve words that open everything. Real ones are secret. Never type yours in because somebody asked.", color: "pink" },
  spike: { title: "NOTIFICATION", text: "Somebody asking you something. Grown-ups have thousands and don't read them.", color: "yellow" },
  send: { title: "SIGNING", text: "Pressing it means \"yes, this is really me.\" So only press it when it's really you.", color: "pink" },
  clock: { title: "TIMESTAMP", text: "Every box says what time it was made. This clock says ten past ten. It's not very good.", color: "blue" },
  coats: { title: "ANONYMOUS", text: "On there you're just a long number. But if people learn which number is you, they can read the lot.", color: "green" },
  board: { title: "EXPLOIT", text: "Somebody found a hole in the rules and climbed through. \"But the rules let me\" doesn't work on Mum.", color: "yellow" },
  tin: { title: "COLD STORAGE", text: "Keeping your keys somewhere that isn't on the internet. Doesn't have to be cold. A tin's fine.", color: "blue" },
  lamp: { title: "TRANSPARENCY", text: "Anybody can look. That's only any good if somebody does. That's you. Hold it steady.", color: "green" },
};

/** Stands beside the choices on the terminal. */
export const TERMINAL_WORDS = {
  contract: { plain: "A machine that lives on the chain and follows its own rules.", joke: "Like a vending machine, with nobody to ring when it jams." },
  event: { plain: "A note the machine writes down each time it does something.", joke: "It's a receipt. Calling it an event got more people to come." },
  count: { plain: "How many times did it happen?", joke: "One, two, three. This part has not been improved since fingers." },
  unique: { plain: "How many different ones were there? Each is counted once, however often it turns up.", joke: "A wallet isn't quite a person. Some people have forty. Some are a robot." },
  sum: { plain: "Add up all the amounts.", joke: "Like the bottom of a bill, but it's everybody's." },
  indexer: { plain: "A very patient friend who reads everything once, so nobody has to again.", joke: "Never sighs, either." },
  config: { plain: "What to read: which chain, which machine, which notes, and where to start.", joke: "It's a shopping list. Shopping lists don't usually mind about spaces." },
  handler: { plain: "What to do each time one of those notes turns up.", joke: "\"Got one. Add one.\" People have whole careers doing this." },
  run: { plain: "Off it goes, to read what really happened. It's real code, and it's yours to take home.", joke: "Go on. The worst it can do is tell you something true." },
} satisfies Record<string, { plain: string; joke: string }>;

/** What each kind of thing on the shelves is. */
export const TAG_WORDS: Record<TargetKind, string> = {
  reward: "Wages for making this block",
  eth: "Somebody sent somebody money",
  token: "Somebody sent somebody a token",
  mint: "A new one-off, just made",
  nft: "A one-off, changing hands",
  approval: "Permission to take somebody's coins",
  swap: "One coin traded for another",
  kitty: "A cartoon kitten was born",
  deploy: "A new machine, switched on",
  failed: "Didn't work. Paid for it anyway",
  stake: "A deposit, for keeping watch",
  vote: "Somebody said yes or no",
  blob: "Notes posted from a cheaper railway",
  letter: "Money in a sealed envelope",
  envelope: "Ines, sending money to her mother",
};
