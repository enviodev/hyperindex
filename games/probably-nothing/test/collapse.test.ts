import { beforeEach, expect, test, vi } from "vitest";
import { type Been, wayBackTo } from "../src/collapse/forks.ts";
import { CARDS } from "../src/collapse/cards.ts";
import { Save } from "../src/save.ts";
import { RIDES } from "../src/together/lamp-list.ts";

const KEY = "probably-nothing-2";
beforeEach(() => {
  const stored = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => void stored.set(key, value) });
});

test("a card that nobody has answered is still there after the page is loaded again", () => {
  const save = new Save();
  const showing = { card: "cats", back: { to: "ride", ride: "kitties", hall: 22 } } as const;
  Object.assign(save.data, { cards: ["cats"], showing });
  save.write();
  expect(new Save().data).toEqual({ ...save.data, cards: ["cats"], showing });
});

test("starting again forgets the story, and keeps the cards and everything that the score is made of", () => {
  const save = new Save();
  const before = structuredClone(save.data);
  const kept = { cards: ["tin" as const, "words" as const], stamps: ["defi"], oddOnes: ["dao"], hasAsked: true, byHand: ["dao-lever"], keepsakes: ["dao"], music: 0.1 };
  Object.assign(save.data, { ...kept, completed: ["genesis", "dao"], answered: ["dao"], heard: ["wake", "first-card", "back-up"], finished: true, showing: { card: "tin", back: { to: "room", beside: "tin" } } });
  save.startAgain();
  expect([save.data, new Save().data]).toEqual([1, 2].map(() => ({ ...before, ...kept, heard: ["first-card", "back-up"] })));
});

test("a save that is broken, or that a newer version wrote, still opens, with whatever can be understood of it", () => {
  const start = new Save().data;
  const saves = [
    { completed: ["genesis"], cards: ["tin", "nope"], showing: { card: "nope", back: { to: "room", beside: null } } },
    { completed: ["genesis"], cards: null, heard: "wake", music: "loud", quality: "best" },
    { completed: ["genesis"], showing: { card: "cats", back: { to: "ride", ride: "nope", hall: 3 } } },
    { completed: ["genesis"], showing: { card: "cats" } },
    { completed: ["nowhere", "genesis", "genesis", "morning"], answered: ["nowhere"], keepsakes: ["constructor"], stamps: ["nowhere"], oddOnes: ["nowhere"], byHand: ["constructor-lever"], toys: ["nothing"] },
  ].map((stored) => JSON.stringify(stored));
  const opened = [...saves, '{"completed":["gen', "null", "7"].map((stored) => {
    localStorage.setItem(KEY, stored);
    return new Save().data;
  });
  const begun = { ...start, completed: ["genesis"] };
  expect(opened).toEqual([{ ...begun, cards: ["tin"] }, begun, begun, begun, begun, start, start, start]);
});

test("two tabs keep each other's cards, a card from a newer version stays, and starting again takes none away", () => {
  localStorage.setItem(KEY, JSON.stringify({ completed: ["genesis"], cards: ["nope"] }));
  const [first, second] = [new Save(), new Save()];
  first.data.cards.push("tin");
  first.write();
  second.data.cueCard = false;
  second.data.cards.push("cats");
  second.write();
  const kept = JSON.parse(localStorage.getItem(KEY)!);
  first.startAgain();
  second.write();
  const restarted = new Save().data;
  expect([kept.cards, kept.cueCard, restarted.cards, restarted.completed]).toEqual([["nope", "tin", "cats"], false, ["tin", "cats"], []]);
});

test("a friend's link alone hasn't started anybody's story", () => {
  const started = [[], ["first-card", "back-up", "on-the-string"], ["first-card", "brief-genesis"]].map((heard) => {
    const save = new Save();
    save.data.heard = heard;
    return save.started;
  });
  expect(started).toEqual([false, false, true]);
});

test("a card on the string leads back to a ride without counting as having ridden it, and gives nothing away", () => {
  const been = { nobody: [], halfway: ["genesis", "dao", "kitties"], everywhere: [...RIDES] };
  const ways = (who: Been) => Object.fromEntries(CARDS.map(({ id }) => [id, ((way) => way && [way.to === "room" ? way.beside : way.to === "ride" ? `${way.ride} ${way.hall}` : null, "isVisit" in way])(wayBackTo(id, who))]).filter(([, way]) => way));
  const tempts = { nobody: new Set(["tin"] as const), halfway: new Set(["tin", "rubber"] as const) };
  expect([ways({ completed: been.nobody, tempts: tempts.nobody }), ways({ completed: been.halfway, tempts: tempts.halfway }), ways({ completed: been.everywhere, tempts: new Set() })]).toEqual([
    { tin: ["tin", false], cats: ["kitties 25", true], yams: ["defi 29", true], twins: ["merge 20", true], doorman: ["letters 9", true] },
    { tin: ["tin", false], rubber: ["rubber", false], cats: ["kitties 25", false], yams: ["defi 29", true], twins: ["merge 20", true], doorman: ["letters 9", true] },
    { cats: ["kitties 25", false], yams: ["defi 29", false], twins: ["merge 20", false], doorman: ["letters 9", false], robot: ["head 13", false], snooze: ["locks 0", false], "stayed-up": ["morning 18", false] },
  ]);
});

test("toys that were kept and the mask that is on come back, and a mask that nobody knows doesn't", () => {
  const keep = (data: object) => {
    localStorage.setItem(KEY, JSON.stringify(data));
    const { toys, worn } = new Save().data;
    return { toys, worn };
  };
  expect([keep({ toys: ["sock", "fox"], worn: "fox" }), keep({ toys: ["sock", 3], worn: "nonsense" }), keep({})]).toEqual([{ toys: ["sock", "fox"], worn: "fox" }, { toys: ["sock"], worn: null }, { toys: [], worn: null }]);
});
