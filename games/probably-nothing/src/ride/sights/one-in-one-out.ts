import * as THREE from "three";
import { smoothstep } from "../../engine/math.ts";
import { board, glassMaterial, PAINT, plain, put, turned, Workbench } from "../../world/workshop.ts";
import { coin } from "./coins.ts";
import { lapAt, passes } from "./laps.ts";
import { ball } from "./shapes.ts";
import { Sight, type SightHost, type Spot } from "./sight.ts";

const EVERY = 5;
const WHEEL = { y: 1.62, radius: 0.36 };
const HIGH = 1.16;
const LOW = 0.5;

/** One string over one wheel. A dollar goes down into the jar, and a coin comes up: the same number of each, always. */
export class OneInOneOut extends Sight {
  protected readonly still = 2;
  private readonly wheel: THREE.Group;
  private readonly note: THREE.Group;
  private readonly coin: THREE.Group;
  private readonly strings: readonly THREE.Group[];
  static async load(host: SightHost, spot: Spot): Promise<Sight> {
    const string = () => new Workbench("string for a dollar").add("felt", put(turned(0.014, 0.014, 1, 8, 0.003), 0, -0.5, 0), "#fff6e8").glue();
    const [stand, wheel, note, dollar, ...strings] = await Promise.all([gallows(), pulley(), dollarNote(), coin("dollar", 0.22), string(), string()]);
    const jar = new Workbench("dollar jar").add("gloss", put(turned(0.31, 0.29, 0.56, 28, 0.07), 0, 0.42, 0));
    const glass = await jar.glue();
    glass.traverse((node) => {
      if (!(node instanceof THREE.Mesh)) return;
      node.material = glassMaterial();
      node.castShadow = false;
    });
    glass.position.x = -WHEEL.radius;
    return new OneInOneOut(host, spot, { stand, wheel, note, dollar, glass, strings });
  }
  private constructor(host: SightHost, spot: Spot, { stand, wheel, note, dollar, glass, strings }: { stand: THREE.Group; wheel: THREE.Group; note: THREE.Group; dollar: THREE.Group; glass: THREE.Group; strings: THREE.Group[] }) {
    // The counters of the bank are in the middle of the hall.
    super(host, { ...spot, x: 1.72, turn: 0.3 });
    [this.wheel, this.note, this.coin, this.strings] = [wheel, note, dollar, strings];
    wheel.position.set(0, WHEEL.y, 0);
    this.show(stand, wheel, note, dollar, ...strings);
    this.group.add(glass);
  }
  protected pose(time: number): void {
    const { part } = lapAt(time, { every: EVERY, seed: this.seed });
    const down = smoothstep(0.5, 2, part) * (1 - smoothstep(3, 4.5, part));
    const heights = [HIGH - (HIGH - LOW) * down, LOW + (HIGH - LOW) * down] as const;
    this.wheel.rotation.z = (down * (HIGH - LOW)) / WHEEL.radius;
    this.note.position.set(-WHEEL.radius, heights[0], 0);
    this.note.rotation.set(0, Math.sin(time * 1.3) * 0.12, 0);
    this.coin.position.set(WHEEL.radius, heights[1], 0);
    this.coin.rotation.set(0, Math.sin(time * 1.1 + 1) * 0.3, 0);
    for (const [i, string] of this.strings.entries()) {
      string.position.set((i ? 1 : -1) * WHEEL.radius, WHEEL.y, 0);
      string.scale.y = WHEEL.y - heights[i]! - (i ? 0.2 : 0.1);
    }
  }
  protected override sounds(before: number, time: number): void {
    if (passes(before, time, 2, { every: EVERY, seed: this.seed })) this.host.services.audio.plate();
  }
}
function gallows(): Promise<THREE.Group> {
  const bench = new Workbench("frame for a wheel");
  bench.add("wood", put(board(1.36, 0.12, 0.62, 0.05), 0, 0.06, 0));
  // Behind the wheel, so that nothing hides what goes up and down.
  bench.add("paint", put(board(0.13, 1.6, 0.12, 0.05), 0, 0.9, -0.2), PAINT.cream, 0).add("wood", put(turned(0.05, 0.05, 0.26, 14, 0.015), 0, WHEEL.y, -0.1, { tilt: Math.PI / 2 }));
  // What came in before lies in the jar.
  for (let i = 0; i < 6; i++) bench.add("paper", put(board(0.36, 0.035, 0.2, 0.012), -WHEEL.radius + Math.sin(i * 2.1) * 0.03, 0.2 + i * 0.036, Math.cos(i * 1.7) * 0.03, { turn: Math.sin(i * 2.7) * 0.3 }), i % 2 ? "#8fd6a4" : "#b9e8c2");
  // The glass alone is hardly seen: its rim says that it is a jar.
  for (const [y, radius] of [[0.15, 0.29], [0.7, 0.3]] as const) bench.add("gloss", plain(new THREE.TorusGeometry(radius, 0.026, 8, 32).rotateX(Math.PI / 2).translate(-WHEEL.radius, y, 0)), "#8dbdf5");
  bench.add("felt", ball(0.26, WHEEL.radius, 0.17, 0, [1, 0.32, 0.9]), "#fff0d6");
  return bench.glue();
}
function pulley(): Promise<THREE.Group> {
  const bench = new Workbench("pulley").add("paint", plain(new THREE.TorusGeometry(WHEEL.radius - 0.05, 0.055, 10, 36)), "#ee8a7a", 0).add("paint", put(turned(0.08, 0.08, 0.12, 18, 0.03), 0, 0, 0, { tilt: Math.PI / 2 }), PAINT.yellow, 0);
  for (const turn of [0, 1, 2]) bench.add("paint", put(board(0.6, 0.07, 0.06, 0.025), 0, 0, 0, { lean: (turn * Math.PI) / 3 }), PAINT.cream, 0);
  return bench.glue();
}
/** Green, with a round in the middle, on a wooden peg. */
function dollarNote(): Promise<THREE.Group> {
  const bench = new Workbench("dollar note").add("paper", put(board(0.46, 0.24, 0.024, 0.01), 0, 0, 0), "#8fd6a4").add("paper", put(board(0.4, 0.18, 0.03, 0.01), 0, 0, 0), "#cdf0d3");
  bench.add("paper", put(turned(0.075, 0.075, 0.04, 22, 0.01), 0, 0, 0, { tilt: Math.PI / 2 }), "#4f9a63");
  for (const side of [-1, 1]) bench.add("paper", put(turned(0.022, 0.022, 0.036, 10, 0.006), side * 0.15, 0, 0, { tilt: Math.PI / 2 }), "#4f9a63");
  return bench.add("wood", put(board(0.05, 0.13, 0.06, 0.015), 0, 0.12, 0)).glue();
}
