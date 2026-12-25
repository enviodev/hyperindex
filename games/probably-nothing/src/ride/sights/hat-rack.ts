import * as THREE from "three";
import { clamp } from "../../engine/math.ts";
import { posed, Troupe } from "../../life/bodies.ts";
import { PAINT, put, turned, Workbench } from "../../world/workshop.ts";
import { colors } from "../rooms/people.ts";
import { ball } from "./shapes.ts";
import { Sight, type SightHost, type Spot } from "./sight.ts";

/** Everybody who has been along here has left one, from the first ride to the last. The lowest hook is free. */
const HATS = [
  { id: "nightcap", y: 1.02, turn: -0.9 },
  { id: "hardHat", y: 1.12, turn: 0.75 },
  { id: "cap", y: 1.42, turn: -0.45 },
  { id: "bowler", y: 1.62, turn: 0.4 },
] as const;
const [BLUE, CORAL, PLUM] = colors(["#7f9fe0", "#ee8a7a", "#7a5a92"]) as [THREE.Color, THREE.Color, THREE.Color];
const PAINTS: Partial<Record<(typeof HATS)[number]["id"], THREE.Color>> = { nightcap: BLUE, cap: CORAL, bowler: PLUM };
const EVERY = 3.6;
const ARM = 0.4;

/** One of each hat. As one passes, they are raised, one after the other. */
export class HatRack extends Sight {
  protected readonly still = 0.6;
  private readonly hats: Troupe;
  private readonly at = new THREE.Matrix4();
  static async load(host: SightHost, spot: Spot): Promise<Sight> {
    const [hats, rack] = await Promise.all([Troupe.load(HATS.map(({ id }) => id), true), coatRack()]);
    return new HatRack(host, spot, hats, rack);
  }
  private constructor(host: SightHost, spot: Spot, hats: Troupe, rack: THREE.Group) {
    super(host, { ...spot, x: 1.75, turn: 0.2 });
    this.hats = hats;
    this.show(rack);
    this.group.add(hats.group);
  }
  protected pose(time: number): void {
    this.hats.begin();
    for (const [i, { id, y, turn }] of HATS.entries()) {
      const raised = Math.sin(clamp((time % EVERY - 0.3 - i * 0.5) / 0.7, 0, 1) * Math.PI);
      const out = id === "bowler" ? 0 : ARM;
      // They were made for a head, whose middle is 20 centimetres up.
      this.hats.add(id, posed(this.at, Math.sin(turn) * out * 1.25, y - 0.45 + raised * 0.17, Math.cos(turn) * out * 0.55, { turn: turn * 0.6, lean: -raised * 0.22 * Math.sign(turn), size: 0.95 }), PAINTS[id]);
    }
    this.hats.end();
  }
  override dispose(): void {
    // The shapes of the hats are everybody's.
    this.hats.group.removeFromParent();
    this.hats.dispose();
    super.dispose();
  }
}
function coatRack(): Promise<THREE.Group> {
  const bench = new Workbench("hat rack").add("wood", put(turned(0.06, 0.075, 1.56, 18, 0.03), 0, 0.8, 0)).add("paint", put(turned(0.3, 0.36, 0.1, 28, 0.04), 0, 0.05, 0), PAINT.teal, 0).add("paint", ball(0.1, 0, 1.6, 0), PAINT.yellow, 0);
  for (const { id, y, turn } of [...HATS, { id: "free", y: 0.82, turn: 0.1 }]) {
    if (id === "bowler") continue;
    const [x, z] = [Math.sin(turn) * ARM * 1.25, Math.cos(turn) * ARM * 0.55];
    const long = Math.hypot(x, z);
    bench.add("wood", put(turned(0.035, 0.045, long, 12, 0.012), 0, long / 2, 0, { tilt: Math.PI / 2 }).rotateY(Math.atan2(x, z)).translate(0, y - 0.1, 0)).add("paint", ball(0.065, x, y - 0.08, z), PAINT.yellow, 0);
  }
  return bench.glue();
}
