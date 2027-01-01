import { type Fork, FORKS } from "../collapse/forks.ts";
import { jobsFor } from "../play/jobs/index.ts";
import { LITTLE_INTO, littlePlace } from "../play/little-things.ts";
import { type Spot, spotsFor, THE_BALL, TOY_RADIUS } from "../play/loose.ts";
import { TRAY } from "../play/machines/tray.ts";
import { BIG_SWITCH, TEMPTING_INTO } from "../play/temptations/where.ts";
import { RIDE_NOTES } from "../story/notes.ts";
import { ENVELOPES } from "../story/script.ts";
import { MASK_STOP } from "../toys/where.ts";
import { type RideId, RIDES } from "../together/rides.ts";
import { sunnySide } from "../world/daylight-hours.ts";
import { HALL_LENGTH } from "../world/hall-light.ts";
import { type Bay, bayZ, isAmong, SCENE_BAYS, SHELF_X } from "../world/hall-plan.ts";
import { STYLES } from "../world/looks.ts";
import { MIRROR_INTO } from "./dressing-up.ts";
import { LOOKS, QUIET_RIDES } from "./looks-of-rides.ts";
import { lyingHalls, LIES } from "./lying-toys.ts";
import { roomHalls } from "./rooms/index.ts";
import { sightSpots } from "./sights/index.ts";
import { stopsOf } from "./stops.ts";
import { shopsAt } from "./street.ts";
import type { Tale } from "./tale.ts";

/** Metres. */
export type Span = readonly [from: number, to: number];
/** `0` is the line in the middle. What is there may reach over both sides. */
export type Side = -1 | 0 | 1;
export type Kind =
  /** One of src/ride/sights. */
  | "scene"
  /** What there is to do, in the hall that the wagon stops in. */
  | "job"
  /** The last metres before it. */
  | "approach"
  /** What is better left alone. */
  | "temptation"
  /** A toy that somebody forgot, to take home. */
  | "artifact"
  /** Something small that is funny when it is touched. */
  | "little"
  | "room"
  | "mirror"
  | "street"
  | "envelope"
  /** One of `NEW_THINGS`. */
  | "newThing"
  | "looseToy"
  /** On the wall, or a note on a stick. */
  | "print";

/** What somebody has for themselves. */
export interface Entry {
  owner: string;
  kind: Kind;
  hall: number;
  side: Side;
  /** Into the hall. */
  into: Span;
  /** From the middle of the line to its side. In the middle, to the right. */
  x: Span;
  /** From the floor. */
  y: Span;
  /** What everybody else keeps out of because of it: the whole hall, its side of it, or no more than its place. */
  needs: "hall" | "side" | "spot";
  /** It moves or sounds without having been touched, so it asks `ride.attention` first. */
  asks: boolean;
  /** It is made of light alone, so it stands in nobody's way. It is only to be seen, and test/model/hall-book.check.ts looks from the seat whether it is. */
  isLight: boolean;
  /** False: the place is kept for it, and nobody has put it there yet. */
  isBuilt: boolean;
}

const around = (middle: number, before: number, after = before): Span => [middle - before, middle + after];

// ---- What is new ----

/** What was agreed on for a hall. It is written here before anybody builds it. Whoever does sets `isBuilt`, and names its group in the scene after `what`, by which test/model/hall-book.check.ts finds it. */
export interface NewThing extends Pick<Entry, "hall" | "side" | "into" | "x" | "y"> {
  what: string;
  /** Whether life, loose toys and the rest keep out of its side once it is there. */
  needs?: "side" | "spot";
  asks?: true;
  isBuilt?: true;
  isLight?: true;
  /** It comes on ride after ride, so nobody has to meet each of them. */
  isCommon?: true;
  /** The print that hangs there already is a part of it. */
  withPrint?: true;
  /** Where the wagon may be when it begins, in halls from the start: at the first moment there at which nobody speaks and all of it will be seen. On a phone that is hardly longer than a moment. */
  begins?: Span;
}

/** Halls that are sad, and where nobody laughs. */
export const SAD: Partial<Record<RideId, readonly number[]>> = { peg: [6, 7], halt: [4, 7] };
/** Metres from the middle of the line from which one is outside. */
const OUTSIDE = 3.25;

/** From the wall into the room, for a card that hangs there. */
const card = (hall: number, side: -1 | 1, bay: number, wall: number) => ({ what: "a card from Grandad", hall, side, into: [bayZ(bay) - 0.2, bayZ(bay) + 1.6], x: [wall - 0.2, wall], y: [1.2, 2.5], needs: "spot", withPrint: true, isBuilt: true }) satisfies NewThing;
/** A yellow ruler on two hooks over the shelves, a wooden snail on it, and a paper moon at its far end. */
const snail = (hall: number, side: -1 | 1, from: number, wall: number) => ({ what: "the snail with the rocket", hall, side, into: [from, from + 2.8], x: [wall - 0.75, wall], y: [2.2, 3], needs: "spot" }) satisfies NewThing;
/** Before the shelves, and never nearer to the wagon than 1.5 m. */
const plant = (hall: number, side: -1 | 1, from: number, tall: number) => ({ what: "the plant that they say is dead", hall, side, into: [from, from + 0.9], x: [1.6, 2.35], y: [0, tall] }) satisfies NewThing;
const tower = (hall: number, side: -1 | 1, into: number, duck: string) => ({ what: `a tower of blocks with a ${duck} duck`, hall, side, into: around(into, 0.4), x: [1.35, 1.85], y: [0, 1.8] }) satisfies NewThing;
/** Drawn in a beam by its specks. `x`, `y` and `into` are its middle, on the way of the light. */
const DUST = 0.95;
const dust = (hall: number, side: -1 | 1, what: string, { x, y, into }: Record<"x" | "y" | "into", number>) => ({ what: `${what} in the dust`, hall, side, into: around(into, DUST / 2), x: around(x, DUST / 2), y: around(y, DUST / 2), needs: "spot", asks: true, isLight: true }) satisfies NewThing;

/** On a string from wall to wall, so high that nobody on the wagon touches it. */
const washing = (hall: number, into: number) => ({ what: "washing over the line", hall, side: 0, into: around(into, 0.25), x: [-1.2, 1.2], y: [2.3, 3.3], needs: "spot", asks: true, isBuilt: true, isCommon: true }) satisfies NewThing;

/** At most one in a hall, none where there is a job to do, and none where it is sad. In the first hall of a ride it stands past 7 m, for the first line is said there. Whoever wants another place changes it here first, and test/hall-book.test.ts says whether it is free. */
export const NEW_THINGS: Record<RideId, readonly NewThing[]> = {
  genesis: [
    plant(0, -1, 7.4, 0.9),
    { what: "the red ball", hall: 1, side: 1, into: [2.3, 2.7], x: [0.9, 1.3], y: [0, 0.4], needs: "spot", isBuilt: true },
    card(6, -1, 2, 3.13),
    // Between the hole at its end and the print, which goes to hall 6.
    snail(7, 1, 2.4, 3.13),
  ],
  dao: [washing(3, 8.5), card(5, -1, 2, 3.13)],
  kitties: [plant(1, -1, 5.9, 1), { ...snail(6, 1, 2.1, 3.24), what: "the snail, and its launch", asks: true }],
  defi: [
    // Ines's envelope lies on the left.
    tower(0, 1, 7.5, "red"),
    card(1, -1, 2, 3.2),
  ],
  jpegs: [card(2, -1, 2, 3.02), { what: "sixteen pictures in a row, and a duck", hall: 3, side: -1, into: [2.9, 8.8], x: [1.15, 1.55], y: [0, 0.6] }, washing(4, 8.5)],
  peg: [washing(2, 8.5), washing(4, 4.5)],
  merge: [
    // It stands between two of the computers.
    plant(1, -1, 5.9, 1.4),
    // Over one of them.
    { ...snail(2, -1, 2.1, 3.24), what: "the snail with a plaster" },
    // It takes 3 s, for on an upright phone the hole is in the picture no longer than that.
    { what: "something large goes past the sun", hall: 3, side: -1, into: [8.3, 9.6], x: [OUTSIDE, 3.6], y: [1.7, 3.2], needs: "spot", asks: true, isLight: true, begins: [2.35, 2.5] },
    washing(4, 9.5),
  ],
  halt: [card(2, 1, 3, 3.2), washing(5, 10.5)],
  weekend: [snail(2, -1, 4.8, 3.13), washing(6, 4.5)],
  letters: [
    { what: "a duck that moves when nobody looks", hall: 0, side: 1, into: [4.7, 11.3], x: [1.5, 2.5], y: [0, 0.4], asks: true },
    card(2, -1, 2, 2.9),
    { what: "the tag YOU", hall: 6, side: -1, into: [bayZ(2) - 1, bayZ(4) + 1], x: [SHELF_X - 0.45, SHELF_X + 0.2], y: [1, 2.1], needs: "spot" },
  ],
  head: [
    card(0, -1, 3, 3.13),
    { ...dust(3, 1, "an egg", { x: 1.2, y: 0.83, into: 6.6 }), isBuilt: true },
    plant(6, -1, 7.4, 2.1),
  ],
  locks: [snail(3, 1, 5.2, 3.13), washing(4, 8.5)],
  morning: [
    tower(3, -1, 6.5, "yellow"),
    { ...snail(5, 1, 5.2, 3.13), what: "the snail on the moon", y: [1.8, 3] },
    // One picture: GM-9 speaks of the card, and the plant is in flower beside it.
    { what: "Grandad's last card, and the plant in flower", hall: 6, side: -1, into: [bayZ(2) - 0.8, 7.9], x: [1.65, 3.13], y: [0, 2.5], withPrint: true },
    // It is there, and not marked as built: `meet` in test/model/attention.ts begins one hall before a thing, and this one is only seen by whoever comes from the start. test/model/dust-pictures.late.ts counts them.
    dust(7, -1, "a duck", { x: 0.9, y: 1.09, into: 6.2 }),
  ],
};

// ---- What there is ----

/** Scenes stand about the middle of their hall, and reach from its wall to beside the track. */
const SCENE = { into: 6.4, before: 2.7, after: 2.6, x: [0.5, 4], y: [-0.5, 4.5] } as const;
/** The few that come closer to the track. */
const SCENE_FROM: Partial<Record<string, number>> = { "halt 1 right": -0.25, "head 5 left": 0.2 };
const TEMPTS = { before: 0.8, after: 0.7, x: [0.65, 3.05], y: [-0.05, 2.4] } as const;
/** The doorman's desk is long, and he sits behind it. */
const TEMPTS_LONGER: Partial<Record<string, number>> = { doorman: 1.7 };
/** The doors behind the clock in locks, right across the line. */
const DOORS = { into: [4.8, 12.4], x: [-3.2, 3.2], y: [0, 3] } as const;
/** Metres from where the wagon stands to the far end of what there is to do: the tray, or a queue behind it. */
const TRAY_ENDS = TRAY.ahead + 0.6;
const LONGER: Partial<Record<string, number>> = { "kitties-envelope": 6.7 };
/** Metres before a job that are empty, so that it is what one looks at. */
const APPROACH = 6;
const LITTLE: Record<string, { into: Span; x: Span }> = { merge: { into: [-1.4, 3.3], x: [-0.45, 0.45] } };
const LITTLE_USUAL = { into: [-0.75, 0.75], x: [-0.75, 0.95] } as const;
/** Either way from the middle of a shop. */
const SHOP = 1.5;
/** Of a note on its stick, which is turned to whoever comes. */
const NOTE = { before: 0.75, after: 0.3, x: [0.85, 2.5], y: [0, 2.5] } as const;
/** The shelf that Ines's envelope lies on. Which one is free is drawn by lot from its box, see `Tunnel.addHall`. */
const ENVELOPE_AT: Partial<Record<string, Bay>> = { defi: { side: -1, bay: 3 }, halt: { side: -1, bay: 1 }, weekend: { side: 1, bay: 4 }, locks: { side: -1, bay: 4 } };
/** Halls with two mugs on the floor, and no print unless there is one as well: `twoMugs` in src/world/looks.ts. */
const MUGS: Partial<Record<string, { hall: number; hasPrint: boolean }>> = { peg: { hall: 2, hasPrint: true }, morning: { hall: 0, hasPrint: false } };
/** Loose toys: enough that there is always one about, and fewer where people lost what they had. */
const LOOSE_TOYS = { usual: 5, quiet: 2 };
const RED_BALL = "the red ball";

const nameOf = (side: Side): string => (side === 0 ? "middle" : side === 1 ? "right" : "left");
const mirrored = ([from, to]: Span): Span => [-to, -from];
/** To the right, in line space. */
const across = ({ side, x }: Pick<Entry, "side" | "x">): Span => (side === -1 ? mirrored(x) : x);

type Given = Pick<Entry, "owner" | "kind" | "hall" | "side" | "into" | "x"> & Partial<Entry>;
const entry = (given: Given): Entry => ({ y: [0, 3], needs: "hall", asks: false, isLight: false, isBuilt: true, ...given });

/** The bay that a note gets, or a print, as `Tunnel` gives them out: a scene, a print and the arches of a place come first. */
function noteBay(look: RideId, hall: number, given: number | undefined, scenes: readonly Entry[]): Bay | undefined {
  const { style: id } = LOOKS[look];
  const style = STYLES[id];
  const sunny = sunnySide(look);
  const taken = [...style.keptBays(hall), ...scenes.filter((scene) => scene.hall === hall && scene.side !== 0).flatMap(({ side }) => SCENE_BAYS.map((bay): Bay => ({ side: side as -1 | 1, bay })))];
  return [...(given === undefined ? [] : [[given]]), [2, 3], [4, 1], [0]].flatMap((bays) => ([-sunny, sunny] as (-1 | 1)[]).flatMap((side) => bays.map((bay): Bay => ({ side, bay })))).find((bay) => !isAmong(taken, bay) && !style.clearBays.includes(bay.bay));
}
/** Metres from the middle of the line to the wall. */
const wallOf = (look: RideId): number => STYLES[LOOKS[look].style].wall;

export interface BookOptions {
  /** Another story among the same scenes. Nothing on it tempts anybody. */
  tale?: Tale | undefined;
  /** Of the boxes that the ride goes through. The loose toys lie where these say, and are left out without them. */
  hashes?: readonly string[];
}
const books = new Map<RideId, readonly Entry[]>();
const isRide = (look: string): look is RideId => (RIDES as readonly string[]).includes(look);
/**
 * Everything that has a place on a ride, by hall. It is worked out from the tables that say where things are, so whatever is moved there is moved
 * here. A short line of another day has none of it, so its book is empty.
 */
export function bookOf(look: string, { tale, hashes }: BookOptions = {}): readonly Entry[] {
  if (!isRide(look)) return hashes ? looseIn(look, [], hashes) : [];
  const known = tale ? undefined : books.get(look);
  const book = known ?? withoutToys(look, tale);
  if (!tale) books.set(look, book);
  return hashes ? inOrder([...book, ...looseIn(look, book, hashes, tale)]) : book;
}
const inOrder = (entries: Entry[]): Entry[] => entries.sort((one, other) => one.hall - other.hall || one.into[0] - other.into[0]);

function withoutToys(look: RideId, tale: Tale | undefined): readonly Entry[] {
  const scenes = scenesOf(look, tale);
  const book = [...scenes, ...jobsOf(look, tale), ...printsOf(look, scenes, tale !== undefined)];
  for (const hall of roomHalls(look)) book.push(entry({ owner: "the day of the market", kind: "room", hall, side: 0, into: [0, HALL_LENGTH], x: [-4, 4], y: [0, 5] }));
  for (const hall of lyingHalls(look)) book.push(entry({ owner: "a forgotten toy", kind: "artifact", hall, side: LIES.side, into: around(LIES.into, 0.55), x: around(LIES.x, 0.55), y: [-0.05, 1.7] }));
  if (look === MASK_STOP.ride) book.push(entry({ owner: "the mirror", kind: "mirror", hall: MASK_STOP.hall, side: 0, into: around(MIRROR_INTO * HALL_LENGTH, 0.4, 0.9), x: [-1.75, 1.75] }));
  if (look === "head") for (const z of shopsAt()) {
    const hall = Math.floor(-z / HALL_LENGTH);
    book.push(entry({ owner: "a shop", kind: "street", hall, side: 1, into: around(-z - hall * HALL_LENGTH, SHOP), x: [0.8, 3.1] }));
  }
  if (tale) return inOrder(book);

  for (const [card, into] of Object.entries(TEMPTING_INTO)) {
    const fork: Fork | null = FORKS[card as keyof typeof TEMPTING_INTO];
    if (fork && "ride" in fork && fork.ride === look) book.push(tempting(card, fork.hall, into));
  }
  if (look === "merge") book.push(tempting("the big switch", BIG_SWITCH.hall, BIG_SWITCH.into));
  if (look === "locks") book.push(entry({ owner: "the polite doors", kind: "temptation", hall: FORKS.snooze.hall, side: 0, ...DOORS }));
  const little = littlePlace(look);
  if (little) {
    const { into, x } = LITTLE[look] ?? LITTLE_USUAL;
    book.push(entry({ owner: "a little thing", kind: "little", hall: little.hall, side: little.side, into: [LITTLE_INTO + into[0], LITTLE_INTO + into[1]], x: [little.x + x[0], little.x + x[1]], y: [-0.05, 1] }));
  }
  const lies = ENVELOPE_AT[look];
  if (lies) book.push(entry({ owner: "Ines's envelope", kind: "envelope", hall: ENVELOPES[look as keyof typeof ENVELOPES]!.hall, side: lies.side, into: around(bayZ(lies.bay), 0.35), x: [SHELF_X - 0.35, SHELF_X + 0.2], y: [1.2, 1.8], needs: "spot" }));
  for (const { what, begins: _begins, withPrint: _withPrint, isCommon: _isCommon, ...place } of NEW_THINGS[look]) book.push({ owner: what, kind: "newThing", needs: "side", asks: false, isLight: false, isBuilt: false, ...place });
  return inOrder(book);
}
const tempting = (owner: string, hall: number, into: number): Entry => entry({ owner, kind: "temptation", hall, side: 1, into: around(into, TEMPTS.before, TEMPTS_LONGER[owner] ?? TEMPTS.after), x: TEMPTS.x, y: TEMPTS.y });

/** One for each hall that a scene goes through. */
function scenesOf(look: RideId, tale: Tale | undefined): Entry[] {
  return [...sightSpots(look, tale), ...(tale?.end ? [tale.end.scene] : [])].flatMap(({ hall: first, halls = 1, side, into = SCENE.into }) => Array.from({ length: halls }, (_, i) => {
    const hall = first + i;
    return entry({ owner: "a scene", kind: "scene", hall, side, into: halls > 1 ? [i === 0 ? -0.5 : 0, HALL_LENGTH] : around(into, SCENE.before, SCENE.after), x: [SCENE_FROM[`${look} ${hall} ${nameOf(side)}`] ?? SCENE.x[0], SCENE.x[1]], y: SCENE.y, needs: "side" });
  }));
}
/** The tray hangs over the line before the wagon. In the hall before that nothing stands in the last metres. */
function jobsOf(look: RideId, tale: Tale | undefined): Entry[] {
  return (tale?.jobs ?? jobsFor(look).map((make) => make())).flatMap(({ id, claims: [first, last], stopAt }) => Array.from({ length: last - first + 1 }, (_, i) => {
    const hall = first + i;
    if (stopAt === null) return entry({ owner: id, kind: "job", hall, side: 0, into: [0, HALL_LENGTH], x: [-2, 2] });
    const stop = -stopAt - hall * HALL_LENGTH;
    if (hall < last) return entry({ owner: `the way to ${id}`, kind: "approach", hall, side: 0, into: [Math.min(HALL_LENGTH, stop - APPROACH), HALL_LENGTH], x: [-3, 3] });
    return entry({ owner: id, kind: "job", hall, side: 0, into: [stop, stop + (LONGER[id] ?? TRAY_ENDS)], x: [-TRAY.width / 2 - 0.05, TRAY.width / 2 + 0.05] });
  }));
}
function printsOf(look: RideId, scenes: readonly Entry[], isAnotherStory: boolean): Entry[] {
  const wall = wallOf(look);
  const { style } = LOOKS[look];
  const notes = RIDE_NOTES[look as keyof typeof RIDE_NOTES] ?? [];
  const noted = notes.flatMap(({ hall, bay: given, note: { title } }) => {
    const bay = noteBay(look, hall, given, scenes);
    return bay ? [entry({ owner: `the note ${title}`, kind: "print", hall, side: bay.side, into: around(bayZ(bay.bay), NOTE.before, NOTE.after), x: NOTE.x, y: NOTE.y, needs: "spot" })] : [];
  });
  // The last hall isn't known here. No place has a print beyond this one.
  const kept = Array.from({ length: 12 }, (_, hall) => ({ hall, bay: STYLES[style].keptBays(hall, isAnotherStory)[0] })).flatMap(({ hall, bay }) => (bay ? [entry({ owner: "a print", kind: "print", hall, side: bay.side, into: around(bayZ(bay.bay) + (bay.behind ?? 0), 0.95), x: [wall - 0.1, wall], y: [1.2, 2.5], needs: "spot" })] : []));
  const mugs = MUGS[look];
  return [
    ...noted,
    ...kept.filter(({ hall }) => mugs?.hall !== hall || mugs.hasPrint),
    ...(mugs ? [entry({ owner: "two mugs", kind: "print", hall: mugs.hall, side: 1, into: [5.2, 6.1], x: [1.55, 2], y: [0, 0.4], needs: "spot" })] : []),
  ];
}
/** Where there is something lying about to throw. */
export function looseToysOn(look: string, book: readonly Entry[], hashes: readonly string[], tale?: Tale): readonly Spot[] {
  const count = QUIET_RIDES.includes(look) ? LOOSE_TOYS.quiet : LOOSE_TOYS.usual;
  if (!isRide(look)) return spotsFor(hashes, { count, scenes: [], isFree: (place) => isFree(book, place) });
  const sad = SAD[look] ?? [];
  const stops = stopsOf(look, tale);
  const scenes = book.filter(({ kind, side }) => kind === "scene" && side !== 0).flatMap(({ hall, side, into: [from, to] }) => {
    const stop = stops.find(({ id }) => id === `scene ${hall}`);
    return stop ? [{ side: side as -1 | 1, z: -hall * HALL_LENGTH - (from + SCENE.before + to - SCENE.after) / 2, stopZ: stop.z }] : [];
  });
  const ball = book.find(({ owner }) => owner === RED_BALL);
  const others = book.filter((one) => one !== ball);
  const named = ball && { what: RED_BALL, toy: THE_BALL, hall: ball.hall, x: ball.side * (ball.x[0] + ball.x[1]) / 2, z: -ball.hall * HALL_LENGTH - (ball.into[0] + ball.into[1]) / 2 };
  return spotsFor(hashes, { count, scenes, isFree: (place) => !sad.includes(place.hall) && isFree(others, place), ...(named && { named }) });
}
const looseIn = (look: string, book: readonly Entry[], hashes: readonly string[], tale?: Tale): Entry[] =>
  // Whatever has a name is in the book by it.
  looseToysOn(look, book, hashes, tale).filter(({ what }) => !what).map(({ hall, x, z }) => entry({ owner: "a loose toy", kind: "looseToy", hall, side: x < 0 ? -1 : 1, into: around(-z - hall * HALL_LENGTH, TOY_RADIUS), x: around(Math.abs(x), TOY_RADIUS), y: [0, 0.4], needs: "spot" }));

// ---- What it answers ----

/** Whether a job, a scene, or something that is better left alone needs this hall, or this side of it, for itself. Everybody else keeps out of it. `0` is the line in the middle, where no scene is. */
export const isClaimed = (book: readonly Entry[], hall: number, side?: Side): boolean => book.some((one) => one.isBuilt && one.hall === hall && (one.needs === "hall" || (one.needs === "side" && (side === undefined || side === one.side))));

/** Metres between two things, below which they look like one. */
export const APART = 0.15;
const between = ([from, to]: Span, [otherFrom, otherTo]: Span): number => Math.max(otherFrom - to, from - otherTo);
/** Metres between two of them, along, across or up, whichever is the most. Less than nothing if one is in the other. */
export const gapOf = (one: Pick<Entry, "hall" | "side" | "into" | "x" | "y">, other: Pick<Entry, "hall" | "side" | "into" | "x" | "y">): number => {
  const along = ({ hall, into: [from, to] }: Pick<Entry, "hall" | "into">): Span => [hall * HALL_LENGTH + from, hall * HALL_LENGTH + to];
  return Math.max(between(along(one), along(other)), between(across(one), across(other)), between(one.y, other.y));
};

/** Whether something this large can lie there: `x` metres from the middle of the line. What is only planned has its place already. */
export function isFree(book: readonly Entry[], { hall, side, into, x, radius, tall = 0.4 }: { hall: number; side: -1 | 1; into: number; x: number; radius: number; tall?: number }): boolean {
  const it = { hall, side, into: around(into, radius), x: around(x, radius), y: [0, tall] as const };
  return book.every((one) => one.isLight || (!(one.kind === "job" && one.hall === hall) && gapOf(one, it) >= APART));
}
