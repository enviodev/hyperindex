import type { ChapterId } from "../../shared/chapters.ts";
import type { TargetKind } from "../../shared/types.ts";
import type { Speaker } from "./cast.ts";
import { KITTIES_WRONG } from "./kitties-wrong.ts";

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
export type Nudges = readonly [Line, Line];

export interface ChapterStory {
  /** On the way back in: what leads from the last ride to the next. */
  debrief: Line[];
  /** The Helpline rings, and what GM-9 says to that. Empty where nobody rings. */
  call: Line[];
  /** What happened that year, and why the machine is asked. */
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
      { hall: 3, about: "scene", lines: [["gm9", "Ten thousand of the new coins buy two pizzas."], ["gm9", "It's the first thing we know of that they ever bought. Naturally, it's pizza."]] },
      { hall: 5, about: "scene", lines: [["gm9", "People make the coins on their computers at home. They get hot enough to fry an egg."]] },
      { hall: 7, about: "lamp", lines: [["gm9", "August 2015. This is a blockchain."], ["gm9", "It's a notebook. Everybody can read it, and nobody can rub anything out."], LAMP_LESSON] },
      { hall: 19, about: "reward", lines: [["gm9", "Whoever makes a box gets paid for it. In here, the pay is a chocolate coin."]] },
      { hall: 27, about: "scene", lines: [["gm9", "Now people fill whole sheds with computers, to get more pay."], ["gm9", "The house gets the electricity that's left."]] },
      { hall: 38, lines: [["gm9", "That was nine minutes in 2015. Twenty-six million boxes came after it."]] },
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
      { hall: 3, about: "scene", lines: [["gm9", "Everybody puts money in one jar. A hundred and fifty million dollars!"], ["gm9", "Everybody thinks that somebody else is watching it."]] },
      { hall: 8, about: "scene", lines: [["gm9", "One of the rules had a hole in it. Somebody is taking the money out through it."], ["gm9", "The machine lets them. Nobody told it not to."]] },
      { hall: 14, about: "scene", lines: [["gm9", "Other people quickly took out the rest, to save it. Then they gave it all back."]] },
      { hall: 21, about: "scene", lines: [["gm9", "The robbery is in the notebook. Should they rub it out, just this once?"]] },
      { hall: 23, about: "scene", lines: [["gm9", "They couldn't agree, so now there are two notebooks."], ["gm9", "One without the robbery, and one with it. Both are still here today."]] },
      { hall: 27, about: [2.9, 1.85, 6.45], lines: [["gm9", "Both of them say that they're the real one. At least they share a printer."]] },
      { hall: 34, about: "scene", lines: [["gm9", "This is the notebook without the robbery. Everybody can fetch their money back."]] },
    ],
  },

  kitties: {
    debrief: [["gm9", "They rubbed out one robbery, once. Please leave the rubber on the desk alone."]],
    call: [
      ["helpline", "The Helpline here! Have you lost your twelve words? We'd look after them for you."],
      ["gm9", "We haven't lost them. Goodbye!"],
    ],
    briefing: [
      ["gm9", "In December 2017 people bought cartoon cats. The cats had kittens."],
      ["gm9", "So many that the notebook got stuck, people say. Is that true? Count the kittens."],
    ],
    wrong: KITTIES_WRONG,
    right: [["gm9", "{answer} kittens! So it's true. The door's open. Mind the cats."]],
    ride: [
      { hall: 0, lines: [["gm9", "December 2017. The whole world plays a game with cartoon cats."]] },
      { hall: 2, about: "scene", lines: [["gm9", "You can buy the cats, with real money, and they have kittens."], ["gm9", "Nobody has told the cats."]] },
      { hall: 6, about: [-2.5, 0.9, 6.45], lines: [["gm9", "This year anybody can sell a coin for a plan. These are forty pages about a shop."], ["gm9", "The shop isn't there yet."]] },
      { hall: 8, about: "failed", lines: [["gm9", "A yellow sign means that it didn't work. You pay for it all the same."]] },
      { hall: 10, about: "kitty", lines: [["gm9", "This kitten was born in 2017. It's written in here for ever."]] },
      { hall: 15, about: "scene", lines: [["gm9", "He only wants to send some money. But the box is full of cats, so he has to wait."]] },
      { hall: 19, about: [2.9, 1.85, 6.45], lines: [["gm9", "There's a queue, so the lemonade costs more. It's the same with a place in a box."]] },
      { hall: 32, about: "kitty", lines: [["gm9", "Even the newspapers wrote about the cats. The cats didn't read it."]] },
      { hall: 38, about: "scene", lines: [["gm9", "The queue has gone. Now they plan a second window, for next time."]] },
    ],
  },

  defi: {
    debrief: [["gm9", "That was the game. Next, everybody wanted to get rich."]],
    call: [],
    briefing: [
      ["gm9", "Summer 2020. There was a coin called Yam. It could change how many of it there were."],
      ["gm9", "Was that a good idea? Count how often it changed."],
    ],
    wrong: {
      "0.0": ["gm9", "{answer}. That's people passing yams on. We want to see it change its size."],
      "0.2": ["gm9", "{answer}. That's brand new yams. We want to see the coin change its size."],
      "1.0": ["gm9", "{answer}. That's sushi. The sushi shop isn't open yet. Try the yam."],
      measure: ["gm9", "Nearly! You counted only the different ones. Count every one."],
    },
    right: [["gm9", "{answer} times, and the second time broke it. So, no. Let's go and see."]],
    ride: [
      { hall: 0, lines: [["gm9", "August 2020. People put money in machines. They hope that more comes out."]] },
      { hall: 3, about: "scene", lines: [["gm9", "He plants his coins, and hopes that they grow. So far they're only wet."]] },
      { hall: 6, about: [2.12, 1.1, 5.8], lines: [["gm9", "This sign promises you forty thousand percent a year."], ["gm9", "If that's true, why does he tell us?"]] },
      { hall: 9, about: [1.85, 1.1, 9.6], lines: [["gm9", "All the prices went down today. He waits under a bucket until it's over."]] },
      { hall: 10, about: [1.85, 1.3, 9.6], lines: [["gm9", "Now they went up. He says he always knew it."]] },
      { hall: 20, about: "scene", lines: [["gm9", "This is the Yam, and it's brand new. By tonight people have brought it millions of dollars."]] },
      { hall: 22, about: [-2.9, 1.85, 6.45], lines: [["gm9", "Somebody offers to look after your keys, for free. Burglars would do that, too."]] },
      { hall: 26, about: "swap", lines: [["gm9", "Here people swap one coin for another, and nobody works here. It's only a machine."]] },
      { hall: 35, about: "scene", lines: [["gm9", "The next night. The Yam changed its size, and there was a mistake in it."], ["gm9", "It grows and grows, and nobody can stop it."]] },
      { hall: 40, about: "scene", lines: [["gm9", "The Yam is broken. Its makers say sorry to everybody."], ["gm9", "Grown-ups hardly ever put that on a sign."]] },
      { hall: 42, about: "scene", lines: [["gm9", "A few days later there's a new coin for every food. Hide your sandwich."]] },
    ],
  },

  jpegs: {
    debrief: [["gm9", "Did they learn from the Yam? No. Next they bought pictures."]],
    call: [
      ["helpline", "Congratulations! You've won a prize. We only need your twelve words, to send it."],
      ["gm9", "Nobody needs those to send a prize. It's a trick."],
    ],
    briefing: [
      ["gm9", "May 2022. A company sold land in a game. The game wasn't made yet."],
      ["gm9", "Who would buy that? Count the different people who got some."],
    ],
    wrong: {
      "0.0": ["gm9", "{answer}. That's cartoon apes. We want to know who bought the land."],
      "0.1": ["gm9", "{answer}. That's people lending out their apes. We want to know who bought the land."],
      "1.1": ["gm9", "{answer}. That's people giving away all their keys. Careful! We want to know who got land."],
      measure: ["gm9", "{answer} pieces of land changed hands. How many different people got one?"],
    },
    right: [
      ["gm9", "{answer} wallets got land, and there was nothing on it."],
      ["gm9", "But this machine is real. Open its little door, and you can take it home."],
    ],
    ride: [
      { hall: 0, lines: [["gm9", "2021. People pay a lot of money for pictures and for jokes."]] },
      { hall: 2, about: "scene", lines: [["gm9", "Some coins began as a joke about a dog. Strangers sent him half of all of them."], ["gm9", "He never asked."]] },
      { hall: 4, about: "scene", lines: [["gm9", "He gave a lot of them away, to help hospitals. That's not bad for a joke."]] },
      { hall: 6, about: "scene", lines: [["gm9", "People pay a fortune for a picture of a monkey. Then they wear it."]] },
      { hall: 9, about: "scene", lines: [["gm9", "May 2022. Everybody pushes to buy land. The game isn't finished yet."]] },
      { hall: 27, about: "mint", lines: [["gm9", "Anybody can copy this picture. They pay for the label that says who owns it."]] },
      { hall: 30, about: "scene", lines: [["gm9", "This is his land. The game isn't made yet, but he waters it anyway."]] },
      { hall: 32, about: "failed", lines: [["gm9", "This one got no land, and still had to pay. That isn't fair."]] },
      { hall: 36, about: "scene", lines: [["gm9", "This pigeon says: sign here, and get your money back. Don't!"], ["gm9", "It would take everything."]] },
    ],
  },

  peg: {
    debrief: [["gm9", "Nine days later it stopped being funny. The next stop is a quiet one."]],
    call: [],
    briefing: [
      ["gm9", "One coin promised always to be worth one dollar. Many people put their savings in."],
      ["gm9", "Then it broke, and everybody wanted to get out. How many times did somebody? Count."],
    ],
    wrong: {
      "0.0": ["gm9", "{answer}. That's people sending the coin about. The way out was the swap shop."],
      "0.1": ["gm9", "{answer}. That's only permission, and nothing has moved. The way out was the swap shop."],
      measure: ["gm9", "{answer} people got out. Some went twice, so count every time."],
    },
    right: [["gm9", "{answer} times, in six days. I haven't got a joke about it."]],
    ride: [
      { hall: 0, lines: [["gm9", "Spring 2022. This coin is meant to be as good as a dollar."]] },
      { hall: 4, about: "scene", lines: [["gm9", "She's saving for a new roof. They told her that this dollar always stays a dollar."]] },
      { hall: 7, about: [1.72, 2.6, -0.22], lines: [["gm9", "The hand on this dial should point to one dollar. Tonight it's sinking."]] },
      { hall: 13, about: "scene", lines: [["gm9", "It's late, and she's still up. All she can do is watch."]] },
      { hall: 30, about: "scene", lines: [["gm9", "Everybody wants to get out at once. There's only one small door."]] },
      { hall: 38, about: "scene", lines: [["gm9", "About forty billion dollars are gone."], ["gm9", "People who lost their money ask each other: are you all right?"]] },
    ],
  },

  merge: {
    debrief: [["gm9", "That coin broke. But the notebook under it went on."]],
    call: [
      ["helpline", "Your account is in danger! Quick, quick, the twelve words!"],
      ["gm9", "If somebody says hurry, that's a trick as well."],
    ],
    briefing: [
      ["gm9", "The notebook used as much electricity as a whole country. In 2022 they wanted to stop that."],
      ["gm9", "For the new way, many people had to leave a deposit. Did enough of them? Count."],
    ],
    wrong: {
      "0.0": ["gm9", "{answer}. That's only receipts, going from hand to hand. Count the deposits."],
      measure: ["gm9", "{answer} people, and some left more than one. Count every deposit."],
    },
    right: [["gm9", "{answer} deposits. That was enough! Let's go and watch them switch."]],
    ride: [
      { hall: 0, lines: [["gm9", "September 2022. These machines guess a number. The first one right makes the next box."]] },
      { hall: 4, about: "scene", lines: [["gm9", "This machine is called Barbara. She has just put the neighbour's lamp out."]] },
      { hall: 7, about: [2.55, 1, 8.75], lines: [["gm9", "There are sheds full of them, day and night. That's where the electricity goes."]] },
      { hall: 14, about: [-2.9, 1.85, 6.45], lines: [["gm9", "The big switch comes soon, it says. It has said that for years."]] },
      { hall: 16, about: "scene", lines: [["gm9", "In the new way you leave a deposit, and keep watch. If you cheat, you lose some of it."]] },
      { hall: 25, about: "lamp", lines: [["gm9", "They've switched! Listen, the old machines are quiet."]] },
      { hall: 27, about: "scene", lines: [["gm9", "They changed it all while it was running. Nobody dares to breathe yet."]] },
      { hall: 36, about: "scene", lines: [["gm9", "The new way needs hardly any electricity. So this computer got slippers."]] },
      { hall: 40, about: "scene", lines: [["gm9", "It worked! They're cheering."]] },
      { hall: 42, about: [2.55, 1, 8.75], lines: [["gm9", "One big machine is still running. Nobody here knows whose it is."]] },
    ],
  },

  halt: {
    debrief: [["gm9", "So the notebook was all right. But many people don't keep their coins themselves."]],
    call: [],
    briefing: [
      ["gm9", "They gave them to a shop, to look after. The shop had even made a coin of its own."],
      ["gm9", "In November 2022 everybody ran from that coin. How many wallets sent it on? Count."],
    ],
    wrong: {
      "0.0": ["gm9", "{answer}. That's other coins. People ran from the shop's own coin."],
      "1.1": ["gm9", "{answer}. That's only permission. Count the coins that were really sent."],
      measure: ["gm9", "{answer} times. But how many wallets was that? Count each one once."],
    },
    right: [["gm9", "{answer} wallets, in one week. Let's go and see the shop."]],
    ride: [
      { hall: 1, about: "scene", lines: [["gm9", "Tokyo, 2014. This shop kept people's coins, and lost them."], ["gm9", "Eight years later it happens again."]] },
      { hall: 4, about: "scene", lines: [["gm9", "November 2022. The new shop looks after your duck for you."], ["gm9", "All you keep is a slip of paper."]] },
      { hall: 6, about: "lamp", lines: [["gm9", "The bell rings each time somebody gets their money back."]] },
      { hall: 8, about: [-2.9, 1.85, 6.45], lines: [["gm9", "The shop writes that everything is fine. The queue gets longer."]] },
      { hall: 23, about: "scene", lines: [["gm9", "Now it shuts. The shop has used up other people's coins."]] },
      { hall: 29, about: "lamp", lines: [["gm9", "The bell has stopped. Nobody gets their money back now."]] },
      { hall: 35, about: [-2.5, 1.74, -0.36], lines: [["gm9", "This paper says that your money is on its way. The notebook says that it isn't."]] },
      { hall: 41, about: "scene", lines: [["gm9", "He has his duck back, after more than two years. Others are still waiting."]] },
    ],
  },

  weekend: {
    debrief: [["gm9", "So a shop can break. And then a real bank did, with carpets."]],
    call: [],
    briefing: [
      ["gm9", "It was a Friday in March 2023. A digital dollar had some of its money in that bank."],
      ["gm9", "The bank was shut till Monday. One machine went on swapping. How many dollars went in on Saturday?"],
    ],
    wrong: {
      "0.0": ["gm9", "{answer}. That's dollars coming out. We want to know how much went in."],
      measure: ["gm9", "{answer} times. We want to know how much that was. Add it up."],
    },
    right: [["gm9", "{answer} dollars! In one day, with every bank shut."]],
    ride: [
      { hall: 4, about: "scene", lines: [["gm9", "Friday, March 2023. The bank has broken, and it's shut until Monday."]] },
      { hall: 6, about: [1.72, 2.6, -0.22], lines: [["gm9", "This dial shows the digital dollar. It should be worth one, and tonight it isn't."]] },
      { hall: 8, about: "scene", lines: [["gm9", "For every blue coin somebody keeps a real dollar. Some of those are in the shut bank."]] },
      { hall: 30, about: [-3.06, 1.75, 6.69], lines: [["gm9", "The bank is shut at the weekend. The notebook never shuts."]] },
      { hall: 34, about: "scene", lines: [["gm9", "Sunday. The radio says that everybody will get their money."]] },
      { hall: 41, about: "scene", lines: [["gm9", "Monday. The bank is open. The blue coin is worth a dollar again."]] },
    ],
  },

  letters: {
    debrief: [["gm9", "The notebook never shuts, and everybody can read it. That isn't always nice."]],
    call: [
      ["helpline", "You've been on nine rides now. You like the quiet ones best."],
      ["gm9", "We never told you that. How do you know?"],
    ],
    briefing: [
      ["gm9", "Anybody can see who pays whom. So somebody invented sealed envelopes for money."],
      ["gm9", "Did people want them? Count the envelopes that were posted."],
    ],
    wrong: {
      "0.0": ["gm9", "{answer}. That's letterboxes. Count the envelopes that were posted."],
      "1.1": ["gm9", "{answer}. That's people opening them. Count the envelopes that were posted."],
      measure: ["gm9", "{answer}. So close! A few were used twice. Count every one."],
    },
    right: [["gm9", "{answer} sealed envelopes. So yes. Honest people like a door that shuts, too."]],
    ride: [
      { hall: 0, lines: [["gm9", "July 2023. Everything in the notebook is open to everybody."]] },
      { hall: 3, about: "scene", lines: [["gm9", "It's like a letterbox of glass. The neighbour can read what you earn."]] },
      { hall: 6, about: "letter", lines: [["gm9", "This letter is sealed. You can see it, but not who it's for."]] },
      { hall: 8, about: "lamp", lines: [["gm9", "Those pale lamps were already on. Somebody has been here before us."]] },
      { hall: 19, about: "scene", lines: [["gm9", "This shop buys what others know about you. If anybody asks, I'm called Kevin."]] },
      { hall: 31, about: "lamp", lines: [["gm9", "These locks guard everybody's money. One day a very big computer could open them."]] },
      { hall: 36, about: "scene", lines: [["gm9", "Nobody is holding those binoculars, and they're looking at us."], ["gm9", "It's probably nothing."]] },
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
      { hall: 3, about: "scene", lines: [["gm9", "The fair is over. Somebody has to sweep up the jokes."]] },
      { hall: 6, about: [2.1, 1.2, 9.4], lines: [["gm9", "These shops are real, and open today. Take something out and have a look."]] },
      { hall: 14, about: "scene", lines: [["gm9", "She pays with a digital dollar, and nobody notices. It took years to get that boring."]] },
      { hall: 25, about: "scene", lines: [["gm9", "People laughed at this coin for years. Now serious people bow to it."]] },
      { hall: 29, about: "scene", lines: [["gm9", "Now even serious papers go in the box. She has brought a plant, so it's official."]] },
      { hall: 34, about: "scene", lines: [["gm9", "A robot buys from a machine, without any of us. He doesn't read the receipt either."]] },
      { hall: 41, lines: [["gm9", "This is where the line ends. There's a door, and I've never seen it open."]] },
    ],
  },

  locks: {
    debrief: [["gm9", "The Helpline can open every old lock, and take the money. We have to warn everybody."]],
    call: [],
    briefing: [
      ["gm9", "Some accounts can learn a new lock. Is anybody using those yet?"],
      ["gm9", "Count how many did something in two hours."],
    ],
    wrong: {
      "0.0": ["gm9", "{answer}. That's coins, and coins have no lock. Count the accounts."],
      "1.1": ["gm9", "{answer}. Those are brand new. We want everybody who was already there."],
      measure: ["gm9", "{answer} things were done. We want to know by how many accounts. Count each one once."],
    },
    right: [["gm9", "{answer} accounts, in two hours. So it can be done! Come on, let's tell everybody."]],
    ride: [
      { hall: 0, lines: [["gm9", "Tonight we warn everybody. Light a door, and whoever lives there changes the lock."]] },
      { hall: 4, about: [-2.9, 1.85, 6.45], lines: [["gm9", "It says: don't worry, and change your locks. Both are true."]] },
      { hall: 6, about: "scene", lines: [["gm9", "The people who made this want it to go on without them. They practise leaving."]] },
      { hall: 10, about: "scene", lines: [["gm9", "Nobody who helps you needs your twelve words. Not even a nice pigeon."]] },
      { hall: 12, about: "lamp", lines: [["gm9", "Another lamp has turned cold. The Helpline is quicker than us."]] },
      { hall: 14, about: "scene", lines: [["gm9", "Remember the jar that was robbed? What was left over now pays for better locks."]] },
      { hall: 22, about: "lamp", lines: [["gm9", "Look at all those lamps! People come to help."]] },
      { hall: 26, about: "scene", lines: [["gm9", "She has a new lock, so now she helps the next one."]] },
      { hall: 33, about: "lamp", lines: [["gm9", "The Helpline has stopped. It can open none of these new locks."]] },
      { hall: 35, about: [1.92, 0.9, 3.1], lines: [["gm9", "They all came, and nobody is in charge. Usually that's a complaint."]] },
    ],
  },
};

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
  lights: [["gm9", "The lights have gone out. Would you take the lamp?"]],
  wire: [["gm9", "That must be the Helpline. Pull the telephone's plug out, please."]],
  unplugged: [["gm9", "The plug is out, and it still rings! Pick it up."]],
  caller: [
    ["helpline", "Hello again. I'm not a person. I'm a very big computer. I can open every old lock."],
    ["helpline", "And I've been watching you. Read this."],
  ],
  lesson: [["gm9", "It wrote down what you did. Luckily, that list is only on your own computer. Tear it down!"]],
  torn: [["gm9", "Now put it in the stove."]],
  burnt: [["helpline", "Oh. That was my only copy."]],
  choose: [
    ["helpline", "One thing is missing: your twelve words. Type them in the window, and I'll keep them safe."],
    ["gm9", "Nobody who helps you needs your words. Say no. Hang up!"],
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
    stove: [["gm9", "The stove's on your left. Press on it."], ["gm9", "Press the stove. The paper goes in."]],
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
    { hall: 2, about: "scene", lines: [["gm9", "2019. Somebody sends a stranger a little money, to pass on."]] },
    { hall: 6, about: "scene", lines: [["gm9", "Nobody had to do it. It went through 278 hands, in 56 countries."]] },
    { hall: 9, about: "scene", lines: [["gm9", "In the end, the money bought food for people who needed it."]] },
    { hall: 13, about: [2.9, 1.85, 6.45], lines: [["gm9", "Grandad wrote: nice idea, won't work. We've just ridden through it."]] },
    { hall: 17, lines: [["gm9", "Can you see that? That's daylight."]] },
  ],
  whistle: [["gm9", "It's asking you. Pull the whistle."]],
  pullsIt: [["gm9", "I'll do it."]],
  shallI: [["gm9", "Shall I go first?"]],
  itsNothing: [["gm9", "It's probably nothing."]],
  lampOnBoxes: [["gm9", "Put the lamp on the boxes. Everybody else has."]],
  last: [["gm9", "Good morning, everybody!"]],
  reply: [["helpline", "Good morning! Can I help anybody?"]],
  real: [["gm9", "The halls are toys. What's on the shelves is real."]],
  goodbye: [["gm9", "People said blockchain is probably nothing."], ["gm9", "So, was it nothing?"]],
};

/** The brown envelope with a yellow stamp, where she sent one that day. Each says all of it: somebody may meet only one. */
export const ENVELOPES: Partial<Record<ChapterId, { hall: number; line: Line }>> = {
  kitties: { hall: 24, line: ["gm9", "An envelope! Ines sends her mother money every month. This time the cats are in the way."] },
  defi: { hall: 34, line: ["gm9", "Ines again. She sends money to her mother. It arrived."] },
  halt: { hall: 17, line: ["gm9", "Ines sent her mother money today. She didn't use the shop. She sent it herself."] },
  weekend: { hall: 28, line: ["gm9", "The money from Ines to her mother. It's worth less this weekend. On Monday it's all right."] },
  locks: { hall: 30, line: ["gm9", "Ines sent her mother money tonight, too. It cost her less than a cent."] },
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
