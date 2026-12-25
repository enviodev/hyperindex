import * as THREE from "three";
import type { CardId } from "../collapse/cards.ts";
import type { PosedModel } from "../collapse/smash/giant.ts";
import { HURRIES, Smash } from "../collapse/smash/smash.ts";
import { type GiantPart, SMASHES, type SmashEntry, type SmashId } from "../collapse/smash/smashes.ts";
import type { Ride } from "./ride.ts";

/** Seen from the wagon, until the dust is there: the sunny room outside. */
const OUTSIDE = "#ffd99a";
/** Seconds in which the music stops. What comes is heard before it is seen. */
const HUSHED_IN = 0.8;
const isSmash = (card: CardId): card is SmashId => card in SMASHES;

/** Where a ride hands over to whoever breaks it. There is one for every card that has an entry in `smashes.ts`. */
export class BroughtDown {
  private readonly ride: Ride;
  private readonly entry: SmashEntry;
  private readonly smash: Smash;
  /** Asked before the fall, for the card is theirs as soon as it begins. */
  private hasSeenIt: boolean | null = null;
  private hasBegun = false;

  /** While the ride loads: everything is in the scene from then on. Null: the ending still falls the way its machine makes it fall. */
  static async load(ride: Ride, card: CardId): Promise<BroughtDown | null> {
    const entry = isSmash(card) ? SMASHES[card] : undefined;
    if (!entry) return null;
    const { scene, services: { audio, gfx }, tunnel, daylight } = ride;
    return new BroughtDown(ride, entry, await Smash.load(entry, { scene, audio, gfx, railway: { tunnel, daylight } }));
  }
  private constructor(ride: Ride, entry: SmashEntry, smash: Smash) {
    [this.ride, this.entry, this.smash] = [ride, entry, smash];
  }

  /** Before `onFalling`, which gives them the card. */
  remember(card: CardId): void {
    this.hasSeenIt = this.ride.services.save.data.cards.includes(card);
  }
  /** How fast the machine's seconds go. */
  paceAt(since: number): number {
    return this.hasSeenIt && since < this.entry.beginsAgain ? HURRIES : 1;
  }
  /** The second that is to be seen, for whatever the machine itself still shows. It is another one for whoever wants no motion. */
  readonly momentAt = (since: number): number => this.smash.momentAt(since);
  /** Every frame from the second go on, after the machine's own. */
  update(since: number): void {
    const { ride, entry, smash } = this;
    if (since >= entry.begins && !this.hasBegun) {
      this.hasBegun = true;
      ride.scene.background = new THREE.Color(OUTSIDE);
      ride.services.audio.gateMusic(0, HUSHED_IN);
    }
    smash.update(since, ride.z);
  }
  /** What came, for whoever wants to ride on it. */
  partOf(id: GiantPart): PosedModel<string> {
    return this.smash.partOf(id);
  }
  /** Null: whatever the ending itself looks at. */
  get lookAt(): THREE.Vector3 | null {
    return this.smash.lookAt;
  }
  get isOver(): boolean {
    return this.smash.isOver;
  }
  dispose(): void {
    this.smash.dispose();
  }
}
