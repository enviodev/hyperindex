/** Shares of the way down: it sounds on passing the first, and not again before it was above the second. A hand that trembles there blows once. */
const SOUNDS_AT = 0.55;
const ARMED_ABOVE = 0.3;
/** Seconds between two toots that anybody could tell apart. */
const APART = 0.14;
/** Seconds that it takes to go all the way by itself: for whoever taps it, and for a key. */
export const BY_ITSELF = 0.08;

/** The cord of the whistle, and all that can pull it: a hand and a key. It counts pulls, whichever way they come. */
export class WhistleCord {
  /** It is pulled, once for each time that it goes down past where the whistle sounds. */
  onPull: (() => void) | null = null;
  /** It was pulled again sooner than the whistle can blow. */
  onTooSoon: (() => void) | null = null;
  /** Whoever pulled it all the way is still holding on: it stays down with them. */
  private isKept = false;
  private hand = 0;
  private key = 0;
  private isArmed = true;
  private sincePull = Infinity;
  private isFingerDown = false;
  private isInHand = false;

  /** How far down it is, from 0 to 1. */
  get depth(): number {
    return Math.max(this.hand, this.key);
  }
  /** How much further than it has to be for a sound, from 0 to 1. */
  get beyond(): number {
    return Math.max(0, (this.depth - SOUNDS_AT) / (1 - SOUNDS_AT));
  }
  /** It has been pulled, and somebody holds on to it. After a tap it is only on its way back. */
  get isHeld(): boolean {
    return !this.isArmed && this.isInHand;
  }
  /** Where the hand's part of it goes by itself. */
  get rests(): number {
    return this.isKept ? 1 : 0;
  }
  pulledTo(depth: number): void {
    this.hand = depth;
    this.passes(false);
  }
  pulledAllTheWay(): void {
    this.isKept = this.isFingerDown;
  }
  /** `isSilent`: the key moves it, and nothing comes of that. */
  update(dt: number, { isFingerDown, isKeyDown, isSilent }: { isFingerDown: boolean; isKeyDown: boolean; isSilent: boolean }): void {
    this.sincePull += dt;
    this.isFingerDown = isFingerDown;
    this.isInHand = isFingerDown || isKeyDown;
    this.isKept &&= isFingerDown;
    const goes = dt / BY_ITSELF;
    this.key = isKeyDown ? Math.min(1, this.key + goes) : Math.max(0, this.key - goes);
    this.passes(isSilent);
  }
  private passes(isSilent: boolean): void {
    const { depth } = this;
    if (depth < ARMED_ABOVE) this.isArmed = true;
    if (depth < SOUNDS_AT || !this.isArmed) return;
    this.isArmed = false;
    if (isSilent) return;
    if (this.sincePull < APART) return this.onTooSoon?.();
    this.sincePull = 0;
    this.onPull?.();
  }
}
