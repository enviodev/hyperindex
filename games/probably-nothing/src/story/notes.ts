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
    note(1, "yellow", "BLOCK", "A box of things people did. When it's ready they glue the lid on. Forever. Even the typos."),
    note(6, "pink", "TRANSACTION", "One thing somebody did. Like \"I gave Sam two pounds.\" It has three sylables so it sounds like work."),
    note(12, "blue", "WALLET", "Doesn't have money in it! It has your KEYS in it. The money stays in the big notebook. I know."),
    note(18, "green", "MINER", "Makes the next block and gets paid for it. No digging. They just liked the hats."),
    note(24, "yellow", "HASH", "A fingerprint for a box. Change one comma and it's a totally different fingerprint."),
    note(33, "pink", "BLOCKCHAIN", "Every box has the last box's fingerprint inside. So you can't sneak back and swap one. That's the WHOLE trick."),
  ],
  dao: [
    note(2, "blue", "DAO", "A club with no boss. It means Decentralised Autonomous Organisation, which is a club with no boss."),
    note(7, "yellow", "CONTRACT", "A robot that does exactly what its rules say. Even when the rules are wrong. ESPECIALLY then."),
    note(12, "pink", "EVENT", "The robot shouting out what it just did, so people can write it down. No balloons. I checked."),
    note(18, "green", "FORK", "When people can't agree, so the railway splits and BOTH carry on. Nobody gets a spoon."),
    note(29, "blue", "IMMUTABLE", "Nobody can change it. (They changed it once. We don't talk about it. We're in it.)"),
    note(36, "yellow", "QUORUM", "How many people have to turn up before a vote counts. Mum says it's why nothing gets fixed."),
  ],
  kitties: [
    note(2, "pink", "TOKEN", "A coin or ticket that somebody made up. Anybody can make one. That's the good part AND the bad part."),
    note(6, "yellow", "GAS", "What you pay to do anything. When it's busy it costs more. It's not a gas. I asked."),
    note(12, "blue", "NFT", "A token there's only one of. Like the ticket for YOUR coat. But the coat is a cat."),
    note(20, "green", "FAILED", "It didn't work but the computers still had to try. So you still pay. Not fair, but it's fair."),
    note(29, "pink", "WORLD COMPUTER", "Everybody shares one computer. Not a fast one. Dad's phone is faster. But nobody can switch it off."),
    note(37, "yellow", "ADOPTION", "When normal people start using it. With cats it means something else. They mixed them up."),
  ],
  defi: [
    note(2, "green", "DEFI", "Banks, but with robots instead of people in ties. The robots don't go home. They don't say sorry either."),
    note(7, "yellow", "YIELD", "Extra money for leaving your money somewhere. If you can't see who pays it, it might be you."),
    note(14, "pink", "REBASE", "Everybody's number goes up or down at once. Like cutting the cake smaller so there's more cake. There isn't."),
    note(21, "blue", "MINT", "Making new coins that weren't there before. I thought I'd get a sweet."),
    note(25, "green", "LIQUIDITY", "Enough money in the machine that everybody can swap. If it's empty you have to wait. Nothing's wet."),
    note(31, "yellow", "AUDIT", "Somebody clever checks the robot for mistakes. BEFORE you put money in. Before!"),
    note(37, "pink", "IMPERMANENT LOSS", "You lent the machine two sorts of coin and got back less than if you'd just sat there."),
  ],
  jpegs: [
    note(2, "blue", "JPEG", "A picture on a computer. You can copy it. What you buy is the ticket that says it's yours."),
    note(7, "yellow", "BASE FEE", "The cheapest you can pay to get in the next box. If boxes keep filling up, it keeps going up."),
    note(15, "pink", "FLOOR PRICE", "The cheapest one in the shop. When it goes down they say the floor fell. Nobody gets hurt. Their feelings do."),
    note(21, "green", "MINT DAY", "When the new ones come out and everybody pushes. Like the last bus."),
    note(30, "blue", "APPROVAL", "You tell a robot \"you may take my things.\" Always read how MANY things."),
    note(36, "yellow", "METAVERSE", "A place that isn't there yet. You can already buy a bit of it."),
  ],
  peg: [
    note(3, "yellow", "STABLECOIN", "A coin that's supposed to always be worth one dollar. SUPPOSED is doing a lot in that sentence."),
    note(9, "blue", "PEG", "The promise that one coin is one dollar. Like a coat peg. It's only as good as the wall."),
    note(16, "pink", "BACKED BY", "What's in the cupboard behind the promise. You're allowed to ask to see the cupboard."),
    note(27, "green", "NINETEEN PERCENT", "If it's safe AND it pays loads, ask how. It isn't rude. It's the best question there is."),
  ],
  merge: [
    note(3, "yellow", "PROOF OF WORK", "Lots of computers guess a number. First one right makes the next box. Then they all start AGAIN."),
    note(11, "pink", "NONCE", "The number they were guessing. Also it's how many times you've signed. One word, two jobs."),
    note(18, "blue", "THE MERGE", "The day they stopped the guessing. It saved more than 99% of the electricity. Nobody even got cake."),
    note(28, "green", "STAKING", "You leave some coins as a promise to be good. If you cheat, they keep some. Like library books."),
    note(36, "yellow", "ROADMAP", "A list of things that will happen. Not WHEN. If you ask when, they show you the list again."),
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
