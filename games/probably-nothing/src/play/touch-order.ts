import { hasMoved, hasStayed } from "../engine/finger.ts";
import type { Swipe } from "./flick.ts";

/** Everything that a finger on the glass can turn out to be. */
export type Meaning =
  /** Something hangs on it, or is pulled by it. */
  | "carries"
  /** It has let go of a button, however long it was on it. */
  | "presses"
  | "flicks"
  /** The head goes along with it. */
  | "turns"
  /** The light and the zoom do. */
  | "looks"
  | "taps";
/** A finger from when it came down until now. */
export interface Stroke {
  isInHand: boolean;
  /** It came down on a button that is there to be pressed, and not to be looked at. */
  isOnButton: boolean;
  /** Whether it throws what it came down on. "no" as well for whatever can't be thrown. */
  flick: Swipe | "open" | "no";
  /** From where it came down. */
  pixels: number;
  seconds: number;
  isDown: boolean;
}
/** Who comes first. A tap is only one once the finger has let go, so everything else has been decided by then. */
const ORDER: readonly (readonly [Meaning, (stroke: Stroke) => boolean])[] = [
  ["carries", ({ isInHand }) => isInHand],
  ["presses", ({ isOnButton, isDown, pixels }) => isOnButton && !isDown && !hasMoved(pixels)],
  ["flicks", ({ flick }) => typeof flick === "object"],
  ["turns", ({ flick, isDown, pixels }) => (flick === "no" || !isDown) && hasMoved(pixels)],
  ["looks", ({ flick, isOnButton, seconds }) => flick === "no" && !isOnButton && hasStayed(seconds)],
  ["taps", ({ isDown }) => !isDown],
];
/** Null as long as nobody can know. */
export const meaningOf = (stroke: Stroke): Meaning | null => ORDER.find(([, isIt]) => isIt(stroke))?.[0] ?? null;

/** How somebody gets a thing to do what it does, with each of the ways there are to play, and what it is called for whoever has the screen read to them. */
interface Ways {
  mouse: string;
  touch: string;
  key: string;
  nameForReader: string;
}
const KEY = "The arrow keys move the light. E, Enter or the left Shift key";
const pressed = (nameForReader: string): Ways => ({ mouse: "Click it.", touch: "Tap it.", key: `${KEY} presses it.`, nameForReader });
const pulled = (nameForReader: string): Ways => ({ mouse: "Click it, or drag it along.", touch: "Tap it, or drag it along.", key: `${KEY} pulls it.`, nameForReader });
const carried = (nameForReader: string): Ways => ({ mouse: "Click it, or carry it there.", touch: "Tap it, or carry it there.", key: `${KEY} sends it there.`, nameForReader });
const thrown = (nameForReader: string): Ways => ({ mouse: "Carry it and let go, or click it.", touch: "Flick it, or tap it.", key: `${KEY} throws it, and once more to GM-9.`, nameForReader });

/** By the id of a grip, or by the part of it that comes before a number or a name. Whoever adds a thing gives it a line here: test/model/touch-order.late.ts finds what has none. */
const WAYS = {
  // To throw.
  "loose-elephant": thrown("a wooden elephant"), "loose-ball": thrown("a painted ball"), "loose-block": thrown("a building block"), "loose-baseball": thrown("a baseball"), "loose-rings": thrown("a tower of rings"),
  // Beside the line.
  shelf: { ...carried("something on a shelf"), mouse: "Click it, or pull at it.", touch: "Tap it.", key: `${KEY} makes it hop.` },
  duck: pressed("a duck"), little: pressed("something small"), lying: pressed("a forgotten toy"), shop: pressed("a shop window"), "coin-maker": pressed("a machine that makes coins"),
  // On the wagon.
  whistle: pulled("the whistle"), gm9: pressed("GM-9"), television: pressed("the television"), "yam-pot": pressed("the pot of soup"),
  // The jobs.
  square: carried("a square block"), triangle: carried("a triangular block"), round: carried("a round block"), ball: carried("a marble"), given: carried("a button"),
  yam: pressed("a yam"), lemon: pressed("a lemon"), hammer: pressed("the hammer"), bench: pressed("the bench"), stamp: carried("the stamp"), coin: carried("a coin"), battery: carried("a battery"),
  string: pulled("the string"), shutter: pressed("the shutter"), letter: pulled("a wooden letter"), crank: pulled("the crank"), lid: pressed("the lid"), latch: pressed("a latch"), first: carried("a picture"),
  "ines-envelope": pressed("the envelope from Ines"), "the-envelope": carried("the envelope"), ask: pressed("a question"), envelope: pressed("something the money can do"),
  // Better left alone.
  bigger: pulled("a lever that says bigger"), "free-yams": pressed("a button for free yams"), "five-more-minutes": pressed("an alarm clock"), "same-hamster": carried("a hamster"), "not-today": pulled("a stamp that says not today"), "own-key": carried("your key"),
  // The room.
  terminal: pressed("the terminal"), tin: pressed("GM-9"), biscuits: pulled("the biscuit tin"), lamp: pressed("the torch"), clock: pressed("the clock"), plug: pressed("the plug"), window: pressed("the window"), phone: pressed("the telephone"),
  wire: pressed("the wire"), "wire-plug": pulled("the plug of the wire"), door: pressed("the door"), coats: pressed("the coats"), stove: pressed("the stove"), poster: pressed("the poster"), board: pressed("the board"), book: pressed("the notebook"),
  rubber: carried("the rubber"), "phone-book": pressed("the telephone book"), days: pressed("the blanket of days"), today: pressed("the box of today"), "todays-machine": pressed("the machine of today"), "today-tag": pressed("a paper tag"),
  drawer: pressed("a drawer"), button: pressed("a button"), fridge: pressed("the fridge"), calendar: pressed("the calendar"), "toy-chest": pressed("the toy chest"), mirror: pressed("a mirror"), card: pressed("a card"), note: pressed("a note"),
  keepsake: carried("a keepsake"), toy: pressed("the wooden machine"), "toy-contract": carried("a wooden piece"), "toy-event": carried("a wooden piece"), "toy-measure": carried("a wooden piece"), "toy-door": pressed("the door of the wooden machine"), "toy-take-home": pressed("a note to take home"), blanket: pulled("the blanket"), tear: pulled("the end of the list"), next: pulled("the list"),
  "way-through": pressed("a wagon"), day: pressed("a day"), postcard: pressed("the postcard"),
} as const satisfies Record<string, Ways>;

/** Null for whatever nobody has given a line. */
export function waysOf(id: string): Ways | null {
  const parts = id.split("-");
  for (let length = parts.length; length > 0; length--) {
    const known = parts.slice(0, length).join("-");
    if (known in WAYS) return WAYS[known as keyof typeof WAYS];
  }
  return null;
}
