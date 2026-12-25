import * as THREE from "three";
import { GIANT, type PosedModel } from "../../collapse/smash/giant.ts";
import { approach, smoothstep } from "../../engine/math.ts";
import { MORNING } from "../../story/script.ts";
import type { Ride } from "../ride.ts";

const wait = (seconds: number) => new Promise<void>((done) => setTimeout(done, seconds * 1000));
/** Seconds until somebody says whom it is asking, and until somebody small pulls the cord. */
const PATIENCE = { hint: 7, helps: 14 } as const;
/** Seconds between two friends who answer, after the first has. */
export const ANSWERS = { first: 0.45, apart: 0.35 } as const;
/** What each of them answers with, in the order of the rides, and one that comes from the other end of the line. */
const SOUNDS: readonly ((audio: Ride["services"]["audio"]) => void)[] = [
  (audio) => audio.thump(0.5), (audio) => audio.tock(2), (audio) => audio.squeak(1.2, 0.7), (audio) => audio.boing(0.5, 1.2), (audio) => audio.pop(1), (audio) => audio.tock(5),
  (audio) => audio.bell(0.4), (audio) => audio.squeak(0.8, 0.7), (audio) => audio.rattle(3, 0.3, "glass"), (audio) => audio.pop(1.4), (audio) => audio.tock(7), (audio) => audio.bell(0.5),
];
const GLOWS = { most: 1.6, breath: 2.6 } as const;

/** What the whole railway was built to ask, and it is asked only once. */
export class AskedAndAnswered {
  readonly group = new THREE.Group();
  /** Somebody small, whose arm is all there is to see. */
  private readonly hand: PosedModel<"flat" | "open" | "pinches" | "points" | "thumbUp">;
  /** Seconds since they came to help, or never. */
  private helping = -1;
  private isAsking = false;
  private glow = 0;
  private time = 0;

  static async load(): Promise<AskedAndAnswered> {
    return new AskedAndAnswered(await GIANT.otherHand());
  }
  private constructor(hand: AskedAndAnswered["hand"]) {
    this.hand = hand;
    hand.object.scale.setScalar(HAND.size);
    hand.object.rotation.set(0.35, 0.5, 0);
    this.group.add(hand.object);
    this.group.visible = false;
  }

  /** Done when the last of the friends has a lamp. */
  async play(ride: Ride, friendsAnswer: () => void): Promise<void> {
    const { audio, talk } = ride.services;
    const { hands, slip } = ride;
    const whistle = hands.find("whistle")!;
    slip.print({ what: "DID ANYBODY COME?", joke: "", isClearOfWhistle: true }, [""], false);
    this.isAsking = true;
    hands.breathing = [whistle];
    let isPulled = false;
    const pulled = new Promise<void>((done) => (ride.onWhistle = () => {
      isPulled = true;
      done();
    }));
    void (async () => {
      await Promise.race([pulled, wait(PATIENCE.hint)]);
      if (isPulled) return;
      void talk.say(MORNING.whistle);
      await Promise.race([pulled, wait(PATIENCE.helps - PATIENCE.hint)]);
      if (isPulled) return;
      this.helping = 0;
      await wait(HAND.comesFor);
      if (isPulled) return;
      hands.help({ do: "pull", grip: whistle });
    })();
    await pulled;
    this.isAsking = false;
    hands.breathing = [];
    talk.hush();
    slip.tick(0);
    friendsAnswer();
    // From now on they answer every time.
    ride.onWhistle = friendsAnswer;
    await wait(ANSWERS.first);
    for (const [i, sound] of SOUNDS.entries()) {
      sound(audio);
      if (i === SOUNDS.length - 4) audio.toot(0.7, 1);
      await wait(ANSWERS.apart);
    }
    slip.takeOff(true);
    await wait(0.8);
  }
  /** A small light on the cord, for as long as it is being asked. */
  update(ride: Ride, dt: number): void {
    this.time += dt;
    this.glow = approach(this.glow, this.isAsking ? 1 : 0, 3, dt);
    this.help(ride, dt);
    const [light] = ride.borrowedLights;
    light.intensity = this.glow < 0.01 ? 0 : this.glow * GLOWS.most * (ride.services.gfx.reducedMotion ? 1 : 0.8 + 0.2 * Math.sin((this.time / GLOWS.breath) * Math.PI * 2));
    if (light.intensity === 0) return;
    light.color.set("#ffd27a");
    ride.hands.pointOf(ride.hands.find("whistle")!, light.position).add(BESIDE);
  }
  /** In from the front, on to the cord, and out again. */
  private help(ride: Ride, dt: number): void {
    this.group.visible = this.helping >= 0 && this.helping < HAND.goes + HAND.comesFor;
    if (!this.group.visible) return;
    this.helping += dt;
    const { hand, helping } = this;
    const away = 1 - smoothstep(0, HAND.comesFor, helping) + smoothstep(HAND.goes, HAND.goes + HAND.comesFor, helping);
    hand.blend("open", "pinches", smoothstep(HAND.comesFor * 0.7, HAND.comesFor, helping) * (1 - smoothstep(HAND.goes - 0.1, HAND.goes + 0.1, helping)));
    ride.hands.pointOf(ride.hands.find("whistle")!, hand.object.position).add(AT_CORD).addScaledVector(COMES_FROM, away);
  }
  dispose(): void {
    this.hand.dispose();
    this.group.removeFromParent();
  }
}
/** Metres of a hand that is a hundred times too big for a cord, and seconds. */
const HAND = { size: 0.085, comesFor: 0.6, goes: 1.9 } as const;
const AT_CORD = new THREE.Vector3(-0.09, 0.05, -0.15);
const COMES_FROM = new THREE.Vector3(-0.35, -0.25, -0.7);
const BESIDE = new THREE.Vector3(-0.05, 0.18, 0.16);
