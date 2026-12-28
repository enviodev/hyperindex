import type { LevelBlock, LevelData, Target } from "../../shared/types.ts";
import { HIDDEN_GEMS, ODD_TAGS, type Gem } from "../story/hidden-gems.ts";
import { OWN_KIND, SHELF_STOCK } from "../story/shelf-stock.ts";
import type { RideId } from "../together/rides.ts";
import { isJokeThing } from "../world/joke-things.ts";

/** Things that stand on the shelves of every hall at least, with a tag or without. */
const LEAST_THINGS = 5;
/** Halls in which something large stands before the shelves: the doorman, a switch, a row of ducks, a counter, an alarm clock, and shops. Nobody could read a tag there. */
const COVERED: Partial<Record<RideId, readonly number[]>> = { defi: [2], halt: [7], head: [3, 4, 6], letters: [3], locks: [1], merge: [0, 3], morning: [2, 3, 4, 5] };
/** Pictures hang on the wall instead. */
const isPicture = ({ kind }: Target): boolean => kind === "nft" || kind === "mint";

const asTarget = ({ on, title, under }: Gem): Target => ({ ...(isJokeThing(on) ? { kind: "eth", thing: on } : { kind: on }), label: title, tx: title, tag: { title, under } });
function put(block: LevelBlock, gem: Gem): Target {
  const target = asTarget(gem);
  block.targets.unshift(target);
  return target;
}

/**
 * Takes the tags off everything on a ride, puts what belongs to the ride on its shelves instead, and hides the written ones among it: from the first hall to the last but one, for
 * the wagon stops before the last, and as far apart as there are halls. A tag comes first in its hall, where it is always on show. Returns the odd one out.
 */
export function hideGems(level: LevelData, ride: RideId): Target {
  const { blocks } = level;
  const stock = SHELF_STOCK[ride];
  let next = 0;
  const stocked = (target: Target): Target => ({ ...target, tag: null, ...(!isPicture(target) && target.kind !== OWN_KIND[ride] && { thing: stock[next++ % stock.length]! }) });
  for (const [hall, block] of blocks.entries()) {
    const spare = Array.from({ length: Math.max(0, LEAST_THINGS - block.targets.length) }, (_, i): Target => ({ kind: "eth", label: "", tx: `${hall} ${i}` }));
    block.targets = [...block.targets, ...spare].map(stocked);
  }
  const { hall: oddHall, ...odd } = ODD_TAGS[ride];
  const free = blocks.filter((_, hall) => hall !== oddHall && hall < blocks.length - 1 && !COVERED[ride]?.includes(hall));
  const gems = HIDDEN_GEMS[ride];
  for (const [i, gem] of gems.entries()) put(free[Math.floor(((i + 0.5) * free.length) / gems.length)]!, gem);
  return put(blocks[oddHall]!, odd);
}
