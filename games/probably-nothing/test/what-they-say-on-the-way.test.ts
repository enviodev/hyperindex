// What is said on the way: only about things that are there, and short enough to be heard while they are.
import { readFileSync } from "node:fs";
import * as THREE from "three";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import type { RecordedRun } from "../shared/recording.ts";
import type { LevelBlock, LevelData } from "../shared/types.ts";
import { FORKS } from "../src/collapse/forks.ts";
import { LANES } from "../src/life/kinds.ts";
import { crew } from "../src/life/postings.ts";
import { jobsFor } from "../src/play/jobs/index.ts";
import { littleHall } from "../src/play/little-things.ts";
import { mirrorHall } from "../src/ride/dressing-up.ts";
import { bookOf } from "../src/ride/hall-book.ts";
import { LOOKS } from "../src/ride/looks-of-rides.ts";
import { lyingHalls } from "../src/ride/lying-toys.ts";
import type { Ride } from "../src/ride/ride.ts";
import { roomHalls } from "../src/ride/rooms/index.ts";
import { PEOPLE_AT, TOY_X } from "../src/ride/rooms/market.ts";
import { loadSetPiece } from "../src/ride/set-pieces.ts";
import { sightHalls } from "../src/ride/sights/index.ts";
import { entriesOf } from "../src/ride/told-when-seen.ts";
import { drawOtherDays } from "../src/ride/when.ts";
import { everyRecording } from "../src/story/lines.ts";
import { BARKS, type Line, MORNING, type RideLines, STORY } from "../src/story/script.ts";
import { type RideId, RIDES } from "../src/together/rides.ts";
import { HallPlan } from "../src/world/hall-plan.ts";
import { HALL_LENGTH } from "../src/world/hall-light.ts";
import { STYLES } from "../src/world/looks.ts";
import { paperOnly } from "./paper-only.ts";

vi.mock("../src/world/toys.ts", async (original) => ({ ...(await original<object>()), loadToyModel: async () => ({ parts: [] }) }));
vi.mock("../src/world/assets.ts", async (original) => ({ ...(await original<object>()), loadModel: async () => ({ parts: [] }), place: async () => new THREE.Group() }));
beforeAll(paperOnly);
afterAll(() => vi.unstubAllGlobals());

const read = <T>(path: string): T => JSON.parse(readFileSync(new URL(`../public/data/${path}.json`, import.meta.url), "utf8"));
const linesOf = (ride: RideId): RideLines[] => (ride === "morning" ? MORNING.ride : STORY[ride].ride);
function blocksOf(ride: RideId): LevelBlock[] {
  const level = read<LevelData>(`level-${ride === "morning" ? "head" : ride}`);
  if (ride === "morning") level.blocks = level.blocks.slice(-20);
  drawOtherDays(level, ride);
  return level.blocks;
}

/** What stands or hangs in a hall for the ride's own sake, seen from above: metres from the middle of the line, and into the hall. */
async function thingsIn(ride: RideId, blocks: readonly LevelBlock[], hall: number): Promise<{ x: number; into: number }[]> {
  const things: { x: number; into: number }[] = [];
  const { style } = LOOKS[ride];
  const jobs = jobsFor(ride).map((make) => make().claims);
  const claimed = [...sightHalls(ride), ...roomHalls(ride), littleHall(ride), mirrorHall(ride), ...lyingHalls(ride), ...Object.values(FORKS).flatMap((fork) => (fork && "ride" in fork && fork.ride === ride ? [fork.hall] : []))];
  const isClaimed = (other: number) => claimed.includes(other) || jobs.some(([from, to]) => other >= from && other <= to);
  const data = blocks[hall]!;
  const plan = new HallPlan({ data, index: hall, along: hall / blocks.length, open: false, quiet: false, claimed: isClaimed(hall), walked: false, sunny: 1, shelved: [], kept: STYLES[style].keptBays(hall), taken: [] }, STYLES[style]);
  STYLES[style].build(plan);
  for (const side of [-1, 1]) {
    const shown = Array.from({ length: HALL_LENGTH * 20 }, (_, i) => i / 20).filter((into) => plan.isShown(side, into));
    if (shown.length > 0) things.push({ x: side * plan.wall, into: (shown[0]! + shown.at(-1)!) / 2 });
  }
  for (const { part, matrix: { elements } } of plan.placed) if (part === "book") things.push({ x: elements[12]!, into: -elements[14]! - hall * HALL_LENGTH });
  things.push(...crew({ look: style, hall, hash: data.hash, fullness: data.fullness, isClaimed }).map(({ side, into, posting }) => ({ x: side * (posting.lane ?? LANES.wall), into })));
  if (roomHalls(ride).includes(hall)) things.push({ x: TOY_X, into: PEOPLE_AT });
  for (const { x, into } of bookOf(ride).filter((entry) => entry.kind === "envelope" && entry.hall === hall)) things.push({ x: -(x[0] + x[1]) / 2, into: (into[0] + into[1]) / 2 });
  const scene = new THREE.Scene();
  const halls = blocks.map((data, index) => ({ data, index, records: [] }));
  const silent: unknown = new Proxy(() => silent, { get: () => silent });
  const piece = await loadSetPiece(ride);
  piece.start?.({ scene, isClaimed, hallIndex: hall, z: -hall * HALL_LENGTH, spots: [], hands: silent, services: silent, life: silent, brakes: new Map(), tunnel: { halls, style: STYLES[style], walk() {}, claim() {}, switchOn() {} } } as unknown as Ride);
  const at = new THREE.Vector3();
  const add = () => void things.push({ x: at.x, into: -at.z - hall * HALL_LENGTH });
  scene.traverse((node) => {
    if (node instanceof THREE.InstancedMesh) for (let i = 0; i < node.count; i++) at.setFromMatrixPosition(new THREE.Matrix4().fromArray(node.instanceMatrix.array, i * 16)), add();
    else if (node instanceof THREE.Mesh) node.getWorldPosition(at), add();
  });
  return things;
}

/** Halls in which a kind of thing has to turn up, from the one on that names it. */
const SOON = 4;
/** Metres from what is named to where it is: the edge of a thing that doesn't say how large it is. */
const NEAR = 0.7;
test("whatever is said on the way can be said, and is about something that is there", async () => {
  const wrong: string[] = [];
  for (const ride of RIDES) {
    const [lines, blocks] = [linesOf(ride), blocksOf(ride)];
    const heard = entriesOf(lines).map(({ hall, lines }) => `${hall} ${lines[0]![1]}`);
    for (const { hall, about, lines: [first] } of lines) {
      const entry = `${ride} ${hall}: ${first![1]}`;
      if (!heard.includes(`${hall} ${first![1]}`)) wrong.push(`${entry} Names no thing, so it is never said.`);
      else if (about === "scene" && !sightHalls(ride).includes(hall)) wrong.push(`${entry} There is no scene.`);
      else if (typeof about === "string" && !["scene", "lamp"].includes(about) && !blocks.slice(hall, hall + SOON).some(({ targets }) => targets.some(({ kind }) => kind === about))) wrong.push(`${entry} There is no ${about}.`);
      else if (typeof about === "object") {
        const [x, , into] = about;
        if (!(await thingsIn(ride, blocks, hall)).some((thing) => Math.hypot(thing.x - x, thing.into - into) < NEAR)) wrong.push(`${entry} There is nothing at ${about.join()}.`);
      }
    }
  }
  expect(wrong).toEqual([]);
});

const MOST = { sentences: 2, words: 12, seconds: 14 };
const remarks: Line[] = [...RIDES.flatMap(linesOf).flatMap(({ lines }) => lines), ...BARKS.approval, ...BARKS.approvalAgain, ...BARKS.tug];
/** What day it is, said before the rest. */
const DATED = /^(?:\w+ )?(?:\d{4}|Friday|Saturday|Sunday|Monday)\. /;
test("a remark is two short sentences at most, and never sends anybody's eyes somewhere else", () => {
  const wrong = remarks.flatMap(([, text]) => {
    const sentences = text.replace(DATED, "").split(/(?<=[.?!])\s+/);
    const isTooLong = sentences.length > MOST.sentences || sentences.some((sentence) => sentence.split(/\s+/).length > MOST.words) || 1 + text.length * 0.055 > MOST.seconds;
    return isTooLong || /\b(over|down|up) there\b/i.test(text) ? [text] : [];
  });
  expect(wrong).toEqual([]);
});

test("nobody says a long dash, and nothing on the way is written twice", () => {
  const runs = read<Record<string, RecordedRun>>("indexers");
  const answers = Object.fromEntries(Object.entries(runs).map(([id, { frames }]) => [id, frames.at(-1)![3]]));
  const texts = remarks.map(([, text]) => text).filter((text) => text !== "...");
  expect([everyRecording(answers).filter(({ text }) => /[\u2013\u2014]/.test(text)), texts.filter((text, i) => texts.indexOf(text) !== i)]).toEqual([[], []]);
});
