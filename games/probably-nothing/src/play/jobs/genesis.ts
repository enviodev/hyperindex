import * as THREE from "three";
import { approach } from "../../engine/math.ts";
import type { Ride } from "../../ride/ride.ts";
import { JOB_LINES } from "../../story/job-lines.ts";
import { PAGES } from "../../story/pages.ts";
import type { Line } from "../../story/script.ts";
import { HALL_LENGTH } from "../../world/hall-light.ts";
import { StampChain, stampsOf, Tray } from "../machines.ts";
import type { Job, Step } from "../quest.ts";

const HALL = 10;
/** Blocks in the rack, with the hall in the middle of them. */
const BLOCKS = 5;
/** Far enough into the hall that its note stands beside the tray, and its lamp hangs over it. */
const STOP_AT = -(HALL * HALL_LENGTH + 3.4);
/** The tray is on its way down before the wagon has stopped. */
const COMES_DOWN_FROM = 13;
const GLOW = { train: 0.7, working: 1.6, done: 3 };

/** Five blocks in a row, each with half of the picture that the next one finishes. Then a rat pulls at an old one. */
class Blocks implements Job {
  readonly id = "genesis-blocks";
  readonly claims: [number, number] = [HALL - 1, HALL];
  readonly stopAt = STOP_AT;
  readonly slip = JOB_LINES[this.id].slip;
  readonly ending: Line = ["gm9", PAGES.genesis!.so];
  readonly steps: Step[] = [
    ...[1, 2, 3].map((count): Step => ({
      id: `block-${count}`,
      tick: String(count),
      isDone: () => this.chain.done >= count,
      act: () => {
        const { next } = this.chain;
        return next ? { do: "carry", grip: next.grip, to: next.to } : { do: "wait" };
      },
    })),
    { id: "see", isDone: () => this.chain.state === "settled", act: () => ({ do: "wait" }) },
  ];
  private ride!: Ride;
  private tray!: Tray;
  private chain!: StampChain;
  private hasArrived = false;
  private isLeaving = false;

  async load(ride: Ride): Promise<void> {
    this.ride = ride;
    const { audio } = ride.services;
    const first = HALL - (BLOCKS - 1) / 2;
    const hashes = ride.tunnel.halls.slice(first - 1, first + BLOCKS).map(({ data }) => data.hash);
    [this.tray, this.chain] = await Promise.all([Tray.load(audio, "mind the glue"), StampChain.load(audio, stampsOf(hashes))]);
    this.tray.top.add(this.chain.group);
    ride.scene.add(this.tray.group);
    for (const grip of this.chain.grips) ride.hands.add(grip);
  }
  leave(): void {
    this.chain.finish();
  }

  update(dt: number): void {
    const { ride, tray, chain } = this;
    if (!this.hasArrived && ride.z - STOP_AT < COMES_DOWN_FROM) {
      this.hasArrived = true;
      tray.arrive(STOP_AT);
    }
    tray.update(dt);
    chain.update(dt);
    if (ride.isStanding && tray.isDown && ride.quests.current?.job === this) chain.open();
    if (chain.state === "built" && chain.isLit) chain.pull();
    if (this.hasArrived && ride.quests.current?.job !== this && ride.z <= STOP_AT + 0.1 && !tray.isAway && !this.isLeaving) {
      this.isLeaving = true;
      tray.leave();
    }
    this.shine(dt);
  }

  /** The light that runs through the blocks, and a lamp over the tray that is glad once they are in. */
  private shine(dt: number): void {
    const { chain, tray } = this;
    const [train, glad] = this.ride.borrowedLights;
    if (!this.hasArrived) return;
    const wanted = this.isLeaving ? 0 : chain.state === "building" ? GLOW.working : GLOW.done;
    train.color.set("#ffb65a");
    glad.color.set("#ffc27a");
    glad.intensity = this.isLeaving && glad.intensity < 0.01 ? 0 : approach(glad.intensity, wanted, 2.2, dt);
    tray.top.getWorldPosition(glad.position).add(new THREE.Vector3(0, 1.1, 0.75));
    train.intensity = chain.light === null ? 0 : approach(train.intensity, GLOW.train, 12, dt);
    if (chain.light !== null) chain.group.localToWorld(chain.lightAt(train.position));
  }
  dispose(): void {
    this.tray.dispose();
    this.chain.dispose();
  }
}

export const jobs: (() => Job)[] = [() => new Blocks()];
