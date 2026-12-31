import * as CANNON from "cannon-es";
import * as THREE from "three";
import { clamp, lerp } from "../engine/math.ts";
import { line } from "../world/line.ts";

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
  /** Those who are near enough to be hit. */
  ducks(): readonly { id: number; at: THREE.Vector3; radius: number }[];
  onDuck(id: number): void;
  aboard(): readonly Aboard[];
  /** The first thing of a scene on the way from one place to another. */
  sceneBetween(from: THREE.Vector3, to: THREE.Vector3): { at: THREE.Vector3; normal: THREE.Vector3 } | null;
}
/** Metres from its middle in which the wagon can touch something. */
const NEAR_WAGON = 3;
/** Metres that the wagon goes before it looks round again for what stands about. */
const SOLIDS_FOR = 6;
const NOTHING_AROUND: Surroundings = { solidsNear: () => [], ducks: () => [], onDuck: () => {}, aboard: () => [], sceneBetween: () => null };
/** Metres a second from which on it is a knock, and no longer only leaning on something. */
const KNOCKS_FROM = 0.8;
/** Metres a second from which on a toy could get through the side of a thing between two steps. */
const FLIES_FROM = 0.6;
/** The share of its speed that a toy keeps when it comes off something in a scene: away from it, and along it. */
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
 * Finds the same pairs in the same order as the one that cannon-es has, which asks whether two walls may touch, for each two of over a hundred things that stand in the halls. That is most of
 * what physics takes in a picture in which nothing flies about.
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
  private readonly walls: CANNON.Body[];
  private readonly loose: Known[] = [];
  private readonly room: { floorY: number; halfWidth: number; limit: 24 | 12 };
  private readonly around: Surroundings;
  private solids: CANNON.Body[] = [];
  private readonly ducks: { body: CANNON.Body; id: number }[] = [];
  private readonly knocked = new Map<CANNON.Body, () => void>();
  private solidsFrom: number | null = null;
  /** Seconds that the bodies still have to live. Below zero they are ahead of the picture, by less than a step. */
  private owed = 0;
  private wagonZ: number | null = null;
  /** Told when something lands, with how hard, for the sound of it. */
  onImpact: ((loose: Loose, speed: number) => void) | null = null;

  constructor(room: { floorY: number; halfWidth: number; limit: 24 | 12 }, around: Surroundings = NOTHING_AROUND) {
    [this.room, this.around] = [room, around];
    this.world.defaultContactMaterial.friction = 0.45;
    this.world.defaultContactMaterial.restitution = 0.32;
    const floor = new CANNON.Body({ mass: 0, shape: new CANNON.Plane() });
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
    const body = new CANNON.Body({ mass, linearDamping: DAMPING.inTheAir, angularDamping: shape === "ball" ? 0.35 : 0.2, allowSleep: true, sleepSpeedLimit: 0.15, sleepTimeLimit: 1 });
    body.addShape(shape === "ball" ? new CANNON.Sphere((half.x + half.y + half.z) / 3) : new CANNON.Box(new CANNON.Vec3(half.x, half.y, half.z)));
    const loose: Known = { object, body, offset: middle.negate(), radius: Math.min(half.x, half.y, half.z), landed: null, speed: 0 };
    body.quaternion.set(...object.quaternion.toArray());
    const at = object.position.clone().sub(loose.offset.clone().applyQuaternion(object.quaternion));
    body.position.set(at.x, at.y, at.z);
    body.previousPosition.copy(body.position);
    body.previousQuaternion.copy(body.quaternion);
    if (kick) {
      this.standAround(at.z);
      body.velocity.set(kick.x, kick.y, kick.z);
      // Whatever is thrown tumbles the way it goes.
      const spin = 0.6 / Math.max(half.y, 0.08);
      body.angularVelocity.set(kick.z * spin, 0, -kick.x * spin);
    }
    body.addEventListener("collide", ({ contact, body: other }: { contact: CANNON.ContactEquation; body: CANNON.Body }) => {
      const speed = Math.abs(contact.getImpactVelocityAlongNormal());
      loose.landed ??= 0;
      this.onImpact?.(loose, speed);
      if (speed > KNOCKS_FROM) this.knocked.get(other)?.();
    });
    this.world.addBody(body);
    this.loose.push(loose);
    return loose;
  }

  private standAround(z: number): void {
    for (const body of this.solids) {
      this.world.removeBody(body);
      this.knocked.delete(body);
    }
    this.solidsFrom = z;
    this.solids = this.around.solidsNear(z).map(({ half, at, turn, onKnock }) => {
      const body = new CANNON.Body({ mass: 0, shape: new CANNON.Box(new CANNON.Vec3(...half.toArray())), position: new CANNON.Vec3(...at.toArray()), quaternion: new CANNON.Quaternion(...turn.toArray()) });
      if (onKnock) this.knocked.set(body, onKnock);
      this.world.addBody(body);
      return body;
    });
  }
  /** They walk and jump, so each has to be where it is drawn. */
  private placeDucks(): void {
    const near = this.loose.some(({ body }) => body.sleepState !== CANNON.Body.SLEEPING) ? this.around.ducks() : [];
    for (const { body } of this.ducks.splice(near.length)) {
      this.world.removeBody(body);
      this.knocked.delete(body);
    }
    for (const [index, { id, at, radius }] of near.entries()) {
      let duck = this.ducks[index];
      if (!duck) {
        const made = { body: new CANNON.Body({ type: CANNON.Body.KINEMATIC, shape: new CANNON.Sphere(radius) }), id };
        duck = made;
        this.ducks.push(made);
        this.knocked.set(made.body, () => this.around.onDuck(made.id));
        this.world.addBody(made.body);
      }
      duck.id = id;
      const [shape] = duck.body.shapes as [CANNON.Sphere];
      if (shape.radius !== radius) {
        shape.radius = radius;
        shape.updateBoundingSphereRadius();
        duck.body.updateBoundingRadius();
      }
      duck.body.position.set(at.x, at.y, at.z);
      duck.body.aabbNeedsUpdate = true;
    }
  }
  /** What is on its way to whoever stands on the wagon is not stopped by an edge of the television before them. */
  passWagon(loose: Loose, does: boolean): void {
    (loose as Known).body.collisionFilterMask = does ? ~WAGON_GROUP : -1;
  }
  /** What a scene is made of has no body, for it can be anything: so a toy that flies feels ahead for it. */
  private bounceOffScene(body: CANNON.Body): void {
    if (body.velocity.length() < FLIES_FROM) return;
    const from = new THREE.Vector3(...body.previousPosition.toArray());
    const to = new THREE.Vector3(...body.position.toArray());
    const way = to.clone().sub(from);
    const hit = this.around.sceneBetween(from, to.clone().add(way.clone().setLength(Math.min(body.boundingRadius, 0.12))));
    if (!hit || way.dot(hit.normal) >= 0) return;
    const velocity = new THREE.Vector3(...body.velocity.toArray());
    const into = velocity.dot(hit.normal);
    velocity.addScaledVector(hit.normal, -into).multiplyScalar(BOUNCE.along).addScaledVector(hit.normal, -into * BOUNCE.away);
    body.velocity.set(...velocity.toArray());
    body.position.copy(body.previousPosition);
    const known = this.loose.find((loose) => loose.body === body);
    if (known) this.onImpact?.(known, -into);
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
      this.onImpact?.(known, -into);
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
  private touchesSomething(body: CANNON.Body, fits: (other: CANNON.Body) => boolean = () => true): boolean {
    return this.world.contacts.some(({ bi, bj }) => (bi === body && fits(bj)) || (bj === body && fits(bi)));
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
    // Whoever it lies on may walk away.
    if (this.ducks.length > 0 && this.touchesSomething(body, (other) => this.ducks.some((duck) => duck.body === other))) body.wakeUp();
    else if (share === 1 && speed < DAMPING.liesFrom && this.touchesSomething(body)) body.sleep();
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
  }
  has(loose: Loose): boolean {
    return this.loose.some(({ body }) => body === loose.body);
  }

  update(dt: number, wagonZ: number): void {
    const middle = wagonZ + (WAGON.front + WAGON.back) / 2;
    const before = this.wagonZ ?? middle;
    this.wagonZ = middle;
    // It pushes with the speed it has, unless it has just been put somewhere else.
    const speed = dt > 0 && Math.abs(middle - before) < 1 ? (middle - before) / dt : 0;
    this.wagon.velocity.set(0, 0, speed);
    if (this.solidsFrom === null || Math.abs(middle - this.solidsFrom) > SOLIDS_FOR) this.standAround(middle);
    this.placeDucks();
    this.owed = Math.min(this.owed + dt, STEP * MOST_STEPS);
    const force = new THREE.Vector3();
    const aboard = this.loose.some(({ body }) => body.sleepState !== CANNON.Body.SLEEPING && Math.abs(body.position.z - middle) < NEAR_WAGON) ? this.around.aboard() : [];
    while (this.owed > 0) {
      this.owed -= STEP;
      this.wagon.position.set(0, this.room.floorY + WAGON.height / 2, middle - speed * this.owed);
      for (const { body } of this.loose) {
        if (body.sleepState === CANNON.Body.SLEEPING) {
          if (speed !== 0 && Math.abs(body.position.z - middle) < NEAR_WAGON && Math.abs(body.position.x) < WAGON.halfWidth + body.boundingRadius) body.wakeUp();
          else continue;
        }
        gravityAt(body.position.z, force).multiplyScalar(body.mass);
        body.force.set(body.force.x + force.x, body.force.y + force.y, body.force.z + force.z);
      }
      this.world.step(STEP);
      const origin = middle - speed * this.owed - (WAGON.front + WAGON.back) / 2;
      for (const known of [...this.loose]) {
        if (known.body.sleepState === CANNON.Body.SLEEPING) continue;
        this.bounceOffScene(known.body);
        this.settle(known);
        if (Math.abs(known.body.position.z - middle) > NEAR_WAGON) continue;
        this.rollAside(known, origin, speed);
        this.bounceOffAboard(known, aboard, origin, speed);
      }
      this.wagonWas = origin;
    }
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
