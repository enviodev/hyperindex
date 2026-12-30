/** Everything written on Envio OS: the first screen, and the settings. No jokes: those live in the room and on the line. */
export const DESKTOP = {
  title: ["Probably", "Nothing"],
  start: "START",
  /** For somebody who has been here. */
  goOn: "GO ON",
  fromTheStart: "From the start",
  about: "A toy train that goes back in time.",
  promise: "Free. No\u00a0coins, no\u00a0wallet, no\u00a0sign-in, ever.",
  maker: "Made by Envio",
  system: "Envio OS",
  settings: "Settings",
  /** The computer is still off, and this is its button. */
  turnOn: "Turn it on",
  turnOff: "Turn it off",
  pressToTurnOn: "Press to turn it on",
  /** Stuck beside that button. */
  sticker: "WORKS BETTER WHEN ON",
  soundIsOn: "Sound: on",
  soundIsOff: "Sound: off",
  /** While a day is being looked up, which isn't on the tape. */
  elsewhere: "Come in. You could also ride",
  lineIsDown: "It stopped for a moment. Trying again.",
  failed: "It stopped. Nothing is lost. Press the button again.",
  /** On the last flat picture, and so on the glass while the view goes back. */
  ready: "Ready.",
  back: "Welcome back.",
  untouched: "It's all where you left it.",
} as const;

/** What has to happen after the press, in order. Each has a block, and it is let go when that has happened and not before. */
export const STEPS = ["code", "typefaces", "room", "paint", "frames"] as const;
export type Step = (typeof STEPS)[number];
export const STEP_WORDS: Record<Step, string> = {
  code: "Fetching the train.",
  typefaces: "Fetching the letters.",
  room: "Carrying in the furniture.",
  paint: "Painting the walls.",
  frames: "Opening the curtains.",
};
export const countOf = (step: Step): string => `${STEPS.indexOf(step) + 1} of ${STEPS.length}.`;
/** In place of that count, after so many seconds. */
export const SLOW: readonly (readonly [seconds: number, words: string])[] = [
  [10, "Taking its time. Still coming."],
  [22, "It's still loading. Nothing is wrong."],
  [40, "This can take a minute."],
];

/** Who has been sent here by a link. Each has a thing of its own beside the button. */
export type Entrance = "card" | "day" | "today" | "ride" | "envelope";
export const ENTRANCES: Record<Entrance, { about: string; start?: string; promise?: string }> = {
  card: { about: "Come in. Your friend's blanket fort fell down." },
  /** The day goes after it. */
  day: { about: "A real day:" },
  today: { about: "Today's box.", start: "OPEN!", promise: "One question. Three goes." },
  ride: { about: "One short ride." },
  envelope: { about: "An envelope for Lucía.", promise: "Three short rides. You choose." },
};

export const SETTINGS = {
  music: "Music",
  effects: "Sounds",
  voices: "Voices",
  quality: "Picture",
  isStill: "Less movement",
  hasSoftBackground: "Blur far things",
  cueCard: "Subtitles",
  off: "off",
  qualities: { auto: "Auto", low: "Simple", medium: "Good", high: "Best" },
  yes: "Yes",
  no: "No",
  back: "Back",
  forget: "Forget everything",
  /** To the three chapters at an address of their own. */
  envelope: "The envelope",
  /** While the train stands. */
  pause: "Pause",
  goOn: "Go on",
  toTheRoom: "Back to the room",
} as const;
/** Asked before anything is lost. */
export interface Question {
  title: string;
  says: readonly string[];
  yes: string;
  no: string;
}
export const START_AGAIN: Question = { title: "From the start?", says: ["All the rides begin again.", "You keep your cards."], yes: "Yes, from the start", no: "No, go back" };
export const FORGET: Question = { title: "Forget everything?", says: ["Your rides, cards, toys and settings go.", "Nobody can bring them back."], yes: "Yes, forget it all", no: "No, keep it" };

const many = (count: number, one: string): string[] => (count > 0 ? [`${count} ${one}${count === 1 ? "" : "s"}`] : []);
/** Under the title, for somebody who has been here. Boxes are only counted: a day missed is nobody's business. */
export function welcomeBack({ rides, cards, boxes }: { rides: number; cards: number; boxes: number }): string {
  const found = [...many(rides, "ride"), ...many(cards, "card"), ...(boxes === 1 ? ["1 box"] : boxes > 1 ? [`${boxes} boxes`] : [])];
  return `${DESKTOP.back} ${found.length > 0 ? `${found.join(", ")}.` : DESKTOP.untouched}`;
}
