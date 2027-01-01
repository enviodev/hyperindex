import * as THREE from "three";
import { approach } from "../../engine/math.ts";
import type { Ride } from "../../ride/ride.ts";
import { JOB_LINES, type JobWords } from "../../story/job-lines.ts";
import { type PageId, PAGES } from "../../story/pages.ts";
import type { Line } from "../../story/script.ts";
import { HALL_LENGTH } from "../../world/hall-light.ts";
import { type Machine, Tray } from "../machines.ts";
import type { Job, Step } from "../quest.ts";

/** Far enough into its hall that the note stands beside the tray, and the lamp hangs over it. */
const INTO_HALL = 3.4;
/** The tray is on its way down before the wagon has stopped. */
export const COMES_DOWN_FROM = 13;
const LAMP = { working: 1.6, done: 3, over: new THREE.Vector3(0, 1.1, 0.75) };

/** Everything stands as if it were done, in silence. */
type Finishes = Machine & { finish(): void; applaud?(): void };

/** A job that is one machine on the tray: it comes down as the wagon stops, and goes up when the job is over. */
export abstract class OnTray<M extends Finishes> implements Job {
  readonly id: string;
  readonly claims: [number, number];
  readonly stopAt: number;
  abstract readonly why: string;
  abstract readonly slip: Job["slip"];
  abstract readonly ending: Line | null;
  abstract readonly steps: Step[];
  protected readonly hall: number;
  protected ride!: Ride;
  protected machine!: M;
  private readonly trayWords: string;
  private tray!: Tray;
  private hasArrived = false;
  private isLeaving = false;

  /** `intoHall` is for a note that has found its place further in. */
  constructor({ id, hall, trayWords, intoHall = INTO_HALL }: { id: string; hall: number; trayWords: string; intoHall?: number }) {
    this.id = id;
    this.hall = hall;
    this.trayWords = trayWords;
    this.claims = [Math.max(0, hall - 1), hall];
    this.stopAt = -(hall * HALL_LENGTH + intoHall);
  }
  protected abstract build(ride: Ride): Promise<M>;
  /** The tray begins to come down. */
  protected arrive(): void {}
  /** The wagon stands, and the tray hangs still. Called every frame from then on. */
  protected abstract open(): void;
  /** Whether the lamp may be glad. */
  protected abstract get isDone(): boolean;
  protected get lampLevel(): number {
    return this.isDone ? LAMP.done : LAMP.working;
  }

  async load(ride: Ride): Promise<void> {
    this.ride = ride;
    [this.tray, this.machine] = await Promise.all([Tray.load(ride.services.audio, this.trayWords), this.build(ride)]);
    this.tray.top.add(this.machine.group);
    ride.scene.add(this.tray.group);
    for (const grip of this.machine.grips) ride.hands.add(grip);
  }
  leave(): void {
    this.machine.finish();
  }
  applaud(): void {
    this.machine.applaud?.();
  }
  update(dt: number): void {
    const { ride, tray, machine, stopAt } = this;
    // Whoever has come back to a place further on has nothing to do here.
    if (!this.hasArrived && ride.z - stopAt < COMES_DOWN_FROM && ride.z > stopAt - 1) {
      this.hasArrived = true;
      tray.arrive(stopAt);
      this.arrive();
    }
    tray.update(dt);
    // Nothing on it moves while nobody can see it.
    if (!tray.isAway) machine.update(dt);
    const isCurrent = ride.quests.current?.job === this;
    if (isCurrent && ride.isStanding && tray.isDown) this.open();
    if (this.hasArrived && !isCurrent && ride.z <= stopAt + 0.1 && !tray.isAway && !this.isLeaving) {
      this.isLeaving = true;
      tray.leave();
      for (const grip of machine.grips) grip.enabled = false;
    }
    this.shine(dt);
  }
  /** One small warm lamp over the tray, which is glad once it is done. */
  private shine(dt: number): void {
    if (!this.hasArrived) return;
    const [lamp] = this.ride.borrowedLights;
    lamp.color.set("#ffc27a");
    lamp.intensity = this.isLeaving && lamp.intensity < 0.01 ? 0 : approach(lamp.intensity, this.isLeaving ? 0 : this.lampLevel, 2.2, dt);
    this.tray.top.getWorldPosition(lamp.position).add(LAMP.over);
  }
  dispose(): void {
    this.tray.dispose();
    this.machine.dispose();
  }
}

/** One of the rides of the whole story, with its words from there. */
export abstract class TrayJob<M extends Finishes> extends OnTray<M> {
  readonly why: string;
  readonly slip: Job["slip"];
  readonly evidence?: Job["evidence"];
  readonly ending: Line;
  constructor({ page, ...where }: { id: keyof typeof JOB_LINES; page: PageId; hall: number; trayWords: string; intoHall?: number }) {
    super(where);
    const words: JobWords = JOB_LINES[where.id];
    this.why = words.why;
    this.slip = words.slip;
    if (words.evidence) this.evidence = { number: words.evidence, found: PAGES[page]!.found! };
    this.ending = ["gm9", PAGES[page]!.so];
  }
}
