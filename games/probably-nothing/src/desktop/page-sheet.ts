import "./desktop.css";
import type { Page, Size } from "./pages.ts";
import { dotsPerPixel, paintPage } from "./picture.ts";

/** A page as one drawing with real buttons over it. A window that is too low for it scrolls. `inset` is for round corners. */
export function sheetOf(page: Page, { width, height }: Size, inset?: number): { sheet: HTMLElement; buttons: HTMLButtonElement[] } {
  const dots = dotsPerPixel();
  const drawing = Object.assign(document.createElement("canvas"), { width: Math.round(width * dots), height: Math.round(height * dots) });
  Object.assign(drawing.style, { width: `${width}px`, height: `${height}px` });
  const context = drawing.getContext("2d")!;
  context.scale(dots, dots);
  paintPage(context, { width, height }, page, dots, inset);
  const buttons = page.presses.map(({ name, isOn, press, x, y, width, height }) => {
    const button = Object.assign(document.createElement("button"), { type: "button", onclick: press });
    Object.assign(button.style, { left: `${x}px`, top: `${y}px`, width: `${width}px`, height: `${height}px` });
    button.setAttribute("aria-label", name);
    if (isOn !== undefined) button.setAttribute("aria-pressed", String(isOn));
    return button;
  });
  const sheet = Object.assign(document.createElement("section"), { className: "page" });
  sheet.append(drawing, ...page.words.filter(({ align }) => align === "center").map(({ text }) => Object.assign(document.createElement("p"), { className: "unseen", textContent: text })), ...buttons);
  sheet.setAttribute("role", "dialog");
  sheet.setAttribute("aria-modal", "true");
  sheet.setAttribute("aria-label", page.title);
  return { sheet, buttons };
}

/** A page before everything else, in the size of the window, for whoever has only a finger: on a television in the picture it would be too small for it. */
export class PageInFront {
  private readonly sizeIn: (window: Size) => Size;
  private readonly make: (size: Size) => Page;
  private readonly goBack: () => void;
  private readonly element = Object.assign(document.createElement("div"), { className: "desktop" });
  private readonly game = document.querySelector<HTMLElement>("#game")!;

  constructor(sizeIn: (window: Size) => Size, make: (size: Size) => Page, goBack: () => void) {
    this.sizeIn = sizeIn;
    this.make = make;
    this.goBack = goBack;
    this.game.inert = true;
    document.body.append(this.element);
    addEventListener("resize", this.draw);
    addEventListener("keydown", this.takeKey, { capture: true });
    this.draw();
  }
  /** Some that are used with a finger have a keyboard as well. The game behind this mustn't hear it. */
  private readonly takeKey = (event: KeyboardEvent): void => {
    event.stopImmediatePropagation();
    if (event.key === "Escape") this.goBack();
  };
  /** Again, after something has been chosen or the window has another shape. */
  readonly draw = (): void => {
    const before = this.element.querySelector(".page");
    const size = this.sizeIn({ width: innerWidth, height: innerHeight });
    const pressed = [...this.element.querySelectorAll("button")].indexOf(document.activeElement as HTMLButtonElement);
    const { sheet, buttons } = sheetOf(this.make(size), size);
    this.element.replaceChildren(sheet);
    sheet.scrollTop = before?.scrollTop ?? 0;
    (buttons[pressed] ?? buttons.at(-1)!).focus({ preventScroll: true });
  };
  remove(): void {
    removeEventListener("resize", this.draw);
    removeEventListener("keydown", this.takeKey, { capture: true });
    this.element.remove();
    this.game.inert = false;
    this.game.focus({ preventScroll: true });
  }
}
