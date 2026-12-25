import * as THREE from "three";
import type { CardId } from "../../collapse/cards.ts";
import type { PosedModel } from "../../collapse/smash/giant.ts";
import { backwards, paced } from "../../collapse/smash/pace.ts";
import { type Cloud, Puffs } from "../../collapse/smash/puffs.ts";
import { BALL_RADIUS, TOYS } from "../../collapse/smash/toys.ts";
import { clamp, smoothstep } from "../../engine/math.ts";
import { markMoving } from "../../engine/raytrace-surface.ts";
import type { Grip } from "../../play/hands.ts";
import { MORNING } from "../../story/script.ts";
import { loadPart } from "../../world/toys.ts";
import { PAINT, turned, Workbench } from "../../world/workshop.ts";
import type { Ride } from "../ride.ts";
import { ACTS, ARMS_OPEN, KICK_LANDS, WholeChild } from "../whole-child.ts";
import { BUMPS_AFTER, type Go, goOf, shotAt, stillsOf } from "./film.ts";
import { knocked, NineTowers, type Thrown } from "./nine-towers.ts";

/** How big toys are in the hands of somebody whose leg comes through ceilings. */
const [BALL_SCALE, PIGEON_SCALE] = [0.36, 0.24];
const RADIUS = BALL_RADIUS * BALL_SCALE;
const FLOOR = 0.05;
/** In the metres of the den: where the ball lies and waits, how it goes to the back, and how it comes home. */
const BALL = {
  waits: new THREE.Vector3(0.86, FLOOR + RADIUS, -16.05),
  back: new THREE.Vector3(1.9, FLOOR + RADIUS, -21.7),
  home: new THREE.QuadraticBezierCurve3(new THREE.Vector3(1.9, FLOOR + RADIUS, -21.7), new THREE.Vector3(-0.1, FLOOR + RADIUS, -20.6), new THREE.Vector3(-0.42, FLOOR + RADIUS, -17.95)),
} as const;
/** Seconds that the ball goes on for behind the towers. */
const ROLLS_ON = 1.1;
/** What the ball touches when it comes back leans over this far, in radians, and stands up again. */
const LEANS = 0.11;
const BUTTON = { from: [-0.86, 1.56, -17.5], floor: FLOOR + 0.02 } as const;
/** The corner of the big board, where the sock ends up. */
const SOCK_HANGS = new THREE.Vector3(2.35, 3.1, -20.62);
const SOCK_FLIES = 0.95;
/** For one stop, and a little while of slow motion. */
const HIT = { stop: 0.08, slow: { seconds: 1.4, share: 0.34 } } as const;
const REWINDS_FOR = 1.6;
/** Seconds until a small foot helps, and seconds after which nobody is asked again. */
const NUDGES_AFTER = 8;
const ENOUGH_AFTER = 10;
const STILL_FOR = 2.2;
/** Where the driver looks. */
const LOOKS = { child: new THREE.Vector3(0.05, 1.55, -17.3), towers: new THREE.Vector3(0.85, 1.2, -18.4), row: new THREE.Vector3(-0.25, 1.05, -17.6) } as const;
const TOWARDS = 0.5;

/** What of the room moves along: the empty box and the others, and somebody who is asleep on a chair. */
export interface Stage {
  row: THREE.Object3D;
  /** What stands in the way of a child who runs. */
  aside: (share: number) => void;
  duck: THREE.Object3D;
  /** The shadow on the last blanket is gone from there. */
  leaves: () => void;
}
interface Sound {
  at: number;
  make: () => void;
}

/** Whoever built all of it shows what usually happens to it. The railway is the only thing that stays up. */
export class KnockItDown {
  readonly group = new THREE.Group();
  private readonly child: WholeChild;
  private readonly towers: NineTowers;
  private readonly ball: PosedModel<"round">;
  private readonly pigeon: PosedModel<"stands">;
  private readonly sock: THREE.Object3D;
  private readonly button: THREE.Object3D;
  private readonly puffs: Puffs;
  private readonly grip: Extract<Grip, { verb: "press" }>;
  private readonly thrown: Thrown & { from: THREE.Matrix4 } = { at: 0, from: new THREE.Matrix4() };
  private readonly lookAt = new THREE.Vector3();

  private stage: Stage | null = null;
  private number = 1;
  private go: Go = goOf(1);
  private now = 0;
  private waited = 0;
  private rewinding: { since: number; from: number } | null = null;
  /** Reduced motion: which picture is next, and seconds that this one has been up. */
  private still = { index: 0, since: 0, isChanging: false };
  private hasLetGo = false;
  private hasEverTouched = false;
  private isOver = false;
  private isGone = false;
  private over: (() => void) | null = null;
  private idle = 0;

  static async load(found: readonly CardId[]): Promise<KnockItDown> {
    const [child, towers, ball, pigeon, sock, button, puffs] = await Promise.all([
      WholeChild.load(), NineTowers.load(found), TOYS.ball(), TOYS.pigeon(), loadPart("sock"),
      new Workbench("a button").add("paint", turned(0.085, 0.085, 0.035, 20, 0.012), PAINT.red).glue(), Puffs.load(),
    ]);
    return new KnockItDown({ child, towers, ball, pigeon, sock: new THREE.Mesh(sock.parts[0]!.geometry, sock.parts[0]!.material), button, puffs });
  }
  private constructor({ child, towers, ball, pigeon, sock, button, puffs }: { child: WholeChild; towers: NineTowers; ball: PosedModel<"round">; pigeon: PosedModel<"stands">; sock: THREE.Mesh; button: THREE.Group; puffs: Puffs }) {
    [this.child, this.towers, this.ball, this.pigeon, this.sock, this.button, this.puffs] = [child, towers, ball, pigeon, sock, button, puffs];
    ball.object.scale.setScalar(BALL_SCALE);
    pigeon.object.scale.setScalar(PIGEON_SCALE);
    sock.scale.setScalar(2.1);
    sock.castShadow = true;
    puffs.group.scale.setScalar(DUST);
    markMoving(sock);
    markMoving(button);
    this.group.add(child.object, towers.group, ball.object, pigeon.object, sock, button, puffs.group);
    this.group.visible = false;
    this.grip = { id: "ball", on: this.group, object: ball.object, radius: RADIUS, enabled: false, verb: "press", onPress: () => this.letGo(true) };
  }
  /** Everything is in the scene from the start, so that nothing has to be made ready later. */
  addTo(ride: Ride, mouth: number, stage: Stage): void {
    this.stage = stage;
    this.group.position.z = mouth;
    ride.scene.add(this.group);
    ride.hands.add(this.grip);
    this.group.updateMatrixWorld(true);
    this.remember();
    this.show(0);
  }
  get isPlaying(): boolean {
    return this.over !== null;
  }

  /** From when somebody small calls out until there has been enough of it. Whoever pulls the lever has had enough. */
  async play(ride: Ride, talksFirst: boolean): Promise<void> {
    const { gfx, talk } = ride.services;
    [this.group.visible, this.now] = [true, talksFirst ? 0 : this.go.shots[1]!.at];
    ride.onLever = () => this.finish();
    if (talksFirst) await talk.say(MORNING.smash.wait);
    if (this.isOver) return;
    await new Promise<void>((done) => (this.over = done));
    this.grip.enabled = false;
    ride.hands.breathing = [];
    [ride.onLever, ride.glanceAt] = [null, null];
    // Wherever it was, it ends with everything down and one thing up.
    if (this.now < this.go.stands || this.rewinding) {
      await gfx.fadeTo(0, 0.35);
      [this.rewinding, this.now] = [null, this.go.shots.find(({ act }) => act === "sits")!.at + ACTS.sits.lasts - 0.01];
      this.show(this.now);
      await gfx.fadeTo(1, 0.45);
    }
    this.isGone = true;
  }
  /** That's enough now. */
  finish(): void {
    this.isOver = true;
    const { over } = this;
    this.over = null;
    over?.();
  }
  private letGo(isByHand: boolean): void {
    if (this.hasLetGo) return;
    this.hasLetGo = true;
    this.hasEverTouched ||= isByHand;
    this.grip.enabled = false;
  }

  update(ride: Ride, dt: number): void {
    this.idle += dt;
    if (!this.over) {
      // They sit there and look on.
      if (this.isGone) this.pose(this.now);
      return;
    }
    const { gfx } = ride.services;
    if (gfx.reducedMotion) this.playStills(ride, dt);
    else if (this.rewinding) this.rewind(dt);
    else this.playOn(ride, dt);
    this.lookWith(ride, dt);
  }
  private playOn(ride: Ride, dt: number): void {
    const { go, now } = this;
    const { talk } = ride.services;
    // Nobody opens their arms while they are still talking.
    const isTalkedTo = talk.busy && now < go.opens - ARMS_OPEN && now + dt >= go.opens - ARMS_OPEN;
    if (!isTalkedTo) this.now = this.hasLetGo ? now + dt : Math.min(go.waits, now + dt);
    this.say(ride, now);
    for (const { at, make } of this.sounds(ride)) if (at > now && at <= this.now) make();
    if (this.now === go.waits && !this.hasLetGo) this.wait(ride, dt);
    this.show(this.now);
    if (this.now < go.ends) return;
    this.rewinding = { since: 0, from: this.now };
    ride.services.audio.roll(0.5, 1.5);
    ride.services.audio.rattle(26, REWINDS_FOR, "wood");
  }
  private wait(ride: Ride, dt: number): void {
    this.waited += dt;
    this.grip.enabled = true;
    ride.hands.breathing = [this.grip];
    if (this.waited < (this.number === 1 ? NUDGES_AFTER : ENOUGH_AFTER)) return;
    if (this.number === 1) this.letGo(false);
    else this.finish();
  }
  private rewind(dt: number): void {
    const { go } = this;
    const rewinding = this.rewinding!;
    rewinding.since += dt;
    this.show(go.standsAgain + backwards(rewinding.since, rewinding.from - go.standsAgain, REWINDS_FOR));
    if (rewinding.since < REWINDS_FOR) return;
    this.again();
  }
  /** Whoever hasn't touched the ball once has seen it, and isn't asked a second time. */
  private again(): void {
    this.rewinding = null;
    if (!this.hasEverTouched) return this.finish();
    this.go = goOf(++this.number);
    [this.now, this.waited, this.hasLetGo] = [0, 0, false];
    this.remember();
    this.show(0);
  }
  /** One picture after another, and nothing moves in any of them. */
  private playStills(ride: Ride, dt: number): void {
    const { still, go } = this;
    const { first, then } = stillsOf(go, this.number);
    const pictures = [...first, ...then];
    const isWaiting = still.index === first.length - 1 && !this.hasLetGo;
    this.show(pictures[still.index]!);
    if (still.isChanging) return;
    if (still.since === 0) this.sayBetween(ride, still.index === 0 ? -1 : pictures[still.index - 1]!, pictures[still.index]!);
    still.since += dt;
    if (isWaiting) return this.wait(ride, dt);
    if (still.since < STILL_FOR || ride.services.talk.busy) return;
    still.isChanging = true;
    void ride.services.gfx.fadeTo(0, 0.5).then(() => {
      if (++still.index === pictures.length) {
        still.index = 0;
        this.again();
      }
      [still.since, still.isChanging] = [0, false];
      return ride.services.gfx.fadeTo(1, 0.5);
    });
  }

  private lines(): { at: number; lines: Parameters<Ride["services"]["talk"]["say"]>[0] }[] {
    const { go } = this;
    const [, bends] = go.shots;
    return [
      ...(this.number > 1 ? [] : [{ at: bends!.at - 1.5, lines: MORNING.smash.sock }, { at: bends!.at + 0.5, lines: MORNING.smash.little }]),
      ...(this.number > 1 ? [] : [{ at: go.ball.down, lines: MORNING.smash.ball }]),
      { at: go.again, lines: MORNING.smash.again },
    ];
  }
  private say(ride: Ride, before: number): void {
    this.sayBetween(ride, before, this.now);
  }
  private sayBetween(ride: Ride, from: number, to: number): void {
    for (const { at, lines } of this.lines()) if (at > from && at <= to) void ride.services.talk.say(lines);
  }
  private sounds({ services: { audio } }: Ride): Sound[] {
    const { go } = this;
    const { ball, shots } = go;
    const sits = shots.find(({ act }) => act === "sits")!.at + BUMPS_AFTER;
    const steps = this.number > 1 ? [] : [0.2, 0.47, 0.74, 1, 1.27].map((after): Sound => ({ at: shots[0]!.at + after, make: () => audio.thump(0.5) }));
    const waddles = go.tips === Infinity ? [] : [0, 1, 2, 3, 4].map((i): Sound => ({ at: go.tips - 1.6 + i * 0.42, make: () => audio.tock(i, 0.6) }));
    return [
      ...steps, ...waddles,
      { at: go.opens, make: () => audio.pop(0.7) },
      { at: go.opens + 0.75, make: () => audio.rattle(27, 0.7, "wood") },
      { at: go.tips, make: () => audio.rattle(3, 0.5, "wood") },
      ...go.shots.filter(({ act }) => act === "kicks").map(({ at }): Sound => ({ at: at + KICK_LANDS, make: () => (audio.stomp(0.6, 1.4), audio.rattle(7, 0.7, "wood")) })),
      { at: ball.down, make: () => audio.thump(0.6) },
      { at: go.waits + 0.01, make: () => audio.roll(0.8) },
      { at: ball.hits, make: () => (audio.stomp(1, 0.9), audio.rattle(22, 1.6, "wood"), audio.boing(0.5, 0.8)) },
      { at: ball.hits + 1.5, make: () => audio.squeak(0.8) },
      { at: ball.comes, make: () => audio.roll(0.3, 0.8) },
      { at: ball.touches, make: () => (audio.tock(0, 0.8), audio.creak(1.5)) },
      { at: go.stands + BUTTON_FALLS, make: () => audio.bell(0.35) },
      { at: sits, make: () => audio.thump(1) },
    ];
  }
  private lookWith(ride: Ride, dt: number): void {
    const { go, now } = this;
    const at = this.rewinding ? LOOKS.towers : now >= go.ball.comes + 0.5 ? LOOKS.row : now >= go.opens || this.number > 1 ? LOOKS.towers : LOOKS.child;
    if (ride.glanceAt !== this.lookAt) this.lookAt.copy(LOOKS.child).setZ(LOOKS.child.z + this.group.position.z);
    this.lookAt.lerp(scratch.copy(at).setZ(at.z + this.group.position.z), 1 - Math.exp(-dt / TOWARDS));
    ride.glanceAt = this.lookAt;
  }

  // ---- What it looks like at a moment ----

  private show(now: number): void {
    const { go, thrown } = this;
    this.stage?.aside(this.number > 1 ? 1 : smoothstep(0.7, 1.5, now));
    if (now > 0 || this.number > 1) this.stage?.leaves();
    this.pose(now);
    // The heap is where the arm is, until the arms open.
    thrown.at = go.opens;
    if (now < go.opens) this.armful(thrown.from);
    else thrown.from.copy(this.kept.heap);
    const slowed = now < go.ball.hits ? now : go.ball.hits + paced(now - go.ball.hits, [{ at: 0, ...HIT }]);
    this.towers.show(slowed, thrown, go.knocks);
    this.showBall(now, slowed);
    this.showPigeon(now, slowed);
    this.showSock(now);
    this.showRow(now);
    this.showDuck(slowed);
    this.puffs.show(this.clouds(), now);
  }
  private pose(now: number): void {
    const { child, go } = this;
    const { act, seconds, after, x, z, turn } = shotAt(go, now);
    child.object.position.set(x, 0, z);
    child.object.rotation.y = turn;
    child.object.visible = this.number > 1 || now >= go.shots[0]!.at;
    // Whoever waits goes on breathing.
    child.show(act, now === go.waits || this.isGone ? Math.max(seconds, ACTS[act].lasts + this.idle) : seconds, after);
    const isBare = now >= go.kicks || go.shots.some((shot) => shot.act === "kicks" && now >= shot.at + KICK_LANDS);
    if (child.hasSock === isBare) child.hasSock = !isBare;
  }
  /** What is carried stays where it was let go of. Holding the child still for that takes longer than all the rest, so it is done once for every go. */
  private remember(): void {
    const { go, kept } = this;
    this.pose(go.opens);
    this.armful(kept.heap);
    const tips = go.shots.find(({ act }) => act === "tips");
    if (!tips) return;
    for (const [at, spot] of [[tips.at + TAKES_PIGEON, kept.taken], [tips.at + LEAVES_PIGEON, kept.left]] as const) {
      this.pose(at);
      this.fingertips(spot);
    }
  }
  private readonly kept = { heap: new THREE.Matrix4(), taken: new THREE.Vector3(), left: new THREE.Vector3() };
  private armful(into: THREE.Matrix4): void {
    this.child.object.updateMatrixWorld(true);
    into.copy(this.group.matrixWorld).invert().multiply(this.child.carries.armful.matrixWorld);
  }
  /** Where the feet of a pigeon are that hangs from them. */
  private fingertips(into: THREE.Vector3): void {
    this.inDen(this.child.carries.fingertips, into).add(scratch.copy(HANGS).applyAxisAngle(UP, this.child.object.rotation.y));
  }
  private inDen(part: THREE.Object3D, into: THREE.Vector3): THREE.Vector3 {
    this.child.object.updateMatrixWorld(true);
    return this.group.worldToLocal(part.getWorldPosition(into));
  }
  private showBall(now: number, slowed: number): void {
    const { ball: { held, down, hits, comes, touches }, waits } = this.go;
    const { object } = this.ball;
    const { position } = object;
    object.visible = now >= held || this.number > 1;
    if (now < held) position.copy(BALL.waits).setX(BALL.waits.x - 0.2).setY(FLOOR + RADIUS);
    else if (now < down + 0.35) {
      this.inDen(this.child.carries.bothHands, position);
      position.lerp(BALL.waits, smoothstep(down - 0.05, down + 0.35, now));
    } else if (now <= waits) position.copy(BALL.waits);
    else if (now < comes) {
      // It gets faster until it hits something, and slower from there.
      const rolls = clamp((slowed - waits) / (hits - waits), 0, 1);
      const on = clamp((slowed - hits) / ROLLS_ON, 0, 1);
      position.lerpVectors(BALL.waits, BALL.back, rolls ** 1.7 * 0.42 + (1 - (1 - on) ** 2) * 0.58);
    } else {
      const share = clamp((now - comes) / (touches - comes), 0, 1);
      BALL.home.getPoint(1 - (1 - share) ** 1.6, position);
      // It rolls off a little when it has been leant against.
      position.x += smoothstep(touches, touches + 1, now) * 0.12;
    }
    // It turns by as much as it has gone.
    const gone = BALL.waits.z - position.z;
    object.rotation.set(-gone / RADIUS + 0.25, 0.2, 0);
  }
  private showPigeon(now: number, slowed: number): void {
    const { go } = this;
    const { object } = this.pigeon;
    if (go.pigeonRides) {
      object.visible = true;
      const falling = slowed - go.ball.hits;
      if (falling > 0) {
        const { at, done } = knocked(this.rodeTo.toArray(), { x: -0.9, y: 4.4, z: -0.6 }, FLOOR + 0.2, falling);
        object.position.set(...at);
        object.rotation.set(-Math.PI * 1.5 * done, 2.6, 0);
        return;
      }
      object.position.copy(this.ball.object.position).add(ON_TOP);
      object.rotation.set(0, 2.9 + Math.sin(now * 5) * 0.08, 0);
      if (now <= go.waits || falling > -0.05) this.rodeTo.copy(object.position);
      else this.rodeTo.lerpVectors(BALL.waits, BALL.back, 0.42).add(ON_TOP);
      return;
    }
    const tips = go.shots.find(({ act }) => act === "tips")!.at;
    object.visible = now >= go.opens;
    const taken = tips + TAKES_PIGEON;
    const { position, rotation } = object;
    if (now >= tips + LEAVES_PIGEON) position.copy(this.kept.left);
    else if (now >= taken) this.fingertips(position);
    else position.copy(this.kept.taken);
    rotation.set(0, shotAt(go, clamp(now, taken, tips + LEAVES_PIGEON)).turn + 0.9, 0);
    if (now >= taken) return;
    // Out of their arms like everything else, to where it is picked up.
    const share = clamp((now - go.opens) / 0.8, 0, 1);
    position.lerpVectors(scratch.setFromMatrixPosition(this.kept.heap), this.kept.taken, share);
    position.y += Math.sin(share * Math.PI) * 1.1;
    rotation.x = (1 - share) * -Math.PI * 2;
  }
  private readonly rodeTo = BALL.waits.clone().add(new THREE.Vector3(0, RADIUS, 0));
  private showSock(now: number): void {
    const { sock, go } = this;
    const kick = go.shots.find(({ act }) => act === "kicks");
    const since = kick ? now - kick.at - KICK_LANDS : -1;
    sock.visible = since > 0;
    if (!sock.visible) return;
    const share = clamp(since / SOCK_FLIES, 0, 1);
    sock.position.lerpVectors(SOCK_LEAVES, SOCK_HANGS, share);
    sock.position.y += Math.sin(share * Math.PI) * 0.7;
    const swings = share < 1 ? 0 : Math.exp(-(since - SOCK_FLIES) * 1.8) * Math.sin((since - SOCK_FLIES) * 6) * 0.35;
    // Upright on the corner, with the toe down.
    sock.rotation.set((1 - share) * 9, 0.4, Math.PI / 2 + swings);
  }
  private showRow(now: number): void {
    if (!this.stage) return;
    const { go: { ball: { touches }, stands }, button } = this;
    const since = now - touches;
    const { row } = this.stage;
    row.rotation.z = since <= 0 || now >= stands ? 0 : LEANS * Math.sin(clamp(since / 1.05, 0, 1) * Math.PI) + (since > 1.05 ? -LEANS * 0.3 * Math.sin(clamp((since - 1.05) / 0.65, 0, 1) * Math.PI) : 0);
    const falling = now - stands - 0.05;
    button.visible = falling > 0;
    if (!button.visible) return;
    const { at, done } = knocked(BUTTON.from, { x: 0.35, y: 0.5, z: 0.35 }, BUTTON.floor, falling);
    button.position.set(...at);
    button.rotation.set(Math.PI * 3 * done, 0, 0);
  }
  /** Still asleep, whatever happens to the chair. */
  private showDuck(slowed: number): void {
    if (!this.stage) return;
    const { duck } = this.stage;
    const home = (duck.userData["home"] ??= duck.position.clone()) as THREE.Vector3;
    const share = clamp((slowed - this.go.ball.hits - 0.75) / 1.05, 0, 1);
    duck.position.copy(home);
    duck.position.y += Math.sin(share * Math.PI) * 1.9 + smoothstep(0.7, 1, share) * 0.42;
    duck.rotation.x = -Math.PI * share;
  }
  private clouds(): Cloud[] {
    const { go } = this;
    const puff = (at: number, x: number, z: number, puffs: number): Cloud => ({ at, from: new THREE.Vector3(x, 0.05, z).divideScalar(DUST), puffs });
    return [
      ...(this.number > 1 ? [] : [puff(go.opens + 0.75, 1.2, -18.6, 5), puff(go.tips + 0.5, 1.6, -18, 3)]),
      ...go.shots.filter(({ act }) => act === "kicks").map(({ at }) => puff(at + KICK_LANDS, 1.1, -18.8, 5)),
      puff(go.ball.hits, 1.6, -18.6, 9), puff(go.ball.hits + 0.55, 1.9, -20.2, 7),
      puff(go.shots.find(({ act }) => act === "sits")!.at + BUMPS_AFTER, 0.1, -17.1, 5),
    ];
  }

  dispose(): void {
    this.child.dispose();
    this.towers.dispose();
    this.ball.dispose();
    this.pigeon.dispose();
    this.puffs.dispose();
    this.group.removeFromParent();
  }
}
/** Dust is made for halls. */
const DUST = 0.4;
/** Seconds that a button takes to the floor. */
const BUTTON_FALLS = 0.65;
const UP = new THREE.Vector3(0, 1, 0);
/** Seconds into the walk of the pigeon when it is picked up, and when it is left where it is. */
const [TAKES_PIGEON, LEAVES_PIGEON] = [0.5, ACTS.tips.lasts - 0.05];
const HANGS = new THREE.Vector3(0, -0.45, 0.12);
const ON_TOP = new THREE.Vector3(0, RADIUS - 0.02, 0);
const SOCK_LEAVES = new THREE.Vector3(0.4, 0.7, -18.5);
const scratch = new THREE.Vector3();
