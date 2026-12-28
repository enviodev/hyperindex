import type { LevelBlock, LevelData, Target, TargetKind } from "../../shared/types.ts";
import { HIDDEN_GEMS, ODD_TAGS, type Gem } from "../story/hidden-gems.ts";
import type { RideId } from "../together/rides.ts";

/** Things that stand on the shelves of every hall at least, with a tag or without. */
const LEAST_THINGS = 5;
/** Halls in which something large stands before the shelves: the doorman, a switch, a row of ducks, a counter, and shops. Nobody could read a tag there. */
const COVERED: Partial<Record<RideId, readonly number[]>> = { halt: [7], head: [3, 4, 6], letters: [3], merge: [3], morning: [2, 3, 4, 5] };
/** What fills a shelf that has less on it. */
const FILLERS: readonly TargetKind[] = ["eth", "deploy", "reward", "token", "approval"];

const asTarget = ({ on, title, under }: Gem): Target => ({ kind: on, label: title, tx: title, tag: { title, under } });
function put(block: LevelBlock, gem: Gem): Target {
  const target = asTarget(gem);
  block.targets.unshift(target);
  return target;
}

/**
 * Takes the tags off everything on a ride, and hides the written ones among it: from the first hall to the last, as far
 * apart as there are halls. A tag comes first in its hall, where it is always on show. Returns the odd one out.
 */
export function hideGems(level: LevelData, ride: RideId): Target {
  const { blocks } = level;
  for (const [hall, block] of blocks.entries()) {
    const things = block.targets.map((target): Target => ({ ...target, tag: null }));
    for (let i = things.length; i < LEAST_THINGS; i++) things.push({ kind: FILLERS[(hall + i) % FILLERS.length]!, label: "", tx: `${hall} ${i}`, tag: null });
    block.targets = things;
  }
  const { hall: oddHall, ...odd } = ODD_TAGS[ride];
  const free = blocks.filter((_, hall) => hall !== oddHall && !COVERED[ride]?.includes(hall));
  const gems = HIDDEN_GEMS[ride];
  for (const [i, gem] of gems.entries()) put(free[Math.floor(((i + 0.5) * free.length) / gems.length)]!, gem);
  return put(blocks[oddHall]!, odd);
}
