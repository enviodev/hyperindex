/** The endings. A card is all that is left of one. */
export type CardId = "tin" | "rubber" | "cats" | "yams" | "snooze" | "words" | "stayed-up";

export interface Card {
  id: CardId;
  /** Written in pencil under its empty clip. */
  year: string;
  /** The part that has to be readable in a small picture. */
  joke: string;
  rest: string;
  /** What really happened, for somebody who wants to look it up. */
  really: string;
  /** Not the one where it stays up. */
  isPretend: boolean;
}

/** In the order of their clips. A link holds a card's place in this list, so new ones go at the end. */
export const CARDS: readonly Card[] = [
  { id: "tin", year: "2017", joke: "It was only a biscuit tin.", rest: "Everything was standing on it.", really: "In November 2017 somebody switched off one small shared machine by accident. Many wallets were leaning on it.", isPretend: true },
  { id: "rubber", year: "2016", joke: "First I rubbed out a robbery.", rest: "Then a haircut. Then Tuesd", really: "On 20 July 2016 Ethereum undid one robbery. Not everybody agreed. Both railways still run.", isPretend: true },
  { id: "cats", year: "2017", joke: "Now all the cats fit.", rest: "Nobody can lift it. The cats are fine.", really: "In December 2017 cartoon cats filled the boxes. Miners made the boxes bigger.", isPretend: true },
  { id: "yams", year: "2010", joke: "Everybody got a million yams.", rest: "A sandwich is a million and one.", really: "In August 2010 a mistake made 184 billion bitcoins. By the next day it was put right.", isPretend: true },
  { id: "snooze", year: "2022", joke: "We said five more minutes.", rest: "The hamsters say hello.", really: "Ethereum's old engine had a timer to slow it down. It was put off six times. In 2022 they got up.", isPretend: true },
  { id: "words", year: "-", joke: "It said please.", rest: "It has all our things now.", really: "Nobody honest ever needs your secret words.", isPretend: true },
  { id: "stayed-up", year: "", joke: "It stayed up.", rest: "We checked. Nobody's in charge. The duck's asleep.", really: "Everything on the shelves happened. You can look it up.", isPretend: false },
];
