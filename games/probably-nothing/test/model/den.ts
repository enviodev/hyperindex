import * as THREE from "three";
import { CARDS } from "../../src/collapse/cards.ts";
import type { NextBox, StoryRide, Verdict } from "../../src/play/machines/next-box.ts";
import type { BeatId } from "../../src/ride/good-ending/den-beats.ts";
import { ROW } from "../../src/ride/outside.ts";
import type { Ride } from "../../src/ride/ride.ts";
import type { Caller } from "../../src/story/script.ts";
import { MORNING, VERDICT } from "../../src/story/script.ts";
import { PAGES } from "../../src/story/pages.ts";
import { line } from "../../src/world/line.ts";
import { keysOf, pointerOf, tapKey } from "./hands-of.ts";
import { passengerOf } from "./play.ts";
import { PICTURE, SCREENS, type World } from "./world.ts";

// The end of the game from the wagon that stands to the last word, looked at 60 times a second.

/** Seconds from one look to the next, for whoever has the time. */
const EACH_LOOK = 1 / 60;
/** Metres before the den from which it is played. */
const FROM = 6;
/** Seconds between two things that begin by themselves. */
export const APART = 2;
/** Halves of the picture up to which the paper with what to do may go: it hangs a little askew, and nothing is written along its lower edge. */
const SLIP_IN_PICTURE = 1.1;
/** Seconds in which the view can turn from one thing to the next, and the halves of the picture that the next is in after that. */
const TURNS_FOR = 3.4;
const IN_PICTURE = 0.86;

/** Seconds into a beat after which somebody leaves, and for which they listen in their room, a piece at a time. GM-9 helps at the box after 25. */
const LEAVES_AFTER = 1;
const [LISTENS_FOR, LISTENS_EVERY] = [30, 0.1];

export interface Watched {
  /** Seconds from one look to the next. */
  look?: number;
  cards?: number;
  helps?: Caller | null;
  screen?: keyof typeof SCREENS;
  isStill?: boolean;
  isByKeys?: boolean;
  /** What they do at the question. Null: nothing at all. */
  says?: Verdict | null;
  /** They leave GM-9 to put something in, too. */
  onlyLooks?: boolean;
  /** The thing that they put in the last time. They have been here before, and can go on with GO. */
  putBefore?: StoryRide;
  /** What somebody else wants of the den: told in every picture, with the seconds since the beat began. */
  meddles?: (ride: Ride, beat: BeatId, since: number) => void;
}
export interface Den {
  /** From where the wagon stands to the end. */
  seconds: number;
  beats: { id: BeatId; at: number }[];
  /** All that began, and the beat in which it did. */
  began: { what: string; beat: BeatId; at: number }[];
  /** Seconds of each beat, once the view has had time to turn, in which its subject wasn't in the picture. */
  unseen: Partial<Record<BeatId | "slip", number>>;
  /** Seconds in one go, at most, in which nothing was heard, moved, or was the player's turn. */
  longestStill: number;
  verdict: Verdict | null;
  put: string | null;
  /** What is in the player's box in the end. */
  inBox: string[];
}

/** What each beat may begin, as it is heard and seen. Lines are by their words. */
const said = (lines: readonly (readonly [string, string])[]) => lines.map(([, text]) => text);
const MAY: Record<BeatId, readonly string[]> = {
  arrives: [], asked: ["slip", ...said([...MORNING.whistle, ...MORNING.pullsIt])], answered: [], friend: [], ownBox: ["slip", "The next box is still empty. Anybody in the world may use it.", "Put one thing in the square hole.", ...said(MORNING.shallI)],
  so: [PAGES.morning!.so], giant: ["the tenth box", ...said([...MORNING.itsNothing, ...MORNING.lampOnBoxes])], sun: said(MORNING.last), helped: ["the card of the helped", ...said(MORNING.reply)], board: ["the board"], cards: ["the cards"],
  row: [MORNING.real[0]![1], MORNING.goodbye[0]![1]], question: [MORNING.goodbye.at(-1)![1], "the labels"], verdict: [VERDICT.unsaid[1]], said: [VERDICT.nothing[1], VERDICT.something[1]],
};
/** What is there to be looked at, in whatever beat. The tenth box is a part of the giant's film. */
const SHOWS = ["slip", "the board", "the cards", "the card of the helped", "the labels"];
/** Beats that answer what the player has just done, so they may come as soon as they like. */
const ANSWERS = new Set<BeatId>(["answered", "so", "said", "verdict"]);

interface EndingSeen {
  isHere: boolean;
  beat: BeatId;
  boardUp: number;
  nextBox: NextBox;
  cards: THREE.InstancedMesh;
  areCardsWanted: boolean;
  isBoardWanted: boolean;
  people: { isCardWanted: boolean; group: THREE.Group };
}
const pointIn = (z: number, x: number, y: number, along: number) => new THREE.Vector3(x, y, z + along);
/** Where the subject of a beat is. What the film leads the view to is judged by itself. */
const PLACE: Partial<Record<BeatId, (z: number) => THREE.Vector3>> = {
  ownBox: (z) => pointIn(z, ROW.x - 1.05, 0.85, ROW.z + 1.3), so: (z) => pointIn(z, ROW.x, 1.2, ROW.z), board: (z) => pointIn(z, 4.2, 1.9, -21.4), row: (z) => pointIn(z, ROW.x - 1.2, 1.3, ROW.z),
  verdict: (z) => pointIn(z, ROW.x, 0.8, ROW.z + 0.35), said: (z) => pointIn(z, ROW.x, 0.95, ROW.z + 0.35),
};

export async function watchDen(world: World, { look = EACH_LOOK, cards = 0, helps = null, screen = "computer", isStill = false, isByKeys = false, says = "nothing", onlyLooks = false, putBefore, meddles }: Watched): Promise<Den> {
  world.startAgain({ size: SCREENS[screen], save: { cards: CARDS.slice(0, cards).map(({ id }) => id), completed: ["genesis"], keepsakes: ["genesis"], helps, read: 0, put: putBefore ?? null, finished: putBefore !== undefined } });
  world.services.gfx.reducedMotion = isStill;
  const ride = await world.ride("morning");
  ride.skipTo(FROM);
  let isOver = false;
  ride.onDone = () => (isOver = true);
  const hand = isByKeys ? keysOf(world) : pointerOf(world);
  const passenger = passengerOf(world, hand);
  const ending = ride.ending as unknown as EndingSeen;
  const { slip } = ride as unknown as { slip: { isWanted: boolean; sheet: THREE.Object3D } };
  let [start, wasSlip, labels, stillFor, longestStill] = [-1, false, false, 0, 0];
  const beats: Den["beats"] = [];
  const began: Den["began"] = [];
  const unseen: Den["unseen"] = {};
  let was = { spoken: 0, sounds: 0, board: false, cards: false, helped: false, tenth: false, camera: new THREE.Quaternion(), places: "" };
  for (let s = 0; !isOver && s < 300; s += look) {
    await world.step(ride, look);
    if (start < 0 && ending.isHere) [start, was.spoken, was.sounds] = [world.second, world.spoken.length, world.sounds.length];
    const { beat } = ending;
    const at = world.second - start;
    const isTurn = beat === "ownBox" || beat === "asked" || beat === "verdict";
    if (beat === "verdict" && says !== null && ending.nextBox.labels[0]!.enabled) sayIt(look, ride, ending, says, hand, isByKeys);
    else if (beat === "verdict" || (onlyLooks && start >= 0)) hand.rest();
    else passenger(ride, look);
    if (start < 0) continue;
    if (beats.at(-1)?.id !== beat) beats.push({ id: beat, at });
    const since = at - beats.at(-1)!.at;
    meddles?.(ride, beat, since);
    const begins = (what: string) => began.push({ what, beat, at });
    for (const { line: [, text] } of world.spoken.slice(was.spoken)) begins(text);
    if (slip.isWanted && !wasSlip) begins("slip");
    wasSlip = slip.isWanted;
    const now = { board: ending.isBoardWanted, cards: ending.areCardsWanted, helped: ending.people.isCardWanted, tenth: ending.nextBox.tenth.visible };
    if (now.board && !was.board) begins("the board");
    if (now.cards && !was.cards) begins("the cards");
    if (now.helped && !was.helped) begins("the card of the helped");
    if (now.tenth && !was.tenth) begins("the tenth box");
    const areLabels = ending.nextBox.labels[0]!.object.visible;
    if (areLabels && !labels) begins("the labels");
    labels = areLabels;
    // Whether anything is going on at all.
    const camera = ride.camera.quaternion.clone();
    const isHeard = world.services.talk.busy || world.sounds.slice(was.sounds).some(({ name }) => !["setCart", "ratchet", "outdoors", "setRoom", "strike", "hit"].includes(name));
    const places = placesOf(ride);
    stillFor = isHeard || isTurn || camera.angleTo(was.camera) > THREE.MathUtils.degToRad(1) * look || places !== was.places ? 0 : stillFor + look;
    longestStill = Math.max(longestStill, stillFor);
    was = { ...now, spoken: world.spoken.length, sounds: world.sounds.length, camera, places };
    if (beat === "ownBox" && since > TURNS_FOR && slip.isWanted) {
      const { min, max } = new THREE.Box3().setFromObject(slip.sheet);
      const corners = [min, max].map((corner) => line.toWorld(corner).project(world.services.gfx.camera));
      if (corners.some(({ x, y }) => Math.max(Math.abs(x), Math.abs(y)) > SLIP_IN_PICTURE)) unseen.slip = (unseen.slip ?? 0) + look;
    }
    const place = PLACE[beat]?.(ride.tunnel.endZ);
    if (place && since > TURNS_FOR) {
      const { x, y } = line.toWorld(place).project(world.services.gfx.camera);
      if (Math.max(Math.abs(x), Math.abs(y)) > IN_PICTURE) unseen[beat] = (unseen[beat] ?? 0) + look;
    }
  }
  // It is told a picture or two after the first word that a beat is another one.
  for (const one of began) {
    const next = beats.find(({ at }) => at > one.at && at - one.at < 0.1);
    if (next && !MAY[one.beat].includes(one.what)) one.beat = next.id;
  }
  const { verdict, put } = world.services.save.data;
  const inBox = ending.nextBox.offers.filter(({ object }) => object.parent !== ending.nextBox.group).map(({ id }) => id);
  ride.dispose();
  return { seconds: world.second - start, beats, began, unseen, longestStill, verdict, put, inBox };
}
/** The hand and the head of the giant and its boxes, to the centimetre: whatever of them moves is something to see. */
function placesOf({ scene }: Ride): string {
  const places: string[] = [];
  for (const name of ["neck", "wrist 1", "wrist -1", "next box"]) {
    const found = scene.getObjectByName(name);
    if (found) places.push(found.getWorldPosition(new THREE.Vector3()).toArray().map((metres) => metres.toFixed(2)).join());
  }
  return places.join(" ");
}
function sayIt(look: number, ride: Ride, { nextBox }: EndingSeen, says: Verdict, hand: ReturnType<typeof keysOf>, isByKeys: boolean): void {
  const grip = nextBox.labels.find(({ id }) => id === `verdict-${says}`)!;
  if (!isByKeys) return hand.do({ do: "carry", grip, to: nextBox.sockets.find(({ id }) => id === "verdict")! }, look, ride.hands);
  // The light goes there, and one key does it.
  if (ride.hands.hovered === grip) return tapKey("KeyE");
  hand.do({ do: "shine", at: ride.hands.pointOf(grip) }, look, ride.hands);
}

/** What is wrong with it. */
export function wrongIn({ began, beats, unseen, longestStill }: Den): string[] {
  const wrong = began.filter(({ what, beat }) => !MAY[beat].includes(what)).map(({ what, beat }) => `"${what}" began in the beat "${beat}"`);
  const firsts = beats.flatMap(({ id }) => began.filter(({ beat }) => beat === id).slice(0, 1));
  for (const [i, { what, at, beat }] of firsts.entries()) {
    const before = firsts[i - 1];
    if (before && !ANSWERS.has(beat) && at - before.at < APART) wrong.push(`"${what}" began ${(at - before.at).toFixed(2)} s after "${before.what}"`);
  }
  const shown = began.filter(({ what }) => SHOWS.includes(what));
  for (const [i, { what, at }] of shown.entries()) if (i > 0 && at - shown[i - 1]!.at < APART) wrong.push(`"${what}" is seen ${(at - shown[i - 1]!.at).toFixed(2)} s after "${shown[i - 1]!.what}"`);
  for (const [i, { id }] of beats.entries()) if (beats.findIndex((beat) => beat.id === id) !== i) wrong.push(`the beat "${id}" came twice`);
  for (const [beat, seconds] of Object.entries(unseen)) wrong.push(`the subject of "${beat}" was out of the picture for ${seconds.toFixed(1)} s`);
  if (longestStill > 10) wrong.push(`nothing moved for ${longestStill.toFixed(1)} s`);
  return wrong;
}

/** All that is said in a room to somebody who has left the den in the middle of one of its beats. */
export async function saidAfterLeaving(world: World, beat: BeatId): Promise<string[]> {
  world.startAgain({ size: SCREENS.computer, save: { cards: [CARDS[0]!.id], completed: ["genesis"], keepsakes: ["genesis"], helps: "jar" } });
  const ride = await world.ride("morning");
  ride.skipTo(FROM);
  const hand = pointerOf(world), passenger = passengerOf(world, hand), ending = ride.ending as unknown as EndingSeen;
  let isThereFor = 0;
  for (let s = 0; isThereFor < LEAVES_AFTER; s += PICTURE) {
    if (s > 300) throw new Error(`The den never came to "${beat}".`);
    await world.step(ride, PICTURE);
    const isThere = ending.isHere && ending.beat === beat;
    // It was a short one.
    if (isThereFor > 0 && !isThere) break;
    isThereFor += isThere ? PICTURE : 0;
    if (ending.beat === "verdict" && beat === "said") sayIt(PICTURE, ride, ending, "nothing", hand, false);
    else if (ending.beat !== "verdict" && !isThere) passenger(ride, PICTURE);
    else hand.rest();
  }
  const before = world.spoken.length, { talk } = world.services;
  talk.hush();
  ride.dispose();
  for (let s = 0; s < LISTENS_FOR; s += LISTENS_EVERY) {
    await world.pass(LISTENS_EVERY);
    talk.update(LISTENS_EVERY);
  }
  return world.spoken.slice(before).map(({ line: [, text] }) => `left in "${beat}": ${text}`);
}
