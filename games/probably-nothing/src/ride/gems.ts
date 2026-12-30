import type { LevelData, Target } from "../../shared/types.ts";
import { HIDDEN_GEMS, ODD_TAGS, type Gem } from "../story/hidden-gems.ts";
import { OWN_KIND, SHELF_STOCK } from "../story/shelf-stock.ts";
import type { RideId } from "../together/rides.ts";
import { isJokeThing } from "../world/joke-things.ts";

/** Things that stand on the shelves of every hall at least, with a tag or without. */
const LEAST_THINGS = 5;
/** Halls in which something large stands before the shelves: two markets, the doorman, a switch, a row of ducks, a counter and an alarm clock. Nobody could read a tag there, so none may hang there. */
export const COVERED: Partial<Record<RideId, readonly number[]>> = { defi: [2, 3], halt: [7], head: [6], letters: [3], locks: [1], merge: [0, 3], morning: [2, 3] };
/** Pictures hang on the wall instead. */
const isPicture = ({ kind }: Target): boolean => kind === "nft" || kind === "mint";

const asTarget = ({ on, title, under }: Gem): Target => ({ ...(isJokeThing(on) ? { kind: "eth", thing: on } : { kind: on }), label: title, tx: title, tag: { title, under } });

/**
 * Takes the tags off everything on a ride, puts what belongs to the ride on its shelves instead, and hangs each written one in its own hall. A tag comes first there, where it is
 * always on show. Returns the odd one out.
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
  const hang = (gem: Gem): Target => {
    const target = asTarget(gem);
    blocks[gem.hall]!.targets.unshift(target);
    return target;
  };
  HIDDEN_GEMS[ride].forEach(hang);
  return hang(ODD_TAGS[ride]);
}
