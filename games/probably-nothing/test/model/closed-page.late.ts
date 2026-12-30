import { expect, test } from "vitest";
import type { SaveData } from "../../src/save.ts";
import { beginEvening, type Evening } from "./evening.ts";
import { plainGuest } from "./guests.ts";
import { openWorld } from "./world.ts";

const TIMES = 20;
const PICTURES = 30;
/** Halls that somebody may have to ride again. */
const MOST_AGAIN = 2;
/** What nobody may lose. */
const KEPT = ["cards", "toys", "completed", "stamps", "keepsakes"] as const satisfies (keyof SaveData)[];

interface Closed {
  where: string;
  hall: number;
  /** What was on the disk just then. */
  kept: string;
}
const disk = (): string => localStorage.getItem([...Array(localStorage.length).keys()].map((i) => localStorage.key(i)!).find((key) => localStorage.getItem(key)!.includes('"completed"'))!)!;
/** Plays on for as long as `isOn` says so. */
async function goOn(evening: Evening, isOn: () => boolean): Promise<void> {
  const guest = plainGuest();
  while (!evening.ended && isOn()) {
    await evening.goOn();
    guest(evening, 1 / PICTURES);
  }
}

test(`whoever closes the page in a hall, ${TIMES} times, is there again and has lost nothing`, async () => {
  const world = await openWorld();
  const whole = await beginEvening(world, PICTURES);
  const halls: Closed[] = [];
  await goOn(whole, () => {
    const { ride, where } = whole;
    const last = halls.at(-1);
    if (ride && (last?.where !== where || last.hall !== ride.hallIndex)) halls.push({ where, hall: ride.hallIndex, kept: disk() });
    return true;
  });
  world.reseed(1);
  const closed = halls.map((one) => ({ one, chance: Math.random() })).sort((one, other) => one.chance - other.chance).slice(0, TIMES).map(({ one }) => one);
  const lost: string[] = [];
  for (const { where, hall, kept } of closed) {
    const before = JSON.parse(kept) as SaveData;
    world.startAgain({ save: before });
    const evening = await beginEvening(world, PICTURES);
    await goOn(evening, () => evening.ride === null && evening.seconds < 60);
    // It is taken on to its hall once it is there.
    const here = evening.seconds;
    await goOn(evening, () => evening.seconds < here + 0.5);
    const wrong = [
      ...(evening.where === where ? [] : [`opens in "${evening.where}"`]),
      ...(evening.ride && hall - evening.ride.hallIndex > MOST_AGAIN ? [`opens in hall ${evening.ride.hallIndex}`] : []),
      ...KEPT.flatMap((what) => before[what].filter((one) => !(world.services.save.data[what] as string[]).includes(one)).map((one) => `has lost ${one} of its ${what}`)),
    ];
    await goOn(evening, () => evening.where === where);
    const { errors } = evening;
    if (evening.where === where && !evening.ended) wrong.push("never comes to the next room");
    lost.push(...[...wrong, ...errors].map((what) => `Closed in hall ${hall} of the ${where}: ${what}`));
  }
  expect(lost).toEqual([]);
});
