import * as CANNON from "cannon-es";
import * as THREE from "three";
import { line } from "../world/line.ts";

/** Toys fall like toys: a metre of the game is four centimetres of one, but nobody wants to watch them do it at that speed. */
const GRAVITY = 9.82;
const STEP = 1 / 60;
const MOST_STEPS = 3;
/** Metres behind the wagon, or below the floor, where nobody will miss it. */
const GONE_BEHIND = 20;
const GONE_BELOW = 4;
const WALL = 1;
const WAGON = { halfWidth: 0.68, height: 0.92, front: -1.95, back: 1.76 };

/** Something that can be pushed, and where it has got to. Line space, like everything. */
export interface Loose {
  object: THREE.Object3D;
  body: CANNON.Body;
}
/** From the middle of a body to where its object is placed, which is mostly on the ground under it. */
interface Known extends Loose {
  offset: THREE.Vector3;
}

/** Which way is down at a place on the line. */
export function gravityAt(z: number, into = new THREE.Vector3()): THREE.Vector3 {
  return into.set(0, -GRAVITY, 0).applyQuaternion(line.at(z).turn.invert());
}

/** Scenery that falls over. No job ever waits for a body to land somewhere. */
export class Physics {
  private readonly world = new CANNON.World({ gravity: new CANNON.Vec3(0, 0, 0), allowSleep: true });
  private readonly wagon = new CANNON.Body({ type: CANNON.Body.KINEMATIC, shape: new CANNON.Box(new CANNON.Vec3(WAGON.halfWidth, WAGON.height / 2, (WAGON.back - WAGON.front) / 2)) });
  private readonly walls: CANNON.Body[];
  private readonly loose: Known[] = [];
  private readonly room: { floorY: number; halfWidth: number; limit: 24 | 12 };
  /** Seconds that the bodies still have to live. Below zero they are ahead of the picture, by less than a step. */
  private owed = 0;
  private wagonZ: number | null = null;
  /** Told when something lands, with how hard, for the sound of it. */
  onImpact: ((loose: Loose, speed: number) => void) | null = null;

  constructor(room: { floorY: number; halfWidth: number; limit: 24 | 12 }) {
    this.room = room;
    this.world.defaultContactMaterial.friction = 0.45;
    this.world.defaultContactMaterial.restitution = 0.32;
    const floor = new CANNON.Body({ mass: 0, shape: new CANNON.Plane() });
    floor.quaternion.setFromEuler(-Math.PI / 2, 0, 0);
    floor.position.y = room.floorY;
    this.walls = [-1, 1].map((side) => new CANNON.Body({ mass: 0, shape: new CANNON.Box(new CANNON.Vec3(WALL, 4, 400)), position: new CANNON.Vec3(side * (room.halfWidth + WALL), 4, -300) }));
    for (const body of [floor, ...this.walls, this.wagon]) this.world.addBody(body);
  }

  /** Takes an object from where it is. `kick` is how fast it leaves, in metres a second. */
  add(object: THREE.Object3D, shape: "box" | "ball", mass: number, kick?: THREE.Vector3): Loose {
    while (this.loose.length >= this.room.limit) this.remove(this.loose[0]!);
    const { middle, half } = this.measure(object);
    const body = new CANNON.Body({ mass, linearDamping: 0.12, angularDamping: shape === "ball" ? 0.35 : 0.2, allowSleep: true, sleepSpeedLimit: 0.15, sleepTimeLimit: 1 });
    body.addShape(shape === "ball" ? new CANNON.Sphere((half.x + half.y + half.z) / 3) : new CANNON.Box(new CANNON.Vec3(half.x, half.y, half.z)));
    const loose: Known = { object, body, offset: middle.negate() };
    body.quaternion.set(...object.quaternion.toArray());
    const at = object.position.clone().sub(loose.offset.clone().applyQuaternion(object.quaternion));
    body.position.set(at.x, at.y, at.z);
    body.previousPosition.copy(body.position);
    body.previousQuaternion.copy(body.quaternion);
    if (kick) {
      body.velocity.set(kick.x, kick.y, kick.z);
      // Whatever is thrown tumbles the way it goes.
      const spin = 0.6 / Math.max(half.y, 0.08);
      body.angularVelocity.set(kick.z * spin, 0, -kick.x * spin);
    }
    body.addEventListener("collide", ({ contact }: { contact: CANNON.ContactEquation }) => this.onImpact?.(loose, Math.abs(contact.getImpactVelocityAlongNormal())));
    this.world.addBody(body);
    this.loose.push(loose);
    return loose;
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
    this.owed = Math.min(this.owed + dt, STEP * MOST_STEPS);
    const force = new THREE.Vector3();
    while (this.owed > 0) {
      this.owed -= STEP;
      this.wagon.position.set(0, this.room.floorY + WAGON.height / 2, middle - speed * this.owed);
      for (const { body } of this.loose) {
        if (body.sleepState === CANNON.Body.SLEEPING) {
          if (Math.abs(body.position.z - middle) < 3 && speed !== 0) body.wakeUp();
          else continue;
        }
        gravityAt(body.position.z, force).multiplyScalar(body.mass);
        body.force.set(body.force.x + force.x, body.force.y + force.y, body.force.z + force.z);
      }
      this.world.step(STEP);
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
