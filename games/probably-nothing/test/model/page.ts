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
export function openPage({ width, height, isTouched }: PageSize): { canvas: HTMLElement } {
  const page = new Window({ url: "http://game.test/?recorded", width, height });
  const document = page.document as unknown as Document;
  document.body.innerHTML = '<div id="game"></div><p id="caption"></p><div id="spoken"></div>';
  const canvas = document.querySelector<HTMLElement>("#game")!;
  Object.defineProperties(canvas, { clientWidth: { value: width }, clientHeight: { value: height } });
  Object.assign(canvas, { setPointerCapture() {}, getBoundingClientRect: () => ({ left: 0, top: 0, width, height }) });
  const createElement = document.createElement.bind(document);
  Object.assign(document, { createElement: (kind: string) => (kind === "canvas" ? recordsWords(createElement(kind) as HTMLCanvasElement) : createElement(kind)), fonts: { load: async () => [] } });
  const nativeFetch = globalThis.fetch;
  picturesCome((page as unknown as { HTMLImageElement: typeof HTMLImageElement }).HTMLImageElement);
  const pageEvents = page as unknown as EventTarget;
  const globals: Record<string, unknown> = {
    ...Object.fromEntries(FROM_PAGE.map((name) => [name, (page as unknown as Record<string, unknown>)[name]])),
    innerWidth: width,
    innerHeight: height,
    devicePixelRatio: isTouched ? 3 : 1,
    matchMedia: (query: string) => ({ matches: isTouched && query.includes("coarse"), addEventListener() {}, removeEventListener() {} }),
    addEventListener: pageEvents.addEventListener.bind(pageEvents),
    removeEventListener: pageEvents.removeEventListener.bind(pageEvents),
    dispatchEvent: pageEvents.dispatchEvent.bind(pageEvents),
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
  for (const name of ["window", "self", "parent"]) Object.defineProperty(globalThis, name, { value: globalThis, writable: true, configurable: true });
  return { canvas };
}
