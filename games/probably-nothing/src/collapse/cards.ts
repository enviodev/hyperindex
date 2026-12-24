/** The endings. A card is all that is left of one. */
export type CardId = "tin" | "rubber" | "cats" | "yams" | "twins" | "doorman" | "robot" | "words" | "snooze" | "stayed-up";

export interface Card {
  id: CardId;
  /** Written in pencil under its empty clip. */
  year: string;
  /** The part that has to be readable in a small picture. */
  joke: string;
  rest: string;
  /** What really happened, for somebody who wants to look it up. */
  really: string;
  /** What is drawn on it, also for somebody who cannot see it. */
  drawing: string;
  /** Not the one where it stays up. */
  isPretend: boolean;
}

/** In the order of their clips. A link holds a card's place in this list, so once links are out there nothing moves. */
export const CARDS: readonly Card[] = [
  { id: "tin", year: "2017", joke: "It was only a biscuit tin.", rest: "Everything was standing on it.", really: "In November 2017 one small shared program was switched off, by somebody who said it was an accident. Many wallets were leaning on it.", drawing: "A house, a train and some cats, all standing on one tiny biscuit tin. The tin's label says: owner, nobody.", isPretend: true },
  { id: "rubber", year: "2016", joke: "First I rubbed out a robbery.", rest: "Then a haircut. Then Tuesd", really: "On 20 July 2016 Ethereum undid one robbery. Not everybody agreed. Both railways still run.", drawing: "Half a duck, and a hole rubbed through the paper.", isPretend: true },
  { id: "cats", year: "2017", joke: "Now all the cats fit.", rest: "Nobody can lift it. The cats are fine.", really: "In December 2017 cartoon cats filled the boxes. Miners made the boxes bigger.", drawing: "A tiny person under a huge box of cats.", isPretend: true },
  { id: "yams", year: "2010", joke: "Everybody got a million yams.", rest: "A sandwich is a million and one.", really: "In August 2010 a mistake made 184 billion bitcoins. By the next day it was put right.", drawing: "A sandwich, guarded, on top of a hill of yams. The price tag ends in point 09551616.", isPretend: true },
  { id: "twins", year: "2025", joke: "They all checked each others homework.", rest: "It was the same homework.", really: "In December 2025 a mistake in one program made a quarter of Ethereum's checkers miss their turn. The others ran different programs, so the line kept going.", drawing: "Nine hamsters who look the same, all saying FISH. One small odd hamster holds up a 4.", isPretend: true },
  { id: "doorman", year: "2022", joke: "Everybody is welcome.", rest: "Exept people on the list. The list is everybody.", really: "In 2022 many of the people who fill Ethereum's boxes left some payments out. Most still got on, a bit later.", drawing: "A very long queue with a cat, a duck, a lamp, the moon and Mum. The doorman has NOT TODAY stamped on his own forehead.", isPretend: true },
  { id: "robot", year: "2026", joke: "I said give the key to no one.", rest: "Then somebody called No One asked.", really: "In May 2026 somebody hid an order in a puzzle. One robot solved it, another robot obeyed, and the money left.", drawing: "A tin robot with a huge thumb up and all its teeth showing. Round it, only dotted lines: bed was here, table was here, cat was here, Mum was here. One nail, and: key was here. Somebody with a sack is just leaving.", isPretend: true },
  { id: "words", year: "-", joke: "It said please.", rest: "It has all our things now.", really: "Nobody honest ever needs your secret words.", drawing: "A smiling window holding everybody's things.", isPretend: true },
  { id: "snooze", year: "-", joke: "We had ages to change the locks.", rest: "We are still choosing the colour.", really: "The locks still hold. Better ones are being chosen now, because changing everybody's takes years.", drawing: "An alarm clock in a nightcap, asleep in bed, says: 5 more minutes. Behind it three doors stand wide open with their locks on the ground, and three burglars in striped jumpers tiptoe off with a duck and a house.", isPretend: true },
  { id: "stayed-up", year: "", joke: "It stayed up.", rest: "We checked. Nobody's in charge. The duck's asleep.", really: "Everything on the shelves happened. You can look it up.", drawing: "An enormous duck, asleep on its back with its feet in the air. Behind it a wonky railway full of waving people is held up by nothing at all. Beside it a big tick, and: checked.", isPretend: false },
];
