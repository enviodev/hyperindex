import "./waiting-wagon.css";

/** The duck and the wagon of the cover. No `url(#...)` in it: a page with a base address looks for those somewhere else. */
const WAGON = `<svg viewBox="0 0 100 80" fill="none" stroke="#2b2320" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round">
<g class="duck"><path d="M31 41c-13 0-14-15-5-18l7 5c4 2 8 0 8-3a9 9 0 1 1 12 6c3 6-2 10-9 10z" fill="#f2c230"/><path d="M57 21l9 3-9 3z" fill="#e8792b"/><circle cx="50" cy="20" r="1.2" fill="#2b2320"/></g>
<path d="M78 42V32" /><circle cx="78" cy="25" r="7" fill="#ffe9a8" stroke="#e39a2d"/>
<path d="M8 41h84l-9 26H17z" fill="#c0392b"/><path d="M13 50h74" stroke="#f2c230"/></svg>`;
const TUNNEL = `<svg viewBox="0 0 70 80" fill="none" stroke-linecap="round"><path d="M3 80V38a32 32 0 0 1 64 0v42z" fill="#2f4f86"/><path d="M15 80V42a20 20 0 0 1 40 0v38z" fill="#0d1322"/><path d="M3 80V38a32 32 0 0 1 64 0v42M15 80V42a20 20 0 0 1 40 0v38" stroke="#e9c48a" stroke-width="3.5"/></svg>`;

/** Nobody knows how many files there will be, so each brings it on a little less. After this many it has two thirds of `BEFORE_ARRIVING` behind it. */
const FILES = 12;
/** The rest is for unpacking, which nothing reports. */
const BEFORE_ARRIVING = 0.8;

/**
 * Something to look at while the game loads: a toy wagon that moves on with every file that comes in.
 * Its parts move by CSS transforms, which go on while the page is busy unpacking.
 */
export class WaitingWagon {
  readonly element = document.createElement("div");
  private files = 0;
  private readonly arrivals: PerformanceObserver;

  constructor() {
    this.element.className = "waiting-wagon";
    this.element.setAttribute("aria-hidden", "true");
    this.element.innerHTML = `<div class="far">${TUNNEL}</div><div class="wagon">${WAGON}<i></i><i></i></div>`;
    this.element.addEventListener("pointerdown", () => this.hop());
    this.arrivals = new PerformanceObserver((list) => {
      this.files += list.getEntries().length;
      this.goTo(BEFORE_ARRIVING * (1 - Math.exp(-this.files / FILES)));
    });
  }
  depart(): void {
    this.arrivals.observe({ type: "resource" });
  }
  arrive(): void {
    this.arrivals.disconnect();
    this.goTo(1);
  }
  private goTo(share: number): void {
    this.element.style.setProperty("--gone", share.toFixed(3));
  }
  /** The duck, for somebody who can't leave a thing alone. */
  private hop(): void {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    this.element.querySelector(".wagon")!.animate([{ translate: "0 0" }, { translate: "0 -.35em", easing: "ease-in" }, { translate: "0 0" }], { duration: 420, easing: "ease-out" });
  }
}
