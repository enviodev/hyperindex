import { CHAPTERS } from "../../shared/chapters.ts";
import type { Seen, WholeGame } from "./driver.ts";
import { isCardOf, wrongWithCard } from "./look-limits.ts";
import type { DrawnButton, Spot, Thing } from "./probe.ts";

/** The twelve rides in their order. The thirteenth, "morning", is the head ride once more. */
export const RIDES = CHAPTERS.map(({ id }) => id).filter((id) => id !== "dyor");
export type RideId = (typeof RIDES)[number];

/** What a browser remembers of somebody who has ridden every ride before this one, and has its answer. Every field that is left out is as for a new player. */
export function savedBefore(ride: RideId | "morning", more: object = {}, hasBeenInTheDark = ride === "morning"): object {
  const completed = ride === "morning" ? [...RIDES] : RIDES.slice(0, RIDES.indexOf(ride));
  const heard = [...RIDES.map((id) => `brief-${id}`), "wake", "first-card", "back-up", "on-the-string", "blanket", ...(hasBeenInTheDark ? ["zero"] : [])];
  return { completed, answered: ride === "morning" ? completed : [...completed, ride], heard, ...more };
}
/** The same, on that ride already. The game goes on two halls before the one that is given. */
export const savedAtHall = (ride: RideId | "morning", hall: number, more: object = {}): object => savedBefore(ride, { onTheWay: { to: "ride", ride, hall }, ...more }, true);

/** Seconds of the game. */
const LIMITS = {
  /** That nothing is lit and nobody speaks, while the place stands still. */
  quiet: 10,
  /** That somebody waits for the next words before they tap on what they hold. */
  waits: 3,
  look: 0.4,
  /** That something of a quest is lit to be carried, and no place takes it. */
  nowhereToGo: 3,
  /** That a card with something new on it takes to come into the picture and hang still. */
  cardComes: 1,
  room: 400,
  ride: 900,
};
/** Metres to the end of the line from which the lamp is for what is written there. */
const AT_THE_END = 9;
/** The head turns after a pointer at the edge of the picture. */
const within = (at: number, size: number): number => Math.min(size * 0.97, Math.max(size * 0.03, at));
/** Something there glints until the lamp has been on it for long enough. */
const isAtPlate = (wagon: Seen["wagon"]): boolean => wagon !== null && wagon.toLight.length > 0 && wagon.toGo < AT_THE_END;

/** Never lit, and still they say what to do: tags in the hand, and the pieces under today's question. */
const READABLE = /^today-|-tag-/;

const roundTo = (value: number) => Math.round(value * 10) / 10;

/** Somebody who does what is lit and what they are told, and nothing else, and notices when there is neither. */
export class Player {
  readonly game: WholeGame;
  /** Which of the pieces on the wooden machine's tray are right, by their names. */
  private readonly rightPieces = new Set(CHAPTERS.flatMap(({ id, question }) => (question ? [`${id} toy-contract-${question.answer.contract}`, `${id} toy-event-${question.answer.contract}.${question.answer.event}`, `${id} toy-measure-${question.answer.measure}`] : [])));
  private quietSince: number | null = null;
  private wasToldOfQuiet = false;
  private wasToldOfVoices = false;
  private readonly noticed: string[] = [];
  /** What is lit to be carried and can't be put anywhere, since when, and whether that has been told. */
  private stranded: { id: string; since: number; isTold: boolean } | null = null;
  /** What is being said, since when, and how often it couldn't be read. */
  private spoken: { text: string; since: number; unread: number } | null = null;
  private isShining = false;
  /** So that nobody presses the same thing again before it has done what it does. */
  private didSomethingAt = -Infinity;
  /** The longest that a rolling wagon had nothing lit and nobody speaking. Told in the log and not a fault: the way itself is what there is to see. */
  longestRollInSilence = 0;
  private rollsInSilenceSince: number | null = null;

  constructor(game: WholeGame) {
    this.game = game;
    game.onSeen = (seen) => this.notice(seen);
  }

  // ---- The rules that hold everywhere ----

  private notice(seen: Seen): void {
    const { place, things, buttons, saying, held, wagon, second, isFalling } = seen;
    if (seen.mostVoices > 1 && !this.wasToldOfVoices) {
      this.wasToldOfVoices = true;
      this.noticed.push(`${seen.mostVoices} voices speak at the same time.`);
    }
    const lost = wagon?.quest && held === null ? things.find(({ isLit, verb, goesTo }) => isLit && verb === "carry" && goesTo.length === 0)?.id : undefined;
    if (lost === undefined) this.stranded = null;
    else if (this.stranded?.id !== lost) this.stranded = { id: lost, since: second, isTold: false };
    else if (!this.stranded.isTold && second - this.stranded.since > LIMITS.nowhereToGo) {
      this.stranded.isTold = true;
      this.noticed.push(`At the quest "${wagon!.quest}", step "${wagon!.step}", "${lost}" is lit to be carried, and no place takes it.`);
    }
    const isToldWhatToDo = saying !== null || held !== null || buttons.length > 0 || things.some(({ id, isLit }) => isLit || READABLE.test(id)) || seen.darkWords.length > 0 || isAtPlate(wagon);
    const isRolling = wagon !== null && wagon.speed > 0.2;
    // Whoever turns away from the line does that of their own accord, and knows what to do: turn back.
    const looksAside = Math.abs(wagon?.turned ?? 0) > 45;
    if (isRolling && !isToldWhatToDo) {
      this.rollsInSilenceSince ??= second;
      this.longestRollInSilence = Math.max(this.longestRollInSilence, second - this.rollsInSilenceSince);
    } else this.rollsInSilenceSince = null;
    if (isToldWhatToDo || isRolling || looksAside || isFalling || (place !== "room" && place !== "ride")) {
      this.quietSince = null;
      this.wasToldOfQuiet = false;
      return;
    }
    this.quietSince ??= second;
    if (this.wasToldOfQuiet || second - this.quietSince <= LIMITS.quiet) return;
    this.wasToldOfQuiet = true;
    this.noticed.push(`For ${LIMITS.quiet} s nothing is lit and nobody speaks${wagon ? `, and the wagon stands${wagon.quest ? ` at the quest "${wagon.quest}", step "${wagon.step}"` : ""}` : ""}. Nobody can know what to do.`);
  }
  /** Lets a moment go by, and tells what there is then. */
  async look(seconds = LIMITS.look): Promise<Seen> {
    const { game } = this;
    await game.step(seconds);
    const seen = await game.state();
    for (const wrong of this.noticed.splice(0)) await game.found(wrong);
    await this.read(seen);
    return seen;
  }
  /** Reads each card once it hangs. It swings after the eyes, so it is only wrong if it still is at the next look. A pause puts it away. */
  private async read({ saying, second, isFalling, place, wagon }: Seen): Promise<void> {
    if (!saying || isFalling || wagon?.isPaused || (place !== "room" && place !== "ride")) return void (this.spoken = null);
    if (this.spoken?.text !== saying.text) return void (this.spoken = { text: saying.text, since: second, unread: 0 });
    const { spoken, game } = this;
    if (spoken.unread < 0 || second - spoken.since < LIMITS.cardComes) return;
    const card = (await game.page.evaluate(() => window.wholeLooks!.spokenCard())).find((sign) => isCardOf(sign, saying.text));
    const wrong = card ? wrongWithCard(card, game.hand) : ["isn't in the picture"];
    if (wrong.length > 0 && ++spoken.unread < 2) return;
    // Judged, one way or the other.
    spoken.unread = -1;
    if (wrong.length > 0) await game.found(`${saying.who} says "${saying.text}", and nobody can read it: the card ${wrong.join(", and ")}.`, card?.spot);
  }
  /** Goes on doing `meanwhile` until something is so. `what` ends the sentence "It never came to ...". */
  async until(what: string, isSo: (seen: Seen) => boolean, { seconds = 30, meanwhile }: { seconds?: number; meanwhile?: (seen: Seen) => Promise<void> } = {}): Promise<Seen> {
    let seen = await this.game.state();
    for (const began = seen.second; !isSo(seen); seen = await this.look()) {
      if (seen.second - began > seconds) {
        const lit = seen.things.filter(({ isLit }) => isLit).map(({ id }) => id);
        const { wagon } = seen;
        throw new Error(
          `In ${seconds} s it never came to ${what}. Place: ${seen.place}${seen.ride ? `, ride ${seen.ride}, hall ${seen.hall}` : ""}. Lit: ${lit.join(", ") || "nothing"}. ${wagon ? `The wagon goes ${wagon.speed} m/s, ${wagon.toGo} m before the end${wagon.quest ? `, quest "${wagon.quest}", step "${wagon.step}"` : ""}. ` : ""}Buttons: ${seen.buttons.map(({ text }) => text).join(", ") || "none"}. Last words: "${seen.said.at(-1)?.text ?? "none"}".`,
        );
      }
      await meanwhile?.(seen);
    }
    this.game.log(`${seen.second} s  ${what}`);
    return seen;
  }

  // ---- What a hand does ----

  async pressDrawn(text: string | RegExp): Promise<void> {
    const { game } = this;
    const find = ({ buttons }: Seen): DrawnButton | undefined => buttons.find((button) => (typeof text === "string" ? button.text === text : text.test(button.text)));
    await this.until(`a button "${text}"`, (seen) => find(seen) !== undefined);
    // Paper tags don't listen for a quarter of a second, so that nobody presses what has only just come there.
    const button = find(await this.look(0.4)) ?? find(await this.look(0.4));
    if (!button) throw new Error(`The button "${text}" was there, and was gone before anybody could press it.`);
    if (button.x < 0 || button.y < 0 || button.x >= game.size.width || button.y >= game.size.height) await game.found(`The button "${button.text}" is outside of the picture.`, button);
    game.log(`presses "${button.text}"`);
    // A mouse is over what it presses before it does.
    await game.move(button);
    await game.step(0.1);
    await game.tap(button);
  }
  /** Holds the lamp on something. */
  async shine(at: Spot): Promise<void> {
    const { game } = this;
    if (game.hand === "mouse") return game.move(at);
    if (this.isShining) return game.move(at, true);
    this.isShining = true;
    await game.down(at);
  }
  async stopShining(): Promise<void> {
    if (!this.isShining) return;
    this.isShining = false;
    await this.game.up();
    await this.game.step(0.1);
  }
  /** Takes hold of a thing, goes a little way with it and lets go, as somebody does who isn't sure. */
  async takeAndLetGo(id: string): Promise<void> {
    const { game } = this;
    const thing = await game.reachFor(id);
    game.log(`takes "${id}" and lets it go too early`);
    const to = thing.verb === "pull" ? thing.way[3]! : { x: thing.x + 30, y: thing.y - 30 };
    await game.down(thing);
    await game.step(0.5);
    await game.move({ x: (thing.x + to.x) / 2, y: (thing.y + to.y) / 2 }, true);
    await game.step(0.1);
    await game.move(to, true);
    await game.step(0.3);
    await game.up();
    await game.step(0.3);
  }
  /** For `until`: one thing at a time, and time to see what comes of it. */
  readonly doWhatIsLitNow = async (seen: Seen): Promise<void> => {
    if (seen.place !== "room" || seen.second - this.didSomethingAt < 1.5) return;
    // Nobody has said it, and it has been noted as a fault. Whoever is tired of waiting taps somewhere.
    if (this.wasToldOfQuiet) {
      this.wasToldOfQuiet = false;
      this.quietSince = null;
      await this.pressBeside();
    }
    if (await this.doWhatIsLit(seen)) this.didSomethingAt = (await this.game.state()).second;
  };
  private async doWhatIsLit(seen: Seen): Promise<boolean> {
    const lit = seen.things.filter(({ isLit }) => isLit);
    const pieces = lit.filter(({ id }) => /^toy-(contract|event|measure)-/.test(id));
    const chapter = RIDES[seen.saved.completed.length];
    const thing = pieces.find(({ id }) => this.rightPieces.has(`${chapter} ${id}`)) ?? lit.find(({ isInPicture }) => isInPicture) ?? lit[0];
    if (!thing) {
      const [word] = seen.darkWords;
      if (word) await this.shine({ x: within(word.x, this.game.size.width), y: within(word.y, this.game.size.height) });
      return false;
    }
    await this.use(thing);
    return true;
  }
  /** Does with a thing what it is there for. */
  async use({ id, verb, goesTo, ...at }: Thing, to = goesTo[0]?.id): Promise<void> {
    const { game } = this;
    // On a shelf, and lit to be seen by the lamp.
    if (verb === "carry" && goesTo.length === 0) return this.shine(at);
    await this.stopShining();
    if (verb === "carry") await game.drag(id, to);
    else await game.press(id);
  }
  /** Where nothing is: what is held up is put down. */
  async pressBeside(): Promise<void> {
    await this.game.tap({ x: 6, y: this.game.size.height * 0.4 });
  }

  /** Waits for a card that can be pressed, and tells whose it is. */
  async cardInFront(): Promise<string> {
    const card = this.game.page.locator("dialog.card-page");
    for (let waited = 0; (await card.getByRole("button", { name: "Learn more" }).count()) === 0; waited += LIMITS.look) {
      if (waited > 20) throw new Error("In 20 s no card came that can be pressed.");
      await this.look();
    }
    return (await card.getAttribute("data-card"))!;
  }
  /** Turns the card over and back, and tells the words on it that nobody could read. */
  async unreadableOnCard(): Promise<string[]> {
    const { game } = this;
    const words = async () => {
      await this.look(1);
      return game.coveredWords(".card-really, .card-buttons button, .card-buttons a");
    };
    const front = await game.coveredWords(".card-buttons button");
    await game.pressButton("Learn more");
    const back = await words();
    await game.pressButton("Turn it back");
    await this.look(1);
    return [...front, ...back];
  }

  // ---- The story ----

  async start(button: string | RegExp = /START|GO ON/): Promise<Seen> {
    await this.game.step(1);
    await this.game.pressButton(button);
    return this.until("a place behind the first screen", ({ place }) => place === "room" || place === "ride" || place === "card", { seconds: 60 });
  }
  /** From the room out of the door, by whatever is lit on the way. */
  async leaveRoom(): Promise<Seen> {
    return this.until("the ride behind the door", ({ place }) => place === "ride", {
      seconds: LIMITS.room,
      meanwhile: async (seen) => {
        await this.doWhatIsLitNow(seen);
        // The wooden machine is still held up, and has written on it that a tap puts it down.
        const isAnswered = seen.saved.answered.includes(RIDES[seen.saved.completed.length]!) && !seen.saying && !seen.things.some(({ isLit }) => isLit);
        // Between two things that are said nobody taps on the wall.
        if (isAnswered && this.quietSince !== null && seen.second - this.quietSince > LIMITS.waits) await this.pressBeside();
      },
    });
  }
  /** What a passenger does who wants to get on: the quests as they are lit, a mask where there is a mirror, and the lamp at the end. */
  readonly goAlong = async (seen: Seen): Promise<void> => {
    const { wagon, buttons, place } = seen;
    if (place !== "ride" || !wagon) return;
    const mask = buttons.find(({ text }) => text === "mask fox");
    if (mask) {
      if (seen.saved.worn !== "fox") return this.pressDrawn("mask fox");
      return this.pressDrawn("Go on");
    }
    if (await this.doWhatIsLit(seen)) return;
    const [plate] = wagon.toLight;
    if (plate && isAtPlate(wagon)) return this.shine(plate);
    await this.stopShining();
    await this.goOn(seen);
  };
  /** To the end of the line, whatever it takes. */
  async rideToTheEnd(): Promise<Seen> {
    const { ride } = await this.game.state();
    const end = await this.until(`the end of the ride ${ride}`, ({ place, ride: now }) => place !== "ride" || now !== ride, { seconds: LIMITS.ride, meanwhile: this.goAlong });
    await this.stopShining();
    this.game.log(`The longest that nothing was lit and nobody spoke while the wagon rolled: ${roundTo(this.longestRollInSilence)} s`);
    return end;
  }
  /** Looks ahead, and that is where the wagon goes. */
  readonly goOn = async ({ wagon }: Seen): Promise<void> => {
    const { game } = this;
    if (!wagon || wagon.isPaused || wagon.quest) return;
    if (game.hand === "mouse") {
      if (wagon.speed < 0.5) await game.move({ x: game.size.width / 2, y: game.size.height * 0.42 });
    } else if (Math.abs(wagon.turned) > 15) await game.swipe(Math.max(-0.5, Math.min(0.5, -wagon.turned / 110)));
  };
  /** Along the line, without touching anything, to the first moment that something is so. */
  async rideUntil(what: string, isSo: (seen: Seen) => boolean, seconds = 90): Promise<Seen> {
    return this.until(what, isSo, { seconds, meanwhile: this.goOn });
  }
}
