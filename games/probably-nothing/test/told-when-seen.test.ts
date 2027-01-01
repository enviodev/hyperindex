// What GM-9 says about a thing, and when he keeps quiet about it.
import { expect, test } from "vitest";
import { voiceKey } from "../src/story/lines.ts";
import { entriesOf, type Sighting, type Told, sayOnlyOnce, ToldWhenSeen } from "../src/ride/told-when-seen.ts";
import type { RideLines } from "../src/story/script.ts";

const about = (hall: number, text: string, what?: RideLines["about"]): RideLines => ({ hall, lines: [["gm9", text]], ...(what && { about: what }) });
/** Rides for some seconds. `eyes` says which hall's thing is looked at and when somebody is busy. */
function ride(lines: readonly RideLines[], seconds: number, eyes: (time: number) => { at: number | null; past?: number; isBusy?: boolean; isFreeForThings?: boolean }, told: Told = { data: { told: {}, played: 0 }, write() {} }) {
  const said: string[] = [];
  let now = 0;
  const teller = new ToldWhenSeen(entriesOf(lines), { say: ([line]) => void said.push(`${now.toFixed(1)} ${line![1]}`), told });
  for (let tick = 0; tick < seconds * 10; tick++) {
    now = tick / 10;
    told.data.played += 0.1;
    const { at, past = -1, isBusy = false, isFreeForThings = false } = eyes(now);
    teller.update(0.1, { isBusy, isFreeForThings, find: (_, hall): Sighting => (hall <= past ? { is: "past" } : hall === at ? { is: "lookedAt", at: null } : { is: "ahead" }) });
  }
  return said;
}

test("a thing is spoken of once somebody has looked at it for a moment, and only once", () => {
  const scene = about(1, "Two pizzas.", "kitty");
  expect({
    looks: ride([scene], 30, (time) => ({ at: time >= 1 ? 1 : null })),
    glances: ride([scene], 30, (time) => ({ at: time % 1 < 0.05 ? 1 : null })),
    neverLooks: ride([scene], 30, (time) => ({ at: null, past: time > 5 ? 1 : 0 })),
  }).toEqual({ looks: ["1.1 Two pizzas."], glances: [], neverLooks: [] });
});

test("whoever turns to the next thing is told about it as soon as they mean it, while somebody still speaks of the last", () => {
  const eyes = (time: number) => ({ at: time < 2 ? 1 : time < 4 ? 2 : 3, isBusy: time > 0.2, isFreeForThings: true });
  expect(ride([about(1, "One.", "kitty"), about(2, "Two.", "kitty"), about(3, "Three.", "kitty")], 20, eyes)).toEqual(["0.1 One.", "2.4 Two.", "4.4 Three."]);
});

test("a remark waits while the wagon waits for something, or somebody is told what to do, and then it is made", () => {
  expect(ride([about(1, "Two pizzas.", "kitty")], 20, (time) => ({ at: 1, isBusy: time < 1 }))).toEqual(["1.1 Two pizzas."]);
});

test("what was said isn't said again for ten minutes of riding, unless the wagon waits for it", () => {
  const lines = [about(1, "Two pizzas.", "kitty"), about(2, "Hold the light on it.", "lamp")];
  const told: Told = { data: { told: {}, played: 0 }, write() {} };
  const eyes = (time: number) => ({ at: time < 10 ? 1 : 2 });
  const rides = [ride(lines, 20, eyes, told), ride(lines, 20, eyes, told)];
  told.data.played += 600;
  expect([...rides, ride(lines, 20, eyes, told)].map((said) => said.map((line) => line.slice(line.indexOf(" ") + 1)))).toEqual([["Two pizzas.", "Hold the light on it."], ["Hold the light on it."], ["Two pizzas.", "Hold the light on it."]]);
});

test("looking away and back a hundred times gives it once, and a hand that only passes over it never does", () => {
  const scene = about(1, "Two pizzas.", "kitty");
  expect([ride([scene], 200, (time) => ({ at: time % 2 < 1 ? 1 : null })).length, ride([scene], 200, (time) => ({ at: time % 1 < 0.05 ? 1 : null })).length]).toEqual([1, 0]);
});

test("in ten rides in a row nobody hears a remark twice within ten minutes", () => {
  const told: Told = { data: { told: {}, played: 0 }, write() {} };
  const lines = [about(0, "Here we are."), ...Array.from({ length: 12 }, (_, i) => about(i, `Remark ${i % 9}.`, "kitty")), about(12, "There we were.")];
  const saidAt = new Map<string, number[]>();
  for (let i = 0; i < 10; i++) {
    const start = told.data.played;
    for (const line of ride(lines, 170, (time) => ({ at: Math.floor(time / 12), past: Math.floor(time / 12) - 1 }), told)) {
      const [time, text] = [Number.parseFloat(line), line.slice(line.indexOf(" ") + 1)];
      if (text.startsWith("Remark")) saidAt.set(text, [...(saidAt.get(text) ?? []), start + time]);
    }
  }
  const least = Math.min(...[...saidAt.values()].flatMap((times) => times.slice(1).map((time, i) => time - times[i]!)));
  expect({ remarks: saidAt.size, isFarApart: least >= 600, repeats: least < Infinity }).toEqual({ remarks: 9, isFarApart: true, repeats: true });
});

test("a scene is told once the wagon stands before it, in peace, and again to somebody who goes away and comes back", () => {
  const said: string[] = [];
  let now = 0;
  const teller = new ToldWhenSeen(entriesOf([about(1, "Two pizzas.", "scene"), about(2, "A shed.", [1, 1, 1])]), { say: ([line]) => void said.push(`${now} ${line![1]}`), told: { data: { told: {}, played: 0 }, write() {} } });
  const standsAt = (time: number) => (time < 5 ? null : time < 15 ? 1 : time < 20 ? null : time < 30 ? 2 : time < 35 ? null : 1);
  for (; now < 45; now++) teller.update(1, { isBusy: now === 5 || now === 6, find: (_, hall): Sighting => (hall === standsAt(now) ? { is: "stop", at: null } : { is: "ahead" }) });
  expect(said).toEqual(["7 Two pizzas.", "20 A shed.", "35 Two pizzas."]);
});

test("a line that names no thing says where one is", () => {
  const lines = [about(0, "Here we are."), about(2, "There we were.")];
  expect(ride(lines, 30, (time) => ({ at: Math.floor(time / 10) }))).toEqual(["0.0 Here we are.", "20.0 There we were."]);
});

test("of two remarks about one thing the one that was made longest ago is made, and the other isn't kept for later", () => {
  const lines = [about(1, "Old.", "kitty"), about(1, "Older.", "kitty")];
  const told: Told = { data: { told: { [voiceKey("gm9", "Old.")]: 100, [voiceKey("gm9", "Older.")]: 50 }, played: 5000 }, write() {} };
  expect(ride(lines, 60, () => ({ at: 1 }), told)).toEqual(["0.1 Older."]);
});

test("what somebody reads and the story is still to say is left to the story, and whoever reads it again within ten minutes hears nothing", () => {
  const said: string[] = [];
  const told: Told = { data: { told: {}, played: 0 }, write() {} };
  const envelope = about(8, "Ines sent money.", [-2, 1, 11]);
  const teller = new ToldWhenSeen(entriesOf([about(0, "Here we are."), envelope]), { say: ([line]) => void said.push(line![1]), told });
  const reads = () => teller.answer(envelope.lines, { isBusy: false });
  reads();
  const before = [...said];
  teller.update(0.1, { isBusy: false, find: (_, hall): Sighting => (hall === 8 ? { is: "stop", at: null } : { is: "ahead" }) });
  reads();
  expect({ before, said }).toEqual({ before: [], said: ["Ines sent money."] });
});

test("an answer comes once in ten minutes of riding, one that is only funny once comes once in a game, and none into what somebody is saying", () => {
  const said: string[] = [];
  const told: Told = { data: { told: {}, played: 0 }, write() {} };
  /** Three rides, one of them much later. */
  for (const played of [0, 300, 700]) {
    told.data.played = played;
    const teller = new ToldWhenSeen([], { say: ([line]) => void said.push(`${played} ${line![1]}`), told });
    for (const [text, isBusy, onlyEver] of [["Hello.", true, false], ["Hello.", false, false], ["Hello.", false, false], ["Ouch.", false, true], ["Ouch.", false, true]] as const) teller.answer([["gm9", text]], { isBusy, onlyEver });
    for (const isGiven of [false, true]) sayOnlyOnce(told, ["gm9", "A duck."], ([, text]) => isGiven && said.push(`${played} ${text}`) > 0);
  }
  expect(said).toEqual(["0 Hello.", "0 Ouch.", "0 A duck.", "700 Hello."]);
});

test("two scenes that stand close together are both told: the second waits until the first is over and it has been quiet for a while", () => {
  const said: string[] = [];
  let [now, busyUntil] = [0, 0];
  const teller = new ToldWhenSeen(entriesOf([about(1, "The bank has broken.", "scene"), about(2, "The dollar falls.", "scene"), about(3, "A cat.", "kitty")]), { say: ([line]) => { said.push(`${now} ${line![1]}`); busyUntil = now + 6; }, told: { data: { told: {}, played: 0 }, write() {} } });
  for (; now < 40; now++) teller.update(1, { isBusy: now < busyUntil, isResting: now < busyUntil + 4, find: (_, hall): Sighting => (hall === 3 ? { is: "lookedAt", at: null } : (hall === 1 ? now >= 2 && now < 12 : now >= 3 && now < 18) ? { is: "stop", at: null } : { is: "ahead" }) });
  expect(said).toEqual(["4 The bank has broken.", "14 The dollar falls.", "24 A cat."]);
});

test("where one is comes before the first scene, though that is near enough to be told of, too", () => {
  const said: string[] = [];
  const told: Told = { data: { told: {}, played: 0 }, write() {} };
  const teller = new ToldWhenSeen(entriesOf([about(0, "2010."), about(1, "Two pizzas.", "scene"), about(9, "Home.")]), { say: ([line]) => void said.push(line![1]), told });
  // Somebody speaks at first, and the story waits for that.
  for (let tick = 0; tick < 20; tick++) teller.update(0.1, { isBusy: tick < 5 || tick === 6, isResting: tick === 7, find: (what, hall) => (hall === 9 ? { is: "ahead" } : what === "scene" ? { is: "stop", at: null } : { is: "lookedAt", at: null }) });
  expect(said).toEqual(["2010.", "Two pizzas."]);
});

test("a remark that was cut off before its point is made again, and one that had got to it isn't", () => {
  const told: Told = { data: { told: {}, played: 0 }, write: () => {} }, said: string[] = [];
  const teller = new ToldWhenSeen([about(1, "One.", "kitty"), about(2, "Two.", "kitty"), about(3, "Three.", "kitty")].map((entry) => ({ ...entry, kind: "remark" })), { told, say: ([line]) => void said.push(line![1]) });
  const look = (at: number, isMostlySaid: boolean) => {
    for (let i = 0; i < 6; i++) teller.update(0.1, { isBusy: said.length > 0, isFreeForThings: true, isMostlySaid, find: (_, hall): Sighting => (hall === at ? { is: "lookedAt", at: null } : { is: "ahead" }) });
  };
  for (const [at, isMostlySaid] of [[1, false], [2, false], [1, true], [2, true], [3, true]] as const) look(at, isMostlySaid);
  expect(said).toEqual(["One.", "Two.", "One.", "Three."]);
});
