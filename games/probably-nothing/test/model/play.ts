import { Vector3 } from "three";
import type * as THREE from "three";
import type { Grip, Task } from "../../src/play/hands.ts";
import type { Act } from "../../src/play/quest.ts";
import type { Ride } from "../../src/ride/ride.ts";
import { maskOf } from "../../src/toys/masks.ts";
import { AT_THE_STOP, nowYouAre } from "../../src/toys/stop-words.ts";
import { line } from "../../src/world/line.ts";
import { type Hand, pointerOf } from "./hands-of.ts";
import type { World } from "./world.ts";
import { PICTURE } from "./world.ts";

/** Who plays: somebody who does what is asked, who only looks, who presses anywhere at all for a minute and then does what is asked, who keeps touching something else than what is asked for, who wants to be somewhere else, or who does what is asked and looks at each new thing on the way and touches it, once. */
export type Player = "does it" | "tries everything" | "touches the wrong thing" | "only looks" | "presses anywhere" | "hurries on";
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
/** And whoever stands without a reason. Longer than ./judges.ts lets it be. */
const LOSES_PATIENCE = 12;
const PRESSES_FOR = 60;
/** Metres to the end of the line from which the lamp is for what is written there. */
const AT_THE_END = 9;
/** Seconds from one touch at the mirror to the next. */
const AT_THE_MIRROR = 1;
/** Seconds that a thing has to be lit before anybody has seen it: on a ride there is more to look at than in a room, and the pieces of the wooden machine have to be read. With these an evening here took as long as one in a browser, place by place. */
export const NOTICES = { ride: 1.8, room: 0.4, machine: 2 };
/** Whoever goes on is this one. */
const WEARS = "fox";

/** What a ride keeps to itself and somebody in the wagon can see. */
interface RideSeen {
  isHolding: boolean;
  /** Before a job, and near enough to do it. */
  isStanding: boolean;
  keysFrom: object | null;
  arrived: boolean;
  dressingUp: { isBefore: boolean } | null;
  aboard: { oddOne: { spots: readonly unknown[] } | null };
  end: number;
}
const seenOf = (ride: Ride) => ride as unknown as RideSeen;
/** Something is before their eyes that isn't the way on, and it stays until they put it away. */
export const isHeldUp = (ride: Ride): boolean => ride.isPaused || (seenOf(ride).isHolding && seenOf(ride).dressingUp?.isBefore !== true);
/** What waits for the lamp before the end of the line, the nearest first. */
export function plateAtTheEnd(ride: Ride): Ride["spots"][number] | undefined {
  const { aboard, end } = seenOf(ride);
  return ride.z - end < AT_THE_END ? ride.spots.find((spot) => !spot.read && spot.position.z < ride.z && !aboard.oddOne?.spots.includes(spot)) : undefined;
}
/** How a thing is used by whoever knows what it is for. Null if it goes nowhere. */
export function taskFor(grip: Grip): Task | null {
  if (grip.verb !== "carry") return { do: grip.verb, grip } as Task;
  const to = grip.sockets.find((socket) => socket.accepts(grip));
  return to ? { do: "carry", grip, to } : null;
}

/** Halves of the picture outside of which a hand doesn't get to a thing. */
const OUT_OF_REACH = 0.94;
/** Somebody on a phone slides the picture along after so many seconds, for so many, and the head goes further than their finger does. */
const SLIDES = { after: 3, for: 0.5, further: 1.8, most: 1.6 };
/** Places in which there is most likely nothing that a finger would take hold of, up the picture. */
const EMPTY = [0, 0.5, -0.4, 0.75, -0.7];
/** Of its way, how far ahead of a handle somebody looks who pulls it. */
const LOOKS_AHEAD = 0.3;
/** Where the hand has to go next, in halves of the picture. */
function goalOf(act: Act, hands: Ride["hands"]): { x: number; y: number } {
  if (!("grip" in act)) return { x: 0, y: 0 };
  const { grip } = act;
  if (act.do === "pull" && hands.held === grip) return hands.pointerAt(Math.min(1, hands.pulled(act.grip) + LOOKS_AHEAD));
  return line.toWorld(act.do === "carry" && hands.held === grip ? act.to.on.localToWorld(act.to.at.clone()) : hands.pointOf(grip)).project(hands.camera);
}
/** On glass the head stays where a finger has turned it. Whoever wants something beyond the edge of the picture slides that along: true for as long as a finger does. */
function slidesTo(world: World): (act: Act | null | undefined, hands: Ride["hands"], dt: number) => boolean {
  let beyond = 0;
  let slide: { x: number; y: number; tried: number; since: number } | null = null;
  return (act, hands, dt) => {
    const { input } = world.services;
    if (slide) {
      const from = { x: slide.x / 2, y: slide.y === 0 ? EMPTY[slide.tried % EMPTY.length]! : slide.y / 2 };
      if (slide.since === 0) {
        // The finger has let go, and comes down where there is nothing.
        world.point(from.x, from.y);
        if (slide.tried++ === 0 || (hands.hovered && slide.tried < EMPTY.length * 2)) return true;
        input.press("press");
      }
      slide.since += dt;
      const gone = Math.min(1, slide.since / SLIDES.for);
      world.point(from.x - slide.x * gone, from.y - slide.y * gone);
      if (gone < 1) return true;
      input.release("press");
      slide = null;
      return true;
    }
    const { x, y } = act && input.byTouch ? goalOf(act, hands) : { x: 0, y: 0 };
    beyond = Math.max(Math.abs(x), Math.abs(y)) > OUT_OF_REACH ? beyond + dt : 0;
    if (beyond < SLIDES.after) return false;
    beyond = 0;
    const far = (value: number) => (Math.abs(value) > OUT_OF_REACH ? Math.sign(value) * Math.min(SLIDES.most, Math.abs(value) / SLIDES.further) : 0);
    slide = { x: far(x), y: far(y), tried: 0, since: 0 };
    input.release("press");
    return true;
  };
}
/** Somebody in the wagon who does whatever is asked of them, and looks ahead when nothing is: the jobs, a mask where there is a mirror, and the lamp at the end. Call it once in each picture. */
export function passengerOf(world: World, hand: Hand = pointerOf(world)): (ride: Ride, dt: number) => void {
  let sinceMirror = 0;
  let asked: { step: unknown; seconds: number } = { step: null, seconds: 0 };
  let standsFor = 0;
  const slides = slidesTo(world);
  return (ride, dt) => {
    // A press beside a thing leans in to whatever is written there. Whoever goes on from there with the key goes on with it from every stop. And whoever stands for no reason at all tries it, too.
    const { hands, quests, speed } = ride;
    const isAtJob = quests.current !== null && seenOf(ride).isStanding;
    const isStanding = speed === 0 && !isAtJob && !seenOf(ride).arrived && !seenOf(ride).isHolding;
    standsFor = isStanding ? standsFor + dt : 0;
    if (standsFor > (hands.leaningTo || seenOf(ride).keysFrom ? READS_FOR : LOSES_PATIENCE)) {
      standsFor = 0;
      hand.rest();
      return tap(world, "go");
    }
    sinceMirror = seenOf(ride).dressingUp?.isBefore ? sinceMirror + dt : 0;
    if (sinceMirror > AT_THE_MIRROR) {
      sinceMirror = 0;
      hand.rest();
      return atTheMirror(world);
    }
    const step = ride.quests.current?.step ?? null;
    asked = { step, seconds: asked.step === step ? asked.seconds + dt : 0 };
    const act = asked.seconds < NOTICES.ride ? null : step?.act();
    const plate = plateAtTheEnd(ride);
    const [lit] = ride.hands.breathing;
    if (slides(act, hands, dt)) return;
    if (step && !act) return hand.rest();
    if (act) hand.do(act, dt, ride.hands);
    else if (lit) hand.do(taskFor(lit) ?? { do: "shine", at: ride.hands.pointOf(lit) }, dt, ride.hands);
    else if (plate) hand.do({ do: "shine", at: plate.position }, dt, ride.hands);
    else hand.lookAhead();
  };
}
function atTheMirror({ services: { save } }: World): void {
  const wanted = save.data.worn === WEARS ? (text: string) => text === AT_THE_STOP.goOn : (text: string) => text === nowYouAre(maskOf(WEARS));
  [...document.querySelectorAll("button")].find(({ textContent }) => wanted(textContent ?? ""))?.click();
}

/** Metres and halves of the picture in which something is near and plain enough to be tried. */
const TRIES = { within: 8, inPicture: 0.75 };
/** Seconds that somebody looks at a thing, and after which they give up on touching one. */
const LOOKS_FOR = 0.8;
const GIVES_UP = 4;
/** It opens the settings, and the story waits. */
export const TELEVISION = "television";
export const isInPicture = (point: THREE.Vector3, camera: THREE.Camera): boolean => {
  const { x, y, z } = line.toWorld(point.clone()).project(camera);
  return Math.abs(x) < TRIES.inPicture && Math.abs(y) < TRIES.inPicture && z < 1;
};
/** Looks at each thing that can be read and touches each that can be touched, once, and otherwise is who `passenger` is. `isKnown` remembers from one ride to the next, and `onMissed` is told of whatever couldn't be taken hold of though the light was on it. */
export function curiousOf(world: World, hand: Hand, { isKnown = new Set<string>(), onMissed }: { isKnown?: Set<string>; onMissed?: ((grip: Grip) => void) | undefined } = {}): (ride: Ride, dt: number) => void {
  const passenger = passengerOf(world, hand);
  let on: { id: string; act: Act; for: number; touches: number } | null = null;
  return (ride, dt) => {
    const { hands, quests } = ride;
    const { talk } = world.services;
    if (quests.current || seenOf(ride).isHolding || ride.remaining < AT_THE_END) {
      on = null;
      return passenger(ride, dt);
    }
    // Whatever goes out of the picture is gone: following it would turn the head, and the wagon goes where somebody looks.
    if (on && !hands.held && !isInPicture("grip" in on.act ? hands.pointOf(on.act.grip) : on.act.do === "shine" ? on.act.at : ahead, hands.camera)) {
      on = null;
      return hand.lookAhead();
    }
    if (on) {
      on.for += dt;
      if (on.act.do === "shine") {
        if (on.for < LOOKS_FOR || (ride.told.isRemark(talk.line) && on.for < GIVES_UP * 2)) return hand.do(on.act, dt, hands);
      } else if (hands.touches === on.touches && on.for < GIVES_UP && "grip" in on.act && on.act.grip.enabled) return hand.do(on.act, dt, hands);
      if ("grip" in on.act && on.for >= GIVES_UP && hands.touches === on.touches && hands.hovered === on.act.grip) onMissed?.(on.act.grip);
      on = null;
      return hand.lookAhead();
    }
    const next = newThing(ride, isKnown);
    if (!next) return passenger(ride, dt);
    isKnown.add(next.id);
    on = { ...next, for: 0, touches: hands.touches };
  };
}
const ahead = new Vector3();
/** The nearest that is in the picture and hasn't been tried. */
function newThing({ hands, z }: Ride, isKnown: ReadonlySet<string>): { id: string; act: Act } | undefined {
  const { states } = hands as unknown as { states: Map<Grip, unknown> };
  const grips = [...states.keys()].filter(({ enabled, id, owner }) => enabled && owner !== undefined && id !== TELEVISION).map((grip) => ({ id: grip.id, at: hands.pointOf(grip), within: grip.within ?? hands.reach, act: { do: "press", grip } as Act }));
  const read = [...hands.readables()].filter(({ isOutside }) => !isOutside).map(({ at }) => ({ id: `read ${at.toArray().map((value) => value.toFixed(1)).join()}`, at, within: TRIES.within, act: { do: "shine", at } as Act }));
  return [...grips, ...read].filter(({ id, at, within }) => !isKnown.has(id) && z - at.z < within && isInPicture(at, hands.camera)).sort((one, other) => other.at.z - one.at.z)[0];
}

/** Plays a ride until it is over. `each` is told after every picture. */
export async function play(world: World, ride: Ride, player: Player, { seconds: most = 600, each, hand = pointerOf(world), onMissed }: { seconds?: number; each?: () => void; hand?: Hand; onMissed?: (grip: Grip) => void } = {}): Promise<Played> {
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
  const isWilling = player === "does it" || player === "tries everything";
  const passenger = player === "tries everything" ? curiousOf(world, hand, { onMissed }) : passengerOf(world, hand);
  const inHand = seenOf(ride);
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
    readsFor = isHeldUp(ride) || button || (!isWilling && inHand.isHolding) ? readsFor + PICTURE : 0;
    if (readsFor > READS_FOR) button ? button.click() : tap(world, "pause");
    if (ride.speed === 0 && picture % 15 === 0 && !isWilling && (player === "hurries on" || !now)) tap(world, "go");
    if (player === "presses anywhere" && seconds < PRESSES_FOR) {
      if (Math.random() < 0.2) world.point(Math.random() * 2 - 1, Math.random() * 2 - 1);
      if (Math.random() < 0.12) input.held.has("press") ? input.release("press") : input.press("press");
    } else if (isWilling || player === "presses anywhere") passenger(ride, PICTURE);
    else if (player === "touches the wrong thing" && now) {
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
    .filter((grip) => grip.enabled && grip.verb === "press" && grip.id !== TELEVISION && !hands.breathing.includes(grip) && !(act && "grip" in act && act.grip === grip))
    .map((grip) => line.toWorld(hands.pointOf(grip)).project(hands.camera))
    .find(({ x, y, z }) => Math.abs(x) < 0.9 && Math.abs(y) < 0.9 && z < 1);
}
export function tap({ services: { input } }: World, action: "go" | "pause"): void {
  input.press(action);
  input.release(action);
}
/** The last button of whatever page is open over the game: that is how all of them are left. */
export function wayOut(): HTMLButtonElement | undefined {
  return [...document.querySelectorAll<HTMLButtonElement>("dialog button")].filter((button) => !button.disabled && !button.closest("[hidden]")).at(-1);
}
