import * as THREE from "three";
import { grownUpHand, type PosedModel } from "../../collapse/smash/giant.ts";
import { clamp, smoothstep } from "../../engine/math.ts";
import type { Grip } from "../../play/hands.ts";
import { MORNING } from "../../story/script.ts";
import type { Ride } from "../ride.ts";

const wait = (seconds: number) => new Promise<void>((done) => setTimeout(done, seconds * 1000));
/** As big as that of somebody who has a child of that size. */
const SIZE = 0.36;
/** The wrist, in the metres of the den: from above, and to within reach of the wagon. */
const HAND = { above: new THREE.Vector3(2.3, 4.6, -18.6), here: new THREE.Vector3(1, 1.32, -16.75), palmUp: Math.PI, slants: 0.42, comesFor: 1.3 } as const;
/** Where something lies in it, from the wrist. */
const IN_PALM = new THREE.Vector3(0, -0.78, 1.25);
const GIVES_FOR = 0.9;
/** Seconds that a hand is held out for. */
const PATIENCE = 8;
/** What the light goes to, once somebody taller has it, in the metres of the den, and how many seconds after it was given. */
const SHOWS = [[0, 3.1, 1.9, -20.2], [2.6, 1.55, 1.5, -22.4], [5.2, 1.2, 2.2, -22.8], [8.5, 0.2, 5.4, -20.5]] as const;
/** The light of a telephone. */
const COLD = "#b9dcff";

/** The light goes to somebody who is as tall as whoever they came to look for. Or it doesn't, and they have one on their phone. */
export class TorchGoesOver {
  readonly group = new THREE.Group();
  private readonly hand: PosedModel<"flat" | "open" | "pinches" | "points" | "thumbUp">;
  private readonly palm = new THREE.Group();
  private readonly phone: THREE.Mesh<THREE.BoxGeometry, THREE.MeshBasicMaterial>;
  private readonly aim = new THREE.Vector3();
  private readonly from = new THREE.Vector3();
  private readonly to = new THREE.Vector3();
  private readonly isStill: boolean;
  private grip: Extract<Grip, { verb: "press" }> | null = null;
  private here = 0;
  private isWanted = false;
  /** Seconds since the torch was let go of. */
  private given = -1;
  private hasPhone = false;
  private left: (() => void) | null = null;

  static async load(isStill: boolean): Promise<TorchGoesOver> {
    return new TorchGoesOver(await grownUpHand(), isStill);
  }
  private constructor(hand: TorchGoesOver["hand"], isStill: boolean) {
    [this.hand, this.isStill] = [hand, isStill];
    hand.object.scale.setScalar(SIZE);
    hand.object.rotation.set(HAND.slants, 0, HAND.palmUp, "XYZ");
    this.palm.position.copy(IN_PALM);
    this.phone = new THREE.Mesh(new THREE.BoxGeometry(0.85, 0.07, 1.6), new THREE.MeshBasicMaterial({ color: new THREE.Color(COLD).multiplyScalar(1.5) }));
    this.phone.visible = false;
    this.phone.position.copy(IN_PALM);
    hand.object.add(this.palm, this.phone);
    this.group.add(hand.object);
    this.group.visible = false;
  }
  addTo(ride: Ride, mouth: number): void {
    this.group.position.z = mouth;
    ride.scene.add(this.group);
    const { wagon } = ride.cart;
    this.grip = { id: "torch", on: wagon.body, object: wagon.lamp, radius: 0.2, enabled: false, verb: "press", onPress: () => this.give() };
    ride.hands.add(this.grip);
  }
  private give(): void {
    if (this.given >= 0) return;
    this.given = 0;
    this.left?.();
  }

  async play(ride: Ride): Promise<void> {
    const { audio, talk } = ride.services;
    const { hands } = ride;
    let isOver = false;
    const enough = new Promise<void>((done) => (ride.onLever = () => {
      isOver = true;
      talk.hush();
      done();
    }));
    const unless = (begin: () => Promise<unknown>) => (isOver ? Promise.resolve() : Promise.race([begin(), enough]));
    for (let buzz = 0; buzz < 2; buzz++) {
      audio.beep(0.5, 0.55);
      await unless(() => wait(0.42));
    }
    this.group.visible = this.isWanted = true;
    audio.creak(0.8);
    ride.glanceAt = this.group.localToWorld(new THREE.Vector3(0.65, 1.35, -16.6));
    await unless(() => wait(HAND.comesFor));
    await unless(() => talk.say(MORNING.torch.came));
    if (!isOver) {
      this.grip!.enabled = true;
      hands.breathing = [this.grip!];
      await unless(() => Promise.race([new Promise<void>((done) => (this.left = done)), wait(PATIENCE)]));
      this.grip!.enabled = false;
      hands.breathing = [];
    }
    if (!isOver && this.given < 0) {
      await unless(() => talk.say(MORNING.torch.keep));
      this.hasPhone = !isOver;
      audio.beep(0.3, 1.2);
      await unless(() => wait(1));
    } else if (!isOver) {
      audio.pop(1.2);
      await unless(() => wait(GIVES_FOR + 1.4));
      ride.glanceAt = this.group.localToWorld(new THREE.Vector3(1.3, 1.5, -20.5));
      await unless(() => wait(0.7));
      await unless(() => talk.say(MORNING.torch.duck));
    }
    await unless(() => talk.say(MORNING.torch.last));
    await unless(() => wait(1.4));
    [ride.onLever, ride.glanceAt] = [null, null];
  }

  update({ cart }: Ride, dt: number): void {
    if (!this.isWanted) return;
    this.here = Math.min(1, this.here + dt / HAND.comesFor);
    if (this.given >= 0) this.given += dt;
    const { hand, phone } = this;
    const comes = this.isStill ? 1 : 1 - (1 - this.here) ** 3;
    hand.object.position.lerpVectors(HAND.above, HAND.here, comes);
    phone.visible = this.hasPhone;
    const isTaken = this.given >= 0;
    hand.blend("open", "flat", this.hasPhone ? 1 : isTaken ? smoothstep(GIVES_FOR, GIVES_FOR + 0.5, this.given) : 0);
    if (!isTaken) return;
    hand.object.updateWorldMatrix(true, true);
    cart.handTo(this.palm, this.isStill ? 1 : smoothstep(0, GIVES_FOR, this.given));
    const seconds = this.given - GIVES_FOR;
    const next = SHOWS.findIndex(([at]) => at > seconds);
    const i = next < 0 ? SHOWS.length - 1 : Math.max(1, next);
    const [from, to] = [SHOWS[i - 1]!, SHOWS[i]!];
    this.aim.lerpVectors(this.from.set(from[1], from[2], from[3]), this.to.set(to[1], to[2], to[3]), smoothstep(0, 1, clamp((seconds - from[0]) / (to[0] - from[0]), 0, 1)));
    this.aim.z += this.group.position.z;
    cart.aimsAt = this.aim;
  }
  dispose(): void {
    this.hand.dispose();
    this.phone.geometry.dispose();
    this.phone.material.dispose();
    this.group.removeFromParent();
  }
}
