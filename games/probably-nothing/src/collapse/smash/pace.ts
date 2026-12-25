import { clamp, lerp, smoothstep } from "../../engine/math.ts";
import type { Ease, GiantPart, Hit, Move, Place, Poses } from "./smashes.ts";

export const EASES: Record<Ease, (t: number) => number> = { heavy: (t) => t ** 2.6, quick: (t) => 1 - (1 - t) ** 3, drift: (t) => t * t * (3 - 2 * t), even: (t) => t };

/** Pieces jump apart first and then hang there. If they stopped at once, it would only look late. */
const JUMPS_FOR = 0.06;
/** Seconds in which slow motion comes back to full speed. */
const CATCHES_UP = 0.35;

/** Seconds of the scene to seconds of the pieces: what falls stands still and goes slowly when it should, and never jumps. */
export function paced(since: number, hits: readonly Pick<Hit, "at" | "stop" | "slow">[]): number {
  let lost = 0;
  for (const { at, stop = 0, slow } of hits) {
    const stopped = at + JUMPS_FOR;
    lost += clamp(since - stopped, 0, stop);
    if (!slow) continue;
    const after = since - stopped - stop;
    const back = clamp(after - slow.seconds, 0, CATCHES_UP);
    lost += (1 - slow.share) * (clamp(after, 0, slow.seconds) + back - back ** 2 / (2 * CATCHES_UP));
  }
  return since - lost;
}

/** The same again from its end: `from` at first, and 0 once `seconds` have gone. */
export const backwards = (since: number, from: number, seconds: number): number => from * (1 - smoothstep(0, seconds, since));

/** Where somebody is at a moment, and what they are on their way from and to. Null: they haven't come yet. */
export function movedBy<Part extends GiantPart>(moves: readonly Move<Part>[], moment: number, firstPose: Poses[Part]): { place: Required<Place>; from: Poses[Part]; to: Poses[Part]; share: number } | null {
  const next = moves.findIndex(({ at }) => at > moment);
  const last = moves[next < 0 ? moves.length - 1 : next - 1];
  if (!last) return null;
  const to = next < 0 ? last : moves[next]!;
  const share = next < 0 ? 1 : EASES[to.ease]((moment - last.at) / (to.at - last.at));
  const between = (axis: keyof Place) => lerp(last.to[axis] ?? 0, to.to[axis] ?? 0, share);
  const poseUpTo = (move: Move<Part>) => moves.slice(0, moves.indexOf(move) + 1).findLast(({ pose }) => pose)?.pose ?? firstPose;
  return { place: { x: between("x"), y: between("y"), z: between("z"), tilt: between("tilt"), lean: between("lean"), turn: between("turn") }, from: poseUpTo(last), to: poseUpTo(to), share };
}
