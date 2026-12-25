import * as THREE from "three";
import { clamp } from "../engine/math.ts";
import { cutOut, PAINT, plain, put, scrap, Workbench } from "../world/workshop.ts";

/** Metres: how large each gate is, how far from the next, and where the first one stands. */
const GATE = { count: 13, apart: 1.7, first: -4.35, high: 2.5, wide: 3.5, thick: 0.34, post: 0.55 };
/** Seconds from one to the next, and that each takes to come down on it. */
const FALLS = { after: 0.05, seconds: 0.34 };
/** Radians: how far one leans when the next one has it. The last has nothing to lean on. */
const LEANS = { most: 1.16, last: 1.5 };
const COLORS = [PAINT.red, PAINT.yellow, PAINT.teal, PAINT.orange, PAINT.navy] as const;

/** The line goes round to the left, or the first gate would hide all the others. */
function bend(gate: number): { x: number; z: number; turn: number } {
  const turn = Math.max(0, gate) * 0.105;
  const round = GATE.apart / 0.105;
  return { x: -round * (1 - Math.cos(turn)) - 0.7, z: GATE.first - (gate < 0 ? gate * GATE.apart : round * Math.sin(turn)), turn };
}

/** What the railway looks like to somebody very large: thirteen toy gates in a row, and the rails under them. They stood on the biscuit tin as well. */
export class BehindTheWall {
  readonly group: THREE.Group;
  private readonly gates: readonly THREE.Group[];

  static async load(): Promise<BehindTheWall> {
    const { high, wide, thick, post, count, apart } = GATE;
    const arch = new THREE.Shape([[-wide / 2, 0], [-wide / 2, high], [wide / 2, high], [wide / 2, 0], [wide / 2 - post, 0]].map(([x, y]) => new THREE.Vector2(x, y)));
    arch.absarc(0, high - post - (wide / 2 - post) * 0.62, wide / 2 - post, 0, Math.PI, false).lineTo(-wide / 2 + post, 0);
    const gates = await Promise.all(Array.from({ length: count }, (_, i) => new Workbench(`gate ${i}`)
      .add("paint", cutOut(arch as THREE.Shape, thick, 0.03), COLORS[i % COLORS.length]!, 0.4)
      .add("paint", put(plain(new THREE.BoxGeometry(wide + 0.3, 0.3, thick + 0.14)), 0, high + 0.15, thick / 2), PAINT.cream, 0.4).glue()));
    const track = new Workbench("track");
    for (let i = -2; i < count * 2.5; i++) {
      const { x, z, turn } = bend(i / 2.5);
      const [c, s] = [Math.cos(turn), Math.sin(turn)];
      track.add("wood", put(plain(new THREE.BoxGeometry(1.7, 0.06, 0.26)), x, 0.02, z, { turn }), PAINT.orange);
      for (const side of [-0.5, 0.5]) track.add("wood", put(plain(new THREE.BoxGeometry(0.12, 0.1, apart / 2.5 + 0.06)), x + side * c, 0.08, z - side * s, { turn }));
    }
    return new BehindTheWall(gates, await track.glue());
  }
  private constructor(gates: readonly THREE.Group[], track: THREE.Group) {
    this.gates = gates;
    this.group = new THREE.Group().add(track, ...gates);
    for (const [i, gate] of gates.entries()) {
      const { x, z, turn } = bend(i);
      gate.position.set(x, 0, z);
      gate.rotation.set(0, turn, 0, "YXZ");
    }
    this.group.visible = false;
  }
  /** `since` the first one was hit. */
  show(since: number): void {
    for (const [i, gate] of this.gates.entries()) {
      const share = clamp((since - i * FALLS.after) / FALLS.seconds, 0, 1);
      gate.rotation.x = -(share ** 2.2) * (i === this.gates.length - 1 ? LEANS.last : LEANS.most);
    }
  }
  dispose(): void {
    this.group.removeFromParent();
    scrap(this.group);
  }
}
