import * as THREE from "three";
import type { LevelData, Target } from "../../shared/types.ts";
import { cutOutOdd, drawOdd } from "../cabin/odd-drawings.ts";
import type { GameAudio } from "../engine/audio.ts";
import { smoothstep } from "../engine/math.ts";
import { canvasTexture, FONTS } from "../engine/text.ts";
import type { Readable } from "../play/hands.ts";
import { ODD_LINES, ODD_TITLE, ODD_WHERE, type OddWords } from "../story/odd-lines.ts";
import type { Line } from "../story/script.ts";
import type { RideId } from "../together/lamp-list.ts";
import { litByHalls } from "../world/hall-light.ts";
import { wrap } from "../world/screen.ts";
import { readable } from "../world/toys.ts";
import type { Tunnel } from "../world/tunnel.ts";
import type { Wagon } from "../world/wagon.ts";
import { Spot } from "./spot.ts";

/** Tags, by how their transaction begins, each with what has to stand on it to be understood; what whoever filled a box wrote on it, or what a tag looks like. */
type Whereabouts = { tags: Record<string, string | null> } | { signed: string } | { says: RegExp };
/** What is odd, on every ride. All of it happened, and each was chosen by hand: nothing else that a stranger wrote may get in here. */
export const ODD_ONES: Record<RideId, Whereabouts> = {
  genesis: { signed: "Age - On the blockchain bitches!" },
  // "Seven-coloured fish of the gods": what a discus fish is called, and the signature of a pool of miners.
  dao: { signed: "七彩神仙鱼" },
  kitties: { tags: { "0x702c3e58": null } },
  defi: { signed: "BABELPOOL/HELLO_ETH" },
  // To pay oneself is how a payment that is stuck is taken back.
  jpegs: { tags: { "0xe9f961c0": "Sent 0.10 ETH to themselves", "0xc5a1975e": "Sent 0.0008 ETH to themselves" } },
  peg: { signed: "Flexpool/H1/US-East - Dubai" },
  // A name that was bought twelve boxes after the change.
  merge: { tags: { "0x339af6c8": "Bought the name \"wesurvivedthemerge\"" } },
  // "Illuminate Democratize Distribute" has 33 letters, and a box has room for 32.
  halt: { signed: "Illuminate Dmocratize Dstribute" },
  weekend: { signed: "s0e2ts3e6f" },
  // Nobody picks what is on a seal: it comes out of the sums.
  letters: { tags: { "0xbede62bf": null } },
  // Less than a tenth of a cent, in either.
  head: { says: /^Transfer 0\.000\d+ USDC$|^Sent \d\.\de-([89]|\d\d) ETH$/ },
  // One wei.
  locks: { says: /^Sent 1\.0e-18 ETH$/ },
  morning: { signed: "✨ Quasar (quasar.win) ✨" },
};

const PIXELS = 2000;
const SCRAP = { width: 0.34, height: 0.19, picture: 0.145 };
/** Taped to the wagon, facing the driver. Where the picture is narrow, on the other side: the duck is not to be hidden, and a job's slip may hang over it for a while. */
const TAPED = { wide: new THREE.Vector3(0.385, 1.18, -0.8), narrow: new THREE.Vector3(-0.2, 1.27, -0.84), tilt: -0.24, lean: -0.05 };
/** Before the driver's eyes, while it does whatever it does. */
const STAGE = new THREE.Vector3(0.05, 1.62, -1.75);
const SHOW_SIDE = 0.5;
const SECONDS = { out: 0.7, show: 2.2, home: 0.8 };
/** The lamp has to be on it from where it can be read, in metres. */
const FOUND = { seconds: 0.4, reach: 10 };
/** How often it does what it does, at most, while it waits for GM-9 to get to it. */
const SHOWS = 3;
const LETTERS = { title: 42, riddle: 92, where: 44 };

interface Pose { x?: number; y?: number; turn?: number; roll?: number; wide?: number; tall?: number }
const wave = (t: number, times: number): number => Math.sin(t * Math.PI * 2 * times);
const hop = (t: number, times: number): number => Math.abs(Math.sin(t * Math.PI * times));
const breath = (t: number): number => Math.sin(t * Math.PI);
const shrunk = (t: number, least: number): number => 1 - (1 - least) * smoothstep(0.1, 0.35, t) * (1 - smoothstep(0.55, 0.85, t));
/** What each does once it is out, from 0 to 1. It ends as it began. */
const TURNS: Record<RideId, (t: number) => Pose> = {
  // It laughs at its own joke.
  genesis: (t) => ({ y: hop(t, 6) * 0.05, roll: wave(t, 3) * 0.1 }),
  dao: (t) => ({ x: wave(t, 1) * 0.3, y: wave(t, 2) * 0.04, turn: Math.sin(t * Math.PI * 2 + Math.PI / 2) * 0.5 - 0.5, roll: wave(t, 4) * 0.06 }),
  // The same from both ends.
  kitties: (t) => ({ turn: smoothstep(0.1, 0.45, t) * Math.PI + smoothstep(0.55, 0.9, t) * Math.PI, y: breath(t) * 0.05 }),
  defi: (t) => ({ roll: wave(t, 3) * 0.22 * breath(t) }),
  // Away, right round, and back to where it was.
  jpegs: (t) => ({ x: Math.sin(t * Math.PI * 2) * 0.24, y: (1 - Math.cos(t * Math.PI * 2)) * 0.09, roll: -Math.sin(t * Math.PI * 2) * 0.2 }),
  peg: (t) => ({ turn: wave(t, 2) * 1.1 * breath(t) }),
  // A deep breath, and out.
  merge: (t) => ({ wide: 1 + breath(t) * 0.25 - smoothstep(0.7, 0.85, t) * (1 - smoothstep(0.85, 1, t)) * 0.25, tall: 1 + breath(t) * 0.25, y: breath(t) * 0.05 }),
  // It comes off its nail.
  halt: (t) => ({ roll: -0.5 * smoothstep(0.1, 0.2, t) * (1 - smoothstep(0.8, 0.95, t)) + wave(t, 3) * 0.12 * breath(t) }),
  // Up, round, and sat on.
  weekend: (t) => ({ y: hop(t, 2) * 0.12 * (1 - t), wide: 1 + smoothstep(0.75, 0.85, t) * (1 - smoothstep(0.85, 1, t)) * 0.3, tall: 1 - smoothstep(0.75, 0.85, t) * (1 - smoothstep(0.85, 1, t)) * 0.3 }),
  letters: (t) => ({ y: hop(t, 3) * 0.12 }),
  // Down to hardly any of it, and back.
  head: (t) => ({ wide: shrunk(t, 0.12), tall: shrunk(t, 0.12) }),
  locks: (t) => ({ wide: shrunk(t, 0.04), tall: shrunk(t, 0.04) }),
  morning: (t) => ({ wide: 1 + hop(t, 3) * 0.14, tall: 1 + hop(t, 3) * 0.14, roll: wave(t, 1) * 0.16 }),
};

/** With every nought in its place, for nobody can see how small "1.0e-18" is, and a dollar called a dollar. */
const inFull = (label: string): string => label.replace(/(\d)\.(\d)e-(\d+)/, (_, whole: string, tenth: string, noughts: string) => `0.${"0".repeat(Number(noughts) - 1)}${whole}${tenth === "0" ? "" : tenth}`).replace(/^Transfer (.*) USDC$/, "Sent $1 dollars (USDC)");
/** What is to stand on a tag if it is the odd one, and null if it isn't. */
function oddLabel(where: Whereabouts, { kind, tx, label }: Target, graffiti: string): string | null {
  if ("signed" in where) return kind === "reward" && graffiti === where.signed ? label : null;
  if ("says" in where) return where.says.test(label) ? inFull(label) : null;
  const start = Object.keys(where.tags).find((beginning) => tx.startsWith(beginning));
  return start ? (where.tags[start] ?? label) : null;
}

/** Puts the odd tags first in their halls, where they are always on show: a hall has more to tell than it has shelves for. Returns them. */
export function showTheOddOne(level: LevelData, ride: RideId): ReadonlySet<Target> {
  const oddTags = new Set<Target>();
  for (const block of level.blocks) {
    const rest: Target[] = [];
    const first: Target[] = [];
    for (const target of block.targets) {
      const label = oddLabel(ODD_ONES[ride], target, block.graffiti);
      if (label === null) rest.push(target);
      else first.push({ ...target, label });
    }
    block.targets = [...first, ...rest];
    for (const target of first) oddTags.add(target);
  }
  return oddTags;
}
/** Where the lamp finds it, in line space. More than one place may do. */
function oddPlaces(tunnel: Tunnel, ride: RideId, oddTags: ReadonlySet<Target>): THREE.Vector3[] {
  const where = ODD_ONES[ride];
  return tunnel.halls.flatMap(({ index, data: { graffiti }, records }) => [...("signed" in where && graffiti === where.signed ? [tunnel.dateAt(index)] : []), ...records.filter(({ data }) => oddTags.has(data)).map(({ position }) => position)]);
}

interface OddParts {
  ride: RideId;
  /** What `showTheOddOne` found. */
  oddTags: ReadonlySet<Target>;
  tunnel: Tunnel;
  wagon: Wagon;
  sounds: Pick<GameAudio, "bell" | "plate" | "pop">;
  isFound: boolean;
  isStill: boolean;
  /** What somebody is saying now. */
  saying: () => Line | null;
  onFound: (words: OddWords) => void;
}
/** One thing on each ride that doesn't match the rest: a riddle about it on the wagon, and an empty place where it goes. */
export class OddOne {
  readonly spots: readonly Spot[];
  /** For whoever leans in to read it. The wagon takes it along, also while they do. */
  readonly toRead: Readable = { id: "odd one", at: new THREE.Vector3(), radius: SCRAP.width / 2 };
  private readonly ride: RideId;
  private readonly oddTags: ReadonlySet<Target>;
  private readonly sounds: OddParts["sounds"];
  private readonly isStill: boolean;
  private readonly saying: OddParts["saying"];
  private readonly scrap = new THREE.Group();
  private readonly canvas = document.createElement("canvas");
  private readonly sheet: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial>;
  private readonly cutOut: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial>;
  private readonly body: THREE.Object3D;
  /** Where it came out of, from the wagon. */
  private readonly from = new THREE.Vector3();
  /** Seconds since it was found, while it is on its way. */
  private since: number | null = null;
  /** How often it does what it does. */
  private shows = 1;
  /** GM-9 has got to it. */
  private isSpokenOf = false;

  /** Null on a line that has none: a day out, or the last blocks when it isn't among them. */
  static make(parts: OddParts): OddOne | null {
    const places = oddPlaces(parts.tunnel, parts.ride, parts.oddTags);
    return places.length ? new OddOne(parts, places) : null;
  }
  private constructor({ ride, oddTags, wagon, sounds, isFound, isStill, saying, onFound }: OddParts, places: THREE.Vector3[]) {
    this.ride = ride;
    this.oddTags = oddTags;
    this.sounds = sounds;
    this.isStill = isStill;
    this.saying = saying;
    this.body = wagon.body;
    [this.canvas.width, this.canvas.height] = [SCRAP.width * PIXELS, SCRAP.height * PIXELS];
    this.sheet = paper(this.canvas, SCRAP.width, SCRAP.height);
    this.cutOut = paper(cutOutOdd(ride), 1, 1);
    this.cutOut.visible = false;
    this.scrap.rotation.set(TAPED.tilt, 0, TAPED.lean);
    this.scrap.add(this.sheet);
    this.body.add(this.scrap, this.cutOut);
    this.draw(isFound);
    this.spots = isFound ? [] : places.map((at) => new Spot(at, FOUND.seconds, FOUND.reach));
    for (const spot of this.spots) {
      void spot.lit().then(() => {
        if (this.since !== null) return;
        this.since = 0;
        this.body.worldToLocal(this.from.copy(spot.position));
        for (const other of this.spots) other.light();
        sounds.pop();
        sounds.bell(0.5);
        onFound(ODD_LINES[ride]);
      });
    }
  }

  /** Metres from which this tag may be lit, if not the usual ones: one that was lit from further away would look as if it weren't the odd one. */
  reachOf(tag: Target): number | undefined {
    return this.spots.length > 0 && this.since === null && this.oddTags.has(tag) ? FOUND.reach : undefined;
  }

  /** At the end of the line there is nothing left to look for, and the riddle would hang in front of what happens there. */
  putAway(): void {
    this.scrap.visible = false;
  }
  update(dt: number, isNarrow: boolean): void {
    this.scrap.position.copy(TAPED[isNarrow ? "narrow" : "wide"]);
    this.scrap.getWorldPosition(this.toRead.at);
    if (this.since === null) return;
    const before = this.since;
    this.since += dt;
    const { out, show, home } = SECONDS;
    this.isSpokenOf ||= this.saying() === ODD_LINES[this.ride].said;
    if (!this.isSpokenOf && this.shows < SHOWS && this.since >= out + show * this.shows) this.shows++;
    const isDone = out + show * this.shows;
    const hasLanded = isDone + home;
    if (before >= hasLanded) return;
    const { cutOut, since } = this;
    const [left, turn, back] = [smoothstep(0, out, since), since < isDone ? (Math.max(0, since - out) / show) % 1 : 1, smoothstep(isDone, hasLanded, since)];
    const { x = 0, y = 0, turn: yaw = 0, roll = 0, wide = 1, tall = 1 } = this.isStill ? {} : TURNS[this.ride](turn);
    const slot = new THREE.Vector3((SCRAP.width - SCRAP.picture) / 2 - 0.012, 0, 0.004).applyEuler(this.scrap.rotation).add(this.scrap.position);
    cutOut.visible = since < hasLanded;
    cutOut.position.lerpVectors(this.from, STAGE, left).add(new THREE.Vector3(x, y, 0)).lerp(slot, back);
    cutOut.rotation.set(TAPED.tilt * back, yaw, roll * (1 - back) + TAPED.lean * back + (this.isStill ? 0 : (1 - left) * 1.4));
    const side = THREE.MathUtils.lerp(0.12 + (SHOW_SIDE - 0.12) * left, SCRAP.picture, back);
    cutOut.scale.set(side * wide, side * tall, 1);
    if (since < hasLanded) return;
    this.draw(true);
    this.sounds.plate();
  }

  private draw(isFound: boolean): void {
    const { width, height } = this.canvas;
    const context = this.canvas.getContext("2d")!;
    context.fillStyle = "#fbf0d6";
    context.fillRect(0, 0, width, height);
    const side = SCRAP.picture * PIXELS;
    const [margin, room] = [30, width - side - 24 - 30 - 14];
    context.textAlign = "left";
    context.textBaseline = "alphabetic";
    context.fillStyle = "#c23f2d";
    context.font = `400 ${LETTERS.title}px ${FONTS.hand}`;
    context.fillText(ODD_TITLE, margin, 58);
    context.fillStyle = "#24407a";
    const { riddle, where } = ODD_LINES[this.ride];
    let size = LETTERS.riddle;
    const fits = () => {
      context.font = `400 ${size}px ${FONTS.hand}`;
      return wrap(context, riddle, room);
    };
    let lines = fits();
    while (lines.length * size * 0.96 > height - 92 - LETTERS.where) {
      size -= 3;
      lines = fits();
    }
    for (const [i, line] of lines.entries()) context.fillText(line, margin, 72 + (i + 0.82) * size * 0.96);
    context.fillStyle = "#8a5a3c";
    context.font = `400 ${LETTERS.where}px ${FONTS.hand}`;
    context.fillText(ODD_WHERE[where], margin, height - 24);
    drawOdd(context, this.ride, isFound, { x: width - side - 24, y: (height - side) / 2, side });
    // The tape it hangs by.
    context.fillStyle = "rgba(238,190,92,.6)";
    context.fillRect(width * 0.42, 0, 118, 30);
    this.sheet.material.map!.needsUpdate = true;
  }

  dispose(): void {
    for (const { geometry, material } of [this.sheet, this.cutOut]) {
      geometry.dispose();
      material.map!.dispose();
      material.dispose();
    }
  }
}

function paper(picture: HTMLCanvasElement, width: number, height: number): THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial> {
  const map = canvasTexture(picture);
  const material = new THREE.MeshStandardMaterial({ map, roughness: 0.95, side: THREE.DoubleSide, alphaTest: 0.5, emissive: "#fff", emissiveMap: map, emissiveIntensity: 0.34, envMapIntensity: 0.4 });
  litByHalls(material);
  readable(material);
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, height, 6, 6), material);
  mesh.castShadow = true;
  return mesh;
}
