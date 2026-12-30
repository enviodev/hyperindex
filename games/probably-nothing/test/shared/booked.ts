import type { RideId } from "../../src/together/rides.ts";

/**
 * What a package adds to the game, written down by whoever adds it: one file each in test/shared/booked, with this as its default export. Whatever
 * is nothing is left out. Once the whole game has been measured again, the new numbers go into the tables, and the files that they contain are emptied.
 */
export interface Booked {
  /** Of the plain evening: speech, waiting and stops. Less than nothing if it is shorter by them. `isWaiting` where nobody speaks in them: such seconds never stand for words. */
  seconds?: readonly { where: string; adds: number; why: string; isWaiting?: true }[];
  /** Of the ride, at most, wherever that is. */
  costs?: readonly ({ ride: RideId | "room" } & Partial<Record<Cost, number>>)[];
  /** Pictures that are different from before, on purpose. */
  looks?: readonly { ride: RideId | "room"; hall?: number; what: string; why: string }[];
}
export type Cost = "triangles" | "draws" | "lights" | "programs" | "bodies" | "movingThings" | "geometryKb" | "filesKb";

const files = import.meta.glob<Booked>("./booked/*.ts", { eager: true, import: "default" });
/** By the name of the package. */
export const BOOKED: Readonly<Record<string, Booked>> = Object.fromEntries(Object.entries(files).map(([path, booked]) => [path.match(/([^/]+)\.ts$/)![1]!, booked]));
