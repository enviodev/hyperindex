import type { ChapterId } from "../../shared/chapters.ts";
import type { TargetKind } from "../../shared/types.ts";

/**
 * What the difficult words mean, in crayon.
 * Everything here is true. The spelling is their own.
 */
export interface Note {
  /** The grown-up word. */
  title: string;
  text: string;
  color: "yellow" | "pink" | "blue" | "green";
}

/** `bay` is given where the usual one is behind an arch, a bend or a scene for too long. */
export interface NotePlace {
  hall: number;
  bay?: number;
  note: Note;
}
const note = (hall: number, color: Note["color"], title: string, text: string, bay?: number): NotePlace => ({ hall, ...(bay === undefined ? {} : { bay }), note: { title, text, color } });

/** Stuck up just before the word matters, or just after the task whose answer it is. `hall` is counted from the first. */
export const RIDE_NOTES: Record<ChapterId, NotePlace[]> = {
  dyor: [
    note(2, "yellow", "ADDRESS", "Where a coin lives. It's 40 letters and numbers. Nobody can remember them."),
    note(9, "pink", "LOOK FIRST", "Look at it yourself before you give it anything."),
    note(18, "blue", "VERIFIED", "Anybody can read how this machine works. It can still be a bad machine."),
  ],
  genesis: [
    note(2, "green", "MINER", "Makes new coins on a hot computer. They don't dig. They just like the word."),
    note(3, "pink", "TRANSACTION", "One thing somebody did. Like: I gave Sam two dollars."),
    note(5, "yellow", "BLOCKCHAIN", "A notebook. Each box is one page, and tied to the one before."),
  ],
  dao: [
    note(3, "blue", "DAO", "A club that runs on votes and a machine. No boss."),
    note(4, "yellow", "SMART CONTRACT", "A machine that does just what its rules say. Even if they're wrong."),
  ],
  kitties: [
    note(3, "yellow", "GAS", "What you pay to get into a box. When it's full, you pay more."),
    note(4, "green", "FAILED", "It didn't work. You still pay."),
  ],
  defi: [
    note(5, "yellow", "LIQUIDITY POOL", "Yams go in. Lemons come out. The fewer lemons, the more they cost."),
    note(7, "blue", "YIELD", "Money for leaving your money here. If you can't see who pays, it might be you."),
  ],
  jpegs: [
    note(4, "yellow", "NFT", "Anybody can copy the picture. The gold label says which one is yours."),
    note(5, "blue", "APPROVAL", "You tell a machine: you may take my things. Read HOW MANY."),
  ],
  peg: [note(5, "yellow", "STABLECOIN", "A coin that promises to be worth one dollar. Ask what's behind it.")],
  merge: [
    note(5, "green", "PROOF OF STAKE", "Before: burn electricity to make a box. Now: leave a deposit, and take turns."),
    note(6, "blue", "THE MERGE", "The day they stopped guessing. It saved nearly all the electricity. There was no cake.", 4),
  ],
  halt: [note(7, "pink", "CUSTODY", "Somebody else looks after your things. All you have is a string.", 1)],
  weekend: [
    note(3, "yellow", "USDC", "A digital dollar. A company keeps real money for each one. Some was in THAT bank.", 1),
    note(4, "pink", "RESERVES", "The real dollars behind the digital one. Some are in this bank."),
    note(6, "green", "OPEN", "The notebook never shuts. Not on Saturday. Not at CHRISTMAS."),
  ],
  letters: [
    note(1, "pink", "PRIVACY", "It's like a door on the bathroom. You don't have to say why.", 1),
    note(6, "yellow", "STEALTH ADDRESS", "Everybody can see the letter. Only the right door knows it's for them.", 1),
    note(7, "pink", "QUANTUM COMPUTER", "A very cold computer that could open old locks. As far as we know, nobody has a big one yet.", 1),
  ],
  head: [
    note(8, "yellow", "INDEXER", "It reads the whole notebook once and remembers."),
    note(10, "pink", "SECRET WORDS", "Twelve words that open everything. Never tell ANYBODY. Even if they say please.", 1),
  ],
  locks: [
    note(2, "yellow", "SMART ACCOUNT", "Like a little robot. You can teach it a new lock."),
    note(4, "green", "DECENTRALISED", "Nobody's in charge. If you need help, you ask everybody."),
  ],
};

/** Stuck on things in the room. Keyed by what they are stuck to. */
export const ROOM_NOTES: Record<string, Note> = {
  notebook: { title: "BLOCKCHAIN", text: "A notebook. Everybody has a copy. You can't rub things out. Try!", color: "yellow" },
  stove: { title: "STOVE", text: "It was a computer. It got so hot, you could make toast.", color: "yellow" },
  window: { title: "WINDOW", text: "You look out of a window. If a window asks YOU something, don't answer.", color: "blue" },
  board: { title: "ROBBERY", text: "Somebody found a hole in the rules and climbed through. I'm not allowed to do that.", color: "yellow" },
  tin: { title: "KEYS", text: "Keep your keys yourself, in a safe place. This tin isn't one.", color: "blue" },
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
  blob: "A parcel from the notebook next door",
  letter: "Money in a sealed envelope",
  envelope: "Money for somebody's mother",
};
