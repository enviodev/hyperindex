import { OneAtATime } from "../engine/one-at-a-time.ts";
import type { Random } from "../engine/math.ts";
import type { RoomSurprises, Surprise } from "./room-surprises.ts";

type SurpriseId = keyof RoomSurprises;
/** Seconds: before the first, from one to the next, and how long one keeps quiet that somebody has caught at it. */
const STIRS = { first: 14, least: 22, most: 48, caughtFor: 60 } as const;
/** How much faster it gets back into its place once somebody looks. */
const CAUGHT = 2;
/** Seconds in which whatever the player has just done something to is still on their mind. */
const ANSWERS = 1;

/** What the room has to say in every picture. */
export interface RoomNow {
  /** Nobody is taken up with anything, nothing rings, and nothing new waits to be found. */
  isFree: boolean;
  says: "story" | "remark" | null;
  /** The story goes on by itself, and nobody knows when. */
  isStoryNext: boolean;
  /** How often the player has touched something. */
  touches: number;
  /** Whether it is in the picture, and would be seen from the corner of an eye. */
  isAside(surprise: Surprise): boolean;
  isLookedAt(surprise: Surprise): boolean;
}

/** While somebody stands there and thinks, one of the silly things moves a little by itself, and never says what is in it. */
export class RoomStirs {
  readonly attention = new OneAtATime("room");
  private readonly surprises: Partial<RoomSurprises>;
  private readonly random: Random;
  private waits: number = STIRS.first;
  private touches = 0;
  private last: SurpriseId | null = null;
  private readonly quietUntil = new Map<SurpriseId, number>();
  private moves: { id: SurpriseId; surprise: Surprise; age: number; isCaught: boolean } | null = null;

  constructor(surprises: Partial<RoomSurprises>, random: Random) {
    this.surprises = surprises;
    this.random = random;
  }
  /** Before anybody asks what is under a finger. */
  settle(): void {
    this.moves?.surprise.settle();
  }
  /** Somebody knows what is in it. */
  found(id: SurpriseId): void {
    this.quietUntil.set(id, Infinity);
    if (this.moves?.id === id) this.over();
  }
  update(dt: number, now: RoomNow): void {
    const { attention, moves } = this;
    attention.update(dt, { hall: 0, isStanding: true, says: now.says, untilStory: () => (now.isStoryNext ? 0 : Infinity), eyesOn: now.isFree ? null : "something else" });
    if (now.touches !== this.touches) attention.answers(ANSWERS);
    this.touches = now.touches;
    if (moves) return this.goOn(moves, dt, now);
    this.waits -= dt;
    if (this.waits > 0 || !now.isFree) return;
    const free = Object.entries(this.surprises).filter(([id, surprise]) => id !== this.last && surprise.isResting && attention.second >= (this.quietUntil.get(id as SurpriseId) ?? 0) && now.isAside(surprise)) as [SurpriseId, Surprise][];
    if (free.length === 0) return;
    const [id, surprise] = this.random.pick(free);
    if (!attention.asks({ kind: "hint", id, seconds: surprise.hints.seconds })) return;
    this.last = id;
    this.goOn((this.moves = { id, surprise, age: 0, isCaught: false }), dt, now);
  }
  private goOn(moves: NonNullable<typeof this.moves>, dt: number, now: RoomNow): void {
    const { surprise, id } = moves;
    if (!moves.isCaught && now.isLookedAt(surprise)) {
      moves.isCaught = true;
      this.quietUntil.set(id, this.attention.second + STIRS.caughtFor);
    }
    moves.age += dt * (moves.isCaught ? CAUGHT : 1);
    const share = Math.min(1, moves.age / surprise.hints.seconds);
    surprise.hint(share);
    if (share === 1) this.over();
  }
  private over(): void {
    this.moves = null;
    this.waits = this.random.range(STIRS.least, STIRS.most);
  }
}
