/** The endings. A card is all that is left of one. What is written and drawn on it is in `src/cards/words.ts`. */
export type CardId = "tin" | "rubber" | "cats" | "yams" | "twins" | "doorman" | "robot" | "words" | "snooze" | "stayed-up";

export interface Card {
  id: CardId;
  /** Written in pencil under its empty clip. */
  year: string;
  /** What really happened, for somebody who wants to look it up. */
  really: string;
  /** Not the one where it stays up. */
  isPretend: boolean;
}

/** In the order of their clips. A link holds a card's place in this list, so once links are out there nothing moves. */
export const CARDS: readonly Card[] = [
  { id: "tin", year: "2017", really: "In November 2017 one small shared program was switched off, by somebody who said it was an accident. Many wallets were leaning on it.", isPretend: true },
  { id: "rubber", year: "2016", really: "On 20 July 2016 Ethereum undid one robbery. Not everybody agreed. Both notebooks still go on.", isPretend: true },
  { id: "cats", year: "2017", really: "In December 2017 cartoon cats helped to fill the boxes. Miners made the boxes bigger.", isPretend: true },
  { id: "yams", year: "2010", really: "In August 2010 a mistake made 184 billion bitcoins. By the next day it was put right.", isPretend: true },
  { id: "twins", year: "2025", really: "In December 2025 a mistake in one program made a quarter of Ethereum's checkers miss their turn. The others ran different programs, so it kept going.", isPretend: true },
  { id: "doorman", year: "2022", really: "In 2022 many of the people who fill Ethereum's boxes left some payments out. Most still got on, a bit later.", isPretend: true },
  { id: "robot", year: "2026", really: "In May 2026 somebody hid an order in a puzzle. One robot solved it, another robot obeyed, and the money left.", isPretend: true },
  { id: "words", year: "-", really: "Nobody honest ever needs your secret words.", isPretend: true },
  { id: "snooze", year: "-", really: "The locks still hold. Better ones are being chosen now, because changing everybody's takes years.", isPretend: true },
  { id: "stayed-up", year: "", really: "Everything on the shelves happened. You can look it up.", isPretend: false },
];
