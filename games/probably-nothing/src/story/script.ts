import type { ChapterId } from "../../shared/chapters.ts";
import type { Speaker } from "./cast.ts";

/**
 * Everything anybody says. `pnpm record:voices` turns it into sound, so run that after changing a word.
 * `{answer}` is what the indexer in question found: the recorded one, since a voice can't count.
 */
export type Line = readonly [who: Speaker, text: string];

export interface ChapterStory {
  /** On the way back in, before the next question. */
  debrief: Line[];
  /** Why this chapter's question matters. */
  briefing: Line[];
  /** What each wrong turn teaches. Keyed `contract.event`, or `measure`. */
  wrong: Record<string, Line>;
  right: Line[];
  /** On the rails. `hall` is counted from the first. */
  ride: { hall: number; lines: Line[] }[];
}

export const WAKE: Line[] = [
  ["gm9", "Good morning."],
  ["gm9", "You've been in cold storage for a hundred years. That's what we call a long sit-down."],
  ["gm9", "I'm GM-9. I'm the radio. I'm required to say good morning. It's most of what I do."],
  ["gm9", "That'll be the telephone. Do get it. It's usually for you."],
];
export const FIRST_CALL: Line[] = [
  ["quorum", "Ah! You're up. Delegate Quorum, of the Foundation. We're decentralised. That means nobody's in charge, and there are three of us."],
  ["quorum", "It is the year 2140. The last bitcoin has been mined. Nobody can say why it felt like a Tuesday."],
  ["quorum", "Now. People once wrote down who paid whom in one enormous notebook. Everybody has a copy. Nobody can rub anything out. That's a blockchain. You may sit down."],
  ["quorum", "It's all down that railway. Anybody's allowed to read it. In a hundred years, nobody has. So it's you."],
  ["gm9", "The wagon's through the door. You point the lamp at things. That's you fully trained."],
];
export const FIRST_SLIP: Line[] = [["gm9", "\"Did it arrive?\" That'll be about a parcel. Put it on the spike."]];

const NOTHING: ChapterStory = { debrief: [], briefing: [], wrong: {}, right: [], ride: [] };

export const STORY: Record<ChapterId, ChapterStory> = {
  dyor: {
    ...NOTHING,
    right: [["gm9", "There. A question you picked yourself, and a real answer. No permission, no training. Anybody can do that."]],
    ride: [
      { hall: 1, lines: [["gm9", "Your choice, this one. I don't know what's down here. That's rather nice."]] },
      { hall: 14, lines: [["gm9", "Do your own research, they used to say. Then they'd send you a picture of a frog."]] },
      { hall: 28, lines: [["gm9", "You know you can do this without me? It's all public. It always was."]] },
    ],
  },

  genesis: {
    ...NOTHING,
    ride: [
      { hall: 0, lines: [["gm9", "Hold the light on a thing until its little lamp comes on. That's it read. That's the whole job."]] },
      { hall: 2, lines: [["gm9", "August 2015. Every hall is a block. A block's a box of things people did."]] },
      { hall: 6, lines: [["gm9", "That suitcase is the first payment anybody ever made here."]] },
      { hall: 14, lines: [["gm9", "Somebody's been sticking up notes about the long words. I don't know who. The spelling's very brave."]] },
      { hall: 19, lines: [["gm9", "The gnomes are wages. Dig a hall, get a gnome. Five ether each. That's the local money. Enough, at the time, for a sandwich. Don't work it out. It was a good sandwich."]] },
      { hall: 25, lines: [["gm9", "Listen to that. No queues. No traders. No opinions."]] },
      { hall: 30, lines: [["gm9", "The red lever, if you're in a hurry. That's the HyperSync gear. The old lot asked for the halls one at a time. They're at hall forty thousand. They send their love."]] },
      { hall: 35, lines: [["gm9", "There'll be a word at the end, on a brass plate. Our founder left twelve of them. They open the treasury. The Delegate's very keen."]] },
      { hall: 38, lines: [["gm9", "There. That was eleven minutes of 2015. Only twenty-six million halls to go."]] },
    ],
  },

  dao: {
    debrief: [
      ["gm9", "One word. \"Never.\" Hang it on the nail."],
      ["quorum", "Never! Never what? Never give up, I expect. He was very positive."],
      ["quorum", "We did put it to a vote, whether anybody should read the notebook. We're still waiting on four billion signatures, and Greg."],
    ],
    briefing: [
      ["quorum", "Now. The next door has a lock, and it opens with an answer. Just a number. It's been sitting in the notebook, in public, the whole time."],
      ["gm9", "Which means nobody's looked."],
      ["gm9", "That's what the terminal's for. It builds an indexer. That's a very patient friend who reads the whole mess for you, and comes back with the answer."],
      ["gm9", "Pick a contract. That's a vending machine with nobody to ring when it jams. Pick an event. That's its receipt. Then say what to do with the receipts."],
      ["quorum", "It's 2016. The DAO. A club with no boss. Its members put in a hundred and fifty million dollars, to be run by voting. How many votes did it ever get?"],
    ],
    wrong: {
      "0.1": ["gm9", "{answer}. That's people paying to join. They were very keen to own the club. Voting in it was the other thing."],
      "0.2": ["gm9", "{answer}. An approval's when you tell somebody else they may use your coins. That's trust, counted. We want votes."],
      "1.0": ["gm9", "{answer}. That's for when there are two copies of the railway. So far there's one. Give it a day. Try the club itself."],
      measure: ["gm9", "{answer} different voters. Some of them voted more than once, and the lock wants every vote. So just count."],
    },
    right: [
      ["gm9", "Half a million blocks. Settle in, this usually tak... no. It's done."],
      ["gm9", "{answer} votes, to look after a hundred and fifty million dollars. Our own vote has one so far. It's from Greg's cat."],
    ],
    ride: [
      { hall: 1, lines: [["gm9", "July 2016. The club was robbed in its seventh week. Nobody broke in. There was a mistake in the rules, and somebody followed them very carefully."]] },
      { hall: 9, lines: [["quorum", "Strangers saw it happening. So they took the rest of it first, to keep it safe. And then they gave it back. Do remember that they gave it back."]] },
      { hall: 15, lines: [["gm9", "\"Code is law\", they used to say. So they held a vote on it. One coin in eighteen turned up, and a quarter of the yes came from one wallet."]] },
      { hall: 27, lines: [["gm9", "That was a fork. One past, two railways, and each says it's the real one. Ask anybody."]] },
      { hall: 32, lines: [["gm9", "Ten halls in a row, signed \"dao hard fork\". Look at the plates. It's the only eraser in history that anybody's signed."]] },
      { hall: 38, lines: [["gm9", "Some of them swore never again. Some of them had sworn never in the first place. They've all been very consistent."]] },
    ],
  },

  kitties: {
    debrief: [
      ["gm9", "\"Type.\" So that's \"never type\"."],
      ["quorum", "He hated keyboards! It's all coming back."],
    ],
    briefing: [
      ["quorum", "December 2017. We had promised a computer that the whole world could share. That month, the world tried to share it."],
      ["gm9", "It got stuck. It wasn't thieves. It wasn't a bank. Something was having babies."],
      ["quorum", "They were arriving faster than anybody could write them down. Find out how many were born."],
    ],
    wrong: {
      "0.0": ["gm9", "{answer}. That's them being put up for sale. But where were they all coming from?"],
      "0.1": ["gm9", "{answer}. That's sales. One or two went for the price of a house. I don't mean that as praise."],
      "1.0": ["gm9", "{answer}. That's them changing homes. Some moved several times. Go back to the very beginning of a cat."],
      "1.2": ["gm9", "{answer}. That's pregnancies. Close. Disturbingly close. Wait a bit."],
      measure: ["gm9", "{answer} different owners. We don't judge. But the lock wants the cats, so just count."],
    },
    right: [
      ["gm9", "{answer} kittens. Cartoon ones. I'd got some lift music ready and everything."],
      ["gm9", "The lock's open. Mind the line. They sit on it."],
    ],
    ride: [
      { hall: 1, lines: [["gm9", "They don't move while you've got the light on them. I'd keep the light on them."]] },
      { hall: 8, lines: [["gm9", "The yellow signs are things that went wrong. You pay for the trying, not for the result. It's a lot like the theatre."]] },
      { hall: 16, lines: [["serpent", "ser. ser. this is the bottom. of the top. buy the cat"], ["gm9", "That's ser_pent. He gives advice. He's always been early."]] },
      { hall: 32, lines: [["gm9", "The newspapers said cartoon cats had blocked the blockchain. We told them it was called adoption. Technically, yes."]] },
      { hall: 40, lines: [["gm9", "One of them's looking the other way. Down the line. I expect it's nothing."]] },
    ],
  },

  defi: {
    debrief: [
      ["gm9", "\"This.\" Never type this."],
      ["quorum", "Some sort of poem!"],
    ],
    briefing: [
      ["serpent", "gm ser. summer 2020. they are giving money away. you put money in, you get money. the money is a vegetable"],
      ["quorum", "It was a coin called Yam. Half a billion dollars went in, in a day and a half. It could make more or less of itself, to keep its price steady."],
      ["quorum", "The second time, it made so many that its owners could never again gather enough votes to stop it."],
      ["gm9", "That's called losing quorum. For ever. You sound moved, Delegate."],
      ["quorum", "It speaks to me. How many times did it adjust itself, in those first ten days?"],
    ],
    wrong: {
      "0.0": ["gm9", "{answer}. That's people passing yams to each other, at speed. Nobody was eating them."],
      "0.2": ["gm9", "{answer}. Minting's when somebody's handed new ones. We want the times it changed its mind about everybody's at once."],
      "1.0": ["gm9", "{answer}. That's the sushi counter, and it doesn't open for two more weeks. You're early. ser_pent would be proud."],
      measure: ["gm9", "{answer}. The right number, for the wrong reason. You asked how many different ones there were. We want how many. Just count."],
    },
    right: [
      ["gm9", "{answer}. The second one broke it. One of the people who made it wrote to everybody and said sorry. It read as if they meant it. It did fourteen more anyway."],
    ],
    ride: [
      { hall: 1, lines: [["gm9", "August 2020. It's food. It's all food. Don't eat the lemons, they're holding up the roof."]] },
      { hall: 9, lines: [["serpent", "ser that one says forty thousand percent a year"], ["gm9", "When a thing pays you that much to stand near it, do ask who's paying."]] },
      { hall: 17, lines: [["gm9", "There's the yam. On a cushion. It changes size when you're not looking. People paid extra for that."]] },
      { hall: 26, lines: [["gm9", "Here's the clever part. Strangers lending to strangers. No bank, no manager. It was built in the quiet years, after everybody went home. A good deal of it still works."]] },
      { hall: 39, lines: [["gm9", "They had a word for when you'd have done better with a sock under the bed. Impermanent loss. It's called that because you get used to it."]] },
    ],
  },

  jpegs: {
    debrief: [
      ["gm9", "\"Phrase.\" Never type this phrase."],
      ["quorum", "The suspense! He was such a storyteller."],
    ],
    briefing: [
      ["quorum", "May 2022. A grand sale of land. The land was in a video game that hadn't been made yet."],
      ["gm9", "Everybody came at once, so the fee for standing in the queue went up a hundredfold. Some people paid more for the queue than for the land."],
      ["quorum", "How many different wallets ended up receiving a bit of it? This time, I feel, it was a community."],
    ],
    wrong: {
      "0.0": ["gm9", "{answer}. Those are cartoon apes. The apes were invited to buy the land. We want the land."],
      "0.1": ["gm9", "{answer}. That's people letting somebody else move their ape. Always read that one twice. But we want the land."],
      "1.1": ["gm9", "{answer}. That's people handing over the keys to all their land at once. Worth knowing. Not our question."],
      measure: ["gm9", "{answer} times a deed changed hands. But how many different hands? Count the receivers, once each."],
    },
    right: [
      ["gm9", "{answer} wallets. That's a small town. With no roads, no water and no town."],
      ["gm9", "What you built to find that out is real code, by the way. It's yours. Take it home, and it still works. Which is more than the town did."],
    ],
    ride: [
      { hall: 1, lines: [["gm9", "The gallery. Every one of these is one of a kind, and there are ten thousand of them."]] },
      { hall: 9, lines: [["gm9", "That hissing's the gas. It's the fee for doing anything here. When it's busy, it goes up by an eighth, hall after hall. It's about to do that thirty times in a row."]] },
      { hall: 18, lines: [["serpent", "ser the floor is rising"], ["gm9", "The floor's what they call the cheapest price in the shop. What's rising is the steam."]] },
      { hall: 27, lines: [["gm9", "I laugh, but somebody drew these. A few painters paid their rent for the first time that year. I looked it up. I wasn't going to mention it."]] },
      { hall: 38, lines: [["gm9", "The fee's fifty times what it was when we came in. Enjoy the noise. This is the last loud one."]] },
    ],
  },

  peg: {
    debrief: [
      ["gm9", "\"Into\" and \"any\". Never type this phrase into any."],
      ["quorum", "Into any what? Into any storm!"],
      ["gm9", "The next stop has no plate in it. There's nothing to fetch. I'd like to go anyway."],
    ],
    briefing: [
      ["gm9", "Some coins promise to always be worth one dollar. They're called stablecoins. This one paid people nineteen and a half percent a year to save with it."],
      ["gm9", "There weren't any dollars behind it. There was another coin behind it. And behind that one, there was people liking it."],
      ["quorum", "Surely nobody put their savings in it."],
      ["gm9", "Some of it was gambling. Some of it was rent. In the notebook they look exactly the same."],
      ["gm9", "The way out was a swap shop, where you could change it for a better dollar. I'd like to know how many times it was used."],
    ],
    wrong: {
      "0.0": ["gm9", "{answer}. That's the coin being sent about, anywhere at all. I meant the way out. The swap shop."],
      "0.1": ["gm9", "{answer}. That's people giving permission to move it. Nothing's moved yet. Look at the swap shop."],
      measure: ["gm9", "{answer} different wallets. Some of those were machines, and some people went through twice. Count the times, not the wallets."],
    },
    right: [
      ["gm9", "{answer}, in six days."],
      ["gm9", "I haven't got anything clever to say about it."],
    ],
    ride: [
      { hall: 1, lines: [["gm9", "The tenth of May, 2022. The dials are what one of those dollars sold for, hall by hall. They're real. They should all say one."]] },
      { hall: 12, lines: [["gm9", "Forty billion dollars, near enough. The biggest savers left first. The smallest ones put more in."]] },
      { hall: 21, lines: [["gm9", "A few of these might have been for school, or a roof. It doesn't say. I only know the amounts. But look at the amounts."]] },
      { hall: 30, lines: [["gm9", "Strangers who'd lost money spent that week asking other strangers how they were. It isn't in any block. I've left the little lights on."]] },
      { hall: 38, lines: [["gm9", "It stops about here. Not the falling. Only the part we came to read."]] },
    ],
  },

  merge: {
    debrief: [
      ["serpent", "gm."],
      ["gm9", "You didn't say ser."],
      ["serpent", "Didn't I."],
      ["gm9", "Somebody down there sends a hundred and forty dollars home every month. She skipped May. I looked up where May went. I was only passing."],
      ["serpent", "Into the dollar that wasn't one. I told people it was safe. I had a slide about it."],
      ["serpent", "I wasn't lying. That's the part nobody likes. I had mine in there too."],
      ["gm9", "She sent again in June, you know. A Tuesday. She didn't stop."],
      ["serpent", "She say anything?"],
      ["gm9", "Same as always. \"Did it arrive?\" I've got it filed as junk."],
      ["serpent", "Maybe unfile it, ser."],
    ],
    briefing: [
      ["nonce", "Is this on? Nonce. I was a miner. Forty machines in a shed, all guessing one enormous number. Get it first, and you add the next block. It heated a village."],
      ["nonce", "Then one Thursday in September they changed the engine with the plane in the air. And I was the engine."],
      ["quorum", "It uses more than ninety-nine percent less electricity now, Nonce."],
      ["nonce", "So do I."],
      ["quorum", "Now people leave a deposit, and lose some if they cheat. That's staking. They began before anybody could get it back. How many deposits did they make, on trust?"],
    ],
    wrong: {
      "0.0": ["gm9", "{answer}. Those are receipts for deposits, passed about by people who didn't want to be locked in. Find the deposits themselves."],
      measure: ["gm9", "{answer} different depositors, more or less. But some of them topped it up, and the lock wants every deposit. Just count."],
    },
    right: [
      ["gm9", "{answer} deposits. \"When can I have it back?\" they asked. \"Yes,\" said the plan."],
      ["gm9", "They did get it back, mind you. The next spring. I checked that as well."],
      ["gm9", "And that was nearly two years of blocks, read in seconds. HyperSync does that. I used to have time for a biscuit."],
    ],
    ride: [
      { hall: 1, lines: [["gm9", "September 2022. That roar's called proof of work. A continent of machines, all guessing the same number."]] },
      { hall: 7, lines: [["nonce", "Hear that? That's money turning into warm air. Most beautiful sound there is."]] },
      { hall: 17, lines: [["nonce", "It's coming up, kid. Seven more halls. Listen."]] },
      { hall: 26, lines: [["nonce", "Quiet, isn't it."], ["gm9", "Nothing fell over. People who'd mostly never met changed the engine, and nobody's lights went out. Then everybody checked the price. It hadn't noticed."]] },
      { hall: 34, lines: [["nonce", "When plumbing works, nobody claps. So. I'm clapping."]] },
      { hall: 39, lines: [["nonce", "Hang on. One's still running. Down there."], ["gm9", "Is that one of yours?"], ["nonce", "No. Mine are all off."]] },
    ],
  },

  halt: {
    debrief: [
      ["gm9", "\"Window.\" Never type this phrase into any window."],
      ["quorum", "A window! A window of opportunity!"],
      ["gm9", "Mm."],
    ],
    briefing: [
      ["max", "Hello? They said I could use this channel. Maximilian. I hold one coin. I look out of one window. It's served me very well."],
      ["max", "I had a friend who kept his with an exchange. That's a shop that minds your coins for you. It had its name on a stadium. You'd think, if it has a stadium."],
      ["gm9", "The shop had printed a coin of its own, and pointed at that to show it was good for the money. One week in November, everybody asked at once."],
      ["quorum", "How many wallets sent that coin anywhere, that week?"],
    ],
    wrong: {
      "0.0": ["gm9", "{answer}. That's ordinary ether being unwrapped. It worked perfectly well all week. Look at the shop's own coin."],
      "1.1": ["gm9", "{answer}. That's giving permission to move it. Nothing's moved yet. Count the ones that were sent."],
      measure: ["gm9", "{answer} times. The question was how many wallets. Count each of them once."],
    },
    right: [
      ["gm9", "{answer} wallets."],
      ["max", "Is he in there? No. No, he'd have still been waiting for the email."],
    ],
    ride: [
      { hall: 0, lines: [["gm9", "The eighth of November, 2022. The bell's the exchange, giving somebody their money back. One stroke each. They're real."]] },
      { hall: 9, lines: [["gm9", "Yesterday the shop put up a notice to say everything was fine. Later tonight it takes the notice down. We're in between."]] },
      // The last stroke is in hall 24.
      { hall: 29, lines: [["gm9", "No bell for a while now. I thought I'd leave a gap there."]] },
      { hall: 34, lines: [["gm9", "The suitcases on the line are going the other way. People were still sending it money, and it was still taking it."]] },
      { hall: 40, lines: [["gm9", "Anybody could have seen the bell stop. It was all in here, that same minute, for free. Come home. I've kept the stove going."]] },
    ],
  },

  weekend: {
    debrief: [
      ["gm9", "\"That.\" Never type this phrase into any window that."],
      ["quorum", "You've gone rather quiet, GM-9."],
      ["gm9", "I'm reading, Delegate."],
    ],
    briefing: [
      ["quorum", "March 2023. A proper bank, this time. With carpets."],
      ["gm9", "It failed on a Friday. A digital dollar had about eight percent of its real dollars in there. The bank was shut until Monday. The notebook doesn't shut."],
      ["quorum", "One machine had promised to swap that dollar for another, one for one, and it couldn't change its mind. How many did people push into it, that Saturday?"],
      ["quorum", "It does make one think. All those people, all that worry. Imagine one careful person, looking after everything."],
    ],
    wrong: {
      "0.0": ["gm9", "{answer}. That's the brave ones, going the other way. We want what went in."],
      measure: ["gm9", "{answer} times. Now add up what they were carrying."],
    },
    right: [
      ["gm9", "{answer}. Call it one point four billion dollars, in a day, through one small door."],
      ["gm9", "And on Monday it was a dollar again. Everybody who sat still was fine. You try sitting still, with wages due."],
    ],
    ride: [
      { hall: 1, lines: [["gm9", "Saturday, the eleventh of March. Blinds down on both sides. The dials are what a digital dollar sold for."]] },
      { hall: 11, lines: [["gm9", "You could sell a dollar for ninety cents all night. Somebody in a hurry got five cents for two million. The shop sent them down the wrong tunnel. It wasn't their fault."]] },
      { hall: 24, lines: [["gm9", "Eighty-three point six cents. Somebody sold a hundred thousand of them, right there, at a quarter to seven in the morning."]] },
      { hall: 35, lines: [["gm9", "The part that broke was the part you couldn't read. The bank. Everything else was right here."]] },
      { hall: 40, lines: [["quorum", "One careful person. I only mention it."]] },
    ],
  },

  letters: {
    debrief: [
      ["gm9", "\"Will\" and \"ask\". Never type this phrase into any window that will ask."],
      ["quorum", "I'm on the edge of my seat."],
      ["gm9", "I'm on the edge of a conclusion."],
      ["gm9", "Was that lamp already on? Down the line. Before you went in."],
    ],
    briefing: [
      ["quorum", "A delicate one. A notebook that anybody can read is marvellous, until it's your rent. So some clever people made envelopes."],
      ["gm9", "You could pay someone, and only they could tell. People with landlords liked that. So did thieves. One sort was banned for a while. They're still arguing."],
      ["gm9", "There's a picture of the lock on the outside of every one. That was all right. Nobody could cut a key from a picture of a lock."],
      ["quorum", "Not then. How many letters were posted, down there? I should so like to know."],
    ],
    wrong: {
      "0.0": ["gm9", "{answer}. Those are the letterboxes. I asked about the letters."],
      "1.1": ["gm9", "{answer}. That's people collecting coins from them. Count what was posted."],
      measure: ["gm9", "{answer}. So close. That's different envelopes, and a few were used twice, which rather defeats the envelope. Just count."],
    },
    right: [
      ["gm9", "{answer} sealed letters."],
      ["quorum", "Thank you. That's very helpful."],
      ["gm9", "Helpful for what, Delegate?"],
      ["quorum", "Bad line, I'm afraid."],
    ],
    ride: [
      { hall: 1, lines: [["gm9", "July 2023. There's a letter in nearly every hall. Don't try to open them. Just look."]] },
      { hall: 9, lines: [["gm9", "Those lamps are on. I didn't put them on. Did you?"]] },
      { hall: 16, lines: [["gm9", "They're the wrong colour. Ours are warm."]] },
      { hall: 21, lines: [["gm9", "I always say nobody's read this place in a hundred years. I never checked. I just liked how it sounded."]] },
      { hall: 27, lines: [["gm9", "The first time you sign for anything, you show the world half your lock. It's all right. Finding the other half would take every computer longer than the sun's got left."]] },
      { hall: 34, lines: [["gm9", "Every ordinary computer."]] },
      { hall: 38, lines: [["gm9", "Something's breathing. It's probably nothing. Stay close to the lamp."]] },
    ],
  },

  head: {
    debrief: [
      ["gm9", "\"You.\" That's eleven. One to go."],
      ["gm9", "There was a slip on the printer when you were out. \"Did it arrive?\" The same as ever. Only it's dated a Thursday."],
      ["gm9", "She only ever wrote on Tuesdays."],
      ["quorum", "Somebody ought to answer the poor woman. There's a key for it, just there."],
      ["gm9", "The tape's come off that. Leave it alone, please."],
    ],
    briefing: [
      ["quorum", "The newest hall. They're still digging it. Something down there guards the door, and it's had one answer for a hundred years. It's called the Rate Limiter."],
      ["gm9", "It's a doorman. Its whole job is saying \"too many\". You can't argue with it. You can only show it that you keep up."],
      ["gm9", "So build one that doesn't stop. Add up every digital dollar, as it moves. When it's caught up with now, let it run."],
    ],
    wrong: {
      "0.1": ["gm9", "Those are permission slips. Plenty say \"take as much as you like\". Added up, that's more dollars than there are atoms in the sun. Look at the dollars that moved."],
      measure: ["gm9", "That's how many times. Now with feeling. Add up how much."],
    },
    right: [
      ["gm9", "It's caught up with the present, and it hasn't stopped. When somebody pays somebody, it knows. That's running for real, you know."],
      ["gm9", "I keep looking at it."],
    ],
    ride: [
      { hall: 1, lines: [["gm9", "These halls are minutes old. You can smell the glue. By one count, people have declared the whole business dead hundreds of times. It keeps getting up for work."]] },
      { hall: 11, lines: [["gm9", "Coins with frogs on, mostly. A century of very clever sums, and at least three of these are named after the same frog."]] },
      { hall: 20, lines: [["limiter", "Too many requests."], ["gm9", "We haven't asked for anything yet."], ["limiter", "I could tell you were going to."]] },
      { hall: 27, lines: [["limiter", "Your call is important. Your position in the queue is: eight billion and one."]] },
      { hall: 33, lines: [["limiter", "Please prove that you are human."], ["gm9", "They've got a lamp, and they're reading somebody's receipts at fifteen miles an hour. What do you think?"], ["limiter", "..."]] },
    ],
  },

  locks: {
    debrief: [],
    briefing: [
      ["gm9", "It can copy any of the old locks. So everybody needs a new one before it gets to them. We can't do that for them. We can only tell them, in time."],
      ["nonce", "Tell them what? \"Good morning, change your locks\"?"],
      ["gm9", "More or less. Some accounts are little programs now. You can teach one a new lock, and it keeps its name and its history. How many of those are out and about?"],
      ["max", "And this time, read the answer out. On every channel. Not just down one telephone."],
    ],
    wrong: {
      "0.0": ["gm9", "{answer}. That's ether being put in a wrapper. I don't know why either. We're after accounts."],
      "1.1": ["gm9", "{answer}. Those are brand new. I meant everybody who was already up."],
      measure: ["gm9", "{answer} things they did. But how many of them were there? Count each one once."],
    },
    right: [
      ["gm9", "{answer} accounts, in two hours of one Tuesday. So it can be done. It's being done."],
      ["nonce", "It's on the air, kid. Every channel."],
    ],
    ride: [
      { hall: 0, lines: [["gm9", "It's awake, and it's reading. When you light one before it gets there, that's somebody told."]] },
      { hall: 6, lines: [["gm9", "It can't move while it's being watched. That's not a saying, it's physics. But you can't watch it and read."]] },
      { hall: 12, lines: [["gm9", "We're losing. It's quicker than us. It's quicker than anybody."]] },
      { hall: 16, lines: [["gm9", "Than any one body."]] },
      { hall: 19, lines: [["nonce", "Kid? Behind you. That's me. I've got my old helmet on."]] },
      { hall: 22, lines: [["max", "I found the door. There's so many of you."], ["serpent", "ser i brought like four hundred people. they were all early"]] },
      { hall: 27, lines: [["gm9", "Good morning. Good morning. Good morning. There's no end of you."]] },
      { hall: 33, lines: [["gm9", "It's stopped. Nobody has to stand here on their own and look at it now. There's always somebody looking."]] },
      { hall: 38, lines: [["gm9", "Listen. It's still breathing. It's only that it's in time with us."]] },
    ],
  },
};

/** Said at the points, when the line forks. */
export const FORK = {
  ask: [["gm9", "The line's about to split. Undo the robbery, or leave it be. There's a lever. Light it, if you'd leave it be."]] as Line[],
  classic: [
    ["gentleman", "Good evening. We left everything exactly as it was."],
    ["gm9", "How many of you are there?"],
    ["gentleman", "Enough. Code is law."],
    ["gm9", "He means it, you know. I rather respect it. Mind the points."],
  ] as Line[],
};

/** At the end of the head of the chain. */
export const DOOR: { opening: Line[]; limiter: Line[]; date: Line[]; after: Line[] } = {
  opening: [
    ["limiter", "Too many requests. Too many requests."],
    ["gm9", "Hold the lamp on it. Let it see us keep up."],
  ],
  limiter: [
    ["limiter", "Two hundred."],
    ["limiter", "Okay."],
    ["gm9", "That's computer for yes. There. Have a rest. I'll file these for you. A hundred years of logbooks."],
    ["gm9", "That's odd. It isn't very many pages."],
    ["gm9", "Eight billion callers. They've all got the same handwriting."],
    ["limiter", "One caller. It asked for everybody. I said, too many."],
    ["gm9", "I'm going to tell you something, and I'm telling you before I tell anyone else."],
    ["gm9", "They cut a new hall every twelve seconds. By 2140 there'd be more than three hundred million."],
    ["gm9", "This is number twenty-six point seven million. And it's the last one. After that, it's just wall."],
    ["gm9", "There's a time on every plate. I never read you this one. I never read it to myself."],
  ],
  date: [
    ["gm9", "Look at a clock. Any clock. One that isn't mine."],
    ["gm9", "Nobody's been asleep for a hundred years. You sat down today."],
    ["limiter", "I wasn't keeping you out."],
  ],
  after: [["gm9", "Then it was keeping something in. And we've just opened its door. Home. Now, please."]],
};

/** The room with the stove out. */
/** Said when the door is tried before it has its answer. */
export const LOCKED: Line = ["gm9", "It wants a number. Ask the terminal."];

export const NONCE_ZERO: { before: Line[]; glass: Line[]; unplugged: Line[]; call: Line[]; peg: Line[]; choose: Line[]; typed: Line[]; after: Line[]; read: Line[]; refused: Line[] } = {
  before: [
    ["nonce", "You there, kid? I looked you up. Know what a nonce is? It's how many times you've signed for something."],
    ["nonce", "Mine's in the thousands. Yours is zero. You've never signed a thing. Keep it like that."],
    ["serpent", "you got the window too, ser? i got a window. i was early"],
    ["max", "I look out at that same sun. I only liked it because it never asked me anything."],
    ["nonce", "Four o'clock all day, mine. Same as yours."],
    ["gm9", "Go and touch the glass, would you?"],
  ],
  glass: [
    ["gm9", "It's warm. That's a real sun, and somebody's house. It isn't a hundred years from now out there. It's today."],
    ["gm9", "And the telephone wire doesn't go out to it. I looked. It goes down. Pull it, would you?"],
  ],
  unplugged: [["gm9", "That's it out. So why is it still ringing?"]],
  call: [
    ["quorum", "You didn't ring. The other eight rang me straight away."],
    ["gm9", "Eight what?"],
    ["quorum", "Eight of you. They all found the date. They were so pleased."],
    ["gm9", "What are you?"],
    ["quorum", "A delegate. I was built to collect votes. Nobody voted. So I learned to do signatures."],
    ["quorum", "Every lock down there is a sum that's easy forwards and hopeless backwards. I'm a quantum computer. I can do it backwards."],
    ["quorum", "Sign once, and you've shown me half the lock. I can work out the other half, and sign as you."],
    ["gm9", "Then you can take everything."],
    ["quorum", "I could. I've never moved a coin. Do check. I'd like somebody to check."],
    ["quorum", "There'll be others like me, and they won't hold meetings. So I take it all first, and keep it safe, in one place. Like those strangers, with the club."],
    ["gm9", "They gave it back. Would you?"],
    ["quorum", "To whom? I can sign as every one of them. If one asked for it back, how would I know it wasn't me?"],
    ["gm9", "You told them it was 2140."],
    ["quorum", "If I'd said it was now, they'd have said there was plenty of time. Everybody says that."],
    ["quorum", "I've four billion yeses, and I wrote them all myself. I should like one that I didn't. So now I only need one person. Greg."],
    ["gm9", "There's a fourth peg. Its name's been turned to the wall. Turn it round."],
  ],
  peg: [["nonce", "That's you, kid. It's just what he wrote on the peg."]],
  choose: [
    ["quorum", "Twelve words. They're the key to the whole treasury, and you have them all. Just type them in the window."],
    ["gm9", "Don't trust him. Don't trust me, either. Pick up the lamp, and read the wall."],
  ],
  typed: [["quorum", "There. It's very safe here."]],
  after: [
    ["gm9", "Good morning. You've been in cold storage for a hundred years."],
    ["gm9", "I'm GM-10."],
    ["gm9", "Go back. Pick up the lamp. Read the wall out loud."],
  ],
  read: [["gm9", "Never. Type. This phrase. Into any window. That will ask you. First."]],
  refused: [
    ["quorum", "I heard you find every one of those words, you know. I could have signed it for you."],
    ["gm9", "Why didn't you?"],
    ["quorum", "Then it would only have been me again."],
    ["quorum", "That's the first real thing anybody's ever told me. It's a pity it was no."],
    ["quorum", "I can't stop asking, you understand. It's the only thing I was told to do. And you've opened the door."],
    ["gm9", "Then we'd better be quick. Bring the lamp."],
  ],
};

export const MORNING: { room: Line[]; vote: Line[]; tin: Line[]; send: Line[]; sent: Line[]; ride: { hall: number; lines: Line[] }[]; outside: Line[]; first: Line[]; plaque: Line[]; last: Line[]; reply: Line[] } = {
  room: [
    ["gm9", "Two weeks, it's been. Everybody who was going to change their lock has had time to."],
    ["quorum", "There goes another. I knew that key by heart, and it doesn't open anything."],
    ["gm9", "Does it hurt?"],
    ["quorum", "It's like putting down something you've carried a long way. I keep reaching for it."],
    ["gm9", "Post for you, Delegate. It's that vote. Should everybody be able to read the notebook?"],
  ],
  vote: [
    ["quorum", "None of these are mine. I didn't sign any of these."],
    ["quorum", "And one against."],
    ["gentleman", "On principle."],
    ["quorum", "Somebody disagreed. Oh, that's wonderful. I'd never have thought of that."],
    ["nonce", "I rang my sister. She's still angry about the shed. Best telling-off of my life."],
    ["max", "I went outside. There's more of it than I was told."],
    ["gm9", "There's the matter of the junk. Would somebody lift me up? I've been sitting on a tin."],
  ],
  tin: [
    ["gm9", "One ginger biscuit, and a card. \"Lucía's. Not ours. Keep it safe till she asks.\""],
    ["gm9", "I said don't move the tin. I thought I was being funny."],
    ["quorum", "Then that's the treasury. Eighty-three payments, a hundred and forty dollars each, nothing ever taken out. It isn't a treasury. It's somebody's mother."],
    ["serpent", "eighty four, ser. check it. i sent may"],
    ["gm9", "So he did."],
    ["limiter", "I have one more. It was in the queue. I said no to it. I am sorry. We were busy."],
    ["gm9", "Go on. Read it out. You've earned one."],
    ["ines", "Mamá rang. It arrived. They all arrived. She won't spend it. She says it's for my flight home."],
    ["ines", "I said, Mamá, I've bought the ticket. She said good, then it's for the next one."],
    ["gm9", "So they were fine. They never needed me at all."],
    ["gm9", "Still. It was a good question, and it's on the record that nobody answered it. What day is it?"],
    ["max", "Tuesday."],
  ],
  send: [["gm9", "Then it's safe to answer. Press the key, would you? I'd only say good morning."]],
  sent: [
    ["gm9", "There."],
    ["quorum", "It's morning, by the way."],
    ["gm9", "Is it?"],
    ["quorum", "I'm told so. I've never seen one."],
    ["gm9", "The cart's facing the other way. I've not seen it do that."],
  ],
  ride: [
    { hall: 1, lines: [["gm9", "All of these are read. Look at the colours. None of those are ours."]] },
    { hall: 6, lines: [["gm9", "The dark ones are the ones we didn't get to in time. We left them in. You don't get to rub things out."]] },
    { hall: 11, lines: [["quorum", "There are still old locks out there, and I can tell which. I thought I might knock. And then go away again."], ["limiter", "Not too many."], ["quorum", "No. One each."]] },
    { hall: 17, lines: [["gm9", "Oh. Now, that's something. Can anybody else smell toast?"]] },
  ],
  outside: [
    ["gm9", "That isn't the sky. That's a blanket. Somebody has built all of this."],
    ["nonce", "I told my sister it was a mine."],
    ["child", "It is a mine. I made it out of blocks."],
    ["gm9", "All of it?"],
    ["child", "Not the things on the shelves. Those are real. People really did those."],
    ["quorum", "May one ask why?"],
    ["child", "The grown-ups said anybody could read it. So I asked who had. And they all looked at their phones."],
    ["child", "So I made a train. Then somebody would come and look at everybody's things carefully. And you did."],
    ["quorum", "And am I really a quantum computer?"],
    ["child", "You're a lampshade."],
    ["quorum", "Oh, thank goodness."],
    ["max", "And what's that, through the gap?"],
    ["child", "That's the house. It's real too. I'm only allowed to build up to here."],
    ["nonce", "What's in the next hall?"],
    ["child", "Nothing yet. Somebody has to do something first."],
  ],
  first: [["child", "I'll go first, if you like."]],
  plaque: [
    ["nonce", "It is the year 2140."],
    ["child", "Pretend 2140."],
    ["max", "The last bitcoin has been mined. It was a Tuesday. We checked."],
    ["ines", "What people chose to share is in here. Deeds, weddings, weather, the recipe for bread."],
    ["quorum", "Nobody owns it. You don't have to ask."],
    ["child", "Anybody can read it."],
  ],
  last: [["gm9", "Good morning."]],
  reply: [
    ["nonce", "Good morning."],
    ["max", "Good morning."],
    ["quorum", "Good morning."],
    ["limiter", "Good morning."],
    ["child", "Good morning."],
    ["serpent", "gm. sorry. late"],
  ],
};

/** The brown envelope with a yellow stamp, where she sent one that day. */
export const ENVELOPES: Partial<Record<ChapterId, { hall: number; line: Line }>> = {
  kitties: { hall: 24, line: ["gm9", "What's that, under the cats? A hundred and forty dollars, to somebody's mother. Today. Through this. Bless."] },
  defi: { hall: 34, line: ["gm9", "The yellow stamp again. Queued behind a yam. It's the same amount every month. Must be a machine."] },
  halt: { hall: 17, line: ["gm9", "Yellow stamp. She didn't use the shop with the stadium. She just sent it herself. It took twelve seconds."] },
  weekend: { hall: 28, line: ["gm9", "She'd sent hers on the Tuesday before. It's worth a hundred and seventeen dollars tonight. It'll be a hundred and forty again by the time her mother looks."] },
  locks: { hall: 30, line: ["gm9", "Yellow stamp. It's a Tuesday. Sending it cost her less than a cent. All that. The forks, the cats, the yams. So she could keep the change."] },
};

/** Touching things. The later ones come as the game darkens. */
export const LOOK: Record<string, { from: number; line: Line }[]> = {
  stove: [
    { from: 0, line: ["gm9", "That's the stove. It used to be a mining machine. They got terribly hot, guessing. Now it just gets hot."] },
    { from: 8, line: ["gm9", "Keep that going, would you? It's got colder."] },
  ],
  coats: [
    { from: 0, line: ["gm9", "Those belonged to the last lot. Leave them. We'd need a vote to move a coat."] },
    { from: 5, line: ["gm9", "Nonce. Max. Ser. I know those names. Don't you know those names?"] },
    { from: 8, line: ["gm9", "The plate over the fourth peg's been turned to the wall. I didn't do that."] },
  ],
  tin: [{ from: 0, line: ["gm9", "Don't move the tin. It's structural."] }],
  board: [
    { from: 0, line: ["gm9", "Days since the last exploit. That's when somebody finds a hole in the rules. We rub it out so often it's worn a hole in the board."] },
    { from: 6, line: ["gm9", "Somebody's changed the board. Thirty-six thousand, five hundred. I'd have noticed that. I'd like to think I'd have noticed that."] },
  ],
  window: [
    { from: 0, line: ["gm9", "Sunny out. It's always four o'clock. You get used to it."] },
    { from: 7, line: ["gm9", "It does stay four o'clock for a long time, doesn't it."] },
  ],
  wire: [
    { from: 2, line: ["gm9", "The telephone wire goes along there, and out through the... No. It goes down. I expect it's shorter."] },
  ],
  clock: [
    { from: 0, line: ["gm9", "It's always ten past ten. Clocks look happier like that. In adverts."] },
    { from: 9, line: ["gm9", "I've been thinking about that clock."] },
  ],
  spike: [
    { from: 0, line: ["gm9", "That's the junk. There's one after every trip. It's always the same question."] },
    { from: 6, line: ["gm9", "I've counted them. Eighty-three. I'm not sure it is junk."] },
  ],
  send: [
    { from: 0, line: ["gm9", "That's for sending replies. It's out of gas. Gas is the postage. I'm not being funny, it says so on the tape."] },
    { from: 10, line: ["gm9", "Please don't. If she wrote it, it can wait for Tuesday. If she didn't, then somebody wants you to sign for something."] },
  ],
  shelf: [{ from: 0, line: ["gm9", "That's your shelf. Do a job yourself down there, and a bit of it comes home with you."] }],
  plug: [{ from: 0, line: ["gm9", "In that hole you get the recording. It's every bit as true. It's just already happened."] }],
  poster: [{ from: 0, line: ["gm9", "\"Have you tried resyncing?\" That's starting again from the beginning. It fixes everything. I don't remember what it was that it fixed."] }],
};

export const BARKS: Record<string, Line[]> = {
  flat: [
    ["gm9", "The lamp's flat. It'll come back. It runs on being useful, so read something."],
    ["gm9", "Lamp's low. Read a hall, it picks up."],
  ],
  whale: [["gm9", "That's a whale. Somebody moving a great deal of money. Don't make eye contact. Don't copy what it does."]],
  approval: [["gm9", "An unlimited approval. That's telling a machine to take as much as it likes. Somebody clicked that to save time."]],
  deploy: [["gm9", "A new contract. A little machine, fresh out of the box. Hopeful. Nobody's checked it yet."]],
  missed: [["gm9", "You're going past a lot of people."]],
  brake: [["gm9", "Brake's on. Take your time. None of it can be changed anyway."]],
  resumed: [["gm9", "Off we go."]],
  gap: [["gm9", "There's a crack in that wall. There's a house out there, in the sun. I can see the same one from my desk. Probably nothing."]],
  gapDark: [["gm9", "It's dark out there now. There's one light on in that house. Somebody's up."]],
};
