import * as THREE from "three";
import { FONTS } from "../../engine/text.ts";
import { loadModel, place } from "../../world/assets.ts";
import { board, glassMaterial, Label, PAINT, plain, put, turned as lathed, Workbench } from "../../world/workshop.ts";
import type { Grip, Socket } from "../hands.ts";
import { Machine, type MachineSounds, turned } from "./machine.ts";

/** The machine starts with as many of each, and never lets the two numbers multiplied together shrink. */
const START = 6;
const FORSALE = 3;
/** How many yams the machine wants for its next lemon, when it has this many left. In whole yams: what is over is settled with the next one. */
export function yamsForNext(lemonsLeft: number): number {
  const yamsWith = (lemons: number) => Math.floor((START * START) / lemons);
  return yamsWith(lemonsLeft - 1) - yamsWith(lemonsLeft);
}
const ALL_YAMS = Array.from({ length: FORSALE }, (_, i) => yamsForNext(START - i)).reduce((sum, yams) => sum + yams, 0);

const TUBE = { radius: 0.088, height: 0.92, x: 0.24, z: -0.13, bottom: 0.17 };
/** How high one of them stands in its tube. */
const PITCH = { lemon: 0.083, yam: 0.072 };
const DISH = { y: 0.125, z: 0.13, apart: 0.17 };

/** Two glass tubes, one of lemons and one of yams. Put enough yams in the dimples and a lemon comes out. Nobody works here. */
export class Tubes extends Machine {
  /** Told of each lemon that comes out. Its grip is in `grips` already, and goes to `lemonSockets`. */
  onLemon: ((lemon: THREE.Object3D, sold: number) => void) | null = null;
  /** Where lemons can be carried. The job adds its own. */
  readonly lemonSockets: Socket[] = [];
  sold = 0;
  private readonly lemons: THREE.Object3D[];
  private readonly inTube: THREE.Object3D[];
  private readonly loose: { object: THREE.Object3D; grip: Grip }[];
  private readonly lids: THREE.Group[];
  private readonly labels: Label[];
  private readonly filled: (THREE.Object3D | null)[] = [null, null, null];
  private busy = false;

  static async load(sounds: MachineSounds): Promise<Tubes> {
    const bench = new Workbench("tubes");
    const { x, z, radius, height, bottom } = TUBE;
    bench.add("paint", put(board(0.9, 0.12, 0.34, 0.02), 0, 0.06, z + 0.01), PAINT.green, 0.6);
    bench.add("paint", put(board(0.94, 0.03, 0.36, 0.012), 0, 0.135, z + 0.01), PAINT.cream, 0.7);
    for (const [side, color] of [[-1, PAINT.yellow], [1, PAINT.orange]] as const) {
      bench.add("paint", put(lathed(radius + 0.03, radius + 0.035, 0.05, 32, 0.01), side * x, bottom, z), color, 0.6);
      bench.add("paint", put(lathed(radius + 0.03, radius + 0.03, 0.035, 32, 0.01), side * x, bottom + height, z), color, 0.6);
      bench.add("wood", put(lathed(0.035, 0.035, 0.03, 20), side * x, bottom + height + 0.03, z));
      // Rings of tape, to count by.
      for (let i = 1; i <= 3; i++) bench.add("matt", put(plain(new THREE.CylinderGeometry(radius + 0.0015, radius + 0.0015, 0.006, 32, 1, true)), side * x, bottom + 0.025 + i * 3 * (side < 0 ? PITCH.lemon : PITCH.yam), z), "#e9d9a6");
    }
    for (const side of [-1, 1]) bench.add("wood", put(lathed(0.012, 0.012, height, 12, 0.002), side * 0.41, bottom + height / 2, z));
    bench.add("wood", put(board(0.9, 0.03, 0.05, 0.008), 0, bottom + height, z - 0.07));
    // The dish the yams go in, and a gutter for lemons on the other side.
    bench.add("paint", put(board(0.62, 0.05, 0.2, 0.02), 0.27, DISH.y - 0.03, DISH.z), PAINT.teal, 0.6);
    for (let i = 0; i < 3; i++) {
      bench.add("matt", put(lathed(0.058, 0.058, 0.004, 26, 0.001), dimpleX(i), DISH.y - 0.004, DISH.z), "#14282a");
      bench.add("paint", put(plain(new THREE.TorusGeometry(0.06, 0.008, 8, 30)), dimpleX(i), DISH.y - 0.004, DISH.z, { tilt: Math.PI / 2 }), PAINT.cream);
    }
    bench.add("paint", put(board(0.4, 0.02, 0.18, 0.008), -0.3, 0.07, DISH.z, { lean: 0.09 }), PAINT.yellow, 0.7);
    for (const edge of [-1, 1]) bench.add("paint", put(board(0.4, 0.06, 0.02, 0.008), -0.3, 0.09, DISH.z + edge * 0.09, { lean: 0.09 }), PAINT.red, 0.7);
    // A basket of yams somebody left.
    bench.add("wood", put(board(0.34, 0.02, 0.3, 0.008), 0.87, 0.012, 0.06));
    for (const [w, d, px, pz] of [[0.36, 0.02, 0.87, 0.21], [0.36, 0.02, 0.87, -0.09], [0.02, 0.3, 0.7, 0.06], [0.02, 0.3, 1.04, 0.06]] as const) for (let i = 0; i < 2; i++) bench.add("wood", put(board(w, 0.035, d, 0.006), px, 0.045 + i * 0.045, pz));

    const lid = () => new Workbench("lid").add("paint", put(lathed(0.054, 0.056, 0.014, 26, 0.004), 0, 0, 0), PAINT.red, 0.5).add("paint", put(lathed(0.014, 0.016, 0.022, 16), 0, 0.014, 0), PAINT.cream).glue();
    const [lemon, yam] = await Promise.all([loadModel("lemon"), loadModel("sweet_potato")]);
    const lemons = await Promise.all(Array.from({ length: START }, () => place("lemon", { height: 0.12 })));
    const yams = await Promise.all(Array.from({ length: START + ALL_YAMS }, () => place("sweet_potato", { height: 0.145 })));
    // They turn about their middles.
    const centred = (object: THREE.Group, size: THREE.Vector3) => {
      for (const mesh of object.children) mesh.position.y = -size.y / 2;
      return new THREE.Group().add(object);
    };
    return new Tubes(sounds, await bench.glue(), lemons.map((one) => centred(one, lemon.size)), yams.map((one) => centred(one, yam.size)), await Promise.all([lid(), lid(), lid()]));
  }
  private constructor(sounds: MachineSounds, frame: THREE.Group, lemons: THREE.Object3D[], yams: THREE.Object3D[], lids: THREE.Group[]) {
    super(sounds);
    this.group.add(frame);
    for (const side of [-1, 1]) {
      const glass = new THREE.Mesh(new THREE.CylinderGeometry(TUBE.radius, TUBE.radius, TUBE.height, 36, 1, true), glassMaterial());
      glass.position.set(side * TUBE.x, TUBE.bottom + TUBE.height / 2, TUBE.z);
      glass.renderOrder = 2;
      this.group.add(glass);
    }
    this.labels = [["LEMONS", -TUBE.x], ["YAMS", TUBE.x]].map(([text, x]) => {
      const label = new Label([{ text: text as string, size: 46, font: FONTS.hand, weight: 400 }], 0.21, 0.056, { background: "#f6ecd2", ink: "#3a2a1c" });
      label.mesh.position.set(x as number, 0.062, TUBE.z + 0.181);
      return label;
    });
    const nobody = new Label([{ text: "NOBODY WORKS HERE", size: 40, font: FONTS.hand, weight: 400 }], 0.42, 0.07, { background: "#f2bd3c", ink: "#3a2a1c" });
    nobody.mesh.position.set(0, TUBE.bottom + TUBE.height + 0.075, TUBE.z - 0.05);
    nobody.mesh.rotation.z = -0.03;
    this.labels.push(nobody);
    for (const { mesh } of this.labels) this.group.add(mesh);
    this.lemons = lemons.map((lemon, i) => this.moving(lemon, ...this.placeOf("lemon", i).toArray()));
    for (const lemon of this.lemons) lemon.rotation.z = Math.PI / 2;
    this.inTube = yams.slice(0, START).map((yam, i) => this.moving(yam, ...this.placeOf("yam", i).toArray()));
    for (const [i, yam] of this.inTube.entries()) yam.quaternion.copy(layYam(i));
    this.loose = yams.slice(START).map((object, i) => {
      this.moving(object, 0.79 + (i % 2) * 0.155, 0.075 + Math.floor(i / 4) * 0.07, 0.0 + (Math.floor(i / 2) % 2) * 0.12);
      object.quaternion.copy(turned(0.2, i * 1.3, Math.PI / 2 + 0.1));
      const grip: Grip = {
        id: `yam-${i}`, on: this.group, object, radius: 0.09, enabled: true, verb: "carry", mass: 0.2, sockets: this.sockets,
        onDrop: (socket) => {
          if (socket) this.feed(object, grip, this.sockets.indexOf(socket));
        },
      };
      this.grips.push(grip);
      return { object, grip };
    });
    this.lids = lids.map((lid, i) => this.moving(lid, dimpleX(i), DISH.y + 0.004, DISH.z));
    for (let i = 0; i < 3; i++) this.sockets.push({ id: `dimple-${i}`, on: this.group, at: new THREE.Vector3(dimpleX(i), DISH.y + 0.025, DISH.z), accepts: ({ id }) => id.startsWith("yam-") && !this.busy && i < this.wanted && !this.filled[i] });
    this.showPrice();
  }
  /** How many yams the next lemon costs, or 0 when it has sold all it will. */
  get wanted(): number {
    return this.sold < FORSALE ? yamsForNext(START - this.sold) : 0;
  }
  /** Which yam goes where next, for whoever helps. */
  get next(): { grip: Grip; to: Socket } | null {
    const to = this.sockets.find((socket) => socket.accepts(this.loose[0]!.grip));
    const yam = this.loose.find(({ grip }) => grip.enabled);
    return to && yam ? { grip: yam.grip, to } : null;
  }
  private placeOf(what: keyof typeof PITCH, i: number): THREE.Vector3 {
    return new THREE.Vector3((what === "lemon" ? -1 : 1) * TUBE.x, TUBE.bottom + 0.025 + (i + 0.5) * PITCH[what], TUBE.z);
  }
  /** A lid lies on every dimple that doesn't count. */
  private showPrice(): void {
    for (const [i, lid] of this.lids.entries()) {
      const covers = i >= this.wanted;
      this.send(lid, new THREE.Vector3(dimpleX(i), covers ? DISH.y + 0.004 : 0.03, covers ? DISH.z : DISH.z + 0.13), { hop: 0.08, turn: covers ? turned(0) : turned(0.35) });
    }
  }
  private feed(yam: THREE.Object3D, grip: Grip, dimple: number): void {
    grip.enabled = false;
    yam.quaternion.copy(turned(0, dimple * 0.7, Math.PI / 2));
    this.filled[dimple] = yam;
    this.sounds.tock(dimple);
    if (this.filled.filter(Boolean).length < this.wanted) return;
    this.busy = true;
    // Down through the dimples and in at the bottom: the pile goes up, and a lemon comes out.
    const eaten = this.filled.filter((one) => one !== null);
    this.filled.fill(null);
    for (const [i, one] of eaten.entries()) this.send(one, new THREE.Vector3(dimpleX(i), 0.03, DISH.z), { wait: 0.35 + i * 0.12, seconds: 0.3, hop: 0, turn: one.quaternion.clone() });
    this.inTube.unshift(...eaten);
    for (const [i, one] of this.inTube.entries()) {
      const isNew = i < eaten.length;
      if (isNew) this.send(one, new THREE.Vector3(TUBE.x, 0.06, TUBE.z), { wait: 0.35 + i * 0.12, seconds: 0.35, hop: -0.05, turn: layYam(i), then: () => this.send(one, this.placeOf("yam", i), { seconds: 0.35, hop: 0, turn: layYam(i) }) });
      else this.send(one, this.placeOf("yam", i), { wait: 0.7 + i * 0.03, seconds: 0.5, hop: 0, turn: one.quaternion.clone() });
    }
    const lemon = this.lemons.shift()!;
    this.send(lemon, new THREE.Vector3(-TUBE.x, 0.13, DISH.z - 0.04), {
      wait: 1.15, seconds: 0.35, hop: 0, turn: turned(0, 0, Math.PI / 2),
      then: () => this.send(lemon, new THREE.Vector3(-0.44 + this.sold * 0.125, 0.125 + this.sold * 0.011, DISH.z), { seconds: 0.4, hop: 0.05, turn: turned(0, 0, Math.PI / 2 - 5), then: () => this.sell(lemon) }),
    });
    for (const [i, one] of this.lemons.entries()) this.send(one, this.placeOf("lemon", i), { wait: 1.25 + i * 0.04, seconds: 0.25, hop: 0, turn: turned(0, 0, Math.PI / 2) });
  }
  private sell(lemon: THREE.Object3D): void {
    this.sold++;
    this.sounds.pop(1 + this.sold * 0.12);
    this.busy = false;
    this.grips.push({ id: `lemon-${this.sold}`, on: this.group, object: lemon, radius: 0.08, enabled: true, verb: "carry", mass: 0.15, sockets: this.lemonSockets, onDrop: () => {} });
    this.showPrice();
    this.onLemon?.(lemon, this.sold);
  }
  override dispose(): void {
    super.dispose();
    for (const label of this.labels) label.dispose();
  }
}
const dimpleX = (i: number) => 0.1 + i * DISH.apart;
/** On their sides, not quite across, as things that were tipped into a tube lie. */
const layYam = (i: number) => turned(0, i * 0.9, Math.PI / 2 + Math.sin(i * 3) * 0.12);
