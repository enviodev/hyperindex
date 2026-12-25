import * as THREE from "three";
import { GIANT, type PosedModel } from "../collapse/smash/giant.ts";
import { movedBy } from "../collapse/smash/pace.ts";
import type { HandPose, Move, Place } from "../collapse/smash/smashes.ts";
import type { GameAudio } from "../engine/audio.ts";
import type { Gfx } from "../engine/gfx.ts";

/** Through the gap in the slats, right over the tin: a hand of somebody who lies on the bed. */
const SIZE = 0.38;
const HELD = { tilt: 1.25, turn: 0.12, lean: 0 } as const;
/** Between the tips of thumb and forefinger, and the tip of the forefinger when it points. See `hand` in `giant.ts`. */
const PINCH = new THREE.Vector3(0.78, -1.05, 1.58);
const TIP = new THREE.Vector3(0.8, 0, 2.56);
/** Where the fingers take him, and where one of them gives him a push, from the biscuit tin up. */
const TAKEN_BY: readonly [number, number, number] = [0.02, 0.37, 0];
const PUSHED_AT: readonly [number, number, number] = [0.15, 0.3, 0.06];
/** Seconds since the room is there. All of it is worked out from the time. */
export const PUT_STRAIGHT = { waits: 0.95, lands: 1.45, letsGo: 1.75, pushes: 2.5, leaves: 3, over: 3.7 } as const;

const wristFor = (fingers: THREE.Vector3, [x, y, z]: readonly [number, number, number]): Place => {
  const away = fingers.clone().multiplyScalar(SIZE).applyEuler(new THREE.Euler(HELD.tilt, HELD.turn, HELD.lean, "YZX"));
  return { x: x - away.x, y: y - away.y, z: z - away.z, ...HELD };
};
const taken = (up: number) => wristFor(PINCH, [TAKEN_BY[0], TAKEN_BY[1] + up, TAKEN_BY[2]]);
const pushed = (aside: number, up = 0) => wristFor(TIP, [PUSHED_AT[0] + aside, PUSHED_AT[1] + up, PUSHED_AT[2]]);
const CROOKED = { x: 0.03, z: 0, turn: 0.42, lean: -0.1 };
const { waits, lands, letsGo, pushes, leaves, over } = PUT_STRAIGHT;
/** Both from the middle of the tin's lid. */
export const RADIO: readonly Move<"hand">[] = [
  { at: 0, to: { ...CROOKED, y: 0.36 }, ease: "drift" },
  { at: waits, to: { ...CROOKED, y: 0.36 }, ease: "drift" },
  { at: lands, to: { ...CROOKED, y: 0 }, ease: "heavy" },
  { at: pushes, to: { ...CROOKED, y: 0 }, ease: "drift" },
  { at: pushes + 0.14, to: { x: 0, y: 0, z: 0 }, ease: "quick" },
];
export const HAND: readonly Move<"hand">[] = [
  { at: 0, to: taken(0.36), ease: "drift", pose: "pinches" },
  { at: waits, to: taken(0.36), ease: "drift" },
  { at: lands, to: taken(0), ease: "heavy" },
  { at: letsGo, to: taken(0.12), ease: "drift", pose: "open" },
  { at: pushes - 0.25, to: pushed(0.16, 0.05), ease: "drift", pose: "points" },
  { at: pushes, to: pushed(0.03), ease: "drift" },
  { at: pushes + 0.14, to: pushed(-0.03), ease: "quick" },
  { at: leaves, to: pushed(0.05, 0.05), ease: "drift" },
  { at: over, to: pushed(0.05, 2.6), ease: "heavy" },
];
/** For whoever wants no motion: the hand has just let go. Then it isn't there any more. */
const STILL = { moment: letsGo, stands: 2.2, fade: 0.4 };

interface Parts {
  scene: THREE.Scene;
  gm9: THREE.Object3D;
  audio: GameAudio;
  gfx: Pick<Gfx, "fadeTo" | "reducedMotion">;
}

/** The room stands again after the tin, and whoever put it up isn't happy with the radio yet. Nobody says a word about it. */
export class PutStraight {
  private readonly parts: Parts;
  private readonly hand: PosedModel<HandPose>;
  /** Where he belongs. */
  private readonly rest: { position: THREE.Vector3; turn: number };
  private since = -1;
  private readonly over: Promise<void>;
  private onOver!: () => void;

  static async load(parts: Parts): Promise<PutStraight> {
    return new PutStraight(parts, await GIANT.hand());
  }
  private constructor(parts: Parts, hand: PosedModel<HandPose>) {
    [this.parts, this.hand] = [parts, hand];
    this.rest = { position: parts.gm9.position.clone(), turn: parts.gm9.rotation.y };
    this.over = new Promise((done) => (this.onOver = done));
    hand.object.scale.setScalar(SIZE);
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
    if (isAt(0.3)) audio.humThroughWall(0.8);
    if (isAt(lands)) audio.tock(0, 1);
    const { stands, fade } = STILL;
    const isStill = gfx.reducedMotion;
    if (!isStill && isAt(pushes)) audio.squeak(1.3, 0.5);
    if (!isStill && isAt(leaves)) audio.creak(0.5);
    if (isStill && isAt(stands - fade)) void gfx.fadeTo(0, fade);
    if (isStill && isAt(stands)) void gfx.fadeTo(1, fade);
    const moment = isStill ? (this.since < stands ? STILL.moment : over) : this.since;
    const radio = movedBy(RADIO, moment, "flat")!.place;
    gm9.position.set(rest.position.x + radio.x, rest.position.y + radio.y, rest.position.z + radio.z);
    gm9.rotation.set(0, rest.turn + radio.turn, radio.lean);
    const { place, from, to, share } = movedBy(HAND, moment, "flat")!;
    hand.object.position.set(rest.position.x + place.x, rest.position.y + place.y, rest.position.z + place.z);
    hand.object.rotation.set(place.tilt, place.turn, place.lean, "YZX");
    hand.blend(from, to, share);
    hand.object.visible = moment < over;
    if (this.isOver) this.onOver();
  }
  dispose(): void {
    this.hand.dispose();
  }
}
