// Who answers the whistle, and when nobody does.
import { expect, test } from "vitest";
import { type Answer, answerOf, Answers } from "../src/ride/answers.ts";

const DT = 1 / 20;
interface Pull { toots?: readonly number[]; busy?: readonly [from: number, to: number]; hovers?: number }
/** When the railway answers within ten seconds, and which toot in a row it was, or how far away it was. */
function heard(way: Answer | "piece" | null, { toots = [], busy = [Infinity, Infinity], hovers = Infinity }: Pull) {
  const answers: string[] = [];
  let now = 0;
  const say = (what: string) => void answers.push(`${now.toFixed(1)} ${what}`);
  const railway = new Answers(way === "piece" ? (inARow) => say(`toot ${inARow}`) : way, () => say("far away"));
  for (let step = 0; step < 10 / DT; step++) {
    now = step * DT;
    if (toots.some((at) => Math.abs(at - now) < DT / 2)) railway.toot();
    railway.update(DT, { isBusy: now >= busy[0] && now < busy[1], isAboutToPull: now >= hovers });
  }
  return answers;
}

test("the railway answers a whistle once in two seconds, never over somebody who speaks or works, and in one ride too early", () => {
  expect({
    once: heard("piece", { toots: [1] }),
    hard: heard("piece", { toots: [1, 1.2, 1.4, 1.6, 1.8, 2, 2.2, 2.4, 2.6, 2.8, 3] }),
    threeInARow: heard("piece", { toots: [0, 3, 6] }),
    whileBusy: heard("piece", { toots: [1, 4], busy: [1.3, 3] }),
    echo: heard("echo", { toots: [1] }),
    early: heard("early", { hovers: 2, toots: [2.7, 5] }),
    nobody: heard(null, { toots: [1] }),
  }).toEqual({
    once: ["1.7 toot 1"], hard: ["1.7 toot 4", "3.7 toot 11"], threeInARow: ["0.7 toot 1", "3.7 toot 2", "6.7 toot 3"],
    whileBusy: ["4.7 toot 2"], echo: ["1.7 far away"], early: ["2.0 far away"], nobody: [],
  });
});

test("where nobody is about, only the hall answers, and where somebody is, they do", () => {
  const piece = { answerWhistle() {} };
  const kind = (look: string, has: object) => { const way = answerOf(look, has); return typeof way === "function" ? "piece" : way; };
  expect({ peg: kind("peg", {}), halt: kind("halt", {}), weekend: kind("weekend", {}), letters: kind("letters", {}), kitties: kind("kitties", piece), dao: kind("dao", {}) })
    .toEqual({ peg: "echo", halt: "echo", weekend: "echo", letters: "early", kitties: "piece", dao: null });
});
