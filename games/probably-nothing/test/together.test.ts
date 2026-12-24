import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { type AddressInfo, connect } from "node:net";
import * as THREE from "three";
import { afterEach, expect, test, vi } from "vitest";
import { Relay, type RelayLimits } from "../server/together.ts";
import { CHAPTERS } from "../shared/chapters.ts";
import type { LevelData } from "../shared/types.ts";
import type { RecordedRun } from "../shared/recording.ts";
import { CARDS } from "../src/collapse/cards.ts";
import { FORKS } from "../src/collapse/forks.ts";
import { formatAnswer } from "../src/story/lines.ts";
import { COPY_NOTE, DOOR, SLIPS, TOGETHER } from "../src/story/together-lines.ts";
import { Companions, type Railway } from "../src/together/companions.ts";
import { decodeLamps, encodeLamps, type Lamp, newPartyId, readFragment } from "../src/together/lamp-code.ts";
import { KEEPSAKES, LAMP_COLORS, LAMP_NAMES, RIDES } from "../src/together/lamp-list.ts";
import { chain, Lamps } from "../src/together/lamps.ts";
import { Companion, Party } from "../src/together/party.ts";
import { POSTCARDS } from "../src/together/postcard-words.ts";
import { type FromRelay, readFromRelay, readToRelay, writeFromRelay, writeToRelay } from "../src/together/protocol.ts";
import { cardFrom, visitFrom } from "../src/together/visit.ts";

const read = <T>(name: string): T => JSON.parse(readFileSync(new URL(`../public/data/${name}.json`, import.meta.url), "utf8"));
const lamp = (changes: Partial<Lamp> = {}): Lamp => ({ color: 5, name: 0, serial: 142, keepsake: 4, ride: 3, answered: true, hands: 1, ...changes });
const endings: (() => unknown)[] = [];
afterEach(async () => {
  for (const end of endings.splice(0).reverse()) await end();
  vi.unstubAllGlobals();
});

// ---- Lamps in links ----

test("a link brings eight lamps exactly as they were lit", () => {
  const lamps = Array.from({ length: 8 }, (_, i) => lamp({ color: 9, name: 63, serial: 255 - i, keepsake: 11, ride: 12, answered: i % 2 === 0, hands: 31 }));
  const code = encodeLamps(lamps);
  expect({ letters: code.length, lamps: decodeLamps(code) }).toEqual({ letters: 47, lamps });
});

test("links that are already out there keep working", () => {
  expect(decodeLamps("EVAjkOGF2xSiwe0")).toEqual([
    { color: 5, name: 0, serial: 142, keepsake: 4, ride: 3, answered: true, hands: 1 },
    { color: 8, name: 23, serial: 108, keepsake: 5, ride: 2, answered: true, hands: 2 },
  ]);
});

test("a code that is cut short, changed, forged or not a code at all brings nothing", () => {
  const code = encodeLamps([lamp(), lamp({ name: 7, hands: 4 })]);
  const cut = Array.from({ length: code.length }, (_, i) => code.slice(0, i));
  const changed = [...code].flatMap((letter, i) => [..."AZaz09-_"].filter((other) => other !== letter).map((other) => code.slice(0, i) + other + code.slice(i + 1)));
  const forged = [lamp({ color: 10 }), lamp({ keepsake: 12 }), lamp({ ride: 13 }), lamp({ hands: 0 })].map((one) => encodeLamps([one]));
  const hostile = ["", "<script>alert(1)</script>", "__proto__", "javascript:alert(1)", "%00%00%00%00%00%00", "🦆🦆🦆🦆🦆🦆🦆🦆🦆🦆", `${code}=`, code + code, "A".repeat(47), "A".repeat(1e6), `${code}\n`];
  expect([...cut, ...changed, ...forged, ...hostile].filter((one) => decodeLamps(one) !== null)).toEqual([]);
});

test("the address is read for a lamp and a party, and nothing else in it matters", () => {
  const code = encodeLamps([lamp()]);
  const id = newPartyId();
  const nothing = { lamps: null, party: null, card: null };
  expect([`#lamp=${code}`, `#party=${id}&lamp=${code}&evil=1`, `#party=${id}x`, "#lamp", "#__proto__=1", "", `#lamp=${code}${"&".repeat(300)}`].map(readFragment)).toEqual([
    { ...nothing, lamps: [lamp()] }, { ...nothing, lamps: [lamp()], party: id }, nothing, nothing, nothing, nothing, nothing,
  ]);
});

test("a lamp goes from hand to hand, and its owner sees how far it has been when it comes home", () => {
  const people = Array.from({ length: 4 }, (_, i) => {
    const kept = new Map<string, string>();
    const lamps = new Lamps({ getItem: (key) => kept.get(key) ?? null, setItem: (key, value) => void kept.set(key, value) });
    lamps.own = lamp({ name: i, serial: i });
    return lamps;
  });
  const [ana, ben, cleo, dan] = people as [Lamps, Lamps, Lamps, Lamps];
  const pass = (from: Lamps, to: Lamps) => to.receive(decodeLamps(from.passOn())!);
  pass(ana, ben);
  pass(ben, cleo);
  const again = pass(ben, cleo);
  pass(cleo, dan);
  const home = pass(dan, ana);
  const handsOf = (lamps: Lamp[]) => Object.fromEntries(lamps.map(({ name, hands }) => [LAMP_NAMES[name], hands]));
  expect({ again, home: home && { kind: home.kind, hands: home.kind === "came-home" && home.hands }, ana: handsOf(ana.given), dan: handsOf(dan.given) }).toEqual({
    again: null,
    home: { kind: "came-home", hands: 4 },
    ana: { Mabel: 2, Biscuit: 3, Pudding: 1 },
    dan: { Mabel: 1, Biscuit: 2, Otto: 3 },
  });
});

test("when there is no more room, the newest and the most travelled lamps go on", () => {
  const given = Array.from({ length: 8 }, (_, i) => lamp({ name: i + 1, hands: [1, 5, 2, 31, 3, 9, 4, 7][i]! }));
  expect(chain(lamp({ hands: 9 }), given).map(({ name, hands }) => [name, hands])).toEqual([[0, 1], [1, 2], [4, 31], [6, 10], [8, 8], [2, 6], [7, 5], [5, 4]]);
});

test("a scribbled over drawer gives a new lamp, not a broken game", () => {
  const scribbles = ["{", "null", "7", '{"own":7,"given":{}}', '{"own":"AAAAAAAAAA","given":"<img>"}', '[["own"]]'];
  const lamps = scribbles.map((scribble) => new Lamps({ getItem: () => scribble, setItem: () => {} }));
  expect(lamps.map(({ own, given }) => [decodeLamps(encodeLamps([own])) !== null, given])).toEqual(scribbles.map(() => [true, []]));
});

test("the lists only have room for what the code can hold", () => {
  expect({ names: new Set(LAMP_NAMES).size, colors: LAMP_COLORS.length <= 16, keepsakes: KEEPSAKES.length <= 16, rides: RIDES.length <= 16, long: LAMP_NAMES.filter((name) => !/^[A-Z][a-z]{1,10}$/.test(name)) }).toEqual({ names: 64, colors: true, keepsakes: true, rides: true, long: [] });
});

// ---- Postcards, words and links to one ride ----

test("every postcard tells the truth: the block, the second and the answer are the recorded ones", () => {
  const runs = read<Record<string, RecordedRun>>("indexers");
  const wrong = RIDES.flatMap((ride) => {
    const { block, time, answer } = POSTCARDS[ride];
    const { blocks } = read<LevelData>(`level-${ride === "morning" ? "head" : ride}`);
    const isThere = blocks.some((one) => one.number === block && one.time === time);
    const question = CHAPTERS.find(({ id }) => id === ride)?.question;
    if (!question) return isThere ? [] : [ride];
    const { contract, event, measure } = question.answer;
    const kind = question.measures[measure]!.measure;
    const recorded = formatAnswer(runs[`${ride}-${contract}${event}${measure}`]!.frames.at(-1)![3], kind.kind === "sum" ? kind.decimals : 0);
    return isThere && answer.replace(" times", "") === recorded ? [] : [`${ride}: ${answer} is ${recorded}`];
  });
  expect(wrong).toEqual([]);
});

test("what is said and printed is short and plain", () => {
  const texts = [...Object.values(TOGETHER).flat().map(([, text]) => text), ...Object.values(SLIPS), ...Object.values(COPY_NOTE), ...Object.values(DOOR), ...Object.values(POSTCARDS).flatMap(({ question, remark }) => [question, remark])];
  expect(texts.filter((text) => text.length > 170 || /[\u2013\u2014]/.test(text))).toEqual([]);
});

test("a link to a ride goes straight there, unless that would give the story away", () => {
  const visits = ["?ride=kitties", "?ride=kitties&hall=0", "?ride=genesis&hall=99", "?ride=locks", "?ride=morning", "?ride=dyor", "?ride=constructor", ""];
  expect([visits.map((search) => visitFrom(search, [])), visitFrom("?ride=locks", ["locks"])]).toEqual([
    [{ ride: "kitties", hall: 16 }, { ride: "kitties", hall: 0 }, { ride: "genesis", hall: 38 }, null, null, null, null, null],
    { ride: "locks", hall: 11 },
  ]);
});

test("a link to a card starts shortly before the thing on it, unless that is in the room or gives the story away", () => {
  const pages = [...CARDS.map(({ id }) => `/play-blockchain/${id}`), "/games/tin.html", "/play-blockchain/", "/play-blockchain/tins", "/tin/"];
  expect(pages.map((page) => [page, cardFrom(page), visitFrom("", [], page)])).toEqual([
    ...CARDS.map(({ id }) => {
      const fork = FORKS[id];
      const starts = fork && "ride" in fork && !["head", "locks"].includes(fork.ride) ? { ride: fork.ride, hall: Math.max(0, fork.hall - 8) } : null;
      return [`/play-blockchain/${id}`, id, starts];
    }),
    ["/games/tin.html", "tin", null], ["/play-blockchain/", null, null], ["/play-blockchain/tins", null, null], ["/tin/", null, null],
  ]);
});

// ---- What is said on the line ----

const HERE = { at: 1000, ride: 2, block: 4680000, z: -5000, speed: 640, aim: [120, 150, 900] as [number, number, number], isPaused: false };

test("messages survive the journey, and anything else is refused", () => {
  const who = { color: 1, name: 2, serial: 3 };
  const party = newPartyId();
  const toRelay = [{ kind: "hello", party, who }, { kind: "here", here: HERE }, { kind: "read", read: { ride: 11, block: 1, hall: 3, record: 9 } }, { kind: "whistle" }] as const;
  const fromRelay: FromRelay[] = [{ kind: "welcome", seat: 1, others: [{ seat: 0, who }] }, { kind: "joined", seat: 7, who }, { kind: "left", seat: 3 }, { kind: "said", seat: 0, said: { kind: "here", here: HERE } }];
  const refused = ["", "{}", "null", "[]", '["w",1]', '["h"]', '["h",1,2,3,4,5,6,7,8,2]', '["h",1,99,3,4,5,6,7,8,0]', '["h",1,2,3,1e99,5,6,7,8,0]', '["h","1",2,3,4,5,6,7,8,0]', '["r",0,0,0,-1]', '["chat","hello"]', `["hello",1,"${party}",1,2,"<b>"]`, `["hello",1,"short",1,2,3]`, "[".repeat(5000)];
  expect({
    toRelay: toRelay.map((message) => readToRelay(writeToRelay(message))),
    fromRelay: fromRelay.map((message) => readFromRelay(writeFromRelay(message))),
    refused: refused.flatMap((text) => [readToRelay(text), readFromRelay(text)]).filter((message) => message !== null),
    outdated: readToRelay(`["hello",99,"${party}",1,2,3]`),
  }).toEqual({ toRelay, fromRelay, refused: [], outdated: "outdated" });
});

test("somebody whose clock is hours off is drawn where they were a moment ago", () => {
  const companion = new Companion(0, lamp());
  // Their clock says 9,000,000 when ours says 50. Messages take 40 ms, and one of them 200.
  for (let i = 0; i <= 10; i++) companion.hear({ ...HERE, at: 9_000_000 + i * 125, z: -i * 80 }, 50 + i * 125 + (i === 5 ? 200 : 40));
  const now = 50 + 1250 + 40;
  const zs = [0, 100, 260, 460, 5000].map((later) => Math.round(companion.at(now + later)!.z));
  // Between two steps, at the last one, a little further on their own speed, and then they stay put.
  expect({ zs, quiet: [companion.isQuiet(now + 2000), companion.isQuiet(now + 4000)] }).toEqual({ zs: [-634, -698, -800, -928, -1248], quiet: [false, true] });
});

// ---- The relay ----

async function startRelay(limits: Partial<RelayLimits> = {}): Promise<{ relay: Relay; port: number; address: string }> {
  const relay = new Relay({ limits });
  const server = createServer();
  relay.attachTo(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  endings.push(() => {
    relay.close();
    server.closeAllConnections();
    server.close();
  });
  const { port } = server.address() as AddressInfo;
  return { relay, port, address: `ws://127.0.0.1:${port}/together` };
}
/** Browsers send where they come from by themselves. */
const fromTheGame = (address: string) => new WebSocket(address, { headers: { origin: "http://localhost:2140" } } as unknown as string[]);
interface Guest {
  socket: WebSocket;
  heard: unknown[];
  closed: Promise<number>;
}
async function guest(address: string, say: (string | Uint8Array<ArrayBuffer>)[] = []): Promise<Guest> {
  const socket = fromTheGame(address);
  const heard: unknown[] = [];
  socket.onmessage = ({ data }) => heard.push(JSON.parse(data));
  const closed = new Promise<number>((done) => (socket.onclose = ({ code }) => done(code)));
  endings.push(() => socket.close());
  await new Promise((done) => {
    socket.onopen = done;
    socket.onerror = done;
  });
  for (const message of say) socket.send(message);
  return { socket, heard, closed };
}
const hello = (party: string, name = 0) => writeToRelay({ kind: "hello", party, who: { color: 0, name, serial: 0 } });

test("a party hears each other and nobody else does", async () => {
  const { relay, address } = await startRelay();
  const [ours, theirs] = [newPartyId(), newPartyId()];
  const ana = await guest(address, [hello(ours, 1)]);
  await vi.waitFor(() => expect(ana.heard).toHaveLength(1));
  const ben = await guest(address, [hello(ours, 2)]);
  const stranger = await guest(address, [hello(theirs, 3)]);
  await vi.waitFor(() => expect([ana.heard.length, ben.heard.length, stranger.heard.length]).toEqual([2, 1, 1]));
  ana.socket.send(writeToRelay({ kind: "whistle" }));
  ben.socket.send(writeToRelay({ kind: "here", here: HERE }));
  await vi.waitFor(() => expect([ana.heard.length, ben.heard.length]).toEqual([3, 2]));
  ben.socket.close();
  await vi.waitFor(() => expect(ana.heard).toHaveLength(4));
  expect({ ana: ana.heard, ben: ben.heard, stranger: stranger.heard, count: relay.count }).toEqual({
    ana: [["welcome", 0, []], ["joined", 1, 0, 2, 0], ["said", 1, "h", 1000, 2, 4680000, -5000, 640, 120, 150, 900, 0], ["left", 1]],
    ben: [["welcome", 1, [[0, 0, 1, 0]]], ["said", 0, "w"]],
    stranger: [["welcome", 0, []]],
    count: { parties: 2, guests: 2 },
  });
});

test("the relay hangs up on whoever is rude, and the others don't notice", async () => {
  const { relay, address } = await startRelay({ patience: 20, helloMilliseconds: 150 });
  const party = newPartyId();
  const kind = await guest(address, [hello(party)]);
  const rude: Record<string, (string | Uint8Array<ArrayBuffer>)[]> = {
    garbage: ["🦆"], notJson: ["{{{{"], tooLong: ["x".repeat(300)], farTooLong: ["x".repeat(200_000)], binary: [new Uint8Array([1, 2, 3])],
    noHello: [writeToRelay({ kind: "whistle" })], nothing: [], twiceHello: [hello(party), hello(party)], chat: [hello(party), '["chat","buy my coin"]'],
    outdated: [`["hello",0,"${party}",0,0,0]`], flood: [hello(party), ...Array.from({ length: 80 }, () => writeToRelay({ kind: "whistle" }))],
  };
  const codes = Object.fromEntries(await Promise.all(Object.entries(rude).map(async ([name, say]) => [name, await (await guest(address, say)).closed])));
  await vi.waitFor(() => expect(relay.count).toEqual({ parties: 1, guests: 1 }));
  // The flood was cut to its first burst, and what little comes back in a moment.
  const whistles = kind.heard.filter((message) => (message as unknown[])[2] === "w").length;
  expect({ codes, isCut: whistles >= 39 && whistles < 50, isStillThere: kind.socket.readyState === WebSocket.OPEN }).toEqual({
    codes: { garbage: 1007, notJson: 1007, tooLong: 1009, farTooLong: 1009, binary: 1003, noHello: 1007, nothing: 1008, twiceHello: 1007, chat: 1007, outdated: 4003, flood: 1008 },
    isCut: true,
    isStillThere: true,
  });
});

test("bytes that aren't a WebSocket, a stranger's page and a ninth guest are turned away", async () => {
  const { relay, port, address } = await startRelay();
  const raw = (text: string) => new Promise<string>((done) => {
    const socket = connect(port, "127.0.0.1", () => socket.write(text));
    let answer = "";
    socket.on("data", (data) => (answer += data));
    socket.on("close", () => done(answer.split("\r\n")[0]!));
    socket.on("error", () => {});
  });
  const upgrade = (headers: string, path = "/together") => `GET ${path} HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\n${headers}\r\n\r\n`;
  const key = "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nOrigin: ";
  const party = newPartyId();
  const guests = await Promise.all(Array.from({ length: 9 }, () => guest(address, [hello(party)])));
  const ninth = await Promise.race(guests.map(({ closed }) => closed));
  expect({
    stranger: await raw(upgrade(`${key}https://evil.example`)), nullOrigin: await raw(upgrade(`${key}null`)), lookalike: await raw(upgrade(`${key}http://localhost.evil.example`)),
    noKey: await raw(upgrade("Origin: http://localhost:1")), elsewhere: await raw(upgrade(`${key}http://localhost:1`, "/admin")),
    unmasked: await raw(`${upgrade(`${key}http://localhost:1`)}\x81\x02hi`), ninth, count: relay.count,
  }).toEqual({
    stranger: "HTTP/1.1 403 Forbidden", nullOrigin: "HTTP/1.1 403 Forbidden", lookalike: "HTTP/1.1 403 Forbidden",
    noKey: "HTTP/1.1 400 Bad Request", elsewhere: "", unmasked: "HTTP/1.1 101 Switching Protocols", ninth: 4001, count: { parties: 1, guests: 8 },
  });
});

test("whoever goes silent is let go, and a party ends after its time", async () => {
  const { relay, port, address } = await startRelay({ pingMilliseconds: 40, silenceMilliseconds: 250, partyMilliseconds: 700 });
  const [longParty, silentParty] = [newPartyId(), newPartyId()];
  // A browser answers pings by itself. This one has crashed with the line still open.
  const text = Buffer.from(hello(silentParty));
  const crashed = connect(port, "127.0.0.1", () => crashed.write(`GET /together HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nOrigin: http://localhost:1\r\n\r\n`));
  crashed.once("data", () => crashed.write(Buffer.concat([Buffer.from([0x81, 0x80 | text.length, 0, 0, 0, 0]), text])));
  crashed.on("error", () => {});
  endings.push(() => crashed.destroy());
  const alive = await guest(address, [hello(longParty)]);
  await vi.waitFor(() => expect(relay.count.parties).toBe(2));
  await vi.waitFor(() => expect(relay.count.parties).toBe(1));
  const wasAlive = alive.socket.readyState === WebSocket.OPEN;
  expect({ wasAlive, code: await alive.closed, count: relay.count }).toEqual({ wasAlive: true, code: 4002, count: { parties: 0, guests: 0 } });
});

test("sixty people in ten parties, half of whom leave without a word, leave nothing behind", async () => {
  const { relay, address } = await startRelay();
  const parties = Array.from({ length: 10 }, newPartyId);
  const everybody = await Promise.all(Array.from({ length: 60 }, (_, i) => guest(address, [hello(parties[i % 10]!, i)])));
  await vi.waitFor(() => expect(relay.count).toEqual({ parties: 10, guests: 60 }));
  for (const { socket } of everybody) for (let step = 0; step < 10; step++) socket.send(writeToRelay({ kind: "here", here: { ...HERE, at: step } }));
  await vi.waitFor(() => expect(everybody.map(({ heard }) => heard.filter((message) => (message as unknown[])[0] === "said").length)).toEqual(everybody.map(() => 50)));
  for (const { socket } of everybody) socket.close();
  await vi.waitFor(() => expect(relay.count).toEqual({ parties: 0, guests: 0 }));
});

test("two players find each other, one comes back after a lost line, and without a relay nothing happens", async () => {
  const { relay, address } = await startRelay();
  const id = newPartyId();
  const events: string[] = [];
  const make = (name: number, to = address) => {
    const party = new Party({ address: to, id, who: lamp({ name }), open: fromTheGame });
    party.events = { joined: ({ who }) => events.push(`${name} meets ${who.name}`), whistled: ({ who }) => events.push(`${name} hears ${who.name}`), left: ({ who }) => events.push(`${name} loses ${who.name}`) };
    endings.push(() => party.leave());
    return party;
  };
  const ana = make(1);
  await vi.waitFor(() => expect(relay.count.guests).toBe(1));
  const ben = make(2);
  await vi.waitFor(() => expect(ana.companions.size + ben.companions.size).toBe(2));
  ben.say({ kind: "whistle" });
  ben.here(HERE);
  await vi.waitFor(() => expect(ana.meeting).toEqual({ ride: 2, block: 4680000, z: -50 }));
  (ben as unknown as { socket: WebSocket }).socket.close();
  await vi.waitFor(() => expect(events).toContain("1 loses 2"));
  await vi.waitFor(() => expect(events.filter((event) => event === "1 meets 2")).toHaveLength(2), 3000);
  const alone = make(3, "ws://127.0.0.1:1/together");
  alone.here(HERE);
  const refused = new Party({ address: "not an address", id, who: lamp(), open: fromTheGame });
  expect({ events: events.toSorted(), alone: alone.meeting, refused: refused.isOver }).toEqual({ events: ["1 hears 2", "1 loses 2", "1 meets 2", "1 meets 2", "2 loses 1", "2 meets 1", "2 meets 1"], alone: null, refused: true });
});

// ---- On a ride ----

function railway(look: string): Railway & { printed: string[] } {
  vi.stubGlobal("document", { createElement: () => ({ getContext: () => ({ fillRect() {}, fillText() {} }) }) });
  const printed: string[] = [];
  const { blocks } = read<LevelData>(`level-${look}`);
  const halls = blocks.map((_, hall) => ({ records: Array.from({ length: 4 }, (_, i) => ({ hall, read: false, position: new THREE.Vector3(i % 2 ? 2 : -2, 1.5, -hall * 13 - i * 3) })) }));
  return {
    printed, scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), z: 0, speed: 6.4, charge: 0.05, braked: false, isStanding: false, level: { blocks }, brakes: new Map(),
    get hallIndex() {
      return Math.floor(-this.z / 13);
    },
    tunnel: { halls, markRead: (record: { read: boolean }) => (record.read = true) } as unknown as Railway["tunnel"],
    cart: { printer: { print: (who, text) => void printed.push(`${who}: ${text}`) } },
    services: { audio: { toot: () => {} }, talk: { busy: false, say: async (lines) => void printed.push(...lines.map(([, text]) => text)) } },
  };
}
function travel(ride: Railway, companions: Companions, seconds: number): void {
  for (let left = seconds; left > 0; left -= 1 / 30) {
    ride.z -= ride.speed / 30;
    companions.update(1 / 30, new THREE.Vector3(2, 1.5, ride.z - 8));
  }
}

test("in the last ride a friend's lamp stays behind until the whistle, comes first and by name, and reads", () => {
  const ride = railway("locks");
  const companions = new Companions({ ride, rideId: "locks", given: [lamp({ name: 2 }), lamp({ name: 3 }), lamp({ name: 4 })], party: null });
  travel(ride, companions, 6);
  const before = companions.helping;
  companions.whistle();
  const first = companions.helping;
  travel(ride, companions, 8);
  companions.whistle();
  const readBySomebody = ride.tunnel.halls.flatMap(({ records }) => records).filter((record) => record.read).length;
  expect({ before, first, then: companions.helping, printed: ride.printed, didRead: readBySomebody > 2 }).toEqual({ before: 0, first: 1, then: 3, printed: [TOGETHER.staysBehind[0]![1], "MABEL: You rang.", TOGETHER.comesFirst[0]![1]], didRead: true });
});

test("riding together: a whistle brings light when a friend is near, and whoever is far in front eases off", () => {
  let now = 0;
  const sent: unknown[] = [];
  const socket = { readyState: 1, send: (text: string) => void sent.push(JSON.parse(text)), close() {}, onopen: null, onmessage: null, onclose: null } as unknown as WebSocket;
  const party = new Party({ address: "", id: newPartyId(), who: lamp(), open: () => socket, now: () => now });
  const hear = (text: string) => socket.onmessage!({ data: text } as MessageEvent);
  hear(writeFromRelay({ kind: "welcome", seat: 1, others: [{ seat: 0, who: lamp({ name: 9 }) }] }));
  const ride = railway("kitties");
  ride.z = -100;
  const companions = new Companions({ ride, rideId: "kitties", given: [], party });
  // The friend is 30 m behind, just as fast.
  for (let i = 0; i < 90; i++) {
    now += 1000 / 30;
    ride.z -= 6.4 / 30;
    if (i % 4 === 0) hear(writeFromRelay({ kind: "said", seat: 0, said: { kind: "here", here: { ...HERE, at: Math.round(now), z: Math.round((ride.z + 30) * 100) } } }));
    companions.update(1 / 30, new THREE.Vector3(2, 1.5, ride.z - 8));
  }
  companions.whistle();
  const { charge } = ride;
  companions.whistle();
  const easedTo = ride.brakes.get("together")!;
  companions.dispose();
  expect({ charge, twice: ride.charge, eased: easedTo > 0.74 && easedTo < 0.8, whistles: sent.filter((message) => (message as unknown[])[0] === "w").length, presence: sent.some((message) => (message as unknown[])[0] === "h"), brakes: ride.brakes.size, printed: ride.printed }).toEqual({
    charge: 0.55, twice: 0.55, eased: true, whistles: 2, presence: true, brakes: 0, printed: [TOGETHER.somebodyIsThere[0]![1], TOGETHER.ringForLight[0]![1]],
  });
});
