// What GM-9 says about a thing, and when he keeps quiet about it.
import { expect, test } from "vitest";
import { type Sighting, type Told, ToldWhenSeen } from "../src/ride/told-when-seen.ts";
import type { RideLines } from "../src/story/script.ts";

const about = (hall: number, text: string, what?: RideLines["about"]): RideLines => ({ hall, lines: [["gm9", text]], ...(what && { about: what }) });
/** Rides for some seconds. `eyes` says which hall's thing is looked at and when somebody is busy. */
function ride(lines: readonly RideLines[], seconds: number, eyes: (time: number) => { at: number | null; past?: number; isBusy?: boolean }, told: Told = { data: { told: {}, played: 0 }, write() {} }) {
  const said: string[] = [];
  let now = 0;
  const teller = new ToldWhenSeen(lines, { say: ([line]) => void said.push(`${now.toFixed(1)} ${line![1]}`), told });
  for (let tick = 0; tick < seconds * 10; tick++) {
    now = tick / 10;
    told.data.played += 0.1;
    const { at, past = -1, isBusy = false } = eyes(now);
    teller.update(0.1, { isBusy, find: (_, hall): Sighting => (hall <= past ? { is: "past" } : hall === at ? { is: "lookedAt", at: null } : { is: "ahead" }) });
  }
  return said;
}

test("a scene is spoken of once somebody has looked at it for half a second, and only once", () => {
  const scene = about(1, "Two pizzas.", "scene");
  expect({
    looks: ride([scene], 30, (time) => ({ at: time >= 1 ? 1 : null })),
    glances: ride([scene], 30, (time) => ({ at: time % 1 < 0.3 ? 1 : null })),
    neverLooks: ride([scene], 30, (time) => ({ at: null, past: time > 5 ? 1 : 0 })),
  }).toEqual({ looks: ["1.4 Two pizzas."], glances: [], neverLooks: [] });
});

test("two remarks have six quiet seconds between them, and what is gone by then is never said", () => {
  const scenes = [about(1, "One.", "scene"), about(2, "Two.", "scene"), about(3, "Three.", "scene")];
  const eyes = (time: number) => ({ at: time < 2 ? 1 : time < 4 ? 2 : 3, past: time < 2 ? 0 : time < 4 ? 1 : 2, isBusy: time > 0.5 && time < 1.5 });
  expect(ride(scenes, 20, eyes)).toEqual(["0.4 One.", "7.5 Three."]);
});

test("what was said isn't said again for ten minutes of riding, unless the wagon waits for it", () => {
  const lines = [about(1, "Two pizzas.", "scene"), about(2, "Hold the light on it.", "lamp")];
  const told: Told = { data: { told: {}, played: 0 }, write() {} };
  const eyes = (time: number) => ({ at: time < 10 ? 1 : 2 });
  const rides = [ride(lines, 20, eyes, told), ride(lines, 20, eyes, told)];
  told.data.played += 600;
  expect([...rides, ride(lines, 20, eyes, told)].map((said) => said.map((line) => line.slice(line.indexOf(" ") + 1)))).toEqual([["Two pizzas.", "Hold the light on it."], ["Hold the light on it."], ["Two pizzas.", "Hold the light on it."]]);
});
