// A newcomer's way through the game, written down: every caption, how long it stayed, what they did, and pictures.
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { expect } from "vitest";
import { secondsToRead } from "../../src/story/talk.ts";
import { check } from "./check.ts";
import type { Seen, WholeGame } from "./driver.ts";
import { DARK } from "./endings.ts";
import { Player, savedBefore } from "./story.ts";

const OUT = process.env["LOG_OUT"]!;
const PART = `${OUT}/log-parts`;
const PICTURES = `${OUT}/pictures`;
mkdirSync(PART, { recursive: true });
mkdirSync(PICTURES, { recursive: true });

interface Shot { number: string; name: string; when: RegExp; taken?: boolean }
class Diary {
  private readonly file: string;
  private readonly shots: Shot[];
  private readonly game: WholeGame;
  private now: { who: string; text: string; from: number } | null = null;
  private place = "";
  private second = 0;
  private due: { shot: Shot; at: number } | null = null;
  private isBusy = false;
  constructor(game: WholeGame, name: string, shots: [string, string, RegExp][]) {
    this.game = game;
    this.file = `${PART}/${name}.md`;
    this.shots = shots.map(([number, name, when]) => ({ number, name, when }));
    writeFileSync(this.file, "");
    const log = game.log.bind(game);
    game.log = (words) => {
      log(words);
      if (/^(presses|drags|takes|misses|WRONG)/.test(words)) this.write(`| ${this.second} | | *${words.replaceAll("|", "/")}* | |`);
    };
    const state = game.state.bind(game);
    game.state = async () => {
      const seen = await state();
      if (!this.isBusy) await this.note(seen);
      return seen;
    };
  }
  write(row: string): void {
    appendFileSync(this.file, `${row}\n`);
  }
  private async note(seen: Seen): Promise<void> {
    this.second = seen.second;
    const place = seen.place === "ride" ? `ride ${seen.ride}` : seen.place;
    if (place !== this.place) {
      this.end(seen.second);
      this.place = place;
      this.write(`\n### ${place}\n\n| second | who | said, or *done* | on the screen for |\n| --- | --- | --- | --- |`);
    }
    const { saying } = seen;
    const isUp = saying ? true : this.now !== null && (await this.game.page.evaluate(() => window.wholeLooks?.spokenCard().length ?? 0)) > 0;
    if (saying && (saying.text !== this.now?.text || saying.who !== this.now.who)) {
      this.end(seen.second);
      this.now = { ...saying, from: seen.second };
      const shot = this.shots.find(({ when, taken }) => !taken && when.test(saying.text));
      if (shot) this.due = { shot, at: seen.second + 1.4 };
      // Whoever hears about a scene looks at it.
      const scene = seen.wagon?.scene;
      if (scene?.isInPicture && seen.wagon!.speed < 0.2 && seen.held === null && !seen.wagon!.quest) await this.game.move(scene);
    } else if (!saying && !isUp) this.end(seen.second);
    if (this.due && seen.second >= this.due.at) {
      const { shot } = this.due;
      this.due = null;
      await this.take(shot);
    }
  }
  async take(shot: Shot): Promise<void> {
    shot.taken = true;
    this.isBusy = true;
    await picture(this.game, `${shot.number}-${shot.name}`);
    this.isBusy = false;
    this.write(`| ${this.second} | | **picture ${shot.number}**, ${shot.name} | |`);
  }
  async snap(number: string, name: string): Promise<void> {
    await this.take({ number, name, when: /$^/ });
  }
  end(second: number): void {
    if (!this.now) return;
    const { who, text, from } = this.now;
    const stayed = Math.round((second - from) * 10) / 10;
    const needs = secondsToRead(text);
    this.now = null;
    this.write(`| ${from} | ${who === "gm9" ? "GM-9" : who.toUpperCase()} | ${text} | ${stayed} s${stayed + 0.6 < needs ? ` (SHORT, needs ${needs})` : ""} |`);
  }
  finish(): void {
    this.end(this.second);
    const missed = this.shots.filter(({ taken }) => !taken).map(({ number }) => number);
    if (missed.length) this.write(`\nNo picture: ${missed.join(", ")}`);
  }
}
/** Drawn a few times first, as on a machine that draws all of them. */
async function picture(game: WholeGame, name: string): Promise<void> {
  const every = game as unknown as { drawOneOf: number };
  const before = every.drawOneOf;
  every.drawOneOf = 1;
  await game.step(0.2);
  every.drawOneOf = before;
  await game.glimpse(`${PICTURES}/${name}.png`);
}
const HOW = { drawOneOf: 60, sharpness: 1, hands: ["mouse"] as const };
const QUALITY = `?quality=${process.env["LOG_QUALITY"] ?? "low"}`;

check("log 1 newcomer", async (game) => {
  await game.goTo(QUALITY, { staysOff: true });
  const diary = new Diary(game, "1", [
    ["03", "first room, GM-9 says why", /This train goes back/],
    ["04", "the telephone rings", /Oh, the telephone/],
    ["05", "the Helpline wants the words", /twelve secret words/],
    ["06", "the way to the train", /through that door/],
    ["07", "genesis, the pizzas", /Ten thousand of the new/],
    ["08", "genesis, a blockchain is a notebook", /It's a notebook/],
    ["09", "genesis, sheds", /fill whole sheds/],
    ["11", "the next room, who is the boss", /who is the boss/],
    ["12", "the next room, ask the machine", /Ask the wooden machine/],
    ["13", "dao, the jar", /money in one jar/],
    ["14", "dao, the hole", /had a hole in it/],
    ["16", "dao, two notebooks", /two notebooks/],
  ]);
  await diary.snap("01", "the computer is off");
  await game.pressButton("Turn it on");
  await game.step(3);
  await diary.snap("02", "the first screen, with music");
  const player = new Player(game);
  await player.start(/START/);
  await player.leaveRoom();
  const quest = shootAtQuest(diary, "10", "genesis, the quest");
  await rideOn(player, quest);
  await player.until("the room", ({ place }) => place === "room", { seconds: 60 });
  await player.leaveRoom();
  await rideOn(player, shootAtQuest(diary, "15", "dao, the quest"));
  await player.until("the room", ({ place }) => place === "room", { seconds: 60 });
  await player.look(8);
  diary.finish();
}, HOW);

/** A picture of the first moment at which something of a quest can be done. */
function shootAtQuest(diary: Diary, number: string, name: string) {
  let isTaken = false;
  return async (seen: Seen) => {
    if (isTaken || !seen.wagon?.quest || seen.wagon.speed > 0.1 || !seen.things.some(({ id, isLit, isInPicture }) => id !== "go" && isLit && isInPicture)) return;
    isTaken = true;
    await diary.snap(number, name);
  };
}
async function rideOn(player: Player, first: (seen: Seen) => Promise<void>): Promise<void> {
  await player.until("the end of the ride", ({ place }) => place !== "ride", { seconds: 900, meanwhile: async (seen) => {
    await first(seen);
    const lit = seen.things.filter(({ isLit }) => isLit);
    if (lit.length === 1 && lit[0]!.id === "go") return player.goOn(seen);
    await player.goAlong(seen);
  } });
  await player.stopShining();
}

check("log 2 serious", async (game) => {
  const diary = new Diary(game, "2", [
    ["17", "the room before peg", /promised always to be/],
    ["18", "peg, she saves for a roof", /saving for a new roof/],
    ["20", "peg, one small door", /only one small door/],
    ["21", "peg, what is lost", /forty billion/],
  ]);
  const player = new Player(game);
  await player.start();
  await player.leaveRoom();
  await rideOn(player, shootAtQuest(diary, "19", "peg, the quest"));
  await player.until("the room", ({ place }) => place === "room", { seconds: 60 });
  await player.look(8);
  diary.finish();
}, { ...HOW, address: QUALITY, save: savedBefore("peg", { answered: (savedBefore("peg") as { completed: string[] }).completed, heard: (savedBefore("peg") as { heard: string[] }).heard.filter((id) => id !== "brief-peg") }) });

check("log 3 dark", async (game) => {
  const diary = new Diary(game, "3", [
    ["22", "the dark room, a very big computer", /big computer/],
    ["23", "the dark room, it wants the words", /One thing is missing/],
    ["24", "the dark room, let the sun in", /pull the blanket down/],
  ]);
  const player = new Player(game);
  await player.start();
  await player.leaveRoom();
  diary.finish();
}, { ...HOW, address: QUALITY, save: DARK });

check("log 4 morning", async (game) => {
  const diary = new Diary(game, "4", [
    ["25", "the last morning, the Helpline helps", /Can I help anybody/],
    ["26", "the last ride, a gift passed on", /2019. Somebody/],
    ["27", "the end, was it nothing", /So, was it nothing/],
  ]);
  const player = new Player(game);
  await player.start();
  await player.leaveRoom();
  await rideOn(player, async () => {});
  const end = await player.look();
  if (end.place !== "card") await player.until("the good card", ({ place }) => place === "card", { seconds: 60 });
  await player.look(5);
  await diary.snap("28", "the good card");
  diary.finish();
  expect(true).toBe(true);
}, { ...HOW, address: QUALITY, save: savedBefore("morning") });
