import * as THREE from "three";
import { clamp, lerp, smoothstep } from "../../engine/math.ts";
import { posed } from "../../life/bodies.ts";
import { DUCK_COLORS, type DuckId } from "../../life/ducks.ts";
import { scrapGlows } from "./glow.ts";
import { type Arm, armOf, type At, type Drawn, type Person } from "../rooms/people.ts";
import { type Lap, lapAt } from "./laps.ts";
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
  private readonly seed: string;
  /** How everybody in this picture stands who has been drawn. */
  private readonly drawn = new WeakMap<Player, Drawn>();
  private readonly at = new THREE.Vector3();
  constructor(host: SightHost, side: -1 | 1, group: THREE.Group, seed = "") {
    [this.host, this.side, this.group, this.seed] = [host, side, group, seed];
  }
  /** Where the scene is in something that it does again every so many seconds, with a rest in between. */
  lap(time: number, every: number): Lap {
    return lapAt(time, { every, seed: this.seed });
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
    this.wasIn(object, player, hand, pose, off);
  }
  /** Where a hand has something, for what nobody has in it any more, or not yet: from there it `flies`, or comes `fromBehind`. */
  wasIn(object: THREE.Object3D, player: Player, hand: 0 | 1, pose: Pose = {}, off: At = [0, 0, 0]): void {
    const { arms, root } = this.standing(player);
    this.put(object, root, armOf(arms[hand] ?? {}, hand).end.add(this.at.set(...off)).toArray(), pose);
  }
  /**
   * Something that is needed again. It has been laid, pinned or held where it is to be, and comes there out from behind whoever has it: `share` is
   * how far, 0 to 1. The other way round it is put away. It is small only while the body is before it, for whoever stands on the line. `round`
   * is the side of the body that it comes along, if that isn't the nearer one: -1 is where x is less.
   */
  fromBehind(object: THREE.Object3D, player: Player, share: number, round?: -1 | 1): void {
    object.visible = share > 0;
    if (share >= 1) return;
    const { group, side } = this;
    const { root, size } = this.standing(player);
    const large = size / group.scale.x;
    group.updateMatrix();
    const body = BODY.clone().applyMatrix4(root).applyMatrix4(back.copy(group.matrix).invert());
    const eyes = new THREE.Vector3(-side * Math.abs(group.position.x), EYES.high, EYES.before).applyEuler(new THREE.Euler(0, -group.rotation.y, 0)).divideScalar(group.scale.x);
    const away = body.clone().sub(eyes).normalize();
    const there = object.position.clone();
    const aside = new THREE.Vector3(-away.z, 0, away.x).normalize();
    aside.multiplyScalar(Math.sign(round ? aside.x * round : aside.dot(there.clone().sub(body))) || 1);
    const reach = reachOf(object);
    const from = body.clone().addScaledVector(away, large * OUT.behind + reach);
    // Half of the way is so far aside that nothing of it is in the body.
    const beside = body.clone().addScaledVector(aside, 2.2 * (large * OUT.beside + reach) - aside.dot(there.clone().sub(body)) / 2).setY(there.y);
    const eased = smoothstep(0, 1, share);
    object.position.copy(from).multiplyScalar((1 - eased) ** 2).addScaledVector(beside, 2 * eased * (1 - eased)).addScaledVector(there, eased ** 2);
    object.scale.multiplyScalar(lerp(OUT.small, 1, smoothstep(0, OUT.grown, share)));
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
/** The middle of a duck a metre tall. */
const BODY = new THREE.Vector3(0, 0.4, 0);
/** Of whoever stands on the line before a scene, in metres. */
const EYES = { high: 1.72, before: 5.5 };
/** For a duck a metre tall: how far behind its middle and beside it something goes that comes out from there. How small that is at first, and the share of its way after which it isn't any more. */
const OUT = { behind: 0.42, beside: 0.45, small: 0.2, grown: 1 / 3 };

const reaches = new WeakMap<THREE.Object3D, number>();
/** Metres from the middle of something to what is furthest from it, along the floor. */
function reachOf(object: THREE.Object3D): number {
  let reach = reaches.get(object);
  if (reach === undefined) {
    // On its own sides, however it is turned at the moment.
    object.updateWorldMatrix(true, true);
    const [toOwn, box] = [object.matrixWorld.clone().invert(), new THREE.Box3()];
    object.traverse((node) => {
      if (!(node instanceof THREE.Mesh)) return;
      node.geometry.computeBoundingBox();
      box.union(node.geometry.boundingBox!.clone().applyMatrix4(node.matrixWorld.clone().premultiply(toOwn)));
    });
    const { x, z } = box.getSize(new THREE.Vector3());
    reaches.set(object, (reach = Math.max(x, z) / 2));
  }
  return reach * object.scale.x;
}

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
  /** What is heard between two moments. `seed` is for `passes`: with it, a round is as long as it is for `stage.lap`. */
  sounds?(audio: Audio, before: number, time: number, seed: string): void;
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
    this.stage = new Stage(host, spot.side, this.group, this.seed);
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
    this.plan.sounds?.(listens, Math.max(0, before), Math.max(0, time), this.seed);
    return isHeard;
  }
  protected override sounds(before: number, time: number): void {
    this.plan.sounds?.(this.host.services.audio, before, time, this.seed);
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
/** A place on the way from one to another, `hop` metres higher in the middle of it. */
export const between = (from: At, to: At, share: number, hop = 0): At => [from[0] + (to[0] - from[0]) * share, from[1] + (to[1] - from[1]) * share + Math.sin(share * Math.PI) * hop, from[2] + (to[2] - from[2]) * share];
/** On its way from where it is now to another place, `high` metres higher in the middle of it. `share` is how far it has come. */
export function flies(object: THREE.Object3D, share: number, to: At, pose: Pose | THREE.Quaternion = {}, high = 0): void {
  const { x, y, z } = object.position;
  const from = object.quaternion.clone();
  lay(object, [lerp(x, to[0], share), lerp(y, to[1], share) + 4 * high * share * (1 - share), lerp(z, to[2], share)], pose instanceof THREE.Quaternion ? {} : pose, object.scale.x);
  object.quaternion.copy(from.slerp(pose instanceof THREE.Quaternion ? pose : object.quaternion, share));
}
