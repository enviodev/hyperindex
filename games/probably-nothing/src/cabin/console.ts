import * as THREE from "three";
import { CHAPTERS, eventName, eventParams, specFor, type Chapter } from "../../shared/chapters.ts";
import { generateIndexer } from "../../shared/generate.ts";
import { PRESETS, researchSpec } from "../../shared/presets.ts";
import type { IndexerSpec } from "../../shared/types.ts";
import type { IndexerRun, Research } from "../data/backend.ts";
import type { Quality } from "../engine/gfx.ts";
import type { Services } from "../services.ts";
import { formatAnswer } from "../story/lines.ts";
import { clearScreen, PHOSPHOR, PHOSPHOR_DIM, wrap, write, type Screen } from "../world/screen.ts";

const WIDTH = 1024;
const HEIGHT = 768;
const LEFT = 62;
const RIGHT = WIDTH - 62;
const BRIGHT = "#ffe0ae";

interface Button {
  x: number;
  y: number;
  width: number;
  height: number;
  press: () => void;
}
type Page = "menu" | "build" | "running" | "timetable" | "lookup" | "settings" | "erase" | "phrase" | "wall";
/** What the console can bring about. */
export interface ConsoleEvents {
  /** The right question got the right indexer, or didn't. */
  answered?(chapter: Chapter, run: IndexerRun, isRight: boolean, picks: Picks): void;
  ride?(chapter: Chapter): void;
  rideResearch?(found: Research, run: IndexerRun): void;
  leave(): void;
  goHome?(): void;
  erase?(): void;
  typePhrase?(): void;
}
export interface Picks {
  contract: number;
  event: number;
  measure: number;
}

/** What runs on the tubes: a green room's worth of settings, and a machine that builds indexers. */
export class Console {
  page: Page = "menu";
  /** The chapter whose question is open, if it still needs its indexer. */
  chapter: Chapter | null = null;
  /** Words of the phrase, for the window that asks for them. */
  words: string[] = [];
  private readonly services: Services;
  private readonly screen: Screen;
  private readonly events: ConsoleEvents;
  private buttons: Button[] = [];
  private hovered = -1;
  private picks: Partial<Picks> = {};
  private run: IndexerRun | null = null;
  private runIsRight = false;
  private problem = "";
  private address = "";
  private found: Research | null = null;
  private busy = false;
  private drawIn = 0;
  private time = 0;
  private y = 0;

  constructor(services: Services, screen: Screen, events: ConsoleEvents) {
    this.services = services;
    this.screen = screen;
    this.events = events;
  }

  open(page: Page): void {
    this.page = page;
    this.problem = "";
    this.hovered = -1;
    this.drawIn = 0;
    if (page === "build") this.picks = {};
    if (page === "lookup") this.found = null;
  }
  /** One step back, and out from the first page. */
  back(): void {
    if (this.page === "build" && this.picks.contract !== undefined) {
      if (this.picks.measure !== undefined) delete this.picks.measure;
      else if (this.picks.event !== undefined) delete this.picks.event;
      else delete this.picks.contract;
      this.drawIn = 0;
    } else if (this.page === "menu" || this.page === "phrase" || this.page === "wall" || (this.page === "settings" && this.events.goHome) || (this.page === "running" && this.runIsRight)) this.events.leave();
    else if (this.page === "running") this.open("build");
    else this.open("menu");
  }

  /** Where the pointer is on the glass, 0 to 1 with y up, or null when it is off it. */
  point(uv: THREE.Vector2 | null): boolean {
    const [x, y] = uv ? [uv.x * WIDTH, (1 - uv.y) * HEIGHT] : [-1, -1];
    const over = this.buttons.findIndex((button) => x >= button.x && x <= button.x + button.width && y >= button.y && y <= button.y + button.height);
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
  key(event: KeyboardEvent): void {
    if (this.page === "lookup" && !this.found) {
      if (event.key === "Backspace") this.address = this.address.slice(0, -1);
      else if (event.key === "Enter") return void this.lookUp(1, this.address);
      else if (/^[0-9a-fA-FxX]$/.test(event.key) && this.address.length < 42) this.address += event.key;
      else return;
      this.services.audio.key();
      this.drawIn = 0;
    } else if (/^[1-9]$/.test(event.key)) this.activate(Number(event.key) - 1);
  }

  update(dt: number): void {
    this.time += dt;
    this.drawIn -= dt;
    if (this.drawIn > 0) return;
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
    write(context, text, LEFT, this.y + 18, 38, PHOSPHOR, 600);
    if (aside) {
      context.textAlign = "right";
      write(context, aside, RIGHT, this.y + 18, 24, PHOSPHOR_DIM);
      context.textAlign = "left";
    }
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
  private button(context: CanvasRenderingContext2D, label: string, press: () => void, options: { hint?: string; x?: number; y?: number; width?: number; dim?: boolean; numbered?: boolean } = {}): void {
    const { hint, x = LEFT, width = RIGHT - LEFT, numbered = true } = options;
    const y = options.y ?? this.y;
    const height = hint ? 86 : 54;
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
    const number = numbered ? `${this.buttons.length} ` : "";
    write(context, number + label, x + 18, y + 37, 29, ink, 600, width - 36);
    if (hint) write(context, hint, x + 18 + (numbered ? 35 : 0), y + 69, 22, hovered ? "#3a230a" : PHOSPHOR_DIM, 500, width - 60);
    if (options.y === undefined) this.y += height + 12;
  }
  private footer(context: CanvasRenderingContext2D, label = "ESC  BACK"): void {
    this.button(context, label, () => this.back(), { y: HEIGHT - 104, x: LEFT, width: 300, numbered: false, dim: true });
  }
  private get blink(): string {
    return this.time % 1.1 < 0.55 ? "_" : " ";
  }

  // ---- Pages ----

  private menuPage(context: CanvasRenderingContext2D): void {
    this.title(context, "PUBLIC LEDGER, READING ROOM", this.services.backend.live ? "LINE OPEN" : "FROM TAPE");
    const { chapter } = this;
    const { save } = this.services;
    if (chapter?.question) {
      this.text(context, chapter.question.question, 28, BRIGHT);
      this.button(context, "Build an indexer to find out", () => this.open("build"), { hint: "Three choices. It really runs." });
    } else this.text(context, save.data.finished ? "No questions waiting. Ask your own." : "No question waiting. The cart is through the door.", 28, BRIGHT);
    if (save.data.completed.length > 0) this.button(context, "Timetable", () => this.open("timetable"), { hint: "Ride any line again" });
    this.button(context, "Look up any contract", () => this.open("lookup"), { hint: "Do your own research" });
    this.button(context, "Settings", () => this.open("settings"));
    this.footer(context, "ESC  STEP BACK");
  }

  private buildPage(context: CanvasRenderingContext2D): void {
    const { chapter, picks } = this;
    const question = chapter?.question;
    if (!chapter || !question) return this.open("menu");
    if (picks.contract === undefined) {
      this.title(context, "WHICH CONTRACT?", "1 OF 3");
      this.text(context, question.question, 25, BRIGHT);
      this.y += 8;
      for (const [i, contract] of question.contracts.entries()) this.button(context, contract.name, () => (this.picks.contract = i), { hint: contract.hint });
      return this.footer(context);
    }
    const contract = question.contracts[picks.contract]!;
    if (picks.event === undefined) {
      this.title(context, "WHICH EVENT?", "2 OF 3");
      this.text(context, question.question, 25, BRIGHT);
      this.y += 8;
      for (const [i, event] of contract.events.entries()) this.button(context, eventName(event.signature), () => (this.picks.event = i), { hint: event.hint });
      return this.footer(context);
    }
    if (picks.measure === undefined) {
      this.title(context, "AND DO WHAT WITH THEM?", "3 OF 3");
      this.text(context, question.question, 25, BRIGHT);
      this.y += 8;
      for (const [i, measure] of question.measures.entries()) this.button(context, measure.label, () => (this.picks.measure = i));
      this.y += 12;
      const params = eventParams(contract.events[picks.event]!.signature).map((param) => `${param.name}: ${param.type}`);
      this.text(context, `${contract.name}.${eventName(contract.events[picks.event]!.signature)} carries`, 22, PHOSPHOR_DIM);
      for (const param of params.slice(0, 5)) this.text(context, `  ${param}`, 22, PHOSPHOR_DIM, 1.2);
      return this.footer(context);
    }
    this.title(context, "THIS IS THE WHOLE THING", "config.yaml");
    const files = generateIndexer(specFor(chapter, picks as Picks));
    this.code(context, files["config.yaml"], 19);
    this.title(context, "", "src/handlers/handlers.ts");
    this.code(context, files["src/handlers/handlers.ts"], 13);
    this.button(context, "RUN IT", () => void this.build(chapter, picks as Picks), { y: HEIGHT - 104, x: RIGHT - 420, width: 420, numbered: false });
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
    this.page = "running";
    run.whenSettled(() => this.events.answered?.(chapter, run, isRight, picks));
  }
  private async start(makeSpec: () => Promise<IndexerSpec>): Promise<IndexerRun | null> {
    if (this.busy) return null;
    this.busy = true;
    this.problem = "";
    try {
      this.run = await this.services.backend.deploy(await makeSpec());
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

  private runningPage(context: CanvasRenderingContext2D): void {
    const { run } = this;
    if (!run) return this.open("menu");
    const { progress, spec } = run;
    this.title(context, `${spec.contract.name}.${eventName(spec.event)}`, { postgres: "POSTGRES", memory: "IN MEMORY", recorded: "FROM TAPE" }[progress.mode]);
    const share = Math.min(1, Math.max(0, (progress.block - progress.startBlock) / Math.max(1, progress.endBlock - progress.startBlock)));
    context.strokeStyle = PHOSPHOR_DIM;
    context.lineWidth = 2;
    context.strokeRect(LEFT, this.y - 12, RIGHT - LEFT, 28);
    context.fillStyle = PHOSPHOR;
    context.fillRect(LEFT + 5, this.y - 7, (RIGHT - LEFT - 10) * share, 18);
    this.y += 58;
    write(context, `${progress.events.toLocaleString("en-US")} events`, LEFT, this.y, 28, PHOSPHOR);
    context.textAlign = "right";
    write(context, `${(progress.elapsed / 1000).toFixed(1)} s`, RIGHT, this.y, 28, PHOSPHOR);
    context.textAlign = "left";
    this.y += 46;
    for (const line of progress.log.slice(-8)) {
      write(context, line, LEFT, this.y, 18, PHOSPHOR_DIM, 500, RIGHT - LEFT);
      this.y += 24;
    }
    this.y = 470;
    const decimals = spec.measure.kind === "sum" ? spec.measure.decimals : 0;
    const settled = run.settled && progress.status !== "failed";
    write(context, progress.status === "realtime" ? "UP TO DATE, AND STILL GOING" : settled ? "ANSWER" : progress.status === "failed" ? "IT STOPPED" : `READING${this.blink}`, LEFT, this.y, 24, PHOSPHOR_DIM);
    this.y += 78;
    write(context, progress.status === "failed" ? (progress.error ?? "No reason given.") : formatAnswer(progress.answer, decimals), LEFT, this.y, progress.status === "failed" ? 26 : 84, settled ? BRIGHT : PHOSPHOR, 600, RIGHT - LEFT);
    if (!run.settled) return;
    if (this.runIsRight && progress.status !== "failed") this.footer(context, "ESC  STEP BACK");
    else this.button(context, "TRY SOMETHING ELSE", () => this.open(this.found ? "lookup" : "build"), { y: HEIGHT - 104, width: 440, numbered: false });
  }

  private timetablePage(context: CanvasRenderingContext2D): void {
    this.title(context, "TIMETABLE", "ALL TRAINS ARE ON TIME, IT'S A CHAIN");
    const { completed } = this.services.save.data;
    for (const [i, chapter] of CHAPTERS.entries()) {
      const column = i % 2;
      const y = this.y + Math.floor(i / 2) * 88;
      const known = completed.includes(chapter.id);
      if (known) this.button(context, chapter.title, () => this.events.ride?.(chapter), { hint: chapter.era, x: LEFT + column * 456, y, width: 444, numbered: false });
      else write(context, "NOT YET", LEFT + column * 456 + 18, y + 50, 26, "#4a3115");
    }
    this.footer(context);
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
      this.y += 80;
      for (const preset of PRESETS) this.button(context, preset.label, () => void this.lookUp(preset.chainId, preset.address));
    }
    if (this.problem) {
      this.y = Math.max(this.y, 560);
      this.text(context, this.problem, 21, "#ff7a5c");
    }
    this.footer(context);
  }
  private async lookUp(chainId: number, address: string): Promise<void> {
    if (this.busy) return;
    this.problem = "";
    if (!/^0x[0-9a-fA-F]{40}$/.test(address)) {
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
    this.button(context, data.captions ? "On" : "Off", () => {
      data.captions = !data.captions;
      save.write();
    }, { x: LEFT + 340, y: this.y, width: 170, numbered: false });
    this.y += 84;
    if (this.events.goHome) {
      this.button(context, "Off we go", () => this.events.leave(), { numbered: false });
      this.button(context, "Back to the cabin", () => this.events.goHome!(), { numbered: false, dim: true });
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

/** Where to stand to have a screen fill the view, and which way to look. */
export function standBefore(mesh: THREE.Object3D, size: { width: number; height: number }, camera: THREE.PerspectiveCamera, fov: number, fill = 0.94): { position: THREE.Vector3; quaternion: THREE.Quaternion } {
  mesh.updateWorldMatrix(true, false);
  const half = Math.tan(THREE.MathUtils.degToRad(fov / 2));
  const distance = Math.max(size.height / 2 / half, size.width / 2 / (half * camera.aspect)) / fill;
  const quaternion = mesh.getWorldQuaternion(new THREE.Quaternion());
  const position = mesh.getWorldPosition(new THREE.Vector3()).add(new THREE.Vector3(0, 0, distance).applyQuaternion(quaternion));
  return { position, quaternion };
}
