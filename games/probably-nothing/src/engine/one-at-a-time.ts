/**
 * Everything that moves or sounds without having been touched, by what it is. Whoever adds something has to say here
 * whether it may also happen where people lost what they had. What only breathes, blinks or sways, by less than 3 cm or
 * 15 degrees and without a sound, isn't in here and never asks.
 * A duck in a scene that looks up (src/life/liveliness.ts) never asks either: one at a time, by DuckLayer.looking.
 */
export const KINDS = {
  /** A silent picture of the story that comes only once. It goes before everything else in its hall. */
  "story-once": { isForQuietRides: true },
  /** A toy looks up, or round. */
  "look": { isForQuietRides: true },
  "snail": { isForQuietRides: true },
  /** Something has moved while nobody looked. */
  "behind-your-back": { isForQuietRides: true },
  /** Another whistle, from far away, before anybody has blown theirs. */
  "far-toot": { isForQuietRides: true },
  /** A handle goes a bit of its way, to show that it can. */
  "stir": { isForQuietRides: true },
  /** Washing over the line swings in the draught of the wagon. */
  "washing": { isForQuietRides: true },
  /** More cats. */
  "litter": { isForQuietRides: false },
  "dust-picture": { isForQuietRides: false },
  /** Something on a shelf does what it does. */
  "shelf-trick": { isForQuietRides: false },
  "wire": { isForQuietRides: false },
  "bird": { isForQuietRides: false },
  "gm9": { isForQuietRides: false },
  /** The duck aboard nods off. */
  "drowsy": { isForQuietRides: false },
  /** A thing in the room shows that it can be used. */
  "hint": { isForQuietRides: true },
} as const satisfies Record<string, { isForQuietRides: boolean }>;
export type Kind = keyof typeof KINDS;

/** Seconds of calm from the end of one to the next: a look at something new and back takes about two, and then there is the world itself. */
export const REST = { ride: 6, quietRide: 12, room: 4 } as const;
/** Seconds after the last word: after one of the story as many as GM-9 leaves before the next, and after a remark until the eyes are back. */
export const AFTER_WORDS = { story: 3.5, remark: 1.5 } as const;
/** Seconds before the first word of the story in which the eyes come back to what is told of. */
export const BEFORE_STORY = 1.5;
/** Seconds after which the same kind may come twice in a row, if nobody else has asked. */
const ALONE_FOR = 12;
/** How many there are in one hall, and how many seconds of standing there give one more. */
const IN_A_HALL = { most: 3, oneMoreAfter: 20 };
/** Seconds without asking after which somebody has given up: nothing is kept for them, and what is refused then is another time. */
const GIVES_UP = 1;

/** Why something may not begin. */
export type Refusal =
  | "nobody has eyes for it" | "somebody speaks" | "the story comes" | "something else is on" | "too soon after the last" | "too soon after the player" | "kept for the story" | "not on this ride" | "it has been" | "the same again" | "enough in this hall";
/** Whoever hears this need not ask again, and nobody waits for them. */
const NEVER: readonly (Refusal | null)[] = ["not on this ride", "it has been"];
/** What the referee has to know in every picture. */
export interface Now {
  hall: number;
  isStanding: boolean;
  /** What is being said, and what for. */
  says: "story" | "remark" | null;
  /** Seconds until the next word of the story at the earliest, or Infinity. Worked out only for whoever asks. */
  untilStory: () => number;
  /** What has the hands and the eyes for itself: work to do, something held, a fall or a wagon in a hurry. Or a kind, if something of it is right there, and then only that may move. */
  eyesOn: Kind | "something else" | null;
}
export type Asking = {
  /** How long it takes. */
  seconds: number;
  side?: -1 | 1;
  /** It makes no sound, hardly moves, and will be past before anybody has finished speaking: then it may move under the words. */
  isLastChance?: boolean;
} & ({ kind: Exclude<Kind, "story-once">; id?: string; isOnce?: false } | {
  kind: Kind;
  /** Whether something that comes only once has been is known by this, so it has one of its own. */
  id: string;
  /** It never comes again, so it needn't wait for the others to have had their turn. */
  isOnce?: boolean;
});
/** Something that was let begin. */
export interface Begun {
  id: string;
  kind: Kind;
  second: number;
  hall: number;
  side: -1 | 1 | null;
  /** The second at which it is over. Sooner than it had asked for if the player did something. */
  ends: number;
}

/**
 * The referee for whatever happens by itself: one thing at a time with a rest after it, and never into the story. Whoever
 * wants to begin asks, and begins only on true. Nothing is queued: after false they ask again in the next picture, or let it be.
 */
export class OneAtATime {
  /** Everything that has begun, the first one first. */
  readonly begun: Begun[] = [];
  /** How often each kind was refused, and why. Whoever goes on asking is refused once. */
  readonly refused: Partial<Record<Kind, Partial<Record<Refusal, number>>>> = {};
  readonly place: keyof typeof REST;
  /** Since the place was opened, without the time in the settings. */
  second = 0;
  private now: Now = { hall: 0, isStanding: false, says: null, untilStory: () => Infinity, eyesOn: null };
  private spoke: { of: "story" | "remark"; at: number } | null = null;
  /** When the last thing that the player did is over. */
  private answeredUntil = -Infinity;
  private readonly asked = new Map<Kind, { at: number; because: Refusal | null }>();
  /** Whichever picture of the story asks for this hall. */
  private keptFor: { id: string; hall: number; at: number } | null = null;
  private stoodFor = 0;

  constructor(place: keyof typeof REST = "ride") {
    this.place = place;
  }
  /** Once in a picture, before anybody asks. */
  update(dt: number, now: Now): void {
    this.second += dt;
    this.stoodFor = now.isStanding && now.hall === this.now.hall ? this.stoodFor + dt : 0;
    this.now = now;
    if (now.says) this.spoke = { of: now.says, at: this.second };
    if (this.keptFor && (this.keptFor.hall !== now.hall || this.second - this.keptFor.at > GIVES_UP)) this.keptFor = null;
  }
  /** What is on now. Null: nothing that wasn't asked for. */
  get running(): Begun | null {
    const last = this.begun.at(-1);
    return last && last.ends > this.second ? last : null;
  }
  /** True: it has the stage for so many seconds, from now on. */
  asks(asking: Asking): boolean {
    const { kind, seconds, id = kind, side = null } = asking;
    const { second, now: { hall } } = this;
    const because = this.refusalOf(asking);
    const before = this.asked.get(kind);
    this.asked.set(kind, { at: second, because });
    if (because) {
      if (kind === "story-once" && because !== "it has been" && (this.keptFor ?? asking).id === id) this.keptFor = { id, hall, at: second };
      const isNew = before?.because !== because || second - before.at > GIVES_UP;
      const reasons = (this.refused[kind] ??= {});
      if (isNew) reasons[because] = (reasons[because] ?? 0) + 1;
      return false;
    }
    if (this.keptFor?.id === id) this.keptFor = null;
    this.begun.push({ id, kind, second, hall, side, ends: second + seconds });
    return true;
  }
  /** What the player has just done something to moves for so many seconds. It always may, and whatever else was on is over. */
  answers(seconds: number): void {
    const { running, second } = this;
    if (running) running.ends = second;
    this.answeredUntil = Math.max(this.answeredUntil, second + seconds);
  }
  private refusalOf({ kind, seconds, isLastChance = false, isOnce = kind === "story-once", id = kind }: Asking): Refusal | null {
    const { begun, second, spoke, keptFor, now: { hall, says, untilStory, eyesOn } } = this;
    const last = begun.at(-1);
    const rest = REST[this.place];
    if (this.place === "quietRide" && !KINDS[kind].isForQuietRides) return "not on this ride";
    if (isOnce && begun.some((one) => one.id === id)) return "it has been";
    if (eyesOn && eyesOn !== kind) return "nobody has eyes for it";
    if (!isLastChance && (says || (spoke && second - spoke.at < AFTER_WORDS[spoke.of]))) return "somebody speaks";
    if (!isLastChance && untilStory() < seconds + BEFORE_STORY) return "the story comes";
    if (this.running) return "something else is on";
    if (last && second - last.ends < rest) return "too soon after the last";
    if (keptFor && keptFor.id !== id) return "kept for the story";
    if (second < this.answeredUntil) return "too soon after the player";
    if (isOnce) return null;
    if (second - this.answeredUntil < rest) return "too soon after the player";
    if (last?.kind === kind && [...this.asked].some(([other, { at, because }]) => other !== kind && second - at < ALONE_FOR && !NEVER.includes(because))) return "the same again";
    const inThisHall = begun.filter((one) => one.hall === hall).length;
    return inThisHall < IN_A_HALL.most + Math.floor(this.stoodFor / IN_A_HALL.oneMoreAfter) ? null : "enough in this hall";
  }
}
