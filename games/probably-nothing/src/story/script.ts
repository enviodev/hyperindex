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
/** What GM-9 has been standing on. */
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
/** On the way. `hall` is counted from the first. */
export interface RideLines {
  hall: number;
  lines: Line[];
  /**
   * Only said to somebody who looks at it: the scene of that hall, the first thing of a kind from that hall on, or a
   * place in the hall (metres from the middle of the line, above the floor, and into the hall). "lamp" is what the
   * wagon waits for. The first and the last of a ride may do without: they say where one is. Any other is never said then.
   * Two with the same hall and the same `about` take turns, one a ride.
   */
  about?: "scene" | "lamp" | TargetKind | readonly [x: number, y: number, into: number];
}

/** Said while the telephone rings. Whoever picks it up hears no more of this. */
export const WAKE: Line[] = [
  ["gm9", "Good morning. You've slept for a hundred years."],
  ["gm9", "I'm GM-9. I'm a robot, and I'm the radio."],
  ["gm9", "That's the telephone. It's for you."],
];
/** The door is open all the while. `notebook` is said with the rubber in reach, and `way` with the door in sight. */
export const FIRST_CALL: { hello: Line[]; notebook: Line[]; way: Line[] } = {
  hello: [["quorum", "Hello! I'm Quorum. I ask people questions. Nobody ever says yes."]],
  notebook: [["quorum", "This notebook says who paid whom. Everybody has a copy. Try to rub something out."]],
  way: [
    ["quorum", "The rest of it is through that door, in the past. Would you go and read it?"],
    ["gm9", "Through the door. Then point the lamp at things."],
  ],
};
export const FIRST_SLIP: Line[] = [["gm9", "\"Did it arrive?\" It's not for us. That goes on the spike."]];

const NOTHING: ChapterStory = { debrief: [], briefing: [], wrong: {}, right: [], ride: [] };

/** What somebody has to be told who has never held the lamp. */
export const LAMP_LESSON: Line = ["gm9", "Hold the light on a thing in here to read it."];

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
      { hall: 0, lines: [["gm9", "At home it's 2140. Hold on, we're going back."]] },
      { hall: 3, about: "scene", lines: [["gm9", "Ten thousand coins of a new money buy two pizzas. He forgot to order a drink."]] },
      { hall: 3, about: "scene", lines: [["gm9", "It's the first thing anybody bought with this new money. Naturally, it's pizza."]] },
      { hall: 5, about: "scene", lines: [["gm9", "This computer makes coins and fries eggs. Only one of those is breakfast."]] },
      { hall: 5, about: "scene", lines: [["gm9", "This computer makes coins, and it fries an egg. The egg is the safe investment."]] },
      { hall: 7, about: "lamp", lines: [["gm9", "August 2015. Somebody opens a notebook that everybody may read."], LAMP_LESSON] },
      { hall: 19, about: "reward", lines: [["gm9", "Whoever makes a box gets paid. In here, the pay is a gnome."]] },
      { hall: 19, about: "reward", lines: [["gm9", "This gnome is somebody's pay for making a box. Try buying bread with him."]] },
      { hall: 27, about: "scene", lines: [["gm9", "When the computers work, the house goes dim. Somebody in there was reading."]] },
      { hall: 27, about: "scene", lines: [["gm9", "Three computers have moved into the shed. The house gets the electricity that's left."]] },
      { hall: 38, lines: [["gm9", "That was nine minutes in 2015. There are twenty-six million more boxes, so we'll skip a few."]] },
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
      { hall: 3, about: "scene", lines: [["gm9", "Everybody fills one jar, and everybody decides what to buy. There's no boss to blame."]] },
      { hall: 3, about: "scene", lines: [["gm9", "It's everybody's jar. So everybody thinks that somebody else is watching it."]] },
      { hall: 8, about: "scene", lines: [["gm9", "The jar has a hole in the back. Everybody had only checked the front."]] },
      { hall: 8, about: "scene", lines: [["gm9", "There's a hole in the jar, and a hand in the hole. The rules never mentioned hands."]] },
      { hall: 14, about: "scene", lines: [["gm9", "Strangers carried the rest away before the thief could. Then they gave it back."]] },
      { hall: 14, about: "scene", lines: [["gm9", "A good thief saves the coins from a bad one. It's been a confusing week."]] },
      { hall: 27, about: [2.9, 1.85, 6.45], lines: [["gm9", "Two posters, and each says the real one is here. At least they share a printer."]] },
      { hall: 27, about: [2.9, 1.85, 6.45], lines: [["gm9", "There are two notebooks now. Each one says that the other is the copy."]] },
      { hall: 34, about: "scene", lines: [["gm9", "The money goes back to the people who put it in. Please bring a plate."]] },
      { hall: 34, about: "scene", lines: [["gm9", "People hold up a plate, and get their coins back. Some never came to fetch theirs."]] },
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
      { hall: 2, about: "scene", lines: [["gm9", "You can buy these cartoon cats, and they have kittens. It's only a game."]] },
      { hall: 2, about: "scene", lines: [["gm9", "Somebody paid real money for two drawings of cats. The cats haven't been told."]] },
      { hall: 6, about: [-2.5, 0.9, 6.45], lines: [["gm9", "Forty pages about a shop. The shop isn't there yet, but the bill is."]] },
      { hall: 6, about: [-2.5, 0.9, 6.45], lines: [["gm9", "Five books about one shop. The door is on page forty-one."]] },
      { hall: 8, about: "failed", lines: [["gm9", "A yellow sign means it didn't work. You pay for it all the same."]] },
      { hall: 8, about: "failed", lines: [["gm9", "This one was turned away, and still had to pay. Grown-ups thought of that."]] },
      { hall: 10, about: "kitty", lines: [["serpent", "this cat is very rare. i have two hundred of them"], ["gm9", "That's ser_pent. He sells rare things by the bucket."]] },
      { hall: 10, about: "kitty", lines: [["serpent", "psst, buy a cat. cats only go up"], ["gm9", "So they do. Then somebody has to fetch them down."]] },
      { hall: 15, about: "scene", lines: [["gm9", "He only wants to send some money. The cats were here first."]] },
      { hall: 15, about: "scene", lines: [["gm9", "He wants to pay a bill. The cats aren't in any hurry."]] },
      { hall: 19, about: [2.9, 1.85, 6.45], lines: [["gm9", "There's a queue, so the lemonade costs more. Somebody here is learning business."]] },
      { hall: 19, about: [2.9, 1.85, 6.45], lines: [["gm9", "Lemonade was one pound, and now it's three. It's the same lemon."]] },
      { hall: 32, about: "kitty", lines: [["gm9", "There are more cats each time I look. I've stopped looking."]] },
      { hall: 32, about: "kitty", lines: [["gm9", "There are so many cats that the newspapers wrote about them. The cats didn't read it."]] },
      { hall: 38, about: "scene", lines: [["gm9", "He came to send money, and stayed for the cat. That happens."]] },
      { hall: 38, about: "scene", lines: [["gm9", "The queue has gone, so there's a plan for a second window. It's chalk."]] },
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
      { hall: 3, about: "scene", lines: [["gm9", "People plant money now, and name it after food. So far he has wet coins."]] },
      { hall: 3, about: "scene", lines: [["gm9", "In this garden, all the money is named after food. Please don't lick it."]] },
      { hall: 6, about: [2.12, 1.1, 5.8], lines: [["serpent", "this one pays forty thousand percent a year"], ["gm9", "If that's true, why is he telling us?"]] },
      { hall: 6, about: [2.12, 1.1, 5.8], lines: [["serpent", "put your coins in here. more coins come out"], ["gm9", "Did you see them come out? I only saw them go in."]] },
      { hall: 9, about: [1.85, 1.1, 9.6], lines: [["gm9", "All the prices went down today. The plant hasn't heard."]] },
      { hall: 9, about: [1.85, 1.1, 9.6], lines: [["gm9", "Everything went down today. He's waiting under a bucket until it's over."]] },
      { hall: 10, about: [1.85, 1.3, 9.6], lines: [["gm9", "The prices went up by themselves. He's standing on a bucket to take the praise."]] },
      { hall: 10, about: [1.85, 1.3, 9.6], lines: [["gm9", "Everything went up today. He says he always knew it would."]] },
      { hall: 20, about: "scene", lines: [["gm9", "Somebody plants a small yam, this very minute. By tonight people will have brought millions."]] },
      { hall: 20, about: "scene", lines: [["gm9", "Somebody planted a yam and called it money. The yam has no opinion."]] },
      { hall: 22, about: [-2.9, 1.85, 6.45], lines: [["gm9", "Somebody offers to look after your keys, for free. Burglars would do that, too."]] },
      { hall: 22, about: [-2.9, 1.85, 6.45], lines: [["gm9", "Everybody's keys on one wall, with a friendly sign. Keep yours in your pocket."]] },
      { hall: 26, about: "swap", lines: [["gm9", "This till has nobody behind it. Strangers swap coins here, and it still works today."]] },
      { hall: 26, about: "swap", lines: [["gm9", "Nobody works at this till. So nobody has ever been rude to you here."]] },
      { hall: 35, about: "scene", lines: [["gm9", "The yam grew overnight, and now it's cracking. They hold it together in their pyjamas."]] },
      { hall: 35, about: "scene", lines: [["gm9", "Two people in pyjamas hold a yam together. Banks do this in suits."]] },
      { hall: 40, about: "scene", lines: [["gm9", "The yam broke, and he says sorry to everybody. Grown-ups hardly ever put that on a sign."]] },
      { hall: 40, about: "scene", lines: [["gm9", "He holds up a sign that says sorry. Large firms need four pages for that."]] },
      { hall: 42, about: "scene", lines: [["gm9", "Everything in this kitchen gets its own coin. Hide your sandwich."]] },
      { hall: 42, about: "scene", lines: [["gm9", "This machine turns noodles into money. It has never once made dinner."]] },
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
      { hall: 2, about: "scene", lines: [["gm9", "Strangers sent him half of all their dog coins. He only wanted the newspaper."]] },
      { hall: 2, about: "scene", lines: [["gm9", "It's a present, and nobody asked him. Now he can't get out of the door."]] },
      { hall: 4, about: "scene", lines: [["gm9", "He gives the dog coins away, to help hospitals. That's not bad for a joke."]] },
      { hall: 4, about: "scene", lines: [["gm9", "He gave away many dog coins, to help hospitals. The dogs look proud."]] },
      { hall: 6, about: "scene", lines: [["gm9", "Both have hung a monkey over their own portrait. That's how you show you're different."]] },
      { hall: 6, about: "scene", lines: [["gm9", "This is his new face. It cost more than the wall, the nail and the hammer."]] },
      { hall: 9, about: "scene", lines: [["gm9", "Three people push to buy land. Nobody has asked where it is."]] },
      { hall: 9, about: "scene", lines: [["gm9", "They're all pushing to buy land. None of them has brought a spade."]] },
      { hall: 27, about: "mint", lines: [["gm9", "Anybody can copy this picture. Only one person may boast about it."]] },
      { hall: 27, about: "mint", lines: [["gm9", "Anybody may look at this picture for nothing. Somebody paid for the receipt."]] },
      { hall: 30, about: "scene", lines: [["gm9", "He bought land in a game that isn't made yet. He waters it anyway."]] },
      { hall: 30, about: "scene", lines: [["gm9", "He's put a fence round his land. It keeps the rest of the carpet out."]] },
      { hall: 32, about: "failed", lines: [["gm9", "This one didn't get in, and had to pay all the same. That isn't fair."]] },
      { hall: 32, about: "failed", lines: [["gm9", "This one didn't get in. The queue charged them anyway."]] },
      { hall: 36, about: "scene", lines: [["gm9", "It wants to give you money, and you only have to sign. So don't."]] },
      { hall: 36, about: "scene", lines: [["gm9", "A pigeon will give you money, if you sign. Have you ever met a generous pigeon?"]] },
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
      { hall: 4, about: "scene", lines: [["gm9", "She's saving for the roof. They told her this dollar always stays a dollar."]] },
      { hall: 4, about: "scene", lines: [["gm9", "She's saving up for a new roof. The paper dollar was meant to keep it safe."]] },
      { hall: 7, about: [1.72, 2.6, -0.22], lines: [["gm9", "This dial should say one dollar. It shows what people really got that night."]] },
      { hall: 7, about: [1.72, 2.6, -0.22], lines: [["gm9", "The hand on this dial should point to one dollar. It has gone on sinking."]] },
      { hall: 13, about: "scene", lines: [["gm9", "The paper dollar is folding. All she can do is watch."]] },
      { hall: 13, about: "scene", lines: [["gm9", "It's late, and she's still up. We'll be quiet for a moment."]] },
      { hall: 30, about: "scene", lines: [["gm9", "Everybody wanted to get out, and there was one small door. He's still waiting."]] },
      { hall: 30, about: "scene", lines: [["gm9", "People left in such a hurry that their coats are still here."]] },
      { hall: 38, about: "scene", lines: [["gm9", "People who had lost money asked each other: are you all right?"]] },
      { hall: 38, about: "scene", lines: [["gm9", "Two people who never met are both awake. One lifts a cup, and so does the other."]] },
    ],
  },

  merge: {
    debrief: [
      ["gm9", "Somebody sends her mother money every month. In May nothing came."],
      ["serpent", "that was me. i told her the paper dollar was safe"],
    ],
    briefing: [
      ["rig", "I'm Rig. I had forty machines in a shed. They made coins. I miss the noise."],
      ["quorum", "The new way hardly uses any power."],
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
      { hall: 1, lines: [["gm9", "All these machines are guessing one number. One wins, and the rest just get warm."]] },
      { hall: 4, about: "scene", lines: [["rig", "They've all got names. This one's Barbara."], ["gm9", "Barbara has just put the neighbour's lamp out."]] },
      { hall: 4, about: "scene", lines: [["gm9", "He gives his machine some oil. It helps itself to next door's electricity."]] },
      { hall: 7, about: [2.55, 1, 8.75], lines: [["rig", "Hear that? Most beautiful sound there is."]] },
      { hall: 7, about: [2.55, 1, 8.75], lines: [["rig", "That one has a cough. I know all forty of them by their cough."]] },
      { hall: 14, about: [-2.9, 1.85, 6.45], lines: [["gm9", "It says soon. In this business, that counts as a date."]] },
      { hall: 14, about: [-2.9, 1.85, 6.45], lines: [["gm9", "It says soon, and it said that last year. Every plumber has that sign."]] },
      { hall: 16, about: "scene", lines: [["gm9", "You leave a big coin, and promise to be good. Libraries should try that."]] },
      { hall: 16, about: "scene", lines: [["gm9", "These guards pay to be allowed to guard. It keeps them honest, and a bit nervous."]] },
      { hall: 19, about: [2.55, 1, 8.75], lines: [["rig", "Soon they can all have a rest. I haven't told them yet."]] },
      { hall: 19, about: [2.55, 1, 8.75], lines: [["rig", "I sing to them at night. They like that."]] },
      { hall: 25, about: "lamp", lines: [["rig", "Quiet, isn't it. They don't need my machines any more."]] },
      { hall: 27, about: "scene", lines: [["gm9", "They've changed everything, and don't know yet if it worked. Nobody drinks."]] },
      { hall: 27, about: "scene", lines: [["gm9", "They changed it all while it was running. Don't try that with a toaster."]] },
      { hall: 36, about: "scene", lines: [["gm9", "The new way needs hardly any electricity. So this computer got slippers."]] },
      { hall: 36, about: "scene", lines: [["gm9", "This computer worked day and night for years. Now it has slippers."]] },
      { hall: 40, about: "scene", lines: [["rig", "They're all cheering. I'll clap for the old ones."]] },
      { hall: 40, about: "scene", lines: [["rig", "It worked, so I took my helmet off. You do that."]] },
      { hall: 42, about: [2.55, 1, 8.75], lines: [["rig", "Hang on. One's still running."], ["gm9", "Is that one of yours?"], ["rig", "No. Mine are all off."]] },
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
      { hall: 1, about: "scene", lines: [["gm9", "Tokyo, 2014. The shop is shut, and his money is inside."]] },
      { hall: 1, about: "scene", lines: [["gm9", "He came a long way to ask one question. Nobody has opened the door."]] },
      { hall: 4, about: "scene", lines: [["gm9", "This shop will look after your duck for you. All you keep is a slip of paper."]] },
      { hall: 4, about: "scene", lines: [["gm9", "The shop is bright, and everybody is friendly. Nobody says where the duck goes."]] },
      { hall: 6, about: "lamp", lines: [["gm9", "The bell rings when somebody gets their money back. Every ring is real."]] },
      { hall: 8, about: [-2.9, 1.85, 6.45], lines: [["gm9", "Yesterday the shop wrote that everything is fine. People wanted to believe it."]] },
      { hall: 8, about: [-2.9, 1.85, 6.45], lines: [["gm9", "This note says that everything is fine. The queue has got longer."]] },
      { hall: 23, about: "scene", lines: [["gm9", "One suitcase after another comes out. Then the shutter comes down."]] },
      // The last stroke is in hall 24.
      { hall: 29, about: "lamp", lines: [["gm9", "The bell has stopped. Nobody is getting their money back now."]] },
      { hall: 35, about: [-2.5, 1.74, -0.36], lines: [["gm9", "This paper says that the money is on its way. The notebook says that it isn't."]] },
      { hall: 35, about: [-2.5, 1.74, -0.36], lines: [["gm9", "This paper says that your money is on its way. People were sending more in."]] },
      { hall: 37, about: "eth", lines: [["gm9", "The notebook writes everything down. Anybody could see that the payments had stopped."]] },
      { hall: 37, about: "eth", lines: [["gm9", "The shop said nothing. The notebook showed it, that same minute."]] },
      { hall: 41, about: "scene", lines: [["gm9", "He has his duck back, after more than two years. Others are still waiting."]] },
      { hall: 41, about: "scene", lines: [["gm9", "The paper in his hand has gone soft. He kept it all that time."]] },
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
      { hall: 4, about: "scene", lines: [["gm9", "It's Friday, and the bank has shut. Their money is in there till Monday."]] },
      { hall: 4, about: "scene", lines: [["gm9", "They stand in the rain, and the sign says closed. All they can do is wait."]] },
      { hall: 6, about: [1.72, 2.6, -0.22], lines: [["gm9", "This dial shows what a digital dollar sells for. It should be one, and it isn't."]] },
      { hall: 6, about: [1.72, 2.6, -0.22], lines: [["gm9", "The hand on this dial should point to one dollar. This weekend it doesn't."]] },
      { hall: 8, about: "scene", lines: [["gm9", "For every blue coin there's a real dollar. This weekend, some are in a shut bank."]] },
      { hall: 8, about: "scene", lines: [["gm9", "One dollar goes in, one coin comes out. That's how it stays worth a dollar."]] },
      { hall: 30, about: [-3.06, 1.75, 6.69], lines: [["gm9", "It was the bank that broke. Nobody could look inside the bank."]] },
      { hall: 30, about: [-3.06, 1.75, 6.69], lines: [["gm9", "The bank is shut until Monday. The notebook never shuts."]] },
      { hall: 34, about: "scene", lines: [["gm9", "It's Sunday. The radio says that everybody will get their money."]] },
      { hall: 34, about: "scene", lines: [["gm9", "They've stopped eating, to listen. It's good news."]] },
      { hall: 37, about: "lamp", lines: [["quorum", "One careful person could look after all of this. I only mention it."]] },
      { hall: 41, about: "scene", lines: [["gm9", "It's Monday, and the bank opens. You can put your umbrella away."]] },
      { hall: 41, about: "scene", lines: [["gm9", "The blue coin is standing up again. Everybody can breathe out."]] },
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
      { hall: 3, about: "scene", lines: [["gm9", "The letterboxes are glass, and the neighbour has read your wages. He thinks you're worth more."]] },
      { hall: 3, about: "scene", lines: [["gm9", "He can read your wages through the glass. He's nodding, so that's something."]] },
      { hall: 6, about: "letter", lines: [["gm9", "This letter is sealed. That's not suspicious, that's an envelope."]] },
      { hall: 6, about: "letter", lines: [["gm9", "This letter is sealed, so even I can't read it. I did try."]] },
      { hall: 8, about: "lamp", lines: [["gm9", "Those pale lamps were already on. I didn't do that, and neither did you."]] },
      { hall: 19, about: "scene", lines: [["gm9", "This shop pays you to say who lives where. If anybody asks, I'm called Kevin."]] },
      { hall: 19, about: "scene", lines: [["gm9", "This shop buys secrets, and pays in sweets. The secrets are other people's."]] },
      { hall: 22, about: "lamp", lines: [["gm9", "I always said that nobody reads this place. I never checked."]] },
      { hall: 31, about: "eth", lines: [["gm9", "Whoever sends money shows everybody their lock. One day, a big computer could make the key."]] },
      { hall: 31, about: "eth", lines: [["gm9", "Everybody can see this lock. Nobody has a computer that opens it, they say."]] },
      { hall: 36, about: "scene", lines: [["gm9", "Nobody is holding those binoculars, and they're looking at us. It's probably nothing."]] },
      { hall: 36, about: "scene", lines: [["gm9", "They turned round by themselves. Stay close to the lamp."]] },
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
      { hall: 1, lines: [["gm9", "This is now, and these boxes are only minutes old. You can smell the glue."]] },
      { hall: 3, about: "scene", lines: [["gm9", "The fair is over. Somebody has to sweep up the jokes."]] },
      { hall: 3, about: "scene", lines: [["gm9", "Dog coins, noodle coins and yam coins, all under the leaves. They were the future once."]] },
      { hall: 6, about: [2.1, 1.2, 9.4], lines: [["gm9", "These shops are real, and open today. Take something out and have a look."]] },
      { hall: 6, about: [2.1, 1.2, 9.4], lines: [["gm9", "A whole street of shops, and nobody is shouting. I could get used to that."]] },
      { hall: 14, about: "scene", lines: [["gm9", "She paid with a digital dollar, and nobody noticed. It took years to get that boring."]] },
      { hall: 14, about: "scene", lines: [["gm9", "She paid with a digital dollar. They're both talking about the weather."]] },
      { hall: 20, about: "lamp", lines: [["limiter", "Too many questions."], ["gm9", "We haven't asked for anything yet."], ["limiter", "I could tell you were going to."]] },
      { hall: 25, about: "scene", lines: [["gm9", "People laughed at this coin for years. Then somebody gave it a hat."]] },
      { hall: 25, about: "scene", lines: [["gm9", "The coin hasn't changed. It's got a cushion, so now he bows to it."]] },
      { hall: 27, about: "lamp", lines: [["limiter", "Your call is important. You are number eight billion and one."]] },
      { hall: 29, about: "scene", lines: [["gm9", "She puts one paper into one box, and waters the plant. It's been a wild day."]] },
      { hall: 29, about: "scene", lines: [["gm9", "Serious papers, in a cardboard box. She's brought a plant, so it's official."]] },
      { hall: 33, about: "lamp", lines: [["limiter", "Please prove that you are human."], ["gm9", "They've got a lamp and a duck. What do you think?"], ["limiter", "..."]] },
      { hall: 34, about: "scene", lines: [["gm9", "The robot bought one crumb. The bill is longer than the robot."]] },
      { hall: 34, about: "scene", lines: [["gm9", "A robot buys from a machine, without any of us. He doesn't read the receipt either."]] },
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
      { hall: 0, lines: [["gm9", "Quorum wants to open every old lock. Light a door, to warn whoever lives there."]] },
      { hall: 4, about: [-2.9, 1.85, 6.45], lines: [["gm9", "The locks are fine, and we must change them all. Two departments wrote that."]] },
      { hall: 4, about: [-2.9, 1.85, 6.45], lines: [["gm9", "It says don't worry, and it says hurry. That's how you know it's from an office."]] },
      { hall: 6, about: "scene", lines: [["gm9", "The makers want it to go on without them. So they practise leaving."]] },
      { hall: 6, about: "scene", lines: [["gm9", "It runs by itself, says the sign. One of them has to look back and check."]] },
      { hall: 10, about: "scene", lines: [["gm9", "Twelve words open everything you have. Never tell them, not even to a nice pigeon."]] },
      { hall: 10, about: "scene", lines: [["gm9", "Nobody who helps you needs your twelve words. Pigeons least of all."]] },
      { hall: 12, about: "lamp", lines: [["gm9", "Another lamp has turned cold. Quorum is quicker than us."]] },
      { hall: 14, about: "scene", lines: [["gm9", "The jar that was robbed now buys locks. It has learned more than most."]] },
      { hall: 14, about: "scene", lines: [["gm9", "These coins were left over from a robbed jar. Now they pay for locks."]] },
      { hall: 22, about: "lamp", lines: [["max", "I found the door. There's so many of you."], ["serpent", "i brought four hundred people. i didn't even charge them"]] },
      { hall: 26, about: "scene", lines: [["gm9", "She has a new lock, so now she helps the next one. It spreads like a cold."]] },
      { hall: 26, about: "scene", lines: [["gm9", "One neighbour helps the next one. It's slow, and nobody can stop it."]] },
      { hall: 33, about: "lamp", lines: [["gm9", "Quorum has stopped. He could outrun each of us, but not all of us."]] },
      { hall: 35, about: [1.92, 0.9, 3.1], lines: [["gm9", "They all came, and nobody is in charge. Usually that's a complaint."]] },
      { hall: 35, about: [1.92, 0.9, 3.1], lines: [["gm9", "Good morning, and good morning. There's no end of you!"]] },
    ],
  },
};

/** Said where one notebook becomes two. */
export const FORK = {
  ask: [["gm9", "They want to rub out the robbery. If you don't, light the man on the right."]] as Line[],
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
export const UNANSWERED: Nudges = [["gm9", "That's the telephone. It's on the desk, on the right."], ["gm9", "Press the telephone. My arms are too short."]];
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
  lift: [["gm9", "Would you lift me up? I'm standing on a tin."]],
  gingerbread: [["gm9", "One ginger biscuit. I've stood on it for years."]],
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
    tin: [["gm9", "I'm on the desk, on the left. Lift me up."], ["gm9", "Press me. I'm very light."]],
    gingerbread: [["gm9", "There's a biscuit sticking out of that tin. Take it out."], ["gm9", "The round one, with a face. Press on it."]],
    card: [["gm9", "There's a card in there as well. Take it out."], ["gm9", "The yellow card, in the tin. Press on it."]],
    letter: [["gm9", "And there's a letter. Take that out, too."], ["gm9", "The one with a stamp on it. Press on it."]],
    send: [["gm9", "The red button on the desk. It says send."], ["gm9", "Press it. Tell her it arrived."]],
  },
  ride: [
    { hall: 2, about: "scene", lines: [["gm9", "The flame is a little money. He gives it to a stranger, to pass on."]] },
    { hall: 2, about: "scene", lines: [["gm9", "He hands it to somebody he has never met. There isn't even a form."]] },
    { hall: 6, about: "scene", lines: [["gm9", "Nobody had to pass it on. It went through 278 hands, in 56 countries."]] },
    { hall: 6, about: "scene", lines: [["gm9", "One of them kept it for a while. Then he sent it back."]] },
    { hall: 9, about: "scene", lines: [["gm9", "In the end, the money bought food for people who needed it."]] },
    { hall: 9, about: "scene", lines: [["gm9", "It turned into soup. Nobody got rich, and nobody minded."]] },
    { hall: 13, about: [2.9, 1.85, 6.45], lines: [["gm9", "Grandad wrote: nice idea, won't work. We've just ridden through it."]] },
    { hall: 13, about: [2.9, 1.85, 6.45], lines: [["gm9", "Nice idea, won't work, says Grandad. He said that about the telephone, too."]] },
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
  firstPayment: [["gm9", "One of the very first payments in here. It had the whole box to itself."]],
  approval: [["gm9", "Somebody told a machine: take as much as you like. That's never a good idea."]],
  approvalAgain: [["gm9", "This paper says: take everything. Read before you sign."]],
  deploy: [["gm9", "A new machine, just out of the box. Nobody has checked it."]],
  deployAgain: [["gm9", "A brand new machine. The instructions say: put money in."]],
  tug: [["gm9", "You can't take that. You can only look."]],
  brake: [["gm9", "The brake's on. Take your time."]],
  resumed: [["gm9", "Off we go."]],
  gap: [["gm9", "There's a gap in that wall. I can see trees. It's probably nothing."]],
  gapDark: [["gm9", "There's a light on out there. Somebody's up."]],
};
