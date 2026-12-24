import * as THREE from "three";
import { approach } from "../../engine/math.ts";
import { board, PAINT, put, turned as lathed, Workbench } from "../../world/workshop.ts";
import { Machine, type MachineSounds } from "./machine.ts";

/** Two wooden jaws round a plug, with a peg through them. Its origin is the middle of what it holds, and it opens towards +z. */
export class Clasp extends Machine {
  private readonly jaws: THREE.Object3D[];
  private readonly peg: THREE.Object3D;
  private isOpen = false;
  private tuggedFor = 0;

  static async load(sounds: MachineSounds, radius = 0.09): Promise<Clasp> {
    const jaw = (side: 1 | -1) => {
      const bench = new Workbench(`jaw ${side}`);
      bench.add("paint", put(board(0.035, 0.05, radius * 2 + 0.05, 0.01), 0, 0, radius + 0.01), PAINT.red, 0.7);
      return bench.add("paint", put(board(radius + 0.02, 0.05, 0.035, 0.01), -side * (radius / 2), 0, radius * 2 + 0.035), PAINT.red, 0.7).glue();
    };
    const peg = new Workbench("peg").add("wood", put(lathed(0.012, 0.012, 0.1, 14, 0.003), 0, 0, 0)).add("paint", put(lathed(0.026, 0.026, 0.022, 20), 0, 0.055, 0), PAINT.yellow, 0.5);
    const post = new Workbench("clasp").add("paint", put(board(radius * 2 + 0.09, 0.06, 0.04, 0.012), 0, 0, -radius - 0.03), PAINT.navy, 0.6);
    return new Clasp(sounds, await post.glue(), [await jaw(-1), await jaw(1)], await peg.glue(), radius);
  }
  private constructor(sounds: MachineSounds, post: THREE.Group, jaws: THREE.Group[], peg: THREE.Group, radius: number) {
    super(sounds);
    this.group.add(post);
    this.jaws = jaws.map((jaw, i) => this.moving(jaw, (i ? 1 : -1) * (radius + 0.022), 0, -radius));
    this.peg = this.moving(peg, 0, 0.01, radius + 0.035);
  }
  /** Somebody pulls too early: it gives a centimetre, and holds. */
  tug(): void {
    if (this.isOpen) return;
    this.tuggedFor = 0.3;
    this.sounds.creak(0.3);
  }
  open(): void {
    if (this.isOpen) return;
    this.isOpen = true;
    this.sounds.pop();
    this.send(this.peg, this.peg.position.clone().add(new THREE.Vector3(0.16, -0.03, 0.08)), { seconds: 0.5, hop: 0.2, turn: new THREE.Quaternion().setFromEuler(new THREE.Euler(0.3, 0, 1.5)) });
  }
  override update(dt: number): void {
    super.update(dt);
    this.tuggedFor = Math.max(0, this.tuggedFor - dt);
    const given = this.isOpen ? 1.25 : Math.sin((this.tuggedFor / 0.3) * Math.PI) * 0.09;
    for (const [i, jaw] of this.jaws.entries()) jaw.rotation.y = approach(jaw.rotation.y, (i ? 1 : -1) * given, 14, dt);
  }
}
