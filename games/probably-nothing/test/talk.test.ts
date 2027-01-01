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
  const [remark, more, job]: Line[] = [["gm9", "Two pizzas."], ["gm9", "And no salad."], ["helpline", "Mind the step."]];
  void talk.say([remark!, more!], { givesWay: true });
  const heard: string[] = [];
  for (let i = 0; i < 120; i++) {
    talk.update(0.1);
    await Promise.resolve();
    await Promise.resolve();
    if (talk.line && talk.line[1] !== heard.at(-1)) heard.push(talk.line[1]);
    if (i === 3) void talk.say([job!]);
  }
  expect(heard).toEqual(["Two pizzas.", "Mind the step."]);
});

test("what is said about the next thing waits for the end of the sentence about the last one, and is never said into what somebody has to hear", async () => {
  vi.stubGlobal("document", { querySelector: () => ({ append: () => {}, childElementCount: 0 }), createElement: () => ({}) });
  const talk = new Talk({ say: async () => ({ seconds: 5, stop: () => {} }) } as unknown as Voices);
  const [pizzas, eggs, job]: Line[] = [["gm9", "Two pizzas."], ["gm9", "Fried eggs."], ["helpline", "Mind the step."]];
  const heard: string[] = [];
  for (let i = 0; i < 80; i++) {
    if (i === 0) talk.sayOfThing([pizzas!]);
    if (i === 10 || i === 52) talk.sayOfThing([eggs!]);
    if (i === 60) talk.hush();
    if (i === 61) void talk.say([job!]);
    if (i === 70) talk.sayOfThing([pizzas!]);
    talk.update(0.1);
    await Promise.resolve();
    await Promise.resolve();
    if (talk.line && !heard.at(-1)?.endsWith(talk.line[1])) heard.push(`${i} ${talk.line[1]}`);
  }
  expect(heard).toEqual(["0 Two pizzas.", "52 Fried eggs.", "61 Mind the step."]);
});

test("nothing that is touched gets between two lines of the story, and after the last one there is quiet", async () => {
  vi.stubGlobal("document", { querySelector: () => ({ append: () => {}, childElementCount: 0 }), createElement: () => ({}) });
  const talk = new Talk({ say: async () => ({ seconds: 2, stop: () => {} }) } as unknown as Voices);
  const [pizzas, first, duck]: Line[] = [["gm9", "Two pizzas."], ["gm9", "The first thing they bought."], ["gm9", "Just a duck."]];
  void talk.say([pizzas!, first!]);
  const heard: string[] = [];
  const answered: boolean[] = [];
  let restedAt = 0;
  for (let i = 0; i < 200; i++) {
    if (i === 10 || i === 60) answered.push(talk.answer(duck!));
    talk.update(0.1);
    await Promise.resolve();
    await Promise.resolve();
    if (talk.line && talk.line[1] !== heard.at(-1)) heard.push(talk.line[1]);
    if (talk.isResting || talk.busy) restedAt = i / 10;
  }
  expect({ heard, answered, restedAt }).toEqual({ heard: ["Two pizzas.", "The first thing they bought.", "Just a duck."], answered: [false, true], restedAt: expect.closeTo(11.8, 0) });
});

test("on the way only what the wagon waits for, an ending and what comes of a temptation speak without being looked at", () => {
  const speaks = ["ride", "play"].flatMap((folder) =>
    readdirSync(new URL(`../src/${folder}/`, import.meta.url), { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".ts") && /\b(talk\.say|quests\.tell)\(/.test(readFileSync(new URL(`../src/${folder}/${file}`, import.meta.url), "utf8")))
      .map((file) => `${folder}/${file}`),
  );
  expect(speaks.sort()).toEqual([
    "play/jobs/dao.ts",
    "play/jobs/head.ts",
    "play/jobs/kitties.ts",
    "play/jobs/locks.ts",
    "play/jobs/peg.ts",
    "play/quest.ts",
    "play/temptations/temptation.ts",
    "ride/endings.ts",
    "ride/good-ending/asked-and-answered.ts",
    "ride/good-ending/giant-visit.ts",
    "ride/outside.ts",
    "ride/ride-storyteller.ts",
    "ride/spot.ts",
  ]);
});
