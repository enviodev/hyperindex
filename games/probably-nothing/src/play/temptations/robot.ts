import * as THREE from "three";
import { FORKS } from "../../collapse/forks.ts";
import { SMASHES } from "../../collapse/smash/smashes.ts";
import { approach, clamp, smoothstep } from "../../engine/math.ts";
import { markMoving } from "../../engine/raytrace-surface.ts";
import { posed } from "../../life/bodies.ts";
import type { Ride } from "../../ride/ride.ts";
import { TEMPTED } from "../../story/collapse-lines.ts";
import type { Tunnel } from "../../world/tunnel.ts";
import { PAINT, plain, put, scrap, turned, Workbench } from "../../world/workshop.ts";
import { HelpfulRobot, pegShape, STAGE, TAKEN } from "../machines/helpful-robot.ts";
import { Temptation } from "./temptation.ts";
import { TEMPTING_INTO } from "./where.ts";

const STANDS = { hall: FORKS.robot.hall, into: TEMPTING_INTO.robot, side: 1, x: 1.58 } as const;
/** A cloth from wall to wall. The nearer edge is sewn on, and the peg holds up the other one. */
const CLOTH = { width: 4.7, long: 2.7, y: 2.72, from: 1.05 };
const PEG = { x: 0.42, y: CLOTH.y - 0.06 };
/** Metres in front of the wagon that there is room for it to hang. */
const CLEARS = 1.45;
/** Where the track goes away from, how fast, and how much of it there is: the end has to be seen to come. The last metres of the way are up into the pipe. */
const RAILS_FROM = 1.98;
const REELS = { ahead: 1.2, metresPerSecond: 34, metres: 26, rises: 4.5 };
/** Radians. Up it goes with him, and then to the side with everything else. */
const FLAPS_UP = 1.2;
/** No piece of the halls has this many before it. */
const CLOTH_KEY = 2e8;
/** From the middle of the track to the mouth of the pipe. */
const TO_PIPE = { x: 2, y: 1.3, z: -1 };

const WALLS_GO = SMASHES.robot!.hits.at(-1)!.at;

type Falls = Tunnel["falls"];
/** A robot who can hold that for you. */
class Robot extends Temptation {
  private readonly robot: HelpfulRobot;
  private readonly cloth: THREE.Group;
  private readonly peg: THREE.Group;
  /** Metres of track that have gone, and whoever has hold of everything else. */
  private reeled = 0;
  private others: Falls = null;
  /** Metres that the cloth is further off, for a wagon that stands closer than usual. */
  private staysBack = 0;
  constructor(ride: Ride, robot: HelpfulRobot, { cloth, peg }: { cloth: THREE.Group; peg: THREE.Group }) {
    super({ ride, machine: robot, card: "robot", lines: TEMPTED.robot, stands: STANDS });
    [this.robot, this.cloth, this.peg] = [robot, cloth, peg];
    robot.group.position.y = STAGE;
    cloth.position.set(0, CLOTH.y, this.at.z + CLOTH.from);
    peg.position.set(PEG.x, PEG.y, this.at.z + CLOTH.from - CLOTH.long);
    ride.scene.add(cloth, peg);
    const { lamp, wheels } = ride.cart.wagon;
    const local = (point: THREE.Vector3) => robot.group.worldToLocal(point);
    robot.whereIs = (what) => local(what === "lamp" ? lamp.getWorldPosition(new THREE.Vector3()) : what === "wheel" ? wheels[1]!.getWorldPosition(new THREE.Vector3()) : what === "rails" ? new THREE.Vector3(0, 0.15, this.at.z - 0.4) : peg.getWorldPosition(new THREE.Vector3()));
  }
  protected get lookAt(): THREE.Vector3 {
    const { robot, at } = this;
    if (robot.hasTaken("rails")) return new THREE.Vector3(0.75, 1.65, at.z);
    return new THREE.Vector3(at.x - (robot.since === null ? 0.25 : 0.55), robot.since === null ? 1.45 : 1.3, at.z);
  }
  override update(dt: number): void {
    const { robot, cloth, peg, ride } = this;
    robot.isInHand = robot.grips.some((grip) => grip === ride.hands.held);
    super.update(dt);
    cloth.visible = robot.group.visible;
    peg.visible = cloth.visible && !robot.hasTaken("peg");
    // It goes with him, and stays a little in front of him.
    const { magnet, since } = robot;
    const isGone = magnet && since !== null && robot.momentAt(since) > TAKEN.arrives;
    this.light(robot.hasTaken("lamp") ? 0.45 : 1, dt, isGone ? new THREE.Vector3().setFromMatrixPosition(magnet).add(new THREE.Vector3(0.2, 0.3, 1.5)) : undefined);
  }
  /** First he gives the key back. */
  protected override get thinksItOver(): number {
    return 9;
  }
  /** Any more, and nobody could see him smile. */
  override get torch(): number {
    return this.robot.hasTaken("lamp") ? 0 : 1 - this.near * 0.65;
  }
  protected fall(since: number, dt: number): void {
    this.robot.standBefore(this.ride.z);
    const { robot, ride, cloth } = this;
    const { wagon, tip } = ride.cart;
    this.staysBack = approach(this.staysBack, Math.max(0, this.at.z + CLOTH.from + CLEARS - ride.z), 3, dt);
    cloth.position.z = this.at.z + CLOTH.from - this.staysBack;
    this.peg.position.z = cloth.position.z - CLOTH.long;
    if (robot.hasTaken("lamp")) {
      // Its light stays where it is, at nothing: with one light fewer, every shader would be compiled again.
      for (const part of wagon.lamp.children) part.visible = part instanceof THREE.Light;
    }
    if (robot.hasTaken("wheel")) {
      if (wagon.wheels[1]!.visible) {
        ride.services.audio.thump();
        ride.services.gfx.dip(0.4);
      }
      wagon.wheels[1]!.visible = false;
      [tip.forward, tip.left] = [0.07, -0.11];
    }
    if (robot.hasTaken("rails")) {
      this.reeled = (since - RAILS_FROM) * REELS.metresPerSecond;
      // Whoever breaks the halls has everything from some moment on, but not this.
      if (ride.tunnel.falls !== this.withoutTrack) this.others = ride.tunnel.falls;
      ride.tunnel.falls = this.withoutTrack;
    }
    const magnet = this.broughtDown?.partOf("magnet");
    if (!magnet) return;
    magnet.object.updateMatrixWorld();
    robot.magnet = magnet.carries.matrixWorld;
    const moment = robot.momentAt(since);
    const up = smoothstep(TAKEN.leaves, TAKEN.arrives + 0.1, moment) * FLAPS_UP;
    cloth.rotation.x = up;
    const { falls } = ride.tunnel;
    if (!falls || moment < WALLS_GO) return;
    if (cloth.matrixAutoUpdate) cloth.updateMatrix();
    cloth.matrixAutoUpdate = false;
    cloth.matrix.copy(falls(cloth.matrix, "awning", CLOTH_KEY));
  }
  private readonly withoutTrack: NonNullable<Falls> = (matrix, piece, key) => (piece === "track" ? takenIn(matrix, this.at.z + REELS.ahead, this.reeled) : (this.others?.(matrix, piece, key) ?? matrix));
  override dispose(): void {
    super.dispose();
    for (const thing of [this.cloth, this.peg]) {
      thing.removeFromParent();
      scrap(thing);
    }
  }
}
const moved = new THREE.Matrix4();
/** The track goes into the pipe like a noodle, a plank at a time. */
const takenIn = (matrix: THREE.Matrix4, from: number, reeled: number): THREE.Matrix4 => {
  const away = from - matrix.elements[14]!;
  if (away < 0) return matrix;
  const left = away - reeled;
  if (left < 0 || away > REELS.metres) return NOWHERE;
  // Whatever lay close by already has to set off from the floor as well.
  const up = clamp(1 - left / REELS.rises, 0, 1) ** 2 * Math.min(1, reeled / REELS.rises);
  moved.copy(matrix).multiply(posed(new THREE.Matrix4(), 0, 0, 0, { tilt: -up * 0.8, size: 1 - up * 0.7 }));
  const { elements } = moved;
  elements[12]! += up * TO_PIPE.x;
  elements[13]! += up * TO_PIPE.y;
  elements[14] = from - left + up * TO_PIPE.z;
  return moved;
};
const NOWHERE = new THREE.Matrix4().makeScale(0, 0, 0);

/** A picnic cloth, sewn along the edge at its origin, that sags a little on its way to the other. */
async function clothShape(): Promise<THREE.Group> {
  const bench = new Workbench("the cloth that the peg holds");
  const STRIPES = 9;
  for (let i = 0; i < STRIPES; i++) {
    const wide = CLOTH.width / STRIPES;
    const x = (i - (STRIPES - 1) / 2) * wide;
    const strip = new THREE.BoxGeometry(wide, 0.025, CLOTH.long, 3, 1, 14).toNonIndexed();
    const position = strip.getAttribute("position");
    for (let j = 0; j < position.count; j++) {
      const along = 0.5 - position.getZ(j) / CLOTH.long;
      const across = position.getX(j) + x;
      // Pinched up where the peg is.
      const pinch = 1 - 0.75 * Math.exp(-(((across - PEG.x) / 0.55) ** 2));
      position.setXYZ(j, across, position.getY(j) - Math.sin(along * Math.PI) * 0.1 - along * 0.16 * pinch + Math.sin(across * 5) * 0.025 * along, -along * CLOTH.long);
    }
    strip.computeVertexNormals();
    bench.add("felt", plain(strip), i % 2 ? PAINT.cream : PAINT.red);
  }
  // What it is sewn to, from wall to wall.
  bench.add("wood", put(turned(0.035, 0.035, 6.4, 12), 0, 0, 0, { lean: Math.PI / 2 }));
  const cloth = await bench.glue();
  markMoving(cloth);
  return cloth;
}

export async function loadRobot(ride: Ride): Promise<Temptation> {
  const { audio, gfx } = ride.services;
  const { lamp, wheels } = ride.cart.wagon;
  const copyOf = (thing: THREE.Object3D) => {
    const copy = thing.clone();
    copy.remove(...copy.children.filter((part) => part instanceof THREE.Light));
    copy.userData["size"] = 1;
    return copy;
  };
  const [robot, cloth, peg] = await Promise.all([HelpfulRobot.load(audio, gfx.reducedMotion, { lamp: copyOf(lamp), wheel: copyOf(wheels[1]!) }), clothShape(), pegShape()]);
  markMoving(peg);
  return new Robot(ride, robot, { cloth, peg });
}
