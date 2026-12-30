import { answerOf, Answers } from "./answers.ts";
import type { Ride } from "./ride.ts";
import type { SetPiece } from "./set-piece.ts";

/** Seconds from a toot until whoever answers it is done. */
const ANSWERED_FOR = 2.5;
/** Seconds of a toot from far away. */
const FAR_TOOT = 1.5;

/** The wagon's whistle: everybody hears it, and somebody may answer. */
export class Whistle {
  private readonly ride: Ride;
  private readonly answers: Answers;
  /** On some rides somebody toots before the driver does: whether they still may. */
  private mayComeFirst: boolean;

  /** `piece` is null where nobody is about to answer. */
  constructor(ride: Ride, look: string, piece: SetPiece | null) {
    const way = piece && answerOf(look, piece);
    this.ride = ride;
    this.answers = new Answers(way, () => ride.services.audio.toot(0.6, 1));
    this.mayComeFirst = way === "early";
  }
  blow(): void {
    const { ride } = this;
    ride.attention.answers(ANSWERED_FOR);
    ride.services.audio.toot();
    this.answers.toot();
    ride.life.whistle();
    for (const room of ride.rooms) room.whistle();
    for (const extra of ride.extras) extra.whistled?.();
    if (ride.onWhistle) ride.onWhistle();
    else ride.maskOn.trick();
  }
  update(dt: number): void {
    const { ride } = this;
    const isBusy = ride.services.talk.busy || ride.quests.current !== null || ride.arrived;
    this.answers.update(dt, { isBusy, isAboutToPull: !isBusy && this.comesFirst() });
  }
  /** A hand is on its way to the whistle, and nothing else goes on. */
  private comesFirst(): boolean {
    const { ride } = this;
    if (!this.mayComeFirst || ride.hands.hovered?.id !== "whistle" || !ride.attention.asks({ kind: "far-toot", seconds: FAR_TOOT, isOnce: true })) return false;
    this.mayComeFirst = false;
    return true;
  }
}
