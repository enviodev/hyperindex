import "@fontsource/patrick-hand/400.css";
import { DOOR } from "../story/together-lines.ts";
import cover from "./cover.jpg";
import "./front-door.css";
import { readFragment } from "./lamp-code.ts";
import { measure } from "./measure.ts";

/** Scripts that play the game by themselves have nobody to press a button. */
const PLAYS_ITSELF = ["autopilot", "skip", "play", "quick"];

/**
 * A picture and a button. The game, and the megabytes it brings, start loading once the button is pressed,
 * so a page may have it in a frame at no cost. That press also lets the browser play sound.
 */
export async function frontDoor(load: () => Promise<{ boot(): Promise<void> }>): Promise<void> {
  const query = new URLSearchParams(location.search);
  if (PLAYS_ITSELF.some((name) => query.has(name))) return (await load()).boot();
  const { lamps, party } = readFragment(location.hash);

  const door = document.createElement("main");
  door.className = "front-door";
  const inside = document.createElement("div");
  const title = document.createElement("h1");
  title.textContent = "Probably Nothing";
  const picture = document.createElement("img");
  Object.assign(picture, { src: cover, width: 1200, height: 630, alt: "A crayon drawing: a duck in a toy wagon shines a lamp into a tunnel, at a wooden block on a shelf." });
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = party ? DOOR.playParty : lamps ? DOOR.playLamp : DOOR.play;
  const promise = document.createElement("p");
  promise.className = "promise";
  promise.textContent = DOOR.promise;
  const status = document.createElement("p");
  status.setAttribute("role", "status");
  inside.append(title, picture, button, promise, status);
  door.append(inside);
  document.body.append(door);
  // In a frame, the page around it has the focus, and somebody may be reading there.
  if (window.parent === window) button.focus({ preventScroll: true });

  for (;;) {
    await new Promise<void>((done) => (button.onclick = () => done()));
    button.disabled = true;
    status.textContent = DOOR.loading;
    try {
      const { boot } = await load();
      measure({ what: "came-in", through: party ? "party" : lamps ? "lamp" : query.has("ride") ? "one-ride" : "front-door" });
      door.classList.add("is-open");
      setTimeout(() => door.remove(), 600);
      document.querySelector<HTMLElement>("#game")?.focus({ preventScroll: true });
      return await boot();
    } catch (error) {
      if (!door.isConnected || door.classList.contains("is-open")) throw error;
      console.error(error);
      button.disabled = false;
      status.textContent = DOOR.failed;
    }
  }
}
