import { Random } from "../engine/math.ts";
import type { StyleId } from "../world/looks.ts";
import { KINDS, staying, walk, type Beat, type Kind, type PropId } from "./kinds.ts";

// Who stands in the halls between the scenes. Only where they are the story: a market has somebody behind
// the counter, and a shop that shuts has a queue. The block's hash says who exactly, and how full it was
// says how long the queue is, so the same block is always the same crowd.

export interface Posting {
  kind: Kind;
  /** Both included. */
  halls: readonly [from: number, to: number];
  /** Either, if absent: the hash says. `0` is as many on each. */
  side?: -1 | 0 | 1;
  /** On each side it is on. Of customers, that many times how full the block was. */
  count: number | { most: number };
  /** Of a `queue` the first is at the far end, and `pairs` look at each other. */
  formation?: "spread" | "queue" | "pairs";
  /** Metres into the hall where the first one stands. */
  into: number;
  /** Metres from the middle of the line. */
  lane?: number;
  /** Waits for the wagon before it begins. */
  isLead?: true;
  /** This ride's version of what the kind does. */
  loop?: readonly Beat[];
  prop?: PropId;
  extra?: PropId;
  /** Nobody who sees this should smile. */
  isQuiet?: true;
}

const QUEUEING: readonly Beat[] = [{ do: "wait" }, walk(0)];
const RUNNING_ALONG: readonly Beat[] = [walk(3 * 13, "trot")];

export const POSTINGS: Partial<Record<StyleId, readonly Posting[]>> = {
  /** The DAO. Two posters that say the same, and two people. */
  courthouse: [{ kind: "queuer", halls: [27, 27], count: 2, formation: "pairs", into: 5.6 }],
  market: [
    { kind: "stallholder", halls: [4, 7], side: -1, count: 1, into: 8.4, lane: 2.12 },
    { kind: "stallholder", halls: [4, 7], side: 1, count: 1, into: 5.8, lane: 2.12 },
  ],
  /** The halt. The queue is real: it moves when somebody was paid, and then nobody is. */
  makeBelieve: [
    { kind: "queuer", halls: [2, 24], side: -1, count: { most: 7 }, formation: "queue", loop: QUEUEING, into: 2.4 },
    { kind: "queuer", halls: [25, 35], side: -1, count: { most: 7 }, formation: "queue", loop: staying("stand", "ahead"), into: 2.4, isQuiet: true },
    { kind: "queuer", halls: [36, 43], side: -1, count: { most: 6 }, formation: "queue", loop: staying("sit", "track"), into: 2.4, isQuiet: true },
    // He has been to the shop, and has a string with nothing on it.
    { kind: "elephant", halls: [28, 28], side: 1, count: 1, isLead: true, into: 2.5, loop: [walk(9, "stroll"), ...staying("stand", "ahead")], isQuiet: true },
  ],
  cutouts: [{ kind: "postie", halls: [2, 9], count: 1, extra: "satchel", into: 2.2 }],
  /** Locks. Everybody who came with a lamp when somebody asked, in hall 19. */
  lightsOn: [
    { kind: "queuer", halls: [23, 30], side: 0, count: 2, prop: "lamp", loop: RUNNING_ALONG, into: 2.2 },
    { kind: "queuer", halls: [31, 39], side: 0, count: 2, prop: "lamp", loop: staying("stand", "back"), into: 2.2, isQuiet: true },
  ],
};

/** Whoever stops at a job to watch. They stand beside the stage. Sad jobs have none, and neither has one with a cast. */
export const ONLOOKERS: Partial<Record<StyleId, { hall: number; count: number }>> = {
  nursery: { hall: 10, count: 2 },
  courthouse: { hall: 12, count: 2 },
  wool: { hall: 24, count: 2 },
};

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
  /** 0 to 1. The lowest nod to whoever comes by. */
  friendly: number;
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
  /** Half as many customers, for machines that can't have more. */
  isPlain?: boolean;
}
export const QUEUE_GAP = 0.82;

/** Metres into the hall of one of them. */
function standsAt({ into, formation }: Posting, place: number, of: number, random: Random): number {
  if (formation === "queue") return into + place * QUEUE_GAP;
  if (formation === "pairs") return into + place * 1.05;
  const gap = (11.4 - into) / of;
  return into + place * gap + (of > 1 ? random.range(0, gap * 0.4) : 0);
}

/** Everybody in one hall. The same block, the same people. */
export function crew({ look, hall, hash, fullness, isClaimed, isTaken = () => false, isPlain = false }: HallFacts): Member[] {
  if (isClaimed(hall)) return [];
  const random = new Random(`${hash}life`);
  const usual = random.pick([-1, 1] as const);
  return (POSTINGS[look] ?? []).flatMap((posting) => {
    const { kind, count, halls: [from, to], side: wanted, into: first, formation } = posting;
    if (hall < from || hall > to) return [];
    const of = typeof count === "number" ? count : Math.round(count.most * fullness * (isPlain ? 0.5 : 1));
    const sides = wanted === 0 ? ([-1, 1] as const) : [wanted ?? (isTaken(usual, first) ? (-usual as -1 | 1) : usual)];
    return sides.flatMap((side) =>
      Array.from({ length: of }, (_, place): Member => {
        const { colors, loop } = KINDS[kind];
        const member = { posting, side, place, of, into: standsAt(posting, place, of, random), color: random.pick(colors), friendly: random.next(), size: random.range(0.92, 1.06), head: random.range(0, 3), loop: posting.loop ?? loop };
        // One leans in while the other leans back.
        return formation === "pairs" ? { ...member, head: place % 2 ? 1.4 : 0, loop: staying("argue", place % 2 ? "back" : "ahead") } : member;
      }).filter(({ into }) => posting.isLead || !isTaken(side, into)),
    );
  });
}
