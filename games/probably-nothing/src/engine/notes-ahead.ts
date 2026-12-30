/** Regular moments that never move: each is worked out from the first one, so whatever the page does, the next is where it would have been. */
export class Beat {
  private readonly from: number;
  private readonly seconds: number;
  private next = 0;
  constructor(from: number, seconds: number) {
    this.from = from;
    this.seconds = seconds;
  }
  /** How many whole steps have gone by, never fewer than none. */
  stepAt(time: number): number {
    return Math.max(0, Math.floor((time - this.from) / this.seconds + 1e-6));
  }
  /** What hasn't been given out yet, up to `until`. What should have been heard before `now` is left out, not made up for. */
  due(now: number, until: number): { step: number; at: number }[] {
    const due: { step: number; at: number }[] = [];
    this.skipTo(now);
    for (let at = this.from + this.next * this.seconds; at < until; at = this.from + this.next * this.seconds) due.push({ step: this.next++, at });
    return due;
  }
  /** Nothing before then. */
  skipTo(time: number): void {
    this.next = Math.max(this.next, Math.ceil((time - this.from) / this.seconds - 1e-6));
  }
  /** What comes after then is given out once more. */
  goBackTo(time: number): void {
    this.next = Math.max(0, Math.ceil((time - this.from) / this.seconds - 1e-6));
  }
}

/** One part of the band. Its notes are put in ahead of time, and those that aren't wanted after all are taken back together. */
export class Part {
  private readonly to: AudioNode;
  private way: GainNode;
  private beat: Beat | null = null;
  constructor(to: AudioNode) {
    this.to = to;
    this.way = this.newWay();
  }
  private newWay(): GainNode {
    const way = this.to.context.createGain();
    way.connect(this.to);
    return way;
  }
  /** Where its notes go in now. */
  get entrance(): AudioNode {
    return this.way;
  }
  /** Keeps to this from now on. */
  keepTo(beat: Beat): void {
    this.beat = beat;
  }
  due(now: number, until: number): { step: number; at: number }[] {
    return this.beat?.due(now, until) ?? [];
  }
  /** Everything that is in, and what of it sounds already, is gone in `seconds`. What is due after `restsFor` more can go in again. */
  takeBack(seconds: number, restsFor = 0): void {
    const { currentTime } = this.way.context;
    this.way.gain.setValueAtTime(1, currentTime);
    this.way.gain.linearRampToValueAtTime(0, currentTime + seconds);
    this.way = this.newWay();
    this.beat?.goBackTo(currentTime + seconds + restsFor);
  }
}
