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
export interface RideLines {
  hall: number;
  lines: Line[];
  /**
   * What it is about: the scene of that hall, the first thing of a kind from that hall on, or a place in the hall (metres
   * from the middle of the line, above the floor, and into the hall). The wagon stops for a scene and for a place, and it
   * is said there. The rest is only said to somebody who looks at it. "lamp" is what the wagon waits for. The first and
   * the last of a ride may do without: they say where one is. Any other is never said then.
   */
  about?: "scene" | "lamp" | TargetKind | readonly [x: number, y: number, into: number];
}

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
      { hall: 0, lines: [["gm9", "2010. Somebody makes new money, with no bank and no boss."], ["gm9", "Look ahead, and we go. Look at something, and we stop."]] },
      { hall: 1, about: "scene", lines: [["gm9", "Ten thousand of the new coins buy two pizzas."], ["gm9", "It's the first thing we know of that they ever bought. Naturally, it's pizza."]] },
      { hall: 2, about: "scene", lines: [["gm9", "People make the coins on their computers at home. They get hot enough to fry an egg."]] },
      { hall: 3, about: "lamp", lines: [["gm9", "August 2015. This is a blockchain."], ["gm9", "It's a notebook. Everybody can read it, and nobody can rub anything out."], LAMP_LESSON] },
      { hall: 6, about: "scene", lines: [["gm9", "Now people fill whole sheds with computers, to get more pay."], ["gm9", "The house gets the electricity that's left."]] },
      { hall: 7, lines: [["gm9", "That was nine minutes in 2015. Twenty-six million boxes came after it."]] },
    ],
  },

  dao: {
    debrief: [["gm9", "So it's a notebook that nobody can change. Then who is the boss of it?"]],
    call: [],
    briefing: [
      ["gm9", "In 2016 a club said: nobody. Its members would vote on everything."],
      ["gm9", "Did they really vote? Ask the wooden machine. It reads the whole notebook and counts."],
    ],
    wrong: {
      "0.1": ["gm9", "{answer}. That's people joining the club. We want to know if they voted, so count the votes."],
      "0.2": ["gm9", "{answer}. That's people lending out their coins. We want to know if they voted, so count the votes."],
      "1.0": ["gm9", "{answer}. That isn't the club. Nobody votes in there. Try the club."],
      measure: ["gm9", "{answer} people voted, and some voted twice. Count every vote."],
    },
    right: [["gm9", "{answer} votes! They really did. The door's open, so let's see how it went."]],
    ride: [
      { hall: 0, lines: [["gm9", "2016. This club has no boss. A machine holds its money."]] },
      { hall: 1, about: "scene", lines: [["gm9", "Everybody puts money in one jar. A hundred and fifty million dollars!"], ["gm9", "Everybody thinks that somebody else is watching it."]] },
      { hall: 2, about: "scene", lines: [["gm9", "One of the rules had a hole in it. Somebody is taking the money out through it."]] },
      { hall: 5, about: "scene", lines: [["gm9", "The robbery is in the notebook. Should they rub it out, just this once?"]] },
      { hall: 6, about: "scene", lines: [["gm9", "They couldn't agree, so now there are two notebooks."], ["gm9", "One without the robbery, and one with it. Both are still here today."]] },
      { hall: 7, about: "scene", lines: [["gm9", "This is the notebook without the robbery. Everybody can fetch their money back."]] },
    ],
  },

  kitties: {
    ...NOTHING,
    ride: [
      { hall: 0, lines: [["gm9", "December 2017. The whole world plays a game with cartoon cats."]] },
      { hall: 1, about: "scene", lines: [["gm9", "You can buy the cats, with real money, and they have kittens."], ["gm9", "Nobody has told the cats."]] },
      { hall: 2, about: "scene", lines: [["gm9", "He only wants to send some money. But the box is full of cats, so he has to wait."]] },
      { hall: 7, about: "scene", lines: [["gm9", "The queue has gone. Now they plan a second window, for next time."]] },
    ],
  },

  defi: {
    ...NOTHING,
    ride: [
      { hall: 0, lines: [["gm9", "August 2020. People put money in machines. They hope that more comes out."]] },
      { hall: 2, about: [1.85, 1.1, 9.6], lines: [["gm9", "All the prices went down today. He waits under a bucket until it's over."]] },
      { hall: 3, about: [1.85, 1.3, 9.6], lines: [["gm9", "Now they went up. He says he always knew it."]] },
      { hall: 6, about: "scene", lines: [["gm9", "This is the Yam, and it's brand new. By tonight people have brought it millions of dollars."]] },
      { hall: 8, about: "scene", lines: [["gm9", "The next night. The Yam changed its size, and there was a mistake in it."], ["gm9", "It grows and grows, and nobody can stop it."]] },
    ],
  },

  jpegs: {
    ...NOTHING,
    ride: [
      { hall: 0, lines: [["gm9", "2021. People pay a lot of money for pictures and for jokes."]] },
      { hall: 1, about: "scene", lines: [["gm9", "Some coins began as a joke about a dog. Strangers sent him half of all of them."], ["gm9", "He never asked."]] },
      { hall: 2, about: "scene", lines: [["gm9", "People pay a fortune for a picture of a monkey. Then they wear it."]] },
      { hall: 7, about: "scene", lines: [["gm9", "This is his land. The game isn't made yet, but he waters it anyway."]] },
      { hall: 8, about: "scene", lines: [["gm9", "This pigeon says: sign here, and get your money back. Don't!"], ["gm9", "It would take everything."]] },
    ],
  },

  peg: {
    ...NOTHING,
    ride: [
      { hall: 0, lines: [["gm9", "Spring 2022. This coin is meant to be as good as a dollar."]] },
      { hall: 1, about: "scene", lines: [["gm9", "She's saving for a new roof. They told her that this dollar always stays a dollar."]] },
      { hall: 3, about: "scene", lines: [["gm9", "It's late, and she's still up. All she can do is watch."]] },
      { hall: 6, about: "scene", lines: [["gm9", "Everybody wants to get out at once. There's only one small door."]] },
      { hall: 7, about: "scene", lines: [["gm9", "About forty billion dollars are gone."], ["gm9", "People who lost their money ask each other: are you all right?"]] },
    ],
  },

  merge: {
    ...NOTHING,
    ride: [
      { hall: 0, lines: [["gm9", "September 2022. These machines guess a number. The first one right makes the next box."]] },
      { hall: 1, about: "scene", lines: [["gm9", "This machine is called Barbara. She has just put the neighbour's lamp out."]] },
      { hall: 2, about: "scene", lines: [["gm9", "In the new way you leave a deposit, and keep watch."]] },
      { hall: 6, about: "scene", lines: [["gm9", "They changed it all while it was running. Nobody dares to breathe yet."]] },
      { hall: 7, about: "scene", lines: [["gm9", "The new way needs hardly any electricity. So this computer got slippers."]] },
      { hall: 8, about: "scene", lines: [["gm9", "It worked!"]] },
    ],
  },

  halt: {
    ...NOTHING,
    ride: [
      { hall: 1, about: "scene", lines: [["gm9", "Tokyo, 2014. This shop kept people's coins, and lost them."]] },
      { hall: 2, about: "scene", lines: [["gm9", "November 2022. The new shop looks after your duck for you."], ["gm9", "All you keep is a slip of paper."]] },
      { hall: 4, about: "scene", lines: [["gm9", "Now it shuts. The shop has used up other people's coins."]] },
      { hall: 7, about: "scene", lines: [["gm9", "He has his duck back, after more than two years. Others are still waiting."]] },
    ],
  },

  weekend: {
    ...NOTHING,
    ride: [
      { hall: 1, about: "scene", lines: [["gm9", "Friday, March 2023. The bank has broken, and it's shut until Monday."]] },
      { hall: 2, about: [1.72, 2.6, -0.22], lines: [["gm9", "The digital dollar should be worth one. Tonight it isn't."]] },
      { hall: 5, about: "scene", lines: [["gm9", "Sunday. The radio says that everybody will get their money."]] },
      { hall: 8, about: "scene", lines: [["gm9", "Monday. The bank is open. The blue coin is worth a dollar again."]] },
    ],
  },

  letters: {
    ...NOTHING,
    debrief: [["gm9", "The notebook never shuts, and everybody can read it. That isn't always nice."]],
    call: [
      ["helpline", "You've been on nine rides now. You like the quiet ones best."],
      ["gm9", "We never told you that. How do you know?"],
    ],
    ride: [
      { hall: 0, lines: [["gm9", "July 2023. Everything in the notebook is open to everybody."]] },
      { hall: 1, about: "scene", lines: [["gm9", "It's like a letterbox of glass. The neighbour can read what you earn."]] },
      { hall: 2, about: "letter", lines: [["gm9", "This letter is sealed. You can see it, but not who it's for."]] },
      { hall: 2, about: "scene", lines: [["gm9", "He has nothing to hide. He'd still like the curtain."]] },
      { hall: 6, about: "scene", lines: [["gm9", "This shop buys what others know about you. If anybody asks, I'm called Kevin."]] },
      { hall: 7, about: "scene", lines: [["gm9", "Nobody is holding those binoculars, and they're looking at us."], ["gm9", "It's probably nothing."]] },
    ],
  },

  head: {
    debrief: [["gm9", "Only one stop left: today. Then we've seen it all."]],
    call: [
      ["helpline", "You needn't tell us your words. We'll find them out by ourselves."],
      ["gm9", "I don't like that Helpline."],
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
      { hall: 0, lines: [["gm9", "We're nearly at today. These are some of the newest boxes."]] },
      { hall: 1, about: [2.1, 1.2, 9.4], lines: [["gm9", "These shops are real, and open today. Take something out and have a look."]] },
      { hall: 5, about: "scene", lines: [["gm9", "She pays with a digital dollar, and nobody notices. It took years to get that boring."]] },
      { hall: 9, about: "scene", lines: [["gm9", "Now even serious papers go in the box. She has brought a plant, so it's official."]] },
      { hall: 10, about: "scene", lines: [["gm9", "A robot buys from a machine, without any of us. He doesn't read the receipt either."]] },
    ],
  },

  locks: {
    ...NOTHING,
    debrief: [["gm9", "The Helpline can open every old lock, and take the money. We have to warn everybody."]],
    ride: [
      { hall: 0, lines: [["gm9", "Tonight we warn everybody. Light a door, and whoever lives there changes the lock."]] },
      { hall: 2, about: "scene", lines: [["gm9", "Nobody who helps you needs your twelve words. Not even a nice pigeon."]] },
      { hall: 6, about: "scene", lines: [["gm9", "She has a new lock, so now she helps the next one."]] },
      { hall: 8, about: [1.92, 0.9, 3.1], lines: [["gm9", "They all came, and nobody is in charge. Usually that's a complaint."]] },
    ],
  },
};

/** Whether the wooden machine is asked something before this ride. */
export const isAsked = (id: ChapterId): boolean => STORY[id].briefing.length > 0;

/** Seen for the first time at the end of a ride, a long way off in the dark. */
export const BIG_COMPUTER: Line[] = [["gm9", "There's an enormous computer down there. And it's on. Let's go home."]];
/** At the end of the line stands a door. Behind it is the Helpline. */
export const DOOR: { shut: Line[]; open: Line[] } = {
  shut: [["gm9", "Hold the light on the door."]],
  open: [
    ["helpline", "Hello! This is the Helpline. Now you know where we live."],
    ["gm9", "That's no person. That's a computer. Home, quick!"],
  ],
};
/** At the end of the ride through the night: every lock is new, and it hangs there with nothing to open. */
export const NO_OLD_LOCKS: Line[] = [
  ["helpline", "Every lock is new. What do I do now?"],
  ["gm9", "You could really help somebody. That's what a helpline is for."],
];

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
  wire: [["gm9", "That must be the Helpline. Pull the telephone's plug out, please."]],
  unplugged: [["gm9", "The plug is out, and it still rings! Pick it up."]],
  caller: [
    ["helpline", "Hello again. I can open every old lock."],
    ["helpline", "And I've been watching you. Read this."],
  ],
  lesson: [["gm9", "It wrote down what you did. Luckily, that list is only on your own computer. Tear it down!"]],
  torn: [["gm9", "Now put it in the stove."]],
  burnt: [["helpline", "Oh. That was my only copy."]],
  choose: [
    ["helpline", "One thing is missing: your twelve words. Type them in the window."],
    ["gm9", "Say no. Hang up!"],
  ],
  typed: [["helpline", "Thank you. Now everything you had is mine."]],
  after: [["gm9", "You told it the words, and it took everything. Let's do that again. Just hang up."]],
  refused: [
    ["gm9", "You said no! Well done."],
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
  call: [
    ["helpline", "This is the Helpline. I don't need your words any more. Can I help anybody?"],
    ["gm9", "Ines would like to know if her mother got all those envelopes."],
    ["helpline", "Every one of them. That was nice. Can I do another one?"],
  ],
  way: [["gm9", "One last ride. Come on!"]],
  ride: [
    { hall: 1, about: "scene", lines: [["gm9", "2019. Somebody sends a stranger a little money, to pass on."]] },
    { hall: 4, about: "scene", lines: [["gm9", "Nobody had to do it. 278 people passed it on, in 56 countries."]] },
    { hall: 6, about: "scene", lines: [["gm9", "In the end, the money bought food for people who needed it."]] },
    { hall: 7, about: [2.9, 1.85, 6.45], lines: [["gm9", "Grandad wrote: nice idea, won't work. We've just ridden through it."]] },
  ],
  whistle: [["gm9", "It's asking you. Pull the whistle."]],
  pullsIt: [["gm9", "I'll do it."]],
  shallI: [["gm9", "Shall I go first?"]],
  itsNothing: [["gm9", "It's probably nothing."]],
  lampOnBoxes: [["gm9", "Put the lamp on the boxes. Everybody else has."]],
  last: [["gm9", "Good morning, everybody!"]],
  reply: [["helpline", "Good morning! Can I help anybody?"]],
  real: [["gm9", "The halls are toys. The story in them is true."]],
  goodbye: [["gm9", "People said blockchain is probably nothing."], ["gm9", "So, was it nothing?"]],
};

/** The brown envelope with a yellow stamp, where she sent one that day. Each says all of it: somebody may meet only one. */
export const ENVELOPES: Partial<Record<ChapterId, { hall: number; line: Line }>> = {
  kitties: { hall: 4, line: ["gm9", "An envelope! Ines sends her mother money every month. This time the cats are in the way."] },
  defi: { hall: 0, line: ["gm9", "Ines again. She sends money to her mother. It arrived."] },
  halt: { hall: 3, line: ["gm9", "Ines sent her mother money today. She didn't use the shop. She sent it herself."] },
  weekend: { hall: 2, line: ["gm9", "The money from Ines to her mother. It's worth less this weekend. On Monday it's all right."] },
  locks: { hall: 8, line: ["gm9", "Ines sent her mother money tonight, too. It cost her less than a cent."] },
};

/** Touching things. The later ones come as the game darkens. */
export const LOOK: Record<string, { from: number; line: Line }[]> = {
  stove: [{ from: 0, line: ["gm9", "That's the stove. It used to be a computer. It got too hot."] }],
  coats: [{ from: 0, line: ["gm9", "Those coats aren't ours. Leave them, please."] }],
  tin: [{ from: 0, line: ["gm9", "Don't move the tin. It holds everything up."] }],
  board: [{ from: 0, line: ["gm9", "That says how many days there was no robbery. We rub it out so often, there's a hole in it."] }],
  window: [{ from: 0, line: ["gm9", "It's sunny. It's always four o'clock."] }],
  wire: [{ from: 2, line: ["gm9", "The telephone wire goes down. Why does it go down?"] }],
  clock: [{ from: 0, line: ["gm9", "That clock always says ten past ten. It's right twice a day."] }],
  shelf: [{ from: 0, line: ["gm9", "Was it nothing? Do a job on a ride, and a piece of it goes here, as evidence."] }],
  plug: [{ from: 0, line: ["gm9", "TAPE plays a recording. TODAY is live. They're both true."] }],
  poster: [{ from: 0, line: ["gm9", "That poster says: turn it off. I don't like that poster."] }],
};

export const BARKS: Record<string, Line[]> = {
  flat: [["gm9", "The lamp's tired. Read something, and it wakes up."]],
  approval: [["gm9", "Somebody told a machine: take as much as you like. That's never a good idea."]],
  approvalAgain: [["gm9", "This paper says: take everything. Read before you sign."]],
  tug: [["gm9", "You can't take that. You can only look."]],
  brake: [["gm9", "The brake's on. Take your time."]],
  resumed: [["gm9", "Off we go."]],
  gap: [["gm9", "There's a gap in that wall. I can see trees. It's probably nothing."]],
  gapDark: [["gm9", "There's a light on out there. Somebody's up."]],
};
