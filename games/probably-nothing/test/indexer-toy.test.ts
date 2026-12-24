import { readFileSync } from "node:fs";
import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { CHAPTERS, chapterById, specFor } from "../shared/chapters.ts";
import { notesInOne, TOY_QUESTIONS } from "../shared/indexer-toy.ts";
import type { IndexerProgress } from "../shared/types.ts";
import { type Ending, NoteFlow } from "../src/cabin/indexer-toy-notes.ts";
import { noteMeshes, SOCKETS } from "../src/cabin/indexer-toy-parts.ts";
import { facesOf } from "../src/cabin/indexer-toy-wheels.ts";
import { IndexerToy, type ToyPicks, type ToyRun } from "../src/cabin/indexer-toy.ts";
import type { Grip } from "../src/play/hands.ts";
import { paperOnly } from "./paper-only.ts";

// Nobody looks at the drawings here, and each takes a while.
vi.mock("../src/cabin/indexer-toy-pictures.ts", async (original) => ({ ...(await original<object>()), drawChoice: () => document.createElement("canvas"), drawJar: () => document.createElement("canvas") }));

const DT = 1 / 30;
beforeEach(paperOnly);
afterEach(() => vi.unstubAllGlobals());

interface Recorded {
  frames: [elapsed: number, events: number, block: number, answer: string, status: string][];
}
const recorded = JSON.parse(readFileSync(new URL("../public/data/indexers.json", import.meta.url), "utf8")) as Record<string, Recorded>;
const last = (id: string, { contract, event, measure }: ToyPicks) => recorded[`${id}-${contract}${event}${measure}`]!.frames.at(-1)!;

async function held(id: "kitties" | "dao") {
  const sounds = new Proxy({}, { get: () => () => {} }) as Parameters<typeof IndexerToy.load>[0];
  const chapter = chapterById(id)!;
  const answers: { answer: string; isRight: boolean }[] = [];
  const toy = await IndexerToy.load(sounds, chapter, {
    build: async (picks) => {
      const [elapsed, events, block, answer] = last(id, picks);
      const progress = { elapsed, events, block, answer, startBlock: 0, status: "done" } as IndexerProgress;
      return { spec: specFor(chapter, picks), progress, settled: true } satisfies ToyRun;
    },
    answered: (run, isRight) => answers.push({ answer: run.progress.answer, isRight }),
  });
  toy.isHeld = true;
  const camera = new THREE.PerspectiveCamera(62, 1.5);
  const wait = async (seconds: number) => {
    for (let i = 0; i < seconds / DT; i++) {
      toy.hold(camera, DT);
      toy.update(DT);
      await Promise.resolve();
    }
  };
  await wait(1.5);
  const choose = async (...places: number[]) => {
    for (const place of places) {
      toy.choose(place);
      await wait(1.2);
    }
  };
  /** What stands in each of the three places. */
  const inPlace = () => SOCKETS.map((at) => toy.grips.find((grip): grip is Extract<Grip, { verb: "carry" }> => grip.verb === "carry" && grip.object.visible && grip.object.position.distanceTo(at) < 1e-6)?.id ?? null);
  return { toy, answers, wait, choose, inPlace };
}

test("every question has a block for each machine, a sieve for each of its notes, and as many notes as were really found", () => {
  const asked = CHAPTERS.filter(({ question }) => question);
  const shapes = asked.map(({ id }) => [id, TOY_QUESTIONS[id]?.blocks.map(({ sieves, found }) => ({ sieves: sieves.length, found: id === "head" ? found.length : found }))]);
  const real = asked.map(({ id, question }) => [
    id, question!.contracts.map(({ events }, contract) => ({ sieves: events.length, found: id === "head" ? events.length : events.map((_, event) => last(id, { contract, event, measure: 0 })[1]) })),
  ]);
  expect(shapes).toEqual(real);
});

test("one wooden note is a round number of real ones, and no more than fifty come out", () => {
  const found = [0, 5, 50, 51, 619, 5550, 370_788, 1_120_586];
  expect(found.map((many) => [notesInOne(many), Math.round(many / notesInOne(many))])).toEqual([[1, 0], [1, 5], [1, 50], [2, 26], [20, 31], [200, 28], [10_000, 37], [50_000, 22]]);
});

test("the wheels before a number are blank, and one too long for them is all nines", () => {
  expect([facesOf(0, 4), facesOf(702, 4), facesOf(3e74, 4)]).toEqual([[0, 0, 0, 10], [0, 7, 10, 2], [9, 9, 9, 9]]);
});

test("what fits falls into the jar, what doesn't goes into the bucket, and who has been before is thrown after it", async () => {
  const ended: Record<Ending, number> = { jar: 0, bucket: 0, refused: 0 };
  const flow = new NoteFlow(await noteMeshes(60));
  flow.onEnd = (ending) => ended[ending]++;
  for (const [i, ending] of (["jar", "jar", "bucket", "refused", "jar", "bucket"] as const).entries()) flow.emit(ending === "bucket" ? 1 : 0, ending, { wait: i * 0.2 });
  for (let i = 0; i < 8 / DT; i++) flow.update(DT);
  // Whoever is refused ends in the bucket too.
  expect({ ended, inJar: flow.inJar, isQuiet: flow.isQuiet }).toEqual({ ended: { jar: 3, bucket: 3, refused: 1 }, inJar: 3, isQuiet: true });
});

test("three right things in, and the wheels say exactly what the run found", async () => {
  const { toy, answers, wait, choose, inPlace } = await held("kitties");
  await choose(1, 1, 0);
  await wait(9);
  expect({ answers, wheels: toy["wheels"].value, inJar: toy["flow"].inJar, inPlace: inPlace(), isAnswered: toy.isAnswered }).toEqual({
    answers: [{ answer: "370788", isRight: true }], wheels: 370_788, inJar: 37, inPlace: ["toy-contract-1", "toy-event-1.1", "toy-measure-0"], isAnswered: true,
  });
});

test("a wrong one comes back out by itself, and the right ones before it stay in", async () => {
  const { answers, wait, choose, inPlace } = await held("kitties");
  await choose(1, 0, 0);
  await wait(7);
  const during = inPlace();
  await wait(9);
  expect({ answers, during, after: inPlace() }).toEqual({
    answers: [{ answer: "1120586", isRight: false }], during: ["toy-contract-1", "toy-event-1.0", "toy-measure-0"], after: ["toy-contract-1", null, null],
  });
});

test("nothing at all still is an answer, and it goes on from there", async () => {
  const { toy, answers, wait, choose, inPlace } = await held("dao");
  await choose(1, 0, 0);
  await wait(6);
  const moth = toy["moth"].visible;
  toy.key({ key: "Enter" });
  await wait(1.5);
  await choose(0, 0, 0);
  await wait(9);
  expect({ moth, answers, inPlace: inPlace() }).toEqual({ moth: true, answers: [{ answer: "0", isRight: false }, { answer: "5550", isRight: true }], inPlace: ["toy-contract-0", "toy-event-0.0", "toy-measure-0"] });
});

test("a step back takes the last one out, until there is nothing in", async () => {
  const { toy, wait, choose, inPlace } = await held("kitties");
  await choose(1, 1);
  const seen = [inPlace()];
  const went: boolean[] = [];
  for (let i = 0; i < 3; i++) {
    went.push(toy.back());
    await wait(0.5);
    seen.push(inPlace());
  }
  expect({ seen, went }).toEqual({ seen: [["toy-contract-1", "toy-event-1.1", null], ["toy-contract-1", null, null], [null, null, null], [null, null, null]], went: [true, true, false] });
});
