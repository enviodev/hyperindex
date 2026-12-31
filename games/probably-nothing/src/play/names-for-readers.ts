import type { Input } from "../engine/input.ts";
import type { Grip } from "./hands.ts";

/** What a thing is called, by the id of its grip or by the part of that before a number or a name. Whoever adds a thing gives it a line here: test/model/things-have-names.late.ts finds what has none. */
const NAMES: Readonly<Record<string, string>> = {
  // To throw.
  "loose-elephant": "a wooden elephant", "loose-ball": "a painted ball", "loose-block": "a building block", "loose-baseball": "a baseball", "loose-rings": "a tower of rings",
  // Beside the line.
  shelf: "something on a shelf",
  duck: "a duck", little: "something small", lying: "a forgotten toy", shop: "a shop window", "coin-maker": "a machine that makes coins",
  // On the wagon.
  whistle: "the whistle", gm9: "GM-9", television: "the television", "yam-pot": "the pot of soup",
  // The jobs.
  square: "a square block", triangle: "a triangular block", round: "a round block", ball: "a marble", given: "a button",
  yam: "a yam", lemon: "a lemon", hammer: "the hammer", bench: "the bench", stamp: "the stamp", coin: "a coin", battery: "a battery",
  string: "the string", shutter: "the shutter", letter: "a wooden letter", crank: "the crank", lid: "the lid", latch: "a latch", first: "a thing of yours", "row-box": "a box", "verdict-nothing": "the label it was nothing", "verdict-something": "the label it was something",
  "ines-envelope": "the envelope from Ines", "the-envelope": "the envelope", ask: "a question", envelope: "something the money can do",
  "helpline-plug": "the red plug", "helpline-jar": "the lamp over the jar", "helpline-ticket": "the lamp over the ticket", "helpline-envelope": "the lamp over the envelope",
  // Better left alone.
  bigger: "a lever that says bigger", "free-yams": "a button for free yams", "five-more-minutes": "an alarm clock", "same-hamster": "a hamster", "not-today": "a stamp that says not today", "own-key": "your key",
  // The room.
  terminal: "the terminal", tin: "GM-9", biscuits: "the biscuit tin", lamp: "the torch", clock: "the clock", plug: "the plug", window: "the window", phone: "the telephone",
  wire: "the wire", "wire-plug": "the plug of the wire", door: "the door", coats: "the coats", stove: "the stove", poster: "the poster", board: "the board", book: "the notebook",
  rubber: "the rubber", "phone-book": "the telephone book", days: "the blanket of days", today: "the box of today", "todays-machine": "the machine of today", "today-tag": "a paper tag",
  pig: "the piggy bank", "paper-duck": "a paper duck",
  drawer: "a drawer", button: "a button", fridge: "the fridge", calendar: "the calendar", "toy-chest": "the toy chest", mirror: "a mirror", card: "a card", note: "a note",
  keepsake: "a keepsake", toy: "the wooden machine", "toy-contract": "a wooden piece", "toy-event": "a wooden piece", "toy-measure": "a wooden piece", "toy-door": "the door of the wooden machine", "toy-take-home": "a note to take home", blanket: "the blanket", tear: "the end of the list", next: "the list",
  "way-through": "a wagon", day: "a day", postcard: "the postcard",
};

/** Null for whatever nobody has given a name. */
export function nameOf(id: string): string | null {
  const parts = id.split("-");
  for (let length = parts.length; length > 0; length--) {
    const name = NAMES[parts.slice(0, length).join("-")];
    if (name) return name;
  }
  return null;
}
/** What the key does with it that is a press wherever nothing is being typed. */
function keyDoes(grip: Grip): string {
  if (grip.verb !== "carry") return grip.verb === "press" ? "E presses it." : "E pulls it.";
  return grip.onFlick ? "E throws it, and once more to GM-9." : grip.elastic ? "E makes it hop." : "E puts it where it goes.";
}

/** Says what the light is on to whoever moves it with the keys and has the screen read to them. A mouse would only have it chatter. */
export class NamesForReaders {
  private readonly input: Pick<Input, "keys" | "finger">;
  private readonly was = { x: 0, y: 0 };
  private isByKeys = false;
  private on: string | null = null;
  private readonly entry = document.createElement("p");

  constructor(input: Pick<Input, "keys" | "finger">) {
    this.input = input;
  }
  /** Once in a picture, with what a press would get now. */
  update(hovered: Grip | null): void {
    const { finger: { x, y }, keys } = this.input;
    if (x !== this.was.x || y !== this.was.y) this.isByKeys = keys.size > 0;
    Object.assign(this.was, { x, y });
    const name = hovered && this.isByKeys ? nameOf(hovered.id) : null;
    const on = name && hovered ? hovered.id : null;
    if (on === this.on) return;
    this.on = on;
    this.entry.remove();
    if (!name || !hovered) return;
    this.entry.textContent = `${name[0]!.toUpperCase()}${name.slice(1)}. ${keyDoes(hovered)}`;
    document.querySelector("#spoken")!.append(this.entry);
  }
  dispose(): void {
    this.entry.remove();
  }
}
