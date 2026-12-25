import * as THREE from "three";
import { eventName } from "../../shared/chapters.ts";
import { PRESETS, researchSpec } from "../../shared/presets.ts";
import type { IndexerRun, Research } from "../data/backend.ts";
import { PageHeldUp } from "../desktop/page-held-up.ts";
import type { Page, Press } from "../desktop/pages.ts";
import { paintSheet } from "../desktop/picture.ts";
import { smoothstep } from "../engine/math.ts";
import { canvasTexture, FONTS } from "../engine/text.ts";
import type { Services } from "../services.ts";
import { PHONE_BOOK } from "../story/phone-book-words.ts";
import { litByHalls } from "../world/hall-light.ts";
import { board, Label, PAINT, put, Workbench } from "../world/workshop.ts";
import { isAddress, pastedAddress, type TypedAddress, typedAddress } from "./typed-address.ts";

const SHEET = { width: 0.34, height: 0.255 };
/** Dots of its page, and how much goes on it. */
const CANVAS = { width: 1200, height: 900 };
const WIDE = 640;
const LIFT_SECONDS = 0.45;
/** How far from the eyes it is read. */
export const PHONE_BOOK_DISTANCE = 0.62;
const EVENTS_SHOWN = 6;
const COLUMNS = 3;

/** Every machine on the notebook has a number, and anybody may ring one up. Pick one, say what is to be counted, and the train goes there. */
export class PhoneBook {
  readonly group = new THREE.Group();
  isOpen = false;
  /** 0 on its nail, 1 before the eyes. */
  lifted = 0;
  private readonly services: Pick<Services, "audio" | "backend" | "save">;
  private readonly ride: (found: Research, run: IndexerRun) => void;
  private readonly home = { position: new THREE.Vector3(), turn: new THREE.Quaternion() };
  private readonly sheet: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial>;
  private readonly page: PageHeldUp;
  private isDrawn = false;
  private address = "";
  private problem = "";
  private found: Research | null = null;
  private busy = false;

  static async load(services: Pick<Services, "audio" | "backend" | "save">, ride: (found: Research, run: IndexerRun) => void): Promise<PhoneBook> {
    const book = await new Workbench("phone-book")
      .add("card", put(board(0.19, 0.24, 0.01, 0.005), 0, 0, 0.055), PAINT.yellow)
      .add("card", put(board(0.19, 0.24, 0.01, 0.005), 0, 0, 0.005), PAINT.yellow)
      .add("card", put(board(0.02, 0.24, 0.06, 0.009), -0.088, 0, 0.03), PAINT.orange)
      .add("paper", put(board(0.17, 0.222, 0.042, 0.004), 0.002, 0, 0.03))
      .glue();
    return new PhoneBook(services, ride, book);
  }
  private constructor(services: Pick<Services, "audio" | "backend" | "save">, ride: (found: Research, run: IndexerRun) => void, book: THREE.Group) {
    this.services = services;
    this.ride = ride;
    const cover = new Label([{ text: PHONE_BOOK.cover, size: 40, font: FONTS.hand, weight: 400 }, { text: PHONE_BOOK.under, size: 22, font: FONTS.hand, weight: 400 }], 0.145, 0.1, { background: "#fbf0d4", ink: "#33271d", border: "#b98a52" });
    cover.mesh.position.set(0.006, 0.02, 0.0615);
    const canvas = document.createElement("canvas");
    Object.assign(canvas, CANVAS);
    const map = canvasTexture(canvas);
    const material = new THREE.MeshStandardMaterial({ map, roughness: 0.95, emissive: "#fff", emissiveMap: map, emissiveIntensity: 0 });
    litByHalls(material);
    this.sheet = new THREE.Mesh(new THREE.PlaneGeometry(SHEET.width, SHEET.height), material);
    this.sheet.visible = false;
    this.page = new PageHeldUp(canvas.getContext("2d")!, WIDE, () => (map.needsUpdate = true));
    this.group.add(book, cover.mesh);
  }
  /** The page belongs to the room and not to the book, so that it can grow out of it. */
  hangIn(scene: THREE.Scene, at: THREE.Vector3): void {
    this.group.position.copy(at);
    this.home.position.copy(at);
    this.home.turn.copy(this.group.quaternion);
    scene.add(this.group, this.sheet);
  }
  open(): void {
    this.isOpen = true;
    this.isDrawn = false;
    this.found = null;
    this.problem = "";
  }
  close(): void {
    this.isOpen = false;
  }
  /** One step back. Out of the first page, it is hung up again. */
  back(): void {
    this.problem = "";
    if (this.found) this.found = null;
    else this.close();
    this.isDrawn = false;
  }
  key(event: KeyboardEvent): void {
    if (this.page.key(event)) {
      if (event.key === "Enter") this.pressed();
      return;
    }
    const { key, ctrlKey, metaKey } = event;
    if (this.found) return;
    if ((ctrlKey || metaKey) && key.toLowerCase() === "v") return this.paste();
    if (key === "Enter") return void this.lookUp(1, this.address);
    if (key === "Backspace") this.address = this.address.slice(0, -1);
    else if (/^[0-9a-fA-FxX]$/.test(key) && !ctrlKey && !metaKey) this.take(typedAddress(this.address, key));
    else return;
    this.services.audio.key();
    this.isDrawn = false;
  }
  /** Where the finger is, along its ray. True over something that can be pressed. */
  point(ray: THREE.Raycaster): boolean {
    return this.page.point(ray.intersectObject(this.sheet)[0]?.uv ?? null);
  }
  /** False: they pressed beside it. */
  press(ray: THREE.Raycaster): boolean {
    if (!ray.intersectObject(this.sheet)[0]) return false;
    if (this.page.press()) this.pressed();
    return true;
  }
  private pressed(): void {
    this.services.audio.key();
    this.isDrawn = false;
  }

  private paste(): void {
    void navigator.clipboard?.readText().then((text) => this.take(pastedAddress(text)), () => (this.problem = PHONE_BOOK.cannotPaste)).finally(() => (this.isDrawn = false));
  }
  private take({ address, problem }: TypedAddress): void {
    this.address = address;
    this.problem = problem;
    if (problem) this.services.audio.denied();
  }
  private async lookUp(chainId: number, address: string): Promise<void> {
    if (!isAddress(address)) return this.fail(PHONE_BOOK.notAnAddress);
    await this.whileBusy(async () => {
      this.found = await this.services.backend.research(chainId, address);
    });
  }
  private async ask(found: Research, event: number): Promise<void> {
    await this.whileBusy(async () => {
      const { backend, save } = this.services;
      const run = await backend.deploy(researchSpec(found, event));
      save.data.indexers++;
      save.write();
      this.ride(found, run);
    });
  }
  private async whileBusy(work: () => Promise<void>): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.problem = "";
    this.isDrawn = false;
    try {
      await work();
      this.services.audio.confirm();
    } catch (error) {
      this.fail((error as Error).message);
    } finally {
      this.busy = false;
      this.isDrawn = false;
    }
  }
  private fail(problem: string): void {
    this.problem = problem;
    this.isDrawn = false;
    this.services.audio.denied();
  }

  /** What is on it now. */
  get content(): Page {
    const { width, height } = this.page.size;
    const { found } = this;
    const middle = { x: width / 2, align: "center" as const };
    const button = (text: string, x: number, y: number, wide: number, press: () => void, high = 44): Press => ({ name: text, text, look: "button", x, y, width: wide, height: high, press });
    const third = (width - 40) / COLUMNS;
    const words = found
      ? [{ ...middle, text: PHONE_BOOK.whatToCount(found.name), y: 96, size: 28 }]
      : [{ ...middle, text: PHONE_BOOK.pick, y: 88, size: 26 }, { ...middle, text: PHONE_BOOK.orType, y: 284, size: 21 }];
    const presses: Press[] = found
      ? found.events.slice(0, EVENTS_SHOWN).map(({ signature }, i) => button(eventName(signature), 24 + (i % 2) * ((width - 40) / 2), 120 + Math.floor(i / 2) * 62, (width - 56) / 2, () => void this.ask(found, i), 54))
      : [
          ...PRESETS.map(({ label, chainId, address }, i) => button(label, 20 + (i % COLUMNS) * third + 4, 104 + Math.floor(i / COLUMNS) * 52, third - 8, () => void this.lookUp(chainId, address))),
          { ...button(`${this.address || "0x"}_`, 24, 296, width - 48, () => {}, 38), look: "choice" as const },
          ...(navigator.clipboard ? [button(PHONE_BOOK.paste, 24, 342, 140, () => this.paste())] : []),
          button(PHONE_BOOK.lookUp, width - 224, 342, 200, () => void this.lookUp(1, this.address)),
        ];
    return {
      title: PHONE_BOOK.cover,
      words: [...words, ...(this.problem || this.busy ? [{ ...middle, text: this.busy ? PHONE_BOOK.looking : this.problem, y: height - 62, size: 20 }] : [])],
      presses: [...presses, button(found ? PHONE_BOOK.back : PHONE_BOOK.close, width / 2 - 110, height - 50, 220, () => this.back(), 42)],
    };
  }

  update(dt: number, camera: THREE.PerspectiveCamera): void {
    if (this.isOpen && !this.isDrawn) {
      this.isDrawn = true;
      const { content, page } = this;
      page.draw(content.presses, (context, dots) => paintSheet(context, page.size, content, dots, PHONE_BOOK.cover));
    }
    if (this.lifted === 0 && !this.isOpen) return;
    this.lifted = Math.min(1, Math.max(0, this.lifted + (this.isOpen ? dt : -dt) / LIFT_SECONDS));
    const t = smoothstep(0, 1, this.lifted);
    const half = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * PHONE_BOOK_DISTANCE;
    const scale = Math.min((half * 1.78) / SHEET.height, (half * camera.aspect * 1.9) / SHEET.width);
    const held = new THREE.Vector3(0, 0, -PHONE_BOOK_DISTANCE).applyQuaternion(camera.quaternion).add(camera.position);
    const { sheet, group, home } = this;
    sheet.visible = this.lifted > 0;
    group.visible = this.lifted < 1;
    sheet.position.lerpVectors(home.position, held, t);
    sheet.quaternion.slerpQuaternions(home.turn, camera.quaternion, t);
    sheet.scale.setScalar(0.5 + (scale - 0.5) * t);
    group.position.copy(sheet.position).add(new THREE.Vector3(0, 0, -0.07).applyQuaternion(sheet.quaternion));
    group.quaternion.copy(sheet.quaternion);
    if (this.lifted === 0) group.position.copy(home.position);
    // Whoever reads it sees all of it, wherever the sun falls in the room.
    sheet.material.color.setScalar(0.62 - 0.54 * t);
    sheet.material.emissiveIntensity = 0.62 * t;
  }
  dispose(): void {
    this.sheet.geometry.dispose();
    this.sheet.material.map!.dispose();
    this.sheet.material.dispose();
  }
}
