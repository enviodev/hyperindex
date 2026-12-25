import type { posed, BodyId } from "../../life/bodies.ts";

/**
 * What a doll in a scene has on, besides a coat. One thing each, and the same thing always means the same trade. It takes no
 * side and has nobody's mark on it, and whoever knows nothing about the trade sees a hat. At most two in a scene have one, and
 * nobody in the quiet rides does: there it is a dressing gown or nothing.
 */
export type Outfit = "miner" | "rescuer" | "catLover" | "gardener" | "holder" | "guard" | "builder" | "nosyNeighbour" | "sweeper" | "officeWorker" | "nightcap" | "gown";

interface Piece {
  id: BodyId;
  /** `hands` is both of them, along the arm. `hand` is the nearer one, and it stays as upright as the doll. */
  on: "head" | "body" | "hands" | "hand";
  /** For a doll a metre tall. x is towards the side that is seen. */
  at?: readonly [x: number, y: number, z: number];
  /** A turn is towards the side that is seen too. */
  pose?: NonNullable<Parameters<typeof posed>[4]>;
  isLikeCoat?: true;
}
export const OUTFITS: Record<Outfit, readonly Piece[]> = {
  miner: [{ id: "minersHelmet", on: "head" }],
  rescuer: [{ id: "whiteHat", on: "head" }],
  catLover: [{ id: "catCap", on: "head" }],
  gardener: [{ id: "strawHat", on: "head", pose: { tilt: -0.12 } }],
  holder: [{ id: "diamondMitten", on: "hands", at: [0, -0.06, 0] }],
  guard: [{ id: "guardsHelmet", on: "head" }],
  builder: [{ id: "hood", on: "head", isLikeCoat: true }, { id: "hoodCords", on: "body" }],
  // Turned a little to whoever comes by, or they see it from its edge.
  nosyNeighbour: [{ id: "magnifier", on: "hand", at: [0, 0.4, 0.06], pose: { turn: 0.8 } }],
  sweeper: [{ id: "dogCap", on: "head" }],
  // Behind an ear, its point forward and a little up.
  officeWorker: [{ id: "pencil", on: "head", at: [0.275, 0.4, 0.27], pose: { tilt: -Math.PI / 2 - 0.44, size: 0.72 } }],
  nightcap: [{ id: "nightcap", on: "head", isLikeCoat: true }],
  gown: [{ id: "gown", on: "body", isLikeCoat: true }],
};
export const shapesOf = (outfits: readonly Outfit[]): BodyId[] => outfits.flatMap((outfit) => OUTFITS[outfit].map(({ id }) => id));
