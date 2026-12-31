import * as CANNON from "cannon-es";
import * as THREE from "three";
import { clamp, lerp } from "../engine/math.ts";
import { line } from "../world/line.ts";
import type { MadeOf } from "../engine/toy-sounds.ts";
import { isSeen, madeOfAt, Moves, SolidScene, type Standing, StandsStill } from "./standing.ts";

/** Toys fall like toys: a metre of the game is four centimetres of one, but nobody wants to watch them do it at that speed. */
const GRAVITY = 9.82;
const STEP = 1 / 60;
const MOST_STEPS = 3;
/** Everything else is in the group that things are in by themselves, which is 1. */
const WAGON_GROUP = 2;
/** Metres behind the wagon, or below the floor, where nobody will miss it. */
const GONE_BEHIND = 20;
const GONE_BELOW = 4;
const WALL = 1;
const WAGON = { halfWidth: 0.68, height: 0.92, front: -1.95, back: 1.76 };
/** The television stands on it: the middle of it and half of it. It is a little wider than it is, for an upright picture has it further to the left. */
const TELEVISION = { at: [-0.03, 0.98, -0.87], half: [0.28, 0.16, 0.1] } as const;
/** Metres ahead of the wagon in which whatever lies on the line rolls aside, how fast, and how far from the middle it is out of the way. */
const ASIDE = { ahead: 1.1, speed: 1.4, clear: 0.95 };
/** How much a toy is held back by the air, and by the floor once it has been there for so many seconds. Whatever is as slow as that by then lies still: nothing rolls about for ever, not even downhill. */
const DAMPING = { inTheAir: 0.12, onTheFloor: 0.99, within: 2.5, liesFrom: 0.45 };
/** Metres a second that it gets from one step to the next if somebody has pushed it again. */
const PUSHED = 0.5;

/** Something that can be pushed, and where it has got to. Line space, like everything. */
export interface Loose {
  object: THREE.Object3D;
  body: CANNON.Body;
}
/** From the middle of a body to where its object is placed, which is mostly on the ground under it. */
interface Known extends Loose {
  offset: THREE.Vector3;
  /** Metres from its middle to its nearest side. */
  radius: number;
  /** Seconds since it first touched something. Null: it flies. */
  landed: number | null;
  /** Metres a second at the end of the last step. */
  speed: number;
  /** What moves by itself and has it lying on it, and where it lies there. */
  liesOn: readonly { object: THREE.Object3D; at: THREE.Vector3 }[];
}
/** What a toy has hit, and what that is made of there, if it is a thing of which somebody knows. */
export interface Hit {
  is: "floor" | "wall" | "thing" | "duck" | "wagon" | "toy";
  madeOf: MadeOf | null;
}
/** Somebody whom a toy can hit, as balls in the space of `root`. */
export interface Somebody {
  id: number;
  /** The same in every picture. */
  key: string;
  root: THREE.Matrix4;
  balls: readonly { at: THREE.Vector3; radius: number }[];
}
/** Somebody or something on the wagon that a toy can be thrown at. */
export interface Aboard {
  /** From where the wagon is. */
  at: THREE.Vector3;
  radius: number;
  /** A toy has flown against it, this fast. Whoever wants it may take it out of the physics here. */
  onHit(loose: Loose, speed: number): void;
}

/** Something that stands where it is, and that toys bounce off. */
export interface Solid {
  half: THREE.Vector3;
  at: THREE.Vector3;
  turn: THREE.Quaternion;
  /** A toy has flown against it. */
  onKnock?: () => void;
}
/** What there is besides the floor, the walls and the wagon. */
export interface Surroundings {
  solidsNear(z: number): readonly Solid[];
  /** The groups that everything in the scenes is in, all along the line. What is in them has a body as it is drawn. */
  scenes(): readonly THREE.Object3D[];
  /** Those who are near enough to be hit. */
  ducks(): readonly Somebody[];
  /** Where a toy came against somebody, and how fast it went then. */
  onDuck(id: number, at: THREE.Vector3, velocity: THREE.Vector3): void;
  aboard(): readonly Aboard[];
}
/** Metres from its middle in which the wagon can touch something. */
const NEAR_WAGON = 3;
/** Metres that the wagon goes before it looks round again for what stands about. */
const SOLIDS_FOR = 6;
const NOTHING_AROUND: Surroundings = { solidsNear: () => [], scenes: () => [], ducks: () => [], onDuck: () => {}, aboard: () => [] };
/** Metres a second from which on it is a knock, and no longer only leaning on something. */
const KNOCKS_FROM = 0.8;
/** Metres a second: no toy is ever faster. A step is taken in so many parts, up to `parts`, that the fastest goes no further than `way` metres in one: as deep would it be in a thing before anybody knew. */
const FAST = { most: 9, way: 0.02, parts: 4 };
/** Milliseconds of a picture that may go into looking at what the scenes are made of. */
const READS_FOR = 2;
/** Metres from a toy to the middle of a scene in which something of it may be in its way. */
const SCENE_WITHIN = 12;
/** Metres between two toys that lie on each other, at most. */
const NEXT_TO = 0.02;
/** Metres that something may move under a toy that sleeps on it. */
const SLIPS = 0.005;
/** Metres a second at which something still takes along what lies on it. */
const CARRIES = 0.01;
/** The share of its speed that a toy keeps when it comes off somebody on the wagon: away from them, and along them. */
const BOUNCE = { away: 0.35, along: 0.8 };

/** How fast something has to leave to be there after so many seconds, as slowed down by the air as everything here. */
export function throwTo(from: THREE.Vector3, to: THREE.Vector3, seconds: number): THREE.Vector3 {
  const { goes, falls } = inTheAirFor(seconds);
  return to.clone().sub(from).addScaledVector(gravityAt(from.z), -falls).divideScalar(goes);
}
/** Where something is so many seconds after it was thrown, if nothing is in its way. */
export function flownTo(from: THREE.Vector3, velocity: THREE.Vector3, seconds: number): THREE.Vector3 {
  const { goes, falls } = inTheAirFor(seconds);
  return from.clone().addScaledVector(velocity, goes).addScaledVector(gravityAt(from.z), falls);
}
/** How much of its speed and of its weight anything has turned into way by then. */
function inTheAirFor(seconds: number): { goes: number; falls: number } {
  const slows = -Math.log(1 - DAMPING.inTheAir);
  const goes = (1 - Math.exp(-slows * seconds)) / slows;
  return { goes, falls: (seconds - goes) / slows };
}
/** Which way is down at a place on the line. */
export function gravityAt(z: number, into = new THREE.Vector3()): THREE.Vector3 {
  return into.set(0, -GRAVITY, 0).applyQuaternion(line.at(z).turn.invert());
}

/**
 * Finds the same pairs in the same order as the one that cannon-es has, which asks whether two walls may touch, for each two of all the
 * things that a toy is near.
 */
export class PairsThatMove extends CANNON.NaiveBroadphase {
  /** Where they are in the list, from the first on. */
  private readonly moving: number[] = [];
  override collisionPairs({ bodies }: CANNON.World, ones: CANNON.Body[], others: CANNON.Body[]): void {
    const { moving } = this;
    moving.length = 0;
    for (let i = 0; i < bodies.length; i++) {
      const one = bodies[i]!;
      const isMoving = one.type !== STATIC && one.sleepState !== SLEEPING;
      const count = isMoving ? i : moving.length;
      for (let j = 0; j < count; j++) {
        const other = bodies[isMoving ? j : moving[j]!]!;
        if (this.needBroadphaseCollision(one, other)) this.intersectionTest(one, other, ones, others);
      }
      if (isMoving) moving.push(i);
    }
  }
}
const { STATIC, SLEEPING } = CANNON.Body;

/** Scenery that falls over. No job ever waits for a body to land somewhere. */
export class Physics {
  private readonly world = new CANNON.World({ gravity: new CANNON.Vec3(0, 0, 0), allowSleep: true, broadphase: new PairsThatMove() });
  private readonly wagon = new CANNON.Body({ type: CANNON.Body.KINEMATIC, shape: new CANNON.Box(new CANNON.Vec3(WAGON.halfWidth, WAGON.height / 2, (WAGON.back - WAGON.front) / 2)) });
  /** Where the wagon was at the end of the last step. */
  private wagonWas = 0;
  private readonly floor = new CANNON.Body({ mass: 0, shape: new CANNON.Plane() });
  private readonly walls: CANNON.Body[];
  private readonly loose: Known[] = [];
  private readonly room: { floorY: number; halfWidth: number; limit: 24 | 12 };
  private readonly around: Surroundings;
  /** In the halls near by. */
  private solids: readonly { stands: Standing; onKnock?: () => void }[] = [];
  private readonly scenes = new Map<THREE.Object3D, SolidScene>();
  /** How many there were when all of them had been looked at. */
  private read = 0;
  private readonly ducks = new Map<string, { stands: Moves; id: number }>();
  /** All that is near a toy that moves, by its body in the world. */
  private near = new Map<CANNON.Body, { stands: Standing; duck?: number; object?: THREE.Object3D; onKnock?: () => void }>();
  private solidsFrom: number | null = null;
  /** Seconds that the bodies still have to live. Below zero they are ahead of the picture, by less than a step. */
  private owed = 0;
  private wagonZ: number | null = null;
  /** Told when something lands, with how hard and on what, for the sound of it. */
  onImpact: ((loose: Loose, speed: number, on: Hit) => void) | null = null;

  constructor(room: { floorY: number; halfWidth: number; limit: 24 | 12 }, around: Surroundings = NOTHING_AROUND) {
    [this.room, this.around] = [room, around];
    this.world.defaultContactMaterial.friction = 0.45;
    this.world.defaultContactMaterial.restitution = 0.32;
    const { floor } = this;
    floor.quaternion.setFromEuler(-Math.PI / 2, 0, 0);
    floor.position.y = room.floorY;
    this.walls = [-1, 1].map((side) => new CANNON.Body({ mass: 0, shape: new CANNON.Box(new CANNON.Vec3(WALL, 4, 400)), position: new CANNON.Vec3(side * (room.halfWidth + WALL), 4, -300) }));
    const { at: [x, y, z], half } = TELEVISION;
    this.wagon.addShape(new CANNON.Box(new CANNON.Vec3(...half)), new CANNON.Vec3(x, y - WAGON.height / 2, z - (WAGON.front + WAGON.back) / 2));
    this.wagon.collisionFilterGroup = WAGON_GROUP;
    for (const body of [floor, ...this.walls, this.wagon]) this.world.addBody(body);
  }

  /** Takes an object from where it is. `kick` is how fast it leaves, in metres a second. */
  add(object: THREE.Object3D, shape: "box" | "ball", mass: number, kick?: THREE.Vector3): Loose {
    while (this.loose.length >= this.room.limit) this.remove(this.loose[0]!);
    const { middle, half } = this.measure(object);
    const body = new CANNON.Body({ mass, linearDamping: DAMPING.inTheAir, angularDamping: shape === "ball" ? 0.35 : 0.2, allowSleep: true, sleepTimeLimit: Infinity });
    body.addShape(shape === "ball" ? new CANNON.Sphere((half.x + half.y + half.z) / 3) : new CANNON.Box(new CANNON.Vec3(half.x, half.y, half.z)));
    const loose: Known = { object, body, offset: middle.negate(), radius: Math.min(half.x, half.y, half.z), landed: null, speed: 0, liesOn: [] };
    body.quaternion.set(...object.quaternion.toArray());
    const at = object.position.clone().sub(loose.offset.clone().applyQuaternion(object.quaternion));
    body.position.set(at.x, at.y, at.z);
    body.previousPosition.copy(body.position);
    body.previousQuaternion.copy(body.quaternion);
    if (kick) {
      // What stands about may have fallen since the wagon came by.
      this.solidsFrom = null;
      body.velocity.set(kick.x, kick.y, kick.z);
      // Whatever is thrown tumbles the way it goes.
      const spin = 0.6 / Math.max(half.y, 0.08);
      body.angularVelocity.set(kick.z * spin, 0, -kick.x * spin);
    }
    body.addEventListener("collide", ({ contact, body: other }: { contact: CANNON.ContactEquation; body: CANNON.Body }) => {
      const speed = Math.abs(contact.getImpactVelocityAlongNormal());
      loose.landed ??= 0;
      const hit = this.near.get(other);
      this.onImpact?.(loose, speed, { is: this.whatIs(other), madeOf: madeOfAt(other, contact) });
      if (speed <= KNOCKS_FROM || !hit) return;
      hit.onKnock?.();
      if (hit.duck === undefined) return;
      const { x, y, z } = contact.bi === body ? contact.ri : contact.rj;
      this.around.onDuck(hit.duck, new THREE.Vector3(body.position.x + x, body.position.y + y, body.position.z + z), new THREE.Vector3(...body.velocity.toArray()));
    });
    this.world.addBody(body);
    this.loose.push(loose);
    return loose;
  }

  private whatIs(body: CANNON.Body): Hit["is"] {
    if (body === this.floor) return "floor";
    if (body === this.wagon) return "wagon";
    if (this.walls.includes(body)) return "wall";
    const hit = this.near.get(body);
    if (!hit) return "toy";
    return hit.duck === undefined ? "thing" : "duck";
  }
  /** The halls that the wagon is between now. */
  private standAround(z: number): void {
    this.solidsFrom = z;
    const all = this.around.solidsNear(z);
    this.solids = all.map(({ onKnock, ...solid }) => ({ stands: new StandsStill([solid]), onKnock }));
  }
  /** Whatever is near a toy that moves is in its way, as it is in this picture. The rest is not in the world. */
  private standInTheWay(): void {
    const awake = this.loose.filter(({ body }) => body.sleepState !== SLEEPING);
    const isNear = (stands: Standing) => awake.some(({ body }) => stands.isNear(body.position, body.boundingRadius));
    const near: typeof this.near = new Map();
    const place = (stands: Moves, matrix: THREE.Matrix4, about: { duck?: number; object?: THREE.Object3D }) => {
      stands.put(matrix);
      if (isNear(stands)) near.set(stands.body, { stands, ...about });
      else stands.forget();
    };
    for (const { stands, onKnock } of awake.length ? this.solids : []) if (isNear(stands)) near.set(stands.body, { stands, onKnock });
    for (const scene of awake.length ? this.around.scenes() : []) {
      if (!isSeen(scene) || !awake.some(({ body }) => Math.abs(body.position.z - scene.position.z) < SCENE_WITHIN)) continue;
      scene.updateWorldMatrix(true, true);
      for (const { object, moves } of this.solidScene(scene).parts) if (isSeen(object)) place(moves, object.matrixWorld, { object });
    }
    const ducks = awake.length ? this.around.ducks() : [];
    for (const key of this.ducks.keys()) if (!ducks.some((duck) => duck.key === key)) this.ducks.delete(key);
    for (const { id, key, root, balls } of ducks) {
      let duck = this.ducks.get(key);
      if (!duck) this.ducks.set(key, (duck = { id, stands: new Moves((size) => balls.map(({ at, radius }) => ({ half: new THREE.Vector3().setScalar(radius * Math.cbrt(size.x * size.y * size.z)), at: at.clone().multiply(size), turn: new THREE.Quaternion(), isBall: true }))) }));
      duck.id = id;
      place(duck.stands, root, { duck: id });
    }
    for (const body of this.near.keys()) if (!near.has(body)) this.world.removeBody(body);
    for (const body of near.keys()) if (!this.near.has(body)) this.world.addBody(body);
    this.near = near;
  }
  private solidScene(group: THREE.Object3D): SolidScene {
    let scene = this.scenes.get(group);
    if (!scene) this.scenes.set(group, (scene = new SolidScene(group)));
    return scene;
  }
  /** While nothing flies about there is time to look at what the next scenes are made of. */
  private readAhead(z: number): void {
    const scenes = this.around.scenes();
    if (this.read === scenes.length) return;
    const next = scenes.toSorted((one, other) => Math.abs(one.position.z - z) - Math.abs(other.position.z - z)).map((group) => this.solidScene(group));
    const until = performance.now() + READS_FOR;
    while (performance.now() < until) {
      if (next.some((scene) => scene.readOn())) continue;
      this.read = scenes.length;
      return;
    }
  }
  /** Whoever sleeps on something that has moved, or that is gone, wakes. */
  private wakeSleepers(): void {
    const at = new THREE.Vector3();
    for (const known of this.loose) {
      const { body, liesOn } = known;
      if (body.sleepState !== SLEEPING || !liesOn.length) continue;
      const lies = liesOn.every(({ object, at: place }) => {
        if (!isSeen(object)) return false;
        object.updateWorldMatrix(true, false);
        return at.copy(place).applyMatrix4(object.matrixWorld).distanceTo(new THREE.Vector3(...body.position.toArray())) < SLIPS;
      });
      if (lies) continue;
      body.wakeUp();
      [known.landed, known.liesOn] = [0, []];
    }
  }
  /** What is on its way to whoever stands on the wagon is not stopped by an edge of the television before them. */
  passWagon(loose: Loose, does: boolean): void {
    (loose as Known).body.collisionFilterMask = does ? ~WAGON_GROUP : -1;
  }
  /** Whoever stands on the wagon moves with it, and is small: so a toy that flies feels ahead for them, too. */
  private bounceOffAboard(known: Known, aboard: readonly Aboard[], wagonZ: number, speed: number): void {
    const { body, radius } = known;
    const [from, to] = [new THREE.Vector3(...body.previousPosition.toArray()), new THREE.Vector3(...body.position.toArray())];
    // As whoever rides along sees it.
    from.z -= this.wagonWas;
    to.z -= wagonZ;
    for (const { at, radius: large, onHit } of aboard) {
      const reach = large + radius;
      const nearest = new THREE.Line3(from, to).closestPointToPoint(at, true, new THREE.Vector3());
      if (nearest.distanceTo(at) >= reach) continue;
      const normal = (from.distanceTo(at) >= reach ? touchesFrom(from, to, at, reach) : nearest.clone()).sub(at);
      if (normal.lengthSq() < 1e-9) normal.set(0, 1, 0);
      normal.normalize();
      const velocity = new THREE.Vector3(body.velocity.x, body.velocity.y, body.velocity.z - speed);
      const into = velocity.dot(normal);
      to.copy(at).addScaledVector(normal, reach + 1e-3);
      body.position.set(to.x, to.y, to.z + wagonZ);
      if (into >= 0) continue;
      velocity.addScaledVector(normal, -into).multiplyScalar(BOUNCE.along).addScaledVector(normal, -into * BOUNCE.away);
      body.velocity.set(velocity.x, velocity.y, velocity.z + speed);
      known.landed ??= 0;
      this.onImpact?.(known, -into, { is: "wagon", madeOf: null });
      onHit(known, -into);
      if (!this.has(known)) return;
    }
  }
  /** Nothing stays on the wagon or on the line before it, where it would be in the way of whoever drives. */
  private rollAside({ body, radius }: Known, wagonZ: number, speed: number): void {
    const { x, y, z } = body.position;
    const [ahead, isSlow] = [wagonZ + WAGON.front - z, body.velocity.length() < ASIDE.speed + Math.abs(speed)];
    const isOnTop = y > this.room.floorY + WAGON.height && ahead < 0 && z < wagonZ + WAGON.back + radius && Math.abs(x) < WAGON.halfWidth + radius;
    const isBefore = speed < 0 && y < this.room.floorY + 0.5 && ahead >= -radius && ahead < ASIDE.ahead && Math.abs(x) < ASIDE.clear;
    if (!isSlow || !(isOnTop ? this.touchesSomething(body) : isBefore)) return;
    body.wakeUp();
    body.velocity.x = (x < 0 ? -1 : 1) * ASIDE.speed;
  }
  private touchesSomething(body: CANNON.Body): boolean {
    return this.world.contacts.some(({ bi, bj }) => bi === body || bj === body);
  }
  /** What stands about under it or beside it. */
  private *touchedBy(body: CANNON.Body) {
    for (const { bi, bj } of this.world.contacts) {
      const hit = bi === body ? this.near.get(bj) : bj === body ? this.near.get(bi) : undefined;
      if (hit) yield hit;
    }
  }
  /** It rolls out, and lies still. */
  private settle(known: Known): void {
    const { body } = known;
    const speed = body.velocity.length();
    const isPushed = speed > known.speed + PUSHED;
    known.speed = speed;
    if (known.landed === null) return;
    known.landed = isPushed ? 0 : known.landed + STEP;
    const share = clamp(known.landed / DAMPING.within, 0, 1);
    body.linearDamping = body.angularDamping = lerp(0.35, DAMPING.onTheFloor, share);
    const hits = [...this.touchedBy(body)];
    // Whoever it lies on may walk away, and take it along until then.
    const carries = hits.find(({ stands: { body: under } }) => under.velocity.length() + under.angularVelocity.length() > CARRIES);
    if (carries) this.goAlong(body, carries.stands.body);
    if (carries || hits.some(({ duck }) => duck !== undefined)) return;
    if (share < 1 || speed >= DAMPING.liesFrom || !this.touchesSomething(body)) return;
    body.sleep();
    known.liesOn = hits.flatMap(({ object }) => (object ? [{ object, at: object.worldToLocal(new THREE.Vector3(...body.position.toArray())) }] : []));
  }

  /** On something that moves it is held back by that, and not by the floor, which would pull it off. */
  private goAlong(body: CANNON.Body, under: CANNON.Body): void {
    const goes = under.getVelocityAtWorldPoint(body.position, new CANNON.Vec3());
    const keeps = (1 - body.linearDamping) ** STEP;
    body.linearDamping = DAMPING.inTheAir;
    body.velocity.x = lerp(goes.x, body.velocity.x, keeps);
    body.velocity.z = lerp(goes.z, body.velocity.z, keeps);
  }
  /** How big an object is, and where its middle is, before it is turned. Things without a shape of their own say so in `userData.box`. */
  private measure(object: THREE.Object3D): { middle: THREE.Vector3; half: THREE.Vector3 } {
    const box = new THREE.Box3();
    if (object.userData["box"] instanceof THREE.Box3) box.copy(object.userData["box"]);
    else {
      object.updateWorldMatrix(true, true);
      const unturned = new THREE.Matrix4().compose(object.getWorldPosition(new THREE.Vector3()), object.getWorldQuaternion(new THREE.Quaternion()), new THREE.Vector3(1, 1, 1)).invert();
      object.traverseVisible((node) => {
        if (!(node instanceof THREE.Mesh)) return;
        node.geometry.computeBoundingBox();
        box.union(node.geometry.boundingBox!.clone().applyMatrix4(unturned.clone().multiply(node.matrixWorld)));
      });
    }
    const half = box.getSize(new THREE.Vector3()).multiplyScalar(0.5);
    return { middle: box.getCenter(new THREE.Vector3()), half: half.max(new THREE.Vector3().setScalar(0.02)) };
  }

  /** Leaves the object where it is. */
  remove(loose: Loose): void {
    const index = this.loose.findIndex(({ body }) => body === loose.body);
    if (index < 0) return;
    this.loose.splice(index, 1);
    this.world.removeBody(loose.body);
    // Whatever slept on it would hang in the air.
    for (const { body } of this.loose) if (body.position.distanceTo(loose.body.position) < body.boundingRadius + loose.body.boundingRadius + NEXT_TO) body.wakeUp();
  }
  has(loose: Loose): boolean {
    return this.loose.some(({ body }) => body === loose.body);
  }

  /** Everything falls for a sixtieth of a second. */
  private step(middle: number, speed: number, force: THREE.Vector3): void {
    const awake: CANNON.Body[] = [];
    for (const { body } of this.loose) {
      if (body.sleepState === SLEEPING) {
        if (speed !== 0 && Math.abs(body.position.z - middle) < NEAR_WAGON && Math.abs(body.position.x) < WAGON.halfWidth + body.boundingRadius) body.wakeUp();
        else continue;
      }
      if (body.velocity.length() > FAST.most) body.velocity.scale(FAST.most / body.velocity.length(), body.velocity);
      awake.push(body);
    }
    const before = awake.map(({ position, quaternion }) => ({ position: position.clone(), quaternion: quaternion.clone() }));
    const fastest = awake.reduce((most, { velocity }) => Math.max(most, velocity.length()), 0);
    const parts = clamp(Math.ceil((fastest * STEP) / FAST.way), 1, FAST.parts);
    for (let part = 0; part < parts; part++) {
      for (const body of awake) {
        gravityAt(body.position.z, force).multiplyScalar(body.mass);
        body.force.set(body.force.x + force.x, body.force.y + force.y, body.force.z + force.z);
      }
      this.world.step(STEP / parts);
    }
    for (const [i, body] of awake.entries()) {
      body.previousPosition.copy(before[i]!.position);
      body.previousQuaternion.copy(before[i]!.quaternion);
    }
  }
  update(dt: number, wagonZ: number): void {
    const middle = wagonZ + (WAGON.front + WAGON.back) / 2;
    const before = this.wagonZ ?? middle;
    this.wagonZ = middle;
    // It pushes with the speed it has, unless it has just been put somewhere else.
    const speed = dt > 0 && Math.abs(middle - before) < 1 ? (middle - before) / dt : 0;
    this.wagon.velocity.set(0, 0, speed);
    if (this.solidsFrom === null || Math.abs(middle - this.solidsFrom) > SOLIDS_FOR) this.standAround(middle);
    this.wakeSleepers();
    this.standInTheWay();
    if (!this.near.size) this.readAhead(middle);
    this.owed = Math.min(this.owed + dt, STEP * MOST_STEPS);
    const force = new THREE.Vector3();
    const aboard = this.loose.some(({ body }) => body.sleepState !== CANNON.Body.SLEEPING && Math.abs(body.position.z - middle) < NEAR_WAGON) ? this.around.aboard() : [];
    const steps = Math.max(0, Math.ceil(this.owed / STEP - 1e-9));
    for (let nth = 0; nth < steps; nth++) {
      this.owed -= STEP;
      this.wagon.position.set(0, this.room.floorY + WAGON.height / 2, middle - speed * this.owed);
      for (const { stands } of this.near.values()) if (stands instanceof Moves) stands.goTo(nth, steps, STEP);
      this.step(middle, speed, force);
      const origin = middle - speed * this.owed - (WAGON.front + WAGON.back) / 2;
      for (const known of [...this.loose]) {
        if (known.body.sleepState === CANNON.Body.SLEEPING) continue;
        this.settle(known);
        if (Math.abs(known.body.position.z - middle) > NEAR_WAGON) continue;
        this.rollAside(known, origin, speed);
        this.bounceOffAboard(known, aboard, origin, speed);
      }
      this.wagonWas = origin;
    }
    if (steps) for (const { stands } of this.near.values()) if (stands instanceof Moves) stands.arrive();
    // Now is somewhere between the last two steps. Drawn where the last one ended, toys stand still on some frames of a quick screen.
    const part = 1 + this.owed / STEP;
    for (const loose of [...this.loose]) {
      const { object, body, offset } = loose;
      body.previousPosition.lerp(body.position, part, body.interpolatedPosition);
      body.previousQuaternion.slerp(body.quaternion, part, body.interpolatedQuaternion);
      object.quaternion.copy(body.interpolatedQuaternion);
      object.position.copy(offset).applyQuaternion(object.quaternion).add(body.interpolatedPosition);
      if (body.position.z > wagonZ + GONE_BEHIND || body.position.y < this.room.floorY - GONE_BELOW) {
        this.remove(loose);
        object.visible = false;
      }
    }
  }
  /** Whether something that flies about hits this. */
  strikes(at: THREE.Vector3, radius: number): boolean {
    return this.loose.some(({ body }) => body.velocity.length() > 1.2 && Math.hypot(body.position.x - at.x, body.position.y - at.y, body.position.z - at.z) < radius + 0.15);
  }
}

/** Where something on its way from one place to another first comes so near to a third. */
function touchesFrom(from: THREE.Vector3, to: THREE.Vector3, at: THREE.Vector3, reach: number): THREE.Vector3 {
  const way = to.clone().sub(from);
  const back = from.clone().sub(at);
  const [a, b, c] = [way.lengthSq(), back.dot(way), back.lengthSq() - reach * reach];
  return from.clone().addScaledVector(way, clamp((-b - Math.sqrt(Math.max(0, b * b - a * c))) / a, 0, 1));
}
