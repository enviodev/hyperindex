import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { CHAPTERS } from "../shared/chapters.ts";
import type { LevelData } from "../shared/types.ts";
import type { RecordedRun } from "../shared/recording.ts";
import { CARDS } from "../src/collapse/cards.ts";
import { FORKS } from "../src/collapse/forks.ts";
import { formatAnswer } from "../src/story/lines.ts";
import { COPY_NOTE, CRATE, SLIPS } from "../src/story/together-lines.ts";
import { entranceFrom } from "../src/together/front-door.ts";
import { RIDES } from "../src/together/rides.ts";
import { POSTCARDS } from "../src/together/postcard-words.ts";
import { Together } from "../src/together/together.ts";
import { cardFrom, visitFrom } from "../src/together/visit.ts";
import { MASK_IDS, MASK_STOP, WHERE } from "../src/toys/where.ts";

const read = <T>(name: string): T => JSON.parse(readFileSync(new URL(`../public/data/${name}.json`, import.meta.url), "utf8"));

// ---- Postcards, words and links to one ride ----

test("every postcard tells the truth: the block, the second and the answer are the recorded ones", () => {
  const runs = read<Record<string, RecordedRun>>("indexers");
  const wrong = RIDES.flatMap((ride) => {
    const { block, time, answer } = POSTCARDS[ride];
    const { blocks } = read<LevelData>(`level-${ride === "morning" ? "head" : ride}`);
    // The ride leaves out some of the boxes between its first and its last.
    const [first, last] = [blocks[0]!, blocks.at(-1)!];
    const isThere = block >= first.number && block <= last.number && time >= first.time && time <= last.time;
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
  const texts = [...CRATE.map(([, text]) => text), ...Object.values(SLIPS), ...Object.values(COPY_NOTE), ...Object.values(POSTCARDS).flatMap(({ question, remark }) => [question, remark])];
  expect(texts.filter((text) => text.length > 170 || /[\u2013\u2014]/.test(text))).toEqual([]);
});

test("a link to a ride goes straight there, unless that would give the story away", () => {
  const visits = ["?ride=kitties", "?ride=kitties&hall=0", "?ride=genesis&hall=99", "?ride=locks", "?ride=morning", "?ride=dyor", "?ride=constructor", ""];
  expect([visits.map((search) => visitFrom(search, [])), visitFrom("?ride=locks", ["locks"]), visitFrom("?ride=morning&hall=99", [...RIDES])]).toEqual([
    [{ ride: "kitties", hall: 0 }, { ride: "kitties", hall: 0 }, { ride: "genesis", hall: 3 }, null, null, null, null, null],
    { ride: "locks", hall: 0 },
    { ride: "morning", hall: 4 },
  ]);
});

test("a link to a card starts shortly before the thing on it, unless that is in the room or gives the story away", () => {
  const pages = [...CARDS.map(({ id }) => `/probably-nothing/${id}`), "/games/tin.html", "/probably-nothing/", "/probably-nothing/tins", "/tin/"];
  expect(pages.map((page) => [page, cardFrom(page), visitFrom("", [], cardFrom(page))])).toEqual([
    ...CARDS.map(({ id }) => {
      const fork = FORKS[id];
      const starts = fork && "ride" in fork && !["head", "locks", "morning"].includes(fork.ride) ? { ride: fork.ride, hall: Math.max(0, fork.hall - 4) } : null;
      return [`/probably-nothing/${id}`, id, starts];
    }),
    ["/games/tin.html", "tin", null], ["/probably-nothing/", null, null], ["/probably-nothing/tins", null, null], ["/tin/", null, null],
  ]);
});

test("a link to a toy or a mask starts two halls before it, unless that is in the room or gives the story away", () => {
  const places = [...Object.entries(WHERE), ...MASK_IDS.filter((id) => !(id in WHERE)).map((id) => [id, MASK_STOP] as const)];
  expect(places.map(([id]) => [id, visitFrom("", [], cardFrom(`/probably-nothing/${id}`))])).toEqual(places.map(([id, at]) => [id, "ride" in at && !["head", "locks", "morning"].includes(at.ride) ? { ride: at.ride, hall: Math.max(0, at.hall - 2) } : null]));
});

test("a link to a card leads to it with a page of its own or without one, and says nothing about whoever sent it", () => {
  const page = "https://envio.dev/probably-nothing/";
  const links = [{ page, address: page }, { page }].map((where) => new Together({ ridden: null, ...where }).cardLink("cats"));
  expect(links.map((link) => [link, new Together({ ridden: null, page: link }).firstVisit([], "")])).toEqual([
    ["https://envio.dev/probably-nothing/cats", { ride: "kitties", hall: 1 }],
    ["https://envio.dev/probably-nothing/#card=cats", { ride: "kitties", hall: 1 }],
  ]);
});

test("a link from when others could come along, or one that was scribbled on, opens the game the ordinary way", () => {
  const old = ["#lamp=EVAjkOGF2xSiwe0", "#party=AAAAAAAAAAAAAAAAAAAAAA", "#party=AAAAAAAAAAAAAAAAAAAAAA&lamp=EVAjkOGF2xSiwe0", "#card=QlAjkOFAA1xy", "#card", "#%E0%A4%A", "#__proto__=1", "#<script>"];
  const pathname = "/probably-nothing/";
  expect(old.map((hash) => [entranceFrom({ search: "", hash, pathname }, []), new Together({ ridden: null, page: `https://envio.dev${pathname}${hash}` }).firstVisit([], "")])).toEqual(old.map(() => [null, null]));
});
