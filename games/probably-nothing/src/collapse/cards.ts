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
  // "a user suicided the library-turned-into-wallet, wiping out the library code" https://techcrunch.com/2017/11/07/a-major-vulnerability-has-frozen-hundreds-of-millions-of-dollars-of-ethereum/ (read 30 December 2026)
  { id: "tin", year: "2017", really: "In November 2017 one small shared program was switched off, by somebody who said it was an accident. Many wallets were leaning on it.", isPretend: true },
  // "Some miners refused to fork because the DAO incident wasn't a defect in the protocol." https://ethereum.org/history/ (read 30 December 2026)
  { id: "rubber", year: "2016", really: "On 20 July 2016 Ethereum undid one robbery. Not everybody agreed. Both notebooks still go on.", isPretend: true },
  // "Ethereum miners increased the gas limit in response to CryptoKitties" https://en.wikipedia.org/wiki/CryptoKitties (read 30 December 2026)
  { id: "cats", year: "2017", really: "In December 2017 cartoon cats helped to fill the boxes. Miners made the boxes bigger.", isPretend: true },
  // "184,467,440,737.09551616 bitcoins for three different addresses" https://en.bitcoin.it/wiki/CVE-2010-5139 (read 30 December 2026)
  { id: "yams", year: "2010", really: "In August 2010 a mistake made 184 billion bitcoins. By the next day it was put right.", isPretend: true },
  // "Network participation was as low as 75% during the incident." https://prysm.offchainlabs.com/docs/resources/mainnet-postmortems/ (read 30 December 2026)
  { id: "twins", year: "2025", really: "In December 2025 a mistake in one program made a quarter of Ethereum's checkers miss their turn. The others ran different programs, so it kept going.", isPretend: true },
  // "As of November 2022, around 80% of all blocks on the Ethereum network had become OFAC-compliant." https://www.theblock.co/post/230179/ethereums-ofac-compliant-blocks-fall-to-27-marking-a-drop-in-protocol-level-censorship (read 30 December 2026)
  { id: "doorman", year: "2022", really: "In 2022 many of the people who fill Ethereum's boxes left some payments out. Most still got on, a bit later.", isPretend: true },
  // "An X user reportedly induced Grok and Bankrbot to transfer 3 billion DRB tokens" https://incidentdatabase.ai/cite/1556/ (read 30 December 2026)
  { id: "robot", year: "2026", really: "In May 2026 somebody hid an order in a puzzle. One robot solved it, another robot obeyed, and the money left.", isPretend: true },
  // "You will never need to send your ETH to anyone, or share your recovery phrase, to stay safe." https://ethereum.org/security/ (read 30 December 2026)
  { id: "words", year: "-", really: "Nobody honest ever needs your secret words.", isPretend: true },
  // "Ethereum developers and wallet teams are building ways for accounts to use post-quantum signatures." https://pq.ethereum.org/faq/ (read 30 December 2026)
  { id: "snooze", year: "-", really: "The locks still hold. Better ones are being chosen now, because changing everybody's takes years.", isPretend: true },
  { id: "stayed-up", year: "", really: "The years on the signs are real, and so is what went wrong in them. You can look it up.", isPretend: false },
];
