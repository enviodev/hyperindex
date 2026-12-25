import * as THREE from "three";
import { having, PUSHING_TIP, reaching } from "../collapse/smash/held.ts";
import { movedBy } from "../collapse/smash/pace.ts";
import type { PosedModel } from "../collapse/smash/posed-model.ts";
import type { Move, Place } from "../collapse/smash/smashes.ts";
import { type HandPose, THE_GIANT } from "../collapse/smash/the-giant.ts";
import type { GameAudio } from "../engine/audio.ts";
import type { Gfx } from "../engine/gfx.ts";

/** From above, from the side of its thumb: the rest of it is behind the wall. */
const HELD = reaching([0.4, 0.9, 0], [-0.9, 0.4, 0]);
/** Where the fingertip gives him a push, from the biscuit tin up. */
const PUSHED_AT: readonly [number, number, number] = [0.2, 0.3, 0.02];
/** Seconds since the room is there. All of it is worked out from the time. */
export const PUT_STRAIGHT = { comes: 0.8, touches: 1.6, pushes: 1.95, leaves: 2.4, over: 3.2 } as const;

/** In the scene, z is the other way round. */
const pushed = (aside: number, up = 0): Place => having(PUSHING_TIP, { x: PUSHED_AT[0] + aside, y: PUSHED_AT[1] + up, z: -PUSHED_AT[2] }, HELD);
/** Whoever put the room up again has put him down like this. */
const CROOKED = { x: 0.03, y: 0, z: 0, turn: 0.42, lean: -0.2 };
const { comes, touches, pushes, leaves, over } = PUT_STRAIGHT;
/** From the middle of the tin's lid. */
const RADIO: readonly Move<"rightHandInRoom">[] = [
  { at: 0, to: CROOKED, ease: "drift" },
  { at: pushes, to: CROOKED, ease: "drift" },
  { at: pushes + 0.14, to: { x: 0, y: 0, z: 0 }, ease: "quick" },
];
const HAND: readonly Move<"rightHandInRoom">[] = [
  { at: 0, to: pushed(0.5, 2.2), ease: "drift", pose: "pushes" },
  { at: comes, to: pushed(0.5, 2.2), ease: "drift" },
  { at: touches, to: pushed(0.12, 0.02), ease: "drift" },
  { at: pushes, to: pushed(0.03), ease: "drift" },
  { at: pushes + 0.14, to: pushed(-0.03), ease: "quick" },
  // Better.
  { at: leaves, to: pushed(0.05, 0.1), ease: "drift" },
  { at: over, to: pushed(0.5, 2.6), ease: "heavy" },
];
/** For whoever wants no motion: the fingertip is about to push him. Then it isn't there any more. */
const STILL = { moment: touches, stands: 2.2, fade: 0.4 };

interface Parts {
  scene: THREE.Scene;
  gm9: THREE.Object3D;
  audio: GameAudio;
  gfx: Pick<Gfx, "fadeTo" | "reducedMotion">;
}

/** The room stands again after the tin, but the radio has been put down askew. A fingertip comes for it. Nobody says a word about it. */
export class PutStraight {
  private readonly parts: Parts;
  private readonly hand: PosedModel<HandPose>;
  /** Where he belongs. */
  private readonly rest: { position: THREE.Vector3; turn: number };
  private since = -1;
  private readonly over: Promise<void>;
  private onOver!: () => void;

  static async load(parts: Parts): Promise<PutStraight> {
    return new PutStraight(parts, await THE_GIANT.rightHandInRoom());
  }
  private constructor(parts: Parts, hand: PosedModel<HandPose>) {
    [this.parts, this.hand] = [parts, hand];
    this.rest = { position: parts.gm9.position.clone(), turn: parts.gm9.rotation.y };
    this.over = new Promise((done) => (this.onOver = done));
    parts.scene.add(hand.object);
  }
  get isOver(): boolean {
    return this.since >= over;
  }
  whenOver(): Promise<void> {
    return this.over;
  }
  /** Every frame, after everybody else who moves him. */
  update(dt: number): void {
    if (this.isOver) return;
    const { hand, rest, parts: { gm9, audio, gfx } } = this;
    const before = this.since;
    // The first picture is already it, behind the cloth.
    this.since = before < 0 ? 0 : before + dt;
    const isAt = (when: number) => before < when && this.since >= when;
    if (isAt(0.3)) audio.giantCreak(1.5, 0.4);
    if (isAt(touches)) audio.tock(0, 1);
    const { stands, fade } = STILL;
    const isStill = gfx.reducedMotion;
    if (!isStill && isAt(pushes)) audio.squeak(1.3, 0.5);
    if (isStill && isAt(stands - fade)) void gfx.fadeTo(0, fade);
    if (isStill && isAt(stands)) void gfx.fadeTo(1, fade);
    const moment = isStill ? (this.since < stands ? STILL.moment : over) : this.since;
    const radio = movedBy(RADIO, moment, "flat")!.place;
    gm9.position.set(rest.position.x + radio.x, rest.position.y + radio.y, rest.position.z - radio.z);
    gm9.rotation.set(0, rest.turn + radio.turn, radio.lean);
    const { place, from, to, share } = movedBy(HAND, moment, "flat")!;
    hand.object.position.set(rest.position.x + place.x, rest.position.y + place.y, rest.position.z - place.z);
    hand.object.rotation.set(place.tilt, place.turn, place.lean, "YZX");
    hand.blend(from, to, share);
    hand.object.visible = moment < over;
    if (this.isOver) this.onOver();
  }
  dispose(): void {
    this.hand.dispose();
  }
}
