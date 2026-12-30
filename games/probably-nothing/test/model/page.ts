import { readFile } from "node:fs/promises";
import { Window } from "happy-dom";
import { recordsWords } from "./recording-canvas.ts";

const PUBLIC = new URL("../../public/", import.meta.url);
/** What the game takes from the page by its bare name. */
const FROM_PAGE = ["document", "localStorage", "location", "HTMLElement", "HTMLCanvasElement", "HTMLImageElement", "Image", "Event", "HTMLButtonElement", "HTMLInputElement", "HTMLTextAreaElement", "Node", "NodeFilter", "KeyboardEvent", "MutationObserver", "getComputedStyle", "history"] as const;

export interface PageSize {
  width: number;
  height: number;
  /** A finger, and no mouse. */
  isTouched: boolean;
  /** The system asks for less motion. */
  isStill?: boolean;
}
export interface Page {
  canvas: HTMLElement;
  /** Another screen from now on. */
  size: PageSize;
  /** Tells whoever has asked for the next picture that it has come. */
  pictureCame(milliseconds: number): void;
  /** Takes away whatever was laid over the game, as when the page is opened again. */
  clear(): void;
  /** How often the page has been asked to begin again. */
  readonly reloads: number;
}

/** Pictures that come at once. What is on them is not read. */
function picturesCome(kind: typeof HTMLImageElement): void {
  const addresses = new WeakMap<HTMLImageElement, string>();
  Object.defineProperties(kind.prototype, {
    src: {
      get: function (this: HTMLImageElement) {
        return addresses.get(this) ?? "";
      },
      set: function (this: HTMLImageElement, address: string) {
        addresses.set(this, address);
        queueMicrotask(() => this.dispatchEvent(new Event("load")));
      },
    },
    complete: { get: () => true },
    naturalWidth: { get: () => 1 },
    naturalHeight: { get: () => 1 },
    decode: { value: () => Promise.resolve() },
  });
}
/** For patterns and shapes on paper, which nobody looks at. */
class PlainMatrix {
  translate = () => this;
  scale = () => this;
  rotate = () => this;
}
class PlainPath {
  moveTo(): void {}
  lineTo(): void {}
  arc(): void {}
  ellipse(): void {}
  rect(): void {}
  roundRect(): void {}
  quadraticCurveTo(): void {}
  bezierCurveTo(): void {}
  closePath(): void {}
  addPath(): void {}
}

/** A knob of a sound that nobody hears. It stays where it is put. */
class QuietParameter {
  value: number;
  constructor(value: number) {
    this.value = value;
  }
  setValueAtTime = (value: number) => this.setTo(value);
  linearRampToValueAtTime = (value: number) => this.setTo(value);
  setTargetAtTime = (value: number) => this.setTo(value);
  cancelScheduledValues = () => this;
  private setTo(value: number): this {
    this.value = value;
    return this;
  }
}
/** Any part of a sound that nobody hears. What it is made with stays readable on it. */
class QuietNode {
  readonly gain = new QuietParameter(1);
  readonly frequency = new QuietParameter(350);
  readonly pan = new QuietParameter(0);
  constructor(_context: unknown, options: Record<string, unknown> = {}) {
    for (const [name, value] of Object.entries(options)) Object.assign(this, { [name]: typeof value === "number" ? new QuietParameter(value) : value });
  }
  connect<Node>(to: Node): Node {
    return to;
  }
  disconnect(): void {}
  start(): void {}
  stop(): void {}
}
/** What the game makes sounds with that it plays by itself. */
export const quietContext = (second: () => number) => ({
  state: "running",
  sampleRate: 100,
  get currentTime() {
    return second();
  },
  resume() {},
  suspend() {},
  createBuffer: (_channels: number, length: number) => {
    const samples = new Float32Array(length);
    return { length, getChannelData: () => samples, copyToChannel: (from: Float32Array) => samples.set(from) };
  },
});

/** Chance that comes out the same every time. */
export function seedChance(seed: number): void {
  let chance = seed;
  Math.random = () => {
    chance = (chance + 0x6d2b79f5) | 0;
    let mixed = Math.imul(chance ^ (chance >>> 15), 1 | chance);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

/** Puts a page round the game that has a size, buttons and its files, and shows nothing. Call it before any of the game is imported: some of it asks the page as it is read. */
export function openPage(size: PageSize): Page {
  const { width, height } = size;
  const page = new Window({ url: "http://game.test/?recorded", width, height });
  const document = page.document as unknown as Document;
  document.body.innerHTML = '<div id="game"></div><p id="caption"></p><div id="spoken"></div>';
  const canvas = document.querySelector<HTMLElement>("#game")!;
  const now = { size };
  Object.defineProperties(canvas, { clientWidth: { get: () => now.size.width }, clientHeight: { get: () => now.size.height } });
  Object.assign(canvas, { setPointerCapture() {}, getBoundingClientRect: () => ({ left: 0, top: 0, width: now.size.width, height: now.size.height }) });
  const createElement = document.createElement.bind(document);
  Object.assign(document, { createElement: (kind: string) => (kind === "canvas" ? recordsWords(createElement(kind) as HTMLCanvasElement) : createElement(kind)), fonts: { load: async () => [] } });
  const nativeFetch = globalThis.fetch;
  picturesCome((page as unknown as { HTMLImageElement: typeof HTMLImageElement }).HTMLImageElement);
  // A file that somebody is given goes to their disk. This page would go to the file.
  const { HTMLAnchorElement: Anchor } = page as unknown as { HTMLAnchorElement: typeof HTMLAnchorElement };
  const { click } = Anchor.prototype;
  Anchor.prototype.click = function (this: HTMLAnchorElement) {
    if (!this.hasAttribute("download")) click.call(this);
  };
  let reloads = 0;
  Object.defineProperty(page.location, "reload", { value: () => void reloads++ });
  let waiting = new Map<number, (now: number) => void>();
  let asked = 0;
  const pageEvents = page as unknown as EventTarget;
  const globals: Record<string, unknown> = {
    ...Object.fromEntries(FROM_PAGE.map((name) => [name, (page as unknown as Record<string, unknown>)[name]])),
    // Some of the game asks once and keeps the answer.
    matchMedia: (query: string) => ({
      get matches() {
        return (now.size.isTouched && query.includes("coarse")) || (now.size.isStill === true && query.includes("reduced-motion"));
      },
      addEventListener() {}, removeEventListener() {},
    }),
    addEventListener: pageEvents.addEventListener.bind(pageEvents),
    removeEventListener: pageEvents.removeEventListener.bind(pageEvents),
    dispatchEvent: pageEvents.dispatchEvent.bind(pageEvents),
    requestAnimationFrame: (tell: (now: number) => void) => (waiting.set(++asked, tell), asked),
    cancelAnimationFrame: (which: number) => void waiting.delete(which),
    AudioBufferSourceNode: QuietNode,
    BiquadFilterNode: QuietNode,
    GainNode: QuietNode,
    StereoPannerNode: QuietNode,
    DOMMatrix: PlainMatrix,
    Path2D: PlainPath,
    createImageBitmap: async () => ({ width: 1, height: 1, close() {} }),
    fetch: async (address: string | URL | Request, options?: RequestInit) => {
      const path = String(address instanceof Request ? address.url : address);
      if (!path.startsWith("./")) return nativeFetch(address, options);
      const file = await readFile(new URL(path.split("?")[0]!, PUBLIC)).catch(() => null);
      return file ? new Response(new Uint8Array(file)) : new Response(null, { status: 404 });
    },
  };
  for (const [name, value] of Object.entries(globals)) Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
  for (const [name, get] of Object.entries({ innerWidth: () => now.size.width, innerHeight: () => now.size.height, devicePixelRatio: () => (now.size.isTouched ? 3 : 1) })) Object.defineProperty(globalThis, name, { get, configurable: true });
  for (const name of ["window", "self", "parent"]) Object.defineProperty(globalThis, name, { value: globalThis, writable: true, configurable: true });
  return {
    canvas,
    get size() {
      return now.size;
    },
    set size(size) {
      now.size = size;
    },
    pictureCame(milliseconds) {
      const told = waiting;
      waiting = new Map();
      for (const tell of told.values()) tell(milliseconds);
    },
    clear() {
      waiting = new Map();
      for (const element of [...document.body.children]) ["game", "caption", "spoken"].includes(element.id) ? element.replaceChildren() : element.remove();
    },
    get reloads() {
      return reloads;
    },
  };
}
