import * as THREE from "three";
import { clamp } from "../../engine/math.ts";
import { posed } from "../../life/bodies.ts";
import { COATS as COAT_COLORS, type CostumeId } from "../../life/costumes.ts";
import { scrapGlows } from "./glow.ts";
import type { Person } from "../rooms/people.ts";
import { type Outfit, OUTFITS } from "./outfits.ts";
import { Sight, type SightHost, type Spot } from "./sight.ts";

/** For a metre: where an arm hangs from, and how long it is. */
const SHOULDER = { x: 0.27, y: 0.4, z: 0.05 };
const ARM = 0.25;
/** From the middle of a doll a metre tall to its sides, and to the tail of whoever is dressed up as something that has a longer one. */
const ROUND = { across: 0.36, along: 0.5 };
/** Metres from the line to where the wagon no longer brushes against anybody, and to the wall. */
const ROOM = { from: 0.78, to: 3.05 };
/** A smaller doll than this no longer belongs to the things about it. */
const LEAST = 0.76;
/** The share of its size that a doll can have where it stands. `turn` is the way it faces, in line space. */
export function fits(x: number, size: number, turn: number): number {
  const reach = size * Math.hypot(ROUND.across * Math.cos(turn), ROUND.along * Math.sin(turn));
  return clamp(Math.min(Math.abs(x) - ROOM.from, ROOM.to - Math.abs(x)) / reach, LEAST, 1);
}
type Pose = NonNullable<Parameters<typeof posed>[4]>;
export type At = readonly [x: number, y: number, z: number];

/** Those who come back in more than one scene keep their coat. */
export const COATS = Object.fromEntries(Object.entries(COAT_COLORS).map(([id, color]) => [id, new THREE.Color(color)])) as Record<CostumeId, THREE.Color>;

/** Where an arm ends, and how it lies there, for a doll a metre tall. */
function armOf({ arms }: Person, hand: 0 | 1): THREE.Matrix4 {
  const { out = 0, fore = 0 } = arms?.[hand] ?? {};
  const side = hand ? 1 : -1;
  return posed(new THREE.Matrix4(), side * SHOULDER.x, SHOULDER.y, SHOULDER.z, { lean: side * out, tilt: -fore }).multiply(posed(new THREE.Matrix4(), 0, -ARM, 0));
}
const handOf = (person: Person, hand: 0 | 1): At => new THREE.Vector3().setFromMatrixPosition(armOf(person, hand)).toArray();
/** Moves what is in a scene. Everything is in the scene's own space: +z is to whoever comes, and the floor is at 0. */
export class Stage {
  /** 1 when it stands on the right of the line. */
  readonly side: -1 | 1;
  private readonly host: SightHost;
  private readonly group: THREE.Group;
  private readonly root = new THREE.Matrix4();
  private readonly part = new THREE.Matrix4();
  private readonly at = new THREE.Vector3();
  constructor(host: SightHost, side: -1 | 1, group: THREE.Group) {
    [this.host, this.side, this.group] = [host, side, group];
  }
  /** `outfit` needs to be in the list of the ride, or there is nothing to put on. `seen` is the side of the doll that whoever comes by sees. */
  person(asked: Person, outfit?: Outfit, seen: -1 | 1 = 1): void {
    const { group, at, host } = this;
    const person = this.fitted(asked);
    const { x: large } = group.scale;
    at.set(person.x, 0, person.z).multiplyScalar(large).applyEuler(group.rotation).add(group.position);
    const head = host.people.draw({ ...person, x: at.x, y: (person.y ?? 0) * large, z: at.z, size: person.size * large, turn: (person.turn ?? 0) + group.rotation.y });
    if (!outfit) return;
    group.updateMatrix();
    const body = new THREE.Matrix4().multiplyMatrices(group.matrix, this.rootOf(asked));
    for (const { id, on, at: [x, y, z] = [0, 0, 0], pose = {}, isLikeCoat } of OUTFITS[outfit]) {
      const wear = (on: THREE.Matrix4, [dx, dy, dz]: At = [0, 0, 0]) => host.people.wear(id, posed(new THREE.Matrix4(), x * seen + dx, y + dy, z + dz, { ...pose, turn: (pose.turn ?? 0) * seen }).premultiply(on), isLikeCoat && person.color);
      if (on === "head") wear(head);
      else if (on === "body") wear(body);
      else if (on === "hand") wear(body, handOf(person, seen < 0 ? 0 : 1));
      else for (const hand of [0, 1] as const) wear(armOf(person, hand).premultiply(body));
    }
  }
  /** Something that goes where a person goes. `at` is for one who is a metre tall. */
  pin(object: THREE.Object3D, person: Person, at: At, pose: Pose = {}): void {
    object.matrixWorldNeedsUpdate = true;
    this.part.multiplyMatrices(this.rootOf(person), posed(new THREE.Matrix4(), ...at, pose)).decompose(object.position, object.quaternion, object.scale);
  }
  /** Something in a hand. It stays as upright as the person is. */
  hold(object: THREE.Object3D, person: Person, hand: 0 | 1, pose: Pose = {}, off: At = [0, 0, 0]): void {
    const [x, y, z] = handOf(person, hand);
    this.pin(object, person, [x + off[0], y + off[1], z + off[2]], pose);
  }
  /** As large as there is room for between the wagon and the wall. */
  private fitted(person: Person): Person {
    const { group, at } = this;
    const { x: large } = group.scale;
    const { x } = at.set(person.x, 0, person.z).multiplyScalar(large).applyEuler(group.rotation).add(group.position);
    return { ...person, size: person.size * fits(x, person.size * large, (person.turn ?? 0) + group.rotation.y) };
  }
  private rootOf(person: Person): THREE.Matrix4 {
    const { x, y = 0, z, size, turn = 0, tilt = 0, lean = 0, stretch = 0 } = this.fitted(person);
    const width = size / Math.sqrt(1 + stretch);
    return posed(this.root, x, y, z, { tilt, turn, lean, size: [width, size * (1 + stretch), width] });
  }
}

type Audio = SightHost["services"]["audio"];
interface Plan<Parts extends Record<string, THREE.Object3D>> {
  /** The second at which it is shown to whoever wants no motion. */
  still: number;
  /** How high the middle of what there is to see is, in metres before it is drawn larger. */
  looksAt?: number;
  /** How large all of it is drawn: a hall is wide, and whoever rolls by has a glance. */
  size?: number;
  /** Everything but the people, once for each time it is ridden past. */
  make(side: -1 | 1): Promise<Parts>;
  /** Where everything is at a moment. The same moment is always the same picture. */
  pose(stage: Stage, parts: Parts, time: number): void;
  sounds?(audio: Audio, before: number, time: number): void;
}
class Scene<Parts extends Record<string, THREE.Object3D>> extends Sight {
  protected readonly still: number;
  private readonly plan: Plan<Parts>;
  private readonly parts: Parts;
  private readonly stage: Stage;
  constructor(host: SightHost, spot: Spot, plan: Plan<Parts>, parts: Parts) {
    super(host, spot);
    [this.plan, this.parts, this.still] = [plan, parts, plan.still];
    const { size = 1.3, looksAt = 0.95 } = plan;
    this.group.scale.setScalar(size);
    this.point.y = looksAt * size;
    this.stage = new Stage(host, spot.side, this.group);
    // What hangs on another part goes where that goes.
    this.show(...Object.values(parts).filter(({ parent }) => parent === null));
  }
  protected pose(time: number): void {
    this.plan.pose(this.stage, this.parts, time);
  }
  protected override sounds(before: number, time: number): void {
    this.plan.sounds?.(this.host.services.audio, before, time);
  }
  override dispose(): void {
    super.dispose();
    scrapGlows(this.group);
  }
}
/** A moment of the story: what is in it, and how it moves. */
export const scene = <Parts extends Record<string, THREE.Object3D>>(plan: Plan<Parts>) => async (host: SightHost, spot: Spot): Promise<Sight> => new Scene(host, spot, plan, await plan.make(spot.side));

/** Puts something somewhere. */
export function lay(object: THREE.Object3D, [x, y, z]: At, { tilt = 0, turn = 0, lean = 0 }: Pose = {}, size = 1): void {
  object.position.set(x, y, z);
  object.rotation.set(tilt, turn, lean, "YXZ");
  object.scale.setScalar(Math.max(size, 0.001));
}
