import type { Cabin, CabinEvents, CabinState } from "../../src/cabin/cabin.ts";
import type { World } from "../model/world.ts";

/** The real room between two rides, with nobody who tells anything in it. Whatever isn't said is as at the very beginning. */
export async function realRoom({ services }: World, state: Partial<CabinState> = {}): Promise<Cabin> {
  const { Cabin: Room } = await import("../../src/cabin/cabin.ts");
  const atFirst: CabinState = { completed: [], progress: 0, mood: "ordinary", isOver: false, kept: new Set(), fresh: null, leadsTo: null, asks: null, pages: [], oddOnes: [], cards: [], tempts: new Set(), hasTodaysBox: false, hasBlanket: false, hasPhoneBook: false, sentFor: null, isAfterTin: false, score: {} as CabinState["score"] };
  return Room.load(services, { ...atFirst, ...state }, new Proxy({}, { get: () => () => {} }) as CabinEvents);
}
