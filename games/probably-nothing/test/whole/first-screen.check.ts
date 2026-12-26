// The computer that comes first: it is turned on, starts, plays its tune, and the view goes back out of it. All of it in windows of any shape.
import { expect } from "vitest";
import { DESKTOP } from "../../src/story/desktop-words.ts";
import { check } from "./check.ts";
import type { WholeGame } from "./driver.ts";
import { savedBefore } from "./story.ts";

const WINDOWS = [[360, 640], [390, 844], [640, 360], [844, 390], [768, 1024], [1280, 720], [1920, 1080], [2560, 1440]] as const;
/** Pixels of the round corners that a page around the game may give it. */
const FRAME_ROUND = 24;

/** Everything that was written or can be pressed, and hangs over the round edge of the glass. */
const cutOff = (game: WholeGame): Promise<{ written: string[]; wrong: string[] }> =>
  game.page.evaluate((frameRound) => {
    type Point = readonly [x: number, y: number];
    const isInside = ({ left, top, right, bottom }: { left: number; top: number; right: number; bottom: number }, radius: number, [x, y]: Point) => {
      const [across, down] = [Math.max(left + radius - x, x - right + radius, 0), Math.max(top + radius - y, y - bottom + radius, 0)];
      return x >= left && x <= right && y >= top && y <= bottom && Math.hypot(across, down) <= radius;
    };
    const cornersOf = ({ left, top, right, bottom }: DOMRect): Point[] => [[left, top], [right, top], [right, bottom], [left, bottom]];
    const glass = document.querySelector<HTMLElement>(".glass")!;
    const radius = Number(/round ([\d.]+)px/.exec(getComputedStyle(glass).clipPath)![1]);
    const isSeen = (element: Element) => getComputedStyle(element).visibility !== "hidden" && element.getClientRects().length > 0;
    const written = [...glass.querySelectorAll("canvas")].filter(isSeen).flatMap((canvas) => {
      const { left, top, width, height } = canvas.getBoundingClientRect();
      return window.wholeLettering(canvas).map(({ text, corners }) => ({ text, corners: corners.map(([x, y]): Point => [left + (x / canvas.width) * width, top + (y / canvas.height) * height]) }));
    });
    const pressed = [...glass.querySelectorAll("button, a")].filter(isSeen).map((button) => ({ text: `the button "${button.getAttribute("aria-label") ?? button.textContent}"`, corners: cornersOf(button.getBoundingClientRect()) }));
    const onFrame = [...document.querySelectorAll(".power, .lamp")].map((part) => ({ text: part.className, corners: cornersOf(part.getBoundingClientRect()) }));
    const [inGlass, inWindow] = [glass.getBoundingClientRect(), { left: 0, top: 0, right: innerWidth, bottom: innerHeight }];
    return {
      written: written.map(({ text }) => text),
      wrong: [
        // The marks of somebody's height are beside the glass of a phone, and only come into view as the view goes back.
        ...[...written, ...pressed].filter(({ text, corners }) => text !== "me" && !corners.every((corner) => isInside(inGlass, radius, corner))).map(({ text }) => `${text} is cut off`),
        ...onFrame.filter(({ corners }) => !corners.every((corner) => isInside(inWindow, frameRound, corner))).map(({ text }) => `${text} on the frame is cut off`),
      ],
    };
  }, FRAME_ROUND);

for (const [who, save] of [["somebody new", undefined], ["somebody who has been here", savedBefore("defi")]] as const) {
  check(`nothing on the first screen is cut off, for ${who}`, async (game) => {
    const wrong: string[] = [];
    for (const [width, height] of WINDOWS) {
      await game.page.setViewportSize({ width, height });
      const look = async (state: string, says: string) => {
        const { written, wrong: cut } = await cutOff(game);
        if (!written.includes(says)) wrong.push(`${width}x${height} ${state}: doesn't say "${says}"`);
        wrong.push(...cut.map((what) => `${width}x${height} ${state}: ${what}`));
      };
      await game.goTo("", { staysOff: true });
      await look("off", DESKTOP.pressToTurnOn);
      await game.pressButton(DESKTOP.turnOn);
      await game.step(1.6);
      await look("on", DESKTOP.system);
      await game.pressButton(DESKTOP.settings);
      // A page that is higher than the window scrolls, so only its head is looked at where it is.
      const { written } = await cutOff(game);
      if (!written.includes(DESKTOP.settings)) wrong.push(`${width}x${height}: no settings`);
    }
    expect(wrong).toEqual([]);
  }, { hands: ["mouse"], ...(save && { save }) });
}

check("it is turned on by its button, anywhere on the glass and by any key, and off again", async (game) => {
  const { page, hand } = game;
  const { width, height } = page.viewportSize()!;
  const isUp = async () => (await page.getByRole("button", { name: /^START/ }).count()) === 1;
  const ways: Record<string, () => Promise<void>> = {
    button: () => game.pressButton(DESKTOP.turnOn),
    glass: () => game.tap({ x: width * 0.3, y: height * 0.3 }),
    frame: () => game.tap({ x: 4, y: height / 2 }),
    ...(hand === "mouse" && Object.fromEntries(["Enter", "Space", "x", "ArrowUp"].map((key) => [key, () => page.keyboard.press(key)]))),
  };
  const seen: Record<string, unknown> = {};
  for (const [way, turnOn] of Object.entries(ways)) {
    await game.goTo("", { staysOff: true });
    const before = await isUp();
    await turnOn();
    await game.step(1.6);
    const after = await isUp();
    await game.pressButton(DESKTOP.turnOff);
    await game.step(0.2);
    // The key that turns it on hasn't pressed START as well.
    seen[way] = { before, after, isLoading: await page.locator(".start:disabled").count() === 1, offAgain: await isUp() };
  }
  expect(seen).toEqual(Object.fromEntries(Object.keys(ways).map((way) => [way, { before: false, after: true, isLoading: false, offAgain: false }])));
  if (hand === "touch") return;
  await page.keyboard.press("Enter");
  await game.step(1.6);
  await page.keyboard.press("Enter");
  await game.until("the room, by the keyboard alone", ({ place }) => place === "room", 60);
}, { drawOneOf: 60 });

check("it plays its tune once it is on, goes on in the room, and keeps quiet when it is told to", async (game) => {
  const { page } = game;
  await page.addInitScript(() => {
    // Whatever goes to the loudspeakers goes past here.
    const connect = AudioNode.prototype.connect as (this: AudioNode, to: AudioNode | AudioParam, ...given: number[]) => AudioNode;
    let ear: AnalyserNode | null = null;
    Object.assign(AudioNode.prototype, {
      connect(this: AudioNode, to: AudioNode | AudioParam, ...given: number[]) {
        if (to instanceof AudioDestinationNode && this !== ear) {
          if (!ear) connect.call((ear = this.context.createAnalyser()), to);
          return connect.call(this, ear);
        }
        return connect.call(this, to, ...given);
      },
    });
    Object.assign(window, { loudness: () => {
      if (!ear) return 0;
      const samples = new Float32Array(ear.fftSize);
      ear.getFloatTimeDomainData(samples);
      return Math.max(...samples.map(Math.abs));
    } });
  });
  /** Listens for so many real seconds: a sound card has a clock of its own. */
  const loudest = async (seconds: number) => {
    let most = 0;
    for (const until = Date.now() + seconds * 1000; Date.now() < until; await new Promise((done) => setTimeout(done, 40))) most = Math.max(most, await page.evaluate(() => (window as unknown as { loudness(): number }).loudness()));
    return Math.round(most * 1000) / 1000;
  };
  await game.goTo("", { staysOff: true });
  const off = await loudest(0.5);
  await game.pressButton(DESKTOP.turnOn);
  const chime = await loudest(1.2);
  await game.step(1.6);
  // What rings of the chime is gone by then.
  await loudest(2);
  const tune = await loudest(3);
  await game.pressButton(DESKTOP.soundIsOn);
  await loudest(0.3);
  const silent = await loudest(1);
  const kept = await page.evaluate(() => (JSON.parse(localStorage.getItem("probably-nothing-2")!) as { isSilent: boolean }).isSilent);
  await game.goTo("");
  await loudest(0.3);
  const stillSilent = await loudest(1);
  await game.pressButton(DESKTOP.soundIsOff);
  await game.pressButton(/^START/);
  await game.until("the room", ({ place }) => place === "room", 60);
  const room = await loudest(3);
  game.log(JSON.stringify({ off, chime, tune, silent, stillSilent, room }));
  expect({ off, hasChime: chime > 0.03, hasTune: tune > 0.03, silent, kept, stillSilent, hasRoomMusic: room > 0.02 }).toEqual({ off: 0, hasChime: true, hasTune: true, silent: 0, kept: true, stillSilent: 0, hasRoomMusic: true });
}, { hands: ["mouse"], drawOneOf: 60 });

check("a browser without sound plays the game all the same", async (game) => {
  await game.page.addInitScript(() => {
    Object.assign(window, { AudioContext: class { constructor() { throw new Error("no sound here"); } } });
  });
  await game.goTo("");
  await game.pressButton(/^START/);
  await game.until("the room, and somebody who speaks", ({ place, said }) => place === "room" && said.length > 0, 90);
}, { hands: ["mouse"], drawOneOf: 60 });

check("a browser without 3D is told so where the button was", async (game) => {
  await game.page.addInitScript(() => {
    const { getContext } = HTMLCanvasElement.prototype;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, kind: string, ...given: unknown[]) {
      return kind.startsWith("webgl") ? null : (getContext as (...given: unknown[]) => unknown).call(this, kind, ...given);
    } as typeof getContext;
  });
  await game.goTo("");
  await game.pressButton(/^START/);
  await game.step(3);
  // Why it doesn't work belongs into the console.
  game.findings.length = 0;
  expect({ says: await game.page.locator(".status").innerText(), buttons: await game.page.locator(".start:visible").count() }).toEqual({ says: "This browser can't show 3D. Try another browser.", buttons: 0 });
}, { hands: ["mouse"] });

check("without scripts, the page says what it needs, also under a card", async (game) => {
  const context = await game.page.context().browser()!.newContext({ javaScriptEnabled: false, viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  const seen: Record<string, boolean> = {};
  for (const address of ["", "tin.html"]) {
    await page.goto(new URL(address, game.page.url()).href);
    seen[address] = await page.locator("noscript").evaluate((element) => {
      const { left, top, width, height } = element.getBoundingClientRect();
      return element.contains(document.elementFromPoint(left + width / 2, top + height / 2));
    });
  }
  await context.close();
  expect(seen).toEqual({ "": true, "tin.html": true });
}, { hands: ["mouse"] });
