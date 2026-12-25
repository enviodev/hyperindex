import * as THREE from "three";
import type { GameAudio } from "../engine/audio.ts";
import { approach, clamp, smoothstep } from "../engine/math.ts";
import { canvasTexture, FONTS } from "../engine/text.ts";
import { litByHalls } from "../world/hall-light.ts";
import { wrap } from "../world/screen.ts";
import type { Wagon } from "../world/wagon.ts";
import { readable } from "../world/toys.ts";
import { board, Label, PAINT, put, scrap, turned, Workbench } from "../world/workshop.ts";
import { isStill } from "../settings.ts";

const SIZE = { width: 0.42, height: 0.3 };
const PIXELS = 2000;
/** What is written on it. */
export interface SlipWords {
  what: string;
  joke: string;
  /** It hangs nearer to the television instead, so that it can be read while the whistle is pulled, and doesn't cover it. */
  isClearOfWhistle?: true;
}
/** What somebody is a genius for. */
export interface CertificateWords {
  /** Each one is bigger than the one before. */
  number: number;
  /** After "can", in as many words as anybody would need. */
  can: string;
}
/** In the middle, where nobody can miss it, and how much of the picture one more of them takes. The larger, the lower: whoever claps stands above it. Nearer than the duck, or she would stick out of it. */
const AWARDED = { wide: new THREE.Vector3(-0.02, 1.55, -0.66), narrow: new THREE.Vector3(0, 1.53, -0.66), tilt: -0.1, first: 1.16, grows: 0.052, sinks: 0.014 };
/** On a stick of its own beside the television, facing the driver, and further in where the picture is narrow. */
const PEGGED = {
  wide: { usual: new THREE.Vector3(-0.45, 1.225, -0.8), clearOfWhistle: new THREE.Vector3(-0.325, 1.235, -0.8) },
  narrow: { usual: new THREE.Vector3(-0.235, 1.27, -0.8), clearOfWhistle: new THREE.Vector3(-0.165, 1.255, -0.8) },
  tilt: -0.24,
  lean: 0.035,
};
/** The stick, from the shelf up to just over the peg, behind the paper. */
const STICK = { from: 0.82, high: 0.62, behind: 0.02 };
const FLIGHT_SECONDS = 0.55;
const TICK_SECONDS = 0.35;
/** Where the flag on the red lever is when it is up, from the foot of the lever. */
const FLAG = { x: 0.17, y: 0.13, narrowX: -0.055, narrowY: 0.225, z: 0.04 };

/** What to do, on a piece of paper that is torn off the till roll and pegged where the driver can read it. */
export class Slip {
  private readonly paper = new THREE.Group();
  private readonly stick: THREE.Group;
  private readonly flag: THREE.Group;
  private readonly label: Label;
  private readonly canvas = document.createElement("canvas");
  private readonly texture: THREE.CanvasTexture;
  private readonly sheet: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
  private readonly from: THREE.Vector3;
  private readonly lever: THREE.Object3D;
  private readonly sounds: Pick<GameAudio, "bell" | "key" | "strike" | "plate" | "fanfare" | "rattle">;
  private words: SlipWords = { what: "", joke: "" };
  private certificate: (CertificateWords & { name: string }) | null = null;
  private ticks: { text: string; age: number }[] = [];
  /** 0 is on the roll, 1 is on its peg. */
  private out = 0;
  private isWanted = false;
  private flagUp = 0;
  private time = 0;

  static async load(wagon: Wagon, sounds: Slip["sounds"]): Promise<Slip> {
    const peg = new Workbench("peg").add("wood", put(board(0.022, 0.075, 0.014, 0.004), -0.007, 0, 0.012, { lean: 0.04 })).add("wood", put(board(0.022, 0.075, 0.014, 0.004), 0.007, 0, -0.006, { lean: -0.03 })).add("gold", put(turned(0.007, 0.007, 0.03, 10), 0, 0.004, 0.004, { lean: Math.PI / 2 }), "#b9b2a2");
    const stick = new Workbench("stick").add("wood", put(turned(0.008, 0.009, STICK.high, 10), 0, STICK.high / 2, 0)).add("paint", put(turned(0.014, 0.014, 0.022, 12), 0, STICK.high, 0), PAINT.yellow);
    const flag = new Workbench("flag").add("wood", put(turned(0.006, 0.006, 0.3, 10), 0, 0.02, 0)).add("paint", put(turned(0.012, 0.012, 0.02, 12), 0, 0.17, 0), PAINT.yellow);
    return new Slip(wagon, sounds, await peg.glue(), await stick.glue(), await flag.glue());
  }
  private constructor(wagon: Wagon, sounds: Slip["sounds"], peg: THREE.Group, stick: THREE.Group, flag: THREE.Group) {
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
    this.flag = flag;
    this.lever = wagon.anchors.lever;
    this.label = new Label([{ text: "OFF WE GO", size: 34, font: FONTS.hand, weight: 400 }], 0.17, 0.062, { background: PAINT.yellow, ink: "#2b211a" }, 0.3);
    this.label.mesh.position.set(0.088, 0.125, 0.002);
    this.label.mesh.material.side = THREE.DoubleSide;
    flag.add(this.label.mesh);
    flag.visible = false;
    wagon.body.add(this.paper, stick, flag);
    this.draw();
  }

  /** Off the roll and onto the peg, with an empty box for each of `ticks`. */
  print(words: SlipWords, ticks: readonly string[], isQuiet: boolean): void {
    this.words = words;
    this.certificate = null;
    this.ticks = isQuiet ? [] : ticks.map((text) => ({ text, age: -1 }));
    this.isWanted = true;
    this.out = 0;
    this.sounds.key();
    if (!isQuiet) this.sounds.bell(0.35);
    this.draw();
  }
  /** Off the roll with a fanfare, and everybody claps. Whoever let somebody else do it can see who that was. */
  award(words: CertificateWords, isHerOwn: boolean): void {
    this.certificate = { ...words, name: isHerOwn ? "GENIUS" : "GENIUS: A DUCK" };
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
  /** Off its peg. `isProud` is with a chord. */
  takeOff(isProud: boolean): void {
    this.isWanted = false;
    if (isProud) this.sounds.plate();
  }

  /** The flag on the red lever says that it may be pulled, and waves when the wagon is about to go on by itself. */
  update(dt: number, { mayLeave, rollsOnIn }: { mayLeave: boolean; rollsOnIn: number }, isNarrow: boolean): void {
    this.time += dt;
    this.out = clamp(this.out + (this.isWanted ? dt : -dt) / FLIGHT_SECONDS, 0, 1);
    const { paper, stick, flag } = this;
    paper.visible = this.out > 0;
    const t = smoothstep(0, 1, this.out);
    // It leaves over the front, so that whoever has read it can see it go.
    const width = isNarrow ? "narrow" : "wide";
    const { certificate } = this;
    const peg = certificate ? AWARDED[width] : PEGGED[width][this.words.isClearOfWhistle ? "clearOfWhistle" : "usual"];
    const start = this.isWanted ? this.from : new THREE.Vector3(peg.x - 0.2, peg.y - 0.5, peg.z);
    paper.position.lerpVectors(start, peg, t).y += Math.sin(t * Math.PI) * 0.16 - (certificate ? certificate.number * AWARDED.sinks * t : 0);
    stick.visible = paper.visible && !certificate;
    stick.position.set(peg.x, STICK.from, peg.z - STICK.behind);
    paper.rotation.set((certificate ? AWARDED.tilt : PEGGED.tilt) + (1 - t) * 0.6, 0, PEGGED.lean + (1 - t) * 0.5 + Math.sin(this.time * 1.7) * 0.006);
    paper.scale.setScalar((0.3 + 0.7 * t) * (certificate ? AWARDED.first + (certificate.number - 1) * AWARDED.grows : 1));
    let changed = false;
    for (const box of this.ticks) {
      if (box.age < 0 || box.age > TICK_SECONDS) continue;
      box.age += dt;
      changed = true;
    }
    if (changed) this.draw();

    this.flagUp = approach(this.flagUp, mayLeave ? 1 : 0, 7, dt);
    flag.visible = this.flagUp > 0.02;
    flag.position.set(isNarrow ? FLAG.narrowX : FLAG.x, (isNarrow ? FLAG.narrowY : FLAG.y) - (1 - this.flagUp) * 0.34, FLAG.z).add(this.lever.position);
    flag.rotation.z = 0.05 + (isStill() ? 0 : rollsOnIn < 5 ? Math.sin(this.time * 9) * 0.22 : Math.sin(this.time * 1.4) * 0.02);
  }

  private draw(): void {
    const { width, height } = this.canvas;
    const context = this.canvas.getContext("2d")!;
    context.fillStyle = "#f6ecd0";
    context.fillRect(0, 0, width, height);
    context.fillStyle = "rgba(150,115,60,.16)";
    for (let y = 60; y < height; y += 52) context.fillRect(0, y, width, 3);
    context.textBaseline = "alphabetic";
    if (this.certificate) return this.drawCertificate(context, this.certificate);
    context.textAlign = "left";
    const margin = 46;
    const fits = (text: string, size: number) => {
      context.font = `400 ${size}px ${FONTS.hand}`;
      return wrap(context, text, width - margin * 2);
    };
    const hasTicks = this.ticks.length > 0;
    // Where the last line may stand: a tick begins a little above its box.
    const lowest = height - (hasTicks ? 184 : 40);
    let size = 148;
    let [what, joke] = [fits(this.words.what, size), fits(this.words.joke, 62)];
    while (136 + size * (0.1 + what.length * 0.98) + (joke.length - 1) * 62 > lowest && size > 70) what = fits(this.words.what, (size -= 6));
    let y = 74 + size * 0.72;
    context.fillStyle = "#2a1d14";
    context.font = `400 ${size}px ${FONTS.hand}`;
    for (const line of what) {
      context.fillText(line, margin, y);
      y += size * 0.98;
    }
    y += 62 - size * 0.62;
    joke = fits(this.words.joke, 62);
    context.fillStyle = "#8b4a2c";
    for (const line of joke) {
      context.fillText(line, margin, y);
      y += 62;
    }
    for (const [i, { text, age }] of this.ticks.entries()) this.box(context, margin + 8 + i * 176, height - 146, text, age);
    this.texture.needsUpdate = true;
  }
  private drawCertificate(context: CanvasRenderingContext2D, { number, can, name }: NonNullable<Slip["certificate"]>): void {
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
    line(`Certificate number ${number}`, 126, 62, "#8b4a2c");
    line(name, 330, 230, "#2a1d14");
    line(`Can ${can}`, 440, 78, "#2a1d14");
    // A gold star, stuck on by somebody in a hurry.
    context.fillStyle = "#efb52f";
    context.beginPath();
    for (let i = 0; i < 10; i++) {
      const [r, angle] = [i % 2 ? 22 : 50, 0.2 + (i / 10) * Math.PI * 2];
      context.lineTo(width - 96 + Math.cos(angle) * r, height - 92 + Math.sin(angle) * r);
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
    scrap(this.flag);
    this.sheet.material.dispose();
    this.texture.dispose();
    this.label.dispose();
  }
}
