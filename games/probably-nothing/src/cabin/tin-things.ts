import * as THREE from "three";
import { clamp } from "../engine/math.ts";
import { FONTS } from "../engine/text.ts";
import type { Grip } from "../play/hands.ts";
import type { InTheTin } from "../story/script.ts";
import { board, Label, PAINT, plain, put, turned, Workbench } from "../world/workshop.ts";

const hand = (text: string, size: number, color?: string) => ({ text, size, font: FONTS.hand, weight: 400, ...(color && { color }) });
const HELD = { distance: 0.62, seconds: 0.4 };
/** How bright paper is under the lamp, right before somebody's eyes. */
const DIMMED = 0.42;

interface Thing {
  grip: Extract<Grip, { verb: "press" }>;
  object: THREE.Group;
  home: { position: THREE.Vector3; turn: THREE.Quaternion };
  /** Metres, and how much of the picture it takes when it is held up. */
  width: number;
  height: number;
  share: number;
  papers: THREE.MeshStandardMaterial[];
  /** 0 in the tin, 1 before the player's eyes. */
  lifted: number;
}

/** What GM-9 has been sitting on. The tin stands open, each thing looks out of it, and whoever wants to know lifts it out. */
export class TinThings {
  readonly group: THREE.Group;
  private readonly things: Record<InTheTin, Thing>;
  private held: Thing | null = null;
  private onPutBack: (() => void) | null = null;

  /** `isAsked` says which of them it is the turn of, and `touch` that somebody has taken hold of it. */
  static async load(on: THREE.Object3D, isAsked: (id: InTheTin) => boolean, touch: (id: InTheTin) => void): Promise<TinThings> {
    const [open, gingerbread, card, letter] = await Promise.all([
      // The lid leans on the wall behind, and what is dark is the inside.
      new Workbench("tin-open").add("matt", put(turned(0.186, 0.186, 0.004, 44, 0.001), 0, 0.1235, 0), "#3a2118").add("gloss", put(turned(0.206, 0.206, 0.03, 44, 0.008), 0.02, 0.25, -0.17, { tilt: Math.PI / 2 - 0.22 }), "#a92c20").glue(),
      new Workbench("gingerbread").add("matt", put(plain(new THREE.CylinderGeometry(0.066, 0.066, 0.018, 36).rotateX(Math.PI / 2)), 0, 0, 0), "#b8692f")
        .add("matt", put(plain(new THREE.SphereGeometry(0.009, 14, 10)), -0.022, 0.018, 0.01), PAINT.cream).add("matt", put(plain(new THREE.SphereGeometry(0.009, 14, 10)), 0.022, 0.018, 0.01), PAINT.cream)
        .add("matt", put(plain(new THREE.TorusGeometry(0.028, 0.005, 8, 24, Math.PI).rotateZ(Math.PI)), 0, -0.006, 0.01), PAINT.cream).glue(),
      new Workbench("tin-card").add("card", put(board(0.2, 0.15, 0.003, 0.001), 0, 0, 0), "#ffe27a").glue(),
      new Workbench("tin-letter").add("card", put(board(0.22, 0.165, 0.003, 0.001), 0, 0, 0), "#fbf0d4").glue(),
    ]);
    const onCard = new Label([hand("Lucía's.", 34), hand("Not ours.", 26), hand("Keep it safe till she asks.", 17)], 0.19, 0.14, { background: "#ffe27a", ink: "#33271d" });
    const onLetter = new Label([hand("TOO MANY. SENT BACK.", 13, "#b8331f"), hand("Mamá rang. It arrived.", 21), hand("They all arrived.", 21), hand("It's for my flight home.", 17), hand("Ines", 21)], 0.21, 0.155, { background: "#fbf0d4", ink: "#2f4a80" });
    const stamp = new Label([hand("$140", 13)], 0.036, 0.042, { background: "#efb52f", ink: "#33271d", border: "#a9741c" });
    for (const label of [onCard, onLetter]) label.mesh.position.z = 0.002;
    stamp.mesh.position.set(0.093, 0.068, 0.0035);
    stamp.mesh.rotation.z = -0.12;
    card.add(onCard.mesh);
    letter.add(onLetter.mesh, stamp.mesh);

    const group = new THREE.Group().add(open);
    const thing = (id: InTheTin, object: THREE.Group, at: readonly [number, number, number], turn: readonly [number, number, number], width: number, height: number, share: number, papers: Label[] = []): Thing => {
      object.position.set(...at);
      object.rotation.set(...turn);
      group.add(object);
      return {
        object, width, height, share, papers: papers.map(({ mesh }) => mesh.material), lifted: 0, home: { position: object.position.clone(), turn: object.quaternion.clone() },
        grip: { id, verb: "press", on: group, object, radius: 0.09, get enabled() { return isAsked(id); }, onPress: () => touch(id) },
      };
    };
    // Each looks out over the one before it, so none is hidden by its turn.
    const things = {
      gingerbread: thing("gingerbread", gingerbread, [-0.07, 0.165, 0.09], [-0.15, 0.1, 0.2], 0.132, 0.132, 0.62),
      card: thing("card", card, [0.05, 0.185, 0.02], [-0.12, 0, -0.1], 0.2, 0.15, 1, [onCard]),
      letter: thing("letter", letter, [-0.04, 0.215, -0.06], [-0.12, 0, 0.07], 0.22, 0.165, 1, [onLetter, stamp]),
    };
    on.add(group);
    return new TinThings(group, things);
  }
  private constructor(group: THREE.Group, things: Record<InTheTin, Thing>) {
    [this.group, this.things] = [group, things];
  }

  get grips(): Grip[] {
    return Object.values(this.things).map(({ grip }) => grip);
  }
  get isHeld(): boolean {
    return this.held !== null;
  }
  readonly distance = HELD.distance;
  lift(id: InTheTin): void {
    this.held = this.things[id];
  }
  holds(id: InTheTin): boolean {
    return this.held === this.things[id];
  }
  /** Not before it has been seen. Tells whether something was put back. */
  putBack(): boolean {
    if (!this.held || this.held.lifted < 0.5) return false;
    this.held = null;
    this.onPutBack?.();
    return true;
  }
  /** Resolves once it is on its way back into the tin. */
  whenPutBack(): Promise<void> {
    return this.held ? new Promise((done) => (this.onPutBack = done)) : Promise.resolve();
  }

  /** Call it once the camera is where it will be. `kept` is the share of the picture, from below, for whoever speaks. */
  update(dt: number, camera: THREE.PerspectiveCamera, kept: number): void {
    const high = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * HELD.distance;
    const fromCamera = this.group.matrixWorld.clone().invert().multiply(camera.matrixWorld);
    const [at, turn, size] = [new THREE.Vector3(), new THREE.Quaternion(), new THREE.Vector3()];
    for (const thing of Object.values(this.things)) {
      const { object, home, width, height, share, papers } = thing;
      const isHeld = thing === this.held;
      if (!isHeld && thing.lifted === 0) continue;
      thing.lifted = clamp(thing.lifted + (isHeld ? dt : -dt) / HELD.seconds, 0, 1);
      const t = thing.lifted * thing.lifted * (3 - 2 * thing.lifted);
      new THREE.Matrix4().makeTranslation(0, high * kept, -HELD.distance).premultiply(fromCamera).decompose(at, turn, size);
      const fits = Math.min((2 * high * camera.aspect * 0.9) / width, (2 * high * (1 - kept) * 0.8) / height) * share;
      object.position.lerpVectors(home.position, at, t);
      object.quaternion.slerpQuaternions(home.turn, turn, t);
      object.scale.setScalar(1 + (Math.min(fits, 0.42 / width) * size.x - 1) * t);
      for (const paper of papers) paper.color.setScalar(1 - (1 - DIMMED) * t);
    }
  }
}
