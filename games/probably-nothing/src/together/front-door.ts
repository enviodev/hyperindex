import "@fontsource/patrick-hand/400.css";
import { DOOR } from "../story/together-lines.ts";
import cover from "./cover.jpg";
import tallCover from "./cover-tall.jpg";
import "./front-door.css";
import { DAY_PAGE, dayFrom, inWords, loadCalendar, nearestOnTape } from "./any-day.ts";
import { readFragment } from "./lamp-code.ts";
import { measure } from "./measure.ts";
import { isForToday } from "./todays-link.ts";
import { cardFrom, leaveCardPage } from "./visit.ts";
import { WaitingWagon } from "./waiting-wagon.ts";

/** Scripts that play the game by themselves have nobody to press a button. */
const PLAYS_ITSELF = ["autopilot", "skip", "play", "quick"];

/** A wide card would be a stamp on it. */
const UPRIGHT = "(max-aspect-ratio: 3/4)";

/** Long enough to wonder whether it is broken. */
const STILL_LOADING_AFTER = 10_000;

interface GameModule {
  /** Never finishes, unless there is nothing to play. */
  boot(events: { onFirstFrame(): void }): Promise<void>;
}

function element<Tag extends keyof HTMLElementTagNameMap>(tag: Tag, properties: Partial<HTMLElementTagNameMap[Tag]>): HTMLElementTagNameMap[Tag] {
  return Object.assign(document.createElement(tag), properties);
}

/**
 * A picture and a button. The game, and the megabytes it brings, start loading once the button is pressed,
 * so a page may have it in a frame at no cost. That press also lets the browser play sound.
 * The door opens when there is something behind it.
 */
export async function frontDoor(load: () => Promise<GameModule>): Promise<void> {
  const query = new URLSearchParams(location.search);
  if (PLAYS_ITSELF.some((name) => query.has(name))) return (await load()).boot({ onFirstFrame: leaveCardPage });
  const { lamps, party, card: shown } = readFragment(location.hash);
  const day = dayFrom(location.search);
  const isToday = isForToday(location.search, location.pathname);
  const card = shown?.card ?? cardFrom(location.pathname);

  const door = element("main", { className: "front-door" });
  const inside = document.createElement("div");
  const title = element("h1", { textContent: "Probably Nothing" });
  const picture = document.createElement("picture");
  picture.append(element("source", { media: UPRIGHT, srcset: tallCover, width: 658, height: 1096 }), element("img", { src: cover, width: 1200, height: 630, alt: "A crayon drawing: a duck in a toy wagon shines a lamp into a tunnel, at a wooden block on a shelf." }));
  const button = element("button", { type: "button", textContent: isToday ? DOOR.playToday : day ? `${DOOR.playDay} ${inWords(day)}` : party ? DOOR.playParty : lamps ? DOOR.playLamp : card ? DOOR.playCard : DOOR.play });
  const promise = element("p", { className: "promise", textContent: isToday ? DOOR.todayPromise : DOOR.promise });
  const status = element("p", { className: "status" });
  status.setAttribute("role", "status");
  const maker = element("p", { className: "maker" });
  maker.append(element("a", { href: "https://envio.dev", target: "_blank", rel: "noopener", textContent: DOOR.maker }));
  const wagon = new WaitingWagon();
  const press = element("div", { className: "one-of-two" });
  press.append(button, wagon.element);
  const words = element("div", { className: "one-of-two" });
  words.append(status, promise);
  inside.append(title, picture, press, words, maker);
  door.append(inside);
  document.body.append(door);
  // In a frame, the page around it has the focus, and somebody may be reading there.
  if (window.parent === window) button.focus({ preventScroll: true });

  const open = () => {
    if (door.classList.contains("is-open")) return;
    wagon.arrive();
    door.classList.add("is-open");
    setTimeout(() => door.remove(), 1000);
    leaveCardPage();
    document.querySelector<HTMLElement>("#game")?.focus({ preventScroll: true });
  };
  if (day && !isToday) {
    void loadCalendar().then((calendar) => {
      const { day: other, miss } = nearestOnTape(day, calendar);
      if (!miss) return;
      // A day that isn't there isn't promised.
      button.textContent = `${DOOR.playOtherDay} ${inWords(other)}`;
      if (!button.disabled) status.textContent = DAY_PAGE[miss];
    }, () => {});
  }
  let hasBooted = false;
  for (;;) {
    await new Promise<void>((done) => (button.onclick = () => done()));
    // Half a game is running already, and a second one beside it would be worse.
    if (hasBooted) return location.reload();
    button.disabled = true;
    door.classList.add("is-loading");
    status.textContent = DOOR.loading;
    const patience = setTimeout(() => (status.textContent = DOOR.stillLoading), STILL_LOADING_AFTER);
    wagon.depart();
    try {
      const { boot } = await load();
      hasBooted = true;
      measure({ what: "came-in", through: isToday ? "today" : party ? "party" : lamps ? "lamp" : day || card || query.has("ride") ? "one-ride" : "front-door" });
      await boot({ onFirstFrame: open });
      // It gave up, and wrote on the page why.
      return open();
    } catch (error) {
      if (door.classList.contains("is-open")) throw error;
      console.error(error);
      button.disabled = false;
      door.classList.remove("is-loading");
      status.textContent = DOOR.failed;
    } finally {
      clearTimeout(patience);
    }
  }
}
