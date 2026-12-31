import type { Toot } from "../engine/audio.ts";
import { answerOf, Answers } from "./answers.ts";
import type { Ride } from "./ride.ts";
import type { SetPiece } from "./set-piece.ts";

/** Seconds from a toot until whoever answers it is done. */
const ANSWERED_FOR = 2.5;
/** Seconds of a toot from far away. */
const FAR_TOOT = 1.5;
/** How loud it is while the story speaks. */
const UNDER_WORDS = 0.5;
/** A cord that hangs as far down as it goes makes the whistle this much lower, for whoever pulls it has all of the steam. */
const SAGS = 0.06;

/** The wagon's whistle: everybody hears it, and somebody may answer. */
export class Whistle {
  private readonly ride: Ride;
  private readonly answers: Answers;
  /** What is blown just now, for as long as the cord is down. */
  private toot: Partial<Toot> | null = null;
  /** On some rides somebody toots before the driver does, once. */
  private readonly isEarly: boolean;

  /** `piece` is null where nobody is about to answer. */
  constructor(ride: Ride, look: string, piece: SetPiece | null) {
    const way = piece && answerOf(look, piece);
    this.ride = ride;
    this.answers = new Answers(way, () => ride.services.audio.toot(0.6, 1));
    this.isEarly = way === "early";
    // The cord only slaps against its post.
    ride.cart.wagon.cord.onTooSoon = () => ride.services.audio.tock(0, 0.3);
  }
  blow(): void {
    const { ride } = this;
    ride.attention.answers(ANSWERED_FOR);
    // Nobody holds what is blown from elsewhere.
    this.toot = ride.services.audio.toot(ride.services.talk.busy ? UNDER_WORDS : 1) ?? null;
    this.answers.toot();
    ride.life.whistle();
    for (const room of ride.rooms) room.whistle();
    for (const extra of ride.extras) extra.whistled?.();
    if (ride.onWhistle) ride.onWhistle();
    else ride.maskOn.trick();
  }
  update(dt: number): void {
    const { ride } = this;
    this.pull(dt);
    const isBusy = ride.services.talk.busy || ride.quests.current !== null || ride.arrived;
    this.answers.update(dt, { isBusy, isAboutToPull: this.isEarly && !isBusy && ride.hands.hovered?.id === "whistle" && ride.attention.asks({ kind: "far-toot", id: "far-toot", seconds: FAR_TOOT, isOnce: true }) });
  }
  /** The key pulls the cord as a hand does. Where there is something to do it only counts for those who asked for the whistle, and not for whoever has something in the hand. */
  private pull(dt: number): void {
    const { ride, toot } = this;
    const { cart: { wagon: { cord } }, hands, services: { input } } = ride;
    const isSilent = ride.quests.current !== null && !ride.onWhistle;
    // Whoever does what is asked with a key has done it with their own hands.
    if (input.justPressed("whistle") && !ride.isHolding && !isSilent) hands.touches++;
    cord.update(dt, { isFingerDown: input.held.has("press"), isKeyDown: input.held.has("whistle") && !ride.isHolding, isSilent });
    if (!toot) return;
    if (cord.isHeld) return toot.bend?.(1 - SAGS * cord.beyond);
    toot.release?.();
    this.toot = null;
  }
}
