import * as THREE from "three";
import { smoothstep } from "../../engine/math.ts";
import { board, cord, PAINT, plain, put, turned, Workbench } from "../../world/workshop.ts";
import { coin } from "./coins.ts";
import { ball } from "./shapes.ts";
import { Sight, type SightHost, type Spot, sway } from "./sight.ts";

const RADIUS = 0.36;
/** Seconds from one time that it pulls the blanket up to the next. */
const EVERY = 6;

/** The first coin there was, in a doll's bed, with its nightcap on. It has seen who comes, and pulls the blanket up. */
export class SleepingCoin extends Sight {
  protected readonly still = 3.4;
  private readonly sleeper: THREE.Group;
  private readonly blanket: THREE.Group;
  static async load(host: SightHost, spot: Spot): Promise<Sight> {
    const [bed, blanket, sleeper, cap] = await Promise.all([dollsBed(), overBlanket(), coin("bitcoin", RADIUS), nightcap()]);
    return new SleepingCoin(host, spot, bed, blanket, sleeper, cap);
  }
  private constructor(host: SightHost, spot: Spot, bed: THREE.Group, blanket: THREE.Group, sleeper: THREE.Group, cap: THREE.Group) {
    super(host, { ...spot, x: 1.75, turn: 0.45 });
    [this.sleeper, this.blanket] = [sleeper, blanket];
    cap.position.set(0, RADIUS * 0.72, 0);
    sleeper.add(cap);
    this.show(bed, blanket, sleeper);
  }
  protected pose(time: number): void {
    const breath = sway(time, 3.2);
    const part = time % EVERY;
    const hides = smoothstep(1.6, 2.1, part) * (1 - smoothstep(4.6, 5.6, part));
    this.sleeper.position.set(0, 0.66 - hides * 0.19 + breath * 0.025, -0.27 + hides * 0.12);
    this.sleeper.rotation.set(-0.62 - hides * 0.25, 0, Math.sin(time * 0.9) * 0.04);
    this.blanket.position.set(0, 0.4, 0.2 - hides * 0.13);
    this.blanket.scale.set(1, 1 + breath * 0.18 + hides * 0.12, 1 + hides * 0.12);
  }
}

/** Its head is at -z, and it is lower at the foot, so that whoever comes sees who is in it. */
function dollsBed(): Promise<THREE.Group> {
  const bench = new Workbench("doll's bed");
  bench.add("wood", put(board(0.98, 0.16, 1.4, 0.05), 0, 0.27, 0));
  for (const [z, high] of [[-0.7, 1.02], [0.7, 0.5]] as const) {
    bench.add("paint", put(board(1, high - 0.2, 0.09, 0.04), 0, (high + 0.14) / 2, z), "#8fd0bd", 0.1);
    for (const side of [-1, 1]) bench.add("wood", put(turned(0.065, 0.065, high, 16, 0.02), side * 0.5, high / 2, z)).add("paint", ball(0.095, side * 0.5, high + 0.05, z), PAINT.yellow, 0);
  }
  bench.add("felt", put(board(0.9, 0.16, 1.28, 0.07), 0, 0.41, 0), "#fff6e8");
  return bench.add("plush", ball(0.36, 0, 0.58, -0.47, [1.05, 0.34, 0.5], 20).rotateX(0.14), "#ffffff").glue();
}
/** From its own upper edge, where it is folded over, down to the foot. */
function overBlanket(): Promise<THREE.Group> {
  const bench = new Workbench("doll's blanket");
  bench.add("knit", ball(0.5, 0, 0.04, 0.08, [1.02, 0.5, 0.86], 24), "#ee8a7a");
  return bench.add("knit", put(turned(0.075, 0.075, 0.94, 14, 0.03), 0, 0.2, -0.24, { lean: Math.PI / 2 }), "#fff0d6").glue();
}
/** For a coin: it sits on the rim, and its end hangs over the side. */
export function nightcap(): Promise<THREE.Group> {
  const bench = new Workbench("nightcap for a coin");
  bench.add("felt", plain(new THREE.ConeGeometry(0.2, 0.34, 18).translate(0, 0.2, 0)), "#7f9fe0").add("felt", put(turned(0.215, 0.215, 0.09, 20, 0.04), 0, 0.05, 0), "#fff6e8");
  return bench.add("felt", cord([[0, 0.3, 0], [0.1, 0.38, 0], [0.22, 0.32, 0.02], [0.27, 0.2, 0.03]], 0.055, 12), "#7f9fe0").add("felt", ball(0.075, 0.28, 0.13, 0.03), "#fff6e8").glue();
}
