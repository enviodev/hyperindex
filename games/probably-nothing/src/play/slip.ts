import * as THREE from "three";
import type { GameAudio } from "../engine/audio.ts";
import { approach, clamp, smoothstep } from "../engine/math.ts";
import { fittedLines } from "../engine/line-breaks.ts";
import { canvasTexture, FONTS } from "../engine/text.ts";
import { litByHalls } from "../world/hall-light.ts";
import type { Wagon } from "../world/wagon.ts";
import { readable } from "../world/toys.ts";
import { board, PAINT, put, scrap, turned, Workbench } from "../world/workshop.ts";

export const SIZE = { width: 0.42, height: 0.3 };
const PIXELS = 2000;
/** What is written on it. */
export interface SlipWords {
  what: string;
  /** It hangs nearer to the television instead, so that it can be read while the whistle is pulled, and doesn't cover it. */
  isClearOfWhistle?: true;
}
/** What a job has shown. */
export interface EvidenceWords {
  /** Each one is bigger than the one before. */
  number: number;
  found: string;
}
/** In the middle, where nobody can miss it, and how much of the picture one more of them takes. The larger, the lower: whoever claps stands above it. Nearer than the duck, or she would stick out of it. */
const AWARDED = { wide: new THREE.Vector3(-0.02, 1.55, -0.66), narrow: new THREE.Vector3(0, 1.53, -0.66), tilt: -0.1, first: 1.16, grows: 0.052, sinks: 0.014 };
/** On a stick of its own beside the television, facing the driver, and further in where the picture is narrow. */
export const PEGGED = {
  wide: { usual: new THREE.Vector3(-0.45, 1.225, -0.8), clearOfWhistle: new THREE.Vector3(-0.325, 1.235, -0.8) },
  narrow: { usual: new THREE.Vector3(-0.235, 1.245, -0.8), clearOfWhistle: new THREE.Vector3(-0.08, 1.245, -0.8) },
  tilt: -0.24,
  lean: 0.035,
};
/** The stick, from the shelf up to just over the peg, and as far behind the middle of the paper as that leans back at its top. */
const STICK = { from: 0.82, high: 0.62, behind: 0.05 };
const FLIGHT_SECONDS = 0.55;
const TICK_SECONDS = 0.35;

/** How far letters reach over the line they stand on and under it, and from one line to the next, in their size. */
const LETTERS = { over: 0.78, under: 0.24, apart: 1 };
/** How large so many lines can be between two heights, and where each of them stands. */
export function standsBetween(count: number, { from, to, most }: { from: number; to: number; most: number }): { size: number; lines: number[] } {
  const high = LETTERS.over + LETTERS.under + (count - 1) * LETTERS.apart;
  const size = Math.min(most, Math.floor((to - from) / high));
  const first = (from + to - size * high) / 2 + size * LETTERS.over;
  return { size, lines: Array.from({ length: count }, (_, i) => first + i * size * LETTERS.apart) };
}

/** Radians. Whoever turns further than this looks for something else than the paper. */
const COMES_ALONG = 0.5;
/** How far to the side a paper hangs, in metres from the middle of the eye: at its own place, or as near to that as it is in the picture whole. `away` is how far in front of the eye it is, and `half` half its width and half of how wide the picture is, in radians. */
export function inViewAt(paper: { x: number; away: number; half: number }, view: { yaw: number; half: number }): number {
  const yaw = clamp(view.yaw, -COMES_ALONG, COMES_ALONG);
  const [least, most] = [paper.away * Math.tan(-yaw - view.half) + paper.half, paper.away * Math.tan(-yaw + view.half) - paper.half];
  return least > most ? paper.away * Math.tan(-yaw) : clamp(paper.x, least, most);
}

/** How wide something is in handwriting of a size. */
const widthIn = (context: CanvasRenderingContext2D) => (text: string, size: number): number => {
  context.font = `400 ${size}px ${FONTS.hand}`;
  return context.measureText(text).width;
};

/** What to do, on a piece of paper that is torn off the till roll and pegged where the driver can read it. */
export class Slip {
  private readonly paper = new THREE.Group();
  private readonly stick: THREE.Group;
  private readonly canvas = document.createElement("canvas");
  private readonly texture: THREE.CanvasTexture;
  private readonly sheet: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
  private readonly from: THREE.Vector3;
  private readonly sounds: Pick<GameAudio, "bell" | "key" | "strike" | "plate" | "fanfare" | "rattle">;
  /** Metres that it has come along to the side with a head that is turned. */
  private aside = 0;
  private words: SlipWords = { what: "" };
  private evidence: (EvidenceWords & { by: string }) | null = null;
  private ticks: { text: string; age: number }[] = [];
  /** 0 is on the roll, 1 is on its peg. */
  private out = 0;
  private isWanted = false;
  private time = 0;

  static async load(wagon: Wagon, sounds: Slip["sounds"]): Promise<Slip> {
    const peg = new Workbench("peg").add("wood", put(board(0.022, 0.075, 0.014, 0.004), -0.007, 0, 0.012, { lean: 0.04 })).add("wood", put(board(0.022, 0.075, 0.014, 0.004), 0.007, 0, -0.006, { lean: -0.03 })).add("gold", put(turned(0.007, 0.007, 0.03, 10), 0, 0.004, 0.004, { lean: Math.PI / 2 }), "#b9b2a2");
    const stick = new Workbench("stick").add("wood", put(turned(0.008, 0.009, STICK.high, 10), 0, STICK.high / 2, 0)).add("paint", put(turned(0.014, 0.014, 0.022, 12), 0, STICK.high, 0), PAINT.yellow);
    return new Slip(wagon, sounds, await peg.glue(), await stick.glue());
  }
  private constructor(wagon: Wagon, sounds: Slip["sounds"], peg: THREE.Group, stick: THREE.Group) {
    this.sounds = sounds;
    [this.canvas.width, this.canvas.height] = [SIZE.width * PIXELS, SIZE.height * PIXELS];
    this.texture = canvasTexture(this.canvas);
    const geometry = new THREE.PlaneGeometry(SIZE.width, SIZE.height, 6, 12);
    const position = geometry.getAttribute("position");
    // It remembers the roll it came off: its lower edge curls forward.
    for (let i = 0; i < position.count; i++) position.setZ(i, 0.05 * clamp(0.5 - position.getY(i) / SIZE.height, 0, 1) ** 3);
    geometry.computeVertexNormals();
    const material = new THREE.MeshStandardMaterial({ map: this.texture, roughness: 0.95, side: THREE.DoubleSide, emissive: "#fff", emissiveMap: this.texture, emissiveIntensity: 0.34, envMapIntensity: 0.4 });
    litByHalls(material);
    readable(material);
    this.sheet = new THREE.Mesh(geometry, material);
    this.sheet.castShadow = this.sheet.receiveShadow = true;
    peg.position.set(0, SIZE.height / 2 + 0.008, 0);
    this.paper.add(this.sheet, peg);
    this.paper.visible = false;
    this.from = wagon.tillRoll.position.clone().add(new THREE.Vector3(0, 0.12, 0));

    this.stick = stick;
    stick.visible = false;
    wagon.body.add(this.paper, stick);
    this.draw();
  }

  /** Off the roll and onto the peg, with an empty box for each of `ticks`. */
  print(words: SlipWords, ticks: readonly string[], isQuiet: boolean): void {
    this.words = words;
    this.evidence = null;
    this.ticks = isQuiet ? [] : ticks.map((text) => ({ text, age: -1 }));
    this.isWanted = true;
    this.out = 0;
    this.sounds.key();
    if (!isQuiet) this.sounds.bell(0.35);
    this.draw();
  }
  /** Off the roll with a fanfare, and everybody claps. Whoever let somebody else do it can see who that was. */
  award(words: EvidenceWords, isHerOwn: boolean): void {
    this.evidence = { ...words, by: isHerOwn ? "you" : "a duck" };
    this.isWanted = true;
    this.out = 0;
    this.sounds.key();
    this.sounds.fanfare();
    this.sounds.rattle(40, 2.6, "wood");
    this.draw();
  }
  tick(index: number): void {
    const box = this.ticks[index];
    if (!box) return;
    box.age = 0;
    this.sounds.strike();
  }
  /** Where it is, in line space, while there is something on it to read. */
  get at(): THREE.Vector3 | null {
    return this.isWanted ? this.paper.getWorldPosition(new THREE.Vector3()) : null;
  }
  /** Whether what is on it can only be done with the whistle. */
  get asksForWhistle(): boolean {
    return this.isWanted && this.words.isClearOfWhistle === true;
  }
  /** Off its peg. `isProud` is with a chord. */
  takeOff(isProud: boolean): void {
    this.isWanted = false;
    if (isProud) this.sounds.plate();
  }

  /** `eye` is where the driver's is, on the wagon, and `view` where it looks. */
  update(dt: number, isNarrow: boolean, eye: { x: number; z: number }, view: { yaw: number; half: number }): void {
    this.time += dt;
    this.out = clamp(this.out + (this.isWanted ? dt : -dt) / FLIGHT_SECONDS, 0, 1);
    const { paper, stick } = this;
    paper.visible = this.out > 0;
    const t = smoothstep(0, 1, this.out);
    // It leaves over the front, so that whoever has read it can see it go.
    const width = isNarrow ? "narrow" : "wide";
    const { evidence } = this;
    const size = evidence ? AWARDED.first + (evidence.number - 1) * AWARDED.grows : 1;
    const peg = (evidence ? AWARDED[width] : PEGGED[width][this.words.isClearOfWhistle ? "clearOfWhistle" : "usual"]).clone();
    // It may not come over the whistle.
    const goal = !evidence && this.words.isClearOfWhistle ? 0 : eye.x + inViewAt({ x: peg.x - eye.x, away: eye.z - peg.z, half: (SIZE.width / 2) * size * 1.06 }, view) - peg.x;
    this.aside = approach(this.aside, goal, 6, dt);
    peg.x += this.aside;
    const start = this.isWanted ? this.from : new THREE.Vector3(peg.x - 0.2, peg.y - 0.5, peg.z);
    paper.position.lerpVectors(start, peg, t).y += Math.sin(t * Math.PI) * 0.16 - (evidence ? evidence.number * AWARDED.sinks * t : 0);
    stick.visible = paper.visible && !evidence;
    stick.position.set(peg.x, STICK.from, peg.z - STICK.behind);
    paper.rotation.set((evidence ? AWARDED.tilt : PEGGED.tilt) + (1 - t) * 0.6, 0, PEGGED.lean + (1 - t) * 0.5 + Math.sin(this.time * 1.7) * 0.006);
    paper.scale.setScalar((0.3 + 0.7 * t) * size);
    let changed = false;
    for (const box of this.ticks) {
      if (box.age < 0 || box.age > TICK_SECONDS) continue;
      box.age += dt;
      changed = true;
    }
    if (changed) this.draw();
  }

  private draw(): void {
    const { width, height } = this.canvas;
    const context = this.canvas.getContext("2d")!;
    context.fillStyle = "#f6ecd0";
    context.fillRect(0, 0, width, height);
    context.fillStyle = "rgba(150,115,60,.16)";
    for (let y = 60; y < height; y += 52) context.fillRect(0, y, width, 3);
    context.textBaseline = "alphabetic";
    if (this.evidence) return this.drawEvidence(context, this.evidence);
    context.textAlign = "left";
    const margin = 46;
    const hasTicks = this.ticks.length > 0;
    // Where the last line may stand: a tick begins a little above its box.
    const lowest = height - (hasTicks ? 184 : 40);
    const top = 74;
    const { lines, size } = fittedLines(this.words.what, widthIn(context), { largest: 132, least: 60, most: width - margin * 2, linesAt: (letters) => Math.floor(((lowest - top) / letters - 0.1) / 0.98) });
    context.fillStyle = "#2a1d14";
    context.font = `400 ${size}px ${FONTS.hand}`;
    for (const [i, line] of lines.entries()) context.fillText(line, margin, top + size * (0.72 + i * 0.98));
    for (const [i, { text, age }] of this.ticks.entries()) this.box(context, margin + 8 + i * 176, height - 146, text, age);
    this.texture.needsUpdate = true;
  }
  private drawEvidence(context: CanvasRenderingContext2D, { number, found, by }: NonNullable<Slip["evidence"]>): void {
    const { width, height } = this.canvas;
    context.lineJoin = "round";
    for (const [inset, thick, color] of [[26, 16, "#d1402f"], [50, 6, "#d8a02f"]] as const) {
      context.strokeStyle = color;
      context.lineWidth = thick;
      context.strokeRect(inset, inset, width - inset * 2, height - inset * 2);
    }
    context.textAlign = "center";
    const line = (text: string, y: number, most: number, color: string) => {
      let size = most;
      do context.font = `400 ${size}px ${FONTS.hand}`;
      while (context.measureText(text).width > width - 150 && (size -= 6) > 40);
      context.fillStyle = color;
      context.fillText(text, width / 2, y);
    };
    line("WAS IT NOTHING?", 140, 76, "#8b4a2c");
    const room = { from: 166, to: height - 124 };
    const said = fittedLines(found, widthIn(context), { largest: 112, least: 60, most: width - 170, linesAt: (letters) => Math.floor((room.to - room.from) / letters - LETTERS.over - LETTERS.under + LETTERS.apart) });
    const { size, lines } = standsBetween(said.lines.length, { ...room, most: said.size });
    for (const [i, text] of said.lines.entries()) line(text, lines[i]!, size, "#2a1d14");
    line(`Evidence number ${number}, found by ${by}`, height - 76, 46, "#8b4a2c");
    // A gold star, stuck on by somebody in a hurry.
    context.fillStyle = "#efb52f";
    context.beginPath();
    for (let i = 0; i < 10; i++) {
      const [r, angle] = [i % 2 ? 22 : 50, 0.2 + (i / 10) * Math.PI * 2];
      context.lineTo(width - 108 + Math.cos(angle) * r, 118 + Math.sin(angle) * r);
    }
    context.fill();
    this.texture.needsUpdate = true;
  }
  private box(context: CanvasRenderingContext2D, x: number, y: number, text: string, age: number): void {
    const side = 104;
    context.lineJoin = context.lineCap = "round";
    context.strokeStyle = "#2a1d14";
    context.lineWidth = 8;
    context.strokeRect(x, y, side, side);
    context.fillStyle = "rgba(42,29,20,.45)";
    context.textAlign = "center";
    context.font = `400 78px ${FONTS.hand}`;
    context.fillText(text, x + side / 2, y + side * 0.78);
    context.textAlign = "left";
    if (age < 0) return;
    // In crayon, and it doesn't stay inside.
    const strokes = [[x + 18, y + 48], [x + 48, y + 90], [x + 124, y - 26]] as const;
    const part = clamp(age / TICK_SECONDS, 0, 1);
    context.strokeStyle = "#d1402f";
    context.lineWidth = 22;
    context.beginPath();
    context.moveTo(...strokes[0]);
    for (const [i, [from, to]] of [[0, 0.3], [0.3, 1]].entries()) {
      const share = clamp((part - from!) / (to! - from!), 0, 1);
      const [a, b] = [strokes[i]!, strokes[i + 1]!];
      if (share > 0) context.lineTo(a[0] + (b[0] - a[0]) * share, a[1] + (b[1] - a[1]) * share);
    }
    context.stroke();
  }

  dispose(): void {
    scrap(this.paper);
    scrap(this.stick);
    this.sheet.material.dispose();
    this.texture.dispose();
  }
}
