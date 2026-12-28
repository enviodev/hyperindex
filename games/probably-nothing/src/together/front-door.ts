import "@fontsource/patrick-hand/400.css";
import { BLOCKS_LAND, Desktop, IS_ON_AFTER } from "../desktop/desktop.ts";
import { chime, knock } from "../desktop/sounds.ts";
import { isForEnvelope } from "../envelope/address.ts";
import { isPageReachable } from "../engine/download.ts";
import { openSound } from "../engine/open-sound.ts";
import { musicLevel, Theme } from "../engine/theme.ts";
import { setStill, type Settings, settingsHere, volumesOf } from "../settings.ts";
import { DESKTOP, type Entrance, ENTRANCES, welcomeBack } from "../story/desktop-words.ts";
import { DAY_PAGE, dayFrom, inWords, loadCalendar, nearestOnTape } from "./any-day.ts";
import { lastTime } from "./last-time.ts";
import { measure } from "./measure.ts";
import { isForToday } from "./todays-link.ts";
import { cardFrom, isCard, leaveCardPage, visitFrom } from "./visit.ts";


/** What the game is started with. */
export interface WayIn {
  /** The first screen, which is told what has happened and handed over once there is something behind it. */
  desktop: Desktop | null;
  /** Unlocked by the press. */
  sound: AudioContext;
  /** Playing since then, unless nothing is to be heard. */
  theme: Theme;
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
  if (isForEnvelope(search)) return "envelope";
  const page = cardFrom(pathname, hash);
  if (page && isCard(page)) return "card";
  return visitFrom(search, completed, page) ? "ride" : null;
}
const COMES_THROUGH = { today: "today", day: "one-ride", card: "one-ride", ride: "one-ride", envelope: "one-ride" } as const;

/** What is heard on the first screen, as loud as has been chosen. */
class FirstSounds {
  readonly context = openSound();
  readonly theme = new Theme(this.context);
  private readonly effects = this.context.createGain();
  private readonly music = this.context.createGain();
  private beforeTune: ReturnType<typeof setTimeout> | undefined;
  constructor(chosen: Settings) {
    for (const node of [this.effects, this.music]) node.connect(this.context.destination);
    this.theme.leadTo(this.music);
    this.setVolume(chosen);
  }
  setVolume(chosen: Settings): void {
    const [music, effects] = volumesOf(chosen);
    this.music.gain.value = musicLevel(music);
    this.effects.gain.value = effects;
  }
  /** One note for each block of the name that lands, and then the tune. */
  begin(): void {
    knock(this.effects, 210);
    chime(this.effects, BLOCKS_LAND);
    // The tune is worked out first, and the click mustn't wait for that.
    this.tuneIn(IS_ON_AFTER);
  }
  tuneIn(seconds: number): void {
    clearTimeout(this.beforeTune);
    this.beforeTune = setTimeout(() => this.theme.play(), seconds * 1000);
  }
  end(): void {
    clearTimeout(this.beforeTune);
    this.theme.fade(0.6);
  }
  knock(pitch: number): void {
    knock(this.effects, pitch);
  }
}
/** For the calendar beside the button. */
const leafOf = (day: string) => {
  const [number, ...rest] = inWords(day).split(" ");
  return { number: number!, rest: rest.join(" ") };
};

/**
 * A toy television that is off. The game, and the megabytes it brings, start loading once somebody turns it on, so a page
 * may have it in a frame at no cost. That press also lets the browser play sound: the television starts, and there is music.
 */
export async function frontDoor(load: () => Promise<GameModule>): Promise<void> {
  setStill(settingsHere().isStill);
  // `scripts/play-jobs.ts` has nobody to press a button.
  if (new URLSearchParams(location.search).has("skip")) {
    const sound = openSound();
    document.querySelector("#caption")!.textContent = await (await load()).boot({ desktop: null, sound, theme: new Theme(sound), isBack: true, isFromTheStart: false, onFirstFrame: leaveCardPage });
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
    // Nobody has to turn anything on behind a card.
    desktop.turnOn({ isAtOnce: true });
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
  let sounds: FirstSounds | null = null;
  const listen = () => (sounds ??= new FirstSounds(settingsHere()));
  let coming: Promise<GameModule> | null = null;
  /** The game, which may be on its way already. What couldn't be had is asked for again. */
  const fetchGame = () => {
    coming ??= load();
    coming.catch(() => (coming = null));
    return coming;
  };
  desktop.onPower = () => {
    listen().begin();
    void fetchGame();
  };
  desktop.onPowerOff = () => sounds?.end();
  desktop.onChosen = (chosen) => sounds?.setVolume(chosen);
  desktop.onLanding = (index) => sounds?.knock(190 + index * 28);
  let hasBooted = false;
  let hasFailed = false;
  for (;;) {
    await new Promise<void>((done) => {
      desktop.onStart = () => {
        const heard = listen();
        void heard.context.resume();
        heard.knock(150);
        // Whoever came by a card hears it from here on.
        heard.tuneIn(0.4);
        card?.isLoading();
        done();
      };
    });
    // Half a game is running already, and a second one beside it would be worse.
    if (hasBooted) return location.reload();
    let isIn = false;
    try {
      const { boot } = await fetchGame();
      desktop.reached("code");
      hasBooted = true;
      measure({ what: "came-in", through: entrance ? COMES_THROUGH[entrance] : "front-door" });
      const reason = await boot({
        desktop, sound: sounds!.context, theme: sounds!.theme, isBack: before !== null, isFromTheStart: desktop.isFromTheStart,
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
