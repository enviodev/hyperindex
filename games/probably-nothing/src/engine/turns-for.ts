/** The middle of the picture, as a share of its half, in which a pointer turns nothing. */
const CALM = 0.3;

/** -1 to 1: how far the head turns for a pointer at `at`, -1 to 1. Not at all in the middle, so that the world stands still there, and more and more towards a side. */
export function turnsFor(at: number): number {
  const past = Math.min(1, Math.abs(at)) - CALM;
  // Starts gently, and then goes on evenly.
  const turned = past <= 0 ? 0 : past < CALM ? past ** 2 / (2 * CALM) : past - CALM / 2;
  return (Math.sign(at) * turned) / (1 - CALM * 1.5);
}
