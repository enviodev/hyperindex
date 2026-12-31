import * as THREE from "three";
import { clamp } from "../../engine/math.ts";
import { posed } from "../../life/bodies.ts";
import { DUCK_COLORS, type DuckId } from "../../life/ducks.ts";
import { scrapGlows } from "./glow.ts";
import { type Arm, armOf, type At, type Drawn, type Person } from "../rooms/people.ts";
import type { SpotInTheWall } from "./list.ts";
import { Sight, type SightHost, type Spot } from "./sight.ts";

/** From the middle of a duck a metre tall to its sides, and to its tail. */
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
/** For a duck a metre tall. What is pinned higher than this and so near to its middle is on its head, and goes along when the head is moved from outside of the scene. */
const ON_ITS_HEAD = { above: 0.45, within: 0.3 };
type Pose = NonNullable<Parameters<typeof posed>[4]>;
export type { At };

/** Those who come back in more than one scene keep their colour. */
export const DUCKS = Object.fromEntries(Object.entries(DUCK_COLORS).map(([id, color]) => [id, new THREE.Color(color)])) as Record<DuckId, THREE.Color>;

/** A wing on a thing, wherever that is: `at` is a place on the thing itself, as it was made. */
interface OnAThing {
  thing: THREE.Object3D;
  at: At;
  reaches: number;
  /** Where the arm points as long as it doesn't lie there. */
  from: Pick<Arm, "out" | "fore">;
}
/** A person in a scene, whose wings can lie on what is in it. */
export type Player = Omit<Person, "arms"> & { arms?: readonly [Arm | OnAThing, Arm | OnAThing] };
/** Moves what is in a scene. Everything is in the scene's own space: +z is to whoever comes, and the floor is at 0. */
export class Stage {
  /** 1 when it stands on the right of the line. */
  readonly side: -1 | 1;
  private readonly host: SightHost;
  private readonly group: THREE.Group;
  /** How everybody in this picture stands who has been drawn. */
  private readonly drawn = new WeakMap<Player, Drawn>();
  private readonly at = new THREE.Vector3();
  constructor(host: SightHost, side: -1 | 1, group: THREE.Group) {
    [this.host, this.side, this.group] = [host, side, group];
  }
  /** Whatever a wing lies on has to be in its place by now. */
  person(player: Player): void {
    const { group, at, host: { people } } = this;
    const { x: large } = group.scale;
    at.set(player.x, 0, player.z).multiplyScalar(large).applyEuler(group.rotation).add(group.position);
    const turn = (player.turn ?? 0) + group.rotation.y;
    const size = player.size * large;
    const person: Person = { ...(player as Person), x: at.x, y: (player.y ?? 0) * large, z: at.z, size: size * fits(at.x, size, turn), turn };
    if (player.arms) {
      const stands = people.stands(person).invert();
      person.arms = player.arms.map((arm): Arm => ("thing" in arm ? { ...arm.from, reaches: arm.reaches, to: this.placeOn(arm).applyMatrix4(stands).toArray() } : arm)) as [Arm, Arm];
    }
    people.draw(person);
    this.drawn.set(player, people.drawn.at(-1)!);
  }
  /** For `arms`: a wing that lies on a thing, or has gone some of the way there from where it was. */
  reach(thing: THREE.Object3D, at: At = [0, 0, 0], reaches = 1, from: OnAThing["from"] = {}): OnAThing {
    return { thing, at, reaches, from };
  }
  /** Something that goes where a person goes, once they have been drawn. `at` is for one who is a metre tall. */
  pin(object: THREE.Object3D, player: Player, at: At, pose: Pose = {}): void {
    const { root, moved } = this.standing(player);
    const isOnHead = at[1] >= ON_ITS_HEAD.above && Math.hypot(at[0], at[2]) < ON_ITS_HEAD.within;
    this.put(object, isOnHead ? moved.clone().premultiply(root) : root, at, pose);
  }
  /** Something on a head, which goes along with every nod. `at` is from the neck up. */
  wear(object: THREE.Object3D, player: Player, pose: Pose = {}, at: At = [0, 0, 0]): void {
    this.put(object, this.standing(player).head, at, pose);
  }
  /** Something in a hand. It stays as upright as the person is. */
  hold(object: THREE.Object3D, player: Player, hand: 0 | 1, pose: Pose = {}, off: At = [0, 0, 0]): void {
    const { arms, root } = this.standing(player);
    this.put(object, root, armOf(arms[hand] ?? {}, hand).end.add(this.at.set(...off)).toArray(), pose);
  }
  private standing(player: Player): Drawn {
    const drawn = this.drawn.get(player);
    if (!drawn) throw new Error("Draw a person before you give them something: only then it is known how they stand.");
    return drawn;
  }
  private put(object: THREE.Object3D, on: THREE.Matrix4, at: At, pose: Pose): void {
    const { group } = this;
    object.matrixWorldNeedsUpdate = true;
    group.updateMatrix();
    posed(object.matrix, ...at, pose).premultiply(on).premultiply(back.copy(group.matrix).invert()).decompose(object.position, object.quaternion, object.scale);
  }
  private placeOn({ thing, at }: OnAThing): THREE.Vector3 {
    this.group.updateWorldMatrix(true, false);
    thing.updateWorldMatrix(true, false);
    return thing.localToWorld(new THREE.Vector3(...at));
  }
}
const back = new THREE.Matrix4();

type Audio = SightHost["services"]["audio"];
interface Plan<Parts extends Record<string, THREE.Object3D>> {
  /** The second at which it is shown to whoever wants no motion. */
  still: number;
  /** How high the middle of what there is to see is, in metres before it is drawn larger. */
  looksAt?: number;
  /** How large all of it is drawn: a hall is wide, and whoever rolls by has a glance. */
  size?: number;
  /** Its people breathe as it tells them to, and not each by themselves. */
  breathes?: true;
  /** What nothing holds up, and why. Everything else stands on something or is held: a test looks. */
  floats?: Partial<Record<keyof Parts | "people", string>>;
  /** What is inside of a duck because it belongs there, and why. Nothing else may be: a test looks. */
  touches?: Partial<Record<keyof Parts, string>>;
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
  protected override get breathesItself(): boolean {
    return this.plan.breathes === true;
  }
  protected override isHeardBetween(before: number, time: number): boolean {
    let isHeard = false;
    const listens = new Proxy({}, { get: () => () => void (isHeard = true) }) as Audio;
    this.plan.sounds?.(listens, Math.max(0, before), Math.max(0, time));
    return isHeard;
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
export const scene = <Parts extends Record<string, THREE.Object3D>>(plan: Plan<Parts>) => async (host: SightHost, { builtIn, ...spot }: SpotInTheWall): Promise<Sight> => {
  const [parts] = await Promise.all([plan.make(spot.side), builtIn ? host.tunnel.buildIn?.(spot.hall, spot.side, builtIn) : null]);
  return new Scene(host, spot, plan, parts);
};

/** Where a place on something is that is pinned to a person: for the `to` of the wing that holds it there. */
export const onPinned = (place: At, at: At, pose: Pose = {}): At => new THREE.Vector3(...place).applyMatrix4(posed(new THREE.Matrix4(), ...at, pose)).toArray();
/** Puts something somewhere. */
export function lay(object: THREE.Object3D, [x, y, z]: At, { tilt = 0, turn = 0, lean = 0 }: Pose = {}, size = 1): void {
  object.position.set(x, y, z);
  object.rotation.set(tilt, turn, lean, "YXZ");
  object.scale.setScalar(Math.max(size, 0.001));
}
