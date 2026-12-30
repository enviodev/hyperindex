// When whatever lives beside the line is loaded and told what goes on. One stands in for all of them here.
import * as THREE from "three";
import { expect, test, vi } from "vitest";
import { type ChapterId, CHAPTERS } from "../../shared/chapters.ts";
import { EnvelopeStory } from "../../src/envelope/chapters.ts";
import type { Solid } from "../../src/play/physics.ts";
import type { LoadExtra } from "../../src/ride/extras.ts";
import { Ride, type Trip } from "../../src/ride/ride.ts";
import { surroundingsOf } from "../../src/ride/surroundings.ts";
import type { Tale } from "../../src/ride/tale.ts";
import { play } from "./play.ts";
import { openWorld } from "./world.ts";

const seen = vi.hoisted((): string[] => []);
/** What it has put there. */
const solids = vi.hoisted((): Solid[] => []);
const stand = vi.hoisted((): LoadExtra => async (_, look) => {
  seen.push(`loaded for ${look}`);
  return {
    update: () => void (seen.at(-1) === "drawn" || seen.push("drawn")),
    entered: (hall) => void seen.push(`in hall ${hall}`),
    whistled: () => void seen.push("whistled"),
    solidsNear: () => solids,
    dispose: () => void seen.push("gone"),
  };
});
vi.mock("../../src/ride/extras/snail.ts", () => ({ load: stand }));

const opening = openWorld();
/** What it has been told since the last time. */
const heard = () => seen.splice(0);

test("an extra is there before the ride is first drawn, hears of every hall and of the whistle, is hit by what is thrown, and goes with the ride", { timeout: 60_000 }, async () => {
  const world = await opening;
  world.services.gfx.prepare = async () => void seen.push("the ride is made ready");
  const ride = await world.ride("genesis");
  await play(world, ride, "does it", { seconds: 25 });
  const halls = heard();
  const board: Solid = { half: new THREE.Vector3(0.1, 0.1, 0.1), at: new THREE.Vector3(1.2, 0.1, ride.z - 4), turn: new THREE.Quaternion() };
  solids.push(board);
  const isInTheWay = surroundingsOf(ride).solidsNear(ride.z).includes(board);
  (ride as unknown as { whistle: { blow(): void } }).whistle.blow();
  ride.dispose();
  expect({ halls: halls.slice(0, 8), rest: heard(), isInTheWay }).toEqual({ halls: ["loaded for genesis", "the ride is made ready", "drawn", "in hall 0", "drawn", "in hall 1", "drawn", "in hall 2"], rest: ["whistled", "gone"], isInTheWay: true });
});

test("there is none in another story, on a day of its own, or for whoever looks something up", { timeout: 60_000 }, async () => {
  const world = await opening;
  const { services } = world;
  const load = async (id: ChapterId, look: string, options: { tale?: Tale; trip?: Trip } = {}) => {
    const ride = await Ride.load(services, CHAPTERS.find((chapter) => chapter.id === id)!, await services.backend.level(id), look, options);
    ride.dispose();
  };
  const ending: Trip["ending"] = { stopShort: 5, start() {}, update() {}, arrive: async () => {} };
  heard();
  await load("kitties", "kitties", { tale: new EnvelopeStory().chapter("kitties") });
  await load("peg", "day", { trip: { look: "peg", sun: "peg", lines: [], notes: [], way: [], ending, teaches: false } });
  await load("genesis", "dyor");
  expect(heard().filter((what) => what !== "the ride is made ready")).toEqual([]);
});
