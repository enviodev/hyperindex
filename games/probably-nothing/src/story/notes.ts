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
    note(2, "yellow", "ADDRESS", "Where a coin lives. It's 40 letters and numbers. Nobody can remember them."),
    note(9, "pink", "LOOK FIRST", "Look at it yourself before you give it anything."),
    note(18, "blue", "VERIFIED", "Anybody can read how this machine works. It can still be a bad machine."),
  ],
  genesis: [
    note(5, "pink", "TRANSACTION", "One thing somebody did. Like: I gave Sam two pounds."),
    note(10, "yellow", "BLOCKCHAIN", "Boxes in a row. Each one is tied to the one before."),
    note(18, "green", "MINER", "Makes the next box and gets paid for it. They don't dig. They just like the hats."),
  ],
  dao: [
    note(2, "blue", "DAO", "A club that runs on votes and a machine. No boss."),
    note(12, "yellow", "SMART CONTRACT", "A machine that does just what its rules say. Even if they're wrong."),
  ],
  kitties: [
    note(13, "green", "FAILED", "It didn't work. You still pay."),
    note(24, "yellow", "GAS", "What you pay to get into a box. When it's full, you pay more."),
  ],
  defi: [
    note(13, "yellow", "LIQUIDITY POOL", "Yams go in. Lemons come out. The fewer lemons, the more they cost."),
    note(35, "blue", "YIELD", "Money for leaving your money here. If you can't see who pays, it might be you."),
  ],
  jpegs: [
    note(30, "blue", "APPROVAL", "You tell a machine: you may take my things. Read HOW MANY."),
    note(41, "yellow", "NFT", "Anybody can copy the picture. The gold label says which one is yours."),
  ],
  peg: [note(24, "yellow", "STABLECOIN", "A coin that promises to be worth one dollar. Ask what's behind it.")],
  merge: [
    note(23, "green", "PROOF OF STAKE", "You leave a deposit to help run the railway. Cheat, and you lose some."),
    note(30, "blue", "THE MERGE", "The day they stopped guessing. It saved nearly all the electricity. There was no cake."),
  ],
  halt: [note(26, "pink", "CUSTODY", "Somebody else looks after your things. All you have is a string.")],
  weekend: [
    note(2, "yellow", "USDC", "A digital dollar. A company keeps real money for each one. Some was in THAT bank."),
    note(25, "pink", "RESERVES", "The real dollars behind the digital one. Some are in this bank."),
    note(31, "green", "OPEN", "The notebook never shuts. Not on Saturday. Not at CHRISTMAS."),
  ],
  letters: [
    note(3, "pink", "PRIVACY", "It's like a door on the bathroom. You don't have to say why."),
    note(13, "yellow", "STEALTH ADDRESS", "Everybody can see the letter. Nobody can see who it's for."),
    note(30, "pink", "QUANTUM COMPUTER", "A very cold computer that could open old locks. As far as we know, nobody has a big one yet."),
  ],
  head: [
    note(7, "blue", "REORG", "The newest box can still change. Wait a minute before you believe it."),
    note(20, "yellow", "INDEXER", "It reads the whole notebook once and remembers."),
    note(37, "pink", "SECRET WORDS", "Twelve words that open everything. Never tell ANYBODY. Even if they say please."),
  ],
  locks: [
    note(3, "pink", "NEW LOCKS", "In real life you needn't hurry. A message that says hurry is a trick."),
    note(9, "yellow", "SMART ACCOUNT", "Like a little robot. You can teach it a new lock."),
    note(18, "green", "DECENTRALISED", "Nobody's in charge. If you need help, you ask everybody."),
  ],
};

/** Stands beside the empty box at the end of the line. */
export const EMPTY_BOX_NOTE: Note = { title: "PERMISSIONLESS", text: "This box is empty. Anybody may go first.", color: "yellow" };

/** Stuck on things in the room. Keyed by what they are stuck to. */
export const ROOM_NOTES: Record<string, Note> = {
  notebook: { title: "BLOCKCHAIN", text: "Everybody has the same copy. You can't rub things out. Try!", color: "yellow" },
  stove: { title: "STOVE", text: "It was a computer. It got so hot, you could make toast.", color: "yellow" },
  window: { title: "WINDOW", text: "You look out of a window. If a window asks YOU something, don't answer.", color: "blue" },
  plates: { title: "SEED PHRASE", text: "Twelve words that open everything. Never tell anybody yours.", color: "pink" },
  spike: { title: "NOTIFICATION", text: "Somebody is asking you something.", color: "yellow" },
  send: { title: "SIGNING", text: "Pressing it means YES. So look first.", color: "pink" },
  board: { title: "EXPLOIT", text: "Somebody found a hole in the rules and climbed through. I'm not allowed to do that.", color: "yellow" },
  tin: { title: "KEYS", text: "Mum keeps the keys in here. Don't lose the tin.", color: "blue" },
};

/** What each kind of thing on the shelves is. */
export const TAG_WORDS: Record<TargetKind, string> = {
  reward: "Pay for making this box",
  eth: "Somebody sent somebody money",
  token: "Somebody sent somebody a coin",
  mint: "A new picture, just made",
  nft: "A picture gets a new owner",
  approval: "Permission to take somebody's coins",
  swap: "One coin traded for another",
  kitty: "A cartoon kitten was born",
  deploy: "A new machine",
  failed: "They still paid for it",
  stake: "A deposit: I promise to be good",
  vote: "Somebody said yes or no",
  blob: "A parcel from the railway next door",
  letter: "Money in a sealed envelope",
  envelope: "Money for somebody's mother",
};
