import { CHAPTERS } from "../../shared/chapters.ts";
import type { Cabin } from "../../src/cabin/cabin.ts";
import type { Grip, Hands, Task } from "../../src/play/hands.ts";
import type { Evening } from "./evening.ts";
import type { World } from "./world.ts";
import { type Hand, keysOf, pointerOf, tapKey } from "./hands-of.ts";
import { curiousOf, isHeldUp, isInPicture, NOTICES, passengerOf, taskFor, TELEVISION, wayOut } from "./play.ts";

/** Somebody who spends an evening with the game. Call it once before each picture. */
export type Guest = (evening: Evening, dt: number) => void;

/** Seconds from the end of one thing that somebody does in a room to the next. */
const ACTS_EVERY = 1.5;
/** Seconds that nobody speaks and nothing is lit, after which somebody puts the wooden machine down. */
const PUTS_DOWN_AFTER = 3;
/** Of the pieces on the wooden machine's tray, those that are right. */
const RIGHT = new Set(CHAPTERS.flatMap(({ id, question }) => (question ? [`${id} toy-contract-${question.answer.contract}`, `${id} toy-event-${question.answer.contract}.${question.answer.event}`, `${id} toy-measure-${question.answer.measure}`] : [])));

/** What the room keeps to itself and somebody in it can see. */
interface RoomSeen {
  hands: Hands;
  toyHands: Hands;
  machine: { isHeld: boolean } | null;
  isTakenUp: boolean;
  dark: { isReading: boolean; list: { newest: Parameters<Hands["shineAt"]>[0] | null } } | null;
}
const seenOf = (room: Cabin) => room as unknown as RoomSeen;
/** Stops for nothing: whatever is lit, and nothing else. `keys` is somebody without a pointer. */
export function plainGuest({ keys = false }: { keys?: boolean } = {}): Guest {
  return guestWho({ keys, onRides: passengerOf });
}
function guestWho({ keys, onRides }: { keys: boolean; onRides: (world: World, hand: Hand) => ReturnType<typeof passengerOf> }): Guest {
  let hand: Hand | null = null;
  let ride: ReturnType<typeof passengerOf> | null = null;
  let [sinceAct, quiet, litFor] = [0, 0, 0];
  let lastLit: Grip | undefined;
  let busyWith: { task: Task; hands: Hands; left: number } | null = null;
  return (evening, dt) => {
    const { world, room } = evening;
    hand ??= keys ? keysOf(world) : pointerOf(world);
    ride ??= onRides(world, hand);
    if (evening.ride) return ride(evening.ride, dt);
    if (!room) return;
    const { talk } = world.services;
    sinceAct += dt;
    const { machine, hands: ofRoom, toyHands, dark } = seenOf(room);
    const isAtMachine = machine?.isHeld === true;
    const hands = isAtMachine ? toyHands : ofRoom;
    if (busyWith) {
      busyWith.left -= dt;
      if (busyWith.left > 0 && busyWith.hands === hands && hands.breathing.includes(busyWith.task.grip)) return hand.do(busyWith.task, dt, hands);
      busyWith = null;
      sinceAct = 0;
      hand.lookAhead();
    }
    const word = dark?.isReading ? dark.list.newest : null;
    if (word) hands.shineAt(word, dt);
    const chapter = CHAPTERS.find(({ id }) => id !== "dyor" && !world.services.save.data.completed.includes(id))?.id;
    const lit = hands.breathing.find(({ id }) => RIGHT.has(`${chapter} ${id}`)) ?? hands.breathing[0];
    quiet = talk.busy || lit ? 0 : quiet + dt;
    litFor = lit === lastLit ? litFor + dt : 0;
    lastLit = lit;
    if (sinceAct < ACTS_EVERY || hands.isHelping) return;
    if (!lit) {
      if (isAtMachine && quiet > PUTS_DOWN_AFTER && world.services.save.data.answered.includes(chapter!)) keys ? tapKey("Escape") : room.putToyDown();
      return;
    }
    if (litFor < (isAtMachine ? NOTICES.machine : NOTICES.room)) return;
    const task = taskFor(lit);
    // On a shelf, and lit to be seen by the lamp.
    if (!task) return hands.shineAt(hands.pointOf(lit), dt);
    sinceAct = 0;
    // The pieces on the tray are numbered for whoever has a keyboard.
    const number = keys && isAtMachine && /^toy-\w+-(?:\d+\.)?(\d)$/.exec(lit.id)?.[1];
    if (number) tapKey(`Digit${Number(number) + 1}`);
    else busyWith = { task, hands, left: 8 };
  };
}

/** Seconds that somebody looks at what they have just touched, or at a page that has come up. */
const LOOKS_FOR = 2.5;
const GIVES_UP = 6;
/** The way on, which is what everybody else does too, and the settings. */
const NOT_NEW = new Set([TELEVISION, "door", "toy"]);
/** Looks once at each new thing and touches it, once, and puts away whatever comes of it. Otherwise the same as somebody who stops for nothing. */
export function curiousGuest(): Guest {
  const isKnown = new Set<string>();
  const plain = guestWho({ keys: false, onRides: (world, hand) => curiousOf(world, hand, { isKnown }) });
  let hand: Hand | null = null;
  let on: { task: Task; for: number; touches: number } | null = null;
  let busyFor = 0;
  return (evening, dt) => {
    const { world, room } = evening;
    hand ??= pointerOf(world);
    const button = wayOut();
    const isTakenUp = button !== undefined || (evening.ride !== null && isHeldUp(evening.ride)) || (room !== null && seenOf(room).isTakenUp && !seenOf(room).machine?.isHeld);
    busyFor = isTakenUp ? busyFor + dt : 0;
    if (isTakenUp) {
      if (busyFor < LOOKS_FOR) return;
      busyFor = 0;
      on = null;
      return button ? button.click() : tapKey("Escape");
    }
    if (!room || seenOf(room).machine?.isHeld || seenOf(room).dark) return plain(evening, dt);
    const { hands } = seenOf(room);
    if (on) {
      on.for += dt;
      if (hands.touches === on.touches && on.for < GIVES_UP && on.task.grip.enabled) return hand.do(on.task, dt, hands);
      if (hands.held) return hand.do(on.task, dt, hands);
      on = null;
      return hand.lookAhead();
    }
    const { states } = hands as unknown as { states: Map<Grip, unknown> };
    const next = [...states.keys()].find((grip) => grip.enabled && !NOT_NEW.has(grip.id) && !hands.breathing.includes(grip) && !isKnown.has(`room ${grip.id}`) && isInPicture(hands.pointOf(grip), hands.camera));
    if (!next || world.services.talk.busy) return plain(evening, dt);
    isKnown.add(`room ${next.id}`);
    on = { task: taskFor(next) ?? ({ do: "press", grip: next } as Task), for: 0, touches: hands.touches };
  };
}
