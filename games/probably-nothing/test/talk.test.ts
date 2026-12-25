// One voice at a time, whatever happens.
import { readdirSync, readFileSync } from "node:fs";
import { afterEach, expect, test, vi } from "vitest";
import type { Voices } from "../src/engine/voices.ts";
import type { Line } from "../src/story/script.ts";
import { Talk } from "../src/story/talk.ts";

afterEach(() => vi.unstubAllGlobals());

test("a remark stops after its sentence for whatever has to be said, and nobody speaks into anybody", async () => {
  vi.stubGlobal("document", { querySelector: () => ({ append: () => {}, childElementCount: 0 }), createElement: () => ({}) });
  const talk = new Talk({ say: async () => ({ seconds: 1, stop: () => {} }) } as unknown as Voices);
  const [remark, more, job]: Line[] = [["gm9", "Two pizzas."], ["gm9", "And no salad."], ["quorum", "Mind the step."]];
  void talk.say([remark!, more!], { givesWay: true });
  const heard: string[] = [];
  for (let i = 0; i < 60; i++) {
    talk.update(0.1);
    await Promise.resolve();
    await Promise.resolve();
    if (talk.line && talk.line[1] !== heard.at(-1)) heard.push(talk.line[1]);
    if (i === 3) void talk.say([job!]);
  }
  expect(heard).toEqual(["Two pizzas.", "Mind the step."]);
});

test("on the way only what the wagon waits for, an ending and what comes of a temptation speak without being looked at", () => {
  const speaks = ["ride", "play"].flatMap((folder) =>
    readdirSync(new URL(`../src/${folder}/`, import.meta.url), { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".ts") && /\btalk\.say\(/.test(readFileSync(new URL(`../src/${folder}/${file}`, import.meta.url), "utf8")))
      .map((file) => `${folder}/${file}`),
  );
  expect(speaks.sort()).toEqual([
    "play/jobs/head.ts",
    "play/jobs/kitties.ts",
    "play/jobs/locks.ts",
    "play/jobs/peg.ts",
    "play/quest.ts",
    "play/temptations/temptation.ts",
    "ride/endings.ts",
    "ride/good-ending/asked-and-answered.ts",
    "ride/good-ending/knock-it-down.ts",
    "ride/good-ending/torch-goes-over.ts",
    "ride/outside.ts",
    "ride/ride.ts",
    "ride/set-pieces-early.ts",
    "ride/spot.ts",
  ]);
});
