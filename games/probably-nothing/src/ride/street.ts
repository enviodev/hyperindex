import * as THREE from "three";
import { clamp } from "../engine/math.ts";
import type { Grip } from "../play/hands.ts";
import { HALL_LENGTH } from "../world/hall-light.ts";
import { scrap } from "../world/workshop.ts";
import { holdingIn } from "../toys/holding.ts";
import type { Ride } from "./ride.ts";
import type { SetPiece } from "./set-piece.ts";
import { SECONDS, trickAt, WareInHand } from "./street-hand.ts";
import { makeShopTrim, makeShopFront, makeWare, SHOP, WARE_SIZE } from "./street-models.ts";
import { openShops, type Ware } from "./street-shops.ts";

/** The halls that it has to itself, first and last. Nothing is asked there. */
export const STREET = [6, 10] as const;
/** Two shops between one arch and the next, so that none stands under an arch. Metres into the hall. */
const PLACES = [3.6, 9.4] as const;
/** On the right, turned to whoever comes. */
const STANDS = { x: 2.12, turn: -0.95 };
const AWNINGS = ["#d9483b", "#4a86c5", "#7a5ac0", "#2f9a86", "#efa52f", "#46538f", "#6fa83a"];
/** Metres before the first shop from which one goes slower, and how much. In the fast gear nobody is asked to. */
const STROLLS = { from: 9, share: 0.4 };
/** Metres ahead at which what is in the window begins to do what it does, and seconds until it does it again. */
const SHOWS = { from: 8, every: 3.3 };
/** Held upright, a picture is too narrow for the shops, so the driver looks round at them. Metres to the side, up, and ahead. */
const GLANCE = { x: 1.5, y: 1.3, ahead: 4 };
const TAP = { seconds: 0.35, pixels: 14 };

interface Window {
  ware: Ware;
  mesh: THREE.Mesh;
  grip: Grip;
  z: number;
  /** Seconds since somebody came near. */
  shownFor: number | null;
}
const placeOf = (i: number): number => {
  const at = i + 1;
  return -(STREET[0] + Math.floor(at / 2)) * HALL_LENGTH - PLACES[(at % 2) as 0 | 1];
};
const frontOf = (z: number): THREE.Matrix4 => new THREE.Matrix4().makeRotationY(STANDS.turn).setPosition(STANDS.x, 0, z);

/** Seven small shops of today, all of them open. Whoever wants to know what one sells takes it out of the window. */
export class Street implements SetPiece {
  private readonly group = new THREE.Group();
  private readonly fronts: THREE.InstancedMesh;
  private readonly windows: Window[];
  private hand: WareInHand | null = null;
  private readonly glance = new THREE.Vector3();
  /** A finger on a ware, which may still turn out to be aiming the lamp. */
  private touch: { on: Window; x: number; y: number; seconds: number } | null = null;
  private ride: Ride | null = null;

  /** Null if there aren't enough shops for a street. */
  static async load(wares = openShops()): Promise<Street | null> {
    if (wares.length === 0) return null;
    const [front, trim, meshes] = await Promise.all([makeShopFront(), makeShopTrim(wares.map(({ card }, i) => ({ name: card.title.toUpperCase(), z: placeOf(i), ...STANDS }))), Promise.all(wares.map(({ id }) => makeWare(id)))]);
    return new Street(front, trim, wares.map((ware, i) => ({ ware, mesh: meshes[i]! })));
  }
  private constructor(front: THREE.Mesh, trim: THREE.Mesh, wares: { ware: Ware; mesh: THREE.Mesh }[]) {
    this.fronts = new THREE.InstancedMesh(front.geometry, front.material, wares.length);
    this.fronts.castShadow = this.fronts.receiveShadow = true;
    this.windows = wares.map(({ ware, mesh }, i) => {
      const z = placeOf(i);
      this.fronts.setColorAt(i, new THREE.Color(AWNINGS[i % AWNINGS.length]));
      this.fronts.setMatrixAt(i, frontOf(z));
      const window: Window = { ware, mesh, z, shownFor: null, grip: { id: `shop-${ware.id}`, verb: "press", on: this.group, object: mesh, radius: WARE_SIZE * SHOP.larger * 0.4, isWhole: true, enabled: false, onPress: () => this.reachFor(window) } };
      return window;
    });
    this.group.add(this.fronts, trim, ...wares.map(({ mesh }) => mesh));
    // It is where the bend puts it, and three looks for it on a straight line.
    this.group.traverse((node) => (node.frustumCulled = false));
  }

  get claims(): typeof STREET | null {
    return this.ride && STREET;
  }

  start(ride: Ride): void {
    // The newest boxes are different every time, and one of them may have the riddle's answer in it.
    if (ride.tunnel.halls.length <= STREET[1] || ride.spots.some(({ position: { z } }) => ride.tunnel.hallAt(z)!.index >= STREET[0] && ride.tunnel.hallAt(z)!.index <= STREET[1])) {
      this.dispose();
      return;
    }
    this.ride = ride;
    ride.tunnel.walk(Array.from({ length: STREET[1] - STREET[0] + 1 }, (_, i) => STREET[0] + i));
    ride.scene.add(this.group);
    for (const { grip } of this.windows) ride.hands.add(grip);
    this.arrange();
  }

  update(ride: Ride, dt: number): void {
    if (!this.ride) return;
    const { hands, brakes, services: { gfx } } = ride;
    const [first, last] = [this.windows[0]!.z, this.windows.at(-1)!.z];
    this.group.visible = this.hand !== null || (ride.z < first + 45 && ride.z > last - 5);
    const isInTheStreet = ride.z < first + STROLLS.from && ride.z > last - 1;
    if (this.hand) brakes.set("street", 0);
    else if (isInTheStreet && !ride.fast) brakes.set("street", STROLLS.share);
    else brakes.delete("street");
    const isLooking = isInTheStreet && ride.isNarrow && !gfx.reducedMotion && !this.hand && !this.isAiming(ride);
    if (isLooking) ride.glanceAt ??= this.glance;
    else if (ride.glanceAt === this.glance) ride.glanceAt = null;
    this.glance.set(GLANCE.x, GLANCE.y, ride.z - GLANCE.ahead);
    if (!this.group.visible) return;

    for (const window of this.windows) {
      const ahead = ride.z - window.z;
      window.grip.enabled = !this.hand && ahead > 0.4 && ahead < 9;
      const isNear = ahead < SHOWS.from && ahead > -1 && !gfx.reducedMotion;
      window.shownFor = isNear ? (window.shownFor ?? 0) + dt : null;
    }
    this.arrange();
    this.waitForTap(ride, dt);
    // Further than an arm: the wagon stops for it all the same.
    const wanted = this.windows.find(({ grip }) => grip === hands.claimed);
    if (wanted) this.reachFor(wanted);

    if (!this.hand) return;
    this.hand.update(dt);
    if (!this.hand.isHome) return;
    this.hand.dispose();
    this.hand = null;
    ride.services.input.releaseAll();
  }

  // ---- Taking something out ----

  private reachFor(window: Window): void {
    const { ride } = this;
    if (!ride || this.hand) return;
    const { input } = ride.services;
    if (!input.byTouch) return this.take(window);
    this.touch ??= { on: window, x: input.finger.x, y: input.finger.y, seconds: 0 };
  }
  /** A finger that isn't on a ware is pointing the lamp, and the driver looks where it points. */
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
  private take(window: Window): void {
    const ride = this.ride!;
    const { ware, mesh } = window;
    ride.fast = false;
    ride.services.audio.brake();
    ride.hands.letGo();
    ride.hands.lookAway();
    this.hand = new WareInHand({ ware, mesh, holding: holdingIn(ride.services, { scene: ride.scene, eyes: ride.camera, wordsFrom: "above" }), home: () => this.standOf(window) });
  }
  get isHolding(): boolean {
    return this.hand !== null;
  }
  /** Escape puts back what is in the hand, and is then not for the brake. */
  putBack(): boolean {
    if (!this.hand) return false;
    this.hand.putBack();
    return true;
  }

  private arrange(): void {
    for (const window of this.windows) if (this.hand?.ware !== window.ware) this.standOf(window).decompose(window.mesh.position, window.mesh.quaternion, window.mesh.scale);
  }
  /** In its window, doing what it does. */
  private standOf({ ware: { id }, z, shownFor }: Window): THREE.Matrix4 {
    const part = shownFor === null ? 1 : (shownFor % SHOWS.every) / SECONDS.trick;
    const { up, turn, tilt, lean, wide, tall } = trickAt(id, part < 1 ? clamp(part, 0, 1) : null);
    const { sill, back, larger } = SHOP;
    return frontOf(z).multiply(new THREE.Matrix4().compose(new THREE.Vector3(0, sill + up * WARE_SIZE * larger, back), new THREE.Quaternion().setFromEuler(new THREE.Euler(tilt * 0.4, turn, lean)), new THREE.Vector3(wide, tall, wide).multiplyScalar(larger)));
  }

  dispose(): void {
    if (this.ride?.glanceAt === this.glance) this.ride.glanceAt = null;
    this.ride?.brakes.delete("street");
    this.hand?.dispose();
    this.hand = null;
    for (const { grip } of this.windows) this.ride?.hands.remove(grip);
    this.group.removeFromParent();
    scrap(this.group);
    this.fronts.dispose();
    this.ride = null;
  }
}
