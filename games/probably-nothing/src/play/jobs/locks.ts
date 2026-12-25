import * as THREE from "three";
import { approach } from "../../engine/math.ts";
import { FONTS } from "../../engine/text.ts";
import type { Actor } from "../../life/life.ts";
import type { Kind } from "../../life/kinds.ts";
import type { Ride } from "../../ride/ride.ts";
import { otherColor, Visitors } from "../../ride/visitors.ts";
import { BUN_IS_BACK, JOB_LINES, YOU_HAVE_MET } from "../../story/job-lines.ts";
import { PAGES } from "../../story/pages.ts";
import type { Line } from "../../story/script.ts";
import { HALL_LENGTH } from "../../world/hall-light.ts";
import { board, cord, Label, PAINT, put, scrapWithPictures, turned, Workbench } from "../../world/workshop.ts";
import type { Grip } from "../hands.ts";
import { LatchShed } from "../machines.ts";
import type { Job, Quests, Step } from "../quest.ts";

const ID = "locks-whistle";
const HALL = 19;
const STOP_AT = -(HALL * HALL_LENGTH + 3.4);
/** Metres before the stop at which the wheel comes off. */
const BREAKS_AT = 1.2;

/** How many have come, all told, once each call has been answered. */
const CAME = [0, 1, 6, 40] as const;
const CALLS = CAME.length - 1;
/** Seconds until there is something to do: the wheel has rolled away, and then each answer has been seen. */
const LOOKS_FOR = [2, 2.5, 2.8] as const;
/** Seconds after the second call that somebody says who they are. */
const FRIENDS_ARE_SEEN = 1.7;
/** Seconds after the last call. */
const LIFT = { doors: 1.2, bun: 1.8, speaks: 2, together: 3, on: 3.3, aside: 4.6, over: 6 } as const;
/** Metres ahead of the stop, within reach of whoever sits there. */
const SHED_AHEAD = 3.75;
/** Seconds from the edge of the dark to a latch. */
const GETS_HOLD_AFTER = 1.1;
/** Each of the halls ahead comes on this long after the one before it. */
const HALL_EVERY = 0.45;
const HALLS_LIT = 4;

export const helpersAfter = (calls: number): number => CAME[Math.min(calls, CALLS)] ?? 0;

/** How many others are here. Before the whistle there is only the one who reads. */
export function helpersIn({ current }: Pick<Quests, "current">, hall: number): number {
  if (hall < HALL) return 0;
  return helpersAfter(current?.job.id === ID ? current.job.steps.indexOf(current.step) : CALLS);
}

interface Helper {
  kind: Kind;
  /** Metres to the right of the line, and ahead of the stop. */
  at: readonly [x: number, ahead: number];
  /** Where they come out of the dark, counted the same way. */
  from: readonly [x: number, ahead: number];
  /** Seconds after the call that they answer. */
  answers: number;
}
/** He comes from behind, past the wagon, and gets hold of the first latch. */
const NONCE: Helper = { kind: "mender", at: [1.22, 3.3], from: [1.72, 0], answers: 0.7 };
/** One from each of the rides before, who has met you. */
const FRIENDS: readonly Helper[] = [
  { kind: "postie", at: [-1.22, 3.3], from: [-1.8, -0.5], answers: 0.5 },
  { kind: "stallholder", at: [1.62, 3.1], from: [1.8, -1], answers: 0.8 },
  { kind: "stoker", at: [-1.62, 3.0], from: [-1.8, -1], answers: 1.1 },
  { kind: "queuer", at: [1.42, 2.5], from: [1.8, -1.5], answers: 1.35 },
  { kind: "porter", at: [-1.44, 2.4], from: [-1.8, -1.5], answers: 1.6 },
];
const CROWD_KINDS: readonly Kind[] = ["queuer", "sweeper", "lamplighter", "queuer", "stallholder", "queuer"];
/** Behind the doors, on both sides of the line and on the line itself. */
const CROWD: readonly Helper[] = Array.from({ length: 14 }, (_, i) => {
  const lane = [-1, 0, 1][i % 3]!;
  const row = Math.floor(i / 3);
  const ahead = 5.5 + row * 1.25 + (lane === 0 ? 0.7 : lane * 0.25);
  return { kind: CROWD_KINDS[i % CROWD_KINDS.length]!, at: [lane === 0 ? (row % 2 ? 0.3 : -0.25) : lane * (1.3 + (row % 2) * 0.35), ahead], from: [lane * 1.42, ahead + 5], answers: 0.35 + i * 0.11 };
});
/** Where they stand once the wagon has its wheel. Nobody stays in its way. */
const asideOf = ({ at: [x, ahead] }: Helper): readonly [x: number, ahead: number] => (Math.abs(x) < 0.9 ? [Math.sign(x) * 1.5, ahead] : [x, ahead]);
const HELPERS: readonly (readonly Helper[])[] = [[], [NONCE], FRIENDS, CROWD];
/** Further down the line they are only lights. */
const LIGHTS = CAME[3] - CAME[2] - CROWD.length;

const COLORS = { whistle: "#ffb866", lamp: "#ffb35c" } as const;
const GLOW = { whistle: 0.9, few: [1.6, 2.4, 3.6], many: 13 } as const;

/** The wheel is off, the new one is behind six latches, and nobody has six hands. */
class Whistle implements Job {
  readonly id = ID;
  readonly claims: [number, number] = [HALL - 1, HALL];
  readonly stopAt = STOP_AT;
  readonly slip = JOB_LINES[ID].slip;
  readonly certificate = JOB_LINES[ID].certificate;
  readonly ending: Line = ["gm9", PAGES.locks!.so];
  readonly steps: Step[] = [
    ...[1, 2, 3].map((call): Step => ({
      id: `call-${call}`,
      tick: String(call),
      isDone: () => this.calls >= call,
      act: () => (this.canCall ? { do: "pull", grip: this.whistle } : { do: "wait" }),
    })),
    { id: "see", hint: null, isDone: () => (this.since[CALLS] ?? 0) > LIFT.over, act: () => ({ do: "wait" }) },
  ];
  private ride!: Ride;
  private whistle!: Grip;
  private brake!: Grip;
  private chair!: THREE.Group;
  private actors: readonly (readonly Actor[])[] = [];
  private shed!: LatchShed;
  private readonly lights = new Visitors(LIGHTS);
  /** Seconds since the wheel came off, and then since each call. A call may come before the last one has been answered. */
  private readonly since: number[] = [];
  private hasLeft = false;
  /** Where the lamps of whoever has come are. */
  private readonly between = new THREE.Vector3();

  async load(ride: Ride): Promise<void> {
    this.ride = ride;
    this.whistle = ride.hands.find("whistle")!;
    this.brake = ride.hands.find("brake")!;
    ride.onWhistle = () => this.call();
    this.actors = HELPERS.map((helpers) => helpers.map(({ kind }) => {
      const actor = ride.life.cast(kind, ["lamp"]);
      actor.hold("lamp");
      return actor;
    }));
    this.chair = await emptyChair();
    this.chair.position.set(-2.05, 0.03, STOP_AT - 6.3);
    this.chair.rotation.y = 0.5;
    this.shed = await LatchShed.load(ride.services.audio);
    this.shed.group.position.z = STOP_AT - SHED_AHEAD;
    for (const grip of this.shed.grips) ride.hands.add(grip);
    ride.scene.add(this.chair, this.lights.mesh, this.shed.group);
  }
  /** Nobody is on the way, so there is somebody left to ask. */
  private get canCall(): boolean {
    return (this.since.at(-1) ?? 0) > (LOOKS_FOR[this.calls] ?? Infinity);
  }
  /** The wagon stands there without its wheel, or is just being given one. */
  private get isHere(): boolean {
    return this.isCurrent && this.since.length > 0;
  }
  private get calls(): number {
    return Math.max(0, this.since.length - 1);
  }
  private get isCurrent(): boolean {
    return this.ride.quests.current?.job.id === ID;
  }

  private call(): void {
    if (this.since.length === 0 || this.calls === CALLS || !this.isCurrent) return;
    this.since.push(0);
    if (this.calls === CALLS) this.ride.services.audio.play("together");
  }
  leave(): void {
    const { ride } = this;
    for (const [call, helpers] of HELPERS.entries()) for (const i of helpers.keys()) this.stand(call, i);
    this.addLights(0);
    for (let i = 0; i < HALLS_LIT; i++) this.lightHall(i);
    this.hasLeft = true;
    this.shed.finish();
    ride.charge = 1;
    ride.damage.putOn();
  }
  private stand(call: number, i: number): void {
    const [x, ahead] = asideOf(HELPERS[call]![i]!);
    const actor = this.actors[call]![i]!;
    actor.put(new THREE.Vector3(x, 0, STOP_AT - ahead));
    actor.do("wave");
  }
  /** `behind` is how far they still have to come, in metres. */
  private addLights(behind: number): void {
    for (let i = 0; i < LIGHTS; i++) {
      const goal = STOP_AT - 17 - i * 1.35;
      this.lights.add((i % 2 ? 1 : -1) * (1.35 + (i % 3) * 0.2), 0.95 + (i % 4) * 0.12, goal - behind, goal, 4 + (i % 3), otherColor(i));
    }
  }
  private lightHall(i: number): void {
    const { tunnel } = this.ride;
    const hall = tunnel.halls[HALL + i];
    if (hall) tunnel.switchOn(hall, otherColor(i * 3), 1.6);
  }

  update(dt: number): void {
    const { ride } = this;
    if (this.since.length === 0 && this.isCurrent && ride.z - STOP_AT < BREAKS_AT) {
      this.since.push(0);
      ride.damage.lose({ standsAt: STOP_AT, waits: true });
      ride.services.audio.gateMusic(0, 0.8);
      for (const hall of ride.tunnel.halls.slice(HALL - 2, HALL + HALLS_LIT)) if (hall.lit) ride.tunnel.switchOff(hall);
    } else if (!this.hasLeft) for (const [call, before] of this.since.entries()) {
      const now = (this.since[call] = before + dt);
      if (call > 0) this.answer(call, (moment) => before <= moment && now > moment);
    }
    if (this.isHere && this.calls < CALLS && this.since[0]! > LOOKS_FOR[0]) this.shed.open();
    this.shed.update(dt);
    // In an upright picture it stands right beside the whistle, and there is nothing to stop.
    this.brake.enabled = !this.isHere;
    this.lights.update(dt, ride.camera);
    this.shine(dt);
  }
  private answer(call: number, at: (moment: number) => boolean): void {
    const { ride } = this;
    const { audio, talk } = ride.services;
    for (const [i, { from: [x, ahead], at: [goalX, goalAhead], answers }] of HELPERS[call]!.entries()) {
      if (!at(answers)) continue;
      const actor = this.actors[call]![i]!;
      actor.put(new THREE.Vector3(x, 0, STOP_AT - ahead));
      actor.go(new THREE.Vector3(goalX, 0, STOP_AT - goalAhead), "run");
      // Everybody has their own whistle, and none of them is as near as yours. A crowd is only heard as footsteps and lamps.
      if (call < CALLS || i % 4 === 0) audio.toot(0.8, 0.3 + ((i * 0.23) % 0.5));
      audio.tock(i);
    }
    if (call < CALLS) for (const { answers } of HELPERS[call]!) if (at(answers + GETS_HOLD_AFTER)) this.shed.hold();
    if (call === 1 && at(NONCE.answers + 0.2)) void talk.say([JOB_LINES[ID].said]);
    if (call === 2 && at(FRIENDS_ARE_SEEN)) void talk.say([YOU_HAVE_MET]);
    if (call < CALLS) return;
    if (at(0.2)) {
      this.addLights(9);
      audio.gateMusic(0.6, 1.5);
    }
    for (let i = 0; i < HALLS_LIT; i++) if (at(0.4 + i * HALL_EVERY)) this.lightHall(i);
    if (at(LIFT.doors)) this.shed.openDoors();
    if (at(LIFT.bun)) ride.damage.sendMend();
    if (at(LIFT.speaks)) void talk.say([BUN_IS_BACK]);
    if (at(LIFT.together)) for (const actor of this.actors.flat()) actor.do("wave");
    if (at(LIFT.on)) ride.damage.putOn();
    if (at(LIFT.aside)) for (const [group, helpers] of HELPERS.entries()) for (const [i, helper] of helpers.entries()) {
      const [x, ahead] = asideOf(helper);
      this.actors[group]![i]!.go(new THREE.Vector3(x, 0, STOP_AT - ahead), "trot");
    }
  }

  /** A small light on the whistle, and one that is whoever has come. The lamp on the wagon goes down with it, and is filled up again by everybody. */
  private shine(dt: number): void {
    const { ride, calls, isHere } = this;
    const [onWhistle, lamps] = ride.borrowedLights;
    if (isHere) ride.charge = approach(ride.charge, calls === CALLS ? 1 : calls === 0 ? 0 : 0.03 + calls * 0.05, 2, dt);
    const dim = (light: THREE.PointLight, wanted: number, rate: number) => (light.intensity = wanted === 0 && light.intensity < 0.01 ? 0 : approach(light.intensity, wanted, rate, dt));
    if (isHere) {
      onWhistle.color.set(COLORS.whistle);
      ride.hands.pointOf(this.whistle, onWhistle.position).add(TO_THE_SIDE);
      lamps.color.set(COLORS.lamp);
      // In front of the doors, and then behind them, where everybody is.
      this.between.set(0, 1.5, STOP_AT - (calls < CALLS || this.since[CALLS]! < LIFT.doors ? 2.3 : 5.4));
      lamps.position.lerp(this.between, calls === 0 ? 1 : 1 - Math.exp(-4 * dt));
    }
    dim(onWhistle, isHere && calls < CALLS ? GLOW.whistle : 0, 3);
    dim(lamps, !isHere ? 0 : GLOW.few[calls] ?? GLOW.many, 2.2);
  }

  dispose(): void {
    this.ride.onWhistle = null;
    scrapWithPictures(this.chair);
    this.shed.dispose();
    this.lights.dispose();
  }
}
const TO_THE_SIDE = new THREE.Vector3(-0.05, 0.18, 0.16);

/** Somebody has made it for whoever is in charge. Nobody has ever sat on it. */
async function emptyChair(): Promise<THREE.Group> {
  const bench = new Workbench("empty chair");
  const add = (width: number, height: number, depth: number, x: number, y: number, z: number, color: string) => bench.add("paint", put(board(width, height, depth, 0.025), x, y, z), color, 0.8);
  add(0.74, 0.1, 0.62, 0, 0.5, 0, PAINT.red);
  add(0.74, 0.92, 0.08, 0, 0.98, -0.28, PAINT.yellow);
  for (const x of [-0.34, 0.34]) {
    add(0.08, 0.48, 0.58, x, 0.24, 0, PAINT.yellow);
    add(0.1, 0.08, 0.5, x, 0.74, 0, PAINT.red);
    bench.add("paint", put(turned(0.001, 0.09, 0.16, 20, 0), x, 1.52, -0.28), PAINT.yellow, 0.5);
  }
  bench.add("paint", put(turned(0.001, 0.12, 0.22, 20, 0), 0, 1.55, -0.28), PAINT.yellow, 0.5);
  // A cobweb, from the arm to the back.
  for (let i = 1; i < 5; i++) bench.add("matt", cord([[0.34 - i * 0.075, 0.79, -0.23], [0.3 - i * 0.05, 0.8 + i * 0.05, -0.16], [0.34, 0.79 + i * 0.08, -0.23 + 0.005 * i]], 0.003, 10), "#efe9dc");
  const chair = await bench.glue();
  const label = new Label([{ text: "WHOEVER'S", size: 92, font: FONTS.hand, weight: 400 }, { text: "IN CHARGE", size: 92, font: FONTS.hand, weight: 400 }], 0.56, 0.26, { background: "#fbf0d4", ink: "#33271d" }, 0.2);
  label.mesh.position.set(0, 1.16, -0.235);
  label.mesh.rotation.z = -0.04;
  return chair.add(label.mesh);
}

export const jobs: (() => Job)[] = [() => new Whistle()];
