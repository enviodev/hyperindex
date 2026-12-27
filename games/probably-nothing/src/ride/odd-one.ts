import * as THREE from "three";
import type { Target } from "../../shared/types.ts";
import { cutOutOdd } from "../cabin/odd-drawings.ts";
import type { GameAudio } from "../engine/audio.ts";
import { smoothstep } from "../engine/math.ts";
import { canvasTexture } from "../engine/text.ts";
import { ODD_LINES, type OddWords } from "../story/odd-lines.ts";
import type { Line } from "../story/script.ts";
import type { RideId } from "../together/rides.ts";
import { litByHalls } from "../world/hall-light.ts";
import { readable } from "../world/toys.ts";
import type { Tunnel } from "../world/tunnel.ts";
import type { Wagon } from "../world/wagon.ts";
import { Spot } from "./spot.ts";

/** Where it goes when it has been seen: down behind the television, on its way to the exercise book. */
const HOME = new THREE.Vector3(-0.1, 0.85, -0.95);
const GONE = 0.04;
/** Before the driver's eyes, while it does whatever it does. */
const STAGE = new THREE.Vector3(0.05, 1.62, -1.75);
const SHOW_SIDE = 0.5;
const SECONDS = { out: 0.7, show: 2.2, home: 0.8 };
/** The lamp has to be on it from where it can be read, in metres. */
const FOUND = { seconds: 0.4, reach: 10 };
/** How often it does what it does, at most, while it waits for GM-9 to get to it. */
const SHOWS = 3;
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

interface OddParts {
  ride: RideId;
  /** The one that `hideGems` put there. */
  oddTag: Target;
  tunnel: Tunnel;
  wagon: Wagon;
  sounds: Pick<GameAudio, "bell" | "plate" | "pop">;
  isFound: boolean;
  isStill: boolean;
  /** What somebody is saying now. */
  saying: () => Line | null;
  onFound: (words: OddWords) => void;
}
/** One thing on each ride that doesn't match the rest: the riddle about it, and an empty place where it goes, are in the exercise book. */
export class OddOne {
  readonly spots: readonly Spot[];
  private readonly ride: RideId;
  private readonly oddTag: Target;
  private readonly sounds: OddParts["sounds"];
  private readonly isStill: boolean;
  private readonly saying: OddParts["saying"];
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
    const places = parts.tunnel.halls.flatMap(({ records }) => records.filter(({ data }) => data === parts.oddTag).map(({ position }) => position));
    return places.length ? new OddOne(parts, places) : null;
  }
  private constructor({ ride, oddTag, wagon, sounds, isFound, isStill, saying, onFound }: OddParts, places: THREE.Vector3[]) {
    this.ride = ride;
    this.oddTag = oddTag;
    this.sounds = sounds;
    this.isStill = isStill;
    this.saying = saying;
    this.body = wagon.body;
    this.cutOut = paper(cutOutOdd(ride));
    this.cutOut.visible = false;
    this.body.add(this.cutOut);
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
    return this.spots.length > 0 && this.since === null && tag === this.oddTag ? FOUND.reach : undefined;
  }

  update(dt: number): void {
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
    cutOut.visible = since < hasLanded;
    cutOut.position.lerpVectors(this.from, STAGE, left).add(new THREE.Vector3(x, y, 0)).lerp(HOME, back);
    cutOut.rotation.set(0, yaw, roll * (1 - back) + (this.isStill ? 0 : (1 - left) * 1.4));
    const side = THREE.MathUtils.lerp(0.12 + (SHOW_SIDE - 0.12) * left, GONE, back);
    cutOut.scale.set(side * wide, side * tall, 1);
    if (since >= hasLanded) this.sounds.plate();
  }

  dispose(): void {
    const { geometry, material } = this.cutOut;
    geometry.dispose();
    material.map!.dispose();
    material.dispose();
  }
}

function paper(picture: HTMLCanvasElement): THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial> {
  const map = canvasTexture(picture);
  const material = new THREE.MeshStandardMaterial({ map, roughness: 0.95, side: THREE.DoubleSide, alphaTest: 0.5, emissive: "#fff", emissiveMap: map, emissiveIntensity: 0.34, envMapIntensity: 0.4 });
  litByHalls(material);
  readable(material);
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), material);
  mesh.castShadow = true;
  return mesh;
}
