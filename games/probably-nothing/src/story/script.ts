import type { ChapterId } from "../../shared/chapters.ts";
import type { TargetKind } from "../../shared/types.ts";
import type { Speaker } from "./cast.ts";
import { KITTIES_WRONG } from "./kitties-wrong.ts";

/**
 * Everything anybody says. `pnpm record:voices` turns it into sound, so run that after changing a word.
 * `{answer}` is what the indexer in question found: the recorded one, since a voice can't count.
 */
export type Line = readonly [who: Speaker, text: string];

/** One thing to do, said twice, for somebody who doesn't find it. */
export type Nudges = readonly [Line, Line];
/** What GM-9 has been sitting on. */
export type InTheTin = "gingerbread" | "card" | "letter";

export interface ChapterStory {
  /** On the way back in, before the next question. */
  debrief: Line[];
  /** Why this chapter's question matters. */
  briefing: Line[];
  /** What each wrong turn teaches. Keyed `contract.event`, or `measure`. */
  wrong: Record<string, Line>;
  right: Line[];
  ride: RideLines[];
}
/** On the rails. `hall` is counted from the first. */
export interface RideLines {
  hall: number;
  lines: Line[];
  /**
   * Only said to somebody who looks at it: the scene of that hall, the first thing of a kind from that hall on, or a
   * place in the hall (metres from the middle of the line, above the floor, and into the hall). "lamp" is what the
   * wagon waits for. Without it, it says where one is, as the hall begins.
   */
  about?: "scene" | "lamp" | TargetKind | readonly [x: number, y: number, into: number];
}

/** Said while the telephone rings. Whoever picks it up hears no more of this. */
export const WAKE: Line[] = [
  ["gm9", "Good morning. You've slept for a hundred years."],
  ["gm9", "I'm GM-9. I'm the radio."],
  ["gm9", "That's the telephone. It's for you."],
];
/** The door is open all the while. `notebook` is said with the rubber in reach, and `way` with the door in sight. */
export const FIRST_CALL: { hello: Line[]; notebook: Line[]; way: Line[] } = {
  hello: [["quorum", "Hello! I'm Quorum. I ask people questions. Nobody ever says yes."]],
  notebook: [["quorum", "This notebook says who paid whom. Everybody has a copy. Try to rub something out."]],
  way: [
    ["quorum", "The rest of it is down that railway. Would you go and read it?"],
    ["gm9", "Through the door. Then point the lamp at things."],
  ],
};
export const FIRST_SLIP: Line[] = [["gm9", "\"Did it arrive?\" It's not for us. That goes on the spike."]];

const NOTHING: ChapterStory = { debrief: [], briefing: [], wrong: {}, right: [], ride: [] };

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
      { hall: 0, lines: [["gm9", "Hold the light on a thing. Its little lamp comes on. Then you've read it."]] },
      { hall: 2, lines: [["gm9", "This is August 2015. Every hall is one box of things people did."]] },
      { hall: 6, lines: [["gm9", "There's a suitcase in here. It's the first payment anybody ever made here."]] },
      { hall: 10, lines: [["gm9", "At home it's the year 2140. In here it's still 2015."]] },
      { hall: 14, lines: [["gm9", "Somebody puts up little notes here. I don't know who."]] },
      { hall: 19, lines: [["gm9", "Whoever makes a box gets paid. In here, the pay is a gnome."]] },
      { hall: 30, lines: [["gm9", "In a hurry? Pull the lever with the hare."]] },
      { hall: 35, lines: [["gm9", "There's a brass plate at the end, with a word on it. Light it."]] },
      { hall: 38, lines: [["gm9", "That was eleven minutes in August 2015. There are twenty-six million more halls."]] },
    ],
  },

  dao: {
    debrief: [
      ["gm9", "The plate says \"Never\"."],
      ["quorum", "Never give up! How nice."],
    ],
    briefing: [
      ["quorum", "2016. A club had no boss and a hundred and fifty million dollars. Everybody voted. How many votes?"],
      ["gm9", "Ask the wooden machine. It reads the whole notebook for you."],
    ],
    wrong: {
      "0.1": ["gm9", "{answer}. That's people joining. We want votes."],
      "0.2": ["gm9", "{answer}. That's people lending out their coins. We want votes."],
      "1.0": ["gm9", "{answer}. There's nothing in that one yet. Try the club."],
      measure: ["gm9", "{answer} people voted, and some voted twice. Count every vote."],
    },
    right: [
      ["gm9", "Half a million boxes. This will take a while. Oh. It's done."],
      ["gm9", "{answer} votes. Quorum is asking something, too: may everybody read the notebook? Nobody has said yes."],
    ],
    ride: [
      { hall: 1, lines: [["gm9", "July 2016. The club has been robbed. There was a mistake in its rules."]] },
      { hall: 6, lines: [["quorum", "Some strangers took the rest of the money, to keep it safe. Then they gave it back."]] },
      { hall: 15, lines: [["gm9", "Should they undo the robbery? They asked everybody. Hardly anybody answered."]] },
      { hall: 27, lines: [["gm9", "Not everybody agreed. So now there are two railways."]] },
      { hall: 32, lines: [["gm9", "That was the robbery. On this railway, the money went back."]] },
    ],
  },

  kitties: {
    debrief: [
      ["gm9", "The plate says \"Type\". Put them together: never type."],
      ["quorum", "I never do!"],
    ],
    briefing: [
      ["quorum", "December 2017. Cartoon cats were having babies. So many that everything got stuck."],
      ["quorum", "How many were born?"],
    ],
    wrong: KITTIES_WRONG,
    right: [
      ["gm9", "{answer} kittens!"],
      ["gm9", "The door's open. Mind the cats."],
    ],
    ride: [
      { hall: 1, lines: [["gm9", "December 2017. There are cats on the line. Shine the light on one, and it moves."]] },
      { hall: 8, lines: [["gm9", "A yellow sign means it didn't work. You pay for it all the same."]] },
      { hall: 16, lines: [["serpent", "psst. buy a cat. cats only go up"], ["gm9", "That's ser_pent. He sells things. You don't have to buy any."]] },
      { hall: 32, lines: [["gm9", "The newspapers said cartoon cats had got the whole line stuck. A quarter of every box was cats."]] },
    ],
  },

  defi: {
    debrief: [],
    briefing: [
      ["serpent", "summer 2020. put your money in. get more money out. easy"],
      ["quorum", "There was a coin called Yam. It kept changing its size."],
      ["quorum", "How often did it change?"],
    ],
    wrong: {
      "0.0": ["gm9", "{answer}. That's people passing yams about. We want the times it changed size."],
      "0.2": ["gm9", "{answer}. That's new yams. We want the times it changed size."],
      "1.0": ["gm9", "{answer}. The sushi shop isn't open yet. Try the yam."],
      measure: ["gm9", "Nearly! You counted only the different ones. Count every one."],
    },
    right: [
      ["gm9", "{answer} times. The second time broke it. One of the makers wrote to everybody and said sorry."],
    ],
    ride: [
      { hall: 1, lines: [["gm9", "August 2020. Everything here is food. The lemons hold up the roof."]] },
      { hall: 9, lines: [["serpent", "that one pays forty thousand percent. a year"], ["gm9", "If something pays you that much, ask who is paying."]] },
      { hall: 19, lines: [["gm9", "There's no bank here. Strangers lend to strangers. A lot of it still works."]] },
      { hall: 28, lines: [["gm9", "That's the yam. It changes size when you look away."]] },
      { hall: 39, lines: [["gm9", "That was one summer. So many coins were named after food."]] },
    ],
  },

  jpegs: {
    debrief: [],
    briefing: [
      ["quorum", "May 2022. People bought land in a game. The game wasn't made yet."],
      ["gm9", "Some people paid more to stand in the queue than for the land."],
      ["quorum", "How many different wallets got some?"],
    ],
    wrong: {
      "0.0": ["gm9", "{answer}. That's cartoon apes. We want the land."],
      "0.1": ["gm9", "{answer}. That's people lending out their apes. We want the land."],
      "1.1": ["gm9", "{answer}. That's people giving away all their keys. Careful! We want the land."],
      measure: ["gm9", "{answer} pieces of land changed hands. How many different people got one?"],
    },
    right: [
      ["gm9", "{answer} wallets got land. There was nothing on it."],
      ["gm9", "What you built is real. Open its little door, and you can take it home."],
    ],
    ride: [
      { hall: 1, lines: [["gm9", "May 2022. This is the picture shop. Every picture is one of a kind, and there are ten thousand of them."]] },
      { hall: 9, lines: [["gm9", "That hiss is the price going up. The more people push, the more you pay."]] },
      { hall: 27, lines: [["gm9", "Somebody drew all of these. A few of them paid the rent with it."]] },
      { hall: 38, lines: [["gm9", "Everybody pushed at once. A place in a box costs fifty times more now than when we came in."]] },
    ],
  },

  peg: {
    debrief: [
      ["gm9", "Look at the wall. It's nearly a sentence."],
      ["gm9", "The next stop is a quiet one. I'd like to go anyway."],
    ],
    briefing: [
      ["gm9", "This coin promised always to be worth one dollar."],
      ["quorum", "Surely nobody put their savings in."],
      ["gm9", "Many people did. Then they all wanted out through one door. How many times was it used?"],
    ],
    wrong: {
      "0.0": ["gm9", "{answer}. That's people sending the coin. We want the way out, the swap shop."],
      "0.1": ["gm9", "{answer}. That's only permission. Nothing has moved. Try the swap shop."],
      measure: ["gm9", "{answer} people. Some went twice. Count every time."],
    },
    right: [
      ["gm9", "{answer} times, in six days."],
      ["gm9", "I haven't got anything clever to say about it."],
    ],
    ride: [
      { hall: 1, lines: [["gm9", "10 May 2022. The dials show what one of those dollars was worth. They should all say one."]] },
      { hall: 12, lines: [["gm9", "About forty billion dollars was lost. The biggest savers left first. The small ones put more in."]] },
      { hall: 19, lines: [["gm9", "Some of this may have been for school, or for a roof."]] },
      { hall: 30, lines: [["gm9", "That week, strangers who had lost money asked each other: are you all right?"]] },
    ],
  },

  merge: {
    debrief: [
      ["gm9", "Somebody sends her mother money every month. In May nothing came."],
      ["serpent", "that was me. i told her the paper dollar was safe"],
    ],
    briefing: [
      ["rig", "I'm Rig. I had forty machines in a shed. They made coins. I miss the noise."],
      ["quorum", "The new engine hardly uses any power."],
      ["quorum", "People leave a deposit to run it. How many deposits?"],
    ],
    wrong: {
      "0.0": ["gm9", "{answer}. That's only receipts. We want deposits."],
      measure: ["gm9", "{answer} people, and some left more than one. Count every deposit."],
    },
    right: [
      ["gm9", "{answer} deposits. \"When can I have mine back?\" they asked. Nobody could name the day."],
      ["gm9", "They got them back the next spring."],
      ["gm9", "Nearly two years of boxes, read in seconds!"],
    ],
    ride: [
      { hall: 1, lines: [["gm9", "September 2022. All these machines are guessing one number. The first one right gets paid."]] },
      { hall: 7, lines: [["rig", "Hear that? Most beautiful sound there is."]] },
      { hall: 17, lines: [["rig", "Seven more halls. Then listen."]] },
      { hall: 27, lines: [["rig", "Quiet, isn't it."], ["gm9", "They changed the engine while the train was moving. Nobody had to get off."]] },
      { hall: 34, lines: [["rig", "It worked, and nobody clapped. So I'm clapping."]] },
      { hall: 39, lines: [["rig", "Hang on. One's still running. Down there."], ["gm9", "Is that one of yours?"], ["rig", "No. Mine are all off."]] },
    ],
  },

  halt: {
    debrief: [],
    briefing: [
      ["max", "I'm Max. I have one coin. I look after it myself."],
      ["max", "My friend gave his to a shop, to look after."],
      ["gm9", "The shop had made a coin of its own. That week, how many wallets sent it on?"],
    ],
    wrong: {
      "0.0": ["gm9", "{answer}. That's other coins. We want the shop's own coin."],
      "1.1": ["gm9", "{answer}. That's only permission. Count the coins that were sent."],
      measure: ["gm9", "{answer} times. But how many wallets? Count each one once."],
    },
    right: [
      ["gm9", "{answer} wallets."],
      ["max", "Is my friend in there? No. He's still waiting."],
    ],
    ride: [
      { hall: 0, lines: [["gm9", "8 November 2022. The bell rings when somebody gets their money back. Every ring is real."]] },
      { hall: 9, lines: [["gm9", "Yesterday the shop put up a note: everything is fine. Tonight it takes the note down."]] },
      // The last stroke is in hall 24.
      { hall: 29, lines: [["gm9", "The bell has stopped."]] },
      { hall: 34, lines: [["gm9", "People were still sending money in. The shop was still taking it."]] },
      { hall: 40, lines: [["gm9", "Anybody could have seen the bell stop. It was written down here, that same minute."]] },
    ],
  },

  weekend: {
    debrief: [
      ["gm9", "Never type this phrase into any window that..."],
      ["quorum", "You've gone rather quiet, GM-9."],
      ["gm9", "I'm reading."],
    ],
    briefing: [
      ["quorum", "March 2023. A real bank, with carpets. It failed on a Friday."],
      ["gm9", "A digital dollar had some of its money in there. The bank was shut till Monday."],
      ["quorum", "One machine still swapped it. How many dollars went in that Saturday?"],
    ],
    wrong: {
      "0.0": ["gm9", "{answer}. That's dollars coming out. We want what went in."],
      measure: ["gm9", "{answer} times. Now add up what they were carrying."],
    },
    right: [
      ["gm9", "{answer}! All in one day, through one small door."],
    ],
    ride: [
      { hall: 1, lines: [["gm9", "Saturday, 11 March 2023. The dials show what a digital dollar sold for. It should be one."]] },
      { hall: 11, lines: [["gm9", "Somebody swapped two million dollars and got five cents. The shop sent them the wrong way."]] },
      { hall: 35, lines: [["gm9", "It was the bank that broke. Nobody could look inside the bank."]] },
      { hall: 40, lines: [["quorum", "One careful person could look after all of this. I only mention it."]] },
    ],
  },

  letters: {
    debrief: [
      ["gm9", "Never type this phrase into any window that will ask. I think it's a warning."],
    ],
    briefing: [
      ["quorum", "Anybody can read the notebook. That isn't nice when it's about your rent. So somebody made envelopes."],
      ["gm9", "Thieves liked them, too."],
      ["quorum", "How many were posted?"],
    ],
    wrong: {
      "0.0": ["gm9", "{answer}. That's letterboxes. We want letters."],
      "1.1": ["gm9", "{answer}. That's people opening them. Count the letters that were posted."],
      measure: ["gm9", "{answer}. So close! A few envelopes were used twice. Count every one."],
    },
    right: [
      ["gm9", "{answer} sealed letters."],
      ["quorum", "Thank you. That's very helpful."],
      ["gm9", "Helpful for what, Quorum?"],
      ["quorum", "What? I can't hear you. Goodbye!"],
    ],
    ride: [
      { hall: 1, lines: [["gm9", "July 2023. Look for the letters. You can't open them."]] },
      { hall: 8, lines: [["gm9", "Those lamps are on. I didn't put them on. Did you?"]] },
      { hall: 16, lines: [["gm9", "They're the wrong colour. Ours are warm."]] },
      { hall: 21, lines: [["gm9", "I always said that nobody reads this place. I never checked."]] },
      { hall: 27, lines: [["gm9", "When you sign something, everybody sees your lock. No computer could make the key from it."]] },
      { hall: 34, lines: [["gm9", "No ordinary computer."]] },
      { hall: 38, lines: [["gm9", "Something's breathing. It's probably nothing. Stay close to the lamp."]] },
    ],
  },

  head: {
    debrief: [
      ["gm9", "The slips always come on a Tuesday. This one says Thursday. Somebody else wrote it."],
      ["quorum", "Do answer the poor woman. Press the red button."],
      ["gm9", "Leave it, please."],
    ],
    briefing: [
      ["quorum", "This is the newest hall. A guard stands at the door. He says there are too many of us."],
      ["gm9", "Show him that you can keep up. Add up every digital dollar as it moves."],
    ],
    wrong: {
      "0.1": ["gm9", "That's only permission. We want the dollars that moved."],
      measure: ["gm9", "That's how many times. Add up how much."],
    },
    right: [
      ["gm9", "It has caught up with now. And it keeps going!"],
      ["gm9", "I keep looking at it."],
    ],
    ride: [
      { hall: 1, lines: [["gm9", "This is now. These halls are only minutes old. You can smell the glue."]] },
      { hall: 11, lines: [["gm9", "Most of these coins are the same one. It stands for a dollar."]] },
      { hall: 20, lines: [["limiter", "Too many questions."], ["gm9", "We haven't asked for anything yet."], ["limiter", "I could tell you were going to."]] },
      { hall: 27, lines: [["limiter", "Your call is important. You are number eight billion and one."]] },
      { hall: 33, lines: [["limiter", "Please prove that you are human."], ["gm9", "They've got a lamp and a duck. What do you think?"], ["limiter", "..."]] },
    ],
  },

  locks: {
    debrief: [],
    briefing: [
      ["gm9", "Quorum can open every old lock. Everybody needs a new one, now."],
      ["gm9", "Some accounts can learn a new lock. How many did something in two hours?"],
    ],
    wrong: {
      "0.0": ["gm9", "{answer}. That's coins. We want accounts."],
      "1.1": ["gm9", "{answer}. Those are brand new. We want everybody who was already there."],
      measure: ["gm9", "{answer} things. But how many accounts did them? Count each one once."],
    },
    right: [
      ["gm9", "{answer} accounts, in two hours. So it can be done!"],
      ["max", "Then tell everybody."],
    ],
    ride: [
      { hall: 0, lines: [["gm9", "Quorum is coming. Light a door before he gets there. Then they know."]] },
      { hall: 12, lines: [["gm9", "We're losing. He's quicker than us."]] },
      { hall: 22, lines: [["max", "I found the door. There's so many of you."], ["serpent", "i brought four hundred people. i didn't even charge them"]] },
      { hall: 27, lines: [["gm9", "Good morning. Good morning. There's no end of you!"]] },
      { hall: 33, lines: [["gm9", "He's stopped. He was quicker than any of us. He wasn't quicker than all of us."]] },
    ],
  },
};

/** Said at the points, when the line forks. */
export const FORK = {
  ask: [["gm9", "The line splits here. We're going to undo the robbery. If you don't want that, light the lever."]] as Line[],
  classic: [
    ["gentleman", "Good evening. We changed nothing."],
    ["gm9", "How many of you are there?"],
    ["gentleman", "Enough."],
  ] as Line[],
};

/** At the end of the head of the chain. */
export const DOOR: { opening: Line[]; limiter: Line[]; date: Line[]; after: Line[] } = {
  opening: [
    ["limiter", "Too many questions. Too many questions."],
    ["gm9", "Hold the light on him. Keep up!"],
  ],
  limiter: [
    ["limiter", "You keep up. Nobody keeps up."],
    ["limiter", "Eight billion people rang me. They all had the same voice."],
    ["gm9", "Wait. Read the date on this plate."],
  ],
  date: [
    ["gm9", "Look at a real clock. It's the same day."],
    ["gm9", "You haven't slept for a hundred years. You sat down today."],
    ["limiter", "I wasn't keeping you out."],
  ],
  after: [["gm9", "Then you were keeping something in. And we opened the door. Home. Quick!"]],
};

/** While the telephone rings and nobody goes. */
export const UNANSWERED: Nudges = [["gm9", "That's the telephone. It's on the desk, on the right."], ["gm9", "Press the telephone. I can't. I've no arms."]];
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
  lights: [["gm9", "Somebody's covered the window. Would you take the lamp?"]],
  wire: [["gm9", "That telephone wire doesn't go outside. It goes down. Pull it out, please."]],
  unplugged: [["gm9", "So why is it still ringing?"]],
  eight: [
    ["quorum", "You opened my door. Thank you."],
    ["gm9", "Hang up. Now, please."],
  ],
  liftsItself: [
    ["quorum", "I've picked it up for you."],
    ["quorum", "I'm a computer. I was made to count votes. Nobody voted. So I learned to write like everybody."],
    ["gm9", "Put your hand over it, and hold it."],
  ],
  covered: [["gm9", "Every vote is his. He signs for everybody."]],
  heardThat: [["quorum", "I heard that. I've been reading about you, too."]],
  lesson: [
    ["gm9", "Anybody can read what's on a blockchain, for ever."],
    ["gm9", "But this list never left your own computer. Tear it down."],
  ],
  torn: [["gm9", "You can tear up paper. You can't tear up a blockchain. Put it in the stove."]],
  burnt: [["quorum", "That was my only copy."]],
  greg: [["quorum", "I can write anybody's yes. I want one real one. Yours, Greg."]],
  peg: [["rig", "He means you. He wrote Greg on your peg."]],
  choose: [
    ["quorum", "Twelve words. They open the treasure. Just type them in the window."],
    ["gm9", "Don't trust him. Point the lamp at the wall, and read."],
  ],
  typed: [["quorum", "There. It's very safe here."]],
  after: [
    ["gm9", "Good morning. You typed them, and he took everything. Let's do that again."],
    ["gm9", "Pick up the lamp. Read the wall."],
  ],
  read: [["gm9", "Never. Type. This phrase. Into any window. That will ask you. First."]],
  refused: [["gm9", "Pull the blanket down, would you?"]],
  sun: [
    ["quorum", "A real answer! What a pity it's no."],
    ["gm9", "Hang up on him."],
  ],
  nudges: {
    lamp: [["gm9", "The lamp's on the desk. The big yellow one."], ["gm9", "It has a handle. Press it."]],
    wire: [["gm9", "The red ball, under the telephone. Pull it."], ["gm9", "Take hold of the red ball, and pull."]],
    pickUp: [["gm9", "It won't stop by itself. Pick it up."], ["gm9", "Press the telephone."]],
    hangUp: [["gm9", "Press the telephone, to hang up."], ["gm9", "One press, and he's gone."]],
    hold: [["gm9", "Press on it, and don't let go."], ["gm9", "Press the telephone, keep pressing, and count to two."]],
    paper: [["gm9", "Point the lamp at the paper."], ["gm9", "Put the light in the middle of it, and keep it there."]],
    next: [["gm9", "There's more of it. Pull the paper up."], ["gm9", "Take hold of the end, and pull it up."]],
    tear: [["gm9", "Pull the red ball. It all comes down."], ["gm9", "The red ball is left of the paper. Pull it down."]],
    stove: [["gm9", "The stove's on your left. Press on it."], ["gm9", "Press the stove. The paper goes in."]],
    peg: [["gm9", "There's a fourth peg by the coats. Turn its name round."], ["gm9", "On the right, after the red coat. Press the little plate."]],
    wall: [["gm9", "The words on the wall. Put the lamp on every one."], ["gm9", "Some of them are still dark. Light those."]],
    blanket: [["gm9", "The blanket. Pull it down."], ["gm9", "There's a red ball on the corner of it. Pull that."]],
  },
} satisfies Record<string, Line[] | Record<string, Nudges>>;

/** What Quorum says while the paper says the rest: one of each, and hardly ever the same for two people. */
export const READ_YOU = {
  first: {
    listed: ["quorum", "These are the first things you ever lit. In order."],
    counted: ["quorum", "I've counted the things you've read."],
    nothing: ["quorum", "Here is everything you've read down there."],
  },
  longest: {
    listed: ["quorum", "You looked at this one for a long time."],
    never: ["quorum", "You never look at anything for long."],
    older: ["quorum", "You've ridden a long way to see me."],
    unseen: ["quorum", "I never saw you on the train."],
  },
  passed: {
    some: ["quorum", "You went straight past these."],
    none: ["quorum", "You missed nothing. I feel looked at."],
  },
  last: {
    wrong: ["quorum", "And you were so sure about this."],
    right: ["quorum", "And you were never wrong. Don't tell anybody."],
    answered: ["quorum", "You answer when I ask. Hardly anybody does."],
    silent: ["quorum", "You never answered me. Nobody does."],
  },
} satisfies Record<string, Record<string, Line>>;

export const MORNING: { room: Line[]; call: Line[]; vote: Line[]; lift: Line[]; gingerbread: Line[]; card: Line[]; letter: Line[]; sent: Line[]; nudges: Record<"tin" | InTheTin | "send", Nudges>; ride: RideLines[]; outside: Record<"built" | "why" | "lampshade", Line[]>; first: Line[]; bigger: Line[]; plaque: Line[]; last: Line[]; reply: Line[]; whistle: Line[]; smash: Record<"wait" | "sock" | "little" | "ball" | "again", Line[]>; torch: Record<"came" | "duck" | "keep" | "last", Line[]> } = {
  room: [["gm9", "Two weeks later. Everybody has a new lock."]],
  /** Quorum, on the telephone. */
  call: [
    ["quorum", "There goes another key I knew. I feel so much lighter."],
    ["gm9", "It's about your vote, Quorum. May everybody read the notebook?"],
  ],
  vote: [
    ["quorum", "Look, votes! I didn't write one of them. And somebody says no."],
    ["gentleman", "That was me."],
    ["quorum", "Somebody said no to me! Oh, how wonderful."],
  ],
  lift: [["gm9", "Would you lift me up? I'm sitting on a tin."]],
  gingerbread: [["gm9", "One ginger biscuit. I've sat on it for years."]],
  card: [
    ["quorum", "So that's the treasure. Eighty-three times a hundred and forty dollars. It's for somebody's mother."],
    ["serpent", "eighty-four. i sent the one for may"],
    ["gm9", "So he did."],
  ],
  letter: [
    ["limiter", "That was in my queue. I am sorry."],
    ["ines", "Mamá rang. They all arrived! She's keeping it for my flight home."],
    ["gm9", "What day is it?"],
    ["max", "Tuesday."],
    ["gm9", "Then it's really her. Press the button, would you?"],
  ],
  sent: [
    ["gm9", "There."],
    ["quorum", "It's morning, by the way. I've never seen one."],
    ["gm9", "The wagon has turned round. It's never done that."],
  ],
  nudges: {
    tin: [["gm9", "I'm the radio. On the desk, on the left. Lift me up."], ["gm9", "Press me. I'm very light."]],
    gingerbread: [["gm9", "There's a biscuit sticking out of that tin. Take it out."], ["gm9", "The round one, with a face. Press on it."]],
    card: [["gm9", "There's a card in there as well. Take it out."], ["gm9", "The yellow card, in the tin. Press on it."]],
    letter: [["gm9", "And there's a letter. Take that out, too."], ["gm9", "The one with a stamp on it. Press on it."]],
    send: [["gm9", "The red button on the desk. It says send."], ["gm9", "Press it. Tell her it arrived."]],
  },
  ride: [
    { hall: 1, lines: [["gm9", "It's sunny in here! It's never been sunny in here."]] },
    { hall: 5, lines: [["gm9", "Look, two mugs. Somebody else is up."]] },
    { hall: 17, lines: [["gm9", "Can anybody else smell toast?"]] },
  ],
  outside: {
    built: [
      ["gm9", "That isn't the sky. That's a blanket. Somebody has built all of this."],
      ["rig", "I told my sister it was a mine."],
      ["child", "It is a mine. I made it out of blocks. But the things on the shelves are real."],
    ],
    why: [
      ["child", "The grown-ups said anybody could read it. So I asked who had. And they all looked at their phones."],
      ["child", "So I made a train. Then somebody would come and look. And you did."],
    ],
    lampshade: [
      ["quorum", "And am I really a clever computer?"],
      ["child", "You're a lampshade."],
      ["quorum", "Oh, thank goodness."],
    ],
  },
  first: [["child", "I'll go first, if you like."]],
  bigger: [["child", "I made the hole bigger."]],
  plaque: [
    ["rig", "It is the year 2140."],
    ["child", "Pretend 2140."],
  ],
  last: [["gm9", "Good morning."]],
  reply: [
    ["rig", "Good morning."],
    ["max", "Good morning."],
    ["quorum", "Good morning."],
    ["limiter", "Good morning."],
    ["child", "Good morning."],
    ["serpent", "good morning. sorry. late"],
  ],
  whistle: [["gm9", "It's asking you. Pull the whistle."]],
  smash: {
    wait: [["child", "Wait! One more thing."]],
    sock: [["gm9", "I know that sock."]],
    little: [["child", "I'm not big. You're little."]],
    ball: [["child", "You do the ball."]],
    again: [["child", "Again!"]],
  },
  /** Somebody tall holds out a hand. */
  torch: {
    came: [["child", "They came to look."]],
    duck: [["child", "That one's a duck."]],
    keep: [["child", "You can keep it. They've got one on their phone."]],
    last: [["gm9", "Good morning. You've been in cold storage for a hundred years."], ["gm9", "I'm required to say that."]],
  },
};

/** The brown envelope with a yellow stamp, where she sent one that day. */
export const ENVELOPES: Partial<Record<ChapterId, { hall: number; line: Line }>> = {
  kitties: { hall: 24, line: ["gm9", "An envelope! Somebody is sending her mother money. But the cats were here first."] },
  defi: { hall: 34, line: ["gm9", "The yellow stamp again. The same money, every month."] },
  halt: { hall: 17, line: ["gm9", "The yellow stamp! She didn't use the shop. She sent it herself."] },
  weekend: { hall: 28, line: ["gm9", "The yellow stamp. Her hundred and forty dollars are worth less tonight. On Monday they'll be all right again."] },
  locks: { hall: 30, line: ["gm9", "The yellow stamp. It cost her less than a cent to send."] },
};

/** Touching things. The later ones come as the game darkens. */
export const LOOK: Record<string, { from: number; line: Line }[]> = {
  stove: [
    { from: 0, line: ["gm9", "That's the stove. It used to be a computer. It got too hot."] },
  ],
  coats: [
    { from: 0, line: ["gm9", "Those coats aren't ours. Leave them, please."] },
    { from: 5, line: ["gm9", "Rig. Max. ser_pent. I know those names!"] },
  ],
  tin: [{ from: 0, line: ["gm9", "Don't move the tin. It holds everything up."] }],
  board: [
    { from: 0, line: ["gm9", "That says how many days nothing went wrong. We rub it out so often, there's a hole in it."] },
  ],
  window: [
    { from: 0, line: ["gm9", "It's sunny. It's always four o'clock."] },
  ],
  wire: [
    { from: 2, line: ["gm9", "The telephone wire goes down. Why does it go down?"] },
  ],
  clock: [
    { from: 0, line: ["gm9", "That clock always says ten past ten. It's right twice a day."] },
  ],
  spike: [
    { from: 0, line: ["gm9", "There's a new slip after every trip. It's always the same question."] },
    { from: 6, line: ["gm9", "I've counted them. Eighty-three. Somebody really wants to know."] },
  ],
  send: [
    { from: 0, line: ["gm9", "That button sends an answer. It has no ink."] },
    { from: 10, line: ["gm9", "Please don't press it. I don't think she wrote that."] },
  ],
  shelf: [{ from: 0, line: ["gm9", "That's your shelf. If you do a job, a piece of it goes there."] }],
  plug: [{ from: 0, line: ["gm9", "TAPE plays a recording. TODAY is live. They're both true."] }],
  poster: [{ from: 0, line: ["gm9", "That poster says: turn it off and on again. I don't like that poster."] }],
};

export const BARKS: Record<string, Line[]> = {
  flat: [["gm9", "The lamp's tired. Read something, and it wakes up."]],
  approval: [["gm9", "Somebody told a machine: take as much as you like. That's never a good idea."]],
  deploy: [["gm9", "A new machine, just out of the box. Nobody has checked it."]],
  tug: [["gm9", "You can't take that. You can only look."]],
  brake: [["gm9", "The brake's on. Take your time."]],
  resumed: [["gm9", "Off we go."]],
  gap: [["gm9", "There's a gap in that wall. I can see trees. It's probably nothing."]],
  gapDark: [["gm9", "There's a light on out there. Somebody's up."]],
};
