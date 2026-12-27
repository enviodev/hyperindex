import type { ChapterId } from "../../shared/chapters.ts";
import type { Line } from "./script.ts";

export type FlapId = "boss" | "maker" | "mistake" | "double" | "yield" | "copy" | "dollar" | "electricity" | "shop" | "caller" | "tea" | "twins";
export interface FlapWords {
  /** The boards fill the longest stretches of a ride where the wagon had nothing to stop for. */
  ride: ChapterId;
  hall: number;
  side: -1 | 1;
  /** In crayon on the flap, a row at a time, and under it. */
  asks: readonly string[];
  answers: readonly string[];
  /** GM-9, once it is open. */
  line: Line;
}

/**
 * Boards with a flap to lift, as in a book for a small child: outside it asks, and inside is the answer.
 * Send one and get two back: https://www.sec.gov/resources-for-investors/investor-alerts-bulletins/digital-asset-crypto-asset-securities-investor-alert
 * Two addresses that look like twins: https://support.metamask.io/stay-safe/protect-yourself/wallet-and-hardware/address-poisoning-scams/
 * As much electricity as a country before, and as a small town after: https://ethereum.org/energy-consumption/
 */
export const FLAPS: Record<FlapId, FlapWords> = {
  boss: { ride: "genesis", hall: 14, side: 1, asks: ["WHO IS THE BOSS?"], answers: ["NOBODY"], line: ["gm9", "No boss. Thousands of computers all keep the same notebook."] },
  maker: { ride: "genesis", hall: 33, side: -1, asks: ["WHO INVENTED IT?"], answers: ["NOBODY KNOWS"], line: ["gm9", "Somebody with a made-up name. One day they stopped writing back."] },
  mistake: { ride: "dao", hall: 39, side: 1, asks: ["THE MACHINE IS WRONG.", "WHO CAN STOP IT?"], answers: ["OOPS"], line: ["gm9", "A machine does what it's told, mistakes and all. So now people check first."] },
  double: { ride: "kitties", hall: 34, side: 1, asks: ["SEND 1,", "GET 2 BACK!"], answers: ["YOU GET 0"], line: ["gm9", "Nobody sends two back for one. That trick is older than the internet."] },
  yield: { ride: "defi", hall: 28, side: -1, asks: ["FREE MONEY!", "WHO PAYS?"], answers: ["MAYBE YOU"], line: ["gm9", "Always ask who pays for a present. If nobody knows, it may be you."] },
  copy: { ride: "jpegs", hall: 19, side: 1, asks: ["CAN I COPY", "THIS PICTURE?"], answers: ["YES. LOOK!"], line: ["gm9", "Anybody can copy it. What people buy is a line that says it's theirs."] },
  dollar: { ride: "peg", hall: 18, side: 1, asks: ["IS THIS COIN", "WORTH A DOLLAR?"], answers: ["LOOK IN THE JAR"], line: ["gm9", "A dollar coin needs a dollar in the jar. This jar has a button in it."] },
  electricity: { ride: "merge", hall: 31, side: 1, asks: ["HOW MUCH", "ELECTRICITY NOW?"], answers: ["A TINY BIT"], line: ["gm9", "It was as much as a whole country. Now it's about a small town."] },
  shop: { ride: "halt", hall: 14, side: 1, asks: ["THE SHOP HAS MY COINS.", "WHOSE ARE THEY?"], answers: ["WHO HAS THE KEY?"], line: ["gm9", "Not your keys, not your coins, people say. The shop has the key here."] },
  caller: { ride: "weekend", hall: 14, side: -1, asks: ["THE BANK IS SHUT.", "SO WHO IS RINGING?"], answers: ["HANG UP"], line: ["gm9", "When people are worried, tricksters ring. Hang up, and ring the bank yourself."] },
  tea: { ride: "weekend", hall: 21, side: 1, asks: ["EVERYBODY RUNS.", "SHOULD I?"], answers: ["TEA FIRST"], line: ["gm9", "Most mistakes are made in a hurry. A cup of tea takes four minutes."] },
  twins: { ride: "letters", hall: 25, side: 1, asks: ["TWO ADDRESSES.", "ARE THEY THE SAME?"], answers: ["LOOK IN THE MIDDLE"], line: ["gm9", "The ends are the same, and the middle isn't. Tricksters do that on purpose."] },
};
export const flapsOf = (look: string): (FlapWords & { id: FlapId })[] => (Object.entries(FLAPS) as [FlapId, FlapWords][]).flatMap(([id, flap]) => (flap.ride === look ? [{ id, ...flap }] : []));
