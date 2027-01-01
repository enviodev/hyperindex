import * as THREE from "three";
import { approach } from "../../engine/math.ts";
import { MORNING } from "../../story/script.ts";
import type { Ride } from "../ride.ts";
import type { Waits } from "../waits.ts";

/** Seconds until somebody says whom it is asking, and until GM-9 has it pulled. */
const PATIENCE = { hint: 3.5, helps: 9 } as const;
/** Seconds between two friends who answer, after the first has. */
export const ANSWERS = { first: 0.45, apart: 0.35 } as const;
/** What each of them answers with, in the order of `FRIENDS`, and one that comes from the other end of the line. */
const SOUNDS: readonly ((audio: Ride["services"]["audio"]) => void)[] = [
  (audio) => audio.thump(0.5), (audio) => audio.squeak(1.2, 0.7), (audio) => audio.pop(1), (audio) => audio.tock(5), (audio) => audio.boing(0.5, 1.2), (audio) => audio.bell(0.4),
];
const GLOWS = { most: 1.6, breath: 2.6 } as const;

/** What the whole railway was built to ask, and it is asked only once. */
export class AskedAndAnswered {
  private readonly waits: Waits;
  private isAsking = false;
  private glow = 0;
  private time = 0;

  /** Told when somebody has pulled the whistle. */
  onAnswer: () => void = () => {};

  constructor(waits: Waits) {
    this.waits = waits;
  }

  /** Done when the whistle has been pulled. */
  async ask(ride: Ride): Promise<void> {
    const { talk } = ride.services;
    const { hands, slip } = ride;
    const whistle = hands.find("whistle")!;
    slip.print({ what: "DID ANYBODY COME?", isClearOfWhistle: true }, [""], false);
    this.isAsking = true;
    hands.breathing = [whistle];
    let isPulled = false;
    const pulled = new Promise<void>((done) => (ride.onWhistle = () => {
      isPulled = true;
      done();
    }));
    void (async () => {
      await Promise.race([pulled, this.waits.wait(PATIENCE.hint)]);
      if (isPulled) return;
      void talk.say(MORNING.whistle);
      await Promise.race([pulled, this.waits.wait(PATIENCE.helps - PATIENCE.hint)]);
      if (isPulled) return;
      await talk.say(MORNING.pullsIt);
      if (isPulled) return;
      hands.help({ do: "pull", grip: whistle });
    })();
    await pulled;
    this.isAsking = false;
    hands.breathing = [];
    talk.hush();
    slip.tick(0);
    this.onAnswer();
    // From now on they answer every time.
    ride.onWhistle = () => this.onAnswer();
  }
  /** Done when the last of the friends has a lamp. */
  async answer({ slip, services: { audio } }: Ride): Promise<void> {
    await this.waits.wait(ANSWERS.first);
    for (const [i, sound] of SOUNDS.entries()) {
      sound(audio);
      if (i === SOUNDS.length - 2) audio.toot(0.7, 1);
      await this.waits.wait(ANSWERS.apart);
    }
    slip.takeOff(true);
  }
  /** A small light on the cord, for as long as it is being asked. */
  update(ride: Ride, dt: number): void {
    this.time += dt;
    this.glow = approach(this.glow, this.isAsking ? 1 : 0, 3, dt);
    const [light] = ride.borrowedLights;
    light.intensity = this.glow < 0.01 ? 0 : this.glow * GLOWS.most * (ride.services.gfx.reducedMotion ? 1 : 0.8 + 0.2 * Math.sin((this.time / GLOWS.breath) * Math.PI * 2));
    if (light.intensity === 0) return;
    light.color.set("#ffd27a");
    ride.hands.pointOf(ride.hands.find("whistle")!, light.position).add(BESIDE);
  }
}
const BESIDE = new THREE.Vector3(-0.05, 0.18, 0.16);
