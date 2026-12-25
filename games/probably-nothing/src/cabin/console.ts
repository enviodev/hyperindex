import * as THREE from "three";
import { CHAPTERS, eventName, specFor, type Chapter } from "../../shared/chapters.ts";
import { generateIndexer } from "../../shared/generate.ts";
import { PIECES } from "../../shared/pieces.ts";
import { PRESETS, researchSpec } from "../../shared/presets.ts";
import type { IndexerSpec } from "../../shared/types.ts";
import type { IndexerRun, Research } from "../data/backend.ts";
import type { Quality } from "../engine/gfx.ts";
import type { Services } from "../services.ts";
import { formatAnswer } from "../story/lines.ts";
import { TERMINAL_WORDS } from "../story/notes.ts";
import { DAY_PAGE, loadCalendar } from "../together/any-day.ts";
import { DayPicker } from "../together/any-day-picker.ts";
import { RIDES } from "../together/lamp-list.ts";
import { sayRow } from "./rows.ts";
import { byWagon } from "./by-wagon.ts";
import { clearScreen, PHOSPHOR, PHOSPHOR_DIM, wrap, write, type Screen } from "../world/screen.ts";
import { isAddress, pastedAddress, type TypedAddress, typedAddress } from "./typed-address.ts";

const WIDTH = 1024;
const HEIGHT = 768;
const LEFT = 62;
const RIGHT = WIDTH - 62;
const BRIGHT = "#ffe0ae";
/** Screen pixels that a press may miss a button by. */
const NEAR_ENOUGH = 22;
const DAY = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" });

interface Button {
  x: number;
  y: number;
  width: number;
  height: number;
  press: () => void;
}
type Page = "menu" | "build" | "running" | "piece" | "pencil" | "timetable" | "lookup" | "day" | "settings" | "erase" | "phrase" | "wall";
/** What the console can bring about. */
export interface ConsoleEvents {
  /** The right question got the right indexer, or didn't. */
  answered?(chapter: Chapter, run: IndexerRun, isRight: boolean, picks: Picks): void;
  ride?(chapter: Chapter): void;
  rideResearch?(found: Research, run: IndexerRun): void;
  /** False if that day couldn't be fetched. */
  rideDay?(day: string): Promise<boolean>;
  leave(): void;
  goHome?(): void;
  erase?(): void;
  typePhrase?(): void;
  /** The piece in the machine has found everything it was going to. */
  pieceDone?(chapter: Chapter): void;
}
export interface Picks {
  contract: number;
  event: number;
  measure: number;
}

/** What runs on the tubes: a green room's worth of settings, and a machine that builds indexers. */
export class Console {
  private shown: Page = "menu";
  /** Somebody else's picture is on the glass, until there is something to show here. */
  private isLent = false;
  /** The chapter whose question is open, if it still needs its indexer. */
  chapter: Chapter | null = null;
  /** Words of the phrase, for the window that asks for them. */
  words: string[] = [];
  /** Any day is chosen on the blanket, so the menu needn't ask. The page is still there, for whoever comes home from one. */
  hasBlanket = false;
  private readonly services: Services;
  private readonly screen: Screen;
  private readonly events: ConsoleEvents;
  private buttons: Button[] = [];
  private hovered = -1;
  private picks: Partial<Picks> = {};
  private run: IndexerRun | null = null;
  private runIsRight = false;
  /** The toy is still counting this one, and nobody likes to be told the end. */
  private secret: IndexerRun | null = null;
  /** How long the same blocks take by wagon, once the run has its answer. */
  private comparison: string | null = null;
  /** The picks of the run on show. */
  private ran: Picks | null = null;
  /** Bricks of the toy chain, and those that never happened, on their way off the picture. */
  private tower: { bricks: number[]; fallen: { n: number; at: number }[]; stop: () => void } | null = null;
  private problem = "";
  private address = "";
  private found: Research | null = null;
  private busy = false;
  /** The calendar, once it is known where the tape ends. */
  private picker: DayPicker | null = null;
  private drawIn = 0;
  private time = 0;
  private y = 0;

  constructor(services: Services, screen: Screen, events: ConsoleEvents) {
    this.services = services;
    this.screen = screen;
    this.events = events;
  }

  get page(): Page {
    return this.shown;
  }
  set page(page: Page) {
    this.shown = page;
    this.isLent = false;
  }
  /** Shows a picture in place of a page, until the next page is opened. */
  lend(picture: HTMLCanvasElement): void {
    this.isLent = true;
    const { context, canvas } = this.screen;
    context.drawImage(picture, 0, 0, canvas.width, canvas.height);
    this.screen.commit();
  }

  open(page: Page): void {
    this.tower?.stop();
    this.tower = null;
    this.page = page;
    this.problem = "";
    this.hovered = -1;
    this.drawIn = 0;
    if (page === "build") this.picks = {};
    if (page === "lookup") this.found = null;
    if (page === "day") void this.openCalendar();
    if (page === "pencil") this.watchTower();
  }
  /** One step back, and out from the first page. */
  back(): void {
    if (this.page === "build" && this.picks.contract !== undefined) {
      if (this.picks.measure !== undefined) delete this.picks.measure;
      else if (this.picks.event !== undefined) delete this.picks.event;
      else delete this.picks.contract;
      this.drawIn = 0;
    } else if (this.page === "day" && this.picker?.back()) this.drawIn = 0;
    else if (this.page === "menu" || this.page === "phrase" || this.page === "wall" || ((this.page === "settings" || this.page === "day") && this.events.goHome) || (this.page === "running" && this.runIsRight) || this.page === "piece") this.events.leave();
    else if (this.page === "running") this.open("build");
    else this.open("menu");
  }

  /** Where the pointer is on the glass, 0 to 1 with y up, or null when it is off it. */
  point(uv: THREE.Vector2 | null): boolean {
    const [x, y] = uv ? [uv.x * WIDTH, (1 - uv.y) * HEIGHT] : [-1, -1];
    let over = -1;
    let least = NEAR_ENOUGH;
    for (const [i, button] of this.buttons.entries()) {
      const distance = Math.hypot(Math.max(button.x - x, 0, x - button.x - button.width), Math.max(button.y - y, 0, y - button.y - button.height));
      if (distance < least) [least, over] = [distance, i];
    }
    if (over !== this.hovered) {
      this.hovered = over;
      this.drawIn = 0;
    }
    return over >= 0;
  }
  press(): void {
    this.activate(this.hovered);
  }
  private activate(index: number): void {
    const button = this.buttons[index];
    if (!button) return;
    this.services.audio.key();
    button.press();
    this.drawIn = 0;
  }
  paste(text: string): void {
    this.take(pastedAddress(text));
  }

  private take({ address, problem }: TypedAddress): void {
    this.address = address;
    this.problem = problem;
    if (problem) this.services.audio.denied();
    this.drawIn = 0;
  }
  key(event: KeyboardEvent): void {
    if (this.page === "day") {
      if (!this.picker?.key(event.key)) return;
      this.services.audio.key();
      this.drawIn = 0;
    } else if (this.page === "lookup" && !this.found) {
      if (event.key === "Backspace") this.address = this.address.slice(0, -1);
      else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "v") return void navigator.clipboard?.readText().then((text) => this.paste(text), () => {});
      else if (event.key === "Enter") return void this.lookUp(1, this.address);
      else if (/^[0-9a-fA-FxX]$/.test(event.key) && !event.ctrlKey && !event.metaKey) this.take(typedAddress(this.address, event.key));
      else return;
      this.services.audio.key();
      this.drawIn = 0;
    } else if (/^[1-9]$/.test(event.key)) this.activate(Number(event.key) - 1);
  }

  update(dt: number): void {
    this.time += dt;
    this.drawIn -= dt;
    if (this.drawIn > 0 || this.isLent) return;
    this.drawIn = 0.12;
    this.draw();
  }

  private draw(): void {
    const context = clearScreen(this.screen);
    context.save();
    context.scale(this.screen.canvas.width / WIDTH, this.screen.canvas.height / HEIGHT);
    this.buttons = [];
    this.y = 62;
    this[`${this.page}Page`](context);
    context.restore();
    this.screen.commit();
  }

  // ---- Pieces ----

  private title(context: CanvasRenderingContext2D, text: string, aside = ""): void {
    let asideWidth = 0;
    if (aside) {
      context.textAlign = "right";
      write(context, aside, RIGHT, this.y + 18, 24, PHOSPHOR_DIM);
      context.textAlign = "left";
      asideWidth = context.measureText(aside).width + 24;
    }
    write(context, text, LEFT, this.y + 18, 38, PHOSPHOR, 600, RIGHT - LEFT - asideWidth);
    context.fillStyle = PHOSPHOR_DIM;
    context.fillRect(LEFT, this.y + 34, RIGHT - LEFT, 2);
    this.y += 76;
  }
  private text(context: CanvasRenderingContext2D, text: string, size = 27, color = PHOSPHOR, leading = 1.32): void {
    context.font = `500 ${size}px "IBM Plex Mono", monospace`;
    for (const line of wrap(context, text, RIGHT - LEFT)) {
      write(context, line, LEFT, this.y + size * 0.8, size, color);
      this.y += size * leading;
    }
    this.y += size * 0.35;
  }
  private button(context: CanvasRenderingContext2D, label: string, press: () => void, options: { hint?: string; x?: number; y?: number; width?: number; dim?: boolean; numbered?: boolean; isCompact?: boolean } = {}): void {
    const { hint, x = LEFT, width = RIGHT - LEFT, numbered = true, isCompact = false } = options;
    const y = options.y ?? this.y;
    const inset = numbered ? 54 : 18;
    context.font = '600 28px "IBM Plex Mono", monospace';
    const lines = isCompact ? [label] : wrap(context, label, width - inset - 18);
    const height = isCompact ? 78 : 28 + lines.length * 33 + (hint ? 29 : 0);
    const hovered = this.hovered === this.buttons.length;
    this.buttons.push({ x, y, width, height, press });
    if (hovered) {
      context.fillStyle = PHOSPHOR;
      context.fillRect(x, y, width, height);
    }
    context.strokeStyle = PHOSPHOR_DIM;
    context.lineWidth = 2;
    context.strokeRect(x, y, width, height);
    const ink = hovered ? "#140c04" : options.dim ? PHOSPHOR_DIM : PHOSPHOR;
    if (numbered) write(context, String(this.buttons.length), x + 18, y + 40, 28, ink, 600);
    for (const [i, line] of lines.entries()) write(context, line, x + inset, y + (isCompact ? 34 : 40) + i * 33, 28, ink, 600, width - inset - 18);
    if (hint) write(context, hint, x + inset, y + height - 15, 21, hovered ? "#3a230a" : PHOSPHOR_DIM, 500, width - inset - 18);
    if (options.y === undefined) this.y += height + 10;
  }
  private footer(context: CanvasRenderingContext2D, label = "ESC  BACK"): void {
    this.button(context, label, () => this.back(), { y: HEIGHT - 104, x: LEFT, width: 330, numbered: false, dim: true });
  }
  /** What a long word means, for somebody who has never needed it. */
  private explain(context: CanvasRenderingContext2D, word: keyof typeof TERMINAL_WORDS): void {
    const { plain, joke } = TERMINAL_WORDS[word];
    this.y -= 14;
    this.text(context, plain, 23, PHOSPHOR, 1.22);
    this.y -= 6;
    this.text(context, joke, 21, PHOSPHOR_DIM, 1.22);
  }
  private get blink(): string {
    return this.time % 1.1 < 0.55 ? "_" : " ";
  }

  // ---- Pages ----

  private menuPage(context: CanvasRenderingContext2D): void {
    this.title(context, "ASK THE NOTEBOOK", this.services.backend.live ? "LIVE" : "FROM THE TAPE");
    const { chapter } = this;
    const { save } = this.services;
    if (chapter?.question) {
      this.text(context, chapter.question.question, 28, BRIGHT);
      this.button(context, "Build an indexer to find out", () => this.open("build"), { hint: "Three choices. It really runs." });
    } else this.text(context, save.data.finished ? "No questions waiting. Ask your own." : "No question waiting. The wagon is through the door.", 28, BRIGHT);
    if (save.data.completed.length > 0) {
      this.button(context, "Timetable", () => this.open("timetable"), { hint: "Ride any line again" });
      this.button(context, "Why is it in pencil?", () => this.open("pencil"), { hint: "Watch a small chain change its mind" });
    }
    // Side by side, or a long question would push the last of them off the glass.
    const half = { y: this.y, width: (RIGHT - LEFT - 10) / 2 };
    if (!this.hasBlanket) this.button(context, DAY_PAGE.menu, () => this.open("day"), { ...half, hint: DAY_PAGE.hint });
    this.button(context, "Look up a contract", () => this.open("lookup"), { ...half, ...(!this.hasBlanket && { x: LEFT + half.width + 10 }), hint: "Do your own research" });
    this.button(context, "SETTINGS", () => this.open("settings"), { y: HEIGHT - 104, x: RIGHT - 330, width: 330, numbered: false, dim: true });
    this.footer(context, "ESC  STEP BACK");
  }

  private buildPage(context: CanvasRenderingContext2D): void {
    const { chapter, picks } = this;
    const question = chapter?.question;
    if (!chapter || !question) return this.open("menu");
    if (picks.contract === undefined) {
      this.title(context, "WHICH MACHINE?", "1 OF 3: A \"CONTRACT\"");
      this.explain(context, "contract");
      this.text(context, question.question, 25, BRIGHT);
      this.y += 8;
      for (const [i, contract] of question.contracts.entries()) this.button(context, contract.hint, () => (this.picks.contract = i), { hint: contract.name });
      return this.footer(context);
    }
    const contract = question.contracts[picks.contract]!;
    if (picks.event === undefined) {
      this.title(context, "WHICH OF ITS NOTES?", "2 OF 3: AN \"EVENT\"");
      this.explain(context, "event");
      this.text(context, question.question, 25, BRIGHT);
      this.y += 8;
      for (const [i, event] of contract.events.entries()) this.button(context, event.hint, () => (this.picks.event = i), { hint: eventName(event.signature) });
      return this.footer(context);
    }
    if (picks.measure === undefined) {
      this.title(context, "COUNT THEM HOW?", "3 OF 3");
      this.text(context, question.question, 25, BRIGHT);
      this.y += 8;
      for (const [i, option] of question.measures.entries()) this.button(context, option.label, () => (this.picks.measure = i), { hint: TERMINAL_WORDS[option.measure.kind].plain });
      return this.footer(context);
    }
    this.title(context, "THIS IS THE WHOLE MACHINE", "1. WHAT TO READ");
    const files = generateIndexer(specFor(chapter, picks as Picks));
    this.code(context, files["config.yaml"], 16);
    this.y += 34;
    this.title(context, "", "2. WHAT TO DO WITH IT");
    this.code(context, files["src/handlers/handlers.ts"], 13);
    this.button(context, "GO AND READ IT", () => void this.build(chapter, picks as Picks), { y: HEIGHT - 104, x: RIGHT - 420, width: 420, numbered: false });
    this.footer(context);
    if (this.problem) write(context, this.problem, LEFT, HEIGHT - 124, 22, "#ff7a5c", 500, RIGHT - LEFT);
  }
  private code(context: CanvasRenderingContext2D, source: string, limit: number): void {
    const lines = source.trimEnd().split("\n").filter((line) => line.trim() && !line.startsWith("#"));
    for (const line of lines.slice(0, limit)) {
      write(context, line, LEFT, this.y, 18, PHOSPHOR, 500, RIGHT - LEFT);
      this.y += 21.5;
    }
    if (lines.length > limit) write(context, "...", LEFT, this.y, 18, PHOSPHOR_DIM);
    this.y -= 34;
  }

  private async build(chapter: Chapter, picks: Picks): Promise<void> {
    const { answer } = chapter.question!;
    const isRight = picks.contract === answer.contract && picks.event === answer.event && picks.measure === answer.measure;
    const run = await this.start(async () => specFor(chapter, picks, await this.services.backend.head()));
    if (!run) return;
    this.runIsRight = isRight;
    this.ran = picks;
    this.page = "running";
    run.whenSettled(() => this.events.answered?.(chapter, run, isRight, picks));
  }
  private async start(makeSpec: () => Promise<IndexerSpec>): Promise<IndexerRun | null> {
    if (this.busy) return null;
    this.busy = true;
    this.problem = "";
    this.comparison = null;
    try {
      this.run = await this.services.backend.deploy(await makeSpec());
      this.run.whenSettled((run) => {
        if (run === this.run) this.comparison = byWagon(run);
      });
      this.services.save.data.indexers++;
      this.services.save.write();
      this.services.audio.confirm();
      return this.run;
    } catch (error) {
      this.problem = (error as Error).message;
      this.services.audio.denied();
      return null;
    } finally {
      this.busy = false;
    }
  }

  /** Shows a run that the wooden toy started. */
  follow(run: IndexerRun, picks: Picks): void {
    const { answer } = this.chapter!.question!;
    this.run = run;
    this.ran = picks;
    this.secret = run;
    this.runIsRight = picks.contract === answer.contract && picks.event === answer.event && picks.measure === answer.measure;
    this.comparison = null;
    this.page = "running";
    run.whenSettled((settled) => {
      if (settled === this.run) this.comparison = byWagon(settled);
    });
  }
  /** The toy has counted to the end, so the number may be seen here too. */
  tellToo(): void {
    this.secret = null;
  }
  private runningPage(context: CanvasRenderingContext2D): void {
    const { run } = this;
    if (!run) return this.open("menu");
    const { progress, spec } = run;
    this.title(context, `${spec.contract.name}: ${eventName(spec.event)}`, progress.feed === "live" ? "LIVE" : `TAPE OF ${progress.recordedAt ? DAY.format(new Date(progress.recordedAt)).toUpperCase() : "THE CHAIN"}`);
    if (progress.lostLine) this.text(context, progress.lostLine, 21, "#ff9a6c");
    const share = Math.min(1, Math.max(0, (progress.block - progress.startBlock) / Math.max(1, progress.endBlock - progress.startBlock)));
    context.strokeStyle = PHOSPHOR_DIM;
    context.lineWidth = 2;
    context.strokeRect(LEFT, this.y - 12, RIGHT - LEFT, 28);
    context.fillStyle = PHOSPHOR;
    context.fillRect(LEFT + 5, this.y - 7, (RIGHT - LEFT - 10) * share, 18);
    this.y += 58;
    const isSecret = run === this.secret && progress.status !== "failed";
    write(context, isSecret ? "The toy is counting them" : `${progress.events.toLocaleString("en-US")} receipts read`, LEFT, this.y, 28, PHOSPHOR);
    context.textAlign = "right";
    write(context, `${(progress.elapsed / 1000).toFixed(1)} s${isSecret ? "" : `, ${Math.round(progress.eventsPerSecond).toLocaleString("en-US")} a second`}`, RIGHT, this.y, 28, PHOSPHOR);
    context.textAlign = "left";
    this.y += 46;
    for (const line of progress.log.slice(-6)) {
      write(context, line, LEFT, this.y, 18, PHOSPHOR_DIM, 500, RIGHT - LEFT);
      this.y += 24;
    }
    if (isSecret) return;
    this.y = 440;
    const decimals = spec.measure.kind === "sum" ? spec.measure.decimals : 0;
    const settled = run.settled && progress.status !== "failed";
    write(context, progress.status === "realtime" ? "UP TO DATE, AND STILL GOING" : settled ? "ANSWER" : progress.status === "failed" ? "IT STOPPED. NOT YOUR FAULT." : `READING${this.blink}`, LEFT, this.y, 24, PHOSPHOR_DIM);
    this.y += 78;
    write(context, progress.status === "failed" ? (progress.error ?? "No reason given.") : formatAnswer(progress.answer, decimals), LEFT, this.y, progress.status === "failed" ? 26 : 84, settled ? BRIGHT : PHOSPHOR, 600, RIGHT - LEFT);
    if (!run.settled) return;
    if (this.comparison && progress.status !== "failed") write(context, this.comparison, LEFT, HEIGHT - 146, 24, PHOSPHOR, 500, RIGHT - LEFT);
    const half = { y: HEIGHT - 104, width: (RIGHT - LEFT - 20) / 2, numbered: false };
    const right = { ...half, x: LEFT + half.width + 20 };
    if (progress.status === "failed") {
      const { chapter, ran } = this;
      if (chapter && ran) this.button(context, "TRY AGAIN", () => void this.build(chapter, ran), half);
      return this.button(context, "ASK SOMETHING ELSE", () => this.open(this.found ? "lookup" : "build"), { ...right, dim: true });
    }
    if (this.runIsRight || this.found) this.button(context, this.runIsRight ? "THE DOOR'S OPEN" : "STEP BACK", () => this.events.leave(), half);
    else this.button(context, "PICK THAT AGAIN", () => this.pickAgain(), half);
    this.button(context, "TAKE THE MACHINE HOME", () => this.takeHome(run), { ...right, dim: true });
  }
  /** Back to the first choice that was wrong, with the right ones kept. */
  private pickAgain(): void {
    const answer = this.chapter?.question?.answer;
    const { ran } = this;
    this.open("build");
    if (!answer || !ran || ran.contract !== answer.contract) return;
    this.picks.contract = ran.contract;
    if (ran.event === answer.event) this.picks.event = ran.event;
  }

  private takeHome(run: IndexerRun): void {
    this.services.backend.takeHome(run).save();
    this.services.together.tookCrate(run.spec, this.services.talk);
  }

  // ---- The wooden piece ----

  /** Clicks the chapter's piece into the machine that got it right, and starts it again. */
  async addPiece(chapter: Chapter): Promise<void> {
    this.found = null;
    const run = await this.start(async () => specFor(chapter, chapter.question!.answer, await this.services.backend.head(), true));
    if (!run) return;
    this.runIsRight = true;
    this.page = "piece";
    run.whenSettled(() => this.events.pieceDone?.(chapter));
  }
  private piecePage(context: CanvasRenderingContext2D): void {
    const { run } = this;
    const piece = run?.spec.piece ? Object.values(PIECES).find(({ id }) => id === run.spec.piece) : undefined;
    if (!run || !piece) return this.open("menu");
    const { progress } = run;
    this.title(context, piece.name.toUpperCase(), run.settled ? "DONE" : `READING${this.blink}`);
    this.text(context, piece.plain, 26, BRIGHT);
    context.fillStyle = "#1c120a";
    const lines = piece.snippet.split("\n");
    context.fillRect(LEFT, this.y - 8, RIGHT - LEFT, Math.min(lines.length, 7) * 23 + 20);
    this.y += 14;
    for (const line of lines.slice(0, 7)) {
      write(context, line, LEFT + 14, this.y + 4, 18, PHOSPHOR, 500, RIGHT - LEFT - 28);
      this.y += 23;
    }
    this.y += 34;
    const room = Math.floor((HEIGHT - 170 - this.y) / 34);
    for (const row of (progress.rows ?? []).slice(0, room)) {
      const [about, says] = sayRow(piece.id, row);
      write(context, about, LEFT, this.y, 24, PHOSPHOR, 600, 400);
      write(context, says, LEFT + 420, this.y, 24, PHOSPHOR, 500, RIGHT - LEFT - 420);
      this.y += 34;
    }
    if (progress.fact) {
      this.y = HEIGHT - 146;
      write(context, `${progress.fact.value} ${progress.fact.says}`, LEFT, this.y, 24, BRIGHT, 600, RIGHT - LEFT);
    }
    const half = { y: HEIGHT - 104, width: (RIGHT - LEFT - 20) / 2, numbered: false };
    this.button(context, "STEP BACK", () => this.events.leave(), half);
    this.button(context, "TAKE THE MACHINE HOME", () => this.takeHome(run), { ...half, x: LEFT + half.width + 20, dim: true });
  }

  // ---- The toy chain ----

  private watchTower(): void {
    const tower = { bricks: [] as number[], fallen: [] as { n: number; at: number }[], stop: () => {} };
    this.tower = tower;
    void this.services.backend.reorg((event) => {
      if (event.kind === "brick") tower.bricks.push(event.n);
      else {
        tower.fallen = tower.bricks.filter((n) => n > event.to).map((n) => ({ n, at: this.time }));
        tower.bricks = tower.bricks.filter((n) => n <= event.to);
        this.services.audio.scrape();
      }
    }).then((demo) => {
      if (this.tower === tower) tower.stop = () => demo.stop();
      else demo.stop();
    });
  }
  private pencilPage(context: CanvasRenderingContext2D): void {
    const { tower } = this;
    this.title(context, "WHY IS IT IN PENCIL?", "A SMALL CHAIN OF OUR OWN");
    const hasFallen = (tower?.fallen.length ?? 0) > 0;
    this.text(context, hasFallen ? "It changed its mind about the last few. The machine rubbed those out, and read the new ones. Nobody had to tell it." : "The newest few boxes are always in pencil. Give them a minute.", 27, BRIGHT);
    const [size, gap, base] = [96, 12, 560];
    const draw = (n: number, x: number, y: number, tilt: number, color: string) => {
      context.save();
      context.translate(x + size / 2, y + size / 2);
      context.rotate(tilt);
      context.strokeStyle = color;
      context.lineWidth = 4;
      context.strokeRect(-size / 2, -size / 2, size, size);
      context.textAlign = "center";
      write(context, `${n}`, 0, 12, 34, color, 600);
      context.restore();
      context.textAlign = "left";
    };
    const newest = tower?.bricks.at(-1) ?? 0;
    const columns = 8;
    const spot = (n: number) => ({ x: LEFT + ((n - 1) % columns) * (size + gap) + 20, y: base - Math.floor((n - 1) / columns) * (size + gap) - size });
    for (const n of tower?.bricks ?? []) draw(n, spot(n).x, spot(n).y, 0, newest - n < 3 ? PHOSPHOR_DIM : PHOSPHOR);
    for (const { n, at } of tower?.fallen ?? []) {
      const age = this.time - at;
      if (age < 1.4) draw(n, spot(n).x + age * 60 * (n % 2 ? 1 : -1), spot(n).y + 420 * age * age, age * 1.6 * (n % 2 ? 1 : -1), "#ff7a5c");
    }
    this.footer(context);
  }

  private timetablePage(context: CanvasRenderingContext2D): void {
    this.title(context, "TIMETABLE", "ALWAYS ON TIME. IT'S A CHAIN.");
    const { completed, oddOnes } = this.services.save.data;
    for (const [i, chapter] of CHAPTERS.entries()) {
      const column = i % 2;
      const y = this.y + Math.floor(i / 2) * 84;
      const known = completed.includes(chapter.id);
      if (known) this.button(context, chapter.title, () => this.events.ride?.(chapter), { hint: chapter.era, x: LEFT + column * 456, y, width: 444, numbered: false, isCompact: true });
      const isFound = oddOnes.includes(chapter.id);
      if (known && RIDES.some((ride) => ride === chapter.id)) this.star(context, LEFT + column * 456 + 414, y + 54, isFound);
      if (!known) write(context, "NOT YET", LEFT + column * 456 + 18, y + 50, 26, "#4a3115");
    }
    this.star(context, LEFT + 474, HEIGHT - 66, true);
    write(context, `ODD ONES OUT: ${RIDES.filter((ride) => oddOnes.includes(ride)).length} OF ${RIDES.length}`, LEFT + 500, HEIGHT - 57, 26, PHOSPHOR_DIM);
    this.footer(context);
  }
  /** What didn't match on a ride: filled in once it has been found. */
  private star(context: CanvasRenderingContext2D, x: number, y: number, isFound: boolean): void {
    context.save();
    context.translate(x, y);
    context.beginPath();
    for (let i = 0; i < 10; i++) context.lineTo(Math.sin((i * Math.PI) / 5) * (i % 2 ? 7 : 15), -Math.cos((i * Math.PI) / 5) * (i % 2 ? 7 : 15));
    context.closePath();
    context.fillStyle = context.strokeStyle = isFound ? BRIGHT : PHOSPHOR_DIM;
    context.lineWidth = 2;
    if (isFound) context.fill();
    else {
      context.setLineDash([4, 4]);
      context.stroke();
    }
    context.restore();
  }

  private async openCalendar(): Promise<void> {
    this.picker = null;
    try {
      const { to } = await loadCalendar();
      this.picker = new DayPicker({ last: to, hasKeys: !this.services.input.usesTouch, onChosen: (day) => void this.goToDay(day) });
    } catch {
      this.problem = DAY_PAGE.stuck;
    }
    this.drawIn = 0;
  }
  private async goToDay(day: string): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    const isThere = await this.events.rideDay?.(day);
    this.busy = false;
    if (isThere === false) this.problem = DAY_PAGE.stuck;
    this.drawIn = 0;
  }
  private dayPage(context: CanvasRenderingContext2D): void {
    const { picker } = this;
    this.title(context, DAY_PAGE.title, picker?.soFar ?? "");
    if (picker) {
      this.text(context, picker.question, 26, BRIGHT);
      const { cells, columns } = picker;
      const gap = 10;
      const width = (RIGHT - LEFT - gap * (columns - 1)) / columns;
      const top = this.y;
      const rows = cells.at(-1)!.row + 1;
      // As tall as there is room for: on a phone the glass is no wider than a hand.
      const step = Math.min(120, (HEIGHT - 150 - top) / rows);
      for (const { label, press, column, row } of cells) {
        const [x, y] = [LEFT + column * (width + gap), top + row * step];
        if (press) this.cell(context, label, press, { x, y, width, height: step - gap });
        else write(context, label, x + 14, y + (step - gap) / 2 + 10, 27, "#4a3115", 500, width - 20);
      }
    }
    const problem = picker?.problem || this.problem;
    if (problem) write(context, problem, LEFT, HEIGHT - 122, 22, "#ff7a5c", 500, RIGHT - LEFT);
    this.footer(context);
  }
  /** One square of a calendar. */
  private cell(context: CanvasRenderingContext2D, label: string, press: () => void, box: { x: number; y: number; width: number; height: number }): void {
    const isHovered = this.hovered === this.buttons.length;
    this.buttons.push({ ...box, press });
    if (isHovered) {
      context.fillStyle = PHOSPHOR;
      context.fillRect(box.x, box.y, box.width, box.height);
    }
    context.strokeStyle = PHOSPHOR_DIM;
    context.lineWidth = 2;
    context.strokeRect(box.x, box.y, box.width, box.height);
    write(context, label, box.x + 14, box.y + box.height / 2 + 10, 27, isHovered ? "#140c04" : PHOSPHOR, 600, box.width - 20);
  }

  private lookupPage(context: CanvasRenderingContext2D): void {
    this.title(context, "DO YOUR OWN RESEARCH", this.busy ? `LOOKING${this.blink}` : "");
    const { found } = this;
    if (found) {
      this.text(context, `${found.name} on ${found.level.chainName}. Which event shall we count?`, 27, BRIGHT);
      for (const [i, event] of found.events.slice(0, 6).entries()) {
        this.button(context, eventName(event.signature), () => {
          void this.start(async () => researchSpec(found, i)).then((run) => run && this.events.rideResearch?.(found, run));
        });
      }
    } else {
      this.text(context, "Type a contract's address, on Ethereum, and press ENTER. Or try one of these.", 26, BRIGHT);
      context.strokeStyle = PHOSPHOR_DIM;
      context.strokeRect(LEFT, this.y, RIGHT - LEFT, 56);
      write(context, (this.address || "0x") + this.blink, LEFT + 16, this.y + 38, 29, this.address ? PHOSPHOR : PHOSPHOR_DIM);
      if (navigator.clipboard) this.button(context, "PASTE", () => void navigator.clipboard.readText().then((text) => this.paste(text), () => (this.problem = "The browser won't let me see what you copied. Type it, or pick one below.")), { x: LEFT, y: this.y + 70, width: 200, numbered: false });
      this.button(context, "LOOK IT UP", () => void this.lookUp(1, this.address), { x: LEFT + 220, y: this.y + 70, width: 260, numbered: false, dim: !this.address });
      this.y += 146;
      for (const [i, preset] of PRESETS.entries()) this.button(context, preset.label, () => void this.lookUp(preset.chainId, preset.address), { x: LEFT + (i % 3) * 303, y: this.y + Math.floor(i / 3) * 71, width: 294, numbered: false });
    }
    if (this.problem) {
      this.y = 610;
      this.text(context, this.problem, 21, "#ff7a5c");
    }
    this.footer(context);
  }
  private async lookUp(chainId: number, address: string): Promise<void> {
    if (this.busy) return;
    this.problem = "";
    if (!isAddress(address)) {
      this.problem = "An address is 0x and then 40 characters, each 0 to 9 or a to f.";
      return this.services.audio.denied();
    }
    this.busy = true;
    try {
      this.found = await this.services.backend.research(chainId, address);
      this.services.audio.confirm();
    } catch (error) {
      this.problem = (error as Error).message;
      this.services.audio.denied();
    } finally {
      this.busy = false;
      this.drawIn = 0;
    }
  }

  private settingsPage(context: CanvasRenderingContext2D): void {
    const { save, audio, gfx } = this.services;
    const { data } = save;
    this.title(context, this.events.goHome ? "BRAKE ON" : "SETTINGS", this.events.goHome ? "TAKE YOUR TIME" : "");
    const level = (label: string, key: "music" | "effects" | "voices") => {
      write(context, label, LEFT, this.y + 37, 28);
      const steps = 10;
      for (let i = 0; i <= steps; i++) {
        const x = LEFT + 340 + i * 48;
        const on = Math.round(data[key] * steps) >= i && i > 0;
        const hovered = this.hovered === this.buttons.length;
        this.buttons.push({ x, y: this.y, width: 46, height: 50, press: () => {
          data[key] = i / steps;
          audio.setVolume(data.music, data.effects, data.voices);
          save.write();
        } });
        context.fillStyle = hovered ? BRIGHT : on ? PHOSPHOR : "#4a3115";
        if (i === 0) write(context, "0", x + 12, this.y + 36, 26, hovered ? BRIGHT : PHOSPHOR_DIM);
        else context.fillRect(x + 6, this.y + 40 - i * 3, 32, 8 + i * 3);
      }
      this.y += 62;
    };
    level("Music", "music");
    level("Noises", "effects");
    level("Voices", "voices");
    const choices: [Quality, string][] = [["low", "Plain"], ["medium", "Fine"], ["high", "Finest"]];
    write(context, "Picture", LEFT, this.y + 37, 28);
    for (const [i, [quality, label]] of choices.entries()) {
      this.button(context, gfx.quality === quality ? `[${label}]` : label, () => {
        gfx.setQuality(quality, true);
        data.quality = quality;
        save.write();
      }, { x: LEFT + 340 + i * 182, y: this.y, width: 170, numbered: false, dim: gfx.quality !== quality });
    }
    this.y += 68;
    write(context, "Captions", LEFT, this.y + 37, 28);
    this.button(context, data.cueCard ? "On" : "Off", () => {
      data.cueCard = !data.cueCard;
      save.write();
    }, { x: LEFT + 340, y: this.y, width: 170, numbered: false });
    this.y += 84;
    if (this.events.goHome) {
      this.button(context, "Off we go", () => this.events.leave(), { numbered: false });
      this.button(context, "Back to the room", () => this.events.goHome!(), { numbered: false, dim: true });
      return;
    }
    if (this.events.erase && data.completed.length > 0) this.button(context, "Start again from the beginning", () => this.open("erase"), { numbered: false, dim: true });
    this.footer(context);
  }
  private erasePage(context: CanvasRenderingContext2D): void {
    this.title(context, "IMMUTABLE, YOU SAID");
    this.text(context, "This forgets every ride, every plate and every slip. The ledger won't forget, but this room will.", 28, BRIGHT);
    this.button(context, "Forget it all", () => this.events.erase?.());
    this.button(context, "Leave it", () => this.open("settings"));
  }

  /** The window that asks you first. */
  private phrasePage(context: CanvasRenderingContext2D): void {
    context.fillStyle = "#0c0906";
    context.fillRect(0, 0, WIDTH, HEIGHT);
    this.title(context, "WALLET SECURITY CHECK", "TRUSTED");
    this.text(context, "Please enter your twelve words, so that we can keep them safe.", 28, BRIGHT);
    for (let i = 0; i < 12; i++) {
      const x = LEFT + (i % 3) * 304;
      const y = this.y + Math.floor(i / 3) * 74;
      context.strokeStyle = PHOSPHOR_DIM;
      context.lineWidth = 2;
      context.strokeRect(x, y, 290, 58);
      write(context, `${i + 1}`, x + 12, y + 38, 22, PHOSPHOR_DIM);
      if (i === 0) write(context, this.blink, x + 48, y + 38, 28);
    }
    this.y += 4 * 74 + 26;
    this.button(context, "TYPE THEM IN", () => this.events.typePhrase?.(), { numbered: false });
    this.text(context, "Quorum: 4,000,000,000 of 4,000,000,001", 22, PHOSPHOR_DIM);
    this.footer(context, "ESC  STEP BACK");
  }
  /** What is left on the glass after typing. */
  private wallPage(context: CanvasRenderingContext2D): void {
    this.title(context, "THANK YOU");
    this.text(context, this.words.join(" "), 40, BRIGHT);
    this.y += 30;
    this.text(context, "Balance: 0", 60, PHOSPHOR);
  }
}

/** Where to stand to have a screen fill the view, and which way to look. `below` is the share of the picture to keep free under it. */
export function standBefore(mesh: THREE.Object3D, size: { width: number; height: number }, camera: THREE.PerspectiveCamera, fov: number, below = 0): { position: THREE.Vector3; quaternion: THREE.Quaternion } {
  mesh.updateWorldMatrix(true, false);
  const half = Math.tan(THREE.MathUtils.degToRad(fov / 2));
  const distance = Math.max(size.height / 2 / half / (1 - below), size.width / 2 / (half * camera.aspect)) / 0.94;
  const quaternion = mesh.getWorldQuaternion(new THREE.Quaternion());
  const position = mesh.getWorldPosition(new THREE.Vector3()).add(new THREE.Vector3(0, -below * half * distance, distance).applyQuaternion(quaternion));
  return { position, quaternion };
}
