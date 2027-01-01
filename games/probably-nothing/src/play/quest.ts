import * as THREE from "three";
import { clamp } from "../engine/math.ts";
import type { Ride } from "../ride/ride.ts";
import { FIRST_TIMES } from "../story/job-lines.ts";
import type { Line } from "../story/script.ts";
import { REST_SECONDS, type Talk } from "../story/talk.ts";
import { HALL_LENGTH } from "../world/hall-light.ts";
import type { Grip, Hands, Task } from "./hands.ts";
import type { EvidenceWords, Slip, SlipWords } from "./slip.ts";

/** What there is to do next, for the duck and for a game that plays itself. Points are in line space. */
export type Act =
  | { do: "shine"; at: THREE.Vector3 }
  | Task
  /** Any of these, and which is nobody else's to say: they are lit, and no help comes. */
  | { do: "choose"; among: readonly Grip[] }
  /** Nothing, and no help comes. */
  | { do: "wait" };
export interface Step {
  id: string;
  /** Said to somebody who is stuck, in other words than the slip's: those they have heard. */
  hint?: Line;
  /** What stands in its box on the slip. A step without one, such as watching what comes of it, has no box. */
  tick?: string;
  isDone(): boolean;
  act(): Act;
  begin?(): void;
  /** Where on a small screen one sees what comes of it, in line space. */
  showsAt?(): THREE.Vector3;
}
/** What a job may lean on. Tests fake this. */
export interface Stage {
  hands: Hands;
  talk: Talk;
  /** Multiplied with the speed of the wagon, by whoever is holding it back: 0 stops it. */
  brakes: Map<string, number>;
  /** The piece of paper that says what to do. */
  slip?: Pick<Slip, "print" | "tick" | "takeOff" | "award">;
}
export interface Job {
  /** Its chapter first: `dao-lever`. */
  id: string;
  /** The halls that are kept clear for it, both included. */
  claims: [from: number, to: number];
  /** Where the wagon stands still, in line space: `-10.5 * HALL_LENGTH` is the middle of hall 10. Null: it rolls. */
  stopAt: number | null;
  /** Where somebody already says something about it while the wagon still rolls up. Nobody does, without it. */
  speaksFrom?: number;
  /** Said before what is on the slip. */
  why: string;
  slip: SlipWords;
  /** No bell, no ticks and no chord, for what isn't a game. */
  isQuiet?: true;
  /** What it has shown, held up while everybody claps, and it is said what it meant. */
  evidence?: EvidenceWords;
  /** Whoever watches on the tray claps. */
  applaud?(): void;
  steps: Step[];
  ending: Line | null;
  load(ride: Ride): Promise<void>;
  /** Somebody has gone on without doing it, or without finishing: everything stands as if it were done, in silence. */
  leave(): void;
  /** Every frame, before it starts and after it ends too. */
  update(dt: number): void;
  dispose(): void;
}
/** Kept between visits. */
interface Remembers {
  data: { catchRadius: number; byHand: string[]; heard: string[] };
  write(): void;
}

// Seconds that nobody has touched anything, from when they are told what there is to do. That takes about five.
const WIGGLE_AT = 5;
const HINT_AT = 11;
const HELP_AT = 16;
/** From one time that the thing stirs to the next. */
const WIGGLE_EVERY = 2.5;
const HELP_EVERY = 2;
/** Whoever touches everything but the right thing is as stuck as somebody who touches nothing, only a little later. */
const LOOKS_ROUND = 15;
/** And so is whoever takes hold of the right thing and lets go, again and again. They have moved something each time, so they get longer. */
const TRIES = 44;
/** A slip waits this long for a remark that is still being made. For the story it waits until that has sunk in. */
const PATIENCE = 1.5;
/** Seconds of quiet before whatever is said about the work, unless it answers what the player has done so many seconds ago at most. */
const [BREATH, ANSWERS_WITHIN] = [1.5, 2.5];
/** Seconds that the edge of a thing shows where it goes, as its turn comes. */
const SHOWS_PLACE = 2;
const HOP_SECONDS = 0.4;
/** The step in which everybody claps, and how long they do. */
export const PRAISE = { id: "praise", seconds: 2.7 } as const;

/** What to do for somebody who has touched nothing for this long. */
export const helpFor = (idle: number, act: Act["do"]): "nothing" | "wiggle" | "hint" | "help" =>
  idle < WIGGLE_AT ? "nothing" : idle < HINT_AT ? (isLeftAlone(act) ? "nothing" : "wiggle") : idle < HELP_AT || isLeftAlone(act) ? "hint" : "help";
const isLeftAlone = (act: Act["do"]): boolean => act === "wait" || act === "choose";

/** What is remembered once somebody has heard all about it. */
const workOf = (id: string): string => `work-${id}`;

/** The jobs of a ride, one after the other: where to stop, what comes next, and help for whoever is stuck. */
export class Quests {
  /** Jobs in which the player did something themselves. */
  readonly byHand = new Set<string>();
  onFinished: ((job: Job, byHand: boolean) => void) | null = null;
  private readonly stage: Stage;
  private readonly wagon: { readonly z: number };
  private readonly jobs: Job[];
  private readonly duck: Helper;
  private readonly remembers: Remembers | undefined;
  private next = 0;
  private active: { job: Job; steps: readonly Step[]; index: number; touchesAtStep: number } | null = null;
  private praisedFor = 0;
  /** Seconds that the wagon has stood before the job in hand. */
  stoodFor = 0;
  private idle = 0;
  /** Seconds that they have been at this step. */
  private triedFor = 0;
  /** Seconds since the slip was printed. Null before that. */
  private slipAge: number | null = null;
  private hasShownPlace = false;
  /** The step for which it will be said what there is to do, once they have heard why. */
  private tellsHowAt: number | null = null;
  /** What the hands had taken hold of by the last picture, and the seconds since that was more. */
  private touches = 0;
  private sinceTouch = Infinity;
  private hinted = false;
  private wiggleIn = 0;
  private helpIn = 0;

  constructor({ stage, wagon, jobs, remembers }: { stage: Stage; wagon: { readonly z: number }; jobs: Job[]; remembers?: Remembers }) {
    this.stage = stage;
    this.wagon = wagon;
    this.jobs = jobs;
    this.duck = new Helper(stage.hands);
    this.remembers = remembers;
    if (!remembers) return;
    const { data } = remembers;
    stage.hands.catchRadius = data.catchRadius;
    stage.hands.onCatchRadius = (radius) => {
      data.catchRadius = radius;
      remembers.write();
    };
    this.onFinished = ({ id }, byHand) => {
      if (!byHand || data.byHand.includes(id)) return;
      data.byHand.push(id);
      remembers.write();
    };
  }

  get current(): { job: Job; step: Step } | null {
    return this.active && { job: this.active.job, step: this.active.steps[this.active.index]! };
  }
  /** Where the wagon stands still next, long before it gets there. Null: nowhere. */
  get stopAt(): number | null {
    return this.jobs.slice(this.next).find(({ stopAt }) => stopAt !== null)?.stopAt ?? null;
  }
  /** Where somebody may speak of what there is to do next, at the earliest. Null: nowhere. */
  get speaksFrom(): number | null {
    const next = this.jobs.slice(this.next).find(({ stopAt }) => stopAt !== null);
    return next ? next.speaksFrom ?? next.stopAt : null;
  }
  /** What everybody looks at: what is held, or what comes next. Null: the job as a whole. */
  get lookAt(): THREE.Vector3 | null {
    const { hands } = this.stage;
    if (hands.held) return hands.pointOf(hands.held);
    const act = this.current?.step.act();
    if (!act || act.do === "wait" || act.do === "choose") return null;
    return act.do === "shine" ? act.at : hands.pointOf(act.grip);
  }
  /** Whether there is still a job at this stop. */
  isToDo(stopAt: number): boolean {
    return this.jobs.slice(this.next).some((job) => job.stopAt === stopAt);
  }
  /** Goes on without it: nobody has to do this. */
  leave(): void {
    if (!this.active) return;
    this.stage.hands.letGo();
    this.finish(false);
  }
  /** Whoever helps, from where she sits. Null: things move by themselves. */
  set helper(object: THREE.Object3D | null) {
    this.duck.sitsOn(object);
  }

  /** Call it after `hands.update`. */
  update(dt: number): void {
    for (const job of this.jobs) job.update(dt);
    this.duck.update(dt);
    this.sinceTouch = this.stage.hands.touches === this.touches ? this.sinceTouch + dt : 0;
    this.touches = this.stage.hands.touches;
    const { z } = this.wagon;
    const hall = -z / HALL_LENGTH;
    if (!this.active) this.start(hall);
    if (!this.active) return;
    this.praisedFor += dt;
    this.advance();
    if (!this.active) return;
    const { job } = this.active;
    if (hall >= job.claims[1] + 1) return this.finish(false);
    if (job.stopAt !== null && z > job.stopAt + 0.1) return this.rest();
    this.wait(dt);
  }

  /** Not there yet, or gone back: the hands are free for other things. */
  private rest(): void {
    const { hands } = this.stage;
    if (!hands.isWorking) return;
    hands.isWorking = false;
    hands.breathing = [];
  }
  private start(hall: number): void {
    while (this.jobs[this.next] && hall >= this.jobs[this.next]!.claims[1] + 1) this.next++;
    const job = this.jobs[this.next];
    if (!job || hall < job.claims[0]) return;
    const { touches } = this.stage.hands;
    this.active = { job, steps: job.evidence ? [...job.steps, this.praise(job, job.evidence)] : job.steps, index: 0, touchesAtStep: touches };
    this.stoodFor = this.idle = 0;
    this.slipAge = this.tellsHowAt = null;
    this.beginStep();
  }
  private praise(job: Job, words: EvidenceWords): Step {
    return {
      id: PRAISE.id,
      begin: () => {
        this.praisedFor = 0;
        this.stage.slip?.award(words, this.byHand.has(job.id));
        job.applaud?.();
        this.sayEnding(job);
      },
      isDone: () => this.praisedFor >= PRAISE.seconds,
      act: () => ({ do: "wait" }),
    };
  }
  private beginStep(): void {
    this.hinted = this.hasShownPlace = false;
    this.wiggleIn = this.triedFor = 0;
    this.current?.step.begin?.();
  }
  private advance(): void {
    const { hands } = this.stage;
    while (this.active && this.current!.step.isDone()) {
      const { active } = this;
      if (hands.touches > active.touchesAtStep) this.byHand.add(active.job.id);
      active.touchesAtStep = hands.touches;
      const { steps } = active;
      if (this.slipAge !== null && steps[active.index]!.tick !== undefined) this.stage.slip?.tick(ticksIn(steps.slice(0, active.index)).length);
      if (++active.index >= steps.length) return this.finish(true);
      // Nobody has to be told how any more.
      if (steps[active.index - 1]!.tick !== undefined && ticksIn(steps.slice(active.index)).length === 0) this.stage.talk.forgetWhatGivesWay();
      this.beginStep();
    }
  }
  private finish(says: boolean): void {
    const { job, steps, index } = this.active!;
    const { hands, slip } = this.stage;
    const isDone = index >= steps.length;
    if (!isDone) job.leave();
    this.active = null;
    this.next++;
    hands.isWorking = false;
    hands.breathing = [];
    slip?.takeOff(isDone && !job.isQuiet && !job.evidence);
    this.onFinished?.(job, this.byHand.has(job.id));
    // With evidence it has been said while that was held up.
    if (says && !job.evidence) this.sayEnding(job);
  }
  private sayEnding({ id, ending }: Job): void {
    if (ending) void this.tell(ending, { mustBeHeard: !this.isUnderstood(id) });
    const { remembers } = this;
    if (!remembers || this.isUnderstood(id)) return;
    remembers.data.heard.push(workOf(id));
    remembers.write();
  }
  /** They have heard once in this game why this has to be done, and what came of it. Until then nobody skips that by mistake. */
  private isUnderstood(id: string): boolean {
    return this.remembers?.data.heard.includes(workOf(id)) ?? true;
  }
  /** Something about the work, on the way or at its end: at once if it answers the player, and otherwise after a breath. */
  tell(line: Line, { givesWay = false, mustBeHeard = this.current !== null && !this.isUnderstood(this.current.job.id) } = {}): Promise<void> {
    return this.stage.talk.say([line], { givesWay, after: this.sinceTouch < ANSWERS_WITHIN ? 0 : BREATH, mustBeHeard });
  }

  /** What somebody has to be told the first time, and never again. Only while it is quiet: it is no use to anybody once it has been done. */
  private sayOnce(about: keyof typeof FIRST_TIMES): void {
    const { remembers, stage: { talk } } = this;
    const id = `first-${about}`;
    if (!remembers || talk.busy || remembers.data.heard.includes(id)) return;
    remembers.data.heard.push(id);
    remembers.write();
    void talk.say([FIRST_TIMES[about]], { after: BREATH });
  }
  private printSlip(): void {
    const { slip } = this.stage;
    const { job, index } = this.active!;
    slip?.print(job.slip, ticksIn(job.steps), job.isQuiet ?? false);
    // Whoever is quick has done some of it before the wagon has quite stopped.
    for (const done of ticksIn(job.steps.slice(0, index)).keys()) slip?.tick(done);
  }
  /** Whoever has done it already, or has their hand on it, doesn't need to be told how. That comes right after why, so it is taken back while they still hear why. */
  private dropHow(): void {
    const { active, tellsHowAt, stage: { hands, talk } } = this;
    if (tellsHowAt === null) return;
    const { job, index, touchesAtStep } = active!;
    const isNeeded = index === tellsHowAt && hands.touches === touchesAtStep && !hands.held;
    const isBefore = talk.line ? talk.line[1] === job.why : talk.busy;
    if (isBefore && isNeeded) return;
    if (talk.line?.[1] === job.why) talk.forgetWhatGivesWay();
    else if (isBefore) return;
    this.tellsHowAt = null;
  }
  /** Standing there, or rolling along with it. */
  private wait(dt: number): void {
    const { hands, talk } = this.stage;
    const { job, step } = this.current!;
    this.stoodFor += dt;
    hands.isWorking = true;
    const act = step.act();
    if (this.slipAge === null) {
      // It says what to do, so it waits until that can be done.
      if (act.do === "wait" || talk.isResting || (talk.busy && (!talk.saysOnlyOfThings || this.stoodFor < PATIENCE))) return;
      this.slipAge = 0;
      this.tellsHowAt = this.active!.index;
      void talk.say([["gm9", job.why], instruction(job)], { givesWay: true, mustBeHeard: !this.isUnderstood(job.id) });
      this.printSlip();
    }
    this.slipAge += dt;
    this.dropHow();
    if (act.do === "pull" && !hands.held && !this.byHand.has(job.id)) this.sayOnce("pull");
    if (hands.held?.verb === "carry") this.sayOnce("carry");
    this.idle = hands.untouchedFor === 0 || hands.held ? 0 : this.idle + dt;
    hands.breathing = act.do === "choose" ? act.among : "grip" in act ? [act.grip] : [];
    if (act.do === "carry" && !this.hasShownPlace) {
      this.hasShownPlace = true;
      hands.showPlace(act, SHOWS_PLACE);
    }
    this.triedFor += dt;
    const help = helpFor(Math.max(this.idle, Math.min(this.slipAge, hands.missedFor) - LOOKS_ROUND, this.triedFor - TRIES), act.do);
    if (help !== "help") this.helpIn = 0;
    if (help === "nothing" || hands.held) return;
    this.wiggleIn -= dt;
    if (this.wiggleIn <= 0 && "grip" in act && !hands.isHelping) {
      this.wiggleIn = WIGGLE_EVERY;
      hands.stir(act.grip);
      if (act.do === "carry") hands.showPlace(act, SHOWS_PLACE);
    }
    if (help === "hint" && !this.hinted) {
      this.hinted = true;
      if (step.hint) void talk.say([step.hint], { givesWay: true, after: REST_SECONDS, mustBeHeard: !this.isUnderstood(job.id) });
    }
    if (help !== "help" || act.do === "wait" || act.do === "choose") return;
    if (act.do === "shine") return hands.shineAt(act.at, dt);
    this.helpIn -= dt;
    if (this.helpIn > 0 || hands.isHelping || !this.duck.goTo(act)) return;
    this.helpIn = HELP_EVERY;
    hands.help(act);
  }
}

const ticksIn = (steps: Step[]): string[] => steps.flatMap(({ tick }) => tick ?? []);
const instruction = ({ slip }: Job): Line => ["gm9", slip.what];

/** Hops from where she sits onto whatever has to be done, and back. */
class Helper {
  private readonly hands: Hands;
  private object: THREE.Object3D | null = null;
  private readonly seat = new THREE.Vector3();
  private readonly place = new THREE.Vector3();
  private task: Task | null = null;
  /** 0 is on her seat, 1 is on the thing. */
  private out = 0;
  private restIn = 0;

  constructor(hands: Hands) {
    this.hands = hands;
  }
  sitsOn(object: THREE.Object3D | null): void {
    if (this.object && this.out > 0) this.object.position.copy(this.seat);
    this.object = object;
    this.task = null;
    this.out = 0;
  }
  /** Returns true once she is there. */
  goTo(task: Task): boolean {
    if (!this.object || task.grip.object === this.object) return true;
    if (this.out === 0) this.seat.copy(this.object.position);
    this.task = task;
    this.restIn = 1;
    return this.out === 1;
  }
  update(dt: number): void {
    const { object, task, hands } = this;
    if (!object?.parent || !task) return;
    this.restIn -= dt;
    const isWanted = this.restIn > 0 || hands.isHelping;
    this.out = clamp(this.out + (isWanted ? dt : -dt) / HOP_SECONDS, 0, 1);
    hands.pointOf(task.grip, this.place);
    this.place.y += task.grip.radius;
    object.parent.worldToLocal(this.place);
    object.position.lerpVectors(this.seat, this.place, this.out);
    object.position.y += Math.sin(this.out * Math.PI) * 0.45;
    if (this.out === 0) this.task = null;
  }
}
