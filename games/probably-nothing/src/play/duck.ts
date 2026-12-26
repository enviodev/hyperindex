import * as THREE from "three";
import type { GameAudio } from "../engine/audio.ts";
import type { Line } from "../story/script.ts";
import { DUCK_LANDS } from "../story/job-lines.ts";
import { place } from "../world/assets.ts";
import type { Wagon } from "../world/wagon.ts";
import type { Grip, Hands, Socket } from "./hands.ts";

const FALL = { seconds: 0.7, from: 1.7 };
/** Nobody has to pick her up: this long after she was asked for, she hops onto her seat by herself. */
const HOPS_AFTER = 15;
const HEIGHT = 0.16;
/** She looks round at whoever drives. */
const FACING = 0.35;

interface Parts {
  wagon: Wagon;
  hands: Hands;
  sounds: Pick<GameAudio, "squeak" | "impact">;
  say(line: Line): Promise<void>;
}

/** The duck. She rides on the television, and does what nobody else gets round to. */
export class Duck {
  readonly object: THREE.Object3D;
  /** Told when she is on her seat, and only then. */
  onSeated: (() => void) | null = null;
  private readonly parts: Parts;
  private readonly seat: Socket;
  /** The place that the wagon has for her, and where that was at the last look. */
  private readonly landing: THREE.Vector3;
  private readonly landedAt = new THREE.Vector3();
  private readonly satAt = new THREE.Vector3();
  private readonly grip: Grip;
  private state: "away" | "landing" | "waiting" | "seated" = "away";
  private since = 0;
  /** Since she was asked for aloud. */
  private waited: number | null = null;

  static async load(parts: Parts): Promise<Duck> {
    const model = await place("rubber_duck_toy", { height: HEIGHT });
    return new Duck(parts, new THREE.Group().add(model));
  }
  private constructor(parts: Parts, object: THREE.Object3D) {
    this.parts = parts;
    this.object = object;
    object.visible = false;
    const { body, anchors } = parts.wagon;
    this.landing = anchors.landing.position;
    body.add(object);
    this.seat = { id: "perch", on: body, at: anchors.perch.position, turn: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), FACING), accepts: ({ id }) => id === "duck" };
    this.grip = {
      id: "duck", on: body, object, radius: 0.1, enabled: false, owner: "wagon", verb: "carry", mass: 0.1, sockets: [this.seat],
      onDrop: (socket) => {
        if (socket) this.sit();
      },
    };
    parts.hands.add(this.grip);
  }

  /** On her seat, as if she had always been there. Called again, nothing happens. */
  sit(): void {
    if (this.state === "seated") return;
    const { hands, sounds, wagon } = this.parts;
    const { object, seat } = this;
    if (this.state !== "away") sounds.squeak();
    this.state = "seated";
    object.visible = true;
    this.grip.enabled = false;
    object.position.copy(seat.at);
    this.satAt.copy(seat.at);
    object.quaternion.copy(seat.turn!);
    wagon.seatGlow = 0;
    if (hands.breathing[0] === this.grip) hands.breathing = [];
    this.onSeated?.();
  }
  /** There is something else to do, so she sits down by herself, unless she is in somebody's hand. */
  settle(): void {
    if (this.parts.hands.held !== this.grip) this.sit();
  }
  /** Out of the air, onto the edge of the wagon. */
  land(): void {
    if (this.state !== "away") return;
    this.state = "landing";
    this.since = 0;
    this.object.visible = true;
  }

  update(dt: number): void {
    if (this.state === "seated") {
      // The television has made room, and she is on it.
      this.object.position.add(this.seat.at).sub(this.satAt);
      this.satAt.copy(this.seat.at);
    }
    if (this.state === "away" || this.state === "seated") return;
    const { hands, sounds, wagon } = this.parts;
    const { object, grip } = this;
    this.since += dt;
    if (this.state === "landing") {
      const left = Math.max(0, 1 - this.since / FALL.seconds);
      object.position.copy(this.landing).y += FALL.from * (1 - (1 - left) ** 2);
      object.rotation.set(0, FACING + left * 5, left * 0.9);
      if (left > 0) return;
      this.landedAt.copy(this.landing);
      this.state = "waiting";
      this.since = 0;
      grip.enabled = true;
      wagon.seatGlow = 1;
      sounds.impact(0.1, 3, "felt", -0.2);
      sounds.squeak();
      void this.parts.say(DUCK_LANDS).then(() => (this.waited = 0));
      return;
    }
    hands.breathing = [grip];
    if (hands.held === grip) return void (this.waited &&= 0);
    // She rocks as if that wasn't the end of it. On a phone that is turned round she comes along to the other place.
    if (!hands.isHelping && object.parent === wagon.body && object.position.distanceTo(this.landedAt) < 0.01) {
      object.position.copy(this.landedAt.copy(this.landing));
      object.rotation.set(Math.sin(this.since * 5.3) * 0.05, FACING, Math.sin(this.since * 4.1) * (0.1 + 0.25 * Math.exp(-this.since * 1.4)));
    }
    if (this.waited === null || (this.waited += dt) < HOPS_AFTER || hands.isHelping) return;
    hands.help({ do: "carry", grip, to: this.seat });
  }
}
