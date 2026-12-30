import { afterEach, expect, test, vi } from "vitest";
import { Random } from "../src/engine/math.ts";
import { Save } from "../src/save.ts";
import { SAVE_KEY } from "../src/together/last-time.ts";

afterEach(() => vi.unstubAllGlobals());

test("once the browser has no room left, nothing that somebody has done since is taken away again", () => {
  const drawer = new Map<string, string>();
  let isFull = false;
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => drawer.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (isFull) throw new DOMException("full", "QuotaExceededError");
      drawer.set(key, value);
    },
  });
  const save = new Save();
  save.data.heard.push("wake");
  save.write();
  isFull = true;
  save.data.completed.push("genesis");
  save.data.finished = true;
  save.write();
  save.data.heard.push("brief-dao");
  save.write();
  const whileFull = structuredClone(save.data);
  isFull = false;
  save.write();
  const told = ({ completed, finished, heard }: Pick<Save["data"], "completed" | "finished" | "heard">) => ({ completed, finished, heard });
  const everything = { completed: ["genesis"], finished: true, heard: ["wake", "brief-dao"] };
  expect({ whileFull: told(whileFull), withRoomAgain: told(new Save().data) }).toEqual({ whileFull: everything, withRoomAgain: everything });
});

const drawerWith = (stored: unknown) => {
  const drawer = new Map<string, string>([[SAVE_KEY, JSON.stringify(stored)]]);
  vi.stubGlobal("localStorage", { getItem: (key: string) => drawer.get(key) ?? null, setItem: (key: string, value: string) => void drawer.set(key, value) });
  return drawer;
};
const NEW_FIELDS = { put: null, verdict: null, helps: null, thrown: null, rhythm: null, envelopePage: null, readBack: null, passedOn: null };
/** As somebody has it who played before any of the new fields was there. */
const OLDER = {
  completed: ["genesis", "dao", "kitties"], answered: ["dao"], heard: ["wake", "brief-dao", "stayed-up"], read: 61, halls: 24, finished: false, byHand: ["dao-bell"], cards: ["tin"], stamps: ["kitties"], toys: ["fox"], worn: "toad", played: 412.5, told: { x1: 12 }, music: 0.2,
  noticed: { isWhole: true, first: ["HODL"], read: 61, longest: { label: "HODL", seconds: 4 }, passed: 9, wrongs: 1, wrong: { about: "How many?", said: "One" } },
};
const LATER = {
  put: "dao", verdict: "something", helps: "jar", thrown: { toy: 13, times: 4 }, rhythm: [{ at: 0, isLong: true }, { at: 0.8, isLong: false }],
  envelopePage: { choices: ["wait", "yam", "leave", "take"], brokeAt: 0.7 }, readBack: { lines: ["genesis", "sock"] }, passedOn: "1AAAbQx9",
};

test("a save from before the new fields opens as it was, and starting again keeps what stays for good", () => {
  drawerWith(OLDER);
  const older = structuredClone(new Save().data);
  drawerWith({ ...OLDER, ...LATER, heard: ["wake", "after-envelope", "after-notebook", "after-days"] });
  const save = new Save();
  // Another tab, or the same one a moment later, says the same.
  save.write();
  const later = structuredClone(save.data);
  save.startAgain();
  const { envelopePage, passedOn, ...cleared } = NEW_FIELDS;
  const known = <T extends object>(like: T, data: object) => Object.fromEntries(Object.keys(like).map((field) => [field, data[field as never]]));
  expect({ older: known({ ...OLDER, ...NEW_FIELDS }, older), later: known(LATER, later), again: known({ ...LATER, heard: [], noticed: null, cards: [] }, save.data) }).toEqual({
    older: { ...OLDER, ...NEW_FIELDS, noticed: { ...OLDER.noticed, hands: { squeaks: 0, throws: 0, hits: 0, toots: 0 }, sold: null } },
    later: LATER,
    again: { ...cleared, envelopePage: LATER.envelopePage, passedOn: LATER.passedOn, heard: ["after-envelope", "after-notebook", "after-days"], noticed: null, cards: ["tin"] },
  });
});

test("a rhythm that was tooted since is kept, though there was none before", () => {
  drawerWith(OLDER);
  const save = new Save();
  save.data.rhythm = [{ at: 0, isLong: false }];
  save.write();
  save.data.rhythm = [{ at: 0, isLong: true }, { at: 0.5, isLong: false }];
  save.write();
  expect(new Save().data.rhythm).toEqual([{ at: 0, isLong: true }, { at: 0.5, isLong: false }]);
});

/** Each is one step past what may be there. */
const JUST_WRONG: Record<string, unknown[]> = {
  put: ["morning", "dyor"], verdict: ["probably"], helps: ["toString", "pigeon"],
  thrown: [{ toy: 14, times: 1 }, { toy: -1, times: 1 }, { toy: 0, times: 0 }, { toy: 0, times: 5 }, { toy: 0.5, times: 1 }],
  rhythm: [[], [{ at: 0.1, isLong: true }], [{ at: 0, isLong: 1 }], [{ at: 0, isLong: true }, { at: 0, isLong: true }], [{ at: 0, isLong: true }, { at: 30.1, isLong: true }], Array.from({ length: 7 }, (_, at) => ({ at, isLong: false }))],
  envelopePage: [{ choices: ["fly"], brokeAt: 0 }, { choices: [], brokeAt: 1.1 }, { choices: Array(13).fill("wait"), brokeAt: 0 }],
  readBack: ["kept", { lines: Array(5).fill("sock") }, { lines: ["x".repeat(40)] }],
  passedOn: ["", "1AAA", "2AAAbQx9", "1AAAbQx", "1AAAbQx!", `1AAA${"bQx9".repeat(25)}`],
};
test("what is one step past what may be there is as if nothing were there", () => {
  const read = Object.entries(JUST_WRONG).flatMap(([field, values]) => values.map((value) => {
    drawerWith({ [field]: value });
    return [field, value, new Save().data[field as never]];
  }));
  expect(read.filter(([, , data]) => data !== null)).toEqual([]);
});

const isOneOf = (...values: unknown[]) => (value: unknown) => values.includes(value);
const isNumberIn = (from: number, to: number) => (value: unknown) => typeof value === "number" && value >= from && value <= to;
const hasOnly = (looks: Record<string, (value: unknown) => boolean>) => (value: unknown) => typeof value === "object" && value !== null && Object.entries(looks).every(([key, isRight]) => isRight((value as Record<string, unknown>)[key]));
const isList = (most: number, isRight: (value: unknown) => boolean) => (value: unknown) => Array.isArray(value) && value.length <= most && value.every(isRight);
const isWord = (value: unknown) => typeof value === "string";
const orNull = (isRight: (value: unknown) => boolean) => (value: unknown) => value === null || isRight(value);
/** Written a second time, so that a mistake in the first has to be made twice. */
const VALID: Record<string, (value: unknown) => boolean> = {
  put: orNull(isOneOf("genesis", "dao", "kitties", "defi", "jpegs", "peg", "merge", "halt", "weekend", "letters", "head", "locks")),
  verdict: isOneOf(null, "nothing", "something"),
  helps: isOneOf(null, "jar", "ticket", "envelope"),
  thrown: orNull(hasOnly({ toy: isNumberIn(0, 13), times: isNumberIn(1, 4) })),
  rhythm: orNull(isList(6, hasOnly({ at: isNumberIn(0, 30), isLong: isOneOf(true, false) }))),
  envelopePage: orNull(hasOnly({ choices: isList(12, isWord), brokeAt: isNumberIn(0, 1) })),
  readBack: (value) => value === null || value === "torn" || hasOnly({ lines: isList(4, isWord) })(value),
  passedOn: orNull((value) => isWord(value) && (value as string).length <= 100),
  noticed: orNull(hasOnly({ isWhole: isOneOf(true, false), first: isList(1000, isWord), read: isNumberIn(0, Infinity), hands: hasOnly({ squeaks: isNumberIn(0, Infinity), throws: isNumberIn(0, Infinity), hits: isNumberIn(0, Infinity), toots: isNumberIn(0, Infinity) }), sold: orNull(isWord) })),
  told: (value) => typeof value === "object" && value !== null && !Array.isArray(value) && Object.values(value).every((at) => typeof at === "number"),
  ...Object.fromEntries(["read", "halls", "indexers", "eventsIndexed", "played", "catchRadius"].map((field) => [field, isNumberIn(0, Number.MAX_VALUE)])),
  ...Object.fromEntries(["completed", "answered", "heard", "byHand", "keepsakes", "cards", "stamps", "oddOnes", "boxes", "toys"].map((field) => [field, isList(1000, isWord)])),
};
/** Anything that a text editor can put there, and what is nearly right. */
function anyValue(random: Random, depth = 0): unknown {
  const values = [null, true, false, 0, -1, 0.5, 3, 14, 1e300, "", "torn", "jar", "morning", "genesis", "nothing", "1AAAbQx9", "1AAA", "x".repeat(300), [], {}, ["genesis", 3], ["wait", "yam"]];
  const at = Math.floor(random.next() * (values.length + (depth < 3 ? 12 : 0)));
  if (at < values.length) return values[at];
  const keys = ["toy", "times", "at", "isLong", "choices", "brokeAt", "lines", "isWhole", "first", "read", "longest", "passed", "wrongs", "wrong", "hands", "sold", "card", "back", "day", "tries"];
  if (at % 2) return Array.from({ length: Math.floor(random.next() * 9) }, () => anyValue(random, depth + 1));
  return Object.fromEntries(keys.filter(() => random.next() < 0.5).map((key) => [key, anyValue(random, depth + 1)]));
}
/** The same with one thing in it that isn't as it was, however deep. */
function nearly(value: unknown, random: Random): unknown {
  if (typeof value !== "object" || value === null || random.next() < 0.15) return anyValue(random);
  const keys = Object.keys(value);
  const changed = structuredClone(value) as Record<string, unknown>;
  const key = keys[Math.floor(random.next() * keys.length)];
  if (key !== undefined) changed[key] = nearly(changed[key], random);
  return changed;
}

test("whatever somebody has written into their save, 200 times over, a game comes out of it, and is the same the next time", () => {
  const random = new Random("strange saves");
  const good = { ...OLDER, ...LATER } as Record<string, unknown>;
  const wrong: string[] = [];
  let kept = 0;
  for (let i = 0; i < 200; i++) {
    const strange = Object.fromEntries(Object.keys(VALID).map((field) => [field, random.next() < 0.5 && field in good ? nearly(good[field], random) : anyValue(random)]));
    drawerWith(strange);
    const save = new Save();
    const first = structuredClone(save.data) as unknown as Record<string, unknown>;
    save.write();
    save.startAgain();
    drawerWith(first);
    const second = new Save().data;
    for (const [field, isRight] of Object.entries(VALID)) if (!isRight(first[field])) wrong.push(`${i} ${field}: ${JSON.stringify(first[field])}`);
    if (JSON.stringify(second) !== JSON.stringify(first)) wrong.push(`${i}: not the same twice`);
    kept += Object.keys(NEW_FIELDS).filter((field) => first[field] !== null).length;
  }
  expect({ wrong, someGetThrough: kept > 50 }).toEqual({ wrong: [], someGetThrough: true });
});
