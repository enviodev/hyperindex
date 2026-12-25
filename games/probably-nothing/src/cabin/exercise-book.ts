import * as THREE from "three";
import { approach, smoothstep } from "../engine/math.ts";
import { canvasTexture, FONTS } from "../engine/text.ts";
import { ODD_LINES, ODD_TITLE, ODD_WHERE } from "../story/odd-lines.ts";
import { PAGES, type PageId } from "../story/pages.ts";
import { type RideId, RIDES } from "../together/lamp-list.ts";
import { litByHalls } from "../world/hall-light.ts";
import { board, PAINT, put, Workbench } from "../world/workshop.ts";
import { drawPicture } from "./crayon.ts";
import { drawOdd } from "./odd-drawings.ts";

/** Both pages of an open book, in dots and in metres. */
const SHEET = { width: 1360, height: 980 };
const HALF_PAGE = SHEET.width / 2;
const SIZE = { width: 0.38, depth: 0.274 };
const HALF = SIZE.width / 2;
const TURN_SECONDS = 0.8;
const LIFT_SECONDS = 0.45;
/** How far from the eyes it is read. */
export const BOOK_DISTANCE = 0.62;
const ODD_PLACE = { top: 716, left: 64, side: 224 };
/** On the foot of a page: the way back onto that ride. */
const TICKET = { left: HALF_PAGE + 72, top: 862, width: 330, height: 88, says: "Ride it again" };
const LEDGER = ["Ada gave Sam 3", "Sam gave Bo 1", "Bo gave Ada 2", "everybody has a copy"];

interface Smear { x: number; y: number; at: number }
const INK_SECONDS = 2.6;

const blank = (): CanvasRenderingContext2D => {
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = [SHEET.width, SHEET.height];
  return canvas.getContext("2d")!;
};

function wrapped(context: CanvasRenderingContext2D, text: string, width: number): string[] {
  const lines = [""];
  for (const word of text.split(" ")) {
    const longer = `${lines.at(-1)} ${word}`.trim();
    if (lines.at(-1) && context.measureText(longer).width > width) lines.push(word);
    else lines[lines.length - 1] = longer;
  }
  return lines;
}

/** The right-hand side, in somebody's best writing. */
function writePage(context: CanvasRenderingContext2D, id: PageId): void {
  const page = PAGES[id]!;
  const parts: { text: string; size: number; color: string; gap: number; under?: string }[] = [
    { text: page.title, size: 62, color: "#24407a", gap: 0, under: "#e5a59d" },
    { text: page.so, size: 53, color: "#33271d", gap: 34 },
    { text: "The grown-up word:", size: 36, color: "#8b7c69", gap: 40 },
    { text: page.word, size: 82, color: "#c23f2d", gap: 2 },
    { text: page.wordMeans, size: 40, color: "#33271d", gap: 10 },
    { text: `True: ${page.fact}`, size: 37, color: "#2f6b45", gap: 34 },
    { text: `Box ${page.box.toLocaleString("en-GB")}. You can check.`, size: 32, color: "#8b7c69", gap: 16 },
  ];
  /** Smaller, if it won't all go on. */
  const lay = (scale: number, isDrawn: boolean): number => {
    let y = 54;
    for (const { text, size, color, gap, under } of parts) {
      context.font = `400 ${size * scale}px ${FONTS.hand}`;
      context.fillStyle = color;
      y += gap * scale;
      for (const line of wrapped(context, text, HALF_PAGE - 130)) {
        y += size * scale * 1.06;
        if (isDrawn) context.fillText(line, HALF_PAGE + 72, y);
      }
      if (under && isDrawn) {
        context.fillStyle = under;
        context.fillRect(HALF_PAGE + 72, y + 14, HALF_PAGE - 180, 5);
      }
    }
    return y;
  };
  let scale = 1;
  while (scale > 0.6 && lay(scale, false) > TICKET.top - 14) scale -= 0.03;
  lay(scale, true);
}

function drawTicket(context: CanvasRenderingContext2D): void {
  const { left, top, width, height, says } = TICKET;
  context.fillStyle = "#c93c2c";
  context.beginPath();
  context.roundRect(left, top, width, height, 16);
  context.fill();
  context.strokeStyle = "#f3e2bf";
  context.lineWidth = 4;
  context.setLineDash([12, 9]);
  context.beginPath();
  context.roundRect(left + 9, top + 9, width - 18, height - 18, 10);
  context.stroke();
  context.setLineDash([]);
  context.fillStyle = "#fff3dc";
  context.font = `400 46px ${FONTS.hand}`;
  context.textAlign = "center";
  context.fillText(says, left + width / 2, top + height / 2 + 15);
  context.textAlign = "left";
}

/** At the foot of the picture: what didn't match on that ride, or the place that is kept for it. */
function writeOdd(context: CanvasRenderingContext2D, ride: RideId, isFound: boolean): void {
  const { top, left, side } = ODD_PLACE;
  drawOdd(context, ride, isFound, { x: HALF_PAGE - side - 56, y: top, side });
  context.fillStyle = "#c23f2d";
  context.font = `400 34px ${FONTS.hand}`;
  context.fillText(ODD_TITLE, left, top + 46);
  context.fillStyle = isFound ? "#8b7c69" : "#24407a";
  context.font = `400 42px ${FONTS.hand}`;
  const { riddle, where } = ODD_LINES[ride];
  for (const [i, line] of wrapped(context, `${riddle} ${ODD_WHERE[where]}`, HALF_PAGE - side - 56 - left - 44).entries()) context.fillText(line, left, top + 94 + i * 42);
}

/** An exercise book, and a rubber. Whatever is rubbed out comes back, and each ride leaves a page in it. */
export class ExerciseBook {
  readonly group = new THREE.Group();
  readonly rubber: THREE.Group;
  /** Which rides have a page, in the order they were ridden. The first two sides are somebody's sums. */
  private pages: readonly PageId[] = [];
  /** Rides on which the odd one out was found. */
  private oddOnes: readonly string[] = [];
  private spread = 0;
  /** On a tall screen one side is read at a time. */
  private side: 0 | 1 = 0;
  private slide = 0;
  /** How much larger it is in the hand. Null until it has been there. */
  private scale: number | null = null;
  isOpen = false;
  /** 0 on the desk, 1 before the eyes. */
  lifted = 0;
  private readonly ink = blank();
  private readonly shown = blank();
  private readonly front = blank();
  private readonly back = blank();
  private readonly textures: { shown: THREE.CanvasTexture; front: THREE.CanvasTexture; back: THREE.CanvasTexture };
  private readonly papers: THREE.MeshStandardMaterial[] = [];
  private readonly page: THREE.Mesh;
  private readonly leaves: THREE.Mesh[];
  private turning: { to: number; way: 1 | -1; done: number } | null = null;
  private readonly home = { position: new THREE.Vector3(), turn: new THREE.Quaternion() };
  private smears: Smear[] = [];
  /** What has been rubbed out for good, on the side that it was on. */
  private out: { spread: number; smears: Smear[] } | null = null;
  private last = new THREE.Vector2();
  private time = 0;
  /** How often rubbing it out has been tried. */
  rubs = 0;
  onTurn: ((page: PageId | null) => void) | null = null;
  /** Each page has a ticket for its ride, while anybody may go. */
  private hasTickets = false;

  static async load(): Promise<ExerciseBook> {
    return new ExerciseBook(
      await new Workbench("notebook").add("card", put(board(SIZE.width + 0.02, 0.01, SIZE.depth + 0.018, 0.004), 0, 0.005, 0), PAINT.blue).add("paper", put(board(SIZE.width, 0.012, SIZE.depth, 0.003), 0, 0.015, 0)).glue(),
      await new Workbench("rubber").add("felt", put(board(0.075, 0.034, 0.042, 0.01), 0, 0.017, 0), PAINT.pink).add("card", put(board(0.04, 0.036, 0.044, 0.003), 0.014, 0.0175, 0), PAINT.blue).glue(),
    );
  }
  private constructor(cover: THREE.Group, rubber: THREE.Group) {
    this.rubber = rubber;
    this.textures = { shown: canvasTexture(this.shown.canvas), front: canvasTexture(this.front.canvas), back: canvasTexture(this.back.canvas) };
    const paper = (map: THREE.Texture) => {
      const material = new THREE.MeshStandardMaterial({ map, roughness: 0.95, emissive: "#fff", emissiveMap: map, emissiveIntensity: 0 });
      litByHalls(material);
      this.papers.push(material);
      return material;
    };
    // Paper that has been opened a lot stands up a little on both sides of the fold.
    const sheet = new THREE.PlaneGeometry(SIZE.width, SIZE.depth, 24, 1).rotateX(-Math.PI / 2);
    const at = sheet.getAttribute("position");
    for (let i = 0; i < at.count; i++) at.setY(i, 0.0055 * Math.sin(Math.min(1, Math.abs(at.getX(i)) / HALF) * Math.PI) ** 0.7);
    sheet.computeVertexNormals();
    this.page = new THREE.Mesh(sheet, paper(this.textures.shown));
    this.page.position.y = 0.022;
    this.page.receiveShadow = true;
    this.leaves = [1, -1].map((face) => {
      const geometry = new THREE.PlaneGeometry(1, 1, 14, 1);
      const uv = geometry.getAttribute("uv");
      for (let i = 0; i < uv.count; i++) uv.setX(i, 0.5 + (face * uv.getX(i)) / 2);
      const material = paper(face > 0 ? this.textures.front : this.textures.back);
      material.side = face > 0 ? THREE.FrontSide : THREE.BackSide;
      const leaf = new THREE.Mesh(geometry, material);
      leaf.position.y = 0.024;
      leaf.visible = false;
      leaf.castShadow = true;
      leaf.frustumCulled = false;
      return leaf;
    });
    this.group.add(cover, this.page, ...this.leaves);
    this.settle();
  }
  /** Where it lies when nobody is reading it. */
  rest(): void {
    this.home.position.copy(this.group.position);
    this.home.turn.copy(this.group.quaternion);
  }
  has(pages: readonly PageId[], oddOnes: readonly string[], spread: number, hasTickets: boolean): void {
    this.hasTickets = hasTickets;
    this.pages = pages;
    this.oddOnes = oddOnes;
    this.spread = spread;
    this.settle();
  }
  get count(): number {
    return this.pages.length;
  }
  private get current(): PageId | null {
    return this.pages[this.spread - 1] ?? null;
  }

  /** The ride whose ticket the finger is on. */
  ticketUnder(ray: THREE.Raycaster): PageId | null {
    const uv = this.hasTickets && this.isOpen && !this.turning ? ray.intersectObject(this.page)[0]?.uv : undefined;
    if (!uv) return null;
    const [x, y] = [uv.x * SHEET.width - TICKET.left, (1 - uv.y) * SHEET.height - TICKET.top];
    return x > -10 && x < TICKET.width + 10 && y > -10 && y < TICKET.height + 10 ? this.current : null;
  }
  open(): void {
    this.isOpen = true;
    this.side = 0;
  }
  close(): void {
    this.isOpen = false;
  }
  /** Turns over. Past either end, it is put down. */
  turn(way: 1 | -1, isNarrow = false): void {
    if (this.turning) return;
    if (isNarrow && this.spread > 0 && (way > 0 ? this.side === 0 : this.side === 1)) {
      this.side = way > 0 ? 1 : 0;
      return;
    }
    const to = this.spread + way;
    if (to < 0 || to > this.pages.length) return this.close();
    this.side = way > 0 ? 0 : 1;
    const [earlier, later] = way > 0 ? [this.spread, to] : [to, this.spread];
    this.compose(this.front, earlier);
    this.compose(this.back, later);
    this.textures.front.needsUpdate = this.textures.back.needsUpdate = true;
    // What lies under the leaf: the left of the earlier pair, and the right of the later one.
    this.compose(this.shown, earlier);
    this.shown.drawImage(this.back.canvas, HALF_PAGE, 0, HALF_PAGE, SHEET.height, HALF_PAGE, 0, HALF_PAGE, SHEET.height);
    this.textures.shown.needsUpdate = true;
    this.turning = { to, way, done: 0 };
    this.curl(way > 0 ? 0 : 1);
    for (const leaf of this.leaves) leaf.visible = true;
  }
  /** `lying` goes from 0, on the right, to 1, on the left. */
  private curl(lying: number): void {
    const bend = Math.sin(lying * Math.PI) * 1.1;
    const points = Array.from({ length: 15 }, () => new THREE.Vector2());
    for (let i = 1; i < 15; i++) {
      const angle = lying * Math.PI + bend * (0.5 - i / 14);
      points[i]!.set(points[i - 1]!.x + (Math.cos(angle) * HALF) / 14, Math.max(0, points[i - 1]!.y + (Math.sin(angle) * HALF) / 14));
    }
    for (const leaf of this.leaves) {
      const at = leaf.geometry.getAttribute("position");
      for (let i = 0; i < at.count; i++) {
        const { x, y } = points[i % 15]!;
        at.setXYZ(i, x, y, (i < 15 ? -0.5 : 0.5) * SIZE.depth);
      }
      at.needsUpdate = true;
      leaf.geometry.computeVertexNormals();
    }
  }
  private settle(): void {
    for (const leaf of this.leaves) leaf.visible = false;
    this.smears = [];
    this.write(this.ink, this.spread);
    this.draw();
  }

  /** Call it every frame that the rubber is in somebody's hand. */
  rub(): void {
    const at = this.page.worldToLocal(this.rubber.getWorldPosition(new THREE.Vector3()));
    const [x, y] = [(at.x / SIZE.width + 0.5) * SHEET.width, (at.z / SIZE.depth + 0.5) * SHEET.height];
    if (at.y > 0.14 || x < -60 || x > SHEET.width + 60 || y < -60 || y > SHEET.height + 60 || this.last.distanceTo(new THREE.Vector2(x, y)) < 28) return;
    this.last.set(x, y);
    this.smears.push({ x, y, at: this.time });
    this.rubs++;
    this.rubber.scale.x = Math.max(0.45, this.rubber.scale.x * 0.997);
  }

  /** Whatever is rubbed out by now stays out. That was never meant to happen twice. */
  keepOut(): void {
    this.out = { spread: this.spread, smears: this.smears };
    this.smears = [];
    this.draw();
  }

  update(dt: number, camera: THREE.PerspectiveCamera): void {
    this.time += dt;
    if (this.turning) {
      this.turning.done += dt / TURN_SECONDS;
      const { to, way, done } = this.turning;
      const eased = smoothstep(0, 1, done);
      this.curl(way > 0 ? eased : 1 - eased);
      if (done >= 1) {
        this.spread = to;
        this.turning = null;
        this.settle();
        this.onTurn?.(this.current);
      }
    } else if (this.smears.length > 0) {
      this.smears = this.smears.filter(({ at }) => this.time - at < INK_SECONDS);
      this.draw();
    }
    const goal = this.isOpen ? 1 : 0;
    if (this.lifted === 0 && goal === 0) return;
    this.lifted = Math.min(1, Math.max(0, this.lifted + (goal ? dt : -dt) / LIFT_SECONDS));
    const t = smoothstep(0, 1, this.lifted);
    const half = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * BOOK_DISTANCE;
    // On an upright phone it is held one page at a time, except where the writing goes across both.
    const isOnePage = isTall(camera) && (this.turning?.to ?? this.spread) > 0;
    const wanted = Math.min((half * 1.72) / SIZE.depth, (half * camera.aspect * (isOnePage ? 3.8 : 1.86)) / SIZE.width);
    this.scale = this.scale === null || this.lifted === 0 ? wanted : approach(this.scale, wanted, 9, dt);
    const { scale } = this;
    this.slide = approach(this.slide, isOnePage ? (this.side ? -1 : 1) * HALF * 0.5 * scale : 0, 9, dt);
    const held = new THREE.Vector3(this.slide, 0, -BOOK_DISTANCE).applyQuaternion(camera.quaternion).add(camera.position);
    const facing = camera.quaternion.clone().multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2));
    this.group.position.lerpVectors(this.home.position, held, t);
    this.group.quaternion.slerpQuaternions(this.home.turn, facing, t);
    this.group.scale.setScalar(1 + (scale - 1) * t);
    // Whoever reads it sees all of it, wherever the sun falls in the room.
    for (const paper of this.papers) {
      paper.color.setScalar(0.62 - 0.44 * t);
      paper.emissiveIntensity = 0.5 * t;
    }
  }

  private write(context: CanvasRenderingContext2D, spread: number): void {
    context.clearRect(0, 0, SHEET.width, SHEET.height);
    const id = this.pages[spread - 1];
    if (id) {
      drawPicture(id, context);
      writePage(context, id);
      if (this.hasTickets) drawTicket(context);
      const ride = RIDES.find((entry) => entry === id);
      if (ride) writeOdd(context, ride, this.oddOnes.includes(ride));
      return;
    }
    context.fillStyle = "#24407a";
    context.font = `400 132px ${FONTS.hand}`;
    for (const [i, line] of LEDGER.entries()) context.fillText(line, 120, 200 + i * 216);
  }
  private compose(context: CanvasRenderingContext2D, spread: number): void {
    this.write(context, spread);
    this.lines(context, spread);
  }
  private draw(): void {
    const context = this.shown;
    context.clearRect(0, 0, SHEET.width, SHEET.height);
    context.drawImage(this.ink.canvas, 0, 0);
    context.globalCompositeOperation = "destination-out";
    const gone = this.out?.spread === this.spread ? this.out.smears.map(({ x, y }) => ({ x, y, left: 1 })) : [];
    for (const { x, y, left } of [...gone, ...this.smears.map(({ x, y, at }) => ({ x, y, left: 1 - (this.time - at) / INK_SECONDS }))]) {
      const spot = context.createRadialGradient(x, y, 8, x, y, 116);
      spot.addColorStop(0, `rgba(0,0,0,${Math.min(1, left * 1.6)})`);
      spot.addColorStop(1, "rgba(0,0,0,0)");
      context.fillStyle = spot;
      context.fillRect(x - 116, y - 116, 232, 232);
    }
    context.globalCompositeOperation = "source-over";
    this.lines(context, this.spread);
    this.textures.shown.needsUpdate = true;
  }
  /** The paper goes in behind the writing. */
  private lines(context: CanvasRenderingContext2D, spread: number): void {
    context.globalCompositeOperation = "destination-over";
    const fold = context.createLinearGradient(HALF_PAGE - 70, 0, HALF_PAGE + 70, 0);
    for (const [stop, dark] of [[0, 0], [0.5, 0.26], [1, 0]] as const) fold.addColorStop(stop, `rgba(96,66,38,${dark})`);
    context.fillStyle = fold;
    context.fillRect(HALF_PAGE - 70, 0, 140, SHEET.height);
    context.fillStyle = "#d6e3ec";
    const first = spread === 0 ? 0 : HALF_PAGE;
    for (let y = spread === 0 ? 236 : 118; y < SHEET.height; y += spread === 0 ? 216 : 62) context.fillRect(first, y, SHEET.width - first, 3);
    context.fillStyle = "#ecc0ba";
    context.fillRect(first + (first ? 48 : 88), 0, 4, SHEET.height);
    context.fillStyle = "#fdf8ec";
    context.fillRect(0, 0, SHEET.width, SHEET.height);
    context.globalCompositeOperation = "source-over";
  }
  dispose(): void {
    for (const texture of Object.values(this.textures)) texture.dispose();
  }
}

/** Whether only one side of the book goes on the screen at a size that can be read. */
export const isTall = (camera: THREE.PerspectiveCamera): boolean => camera.aspect < 0.9;
