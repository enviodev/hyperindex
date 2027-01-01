import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser, BrowserContext, CDPSession, Locator, Page } from "playwright-core";
import { takeOverTheClock } from "./clock.ts";
import { watchTheGraphicsCard } from "./graphics-card.ts";
import { rememberLettering } from "./lettering.ts";
import { measure } from "./measure.ts";
import type { GameState, Spot, Thing } from "./probe.ts";
import { Stacks } from "./stacks.ts";
import { Standstill } from "./standstill.ts";

export type Hand = "mouse" | "touch";
export const SIZES: Record<Hand, { width: number; height: number }> = { mouse: { width: 1280, height: 720 }, touch: { width: 390, height: 844 } };

export interface Opening {
  /** What comes after the address of the game: `?ride=defi`, `tin.html`. */
  address?: string;
  /** Fields of what an earlier visit has left in the browser, as in src/save.ts. */
  save?: object;
  size?: { width: number; height: number };
  /** Pixels that are drawn for each one of the window. Everything stays where it is, and half takes a quarter of the time. 1 for whatever is about edges, lettering or how a picture looks. */
  sharpness?: number;
  seed?: number;
  /** One picture of so many is really drawn. Without a graphics card, drawing is nearly all the time that a check takes. */
  drawOneOf?: number;
  /** Seconds of the game from one picture to the next. More for a page without the probe, which draws every one of them. */
  pictureSeconds?: number;
}
/** Something wrong, in words for somebody who hasn't read the check. */
export interface Finding {
  wrong: string;
  /** Place, ride, hall, thing and spot, as far as they are known. */
  where: string;
  /** The game's own time, when it was looked at last. */
  second: number;
  picture: string | null;
}
export type Seen = GameState & { second: number };

/** The same moment for every run: what depends on the date is the same, too. */
const STARTS_AT = Date.UTC(2026, 11, 25, 10);
/** Seconds between two pictures. */
const PICTURE = 1 / 30;
const SAVE_KEY = "probably-nothing-2";
/** Megabytes that have to be free for a page. */
const NEEDS_MEMORY = 1200;
/** Seconds of the game. */
/** Pixels. */
const FINGER_WIDE = 48;
const PATIENCE = { until: 20, turnsHead: 8, reaches: 3, settles: 0.8 };
const ON_THE_WAGON = ["whistle", "television"];
/** From a rolling wagon a thing beside the line may be too far away, or past, by the time the hand is there. */
const isRollingPast = (id: string, wagon: { speed: number } | null): boolean => (wagon?.speed ?? 0) > 1 && !ON_THE_WAGON.includes(id);
/** Pixels from the middle of a thing that count as on it. */
const ON_IT = 6;
/** Said of a machine without a graphics card, or because a picture is being read back. No player gets to see these. */
const ABOUT_THIS_MACHINE = /GL Driver Message \(OpenGL, Performance|KHR_parallel_shader_compile/;

const round = (value: number) => Math.round(value * 10) / 10;
export const describe = ({ place, ride, hall, card }: Pick<GameState, "place" | "ride" | "hall" | "card">) => [place, ride && `ride ${ride}`, hall !== null && `hall ${hall}`, card && `card "${card}"`].filter(Boolean).join(", ");

/** Two pages at once are one too many for a small machine. */
async function waitForMemory(): Promise<void> {
  const free = () => {
    try {
      return Number(/MemAvailable:\s+(\d+)/.exec(readFileSync("/proc/meminfo", "utf8"))![1]) / 1024;
    } catch {
      return Infinity;
    }
  };
  const until = Date.now() + 15 * 60_000;
  while (free() < NEEDS_MEMORY) {
    if (Date.now() > until) throw new Error(`This machine has only ${Math.round(free())} MB free, and a page needs ${NEEDS_MEMORY}. Close something and run it again.`);
    await new Promise((done) => setTimeout(done, 5000));
  }
}

/** Plays the game in a page as somebody with a mouse or a finger would, on a clock of its own. */
export class WholeGame {
  readonly hand: Hand;
  readonly size: { width: number; height: number };
  /** For what no method here does. */
  readonly page: Page;
  readonly findings: Finding[] = [];
  /** Shown every state that anybody asks for. */
  onSeen: ((seen: Seen) => void) | null = null;
  /** Fails once the page hangs. */
  readonly standstill: Standstill;
  private readonly stacks: Stacks;
  private readonly origin: string;
  private readonly context: BrowserContext;
  private readonly touchscreen: CDPSession;
  private readonly folder: string;
  private readonly asked = new Set<object>();
  /** Told once each, however often it is tried again. */
  private readonly missed = new Set<string>();
  private readonly drawOneOf: number;
  readonly pictureSeconds: number;
  private pictures = 0;
  private pointer: Spot = { x: 0, y: 0 };
  private spoken = 0;
  /** For what goes wrong between two looks. */
  private lastSeen = "before the first screen";
  lastSecond = 0;

  static async open(browser: Browser, { origin, build, folder, hand, opening = {} }: { origin: string; build: string; folder: string; hand: Hand; opening?: Opening }): Promise<WholeGame> {
    await waitForMemory();
    const { address = "", save, size = SIZES[hand], sharpness = 0.5, seed = 1, drawOneOf = 10, pictureSeconds = PICTURE } = opening;
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "log.txt"), "");
    const context = await browser.newContext({ viewport: size, deviceScaleFactor: sharpness, hasTouch: hand === "touch", isMobile: hand === "touch" });
    const page = await context.newPage();
    const stacks = new Stacks(build);
    const touchscreen = await context.newCDPSession(page);
    const standstill = await Standstill.watch(touchscreen, stacks);
    const game = new WholeGame({ origin, page, context, touchscreen, standstill, stacks, folder, hand, size, drawOneOf, pictureSeconds });
    game.watch(origin);
    await page.addInitScript(takeOverTheClock, { seed, startsAt: STARTS_AT });
    await page.addInitScript(rememberLettering);
    await page.addInitScript(watchTheGraphicsCard);
    // The empty page before the first one has no storage at all.
    if (save) await page.addInitScript(({ key, save }) => {
      if (origin !== "null" && localStorage.getItem(key) === null) localStorage.setItem(key, save);
    }, { key: SAVE_KEY, save: JSON.stringify(save) });
    await game.goTo(address);
    return game;
  }
  private constructor({ origin, page, context, touchscreen, standstill, stacks, folder, hand, size, drawOneOf, pictureSeconds }: { origin: string; page: Page; context: BrowserContext; touchscreen: CDPSession; standstill: Standstill; stacks: Stacks; folder: string; hand: Hand; size: { width: number; height: number }; drawOneOf: number; pictureSeconds: number }) {
    this.origin = origin;
    this.pictureSeconds = pictureSeconds;
    [this.standstill, this.stacks] = [standstill, stacks];
    [this.page, this.context, this.touchscreen, this.folder, this.hand, this.size, this.drawOneOf] = [page, context, touchscreen, folder, hand, size, drawOneOf];
  }
  /** Another address of the game, or the same one again. What the browser keeps, it still has. The computer that comes first is turned on, unless it is to stay off. */
  async goTo(address: string, { staysOff = false } = {}): Promise<void> {
    const url = new URL(address, this.origin);
    // The quality is chosen, or it would depend on how fast this machine is. Nothing is asked of a server that isn't there.
    if (!url.searchParams.has("quality")) url.searchParams.set("quality", "low");
    url.searchParams.set("recorded", "");
    this.log(`goes to ${url.pathname}${url.search}${url.hash}`);
    // Only a mark that is another one wouldn't open the page again.
    await this.page.goto("about:blank");
    this.asked.clear();
    await this.page.goto(url.href);
    await this.step(0.5);
    const power = this.page.getByRole("button", { name: "Turn it on", exact: true });
    // Behind a card it is on already.
    if (staysOff || !(await power.count())) return;
    await power.click();
    await this.step(1.6);
  }
  async close(): Promise<void> {
    this.standstill.stop();
    await this.context.close();
  }

  // ---- What is always wrong ----

  private watch(origin: string): void {
    const { page, asked, stacks } = this;
    const report = (wrong: string) => this.report(wrong);
    page.on("pageerror", (error) => report(`An error in the page: ${stacks.readable(error.stack ?? error.message)}`));
    page.on("console", (message) => {
      // Which file it was is said by the answer itself.
      if (ABOUT_THIS_MACHINE.test(message.text()) || message.text().startsWith("Failed to load resource")) return;
      this.log(`console ${message.type()}: ${message.text()}`);
      if (message.type() === "error" || message.type() === "warning") report(`The console says (${message.type()}): ${stacks.readable(message.text())}`);
    });
    page.on("crash", () => report("The page crashed. Mostly it had no more memory."));
    page.on("request", (request) => {
      asked.add(request);
      const url = new URL(request.url());
      if (/^(https?|wss?):$/.test(url.protocol) && url.origin !== new URL(origin).origin) report(`The page asked somebody else for something: ${url.origin}${url.pathname}`);
    });
    page.on("requestfinished", (request) => void asked.delete(request));
    page.on("requestfailed", (request) => {
      asked.delete(request);
      const why = request.failure()?.errorText;
      // The page itself has let go of it. src/engine/download.ts asks again, and says so if nothing comes in the end.
      if (why !== "net::ERR_ABORTED") report(`A file didn't come (${why}): ${request.url()}`);
    });
    page.on("response", (response) => {
      if (response.status() >= 400) report(`A file isn't there (${response.status()}): ${response.url()}`);
    });
  }
  private report(wrong: string): void {
    // What breaks in every picture is told once.
    if (this.findings.some((before) => before.wrong === wrong)) return;
    this.log(`WRONG ${wrong}`);
    this.findings.push({ wrong, where: this.lastSeen, second: this.lastSecond, picture: null });
  }
  /** Of the name of something and the stack that made it: the name, and the nearest places in our own source. */
  whereMade(named: string): string {
    const [name, ...stack] = named.split("\n");
    const ours = stack.flatMap((row) => /\b(?:src|shared)\/\S+?:\d+/.exec(this.stacks.readable(row)) ?? []).slice(0, 4);
    return ours.length > 0 ? `${name}, made at ${ours.join(" from ")}` : name!;
  }
  log(words: string): void {
    appendFileSync(join(this.folder, "log.txt"), `${new Date().toISOString().slice(11, 19)}  ${words}\n`);
  }
  /** Notes something wrong, with a picture of it, and goes on. A check with a finding fails at its end. */
  async found(wrong: string, thing?: Partial<Thing>): Promise<void> {
    const state = await this.state();
    const where = [describe(state), thing?.id && `thing "${thing.id}"`, thing?.x !== undefined && `${thing.x}, ${thing.y} of ${this.size.width} x ${this.size.height}`].filter(Boolean).join(", ");
    this.log(`WRONG ${wrong} (${where})`);
    this.findings.push({ wrong, where, second: state.second, picture: await this.shoot("wrong") });
  }

  // ---- Time ----

  /** Everything the page has asked for has come. */
  private async arrived(): Promise<void> {
    const until = Date.now() + 180_000;
    while (this.asked.size > 0) {
      if (Date.now() > until) throw new Error(`${this.asked.size} files haven't come after 180 real seconds.`);
      await new Promise((done) => setImmediate(done));
    }
  }
  /** The game goes on by so many seconds of its own. */
  async step(seconds: number, drawOneOf = this.drawOneOf): Promise<void> {
    for (let left = Math.max(1, Math.round(seconds / this.pictureSeconds)); left > 0; ) {
      await this.arrived();
      // What the page fetches as code can't be waited for in there, so not much happens between two looks at that.
      const pictures = Math.min(left, 5);
      const refused = await this.page.evaluate(async ({ pictures, seconds, every }) => {
        window.wholeProbe?.drawOneOf(every);
        await window.wholeClock.step(pictures, seconds);
        return window.wholeGraphics.refused();
      }, { pictures, seconds: this.pictureSeconds, every: drawOneOf });
      for (const wrong of refused) this.report(wrong);
      left -= pictures;
    }
    await this.arrived();
  }
  async state(): Promise<Seen> {
    const state = await this.page.evaluate(() => ({ second: window.wholeClock.now, probe: window.wholeProbe?.state() ?? null }));
    const nothing: GameState = { place: "first screen", ride: null, hall: null, isFalling: false, card: null, things: [], buttons: [], darkWords: [], view: { left: 0, up: 0, high: 0 }, wagon: null, pointedAt: null, held: null, waitedFor: null, pressed: [], saying: null, said: [], mostVoices: 0, saved: { completed: [], answered: [], cards: [], toys: [], worn: null, byHand: [], finished: false, onTheWay: null }, costs: { drawCalls: 0, triangles: 0, geometries: 0, textures: 0, shaders: 0, megabytes: 0 } };
    const seen = { ...(state.probe ?? nothing), second: round(state.second) };
    // A page that has been opened again has said nothing yet.
    if (seen.said.length < this.spoken) this.spoken = 0;
    for (const { who, text } of seen.said.slice(this.spoken)) this.log(`${seen.second} s  ${who}: ${text}`);
    this.spoken = seen.said.length;
    [this.lastSeen, this.lastSecond] = [describe(seen), seen.second];
    this.onSeen?.(seen);
    return seen;
  }
  /** Goes on until something is so. `what` ends the sentence "The game never got to ...". */
  async until(what: string, isSo: (state: Seen) => boolean, seconds = PATIENCE.until): Promise<Seen> {
    let state = await this.state();
    for (const began = state.second; !isSo(state); state = await this.state()) {
      if (state.second - began >= seconds) {
        const lit = state.things.filter(({ isLit }) => isLit).map(({ id }) => id);
        throw new Error(`In ${seconds} s the game never got to ${what}. It is at: ${describe(state)}. Lit: ${lit.join(", ") || "nothing"}. Last words: "${state.said.at(-1)?.text ?? "none"}".`);
      }
      await this.step(0.2);
    }
    this.log(`${state.second} s  ${what}`);
    return state;
  }

  /** Megabytes that the page still needs, with everything thrown away that it doesn't. `costs.megabytes` is only roughly right. */
  async neededMemory(): Promise<number> {
    await this.touchscreen.send("HeapProfiler.collectGarbage");
    return round((await this.touchscreen.send("Runtime.getHeapUsage")).usedSize / 1e6);
  }

  // ---- Hands ----

  private async dispatch(type: "touchStart" | "touchMove" | "touchEnd"): Promise<void> {
    await this.touchscreen.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [this.pointer] });
  }
  /** A finger that isn't down is nowhere, so it only goes with one that is. */
  async move(to: Spot, isDown = false): Promise<void> {
    // A finger can't leave the glass, and Chromium loses one that does.
    const within = (at: number, size: number) => Math.round(this.hand === "touch" ? Math.min(size - 1, Math.max(0, at)) : at);
    this.pointer = { x: within(to.x, this.size.width), y: within(to.y, this.size.height) };
    if (this.hand === "mouse") await this.page.mouse.move(this.pointer.x, this.pointer.y);
    else if (isDown) await this.dispatch("touchMove");
  }
  async down(at: Spot): Promise<void> {
    await this.move(at);
    if (this.hand === "mouse") await this.page.mouse.down();
    else await this.dispatch("touchStart");
  }
  async up(): Promise<void> {
    if (this.hand === "mouse") await this.page.mouse.up();
    else await this.dispatch("touchEnd");
  }
  async tap(at: Spot): Promise<void> {
    await this.down(at);
    await this.step(0.07);
    await this.up();
    await this.step(0.07);
  }
  private async thing(id: string): Promise<Thing | undefined> {
    return (await this.state()).things.find((thing) => thing.id === id);
  }
  /** A finger drags the picture round: so many widths of it to the right, or to the left if less than nothing. */
  async swipe(widths: number): Promise<void> {
    const { width, height } = this.size;
    const [from, y] = [width * (0.5 - widths / 2), height * 0.4];
    await this.down({ x: from, y });
    for (let step = 1; step <= 6; step++) {
      await this.move({ x: from + (widths * width * step) / 6, y }, true);
      await this.step(1 / 30);
    }
    await this.up();
    await this.step(0.6);
  }
  /** Turns the head until a thing is in the picture, and gets the pointer onto it. Tells where it is. */
  async reachFor(id: string): Promise<Thing> {
    const { width, height } = this.size;
    let thing = await this.thing(id);
    if (!thing) throw new Error(`There is no "${id}" to touch now. There are: ${(await this.state()).things.map((other) => other.id).join(", ") || "none"}.`);
    let hasTurned = false;
    const { place } = await this.state();
    const isDragged = this.hand === "touch" && (place === "ride" || place === "room");
    // Nobody goes after what is only just in the picture.
    const isAtEdge = ({ x }: Thing) => x < FINGER_WIDE || x > width - FINGER_WIDE;
    for (let swipes = 0; isDragged && (!thing.isInPicture || isAtEdge(thing)) && swipes < 8; swipes++) {
      await this.swipe((thing.side === "left" ? 1 : -1) * (thing.isInPicture ? 0.15 : 0.3));
      thing = (await this.thing(id)) ?? thing;
    }
    for (let turned = 0; !thing.isInPicture; turned += 0.2) {
      if (turned >= PATIENCE.turnsHead) {
        // Something as big as a door is pressed on the part of it that can be seen. Whoever misses that gets stuck, and says so.
        if (this.hand === "touch" && Math.abs(thing.x - width / 2) < width * 0.75) this.log(`only the edge of "${id}" can be seen`);
        else await this.found(`"${id}" can't be brought into the picture: ${Math.round(turned)} s of turning to the ${thing.side} weren't enough.`, thing);
        break;
      }
      const edge = { x: width * (thing.side === "left" ? 0.03 : 0.97), y: height * 0.5 };
      if (this.hand === "touch" && !hasTurned) await this.down(edge);
      hasTurned = true;
      await this.move(edge, true);
      await this.step(0.2);
      thing = (await this.thing(id)) ?? thing;
    }
    if (this.hand === "touch") {
      if (hasTurned) await this.up();
      // Without a finger on it the head turns back by itself. Somebody waits for the end of that before they aim, unless the thing is about to be gone again. What the wagon passes never stands still.
      for (let waited = 0; waited < PATIENCE.settles; waited += 0.1) {
        await this.step(0.1);
        const { x, y } = thing;
        thing = (await this.thing(id)) ?? thing;
        const soon = 2 * thing.x - x;
        if (Math.hypot(thing.x - x, thing.y - y) < ON_IT || soon < 0 || soon > width) break;
      }
      return thing;
    }
    // The head follows the pointer, so what it is after moves.
    for (let reached = 0; reached < PATIENCE.reaches; reached += 0.1) {
      await this.move(thing);
      await this.step(0.1);
      const now = await this.thing(id);
      if (!now) {
        this.log(`"${id}" is gone before the hand is there`);
        return thing;
      }
      const isThere = Math.hypot(now.x - thing.x, now.y - thing.y) < ON_IT;
      thing = now;
      if (isThere) break;
    }
    const { pointedAt, wagon } = await this.state();
    if (pointedAt !== id && !isRollingPast(id, wagon)) await this.found(`The pointer is on "${id}", but the game takes it for ${pointedAt ? `"${pointedAt}"` : "nothing"}.`, thing);
    return thing;
  }
  /** Presses a thing of the world, or taps a handle. Whoever misses it sees that, and tries again. */
  async press(id: string): Promise<void> {
    this.log(`presses "${id}"`);
    for (let tries = 1; tries <= 3; tries++) {
      const { pressed } = await this.state();
      const thing = await this.reachFor(id);
      await this.down(thing);
      await this.step(0.07);
      const { held, waitedFor, things } = await this.state();
      await this.up();
      await this.step(0.07);
      const after = await this.state();
      const now = things.find((other) => other.id === id);
      if (after.pressed.slice(pressed.length).includes(id) || held === id || waitedFor === id || !now) return;
      const instead = after.pressed[pressed.length];
      await this.tellMissed(thing, now, instead);
      // First that has to be put away again.
      if (instead) return;
      await this.step(0.5);
      if (!(await this.thing(id))) return;
    }
  }
  private async tellMissed(thing: Thing, now: Thing, instead?: string): Promise<void> {
    const { id } = thing;
    const { wagon } = await this.state();
    const why = !now.isInPicture && !thing.isInPicture ? ": it is out of the picture again as soon as the finger lets go of the edge" : Math.hypot(now.x - thing.x, now.y - thing.y) > ON_IT ? `: the view turns under the ${this.hand === "touch" ? "finger" : "pointer"} as it comes down` : "";
    this.log(`misses "${id}"${why}`);
    if (this.missed.has(id) || isRollingPast(id, wagon)) return;
    this.missed.add(id);
    await this.found(`Somebody presses on the middle of "${id}" and ${instead ? `gets "${instead}"` : "misses it"}${why}.`, thing);
  }
  /** Puts the button or the finger down on something that can be dragged. Whoever misses it sees that, and tries again. */
  async takeHold(id: string): Promise<Thing> {
    for (let tries = 1; ; tries++) {
      const thing = await this.reachFor(id);
      await this.down(thing);
      await this.step(0.07);
      const { held, waitedFor, things } = await this.state();
      const now = things.find((other) => other.id === id);
      if (held === id || waitedFor === id || !now) return thing;
      await this.tellMissed(thing, now);
      if (tries === 3) return thing;
      await this.up();
      await this.step(0.5);
    }
  }
  /** The head turns and the wagon rolls on the way there, so the eye stays on the place that it goes to. */
  private async carry({ id, x, y }: Thing, { id: to, ...goal }: Spot & { id: string }): Promise<void> {
    for (let i = 1; i <= 13; i++) {
      const there = (await this.thing(id))?.goesTo.find((place) => place.id === to) ?? goal;
      const share = Math.min(1, i / 10);
      await this.move({ x: x + (there.x - x) * share, y: y + (there.y - y) * share }, true);
      await this.step(0.07);
    }
  }
  /** Takes hold of a handle, or of something to carry, and goes with it: along its way, or to a place that it can be put. */
  async drag(id: string, to?: string): Promise<void> {
    this.log(`drags "${id}"${to ? ` to "${to}"` : ""}`);
    const thing = await this.takeHold(id);
    const goal = thing.verb !== "carry" ? undefined : to === undefined ? thing.goesTo[0] : thing.goesTo.find((place) => place.id === to);
    if (thing.verb === "carry" && !goal) {
      await this.up();
      throw new Error(`"${id}" can't be put ${to ? `at "${to}"` : "anywhere"} now.`);
    }
    if (goal) await this.carry(thing, goal);
    else for (const { x, y } of thing.way) {
      await this.move({ x: thing.x + x - thing.way[0]!.x, y: thing.y + y - thing.way[0]!.y }, true);
      await this.step(0.07);
    }
    await this.step(0.25);
    await this.up();
    await this.step(0.1);
  }
  /** Presses what is a button of the page, on the first screen or on a card, once it can be pressed. */
  async pressButton(name: string | RegExp): Promise<void> {
    // Behind an open card nothing can be pressed.
    const inFront = this.page.locator(":root:not(:has(dialog:modal)), dialog:modal").last();
    const whole = inFront.getByRole("button", { name, exact: true });
    const part = inFront.getByRole("button", { name });
    let box: Awaited<ReturnType<Locator["boundingBox"]>> = null;
    let button = whole;
    for (let waited = 0; ; waited += 0.2) {
      // "Back" is also in "Welcome back".
      button = (await whole.count()) === 1 ? whole : part;
      box = (await button.count()) === 1 && (await button.isEnabled()) ? await button.boundingBox() : null;
      if (box) break;
      if (waited >= PATIENCE.until) throw new Error(`In ${PATIENCE.until} s there was no button "${name}" to press. There are: ${(await this.page.getByRole("button").evaluateAll((buttons) => buttons.map((one) => one.getAttribute("aria-label") ?? one.textContent))).join(", ") || "none"}.`);
      await this.step(0.2);
    }
    const middle = { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
    const inTheWay = await button.evaluate((element, { x, y }) => {
      const top = document.elementFromPoint(x, y);
      return top && element.contains(top) ? null : (top?.outerHTML.slice(0, 120) ?? "the edge of the window");
    }, middle);
    if (inTheWay) await this.found(`The button "${name}" can't be pressed in its middle: ${inTheWay} is there.`, middle);
    this.log(`presses the button "${name}"`);
    // Without a moment of the game in between: on a slow machine that takes so long that Chromium sees a long press, which clicks nothing.
    await this.down(middle);
    await this.up();
    await this.step(0.14);
  }

  // ---- Eyes ----

  /** The words of an element of the page that something lies on, or that hang over the edge of the window. */
  async coveredWords(selector: string): Promise<string[]> {
    return this.page.locator(selector).evaluateAll((elements) =>
      elements.flatMap((element) => {
        const covered: string[] = [];
        const texts = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        for (let text = texts.nextNode(); text; text = texts.nextNode()) {
          for (const { 0: word, index } of text.textContent!.matchAll(/\S+/g)) {
            const range = document.createRange();
            range.setStart(text, index);
            range.setEnd(text, index + word.length);
            const { x, y, width, height } = range.getBoundingClientRect();
            const isSeen = [0.15, 0.5, 0.85].every((share) => {
              const top = document.elementFromPoint(x + width * share, y + height / 2);
              return top !== null && (element.contains(top) || top.contains(element));
            });
            if (!isSeen) covered.push(word);
          }
        }
        return covered;
      }),
    );
  }
  /** What there is to see now, without keeping it. */
  async glimpse(path?: string): Promise<Buffer> {
    // What moved since the last drawn picture is on this one.
    const refused = await this.page.evaluate(async (seconds) => {
      window.wholeProbe?.drawOneOf(1);
      await window.wholeClock.step(1, seconds);
      return window.wholeGraphics.refused();
    }, PICTURE);
    for (const wrong of refused) this.report(wrong);
    return this.page.screenshot({ ...(path && { path }), timeout: 180_000 });
  }
  private async shoot(name: string): Promise<string> {
    const path = join(this.folder, `${String(++this.pictures).padStart(2, "0")}-${name.replace(/\W+/g, "-")}.png`);
    await this.glimpse(path);
    return path;
  }
  /** Keeps a picture and tells its path, for `measure` and `difference`. An empty one is a finding. */
  async picture(name: string): Promise<string> {
    const path = await this.shoot(name);
    if ((await measure(path)).isBlank) await this.found(`The picture "${name}" is all one colour.`);
    return path;
  }
}
