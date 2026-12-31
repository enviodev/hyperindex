import { expect, test } from "vitest";
import type { Grip } from "../../src/play/hands.ts";
import type { Ride } from "../../src/ride/ride.ts";
import { type RideId, RIDES } from "../../src/together/rides.ts";
import { play, type Player } from "./play.ts";
import { plot } from "./plot.ts";
import type { World } from "./world.ts";

/** Seconds. The ride home has no job, and ends with a visit that takes two minutes. */
const VISIT = 120;
/** Everybody who does something else than what ./rides-judged.ts has recorded, with the seconds that a ride may take them, and that they may stand at one step of a job. Whoever presses anywhere does so by chance: of ten seeds on halt and on letters the longest took 273 s. */
const LONGEST = { "touches the wrong thing": { ride: 190, stand: 60 }, "presses anywhere": { ride: 280, stand: 60 }, "hurries on": { ride: 110, stand: 6 } } as const satisfies Partial<Record<Player, { ride: number; stand: number }>>;
type Odd = keyof typeof LONGEST;
const ODD = Object.keys(LONGEST) as Odd[];

/** Every ride comes to its end for everybody, whatever they do, and nobody is kept at a job. Each ride has one of them, half of the rides by mouse and half on a phone. With `isForAll` every ride has all three, on both. */
export function everyRideEnds(opening: Promise<World>, { isForAll = false } = {}): void {
  if (isForAll) for (const player of ODD) test.each(RIDES)(`the ride %s ends for somebody who ${player}`, async (id) => expect(await wrongWith(await opening, id, player)).toEqual([]));
  else
    test("half of the rides end for somebody who does something else than what is asked", async () => {
      const world = await opening;
      const isOnPhone = world.canvas.clientWidth < world.canvas.clientHeight;
      const wrong: string[] = [];
      for (const [i, id] of RIDES.entries()) {
        const player = ODD[i % ODD.length]!;
        if (i % 2 === Number(isOnPhone)) wrong.push(...(await wrongWith(world, id, player)).map((what) => `The ride ${id}, for somebody who ${player}: ${what}`));
      }
      expect(wrong).toEqual([]);
    });
}
/** Every line that nobody has to ask for. */
const TOLD = new Set(plot().filter(({ isAside }) => !isAside).map(({ text }) => text));
/** Pictures, and seconds at the end of a recording in which nobody speaks any more. */
const [PRESSES_HIM_AT, BREATH] = [20, 0.26];
const press = ({ hands }: Ride, id: string) => (hands as unknown as { take(grip: Grip): void }).take([...(hands as unknown as { states: Map<Grip, unknown> }).states.keys()].find((grip) => grip.id === id)!);
async function wrongWith(world: World, id: RideId, player: Odd): Promise<string[]> {
  world.reseed(1);
  const ride = await world.ride(id);
  const said = world.spoken.length;
  const falls: number[] = [];
  let played = 0;
  const { seconds, longestStand, done, hall } = await play(world, ride, player, {
    // Nobody knows yet that a press on whoever speaks is a word about something else.
    each() {
      if (played++ === PRESSES_HIM_AT && player === "touches the wrong thing") press(ride, "gm9");
      // When everything comes down, nobody goes on talking.
      if ((ride as unknown as { temptations: readonly { isFalling: boolean }[] }).temptations.some(({ isFalling }) => isFalling)) falls.push(world.second);
    },
  });
  const heardOf = world.spoken.slice(said).map(({ line, second, seconds: lasts, stoppedAt }) => ({ text: line[1], isWhole: stoppedAt === null || second + lasts - stoppedAt < BREATH || falls.some((at) => Math.abs(at - stoppedAt) < 0.2) }));
  // One of them is enough, however often it is said.
  const whole = new Set(heardOf.filter(({ isWhole }) => isWhole).map(({ text }) => text));
  const cutOff = heardOf.filter(({ text }) => TOLD.has(text) && !whole.has(text)).map(({ text }) => `never heard to its end: ${text}`);
  ride.dispose();
  world.services.talk.hush();
  const { ride: longest, stand } = LONGEST[player];
  return [
    ...(player === "touches the wrong thing" ? cutOff : []),
    ...(seconds === null ? [`it only got to hall ${hall}`] : seconds > longest + (id === "morning" ? VISIT : 0) ? [`it took ${seconds} s`] : []),
    ...(longestStand.seconds > stand ? [`the wagon stood for ${longestStand.seconds} s at "${longestStand.at}"`] : []),
    ...(done.length === 0 && id !== "morning" ? ["no job was finished"] : []),
  ];
}
