// What the child left lying about and what hangs in the dressing-up corner: its words, where it is, whom it names, and what it costs to draw.
import { readFileSync } from "node:fs";
import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { LevelData } from "../shared/types.ts";
import { CARDS } from "../src/collapse/cards.ts";
import { FORKS } from "../src/collapse/forks.ts";
import { jobsFor } from "../src/play/jobs/index.ts";
import { littleHall } from "../src/play/little-things.ts";
import { roomHalls } from "../src/ride/rooms/index.ts";
import { sightHalls } from "../src/ride/sights/index.ts";
import { OTHER_LINE } from "../src/ride/other-train.ts";
import { ODD_ONES, showTheOddOne } from "../src/ride/odd-one.ts";
import { RIDE_NOTES } from "../src/story/notes.ts";
import { ENVELOPES, MORNING, STORY } from "../src/story/script.ts";
import { RIDES, type RideId } from "../src/together/lamp-list.ts";
import { MASKS } from "../src/toys/masks.ts";
import { OFFICIAL } from "../src/toys/official.ts";
import { waitsForYes } from "../src/toys/plaything.ts";
import { postOnX } from "../src/toys/post.ts";
import { DONE, FIRST_WORDS, NOT_NOW, SITUATIONS } from "../src/toys/secrets-test.ts";
import { loadToy, TOY_BUDGET, TOY_SIZE } from "../src/toys/toy-model.ts";
import { TOYS, toysWith } from "../src/toys/toys.ts";
import { MASK_STOP } from "../src/toys/where.ts";
import { paperOnly } from "./paper-only.ts";

beforeEach(paperOnly);
afterEach(() => vi.unstubAllGlobals());

/** Both ways the sock's story can go. */
const EVERY_WAY = [...toysWith(false), ...toysWith(true)];
const EVERY_WORD = [...EVERY_WAY, ...MASKS];
const IDS = [...new Set(EVERY_WORD.map(({ id }) => id))];
const onTheLine = TOYS.flatMap(({ id, at }) => ("ride" in at ? [{ id, ...at }] : []));
/** The clock that looks like the one in locks, on the way to the new engine: ENGINE in src/play/temptations/soon.ts. */
const NEW_ENGINE = { ride: "merge", hall: 12 };

test("there are thirteen toys and eight hooks, bare face first, and none has the address of a card, a ride or today's box", () => {
  const taken: string[] = [...CARDS.map(({ id }) => id), ...RIDES, "today"];
  expect({ toys: TOYS.map(({ id }) => id), masks: MASKS.map(({ id }) => id), taken: IDS.filter((id) => taken.includes(id)) }).toEqual({
    toys: ["sock", "fox", "kitten", "horse", "shoes", "glasses", "safe", "mug", "nobody", "drive", "keeper", "cube", "cap"],
    masks: ["me", "fox", "glasses", "nobody", "squares", "ghost", "toad", "cow"],
    taken: [],
  });
});

test("a ride has at most one toy, and the hard days have none", () => {
  expect(onTheLine.map(({ ride }) => ride)).toEqual(["genesis", "dao", "kitties", "defi", "jpegs", "merge", "letters", "morning"]);
});

test("after a ride at most one toy turns up in the room, never after a hard day or in the dark room that follows the head, and never where another one is", () => {
  expect(TOYS.flatMap(({ id, at }) => ("room" in at ? [[at.after, at.room, id]] : []))).toEqual([["genesis", "door", "nobody"], ["dao", "cushion", "drive"], ["kitties", "chest", "keeper"], ["jpegs", "rug", "cube"], ["merge", "television", "cap"]]);
});

test("a story has at most 35 words, what is typed fits in three lines, and each sentence to share is short, its own, and without a word that gets a new account locked", () => {
  const sentences = [...TOYS, ...MASKS.filter((mask) => !TOYS.some(({ id }) => id === mask.id))].flatMap(({ share }) => share);
  const wrong = EVERY_WORD.flatMap(({ id, card, share }) => [
    ...(card.story.split(" ").length > 35 ? [`${id}: a story of ${card.story.split(" ").length} words`] : []),
    ...(card.really.length > 235 ? [`${id}: ${card.really.length} letters typed`] : []),
    ...share.filter((sentence) => sentence.length >= 100 || /[@#]|crypto|bitcoin|airdrop|wallet|coin|price|\$/i.test(sentence)).map((sentence) => `${id}: ${sentence}`),
  ]);
  expect([wrong, sentences.filter((sentence, at) => sentences.indexOf(sentence) !== at)]).toEqual([[], []]);
});

test("a ready-made post fits, names the one official account in the text and never first, and names nobody where there is none or it is switched off", () => {
  const isFine = (post: string, account: string | null) => {
    const { origin, pathname, searchParams } = new URL(post);
    const text = searchParams.get("text")!;
    const named = text.match(/[@#]\w+/g) ?? [];
    // X counts any link as 23.
    return `${origin}${pathname}` === "https://x.com/intent/tweet" && [...searchParams.keys()].join() === "text,url" && text.length + 1 + 23 <= 200 && !/^\W*@/.test(text) && named.join() === (account ?? "");
  };
  const wrong = EVERY_WORD.flatMap((plaything) => plaything.share.flatMap((_, turn) => {
    const { id, nod } = plaything;
    const link = `https://example.com/${id}`;
    if (nod.kind !== "company") return isFine(postOnX(plaything, link, turn), null) ? [] : [id];
    const off = { ...plaything, nod: { ...nod, isTagged: false } };
    return isFine(postOnX(plaything, link, turn), nod.official.account) && isFine(postOnX(off, link, turn), null) ? [] : [id];
  }));
  expect(wrong).toEqual([]);
});

test("cards lead to these places and posts name these accounts, and no others", () => {
  expect(Object.values(OFFICIAL).map(({ website, account }) => [website, account])).toEqual([
    ["https://metamask.com/", "@MetaMask"],
    ["https://blog.uniswap.org/", "@Uniswap"],
    ["https://safe.global/", "@SafeLabs_"],
    ["https://www.ledger.com/", "@Ledger"],
    ["https://aero.xyz/", "@aeroxyz"],
    ["https://nouns.wtf/", "@nounsdao"],
    ["https://www.cryptokitties.co/", null],
    ["https://float.capital/", null],
    ["https://www.cryptopunks.app/", "@cryptopunks"],
    ["https://phantom.com/", "@phantom"],
    ["https://www.madlads.com/", null],
    ["https://www.claynosaurz.com/", "@claynosaurz"],
    ["https://www.cryptoadz.io/", null],
    ["https://cow.fi/", "@CoWSwap"],
    ["https://www.gnosis.io/", "@gnosis_"],
    ["https://ethdenver.com/", "@EthereumDenver"],
    ["https://katana.network/", "@katana"],
    ["https://kleros.io/", "@kleros_io"],
    ["https://www.pimlico.io/", "@pimlicoHQ"],
    ["https://blocksquare.io/", "@blocksquare_io"],
    ["https://revert.finance/", "@revertfinance"],
    ["https://zkpass.org/", "@zkPass"],
  ]);
});

test("what is typed on a card has a source that can be opened", () => {
  const isAddress = (source: string) => URL.canParse(source) && new URL(source).protocol === "https:";
  expect(EVERY_WORD.filter(({ nod }) => nod.sources.length === 0 || !nod.sources.every(isAddress) || !/^\d{4}-\d\d-\d\d$/.test(nod.checked)).map(({ id }) => id)).toEqual([]);
});

test("each question about secrets has a wrong answer, each is over after one thing, or two for where the paper lives, and none asks the player to type or say anything", () => {
  const said = [FIRST_WORDS, NOT_NOW, DONE, ...SITUATIONS.flatMap(({ happens, learnt, choices }) => [happens, learnt, ...choices.flatMap(({ does, then }) => [does, then])])];
  expect({
    right: SITUATIONS.map(({ id, choices }) => [id, choices.filter(({ isRight }) => isRight).map((choice) => choice.id), choices.filter(({ isRight }) => !isRight).length]),
    typing: said.filter((text) => /\b(type|enter|spell|say) (in |out )?(your|the|them)\b/i.test(text) && !/never/i.test(text)),
  }).toEqual({ right: [["call", ["hang-up"], 1], ["window", ["shut"], 1], ["paper", ["tin", "grandma"], 2]], typing: [] });
});

test("the side that a secret is on is a direction", () => {
  expect(EVERY_WAY.filter(({ secret }) => Math.abs(Math.hypot(...secret.faces) - 1) > 1e-6).map(({ id }) => id)).toEqual([]);
});

test("with the sock's other story nobody is named", () => {
  const people = (isStandingIn: boolean) => toysWith(isStandingIn).filter(({ nod }) => nod.kind === "person").map(({ id }) => id);
  const { card, nod } = toysWith(true)[0]!;
  expect([people(false), people(true), nod.kind, waitsForYes(toysWith(true)[0]!), /Uniswap|Vitalik/.test(JSON.stringify(card))]).toEqual([["sock"], [], "nobody", false, false]);
});

test("a toy that is switched off, or has its yes, holds up no release", () => {
  const [sock] = TOYS;
  expect([sock!, { ...sock!, isOn: false }, { ...sock!, nod: { ...sock!.nod, yes: "In writing, 3 January 2027" } }].map(waitsForYes)).toEqual([true, false, false]);
});

test("no toy lies where there is a job, a temptation, something else to look at or press, a line or a note, the odd one is two halls away, and so is everything from the dressing-up corner", () => {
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
      "a room that breaks the look": roomHalls(ride).includes(hall),
      "something to look at": [hall, ...(ride === MASK_STOP.ride ? [MASK_STOP.hall] : [])].some((at) => sightHalls(ride).includes(at)),
      "something small to press": littleHall(ride) === hall,
      "the other train": ride === "head" && hall >= OTHER_LINE[0] && hall <= OTHER_LINE[1],
      "a line": spoken.some((line) => line.hall === hall),
      "a note": ride !== "morning" && RIDE_NOTES[ride].some((note) => note.hall === hall),
      "too near the mirror": ride === MASK_STOP.ride && [...spoken, ...RIDE_NOTES[MASK_STOP.ride]].some((said) => Math.abs(said.hall - MASK_STOP.hall) < 2),
      "the odd one": oddHalls.some((at) => Math.abs(at - hall) < 2),
    };
    return Object.entries(reasons).flatMap(([reason, isSo]) => (isSo ? [`${id}: ${reason}`] : []));
  });
  expect(crowded).toEqual([]);
});

test("every toy and mask can be built, is no lower than the ground and keeps to its budget", async () => {
  const wrong = await Promise.all(IDS.map(async (id) => {
    const { group } = await loadToy(id, false);
    let [triangles, meshes, pictureSide] = [0, 0, 0];
    group.traverse((node) => {
      if (!(node instanceof THREE.Mesh)) return;
      meshes++;
      triangles += (node.geometry.index ?? node.geometry.getAttribute("position")).count / 3;
      const { map } = node.material as THREE.MeshStandardMaterial;
      // Wood and wool repeat, and are shared with everything else.
      if (map instanceof THREE.CanvasTexture && map.wrapS !== THREE.RepeatWrapping) pictureSide = Math.max(pictureSide, map.image.width, map.image.height);
    });
    const box = new THREE.Box3().setFromObject(group);
    const isOver = triangles > TOY_BUDGET.triangles || meshes > TOY_BUDGET.meshes || pictureSide > TOY_BUDGET.pictureSide;
    const isMisplaced = meshes === 0 || box.min.y < -0.002 || Math.max(...box.getSize(new THREE.Vector3()).toArray()) > TOY_SIZE;
    return isOver || isMisplaced ? [{ id, triangles, meshes, pictureSide, box }] : [];
  }));
  expect(wrong.flat()).toEqual([]);
  // Building them all takes a busy machine a while.
}, 240_000);
