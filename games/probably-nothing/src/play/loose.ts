import * as THREE from "three";
import { Random } from "../engine/math.ts";
import { markMoving } from "../engine/raytrace-surface.ts";
import { place } from "../world/assets.ts";
import { HALL_LENGTH } from "../world/hall-light.ts";
import { board, PAINT, plain, put, scrap, turned, Workbench } from "../world/workshop.ts";
import type { Grip, Hands } from "./hands.ts";
import type { Loose, Physics } from "./physics.ts";

export interface Spot {
  hall: number;
  /** Which of the toys lies there. */
  toy: number;
  x: number;
  z: number;
  turn: number;
}
/** Toys that lie about, and how far ahead of the wagon they are put down. No hall in sight may ask for a toy that another one has. */
const TOYS = 12;
const HALLS_AHEAD = 4;
/** Beside the track, and short of the shelves. */
const NEAREST = 0.98;
const FURTHEST = 1.3;
/** Metres ahead where one starts to feel what hits it. */
const AWAKE = 22;
/** Let go of sooner than this, it was a tap. */
const TAP_SECONDS = 0.25;

/** One or two on most floors, and none where `isClear` says something else needs the floor. */
export function spotsFor(hashes: readonly string[], isClear: (hall: number) => boolean): Spot[] {
  const spots: Spot[] = [];
  for (const [hall, hash] of hashes.entries()) {
    const random = new Random(`${hash} toys`);
    const count = random.next() < 0.25 ? 0 : random.next() < 0.6 ? 1 : 2;
    const side = random.next() < 0.5 ? -1 : 1;
    for (let i = 0; i < count && isClear(hall); i++) spots.push({ hall, toy: spots.length % TOYS, x: (i ? -side : side) * random.range(NEAREST, FURTHEST), z: -(hall + random.range(0.25, 0.8)) * HALL_LENGTH, turn: random.range(0, Math.PI * 2) });
  }
  return spots;
}

interface Toy {
  object: THREE.Object3D;
  shape: "box" | "ball";
  mass: number;
  grip: Grip;
  /** Its spot in the list, or -1 before it has one. */
  spot: number;
  loose: Loose | null;
}

/** Toys to pick up and throw, or to flick with a tap, for no reason at all. */
export class LooseToys {
  // The wagon only slows down for what is right in the scene.
  private readonly floor = new THREE.Group();
  private readonly toys: Toy[];
  private readonly spots: Spot[];
  private readonly hands: Hands;
  private readonly physics: Physics;
  private inHand: Toy | null = null;
  private heldFor = 0;

  static async load(parts: { scene: THREE.Scene; hands: Hands; physics: Physics; hashes: readonly string[]; isClear: (hall: number) => boolean }): Promise<LooseToys> {
    return new LooseToys(parts, await Promise.all(Array.from({ length: TOYS }, (_, i) => MAKERS[i % MAKERS.length]!(i))));
  }
  private constructor({ scene, hands, physics, hashes, isClear }: Parameters<typeof LooseToys.load>[0], made: Made[]) {
    this.hands = hands;
    this.physics = physics;
    this.spots = spotsFor(hashes, isClear);
    scene.add(this.floor);
    this.toys = made.map(({ object, shape, mass, madeOf }, i) => {
      object.userData["madeOf"] = madeOf;
      object.visible = false;
      markMoving(object);
      this.floor.add(object);
      const toy: Toy = {
        object, shape, mass, spot: -1, loose: null,
        grip: { id: `toy-${i}`, on: this.floor, object, radius: 0.17, enabled: true, verb: "carry", mass, sockets: [], falls: true, onDrop: (_, velocity) => this.letGo(toy, velocity) },
      };
      return toy;
    });
  }

  private letGo(toy: Toy, velocity: THREE.Vector3): void {
    const { object } = toy;
    // A tap sends it up and off, away from the driver.
    const kick = this.heldFor < TAP_SECONDS && velocity.length() < 1.5 ? new THREE.Vector3(Math.sign(object.position.x) * 0.2, 3.4, -2.6) : velocity;
    this.fall(toy, kick);
  }
  private fall(toy: Toy, kick?: THREE.Vector3): void {
    if (toy.loose) this.physics.remove(toy.loose);
    toy.loose = this.physics.add(toy.object, toy.shape, toy.mass, kick);
  }
  private lieDown(toy: Toy, index: number): void {
    const { x, z, turn } = this.spots[index]!;
    if (toy.loose) this.physics.remove(toy.loose);
    toy.loose = null;
    toy.spot = index;
    toy.object.position.set(x, 0, z);
    toy.object.rotation.set(0, turn, 0);
    toy.object.visible = true;
    // Whatever hands remember of it was somewhere else.
    this.hands.remove(toy.grip);
    this.hands.add(toy.grip);
  }

  /** Before the physics, and after the hands. */
  update(dt: number, wagonZ: number): void {
    const { held } = this.hands;
    const hall = -wagonZ / HALL_LENGTH;
    for (const [index, spot] of this.spots.entries()) {
      if (spot.hall < hall - 1 || spot.hall > hall + HALLS_AHEAD) continue;
      const toy = this.toys[spot.toy]!;
      if (toy.spot !== index && held !== toy.grip) this.lieDown(toy, index);
    }
    const inHand = this.toys.find(({ grip }) => grip === held) ?? null;
    if (inHand) this.heldFor = inHand === this.inHand ? this.heldFor + dt : 0;
    this.inHand = inHand;
    for (const toy of this.toys) {
      if (toy === inHand) {
        if (toy.loose) this.physics.remove(toy.loose);
        toy.loose = null;
      } else if (toy.spot >= 0 && !toy.loose && toy.object.visible && toy.object.position.y < 0.01 && wagonZ - toy.object.position.z < AWAKE) {
        this.fall(toy);
        toy.loose!.body.sleep();
      }
      toy.grip.enabled = toy.object.visible;
    }
  }
  dispose(): void {
    for (const { grip, loose, object } of this.toys) {
      this.hands.remove(grip);
      if (loose) this.physics.remove(loose);
      scrap(object);
    }
    this.floor.removeFromParent();
  }
}

interface Made {
  object: THREE.Object3D;
  shape: "box" | "ball";
  mass: number;
  madeOf: "wood" | "box" | "glass" | "brass" | "felt";
}
const COLORS = [PAINT.red, PAINT.blue, PAINT.yellow, PAINT.green, PAINT.orange, PAINT.teal];
const model = async (id: "baseball_01" | "carved_wooden_elephant" | "garden_gnome" | "horse_statue_01", height: number, shape: Made["shape"], mass: number, madeOf: Made["madeOf"]): Promise<Made> => ({ object: await place(id, { height }), shape, mass, madeOf });
const MAKERS: ((i: number) => Promise<Made>)[] = [
  () => model("carved_wooden_elephant", 0.24, "box", 0.4, "wood"),
  async (i) => {
    const ball = new Workbench(`ball ${i}`).add("paint", put(plain(new THREE.SphereGeometry(0.12, 28, 20)), 0, 0.12, 0), COLORS[i % COLORS.length], 0.5).add("paint", put(plain(new THREE.TorusGeometry(0.1195, 0.006, 8, 40)), 0, 0.12, 0, { tilt: 0.4 }), PAINT.cream, 0.4);
    return { object: await ball.glue(), shape: "ball", mass: 0.25, madeOf: "wood" };
  },
  () => model("garden_gnome", 0.4, "box", 0.6, "glass"),
  async (i) => {
    const block = new Workbench(`block ${i}`).add("paint", put(board(0.2, 0.2, 0.2, 0.014), 0, 0.1, 0), COLORS[(i + 2) % COLORS.length], 0.8);
    for (const side of [-1, 1]) block.add("paint", put(board(0.13, 0.13, 0.01, 0.004), 0, 0.1, side * 0.099), PAINT.cream, 0.6);
    return { object: await block.glue(), shape: "box", mass: 0.35, madeOf: "wood" };
  },
  () => model("baseball_01", 0.17, "ball", 0.2, "felt"),
  async () => {
    const rings = new Workbench("rings").add("wood", put(turned(0.018, 0.02, 0.3, 14), 0, 0.15, 0));
    for (let i = 0; i < 4; i++) rings.add("paint", put(plain(new THREE.TorusGeometry(0.095 - i * 0.017, 0.03, 12, 30)), 0, 0.03 + i * 0.054, 0, { tilt: Math.PI / 2 }), COLORS[i], 0.5);
    return { object: await rings.add("paint", put(plain(new THREE.SphereGeometry(0.035, 16, 12)), 0, 0.29, 0), PAINT.red).glue(), shape: "box", mass: 0.4, madeOf: "wood" };
  },
];
