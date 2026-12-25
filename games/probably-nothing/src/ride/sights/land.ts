import * as THREE from "three";
import { smoothstep } from "../../engine/math.ts";
import { board, cutOut, PAINT, plain, put, turned, Workbench } from "../../world/workshop.ts";
import { colors, People } from "../rooms/people.ts";
import { ball } from "./shapes.ts";
import { Sight, type SightHost, type Spot } from "./sight.ts";

/** Seconds from one can of sea to the next. The carpet drinks it. */
const EVERY = 5;
const [COAT, FACE, CAP] = colors(["#fff3df", "#ffe2bd", "#4a82bd"]) as [THREE.Color, THREE.Color, THREE.Color];
const POND = { x: 0.24, z: 0.2 };

/** Somebody has bought a square of carpet with a fence round it, and a boat. Now he waters it, for the sea. */
export class Land extends Sight {
  protected readonly still = 2.7;
  private readonly boat: THREE.Group;
  private readonly sea: THREE.Group;
  private readonly can: THREE.Group;
  private readonly drops: THREE.Group;
  private readonly people: People;
  static async load(host: SightHost, spot: Spot): Promise<Sight> {
    const sea = new Workbench("a small sea").add("felt", put(turned(0.4, 0.4, 0.024, 36, 0.01).scale(1.15, 1, 0.85), 0, 0, 0), "#6fb4ee").add("felt", put(turned(0.27, 0.27, 0.03, 32, 0.01).scale(1.15, 1, 0.85), 0, 0.002, 0), "#a5d6fa");
    const drops = new Workbench("drops of sea");
    for (let i = 0; i < 5; i++) drops.add("gloss", ball(0.028, ((i * 7) % 5) * 0.02 - 0.04, -i * 0.085, (i % 3) * 0.02, [1, 1.4, 1], 8), "#6fb4ee");
    const people = await People.load(["cap"], { isPlain: host.services.gfx.quality === "low" });
    const [lawn, boat, can, ...rest] = await Promise.all([garden(), sailingBoat(), wateringCan(), sea.glue(), drops.glue()]);
    return new Land(host, spot, people, { lawn, boat, can, sea: rest[0], drops: rest[1] });
  }
  private constructor(host: SightHost, spot: Spot, people: People, { lawn, boat, can, sea, drops }: Record<"lawn" | "boat" | "can" | "sea" | "drops", THREE.Group>) {
    super(host, { ...spot, x: 1.75, turn: 0.3 });
    [this.boat, this.can, this.sea, this.drops, this.people] = [boat, can, sea, drops, people];
    this.show(lawn, boat, can, sea, drops);
    this.group.add(people.group);
  }
  protected pose(time: number): void {
    const { people } = this;
    const part = time % EVERY;
    const pours = smoothstep(0.5, 0.9, part) * (1 - smoothstep(2.5, 2.9, part));
    const wet = smoothstep(1, 2.6, part) * (1 - smoothstep(3.1, 4.7, part));
    this.sea.position.set(POND.x, 0.055, POND.z);
    this.sea.scale.set(wet + 0.001, 1, wet + 0.001);
    // As long as there is a sea, it is at sea.
    this.boat.position.set(POND.x, 0.07 + wet * 0.05 + Math.sin(time * 4) * 0.015 * wet, POND.z);
    this.boat.rotation.set(0, 0.35, 0.3 * (1 - smoothstep(0.1, 0.5, wet)) + Math.sin(time * 2.8) * 0.12 * wet);
    people.begin();
    people.wear("cap", people.draw({ x: -0.42, y: 0.05, z: -0.05, size: 0.95, turn: 0.75, tilt: pours * 0.12, looks: -0.15, nods: 0.12 + pours * 0.1, color: COAT, wood: FACE }), CAP);
    people.end();
    this.can.position.set(-0.13, 0.36 + pours * 0.14, 0.3);
    this.can.rotation.set(0, -0.35, -0.75 * pours);
    this.drops.visible = pours > 0.9;
    this.drops.position.set(0.17, 0.42 - (time * 1.6 % 0.085), 0.24);
  }
  override dispose(): void {
    this.people.group.removeFromParent();
    this.people.dispose();
    super.dispose();
  }
}

function garden(): Promise<THREE.Group> {
  const bench = new Workbench("land");
  bench.add("plush", put(board(1.4, 0.07, 1.25, 0.03), 0, 0.02, 0), "#7cc46e");
  for (const x of [-1, 1]) for (let i = 0; i < 4; i++) bench.add("paint", put(board(0.12, 0.3, 0.05, 0.022), x * 0.68, 0.18, -0.54 + i * 0.36, { turn: Math.PI / 2 }), "#fffaf0", 0);
  for (let i = 0; i < 4; i++) bench.add("paint", put(board(0.12, 0.3, 0.05, 0.022), -0.42 + i * 0.28, 0.18, -0.6), "#fffaf0", 0);
  for (const x of [-1, 1]) bench.add("paint", put(board(0.05, 0.06, 1.25, 0.02), x * 0.68, 0.22, 0), "#fffaf0", 0);
  bench.add("paint", put(board(1.36, 0.06, 0.05, 0.02), 0, 0.22, -0.6), "#fffaf0", 0);
  for (const [x, z, color] of [[-0.5, 0.42, "#f79ab5"], [0.52, -0.38, "#f7cf7a"], [-0.52, -0.4, "#ffffff"]] as const) bench.add("felt", put(turned(0.02, 0.02, 0.12, 8, 0.006), x, 0.1, z), "#4f9a57").add("felt", ball(0.06, x, 0.18, z, [1, 0.6, 1], 12), color).add("felt", ball(0.027, x, 0.21, z), PAINT.yellow);
  return bench.glue();
}
function sailingBoat(): Promise<THREE.Group> {
  const bench = new Workbench("sailing boat");
  bench.add("gloss", ball(0.25, 0, 0.13, 0, [1.25, 0.55, 0.62], 20), "#e2523f").add("gloss", put(board(0.46, 0.05, 0.22, 0.022), 0, 0.2, 0), PAINT.cream);
  bench.add("wood", put(turned(0.022, 0.026, 0.62, 12, 0.008), 0, 0.5, 0));
  const sail = (points: readonly (readonly [number, number])[]) => cutOut(new THREE.Shape(points.map(([x, y]) => new THREE.Vector2(x, y))), 0.03, 0.008);
  bench.add("felt", put(sail([[0.04, 0.02], [0.32, 0.02], [0.04, 0.5]]), 0, 0.28, -0.015), "#fff6e8").add("felt", put(sail([[-0.04, 0.02], [-0.04, 0.4], [-0.24, 0.02]]), 0, 0.28, -0.015), "#f7cf7a");
  return bench.add("felt", ball(0.04, 0, 0.83, 0), "#e2523f").glue();
}
/** Its middle is at the origin, and it pours towards +x. */
function wateringCan(): Promise<THREE.Group> {
  const bench = new Workbench("watering can");
  bench.add("gloss", put(turned(0.1, 0.12, 0.2, 18, 0.03), 0, 0, 0), "#f7cf7a").add("gloss", put(turned(0.03, 0.04, 0.24, 12, 0.01), 0, 0, 0, { lean: -0.95 }).translate(0.18, 0.05, 0), "#f7cf7a").add("gloss", ball(0.055, 0.29, 0.14, 0, [0.8, 1, 1]), "#ee8a7a");
  return bench.add("gloss", put(plain(new THREE.TorusGeometry(0.09, 0.024, 8, 16, Math.PI)), 0, 0, 0, { lean: Math.PI / 2 }).translate(-0.1, 0.02, 0), "#ee8a7a").glue();
}
