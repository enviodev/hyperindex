/** How large the picture is drawn each way, of what it could be. It goes one step at a time. */
const SIZES = [1, 0.9, 0.8, 0.7, 0.6];
/** Seconds that a frame takes at best on most screens, and on a phone that saves its battery: there it is 30 a second, however little is drawn. */
const SMOOTH = 1 / 60;
const SAVING = 1 / 30;
/** Frames may be so much longer than they should. */
const LEEWAY = 1.15;
/** The smallest that still looks sharp. A picture gets plainer before it gets smaller than this. */
const SHARP = 0.8;
/** Seconds of a frame from where on a picture that is as small as that gets plainer. */
const TOO_SLOW = 1 / 34;
/** A smaller picture has helped when frames take this much of what they took. */
const HELPED = 0.9;
/** Seconds: looked at before anything is decided, given to a new size to settle, and waited before a larger one is tried. */
const LOOK = 1;
const SETTLE = 0.5;
const PATIENCE = { least: 2, first: 8, most: 120 };

/** Finds how large and how fine a picture this machine draws smoothly, from how long its frames take. */
export class KeepingUp {
  /** Seconds that a frame should take here. */
  private goal = SMOOTH;
  private step = 0;
  private readonly frames: number[] = [];
  private seconds = 0;
  private settling = 0;
  private sinceStep = 0;
  private patience = PATIENCE.first;
  private isTryingLarger = false;
  /** How long frames took before the picture began to shrink. */
  private before: number | null = null;
  private wasSlow = false;

  /** Of the width, and of the height. */
  get size(): number {
    return SIZES[this.step]!;
  }

  /** Takes one more frame. "sized" means that `size` has changed, and "plainer" asks for a lower quality. */
  add(frame: number, canBePlainer: boolean): "sized" | "plainer" | null {
    // A picture for an album takes no time.
    if (frame === 0) return null;
    this.sinceStep += frame;
    if (this.settling > 0) {
      this.settling -= frame;
      return null;
    }
    this.frames.push(frame);
    this.seconds += frame;
    if (this.seconds < LOOK) return null;
    // A frame that got stuck says nothing about the others.
    const sorted = this.frames.sort((a, b) => a - b);
    const usual = sorted.slice(0, Math.ceil(sorted.length * 0.9));
    const isEven = usual.at(-1)! - usual[Math.floor(usual.length * 0.1)]! < 0.006;
    const mean = usual.reduce((sum, one) => sum + one, 0) / usual.length;
    this.lookAgain();
    return this.judge(mean, isEven && Math.abs(mean - SAVING) < 0.0015, canBePlainer);
  }

  private judge(frame: number, isSaving: boolean, canBePlainer: boolean): "sized" | "plainer" | null {
    if (frame < this.goal * 0.75) this.goal = SMOOTH;
    if (frame <= this.goal * LEEWAY) {
      this.before = null;
      this.wasSlow = this.isTryingLarger = false;
      if (this.step === 0 || this.sinceStep < this.patience) return null;
      this.isTryingLarger = true;
      return this.go(-1);
    }
    if (this.isTryingLarger) {
      this.isTryingLarger = false;
      this.patience = Math.min(PATIENCE.most, this.patience * 3);
      return this.go(1);
    }
    // One slow second may be something that is being loaded.
    if (!this.wasSlow) {
      this.wasSlow = true;
      return null;
    }
    this.before ??= frame;
    const isDrawingSlow = frame > TOO_SLOW || frame < this.before * HELPED;
    if (canBePlainer && this.size <= SHARP && isDrawingSlow && !isSaving) {
      this.before = null;
      this.step = this.sinceStep = 0;
      this.wasSlow = false;
      this.settling = SETTLE;
      return "plainer";
    }
    if (this.step < SIZES.length - 1) return this.go(1);
    if (frame < this.before * HELPED && !isSaving) return null;
    // It isn't the size that takes the time, so there is no reason to look at a small picture.
    this.goal = frame;
    this.patience = PATIENCE.least;
    return null;
  }
  private go(step: 1 | -1): "sized" {
    this.step += step;
    this.sinceStep = 0;
    this.settling = SETTLE;
    return "sized";
  }
  private lookAgain(): void {
    this.frames.length = 0;
    this.seconds = 0;
  }
}
