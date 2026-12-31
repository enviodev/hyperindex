import type * as THREE from "three";
import { Random, smoothstep } from "../engine/math.ts";
import { type DuckLayer, NECK_TURNS } from "./duck-layer.ts";

/** How flat a breath makes a duck, and the seconds that one takes. */
const BREATH = { flat: 0.012, seconds: [2.6, 4.4] } as const;
/** Metres ahead of the driver: from further off nobody can tell. */
const BREATHES_WITHIN = 10;
/** Radians to either side that a head tips now and then, and in how many seconds. */
const TIP = { most: 0.05, every: [3, 8], takes: 0.35, tooFar: 0.1 } as const;
/** Metres ahead of the driver between which a duck looks up at them: from further off nobody makes out a face, and nearer it is out of the picture. */
const MEETS = { from: 8.5, to: 2 };
/** Seconds of its look that somebody has to be able to see, once it has turned, or it isn't worth beginning. */
const SEEN_FOR = 0.6;
/** Seconds from when there is nothing left to be told to the first look, and from one look to the next. A wagon that nobody holds up is past a scene two or three seconds after its last word. */
const WAITS = { first: [0.15, 0.5], between: [6, 14] } as const;
/** Seconds without a sound of the scene before and after a look begins, so that it isn't taken for what one looks round for, and seconds that a look waits for that at most. */
const QUIET = { around: 0.4, waits: 0.6 };
/** Seconds that the lamp has to rest on a face before it looks up without waiting any longer, and since it last looked. */
const LIT = { after: 0.5, rest: 3 };
/** What a duck does with its head and neck while it looks: it tips it like somebody who wonders, or sits up. */
interface Manner {
  tip?: number;
  stretch?: number;
}
/** Seconds that it takes for that. */
const COMES = 0.3;
/** Seconds that a look takes to turn, for one radian or less, to stay, and to go back. Then there is a nod for whoever has lit the face, or somebody looks down again. */
const LOOKS = {
  usual: { turns: 0.28, stays: [0.9, 1.6], back: 0.4, nods: { by: 0.12, seconds: 0.35, isAnswer: true }, manners: [{}, { tip: 0.18 }, { tip: -0.18 }, { stretch: 0.05 }] },
  heavy: { turns: 0.5, stays: [2, 2], back: 0.5, nods: { by: 0.1, seconds: 1, isAnswer: false }, manners: [{}] },
} as const satisfies Record<string, { turns: number; stays: readonly [number, number]; back: number; nods: { by: number; seconds: number; isAnswer: boolean }; manners: readonly Manner[] }>;
const TOO_FAR = 0.06;
/** Seconds in which a head comes back from too far. */
const SETTLES = 0.14;

/** What a scene knows about one of its ducks. */
export interface Alive {
  key: string;
  /** From the neck up. */
  head: THREE.Matrix4;
  /** Radians from straight ahead to the driver's eyes. */
  toEyes: number;
  /** Its scene needs it now. */
  isBusy: boolean;
}
export interface Meeting {
  ducks: readonly Alive[];
  /** The driver's, in line space. */
  eyes: THREE.Vector3;
  /** Nothing is to be told of this scene any more, and nobody rushes by. */
  mayLook: boolean;
  isLit(duck: Alive): boolean;
  /** Whether the scene makes a sound within so many seconds, before or after. */
  isHeardWithin(seconds: number): boolean;
}
interface Look {
  key: string;
  since: number;
  turns: number;
  stays: number;
  /** The face was lit when it had been looking for long enough. */
  isAnswered: boolean | null;
  manner: Manner;
}
const aheadOf = ({ head }: Alive, eyes: THREE.Vector3): number => eyes.z - head.elements[14]!;
const between = (random: Random, [least, most]: readonly [number, number]): number => random.range(least, most);
/** 0 to 1 in so many seconds, a little too far first. */
const swings = (since: number, seconds: number, tooFar: number): number => smoothstep(0, seconds, since) * (1 + tooFar) - smoothstep(seconds, seconds + SETTLES, since) * tooFar;

/** What the ducks of a scene do by themselves, besides their part in it: they breathe, tip their heads, and now and then one of them looks up at whoever stands there. It makes no sound and stops nobody, so it asks nobody. */
export class Liveliness {
  private readonly layer: DuckLayer;
  private readonly how: (typeof LOOKS)[keyof typeof LOOKS];
  private readonly breathes: boolean;
  private readonly random: Random;
  private readonly ducks = new Map<string, { random: Random; time: number; breath: number; tip: { from: number; to: number; since: number; next: number } }>();
  private look: Look | null = null;
  /** Seconds since the last look, while somebody could have seen another. */
  private rested = Infinity;
  private sinceAsked = 0;
  private wasLit: string | null = null;
  private lastLooked: string | null = null;
  private waits: number;
  /** Where the driver was in the last picture, along the line. */
  private wasAt: number | null = null;

  /** `isHeavy` where people lost what they had. `breathes` is false where the scene does that itself. */
  constructor(layer: DuckLayer, scene: string, { isHeavy = false, breathes = true }: { isHeavy?: boolean; breathes?: boolean } = {}) {
    [this.layer, this.how, this.breathes, this.random] = [layer, LOOKS[isHeavy ? "heavy" : "usual"], breathes, new Random(scene)];
    this.waits = between(this.random, WAITS.first);
  }
  /** Once in each picture in which they are drawn, and after that. */
  update(dt: number, meeting: Meeting): void {
    for (const duck of meeting.ducks) {
      const ahead = aheadOf(duck, meeting.eyes);
      if (ahead > 0 && ahead < BREATHES_WITHIN) this.breathe(duck.key, dt);
    }
    this.meet(dt, meeting);
  }
  /** Nobody looks at the driver any more. */
  stop(): void {
    if (!this.look) return;
    if (this.layer.looking === this.look.key) this.layer.looking = null;
    this.look = null;
    this.rested = 0;
    this.waits = between(this.random, WAITS.between);
  }
  private turnsFor({ toEyes }: Alive): number {
    return this.how.turns * Math.max(1, Math.abs(toEyes));
  }
  private breathe(key: string, dt: number): void {
    let duck = this.ducks.get(key);
    if (!duck) {
      const random = new Random(key);
      this.ducks.set(key, (duck = { random, time: random.next() * 10, breath: between(random, BREATH.seconds), tip: { from: 0, to: 0, since: 0, next: between(random, TIP.every) } }));
    }
    const { random, breath, tip } = duck;
    duck.time += dt;
    tip.since += dt;
    if (tip.since > tip.next) Object.assign(tip, { from: tip.to, to: random.range(-TIP.most, TIP.most), since: 0, next: between(random, TIP.every) });
    this.layer.wants(key, "breath", { stretch: this.breathes ? Math.sin((duck.time / breath) * Math.PI * 2) * BREATH.flat : 0, tip: tip.from + (tip.to - tip.from) * swings(tip.since, TIP.takes, TIP.tooFar) });
  }
  private meet(dt: number, meeting: Meeting): void {
    const { ducks, eyes, mayLook } = meeting;
    const speed = dt > 0 && this.wasAt !== null ? (this.wasAt - eyes.z) / dt : 0;
    this.wasAt = eyes.z;
    if (!mayLook) return this.stop();
    if (this.look) return this.goOn(dt, this.look, meeting);
    const able = ducks.filter((duck) => !duck.isBusy && aheadOf(duck, eyes) < MEETS.from && aheadOf(duck, eyes) - Math.max(0, speed) * (this.turnsFor(duck) + SEEN_FOR) > MEETS.to && Math.abs(duck.toEyes) < NECK_TURNS.most);
    if (!able.length) return;
    this.waits -= dt;
    this.rested += dt;
    const lit = this.litOf(dt, able, meeting);
    const isAsked = lit !== null && this.rested > LIT.rest;
    if ((!isAsked && this.waits > 0) || this.layer.looking !== null || (!isAsked && this.waits > -QUIET.waits && meeting.isHeardWithin(QUIET.around))) return;
    const [first] = able.sort((one, other) => Number(other === lit) - Number(one === lit) || Number(one.key === this.lastLooked) - Number(other.key === this.lastLooked) || Math.abs(one.toEyes) - Math.abs(other.toEyes));
    const { random, how } = this;
    this.look = { key: first!.key, since: 0, turns: this.turnsFor(first!), stays: between(random, how.stays), isAnswered: null, manner: random.pick(how.manners) };
    this.layer.looking = this.lastLooked = first!.key;
  }
  /** Whoever the lamp has rested on for a while. */
  private litOf(dt: number, able: readonly Alive[], { isLit }: Meeting): Alive | null {
    this.sinceAsked += dt;
    if (this.sinceAsked < LIT.after / 2) return null;
    this.sinceAsked = 0;
    const lit = able.find(isLit);
    const isStill = lit !== undefined && lit.key === this.wasLit;
    this.wasLit = lit?.key ?? null;
    return isStill ? lit : null;
  }
  private goOn(dt: number, look: Look, { ducks, eyes, isLit }: Meeting): void {
    look.since += dt;
    const duck = ducks.find(({ key }) => key === look.key);
    const { back, nods } = this.how;
    const goesBack = look.turns + look.stays;
    if (look.since > goesBack) look.isAnswered ??= duck !== undefined && isLit(duck);
    const isNodding = !nods.isAnswer || look.isAnswered === true;
    // An answer is given face to face, and somebody who is sad looks down once they have looked away.
    const [nodsAt, leavesAt] = nods.isAnswer ? [goesBack, goesBack + (isNodding ? nods.seconds : 0)] : [goesBack + back, goesBack];
    if (!duck || aheadOf(duck, eyes) < 0 || look.since > Math.max(leavesAt + back, isNodding ? nodsAt + nods.seconds : 0)) return this.stop();
    const nod = isNodding && look.since > nodsAt && look.since < nodsAt + nods.seconds ? Math.sin(((look.since - nodsAt) / nods.seconds) * Math.PI) * nods.by : 0;
    const leaves = 1 - smoothstep(leavesAt, leavesAt + back, look.since);
    const { tip = 0, stretch = 0 } = look.manner;
    const comes = smoothstep(look.turns, look.turns + COMES, look.since) * leaves;
    this.layer.wants(look.key, "look", { sees: swings(look.since, look.turns, TOO_FAR) * leaves, nods: nod, tip: tip * comes, stretch: stretch * comes });
  }
}
