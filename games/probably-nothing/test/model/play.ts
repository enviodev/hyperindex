import type { Grip } from "../../src/play/hands.ts";
import type { Ride } from "../../src/ride/ride.ts";
import { line } from "../../src/world/line.ts";
import type { World } from "./world.ts";
import { PICTURE } from "./world.ts";

/** Who plays: somebody who does what is asked, who only looks, who presses anywhere at all for a minute and then does what is asked, who keeps touching something else than what is asked for, or who wants to be somewhere else. */
export type Player = "does it" | "touches the wrong thing" | "only looks" | "presses anywhere" | "hurries on";
/** What came of a ride. */
export interface Played {
  /** Null if it never got to its end. */
  seconds: number | null;
  hall: number;
  done: { job: string; byHand: boolean }[];
  /** Seconds that the wagon stood in one go before one step of a job, at most, and which step that was. */
  longestStand: { seconds: number; at: string | null };
  /** Things that a press did something to. */
  pressed: string[];
}
/** Seconds after which whoever has a page or a toy before their eyes wants to go on. */
const READS_FOR = 2;
const PRESSES_FOR = 60;

/** Plays a ride until it is over. `each` is told after every picture. */
export async function play(world: World, ride: Ride, player: Player, { seconds: most = 600, each }: { seconds?: number; each?: () => void } = {}): Promise<Played> {
  const { input } = world.services;
  const done: Played["done"] = [];
  let isOver = false;
  const { onFinished } = ride.quests;
  ride.quests.onFinished = (job, byHand) => {
    done.push({ job: job.id, byHand });
    onFinished?.(job, byHand);
  };
  ride.onDone = () => (isOver = true);
  ride.onCollapse = () => (isOver = true);
  const longestStand: Played["longestStand"] = { seconds: 0, at: null };
  const pressed: string[] = [];
  const pressing = ride.hands as unknown as { press(grip: { id: string }): void };
  const { press } = pressing;
  pressing.press = (grip) => (pressed.push(grip.id), press.call(ride.hands, grip));
  const inHand = ride as unknown as { isHolding: boolean };
  let [stand, at, readsFor]: [number, string | null, number] = [0, null, 0];
  world.point(0, 0.05);
  let seconds = 0;
  for (let picture = 0; !isOver && seconds < most; picture++, seconds += PICTURE) {
    const { current } = ride.quests;
    const now = current && ride.speed < 0.02 ? `${current.job.id} ${current.step.id}` : null;
    stand = now === at ? stand + PICTURE : 0;
    at = now;
    if (now && stand > longestStand.seconds) Object.assign(longestStand, { seconds: stand, at: now });
    const button = wayOut();
    readsFor = ride.isPaused || inHand.isHolding || button ? readsFor + PICTURE : 0;
    if (readsFor > READS_FOR) button ? button.click() : tap(world, "pause");
    if (ride.speed === 0 && picture % 15 === 0 && (player === "hurries on" || !now)) tap(world, "go");
    if (player === "presses anywhere" && seconds < PRESSES_FOR) {
      if (Math.random() < 0.2) world.point(Math.random() * 2 - 1, Math.random() * 2 - 1);
      if (Math.random() < 0.12) input.held.has("press") ? input.release("press") : input.press("press");
    } else if (player === "does it" || player === "presses anywhere") {
      const act = current?.step.act();
      if (act) input.perform(act, PICTURE, ride.hands);
      else {
        input.release("press");
        world.point(0, 0.05);
      }
    } else if (player === "touches the wrong thing" && now) {
      const wrong = otherThing(ride);
      if (wrong) world.point(wrong.x, wrong.y);
      if (picture % 15 === 0) input.press("press");
      if (picture % 15 === 3) input.release("press");
    }
    await world.step(ride, PICTURE, each);
  }
  return { seconds: isOver ? Math.round(seconds) : null, hall: ride.hallIndex, done, longestStand: { ...longestStand, seconds: Math.round(longestStand.seconds) }, pressed };
}
/** Where something is that can be pressed and isn't what is asked for. Not the settings: nothing goes on while they are open. */
function otherThing({ hands, quests }: Ride): { x: number; y: number } | undefined {
  const act = quests.current?.step.act();
  const { states } = hands as unknown as { states: Map<Grip, unknown> };
  return [...states.keys()]
    .filter((grip) => grip.enabled && grip.verb === "press" && grip.id !== "television" && !hands.breathing.includes(grip) && !(act && "grip" in act && act.grip === grip))
    .map((grip) => line.toWorld(hands.pointOf(grip)).project(hands.camera))
    .find(({ x, y, z }) => Math.abs(x) < 0.9 && Math.abs(y) < 0.9 && z < 1);
}
function tap({ services: { input } }: World, action: "go" | "pause"): void {
  input.press(action);
  input.release(action);
}
/** The last button of whatever page is open over the game: that is how all of them are left. */
function wayOut(): HTMLButtonElement | undefined {
  return [...document.querySelectorAll<HTMLButtonElement>("dialog button")].filter((button) => !button.disabled && !button.closest("[hidden]")).at(-1);
}
