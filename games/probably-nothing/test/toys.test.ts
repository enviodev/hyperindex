// What the child lost: its words, where it lies, and what it costs to draw.
import { readFileSync } from "node:fs";
import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { LevelData } from "../shared/types.ts";
import { CARDS } from "../src/collapse/cards.ts";
import { FORKS } from "../src/collapse/forks.ts";
import { jobsFor } from "../src/play/jobs/index.ts";
import { ODD_ONES, showTheOddOne } from "../src/ride/odd-one.ts";
import { RIDE_NOTES } from "../src/story/notes.ts";
import { ENVELOPES, MORNING, STORY } from "../src/story/script.ts";
import type { RideId } from "../src/together/lamp-list.ts";
import { loadToy, TOY_BUDGET, TOY_SIZE } from "../src/toys/toy-model.ts";
import { TOYS, toysWith, waitsForYes } from "../src/toys/toys.ts";
import { paperOnly } from "./paper-only.ts";

beforeEach(paperOnly);
afterEach(() => vi.unstubAllGlobals());

/** Both ways the sock's story can go. */
const EVERY_WAY = [...toysWith(false), ...toysWith(true)];
const onTheLine = TOYS.flatMap(({ id, at }) => ("ride" in at ? [{ id, ...at }] : []));
/** The clock that looks like the one in locks, on the way to the new engine: ENGINE in src/play/temptations/soon.ts. */
const NEW_ENGINE = { ride: "merge", hall: 12 };

test("there are thirteen toys, and none has the address of a card or of today's box", () => {
  const taken: string[] = [...CARDS.map(({ id }) => id), "today"];
  expect(TOYS.map(({ id }) => (taken.includes(id) ? `${id} is taken` : id))).toEqual(["sock", "fox", "safe", "horse", "shoes", "glasses", "wool", "scout", "mug", "nobody", "drive", "cube", "cap"]);
});

test("a ride has at most one toy, and the hard days have none", () => {
  expect(onTheLine.map(({ ride }) => ride)).toEqual(["genesis", "dao", "kitties", "defi", "jpegs", "merge", "letters", "head", "morning"]);
});

test("after a ride at most one toy turns up in the room, never after a hard day, and never where another one is", () => {
  expect(TOYS.flatMap(({ id, at }) => ("room" in at ? [[at.after, at.room, id]] : []))).toEqual([["genesis", "door", "nobody"], ["dao", "cushion", "drive"], ["jpegs", "rug", "cube"], ["merge", "television", "cap"]]);
});

test("a story has at most 35 words, and what is shared is short, without a name to call or a word that gets a new account locked", () => {
  const wrong = EVERY_WAY.flatMap(({ id, card, share }) => [
    ...(card.story.split(" ").length > 35 ? [`${id}: a story of ${card.story.split(" ").length} words`] : []),
    ...(share.length >= 100 || /[@#]|crypto|bitcoin|airdrop|wallet/i.test(share) ? [`${id}: ${share}`] : []),
  ]);
  expect(wrong).toEqual([]);
});

test("what is typed on a card has a source that can be opened", () => {
  const isAddress = (source: string) => URL.canParse(source) && new URL(source).protocol === "https:";
  expect(EVERY_WAY.filter(({ nod }) => nod.sources.length === 0 || !nod.sources.every(isAddress) || !/^\d{4}-\d\d-\d\d$/.test(nod.checked)).map(({ id }) => id)).toEqual([]);
});

test("the side that a secret is on is a direction", () => {
  expect(EVERY_WAY.filter(({ secret }) => Math.abs(Math.hypot(...secret.faces) - 1) > 1e-6).map(({ id }) => id)).toEqual([]);
});

test("with the sock's other story no person is named, and one shop isn't named by two toys", () => {
  const named = (isStandingIn: boolean) => {
    const toys = toysWith(isStandingIn);
    return { people: toys.filter(({ nod }) => nod.kind === "person").map(({ id }) => id), uniswap: toys.filter(({ card }) => card.really.includes("Uniswap")).map(({ id }) => id) };
  };
  expect([named(false), named(true)]).toEqual([{ people: ["sock"], uniswap: ["horse"] }, { people: [], uniswap: ["sock"] }]);
});

test("a toy that is switched off, or has its yes, holds up no release", () => {
  const [sock] = TOYS;
  expect([sock!, { ...sock!, isOn: false }, { ...sock!, nod: { ...sock!.nod, yes: "In writing, 3 January 2027" } }].map(waitsForYes)).toEqual([true, false, false]);
});

test("no toy lies where there is a job, a temptation, a line or a note, and the odd one is two halls away", () => {
  const levelOf = (ride: RideId): LevelData => {
    const level = JSON.parse(readFileSync(new URL(`../public/data/level-${ride === "morning" ? "head" : ride}.json`, import.meta.url), "utf8")) as LevelData;
    return ride === "morning" ? { ...level, blocks: level.blocks.slice(-20) } : level;
  };
  const crowded = onTheLine.flatMap(({ id, ride, hall }) => {
    const level = levelOf(ride);
    const oddTags = showTheOddOne(level, ride);
    const odd = ODD_ONES[ride];
    const oddHalls = level.blocks.flatMap(({ graffiti, targets }, at) => (("signed" in odd ? graffiti === odd.signed : targets.some((target) => oddTags.has(target))) ? [at] : []));
    const spoken = ride === "morning" ? MORNING.ride : [...STORY[ride].ride, ...(ENVELOPES[ride] ? [ENVELOPES[ride]] : [])];
    const tempting = [...Object.values(FORKS), NEW_ENGINE].flatMap((fork) => (fork && "ride" in fork && fork.ride === ride ? [fork.hall] : []));
    const reasons = {
      "past the end": hall >= level.blocks.length,
      "a job": jobsFor(ride).some((make) => ((claims) => hall >= claims[0] && hall <= claims[1])(make().claims)),
      "a temptation": tempting.includes(hall),
      "a line": spoken.some((line) => line.hall === hall),
      "a note": ride !== "morning" && RIDE_NOTES[ride].some((note) => note.hall === hall),
      "the odd one": oddHalls.some((at) => Math.abs(at - hall) < 2),
    };
    return Object.entries(reasons).flatMap(([reason, isSo]) => (isSo ? [`${id}: ${reason}`] : []));
  });
  expect(crowded).toEqual([]);
});

test("every toy can be built, stands on the ground and keeps to its budget", async () => {
  const wrong = await Promise.all(TOYS.map(async ({ id }) => {
    const { group } = await loadToy(id, false);
    let [triangles, meshes, pictureSide] = [0, 0, 0];
    group.traverse((node) => {
      if (!(node instanceof THREE.Mesh)) return;
      meshes++;
      triangles += (node.geometry.index ?? node.geometry.getAttribute("position")).count / 3;
      const { map } = node.material as THREE.MeshStandardMaterial;
      if (map instanceof THREE.CanvasTexture) pictureSide = Math.max(pictureSide, map.image.width, map.image.height);
    });
    const box = new THREE.Box3().setFromObject(group);
    const isOver = triangles > TOY_BUDGET.triangles || meshes > TOY_BUDGET.meshes || pictureSide > TOY_BUDGET.pictureSide;
    const isMisplaced = meshes === 0 || Math.abs(box.min.y) > 0.002 || Math.max(...box.getSize(new THREE.Vector3()).toArray()) > TOY_SIZE;
    return isOver || isMisplaced ? [{ id, triangles, meshes, pictureSide, box }] : [];
  }));
  expect(wrong.flat()).toEqual([]);
});
