import * as THREE from "three";
import { approach, clamp, smoothstep } from "../engine/math.ts";
import type { Grip } from "../play/hands.ts";
import { HALL_LENGTH } from "../world/hall-light.ts";
import { scrap } from "../world/workshop.ts";
import { LoadInHand } from "./other-train-hand.ts";
import { type Load, loadsOnTheTrain } from "./other-train-loads.ts";
import { DECK, DRIVER, GOOSE_EYES, LOAD_SIZE, makeDriver, makeEngine, makeLoad, makeTrack, makeWagon, PITCH, TRACK_TOP } from "./other-train-models.ts";
import type { Ride } from "./ride.ts";
import type { SetPiece } from "./set-piece.ts";

/** The halls it has to itself, first and last. Nobody speaks there, nothing is asked, and nothing else comes the other way. */
export const OTHER_LINE = [7, 10] as const;
/** The middle of its rails, on the right. */
const LINE_X = 1.56;
export const LINE_LENGTH = 44;
const LINE_FROM = -OTHER_LINE[0] * HALL_LENGTH - 4;
/** Where the front of it waits until somebody comes, and where it stands for whoever asked for less motion. */
const SETS_OFF = -OTHER_LINE[0] * HALL_LENGTH - 31;
const STANDS = SETS_OFF + 5;
/** Metres a second. */
const WALKING = 0.9;
/** Both go slower for as long as they pass, as trains do. In the fast gear nobody is asked to. */
const PASSING = { from: 13, share: 0.2 };
/** Metres ahead of the driver at which it toots, and the goose and the duck have seen each other. */
const TOOTS_AT = 17;
const SEEN_FROM = 10;
const STILL_LOOKING = -7;
/** Metres of rail for one rock from side to side, and how far. */
const ROCKS = { every: 1.4, by: 0.025 };
/** How far a load turns on its stand after whoever passes: enough to be seen, not so far that it hangs over the line. */
const LOOKS_ROUND = { least: 0.25, most: 1.25 };
const PAINTS = ["#d9483b", "#efb52f", "#5fa364", "#4a86c5", "#e79aa2", "#f4ead2", "#e27a34", "#2f8a8c"];
/** Held upright, a picture is too narrow to see the wagons go by, so the driver looks round at them. Metres to the side, up, and ahead. */
const GLANCE = { x: 1.5, y: 1.05, ahead: 4 };
const TAP = { seconds: 0.35, pixels: 14 };

interface Aboard {
  load: Load;
  mesh: THREE.Mesh;
  grip: Grip;
  /** What its wheels have been heard to do, as it came past. */
  isPast: boolean;
}

/** Somebody else is on this line, too: a small goods train, going the other way. It asks for nothing. Whoever wants to know what is on it takes something off. */
export class OtherTrain implements SetPiece {
  private readonly group = new THREE.Group();
  private readonly engine: THREE.Mesh;
  private readonly driver: THREE.Mesh;
  private readonly wagons: THREE.InstancedMesh;
  private readonly aboard: Aboard[];
  /** The front of the engine's rails, along the line, and how fast it goes. */
  private z = SETS_OFF;
  private speed = 0;
  private hasTooted = false;
  private nodding = 0;
  private hand: LoadInHand | null = null;
  private readonly glance = new THREE.Vector3();
  /** A finger on a load, which may still turn out to be aiming the lamp. */
  private touch: { on: Aboard; x: number; y: number; seconds: number } | null = null;
  private ride: Ride | null = null;
  private duckAtHome: THREE.Quaternion | null = null;

  /** Null if there aren't enough wagons for a train. */
  static async load(loads = loadsOnTheTrain()): Promise<OtherTrain | null> {
    if (loads.length === 0) return null;
    const [track, wagon, engine, driver, ...meshes] = await Promise.all([makeTrack(LINE_LENGTH), makeWagon(), makeEngine(), makeDriver(), ...loads.map(({ id }) => makeLoad(id))]);
    return new OtherTrain({ track, wagon, engine, driver, loads: loads.map((load, i) => ({ load, mesh: meshes[i]! })) });
  }
  private constructor({ track, wagon, engine, driver, loads }: { track: THREE.Mesh; wagon: THREE.Mesh; engine: THREE.Mesh; driver: THREE.Mesh; loads: { load: Load; mesh: THREE.Mesh }[] }) {
    [this.engine, this.driver] = [engine, driver];
    track.position.set(LINE_X, 0, LINE_FROM);
    this.wagons = new THREE.InstancedMesh(wagon.geometry, wagon.material, loads.length);
    this.wagons.castShadow = this.wagons.receiveShadow = true;
    for (const i of loads.keys()) this.wagons.setColorAt(i, new THREE.Color(PAINTS[i % PAINTS.length]));
    this.aboard = loads.map(({ load, mesh }) => {
      const aboard: Aboard = { load, mesh, isPast: false, grip: { id: `load-${load.id}`, verb: "press", on: this.group, object: mesh, radius: LOAD_SIZE * 0.4, isWhole: true, enabled: false, onPress: () => this.reachFor(aboard) } };
      return aboard;
    });
    this.group.add(track, engine, driver, this.wagons, ...loads.map(({ mesh }) => mesh));
    // It is where the bend puts it, and three looks for it on a straight line.
    this.group.traverse((node) => (node.frustumCulled = false));
  }

  private zOf(i: number): number {
    return this.z - (i + 1) * PITCH;
  }
  private get tail(): number {
    return this.zOf(this.aboard.length - 1);
  }

  get claims(): typeof OTHER_LINE | null {
    return this.ride && OTHER_LINE;
  }

  start(ride: Ride): void {
    // The newest boxes are different every time, and one of them may have the riddle's answer in it.
    if (ride.tunnel.halls.length <= OTHER_LINE[1] || ride.spots.some(({ position: { z } }) => ride.tunnel.hallAt(z)!.index >= OTHER_LINE[0] && ride.tunnel.hallAt(z)!.index <= OTHER_LINE[1])) {
      this.dispose();
      return;
    }
    this.ride = ride;
    ride.tunnel.walk(Array.from({ length: OTHER_LINE[1] - OTHER_LINE[0] + 1 }, (_, i) => OTHER_LINE[0] + i));
    if (ride.services.gfx.reducedMotion) this.z = STANDS;
    ride.scene.add(this.group);
    for (const { grip } of this.aboard) ride.hands.add(grip);
    this.pose(0);
  }

  update(ride: Ride, dt: number): void {
    if (!this.ride) return;
    const { hands, brakes, services: { audio, gfx } } = ride;
    /** Until the front of it is beside the driver. */
    const gap = ride.z - this.z;
    const isBehind = ride.z < this.tail - 6;
    this.group.visible = this.hand !== null || (ride.z < LINE_FROM + 40 && !isBehind);
    if (!this.group.visible) {
      brakes.delete("other train");
      if (isBehind) this.lookAhead(1);
      return;
    }
    const isStill = gfx.reducedMotion;
    const wasRolling = this.speed > 0;
    const goes = !isStill && !this.hand && (wasRolling || ride.z < LINE_FROM + 6) && this.z < LINE_FROM - 1;
    this.speed = isStill ? 0 : approach(this.speed, goes ? WALKING : 0, this.hand ? 5 : 1.6, dt);
    this.z += this.speed * dt;

    const isPassing = gap < PASSING.from && ride.z > this.tail - 1;
    if (this.hand) brakes.set("other train", 0);
    else if (isPassing && !ride.fast) brakes.set("other train", PASSING.share);
    else brakes.delete("other train");

    if (!this.hasTooted && gap < TOOTS_AT && gap > 0) {
      this.hasTooted = true;
      this.answer();
    }
    // Whoever blows their whistle gets one back, unless a job wants it.
    if (isPassing) ride.onWhistle ??= this.answer;
    else if (ride.onWhistle === this.answer) ride.onWhistle = null;

    const isLooking = isPassing && gap < GLANCE.ahead + 2 && ride.z > this.tail + GLANCE.ahead && ride.isNarrow && !isStill && !this.hand && !this.isAiming(ride);
    if (isLooking) ride.glanceAt ??= this.glance;
    else if (ride.glanceAt === this.glance) ride.glanceAt = null;
    this.glance.set(GLANCE.x, GLANCE.y, ride.z - GLANCE.ahead);

    this.nodding = Math.max(0, this.nodding - dt);
    this.pose(dt);
    this.lookAtEachOther(ride, gap);
    for (const [i, aboard] of this.aboard.entries()) {
      const ahead = ride.z - this.zOf(i);
      aboard.grip.enabled = !this.hand && ahead > 0.4 && ahead < 9;
      if (aboard.isPast || ahead > 0.8) continue;
      aboard.isPast = true;
      // A note for each wagon, so that the train plays something as it goes by.
      audio.tock(i, 0.45);
    }
    this.waitForTap(ride, dt);
    // Further than an arm: the wagon stops for it all the same.
    const wanted = this.aboard.find(({ grip }) => grip === hands.claimed);
    if (wanted) this.reachFor(wanted);

    if (!this.hand) return;
    this.hand.update(dt);
    if (!this.hand.isHome) return;
    this.hand.dispose();
    this.hand = null;
  }

  private readonly answer = (): void => {
    const audio = this.ride!.services.audio;
    audio.kettle();
    this.nodding = 1.4;
  };

  // ---- Taking something off ----

  private reachFor(aboard: Aboard): void {
    const { ride } = this;
    if (!ride || this.hand) return;
    const { input } = ride.services;
    if (!input.byTouch) return this.take(aboard);
    this.touch ??= { on: aboard, x: input.finger.x, y: input.finger.y, seconds: 0 };
  }
  /** A finger that isn't on a load is pointing the lamp, and the driver looks where it points. */
  private isAiming({ services: { input } }: Ride): boolean {
    return input.held.has("press") && !this.touch;
  }
  private waitForTap({ services: { input } }: Ride, dt: number): void {
    const { touch } = this;
    if (!touch) return;
    touch.seconds += dt;
    const { width, height } = input.size;
    const isDrag = touch.seconds > TAP.seconds || Math.hypot((input.finger.x - touch.x) * width, (input.finger.y - touch.y) * height) / 2 > TAP.pixels;
    if (input.held.has("press") && !isDrag) return;
    this.touch = null;
    if (!isDrag) this.take(touch.on);
  }
  private take(aboard: Aboard): void {
    const ride = this.ride!;
    const { load, mesh } = aboard;
    ride.fast = false;
    ride.services.audio.brake();
    const at = this.aboard.indexOf(aboard);
    this.hand = new LoadInHand({ load, mesh, services: ride.services, hands: ride.hands, scene: ride.scene, eyes: ride.camera, fov: () => ride.camera.fov, home: () => this.standOf(at) });
  }
  /** Escape puts back what is in the hand, and is then not for the brake. */
  putBack(): boolean {
    if (!this.hand) return false;
    this.hand.putBack();
    return true;
  }

  // ---- Where everything is ----

  private rock(z: number): number {
    return this.ride?.services.gfx.reducedMotion ? 0 : Math.sin((z / ROCKS.every) * Math.PI * 2) * ROCKS.by;
  }
  /** On its stand, turned to whoever comes. */
  private standOf(i: number): THREE.Matrix4 {
    const z = this.zOf(i);
    const ahead = (this.ride?.z ?? 0) - z;
    const looks = clamp(Math.atan2(LINE_X, Math.max(ahead, 0.01)), LOOKS_ROUND.least, LOOKS_ROUND.most);
    return new THREE.Matrix4().compose(new THREE.Vector3(LINE_X, TRACK_TOP + DECK, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, -looks, this.rock(z + i * 0.37))), new THREE.Vector3(1, 1, 1));
  }
  private pose(dt: number): void {
    const { engine, driver, wagons, aboard, z } = this;
    engine.position.set(LINE_X, TRACK_TOP, z);
    engine.rotation.z = this.rock(z) * 0.7;
    const nod = Math.sin(clamp(this.nodding, 0, 1.4) / 1.4 * Math.PI * 4);
    driver.position.set(LINE_X + DRIVER[0], TRACK_TOP + DRIVER[1], z + DRIVER[2]);
    driver.rotation.order = "YXZ";
    driver.rotation.x = approach(driver.rotation.x, this.nodding > 0 ? 0.16 * Math.max(0, nod) : 0, 12, dt);
    const matrix = new THREE.Matrix4();
    for (const i of aboard.keys()) {
      wagons.setMatrixAt(i, matrix.makeRotationZ(this.rock(this.zOf(i) + i * 0.37)).setPosition(LINE_X, TRACK_TOP, this.zOf(i)));
      const { mesh } = aboard[i]!;
      if (this.hand?.load === aboard[i]!.load) continue;
      this.standOf(i).decompose(mesh.position, mesh.quaternion, mesh.scale);
    }
    wagons.instanceMatrix.needsUpdate = true;
  }

  /** The player's own, once she is on her seat and nobody can pick her up. */
  private get duckAtWork(): THREE.Object3D | null {
    const grip = this.ride?.hands.find("duck");
    return grip && !grip.enabled ? grip.object : null;
  }
  /** Two birds, both at work. Neither looks away first. */
  private lookAtEachOther(ride: Ride, gap: number): void {
    const duck = this.duckAtWork;
    const looking = smoothstep(SEEN_FROM, SEEN_FROM - 3, gap) * smoothstep(STILL_LOOKING, STILL_LOOKING + 3, gap);
    const { driver } = this;
    const goose = driver.position.clone().setY(driver.position.y + GOOSE_EYES);
    const seen = duck?.getWorldPosition(new THREE.Vector3()) ?? ride.camera.position.clone();
    // Past the middle it goes on turning the same way.
    driver.rotation.y = -Math.atan2(goose.x - seen.x, seen.z - goose.z) * smoothstep(SEEN_FROM + 4, SEEN_FROM, gap);
    if (!duck?.parent) return;
    this.duckAtHome ??= duck.quaternion.clone();
    const to = duck.parent.worldToLocal(goose).sub(duck.position);
    duck.quaternion.copy(this.duckAtHome).slerp(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.atan2(to.x, to.z)), looking);
  }
  /** Back to work. */
  private lookAhead(share: number): void {
    const duck = this.duckAtWork;
    if (duck && this.duckAtHome) duck.quaternion.slerp(this.duckAtHome, share);
    this.duckAtHome = null;
    if (this.ride?.onWhistle === this.answer) this.ride.onWhistle = null;
    if (this.ride?.glanceAt === this.glance) this.ride.glanceAt = null;
  }

  dispose(): void {
    this.lookAhead(1);
    this.hand?.dispose();
    this.hand = null;
    for (const { grip } of this.aboard) this.ride?.hands.remove(grip);
    this.group.removeFromParent();
    scrap(this.group);
    this.wagons.dispose();
    this.ride = null;
  }
}
