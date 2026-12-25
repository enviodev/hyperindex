import "@fontsource/patrick-hand/400.css";
import { Desktop } from "../desktop/desktop.ts";
import { knock } from "../desktop/knock.ts";
import { isPageReachable } from "../engine/download.ts";
import { setStill, settingsHere } from "../settings.ts";
import { DESKTOP, type Entrance, ENTRANCES, welcomeBack } from "../story/desktop-words.ts";
import { DAY_PAGE, dayFrom, inWords, loadCalendar, nearestOnTape } from "./any-day.ts";
import { lastTime } from "./last-time.ts";
import { measure } from "./measure.ts";
import { isForToday } from "./todays-link.ts";
import { cardFrom, isCard, leaveCardPage, visitFrom } from "./visit.ts";

/** Scripts that play the game by themselves have nobody to press a button. */
const PLAYS_ITSELF = ["autopilot", "skip", "play", "quick"];

/** What the game is started with. */
export interface WayIn {
  /** The first screen, which is told what has happened and handed over once there is something behind it. */
  desktop: Desktop | null;
  /** Unlocked by the press. */
  sound: AudioContext;
  /** They have been here before, and needn't be shown everything at length. */
  isBack: boolean;
  /** All the rides are to begin again. */
  isFromTheStart: boolean;
  onFirstFrame(): void;
}
interface GameModule {
  /** Never finishes, unless there is nothing to play. Then it says why. */
  boot(wayIn: WayIn): Promise<string>;
}

/** Whoever sent somebody here, by what is in the address. */
export function entranceFrom({ search, hash, pathname }: Pick<Location, "search" | "hash" | "pathname">, completed: readonly string[]): Entrance | null {
  if (isForToday(search, pathname)) return "today";
  if (dayFrom(search)) return "day";
  const page = cardFrom(pathname, hash);
  if (page && isCard(page)) return "card";
  return visitFrom(search, completed, page) ? "ride" : null;
}
const COMES_THROUGH = { today: "today", day: "one-ride", card: "one-ride", ride: "one-ride" } as const;
const makeSound = () => new AudioContext({ latencyHint: "interactive" });
/** For the calendar beside the button. */
const leafOf = (day: string) => {
  const [number, ...rest] = inWords(day).split(" ");
  return { number: number!, rest: rest.join(" ") };
};

/**
 * A silly computer and a button. The game, and the megabytes it brings, start loading once the button is pressed,
 * so a page may have it in a frame at no cost. That press also lets the browser play sound.
 */
export async function frontDoor(load: () => Promise<GameModule>): Promise<void> {
  setStill(settingsHere().isStill);
  const query = new URLSearchParams(location.search);
  if (PLAYS_ITSELF.some((name) => query.has(name))) {
    document.querySelector("#caption")!.textContent = await (await load()).boot({ desktop: null, sound: makeSound(), isBack: true, isFromTheStart: false, onFirstFrame: leaveCardPage });
    return;
  }
  const before = lastTime();
  const entrance = entranceFrom(location, before?.completed ?? []);
  const day = entrance === "day" ? dayFrom(location.search) : null;
  const { about, promise = DESKTOP.promise } = entrance ? ENTRANCES[entrance] : { about: before ? welcomeBack({ rides: before.completed.length, cards: before.cards, boxes: before.boxes }) : DESKTOP.about };
  const desktop = new Desktop({ entrance, promise, about: day ? `${about} ${inWords(day)}.` : about, day: day ? leafOf(day) : { number: "", rest: "" }, isBack: before !== null && entrance === null });
  await desktop.open();
  const linked = entrance === "today" ? "today" : cardFrom(location.pathname, location.hash);
  // It is there for whoever was sent. If it can't be had, the computer behind it is.
  const card = linked && (await import("../cards/arrival.ts").then(({ Arrival }) => new Arrival(linked, () => desktop.press()), (error: unknown) => void console.error(error)));
  // In a frame, the page around it has the focus, and somebody may be reading there.
  const takesFocus = window.parent === window;
  if (card) {
    desktop.element.inert = true;
    card.show(takesFocus);
  } else if (takesFocus) desktop.focus();
  document.querySelector("#card-before-scripts")?.remove();
  const putCardAway = async () => {
    desktop.element.inert = false;
    await card?.leave();
  };
  if (day) {
    void loadCalendar().then((calendar) => {
      const { day: other, miss } = nearestOnTape(day, calendar);
      // A day that isn't there isn't promised.
      if (miss) desktop.change({ about: `${DESKTOP.elsewhere} ${inWords(other)}.`, promise: DAY_PAGE[miss], day: leafOf(other) });
    }, () => {});
  }
  let sound: AudioContext | null = null;
  desktop.onLanding = (index) => sound && knock(sound, 190 + index * 28);
  let hasBooted = false;
  let hasFailed = false;
  for (;;) {
    await new Promise<void>((done) => {
      desktop.onStart = () => {
        try {
          sound ??= makeSound();
        } catch (error) {
          console.error(error);
          void putCardAway();
          return desktop.giveUp(DESKTOP.noSound);
        }
        void sound.resume();
        knock(sound, 150);
        card?.isLoading();
        done();
      };
    });
    // Half a game is running already, and a second one beside it would be worse.
    if (hasBooted) return location.reload();
    let isIn = false;
    try {
      const { boot } = await load();
      desktop.reached("code");
      hasBooted = true;
      measure({ what: "came-in", through: entrance ? COMES_THROUGH[entrance] : "front-door" });
      const reason = await boot({
        desktop, sound: sound!, isBack: before !== null, isFromTheStart: desktop.isFromTheStart,
        onFirstFrame: () => {
          isIn = true;
          leaveCardPage();
          void putCardAway().then(() => document.querySelector<HTMLElement>("#game")?.focus({ preventScroll: true }));
        },
      });
      void putCardAway();
      return desktop.giveUp(reason);
    } catch (error) {
      if (isIn) throw error;
      console.error(error);
      // Some browsers never ask again for a script that they couldn't fetch once. Only a new page does.
      if (hasFailed && (await isPageReachable())) return location.reload();
      hasFailed = true;
      desktop.fail();
      card?.hasFailed();
    }
  }
}
