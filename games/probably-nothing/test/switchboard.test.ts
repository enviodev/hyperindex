// At the end of the ride through the night three lamps blink. Whoever is put through to the Helpline is who it tells of in the morning.
import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { CALLER_WORDS, CALLERS } from "../src/play/machines/caller-card.ts";
import { BLINKS, calling, Switchboard } from "../src/play/machines/switchboard.ts";
import { CURTAIN_SECONDS } from "../src/ride/endings.ts";
import { type Caller, type Line, SWITCHBOARD, WHO_CALLED } from "../src/story/script.ts";
import { PAUSE_SECONDS } from "../src/story/talk.ts";
import { paperOnly } from "./paper-only.ts";
import { type AtTheEnd, eyeAt, onScreen, SCREENS, secondsOf, standAt } from "./shared/at-the-end.ts";

beforeEach(() => {
  paperOnly();
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("one lamp blinks after another, never two at once and never faster than one a second, and where nothing moves all three shine", () => {
  const times = Array.from({ length: 12 * 60 }, (_, i) => i / 60);
  const lit = times.map((time) => calling(time, false).map((share) => share > 0));
  const begins = times.filter((_, i) => i > 0 && lit[i]!.some((isLit, lamp) => isLit && !lit[i - 1]![lamp]));
  expect({
    atOnce: Math.max(...lit.map((lamps) => lamps.filter(Boolean).length)), apart: Math.min(...begins.slice(1).map((at, i) => Math.round((at - begins[i]!) * 10) / 10)),
    all: CALLERS.map((_, lamp) => Math.max(...times.map((time) => calling(time, false)[lamp]!))), calm: [...new Set(times.flatMap((time) => calling(time, true)))],
  }).toEqual({ atOnce: 1, apart: BLINKS.apart, all: [1, 1, 1], calm: [0.5] });
});

const cards = ({ ride }: AtTheEnd): Record<Caller, THREE.Object3D> => Object.fromEntries(CALLERS.map((caller) => [caller, ride.scene.getObjectByName(`card ${caller}`)!])) as Record<Caller, THREE.Object3D>;
test("on every screen the cards with their lamps and the plug are all in the picture, within reach, and as wide as a finger", async () => {
  const place = await standAt("locks");
  const board = place.ride.scene.getObjectByName("the switchboard and all that is on it")!;
  const parts = [...Object.values(cards(place)).map((card) => card.parent!), board.getObjectByName("the plug")!];
  const seen = Object.fromEntries(Object.entries(SCREENS).map(([name, size]) => {
    const eye = eyeAt(place, size);
    const boxes = parts.map((part) => onScreen(eye, part, size));
    const metres = parts.map((part) => part.getWorldPosition(new THREE.Vector3()).distanceTo(eye.position));
    // Half a lamp's distance to the next is where a finger that misses one gets the other.
    const [first, second] = parts.slice(0, 2).map((part) => (part.getWorldPosition(new THREE.Vector3()).project(eye).x * size[0]) / 2);
    return [name, { isInside: boxes.every(({ isInside }) => isInside), isWide: boxes.slice(0, 3).every(({ wide, high }) => Math.min(wide, high) >= 40), areApart: second! - first! >= 40, isInReach: Math.max(...metres) < 4.5 }];
  }));
  const fine = { isInside: true, isWide: true, areApart: true, isInReach: true };
  // Held on its side a phone is low, and each is 37 pixels wide: there a finger has all of the way to the next one.
  expect(seen).toEqual({ computer: fine, phone: fine, "phone on its side": { ...fine, isWide: false } });
});

/** Somebody at the last stop who does `act` as soon as they may, so many seconds later. */
async function ends({ after = 0, isHeard = true, act }: { after?: number; isHeard?: boolean; act?: (place: AtTheEnd) => void }) {
  const place = await standAt("locks", { isHeard });
  const { hands } = place.ride;
  let [openAt, didAt, endedAt, leftToSay]: [number | null, number | null, number | null, number] = [null, null, null, 0];
  void place.ending.arrive(place.ride).then(() => {
    endedAt = place.second;
    leftToSay = place.talk.secondsLeft;
  });
  await place.run(45, () => {
    if (endedAt !== null) return;
    if (hands.breathing.length > 0) openAt ??= place.second;
    if (openAt === null || didAt !== null || !act || place.second < openAt + after) return;
    didAt = place.second;
    act(place);
  });
  const heard = place.said.map(({ text, stoppedAt }) => (stoppedAt === null ? text : `${text} (cut off)`));
  return { heard, helps: place.helps, didAt, endedAt, leftToSay, at: (text: string) => place.said.find((one) => one.text === text)!.second };
}
const plugInto = (caller: Caller) => ({ ride: { hands } }: AtTheEnd) => {
  const [plug] = hands.breathing;
  if (plug?.verb === "carry") hands.help({ do: "carry", grip: plug, to: plug.sockets.find(({ id }) => id === caller)! });
};
const texts = [...SWITCHBOARD.calling, ...SWITCHBOARD.answered].map(([, text]) => text);

test("what a card says is what GM-9 calls that in the morning", () => {
  const unsaid = CALLERS.filter((caller) => !WHO_CALLED[caller].some(([, text]) => new RegExp(`\\b${CALLER_WORDS[caller]}\\b`, "i").test(text)));
  expect(unsaid).toEqual([]);
});

test("whoever the plug is put under is put through and kept, all of the story is told whenever that is, and the curtain closes over the last word", async () => {
  const early = await ends({ after: 0.3, act: plugInto("jar") });
  const late = await ends({ after: 9, act: plugInto("ticket") });
  const quiet = await ends({ after: 3, isHeard: false, act: plugInto("envelope") });
  const all = [early, late, quiet];
  expect({
    helps: all.map(({ helps }) => helps), heard: all.map(({ heard }) => heard),
    // Whoever hears it may see the curtain close meanwhile. Whoever reads it has read it.
    stillToSay: all.map(({ leftToSay }) => (leftToSay === 0 ? "nothing" : leftToSay < CURTAIN_SECONDS ? "less than the curtain takes" : "too much")),
    isAnsweredSoon: late.at(texts[2]!) - late.didAt! < 0.7,
  }).toEqual({ helps: ["jar", "ticket", "envelope"], heard: [texts, texts, texts], stillToSay: ["less than the curtain takes", "less than the curtain takes", "nothing"], isAnsweredSoon: true });
});

test("whoever does nothing sees it done, and whoever wants to go on needn't wait for that", async () => {
  const [waits, goesOn] = [await ends({}), await ends({ after: 1, act: ({ ride }) => ride.onLever!() })];
  const after = (from: number, to: number) => Math.round(to - from);
  expect({ waits: { helps: waits.helps, seconds: after(waits.at(texts[1]!), waits.at(texts[2]!)) }, goesOn: { helps: goesOn.helps, isSooner: goesOn.endedAt! < waits.endedAt! - 10, heard: goesOn.heard } }).toEqual({
    waits: { helps: "envelope", seconds: 18 }, goesOn: { helps: "envelope", isSooner: true, heard: texts },
  });
});

test("somebody quick is home at most three seconds later than when they were only told that it could help somebody", async () => {
  const { endedAt } = await ends({ after: 3, act: plugInto("ticket") });
  const told: Line[] = [SWITCHBOARD.calling[0]!, ["gm9", "You could really help somebody. That's what a helpline is for."]];
  const before = 2 + told.reduce((sum, line) => sum + secondsOf(line) + PAUSE_SECONDS, 0) + 1;
  expect(endedAt! - before).toBeLessThanOrEqual(3);
});

test("one press on a picture is enough, a tap on the plug answers whoever calls just then, and nobody is put through twice", async () => {
  const board = await Switchboard.load();
  const put: string[] = [];
  board.onAsked = (caller) => void put.push(`asked for ${caller}`);
  board.onConnected = (caller) => void put.push(`connected ${caller}`);
  board.isOpen = true;
  const first = [0, 1.3, 1.2].map((seconds) => (board.update(seconds, false), board.plug.verb === "carry" && board.plug.sockets[0]!.id));
  for (const grip of board.grips) if (grip.verb === "press") grip.onPress();
  const { plug } = board;
  if (plug.verb === "carry") for (const caller of ["ticket", "jar"] as const) plug.onDrop(board.socketOf(caller), new THREE.Vector3());
  for (let i = 0; i < 120; i++) board.update(1 / 60, false);
  expect({ first, put, lit: board.lit.map(Math.round), open: board.grips.filter(({ enabled }) => enabled).length }).toEqual({
    first: ["jar", "ticket", "envelope"], put: ["asked for jar", "asked for ticket", "asked for envelope", "connected ticket"], lit: [0, 1, 0], open: 0,
  });
});

test("in the morning each of them has their own call, and the Helpline never asks for words, money or keys", () => {
  const calls = Object.values(WHO_CALLED).map((lines) => lines.map(([who, text]) => `${who}: ${text}`).join(" "));
  const asks = [...SWITCHBOARD.calling, ...SWITCHBOARD.answered, ...Object.values(WHO_CALLED).flat()].filter(([who, text]) => who === "helpline" && !text.includes("I don't need") && /\b(give|send|tell|need|want)\b[^.?!]*\b(words?|money|coins?|keys?)\b/i.test(text)).map(([, text]) => text);
  expect({ own: new Set(calls).size, asks }).toEqual({ own: CALLERS.length, asks: [] });
});
