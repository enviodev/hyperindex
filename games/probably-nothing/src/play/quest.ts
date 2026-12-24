import * as THREE from "three";
import { clamp } from "../engine/math.ts";
import type { Ride } from "../ride/ride.ts";
import type { Line } from "../story/script.ts";
import type { Talk } from "../story/talk.ts";
import { HALL_LENGTH } from "../world/hall-light.ts";
import type { Hands, Task } from "./hands.ts";

/** What there is to do next, for the duck and for a game that plays itself. Points are in line space. */
export type Act =
  | { do: "shine"; at: THREE.Vector3 }
  | Task
  /** Nothing, and no help comes. */
  | { do: "wait" };
export interface Step {
  id: string;
  /** Said plainly to somebody who is stuck. */
  hint: Line | null;
  isDone(): boolean;
  act(): Act;
  begin?(): void;
}
/** What a job may lean on. Tests fake this. */
export interface Stage {
  hands: Hands;
  talk: Talk;
  /** Multiplied with the speed of the wagon, by whoever is holding it back: 0 stops it. */
  brakes: Map<string, number>;
}
export interface Job {
  id: string;
  /** The halls that are kept clear for it, both included. */
  claims: [from: number, to: number];
  /** Where the wagon stands still, in line space: `-10.5 * HALL_LENGTH` is the middle of hall 10. Null: it rolls. */
  stopAt: number | null;
  /** Halls whose lines may still be playing when it starts. */
  opening?: number[];
  slip: string;
  steps: Step[];
  ending: Line | null;
  load(ride: Ride): Promise<void>;
  /** Every frame, before it starts and after it ends too. */
  update(dt: number): void;
  dispose(): void;
}
/** Kept between visits. */
interface Remembers {
  data: { catchRadius: number; byHand: string[] };
  write(): void;
}

// Seconds that nobody has touched anything.
const WIGGLE_AT = 12;
const HINT_AT = 22;
const HELP_AT = 30;
const HELP_EVERY = 2;
const ROLL_ON_IDLE = 44;
/** Seconds the wagon has stood there, whatever anybody is doing. */
const ROLL_ON = 118;
/** A slip waits this long for whoever is still talking. */
const PATIENCE = 1.5;
const HOP_SECONDS = 0.4;

/** What to do for somebody who has touched nothing for this long. */
export const helpFor = (idle: number, act: Act["do"]): "nothing" | "wiggle" | "hint" | "help" =>
  idle < WIGGLE_AT ? "nothing" : idle < HINT_AT ? (act === "wait" ? "nothing" : "wiggle") : idle < HELP_AT || act === "wait" ? "hint" : "help";

/** Whether the wagon goes on with the job undone. Never while a hand is full. */
export const rollsOn = ({ idle, stood, wasTouched, isHolding }: { idle: number; stood: number; wasTouched: boolean; isHolding: boolean }): boolean =>
  !isHolding && (idle >= ROLL_ON_IDLE || stood >= (wasTouched ? ROLL_ON : ROLL_ON_IDLE));

/** The jobs of a ride, one after the other: where to stop, what comes next, and help for whoever is stuck. */
export class Quests {
  /** Jobs in which the player did something themselves. */
  readonly byHand = new Set<string>();
  onFinished: ((job: Job, byHand: boolean) => void) | null = null;
  private readonly stage: Stage;
  private readonly wagon: { readonly z: number };
  private readonly jobs: Job[];
  private readonly duck: Helper;
  private next = 0;
  private active: { job: Job; index: number; touchesBefore: number; touchesAtStep: number } | null = null;
  private stood = 0;
  private idle = 0;
  private hasSlip = false;
  private hinted = false;
  private wiggleIn = 0;
  private helpIn = 0;

  constructor({ stage, wagon, jobs, remembers }: { stage: Stage; wagon: { readonly z: number }; jobs: Job[]; remembers?: Remembers }) {
    this.stage = stage;
    this.wagon = wagon;
    this.jobs = jobs;
    this.duck = new Helper(stage.hands);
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
    return this.active && { job: this.active.job, step: this.active.job.steps[this.active.index]! };
  }
  /** Where the wagon stands still next, long before it gets there. Null: nowhere. */
  get stopAt(): number | null {
    return this.jobs.slice(this.next).find(({ stopAt }) => stopAt !== null)?.stopAt ?? null;
  }
  /** Where the lamp is parked while the hand is full. Null: it follows the pointer. */
  get lightAt(): THREE.Vector3 | null {
    const { held } = this.stage.hands;
    if (!held) return null;
    const act = this.current?.step.act();
    if (act?.do === "carry" && held.verb === "carry" && held.sockets.includes(act.to)) return act.to.on.localToWorld(act.to.at.clone());
    return new THREE.Vector3(0, 1.4, this.wagon.z - 3.5);
  }
  /** Whoever helps, from where she sits. Null: things move by themselves. */
  set helper(object: THREE.Object3D | null) {
    this.duck.sitsOn(object);
  }

  /** Call it after `hands.update`. */
  update(dt: number): void {
    for (const job of this.jobs) job.update(dt);
    this.duck.update(dt);
    const { z } = this.wagon;
    const hall = -z / HALL_LENGTH;
    if (!this.active) this.start(hall);
    if (!this.active) return;
    this.advance();
    if (!this.active) return;
    const { job } = this.active;
    if (hall >= job.claims[1] + 1) return this.finish(false);
    if (job.stopAt !== null && z > job.stopAt + 0.1) return;
    this.wait(dt);
  }

  private start(hall: number): void {
    while (this.jobs[this.next] && hall >= this.jobs[this.next]!.claims[1] + 1) this.next++;
    const job = this.jobs[this.next];
    if (!job || hall < job.claims[0]) return;
    const { touches } = this.stage.hands;
    this.active = { job, index: 0, touchesBefore: touches, touchesAtStep: touches };
    this.stood = this.idle = 0;
    this.hasSlip = false;
    this.beginStep();
  }
  private beginStep(): void {
    this.hinted = false;
    this.wiggleIn = 0;
    this.current?.step.begin?.();
  }
  private advance(): void {
    const { hands } = this.stage;
    while (this.active && this.current!.step.isDone()) {
      const { active } = this;
      if (hands.touches > active.touchesAtStep) this.byHand.add(active.job.id);
      active.touchesAtStep = hands.touches;
      if (++active.index >= active.job.steps.length) return this.finish(true);
      this.beginStep();
    }
  }
  private finish(says: boolean): void {
    const { job } = this.active!;
    this.active = null;
    this.next++;
    this.onFinished?.(job, this.byHand.has(job.id));
    if (says && job.ending) void this.stage.talk.say([job.ending]);
  }

  /** Standing there, or rolling along with it. */
  private wait(dt: number): void {
    const { hands, talk } = this.stage;
    const { job, step } = this.current!;
    this.stood += dt;
    if (!this.hasSlip) {
      if (talk.busy && (job.opening || this.stood < PATIENCE)) return;
      this.hasSlip = true;
      talk.printer?.print("TO DO", job.slip);
    }
    this.idle = hands.untouchedFor === 0 || hands.held ? 0 : this.idle + dt;
    const wasTouched = hands.touches > this.active!.touchesBefore;
    if (job.stopAt !== null && rollsOn({ idle: this.idle, stood: this.stood, wasTouched, isHolding: hands.held !== null })) return this.finish(true);

    const act = step.act();
    const help = helpFor(this.idle, act.do);
    if (help !== "help") this.helpIn = 0;
    if (help === "nothing" || hands.held) return;
    this.wiggleIn -= dt;
    if (this.wiggleIn <= 0 && "grip" in act && !hands.isHelping) {
      this.wiggleIn = 3;
      hands.wiggle(act.grip);
    }
    if (help !== "wiggle" && !this.hinted) {
      this.hinted = true;
      if (step.hint) void talk.say([step.hint]);
    }
    if (help !== "help" || act.do === "wait") return;
    if (act.do === "shine") return hands.shineAt(act.at, dt);
    this.helpIn -= dt;
    if (this.helpIn > 0 || hands.isHelping || !this.duck.goTo(act)) return;
    this.helpIn = HELP_EVERY;
    hands.help(act);
  }
}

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
