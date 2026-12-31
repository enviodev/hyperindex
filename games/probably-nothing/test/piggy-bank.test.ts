// GM-9's piggy bank: it lies there empty from the first minute, he says why in the dark, and in the morning it stands again.
import { readFileSync } from "node:fs";
import * as THREE from "three";
import { afterAll, expect, test, vi } from "vitest";
import type { RecordedRun } from "../shared/recording.ts";
import { PIG_SAYS } from "../src/cabin/furniture.ts";
import { darkStory } from "../src/story/dark-story.ts";
import { everyRecording } from "../src/story/lines.ts";
import { DARK_ROOM, LOOK } from "../src/story/script.ts";
import { Picture } from "./model/eye.ts";
import { plot } from "./model/plot.ts";
import ledger from "./model/ledger.json";
import { SightLines } from "./model/sight-lines.ts";
import { openWorld, SCREENS } from "./model/world.ts";
import { boxOf, goesThrough, meshesOf, named, pointsOf, trianglesOf } from "./shared/in-the-room.ts";
import { realRoom } from "./shared/real-room.ts";

afterAll(() => void vi.useRealTimers());
const SIZES = { ...SCREENS, tablet: { width: 1024, height: 768, isTouched: true } };
const MOODS = ["ordinary", "dark", "morning"] as const;

test("whoever looks at the telephone has the pig in the picture, whole, in every mood and on every screen, and it is in nobody's way", async () => {
  const world = await openWorld();
  const seen: Record<string, unknown> = {};
  for (const [screen, size] of Object.entries(SIZES)) {
    for (const mood of MOODS) {
      world.startAgain({ size });
      const room = await realRoom(world, { mood, progress: mood === "ordinary" ? 0 : 12, hasPhoneBook: mood === "ordinary" });
      const { camera } = world.services.gfx;
      room.suggest("phone");
      await world.step(room, 2);
      const pig = named(room.scene, "piggy bank");
      const own = new Set(meshesOf(pig));
      const count = (picture: Picture) => [...picture.counts].reduce((sum, [mesh, pixels]) => sum + (own.has(mesh) ? pixels : 0), 0);
      const all = count(new Picture(pig, camera, { height: 400 }));
      const isInFrame = pointsOf(pig).every((point) => (point.project(camera), Math.abs(point.x) < 1 && Math.abs(point.y) < 1));
      const box = boxOf(pig);
      const others = room.scene.children.filter((other) => other !== pig && other.visible && goesThrough(other, box.clone().expandByScalar(-0.002))).map(({ name }) => name);
      const lines = new SightLines(room.scene, camera.position);
      const things = ["telephone", "sockets", "sticky note"].flatMap((name) => room.scene.getObjectsByProperty("name", name));
      const places = things.flatMap((thing) => pointsOf(thing).filter((_, i) => i % 37 === 0));
      const blocked = places.filter((place) => lines.towards([place]).first(place, { skips: (mesh) => !own.has(mesh) })).length;
      seen[`${screen}, ${mood}`] = { isInFrame, isSeen: count(new Picture(room.scene, camera, { height: 400 })) / all >= 0.8, others, isAskedAbout: places.length > 100, blocked, triangles: trianglesOf(pig), isNear: box.distanceToPoint(boxOf(things[0]!).getCenter(new THREE.Vector3())) < 0.35 };
      room.dispose();
    }
  }
  const right = { isInFrame: true, isSeen: true, others: [], isAskedAbout: true, blocked: 0, triangles: expect.toSatisfy((many: number) => many <= 2000), isNear: true };
  expect(seen).toEqual(Object.fromEntries(Object.keys(SIZES).flatMap((screen) => MOODS.map((mood) => [`${screen}, ${mood}`, right]))));
}, 240_000);

test("it is set up ten minutes before he tells why, everybody is told, and then it is mended", async () => {
  const stays = Object.entries(ledger.places.plain);
  const before = stays.slice(0, stays.findIndex(([place]) => place === "room before locks"));
  expect({
    isEarly: before.reduce((sum, [, seconds]) => sum + seconds, 0) > 600,
    isAside: plot().find(({ text }) => text === DARK_ROOM.refused[0]![1])!.isAside,
    says: PIG_SAYS,
    looks: LOOK["pig"]!.map(({ from }) => from),
  }).toEqual({ isEarly: true, isAside: false, says: { empty: ["GM-9", "EMPTY"], mended: ["NEW WORDS", "told to nobody"] }, looks: [0, 12] });
});

test("he looks at the pig for a second between saying no and the blanket", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("document", { querySelector: () => ({ append() {} }), createElement: () => ({}) });
  const happened: [second: number, what: string][] = [];
  const start = Date.now();
  const note = (what: string) => void happened.push([Math.round((Date.now() - start) / 100) / 10, what]);
  const quiet = (known: object) => new Proxy(known, { get: (from, name) => (name in from ? Reflect.get(from, name) : () => {}), set: () => true });
  const cabin = quiet({ console: quiet({}), gm9LooksAt: (what: string | null) => note(what ? `looks at the ${what}` : "looks away") });
  await Promise.all([
    darkStory({
      services: { talk: { say: async (lines: [string, string][]) => void lines.forEach(([, text]) => note(text)), hush() {} }, audio: quiet({}), gfx: {}, save: { data: {} } } as never,
      cabin: cabin as never, room: quiet({}) as never, hasToldTheWords: true, act: async (id) => note(`waits for the ${id}`), onTyped() {}, heard: () => true, remember() {},
    }),
    vi.runAllTimersAsync(),
  ]);
  vi.unstubAllGlobals();
  const from = happened.find(([, what]) => what === DARK_ROOM.refused[0]![1])![0];
  expect(happened.filter(([second]) => second >= from).slice(-5).map(([second, what]) => [Math.round((second - from) * 10) / 10, what])).toEqual([
    [0, DARK_ROOM.refused[0]![1]], [0, "looks at the pig"], [1, "looks away"], [1, DARK_ROOM.refused[1]![1]], [1, "waits for the blanket"],
  ]);
});

test("nobody is ever blamed", () => {
  const runs = JSON.parse(readFileSync(new URL("../public/data/indexers.json", import.meta.url), "utf8")) as Record<string, RecordedRun>;
  const said = everyRecording(Object.fromEntries(Object.entries(runs).map(([id, { frames }]) => [id, frames.at(-1)![3]]))).map(({ text }) => text);
  expect(said.filter((text) => /you shouldn't|i told you|your fault|(^|[.!?] )you told/i.test(text))).toEqual([]);
});
