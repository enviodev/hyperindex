/** Everything written on the first screen: a silly old computer that runs Envio OS. */
export const DESKTOP = {
  title: ["Probably", "Nothing"],
  start: "START",
  about: "A toy train through real history.",
  promise: "No coins, no sign-in.",
  maker: "Made by Envio, who read blockchains for a living.",
  system: "Envio OS",
  motto: "It reads, so you don't have to.",
  clock: "Nearly tea",
  close: "Put it away",
  /** While a day is being looked up, which isn't on the tape. */
  elsewhere: "Come in. There's always",
  lineIsDown: "The line went quiet. Trying it again.",
  failed: "The line went quiet. Nothing is lost. Press the button again.",
  /** On the last flat picture, and so on the glass while the view goes back. */
  stepBack: ["That's everything.", "Now step back a bit."],
  back: "Welcome back.",
  untouched: "It's all where you left it.",
} as const;

/** What has to happen after the press, in order. Each has a block, and it is let go when that has happened and not before. */
export const STEPS = ["code", "typefaces", "room", "paint", "frames"] as const;
export type Step = (typeof STEPS)[number];
export const STEP_WORDS: Record<Step, string> = {
  code: "Fetching the railway.",
  typefaces: "Teaching it to write.",
  room: "Carrying in the furniture.",
  paint: "Painting it. Don't touch the walls.",
  frames: "Opening the curtains.",
};
export const countOf = (step: Step): string => `Block ${STEPS.indexOf(step) + 1} of ${STEPS.length}.`;
/** In place of that count, after so many seconds. */
export const SLOW: readonly (readonly [seconds: number, words: string])[] = [
  [10, "Taking its time. Still coming."],
  [22, "Have a biscuit while it works."],
  [40, "You could make tea. A small one."],
];

/** Who has been sent here by a link. Each has a thing of its own beside the button. */
export type Entrance = "card" | "day" | "today" | "ride";
export const ENTRANCES: Record<Entrance, { about: string; start?: string; promise?: string }> = {
  card: { about: "Come in. Don't touch anything." },
  /** The day goes after it. */
  day: { about: "It's still going on:" },
  today: { about: "Today's box. The same for everybody.", start: "OPEN!", promise: "One question. Three goes." },
  ride: { about: "One ride. A short one. Mind your head." },
};

export type PaperId = "explorer" | "cold" | "press" | "socks" | "solitaire" | "system";
/** What lies about on the desktop. `again` is a button that brings the next line, and stays on the last. */
export const PAPERS: Record<PaperId, { name: string; says: readonly [string, ...string[]]; again?: string }> = {
  explorer: { name: "Block explorer", says: ["It's a block. You've explored it."] },
  cold: { name: "Cold storage", says: ["Contents: two ice lollies and you. Best before 2140."] },
  press: { name: "Do not press", says: ["It said not to.", "Nothing happened. That was lucky.", "Lucky again. Signs are worth reading."], again: "Press it again" },
  socks: { name: "Sock drawer", says: ["One sock. The other one is on another chain."] },
  solitaire: { name: "Solitaire", says: ["You've won.", "You've won again.", "You're very good at this."], again: "Another game" },
  system: { name: "Envio OS 2140", says: ["Last used: 100 years ago, by somebody sticky. Free space: under the bed.", "No. It's a blockchain. It doesn't do that."], again: "Shut down" },
};

const many = (count: number, one: string): string[] => (count > 0 ? [`${count} ${one}${count === 1 ? "" : "s"}`] : []);
/** Under the title, for somebody who has been here. Boxes are only counted: a day missed is nobody's business. */
export function welcomeBack({ rides, cards, boxes }: { rides: number; cards: number; boxes: number }): string {
  const found = [...many(rides, "ride"), ...many(cards, "card"), ...(boxes === 1 ? ["1 box"] : boxes > 1 ? [`${boxes} boxes`] : [])];
  return `${DESKTOP.back} ${found.length > 0 ? `${found.join(", ")}.` : DESKTOP.untouched}`;
}
