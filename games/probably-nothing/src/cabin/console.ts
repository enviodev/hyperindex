import * as THREE from "three";
import { PageHeldUp } from "../desktop/page-held-up.ts";
import { layoutOf, makerSpot } from "../desktop/layout.ts";
import { askingPage, gridPage, type Page, settingsPage, settingsSize, type Size, type Way } from "../desktop/pages.ts";
import { PageInFront } from "../desktop/page-sheet.ts";
import { type OnShow, paintOnGlass, paintPage } from "../desktop/picture.ts";
import { applySettings, type Services } from "../services.ts";
import type { Settings } from "../settings.ts";
import { DESKTOP, FORGET, SETTINGS, START_AGAIN } from "../story/desktop-words.ts";
import { DAY_PAGE, loadCalendar } from "../together/any-day.ts";
import { DayPicker } from "../together/any-day-picker.ts";
import { clearScreen, PHOSPHOR, PHOSPHOR_DIM, wrap, write, type Screen } from "../world/screen.ts";

/** How much goes on the glass. */
const WIDE = 640;
/** What isn't Envio OS is written in dots of the glass itself. */
const WIDTH = 1024;
const HEIGHT = 768;
const LEFT = 62;
const RIGHT = WIDTH - 62;
const BRIGHT = "#ffe0ae";
/** What the round corners of the glass take from the ends of a line at its top. */
const ROUND_CORNER = 46;
const BLINKS = 0.55;
const FIRST: Omit<OnShow, "isSilent"> = { entrance: null, about: DESKTOP.back, promise: DESKTOP.promise, day: { number: "", rest: "" }, isBack: true };

/** `phrase` and `wall` are somebody's trick, and look like it. All the others are Envio OS. */
type PageName = "menu" | "settings" | "startAgain" | "forget" | "day" | "phrase" | "wall";
/** What the console can bring about. */
export interface ConsoleEvents {
  leave(): void;
  /** Only while a train waits. */
  goHome?(): void;
  /** All the rides from the beginning. */
  startAgain?(): void;
  /** False if that day couldn't be fetched. */
  rideDay?(day: string): Promise<boolean>;
  typePhrase?(): void;
}

/** What is on the televisions: the first screen, and the settings. */
export class Console {
  private shown: PageName = "menu";
  /** Where one step back leads. Null is away from here. */
  private before: PageName | null = null;
  /** The same for the settings, while they ask whether to forget everything. */
  private beforeSettings: PageName | null = null;
  /** Somebody else's picture is on the glass, until there is something to show here. */
  private isLent = false;
  private readonly services: Services;
  private readonly screen: Screen;
  private readonly events: ConsoleEvents;
  private readonly glass: PageHeldUp;
  private isDrawn = false;
  private inFront: PageInFront | null = null;
  /** The calendar, once it is known where the tape ends. */
  private picker: DayPicker | null = null;
  private problem = "";
  private busy = false;
  private time = 0;

  constructor(services: Services, screen: Screen, events: ConsoleEvents) {
    this.services = services;
    this.screen = screen;
    this.events = events;
    this.glass = new PageHeldUp(screen.context, WIDE, () => screen.commit());
  }

  get page(): PageName {
    return this.shown;
  }
  /** Shows a picture in place of a page, until the next page is opened. */
  lend(picture: HTMLCanvasElement): void {
    this.isLent = true;
    const { context, canvas } = this.screen;
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.drawImage(picture, 0, 0, canvas.width, canvas.height);
    this.screen.commit();
  }
  open(page: PageName, before: PageName | null = null): void {
    this.shown = page;
    this.before = before;
    this.inFront?.remove();
    this.inFront = this.services.input.usesTouch && (page === "settings" || page === "forget" || page === "startAgain") ? new PageInFront(page === "settings" ? settingsSize : (whole) => whole, (size) => this.pageIn(page, size), () => this.back()) : null;
    this.isLent = this.isDrawn = false;
    this.problem = "";
    if (page === "day") void this.openCalendar();
  }
  /** One step back, and out from the first page. */
  back(): void {
    if (this.shown === "day" && this.picker?.back()) this.isDrawn = false;
    else if (this.shown === "forget") this.open("settings", this.beforeSettings);
    else if (this.before) this.open(this.before);
    else this.leave(() => this.events.leave());
  }
  private leave(go: () => void): void {
    this.inFront?.remove();
    this.inFront = null;
    go();
  }

  /** Where the pointer is on the glass, 0 to 1 with y up, or null when it is off it. */
  point(uv: THREE.Vector2 | null): boolean {
    return !this.isLent && this.glass.point(uv);
  }
  press(): void {
    if (!this.isLent && this.glass.press()) this.pressed();
  }
  private pressed(): void {
    this.services.audio.key();
    this.isDrawn = false;
  }
  key(event: KeyboardEvent): void {
    if (this.isLent) return;
    if (this.glass.key(event) || (event.key === "Enter" && this.glass.press())) {
      if (event.key === "Enter") this.pressed();
      return;
    }
    if (this.shown !== "day" || !this.picker?.key(event.key)) return;
    this.services.audio.key();
    this.isDrawn = false;
  }

  update(dt: number): void {
    const wasLit = this.isBlinkOn;
    this.time += dt;
    if (this.shown === "phrase" && this.isBlinkOn !== wasLit) this.isDrawn = false;
    if (this.isDrawn || this.isLent) return;
    this.isDrawn = true;
    this.draw();
  }
  private get isBlinkOn(): boolean {
    return this.time % (BLINKS * 2) < BLINKS;
  }

  private draw(): void {
    const { shown, glass } = this;
    if (shown === "phrase") return this.drawPhrase();
    if (shown === "wall") return this.drawWall();
    if (shown === "menu") return this.drawMenu();
    const page = shown === "day" ? this.day : this.pageIn(shown, glass.size);
    glass.draw(page.presses, (context, dots) => paintPage(context, glass.size, page, dots, ROUND_CORNER));
  }
  private pageIn(shown: "settings" | "startAgain" | "forget", size: Size): Page {
    if (shown === "settings") return this.settingsIn(size);
    if (shown === "forget") return askingPage(size, FORGET, () => this.forgetEverything(), () => this.back());
    return askingPage(size, START_AGAIN, () => this.leave(() => this.events.startAgain?.()), () => this.back());
  }
  private drawMenu(): void {
    const { glass, events, services: { save: { data: { isSilent } } } } = this;
    const layout = layoutOf(glass.size.width, glass.size.height, { isBack: true, corner: ROUND_CORNER });
    const canStartAgain = events.startAgain !== undefined && this.services.save.started;
    const shown = canStartAgain ? layout : { ...layout, again: null };
    glass.draw(
      [
        { ...layout.start, name: DESKTOP.goOn, press: () => events.leave() },
        { ...layout.sound, name: isSilent ? DESKTOP.soundIsOff : DESKTOP.soundIsOn, press: () => this.choose({ isSilent: !isSilent }) },
        { ...layout.settings, name: DESKTOP.settings, press: () => this.open("settings", "menu") },
        { ...makerSpot(layout), name: DESKTOP.maker, press: () => void window.open("https://envio.dev", "_blank", "noopener") },
        ...(shown.again ? [{ ...shown.again, name: DESKTOP.fromTheStart, press: () => this.open("startAgain", "menu") }] : []),
      ],
      (context, dots) => paintOnGlass(context, shown, { ...FIRST, isSilent }, dots),
    );
  }
  private choose(change: Partial<Settings>): void {
    const { save } = this.services;
    Object.assign(save.data, change);
    save.write();
    applySettings(this.services, change);
  }
  private forgetEverything(): void {
    this.services.save.forgetEverything();
    location.reload();
  }
  private settingsIn(size: Size): Page {
    const { save } = this.services;
    const { goHome } = this.events;
    const goOn: Way = { text: goHome ? SETTINGS.goOn : SETTINGS.back, press: () => this.back() };
    return settingsPage(size, save.data, (change) => {
      this.choose(change);
      this.inFront?.draw();
    }, goHome ? [goOn, { text: SETTINGS.toTheRoom, press: () => this.leave(goHome) }] : [goOn], () => {
      this.beforeSettings = this.before;
      this.open("forget");
    }, goHome ? SETTINGS.pause : DESKTOP.settings);
  }

  // ---- Another day, for whoever comes home from one ----

  private async openCalendar(): Promise<void> {
    this.picker = null;
    try {
      const { to } = await loadCalendar();
      this.picker = new DayPicker({ last: to, hasKeys: !this.services.input.usesTouch, onChosen: (day) => void this.goToDay(day) });
    } catch {
      this.problem = DAY_PAGE.stuck;
    }
    this.isDrawn = false;
  }
  private async goToDay(day: string): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    const isThere = await this.events.rideDay?.(day);
    this.busy = false;
    if (isThere === false) this.problem = DAY_PAGE.stuck;
    this.isDrawn = false;
  }
  private get day(): Page {
    const { picker } = this;
    return gridPage(this.glass.size, {
      title: picker?.soFar || DAY_PAGE.title, asks: picker?.question ?? "", problem: picker?.problem || this.problem, cells: picker?.cells ?? [], columns: picker?.columns ?? 1,
    }, [{ text: SETTINGS.back, press: () => this.back() }]);
  }

  // ---- The window that asks you first ----

  private title(context: CanvasRenderingContext2D, text: string, aside = ""): void {
    context.textAlign = "right";
    write(context, aside, RIGHT, 80, 24, PHOSPHOR_DIM);
    context.textAlign = "left";
    write(context, text, LEFT, 80, 38, PHOSPHOR, 600);
    context.fillStyle = PHOSPHOR_DIM;
    context.fillRect(LEFT, 96, RIGHT - LEFT, 2);
  }
  /** Returns where the next thing may begin. */
  private text(context: CanvasRenderingContext2D, text: string, y: number, size: number, color: string): number {
    context.font = `500 ${size}px "IBM Plex Mono", monospace`;
    const lines = wrap(context, text, RIGHT - LEFT);
    for (const [i, line] of lines.entries()) write(context, line, LEFT, y + size * (0.8 + i * 1.32), size, color);
    return y + size * (lines.length * 1.32 + 0.35);
  }
  private drawPhrase(): void {
    const type = { x: LEFT, y: 580, width: RIGHT - LEFT, height: 62 };
    const leave = { x: LEFT, y: HEIGHT - 104, width: 330, height: 62 };
    const onGlass = ({ x, y, width, height }: typeof type) => ({ x: (x * WIDE) / WIDTH, y: (y * WIDE) / WIDTH, width: (width * WIDE) / WIDTH, height: (height * WIDE) / WIDTH });
    this.glass.draw([{ ...onGlass(type), name: "Type them in", press: () => this.events.typePhrase?.() }, { ...onGlass(leave), name: SETTINGS.back, press: () => this.back() }], (context) => {
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.fillStyle = "#0c0906";
      context.fillRect(0, 0, WIDTH, HEIGHT);
      this.title(context, "THE HELPLINE", "TRUST US");
      const top = this.text(context, "Please type your twelve secret words, so that we can keep them safe.", 138, 28, BRIGHT);
      context.strokeStyle = PHOSPHOR_DIM;
      context.lineWidth = 2;
      for (let i = 0; i < 12; i++) {
        const [x, y] = [LEFT + (i % 3) * 304, top + Math.floor(i / 3) * 74];
        context.strokeRect(x, y, 290, 58);
        write(context, `${i + 1}`, x + 12, y + 38, 22, PHOSPHOR_DIM);
        if (i === 0 && this.isBlinkOn) write(context, "_", x + 48, y + 38, 28);
      }
      for (const [{ x, y, width, height }, label, color] of [[type, "TYPE THEM IN", PHOSPHOR], [leave, "BACK", PHOSPHOR_DIM]] as const) {
        context.strokeRect(x, y, width, height);
        write(context, label, x + 18, y + 41, 28, color, 600);
      }
    });
  }
  /** What is left on the glass after typing. */
  private drawWall(): void {
    this.glass.draw([], () => {});
    const context = clearScreen(this.screen);
    this.title(context, "THANK YOU");
    this.text(context, "Balance: 0", this.text(context, "Your twelve words are ours now.", 138, 40, BRIGHT) + 30, 60, PHOSPHOR);
    this.screen.commit();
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
