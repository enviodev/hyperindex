import { Random } from "../engine/math.ts";
import type { StyleId } from "../world/looks.ts";
import type { ChainId } from "./chains.ts";
import { carry, KINDS, LANES, PORTERAGE, staying, walk, work, type Beat, type HatId, type Kind, type PropId } from "./kinds.ts";

// Who works where, ride by ride. The block's hash says who exactly, and how full it was says how many
// customers there are, so the same block is always the same crowd.

/** How they stand. A `queue` has its first at the far end, and `pairs` look at each other. */
type Formation = "spread" | "queue" | "pairs";
/** What a sweeper has in front of him. */
export type PileKind = "crumbs" | "mug" | "lines" | "last";
export interface Posting {
  kind: Kind;
  /** Both included. */
  halls: readonly [from: number, to: number];
  /** Either, if absent: the hash says. `0` is as many on each. */
  side?: -1 | 0 | 1;
  /** On each side it is on. Of customers, that many times how full the block was. */
  count: number | { most: number };
  formation?: Formation;
  /** Metres into the hall where the first one stands. */
  into?: number;
  /** Metres from the middle of the line. */
  lane?: number;
  /** The story of this hall. It starts when the wagon is near enough, and has its side to itself. */
  isLead?: true;
  /** This ride's version of what the kind does. */
  loop?: readonly Beat[];
  prop?: PropId | null;
  extra?: PropId;
  hat?: HatId;
  pile?: PileKind;
  /** Lives behind a door, and isn't there if the hall has none. */
  isIndoors?: true;
  /** Nobody who sees this should smile. */
  isQuiet?: true;
}
export interface RideLife {
  postings: readonly Posting[];
  chains: Readonly<Record<number, ChainId>>;
  /** Halls with room to breathe: slow, silent, and along the walls. */
  calm: readonly (readonly [from: number, to: number])[];
  /** Strings that wait for the lamplighter. */
  dark?: readonly number[];
  /** What somebody has left behind, by hall. */
  left?: Readonly<Record<number, PropId>>;
  /** What falls out where a rat has been. */
  spills?: "lemon";
}

const HALL = 13;
const far = (halls: number) => halls * HALL;
/** Runs ahead for so many halls, gets his breath back, and watches it go by. */
const lightingUp = (halls: number): readonly Beat[] => [{ do: "lead", metres: far(halls) }, walk(far(halls) + 1, "run"), ...staying("stand", "track")];
const goingYourWay = (pace: "stroll" | "trot"): readonly Beat[] => [walk(far(3), pace)];
const comingHome: readonly Beat[] = [walk(-far(3), "stroll")];
/** Steps up, finds it shut, thinks, and goes to try again. */
const tryingTheBlind: readonly Beat[] = [work("reach", 1.1, "wall"), work("stand", 1.4, "wall"), walk(-2.2, "trot", "near"), work("stand", 1.2, "ahead"), walk(0, "trot")];
const QUEUEING: readonly Beat[] = [{ do: "wait", until: "served", as: "stand", facing: "ahead" }, walk(0)];
/** Out of a hole in the wall, with a lamp on it that isn't his. */
const ANSWERING_THE_DOOR: readonly Beat[] = [{ do: "wait", until: "lit", facing: "track" }, walk(0, "trot"), work("show", 1.6, "track"), walk(0, "trot", "door"), ...staying("stand", "track")];
const HIDING: readonly Beat[] = [{ do: "wait", until: "near", as: "stand", facing: "back" }, work("stand", 0.7, "back"), walk(1.1, "trot", "door"), { do: "leave" }];
/** Looks at the wall, and then has an opinion about it. */
const COMPARING: readonly Beat[] = [work("stand", 3, "wall"), work("argue", 2.8, "track")];
/** One runs, and that is enough. */
const PANIC: readonly Beat[] = [{ do: "wait", until: "near", as: "stand", facing: "ahead" }, walk(-1.2, "trot"), work("stand", 0.3, "back"), walk(far(2), "run")];
/** The last one of the round goes on the floor, and he stays with it. */
const LAST_LETTER: readonly Beat[] = [walk(0, "stroll"), work("reach", 1, "wall"), carry(null), ...staying("stand", "wall")];

const NURSERY: RideLife = {
  postings: [
    { kind: "lamplighter", halls: [1, 1], count: 1, isLead: true, loop: lightingUp(3.6), into: 2.4 },
    { kind: "sweeper", halls: [5, 5], count: 1, isLead: true, into: 7.5 },
    { kind: "porter", halls: [6, 7], count: 1 },
    { kind: "porter", halls: [9, 9], count: 1 },
    { kind: "chaser", halls: [13, 13], count: 1, isLead: true, into: 5 },
    { kind: "porter", halls: [16, 28], side: 0, count: 1 },
    { kind: "mender", halls: [22, 22], count: 1, isLead: true, into: 7.6 },
    { kind: "elephant", halls: [33, 33], count: 1, isLead: true, into: 2.5 },
  ],
  chains: { 17: "parcel", 28: "dominoes" },
  calm: [[34, 43]],
  dark: [1, 2, 3, 4],
};

/** Section 6 of the design, as data. */
export const LIFE: Record<StyleId, RideLife> = {
  /** Genesis. Builders, and nobody buying yet. */
  nursery: NURSERY,
  denim: NURSERY,
  /** The DAO. Everybody has an opinion, and nobody looks up from it. */
  courthouse: {
    postings: [
      { kind: "queuer", halls: [2, 8], side: 0, count: 2, formation: "pairs", loop: staying("argue") },
      { kind: "chaser", halls: [13, 14], count: 1, isLead: true, into: 4 },
      { kind: "porter", halls: [14, 17], count: 1 },
      { kind: "queuer", halls: [26, 35], side: 0, count: 2, formation: "pairs", loop: staying("argue") },
    ],
    chains: { 5: "papers", 35: "ratString" },
    calm: [[18, 24], [40, 43]],
  },
  /** Kitties. Full, and past everybody's bedtime. */
  wool: {
    postings: [
      { kind: "queuer", halls: [2, 25], side: 0, count: { most: 3 }, formation: "queue", loop: QUEUEING, into: 6.4 },
      { kind: "queuer", halls: [26, 39], side: 0, count: { most: 3 }, formation: "queue", loop: staying("sleep", "track"), into: 6.4 },
      { kind: "porter", halls: [9, 21], count: 1 },
      { kind: "mender", halls: [20, 20], count: 1, isLead: true, into: 7.6 },
      { kind: "chaser", halls: [30, 30], count: 1, isLead: true, into: 4 },
      { kind: "elephant", halls: [35, 35], count: 1, isLead: true, into: 2.5 },
    ],
    chains: { 12: "papers", 20: "ladder", 29: "ratString" },
    calm: [[22, 24], [40, 43]],
  },
  /** DeFi. A market at closing time. */
  market: {
    postings: [
      { kind: "sweeper", halls: [7, 7], count: 1, isLead: true, into: 7.5, pile: "mug" },
      { kind: "elephant", halls: [11, 11], count: 1, isLead: true, into: 2.5 },
      { kind: "stallholder", halls: [2, 16], side: -1, count: 1, into: 8.4, lane: 2.12 },
      { kind: "queuer", halls: [2, 16], side: -1, count: { most: 3 }, formation: "queue", loop: staying("stand", "ahead"), into: 4.9, lane: 1.7 },
      { kind: "stallholder", halls: [2, 16], side: 1, count: 1, into: 5.8, lane: 2.12 },
      { kind: "queuer", halls: [2, 16], side: 1, count: { most: 2 }, formation: "queue", loop: staying("stand", "ahead"), into: 3.1, lane: 1.7 },
      // Something large is coming the other way.
      { kind: "queuer", halls: [18, 30], side: 0, count: { most: 3 }, loop: staying("stand", "back"), lane: 2.15 },
      { kind: "porter", halls: [32, 38], side: 0, count: 1 },
    ],
    chains: { 5: "parcel", 36: "ratString" },
    calm: [[40, 43]],
    spills: "lemon",
  },
  /** JPEGs. Opening night: one line on each side of the carpet, and it only gets longer. */
  theatre: {
    postings: [
      { kind: "lamplighter", halls: [3, 3], side: 1, count: 1, isLead: true, loop: lightingUp(2.6), into: 2.4 },
      { kind: "mender", halls: [6, 6], count: 1, isLead: true, into: 7.6 },
      { kind: "elephant", halls: [23, 23], count: 1, isLead: true, into: 2.5 },
      { kind: "queuer", halls: [2, 12], side: 0, count: { most: 2 }, formation: "queue", loop: QUEUEING, into: 7 },
      { kind: "queuer", halls: [13, 39], side: 0, count: { most: 3 }, formation: "queue", loop: QUEUEING, into: 6.2 },
      { kind: "porter", halls: [30, 37], count: 1, prop: "frame", loop: goingYourWay("trot"), into: 3, lane: LANES.near },
    ],
    chains: { 6: "ladder", 21: "papers", 34: "dominoes" },
    calm: [[42, 43]],
  },
  /** The peg. They carry what they can, and there are fewer of them each time. No jokes, no falls. */
  towers: {
    postings: [
      { kind: "porter", halls: [1, 10], count: 2, prop: "case", loop: goingYourWay("stroll"), isQuiet: true },
      { kind: "porter", halls: [11, 22], count: 1, prop: "case", loop: goingYourWay("stroll"), isQuiet: true },
      { kind: "sitter", halls: [26, 32], count: 2, formation: "queue", into: 6, isQuiet: true },
      { kind: "sitter", halls: [33, 33], count: 1, isLead: true, into: 6, isQuiet: true },
      { kind: "sitter", halls: [34, 43], count: 2, formation: "queue", into: 6, isQuiet: true },
    ],
    chains: {},
    calm: [[0, 43]],
  },
  /** The merge. Shift work, until there is no more of it. */
  winter: {
    postings: [
      { kind: "stoker", halls: [1, 18], side: 0, count: 1 },
      { kind: "elephant", halls: [12, 12], count: 1, isLead: true, into: 2.5 },
      { kind: "mender", halls: [10, 10], side: -1, count: 1, isLead: true, into: 6.4 },
      { kind: "lamplighter", halls: [26, 26], count: 1, isLead: true, loop: [walk(far(2), "stroll")], into: 3, isQuiet: true },
      { kind: "stoker", halls: [25, 28], side: 0, count: 1, loop: staying("stand", "wall"), isQuiet: true },
      { kind: "stoker", halls: [30, 41], side: 0, count: 1, prop: "tin", loop: comingHome, isQuiet: true },
    ],
    chains: { 10: "ladder" },
    calm: [[24, 43]],
  },
  /** The halt. The queue is real: it moves when somebody was paid, and then nobody is. */
  makeBelieve: {
    postings: [
      { kind: "queuer", halls: [0, 24], side: -1, count: { most: 7 }, formation: "queue", loop: QUEUEING, into: 2.4 },
      { kind: "queuer", halls: [25, 35], side: -1, count: { most: 7 }, formation: "queue", loop: staying("stand", "ahead"), into: 2.4, isQuiet: true },
      { kind: "queuer", halls: [36, 43], side: -1, count: { most: 6 }, formation: "queue", loop: staying("sit", "track"), into: 2.4, isQuiet: true },
      // He has been to the shop, and has a string with nothing on it.
      { kind: "elephant", halls: [28, 28], side: 1, count: 1, isLead: true, into: 2.5, loop: [walk(9, "stroll"), ...staying("stand", "ahead")], isQuiet: true },
    ],
    chains: { 14: "papers" },
    calm: [[25, 43]],
  },
  /** The weekend. Nerves. */
  bank: {
    postings: [
      { kind: "elephant", halls: [20, 20], count: 1, isLead: true, into: 6.5, loop: staying("sit", "track"), isQuiet: true },
      { kind: "queuer", halls: [14, 14], side: 0, count: 3, formation: "queue", loop: PANIC, into: 6.4, hat: "bowler" },
      // The first grown-ups on the line.
      { kind: "queuer", halls: [2, 23], side: 0, count: { most: 4 }, loop: tryingTheBlind, hat: "bowler" },
      { kind: "sitter", halls: [27, 43], count: 2, formation: "queue", into: 6, isQuiet: true },
    ],
    chains: { 7: "papers" },
    calm: [[24, 43]],
  },
  /** Letters. They leave. */
  cutouts: {
    postings: [
      { kind: "sweeper", halls: [6, 6], count: 1, isLead: true, into: 6.8, loop: staying("dismay", "track"), pile: "lines" },
      { kind: "lamplighter", halls: [10, 10], count: 1, isLead: true, loop: staying("stand", "wall"), into: 6, isQuiet: true },
      { kind: "postie", halls: [17, 17], count: 1, isLead: true, loop: LAST_LETTER, extra: "satchel", into: 6, isQuiet: true },
      { kind: "postie", halls: [2, 9], count: 1, extra: "satchel" },
      { kind: "queuer", halls: [11, 19], count: 1, loop: HIDING, into: 5.9, isQuiet: true },
    ],
    chains: {},
    calm: [[10, 43]],
    left: { 24: "broom", 31: "satchel" },
  },
  /** The head. A building site, in hats. */
  unfinished: {
    postings: [
      { kind: "porter", halls: [1, 39], side: 0, count: 1, hat: "hardHat" },
      { kind: "mender", halls: [4, 4], count: 1, isLead: true, into: 7.6 },
      { kind: "mender", halls: [13, 13], count: 1, isLead: true, into: 7.6 },
      { kind: "mender", halls: [26, 26], count: 1, isLead: true, into: 7.6 },
      { kind: "mender", halls: [33, 33], count: 1, isLead: true, into: 7.6 },
      { kind: "queuer", halls: [1, 22], side: 0, count: { most: 2 }, loop: COMPARING, into: 9.3, hat: "hardHat" },
      // The grown-ups arrive, and one of them has brought something.
      { kind: "queuer", halls: [23, 23], count: 1, isLead: true, prop: "coin", loop: [work("show", 2, "track"), work("stand", 1.5, "track")], into: 6, hat: "bowler" },
      { kind: "queuer", halls: [23, 39], side: 0, count: { most: 2 }, loop: COMPARING, into: 9.3, hat: "bowler" },
    ],
    chains: { 5: "parcel", 15: "ratString", 31: "dominoes" },
    calm: [[11, 11], [21, 21], [38, 39]],
  },
  /** Locks. Indoors, until somebody asks, in hall 19. Those who come to that belong to the job. Then everybody you have met. */
  lightsOn: {
    postings: [
      { kind: "queuer", halls: [0, 18], count: 1, loop: ANSWERING_THE_DOOR, prop: "key", isIndoors: true, isQuiet: true },
      { kind: "porter", halls: [23, 30], count: 1, prop: "lamp", loop: goingYourWay("trot") },
      { kind: "sweeper", halls: [23, 30], side: 0, count: 1, prop: "lamp", loop: goingYourWay("trot") },
      { kind: "stoker", halls: [23, 30], count: 1, prop: "lamp", loop: goingYourWay("trot") },
      { kind: "queuer", halls: [23, 30], count: 2, prop: "lamp", loop: goingYourWay("trot") },
      { kind: "lamplighter", halls: [31, 39], count: 1, loop: staying("stand", "back"), isQuiet: true },
      { kind: "queuer", halls: [31, 39], side: 0, count: 2, prop: "lamp", loop: staying("stand", "back"), isQuiet: true },
      { kind: "porter", halls: [31, 39], count: 1, prop: "lamp", loop: staying("stand", "back"), isQuiet: true },
    ],
    chains: { 25: "dominoes" },
    calm: [[0, 19], [31, 39]],
  },
  /** Morning. The same way home. */
  morning: {
    postings: [
      { kind: "elephant", halls: [4, 4], count: 1, isLead: true, into: 2.5 },
      { kind: "sweeper", halls: [10, 10], count: 1, isLead: true, into: 7, loop: staying("stand", "track"), pile: "last" },
      { kind: "mender", halls: [8, 8], count: 1, isLead: true, into: 7.6 },
      { kind: "porter", halls: [6, 9], count: 1 },
      { kind: "queuer", halls: [1, 9], count: 1, prop: "mug", loop: [work("show", 2, "back"), work("stand", 2, "back")] },
      { kind: "sitter", halls: [12, 19], side: 0, count: 2, prop: "mug", loop: staying("sit", "ahead") },
    ],
    chains: { 8: "ladder" },
    calm: [[12, 19]],
  },
};

/** Whoever is at work around a job, and stops for it. They stand beside the stage. Sad jobs have none, and neither has one with a cast. */
export interface Onlookers {
  /** A hall of the job. */
  hall: number;
  kind: Kind;
  count: number;
  prop?: PropId | null;
}
export const ONLOOKERS: Partial<Record<StyleId, readonly Onlookers[]>> = {
  nursery: [{ hall: 10, kind: "porter", count: 2 }],
  courthouse: [{ hall: 12, kind: "queuer", count: 4 }],
  wool: [{ hall: 24, kind: "queuer", count: 3 }],
  winter: [{ hall: 23, kind: "stoker", count: 2 }],
  cutouts: [{ hall: 13, kind: "queuer", count: 1 }],
  unfinished: [{ hall: 20, kind: "queuer", count: 3 }],
};

const within = (hall: number, [from, to]: readonly [number, number]) => hall >= from && hall <= to;
export const isCalmHall = (look: StyleId, hall: number): boolean => LIFE[look].calm.some((range) => within(hall, range));
/** The chain that goes off in a hall, if any. Never where a job has the floor, or right beside it. */
export function chainIn(look: StyleId, hall: number, isClaimed: (hall: number) => boolean): ChainId | null {
  return [hall - 1, hall, hall + 1].some(isClaimed) ? null : (LIFE[look].chains[hall] ?? null);
}

/** One toy, before there is one. */
export interface Member {
  posting: Posting;
  side: -1 | 1;
  /** Metres into its hall. */
  into: number;
  /** Which one of a queue it is, from the back, and out of how many. */
  place: number;
  of: number;
  color: string;
  /** 0 to 1, for its head. */
  wood: number;
  size: number;
  /** Seconds it has been at it already. */
  head: number;
  loop: readonly Beat[];
}
interface HallFacts {
  look: StyleId;
  hall: number;
  hash: string;
  fullness: number;
  isClaimed: (hall: number) => boolean;
  /** Whether something of the hall's own stands here. */
  isTaken?: (side: -1 | 1, into: number) => boolean;
  /** Whether a shelf is in the way of somebody who wants to be behind the wall. */
  isShelved?: (side: -1 | 1, into: number) => boolean;
  doors?: readonly { side: -1 | 1; into: number }[];
  /** The side of the hall before, if a row of dominoes comes out of it. */
  dominoes?: -1 | 1 | null;
  /** Half as many customers, for machines that can't have more. */
  isPlain?: boolean;
}
const MOST_IN_A_HALL = 7;
const QUEUE_GAP = 0.82;
/** These need their side of the hall to walk along. */
const CLEARS_BOTH: ReadonlySet<ChainId> = new Set(["parcel"]);

/** Where the first of them stands, if the ride doesn't say. The machines of the merge stand opposite each other's gaps. */
const firstInto = ({ kind, into }: Posting, side: -1 | 1): number => into ?? (kind === "stoker" ? (side < 0 ? 3.4 : 8) : 2.2);
/** Metres into the hall of one of them. */
function standsAt(posting: Posting, side: -1 | 1, { place, of }: { place: number; of: number }, random: Random): number {
  const first = firstInto(posting, side);
  if (posting.formation === "queue") return first + place * QUEUE_GAP;
  // The pairs on one side stand opposite the gaps on the other.
  if (posting.formation === "pairs") return 3 + (side > 0 ? 2.6 : 0) + Math.floor(place / 2) * 5 + (place % 2) * 1.05;
  const gap = (11.4 - first) / Math.max(1, of);
  return first + place * gap + (of > 1 ? random.range(0, gap * 0.4) : 0);
}

/** Everybody in one hall. The same block, the same people. */
export function crew({ look, hall, hash, fullness, isClaimed, isTaken = () => false, isShelved = () => false, doors = [], dominoes = null, isPlain = false }: HallFacts): Member[] {
  if (isClaimed(hall)) return [];
  const chain = chainIn(look, hall, isClaimed);
  if (chain && CLEARS_BOTH.has(chain)) return [];
  const random = new Random(`${hash}life`);
  const usual = random.pick([-1, 1] as const);
  // A side that has a story has nobody else.
  const owned = new Set<number>(chain && chain !== "ladder" ? [chainSide(look, hash)] : []);
  const members: Member[] = [];

  const hasRoom = (posting: Posting, side: -1 | 1, into: number) => {
    const isCarrying = posting.kind === "porter" && !posting.loop;
    const passes = isCarrying ? [0, 0.5, 1].map((share) => into + PORTERAGE * share) : [into];
    if (passes.some((at) => isTaken(side, at))) return false;
    if (posting.lane === LANES.near && dominoes === side) return false;
    return posting.loop !== HIDING || !isShelved(side, into + 1.1);
  };
  const sidesFor = (posting: Posting): (-1 | 1)[] => {
    if (posting.side === 0) return ([-1, 1] as const).filter((side) => !owned.has(side));
    const wanted = posting.side ? [posting.side] : [usual, -usual as -1 | 1];
    const free = wanted.filter((side) => !owned.has(side));
    const best = free.find((side) => hasRoom(posting, side, firstInto(posting, side))) ?? free[0] ?? (posting.isLead ? wanted[0] : undefined);
    return best ? [best] : [];
  };
  const add = (posting: Posting, where: Pick<Member, "side" | "into" | "place" | "of">) => {
    const { colors, loop } = KINDS[posting.kind];
    const isPaired = posting.formation === "pairs";
    const isSecond = where.place % 2 === 1;
    const member: Member = { ...where, posting, color: random.pick(colors), wood: random.next(), size: random.range(0.92, 1.06), head: random.range(0, 3), loop: posting.loop ?? loop };
    // One leans in while the other leans back.
    if (isPaired) Object.assign(member, { head: isSecond ? 1.4 : 0, loop: staying("argue", isSecond ? "back" : "ahead") });
    if (members.length < MOST_IN_A_HALL) members.push(member);
  };

  const here = LIFE[look].postings.filter(({ halls }) => within(hall, halls));
  for (const posting of [...here.filter(({ isLead }) => isLead), ...here.filter(({ isLead }) => !isLead)]) {
    const { count, isLead, isIndoors } = posting;
    if (isIndoors) {
      if (doors[0]) add(posting, { ...doors[0], place: 0, of: 1 });
      continue;
    }
    const of = typeof count === "number" ? count : Math.round(count.most * fullness * (isPlain ? 0.5 : 1));
    for (const side of sidesFor(posting)) {
      for (let place = 0; place < of; place++) {
        const into = standsAt(posting, side, { place, of }, random);
        if (isLead || hasRoom(posting, side, into)) add(posting, { side, into, place, of });
      }
      if (isLead) owned.add(side);
    }
  }
  return members;
}
/** Which side a chain is on. */
export const chainSide = (look: StyleId, hash: string): -1 | 1 => (look === "makeBelieve" ? -1 : new Random(`${hash}chain`).pick([-1, 1] as const));
