import * as THREE from "three";
import { approach, clamp, lerp } from "../../engine/math.ts";
import type { Ride } from "../ride.ts";

/** Radians a second, to a side and up or down: a little less than what makes people sick (`no-lurch` in test/model/judges.ts). */
const TURNS = { yaw: THREE.MathUtils.degToRad(19.5), pitch: THREE.MathUtils.degToRad(5.4) } as const;
/** The eyes of the driver go this share of what is left of their way in a second (src/ride/driver-view.ts). */
const FOLLOWS = 1.6;
/** Seconds until it turns as fast as it may. */
const STARTS = 0.5;
/** Of the way to what they lean in to, in a second. */
const LEANS = 2.2;
/** Metres from one thing to look at to what is another one. */
const ANOTHER = 0.5;
/** Metres to the point that is held before the eyes. */
const AWAY = 10;

/** Leads the eyes of a driver who stands from one thing to the next, as slowly as a head turns. Whoever wants less motion is there at once. */
export class TurningView {
  private readonly goal = new THREE.Vector3();
  private isOn = false;
  private since = 0;
  /** What the driver is told to look at. A finger that turns the head away from it is left alone until there is another. */
  private point = new THREE.Vector3();
  /** Degrees from top to bottom that they see of what they lean in to. Null: they sit back. */
  leansTo: number | null = null;
  private leant = 0;
  private seen = 0;

  /** From now on they can lean in. The hand and the lamp aim through the same picture, so this comes right after the view of the driver, and before those. */
  takeOver({ view, camera, services: { gfx } }: Ride): void {
    const sitsBack = view.update.bind(view);
    view.update = (dt) => {
      sitsBack(dt);
      if (this.leansTo !== null) this.seen = this.leansTo;
      const goal = this.leansTo === null ? 0 : 1;
      this.leant = gfx.reducedMotion ? goal : approach(this.leant, goal, LEANS, dt);
      if (this.leant < 0.002) return;
      camera.fov = lerp(camera.fov, Math.min(camera.fov, this.seen), this.leant);
      camera.updateProjectionMatrix();
    };
  }

  /** From now on they look there, or wherever they like. */
  lookAt(ride: Ride, goal: THREE.Vector3 | null): void {
    this.isOn = goal !== null;
    this.since = 0;
    if (!goal) return void (ride.glanceAt = null);
    this.goal.copy(goal);
    this.point = goal.clone();
    if (ride.services.gfx.reducedMotion) return this.cut(ride);
    this.lead(ride, 0);
  }
  /** What they look at has moved, or is something else by now, and they stay with it. */
  follow(goal: THREE.Vector3): void {
    if (this.goal.distanceTo(goal) > ANOTHER) this.since = 0;
    this.goal.copy(goal);
  }
  /** While nobody sees anything. */
  cut(ride: Ride): void {
    ride.cutTo(this.point.copy(this.goal));
  }
  update(ride: Ride, dt: number): void {
    if (this.isOn && !ride.services.gfx.reducedMotion) this.lead(ride, dt);
  }
  /** The eyes are drawn to a point that is never further ahead of them than they may turn. */
  private lead(ride: Ride, dt: number): void {
    this.since += dt;
    const { camera, view: { look } } = ride;
    const to = this.goal.clone().sub(camera.position);
    const pace = clamp(this.since / STARTS, 0.05, 1) / FOLLOWS;
    const ahead = (from: number, goal: number, most: number) => from + clamp(goal - from, -most * pace, most * pace);
    const goesTo = Math.atan2(-to.x, -to.z);
    const yaw = ahead(look.yaw, look.yaw + Math.atan2(Math.sin(goesTo - look.yaw), Math.cos(goesTo - look.yaw)), TURNS.yaw);
    const pitch = ahead(look.pitch, Math.atan2(to.y, Math.hypot(to.x, to.z)), TURNS.pitch);
    this.point.set(-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)).multiplyScalar(AWAY).add(camera.position);
    ride.glanceAt = this.point;
  }
}
