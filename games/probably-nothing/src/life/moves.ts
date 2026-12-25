import { approach, clamp, smoothstep } from "../engine/math.ts";
import { LANES, PACES, type Beat, type Facing, type KindData, type Pace, type PropId, type Work } from "./kinds.ts";

// How a toy moves, and when it stops to let a train by. Everything is in line space, where the wagon
// goes along -z, and nothing here draws. Everybody moves the way a child walks a toy over a carpet.

const HOPS_A_SECOND = 2.6;
const HOP_HEIGHT = 0.09;
const ROCK = (6 * Math.PI) / 180;
const FALL_SECONDS = 1.7;
const LOOK_SECONDS = 1.2;
/** How long the lamp has to be on somebody before they mind. */
const NOTICE_SECONDS = 0.3;
const FRIGHT_SECONDS = 2.4;
/** Nobody nearer to the middle than this stays where they are when a train comes. */
const CLEAR_OF_THE_LINE = 1.8;
/** Metres in front of the wagon at which a story starts, and at which everybody looks round. */
const STORY_AT = 13;
const PASS_AT = 8.5;
/** Later, for what the wagon itself does to somebody. */
const PASS_LATER: Partial<Record<Work, number>> = { dismay: 3.6, cling: 7 };
const PASSED_AT = -1.5;
/** A runner keeps this far ahead. */
const LEAD = 10;
const LEAD_FASTEST = 8;
const TRACK_TOP = 0.2;
const TRACK_HALF_WIDTH = 0.76;
/** Carpets are thicker than this in places. Sinking into one looks right, and floating over it doesn't. */
const FLOOR = 0.035;

export type Doing = "duty" | "watch" | "look" | "aside" | "fall";
export interface Seen {
  /** Metres from the toy back to the wagon. Below 0 it has gone by. */
  ahead: number;
  speed: number;
  /** Metres from the middle of the line. */
  out: number;
  /** Seconds the lamp has been on it. */
  lit: number;
  whistled: boolean;
  hit: boolean;
  /** 0 to 1. Over a half, somebody is busy with a job, and everybody watches. */
  calm: number;
}

/** Whether there is a second to spare. A wagon that stands still may start at any time. */
export const mayCross = (ahead: number, speed: number): boolean => ahead < -4 || ahead / Math.max(speed, 4) > 2.2;
/** From how far away somebody beside the line steps back from it. */
const stepBackAt = (speed: number) => Math.max(7, speed * 1.4);
const isComing = ({ ahead, speed }: Seen) => ahead > PASSED_AT && ahead < stepBackAt(speed);

export function decide(doing: Doing, since: number, seen: Seen, kind: Pick<KindData, "fearsLamp">): Doing {
  if (seen.hit || (doing === "fall" && since < FALL_SECONDS)) return "fall";
  if (seen.calm > 0.5) return "watch";
  if (seen.out < CLEAR_OF_THE_LINE && isComing(seen)) return "aside";
  if (kind.fearsLamp) return seen.lit >= NOTICE_SECONDS || (doing === "aside" && since < FRIGHT_SECONDS) ? "aside" : "duty";
  if (doing === "fall" || seen.whistled || seen.lit >= NOTICE_SECONDS) return "look";
  return doing === "look" && since < LOOK_SECONDS ? "look" : "duty";
}

/** How a toy stands, from where its feet are. Radians and metres; everything at rest is 0. */
export interface Pose {
  up: number;
  /** Forwards, about its feet. */
  tilt: number;
  /** Sideways. */
  lean: number;
  turn: number;
  /** Below 0 it is flatter, and as much wider. */
  stretch: number;
  /** The head by itself: down, and to one side. */
  nod: number;
  tip: number;
  hatUp: number;
  hatTilt: number;
  propUp: number;
  propOut: number;
  propTilt: number;
  propTurn: number;
  /** 0 to 1: how much of the head's turn towards the wagon is wanted. */
  attention: number;
}
export const atRest = (): Pose => ({ up: 0, tilt: 0, lean: 0, turn: 0, stretch: 0, nod: 0, tip: 0, hatUp: 0, hatTilt: 0, propUp: 0, propOut: 0, propTilt: 0, propTurn: 0, attention: 0 });
const REST = atRest();

const wave = (time: number, hertz: number) => Math.sin(time * hertz * Math.PI * 2);
/** Up quickly, a while there, and down again. */
/** Up, and down again before it ends, if it ever does. */
const held = (time: number, seconds: number, ease = 0.22) => smoothstep(0, ease, time) * (seconds === Infinity ? 1 : 1 - smoothstep(seconds - ease, seconds, time));
const hop = (time: number, height = HOP_HEIGHT) => Math.abs(Math.sin(time * HOPS_A_SECOND * Math.PI)) * height;

/** Long while it is off the floor, and flat for a moment when it lands. That is all the weight a wooden toy has. */
const springy = (time: number) => {
  const part = (time * HOPS_A_SECOND) % 1;
  return part < 0.16 ? -0.13 * (1 - part / 0.16) : 0.07 * Math.sin(((part - 0.16) / 0.84) * Math.PI);
};

const WORKING: Record<Work, (time: number, seconds: number, pose: Pose) => void> = {
  stand: (time, _, pose) => {
    pose.tip = wave(time, 0.17) * 0.05;
  },
  // Leans in, hops once to make a point, and leans back while the other one does.
  argue: (time, _, pose) => {
    const turn = time % 2.8;
    pose.tilt = turn < 1.4 ? 0.2 * held(turn, 1.4) : -0.1 * held(turn - 1.4, 1.4);
    pose.up = turn < 0.385 ? hop(turn, 0.12) : 0;
    pose.nod = turn < 1.4 ? Math.max(0, wave(turn, 1.4)) * 0.16 : 0;
    pose.tip = turn < 1.4 ? 0 : wave(turn, 0.9) * 0.14;
  },
  wave: (time, _, pose) => {
    pose.lean = wave(time, 1.3) * 0.2;
    pose.up = hop(time, 0.06);
    pose.nod = -0.12;
    pose.propUp = 0.2;
    pose.attention = 1;
  },
  // Nobody has legs: it sinks into the carpet a little, and leans on the wall.
  sit: (time, _, pose) => {
    pose.up = -0.14;
    pose.tilt = -0.2;
    pose.nod = 0.12 + wave(time, 0.16) * 0.03;
  },
  sleep: (time, _, pose) => {
    pose.up = -0.14;
    pose.tilt = -0.16;
    pose.lean = 0.14 + wave(time, 0.2) * 0.025;
    pose.nod = 0.5 + wave(time, 0.2) * 0.05;
    pose.tip = 0.2;
  },
  sweep: (time, _, pose) => {
    const stroke = wave(time, 0.75);
    pose.turn = stroke * 0.26;
    pose.propTurn = stroke * 0.5;
    pose.propTilt = 0.12 + Math.max(0, stroke) * 0.22;
    pose.lean = stroke * 0.07;
    pose.nod = 0.3;
  },
  reach: (time, seconds, pose) => {
    const up = held(time, seconds, 0.35);
    pose.up = 0.05 * up;
    pose.tilt = -0.06 * up;
    pose.nod = -0.42 * up;
    pose.propUp = 0.3 * up;
    pose.propTurn = wave(time, 0.8) * 0.5 * up;
  },
  // Digs, turns to the machine with it, and throws.
  shovel: (time, _, pose) => {
    const part = (time % 1.6) / 1.6;
    const dig = held(part, 0.4, 0.14);
    const swing = smoothstep(0.38, 0.62, part) * (1 - smoothstep(0.84, 1, part));
    const flick = held(part - 0.6, 0.2, 0.08);
    pose.turn = -0.75 + swing * 1.35;
    pose.tilt = dig * 0.3 - flick * 0.14;
    pose.propTilt = dig * 0.42 - swing * 0.35 - flick * 0.7;
    pose.propUp = swing * 0.24 + dig * 0.22;
    pose.up = flick * 0.06;
    pose.nod = dig * 0.2;
  },
  show: (time, seconds, pose) => {
    const up = held(time, seconds);
    pose.propUp = 0.3 * up;
    pose.propTurn = wave(time, 0.5) * 0.35 * up;
    pose.tilt = -0.07 * up;
    pose.nod = -0.12 * up;
  },
  hug: (time, _, pose) => {
    const tight = smoothstep(0, 0.25, time);
    pose.propUp = -0.76 * tight;
    pose.propOut = 0.5 * tight;
    pose.tilt = -0.1 * tight;
    pose.nod = 0.1;
    pose.attention = 1;
  },
  hide: (time, _, pose) => {
    const away = smoothstep(0.1, 0.45, time);
    pose.propOut = -0.74 * away;
    pose.propUp = -0.12 * away;
    pose.lean = 0.08 * away;
    pose.tip = 0.2 * away;
    pose.attention = 1;
  },
  gnaw: (time, _, pose) => {
    pose.nod = 0.14 + Math.max(0, wave(time, 1.9)) * 0.14;
  },
  cling: (time, _, pose) => {
    const shaken = Math.exp(-time * 0.7);
    pose.lean = wave(time, 1.6) * 0.16 * shaken;
    pose.tilt = 0.12;
    pose.nod = -0.1;
    pose.propUp = 0.08;
    pose.attention = 0.6;
  },
  fan: (time, _, pose) => {
    pose.tilt = -0.12;
    pose.hatUp = 0.2 * smoothstep(0, 0.2, time);
    pose.hatTilt = -0.5 + wave(time, 1.8) * 0.5;
    pose.attention = 1;
  },
  tip: (time, _, pose) => {
    const up = held(time, 1.1);
    pose.hatUp = 0.22 * up;
    pose.hatTilt = -0.35 * up;
    pose.tilt = 0.14 * up;
    pose.attention = 1;
  },
  // At the floor first, and then at whoever did it.
  dismay: (time, _, pose) => {
    const down = 1 - smoothstep(0.7, 0.95, time);
    pose.up = time < 0.385 ? hop(time, 0.14) : 0;
    pose.stretch = time < 0.385 ? springy(time) : -0.13 * Math.exp(-(time - 0.385) * 14);
    pose.nod = 0.5 * down - 0.06;
    pose.tilt = 0.08 * down;
    pose.propTilt = -0.2;
    pose.attention = 1 - down;
  },
  catch: (time, _, pose) => {
    pose.up = hop(Math.min(time, 1.15), 0.2);
    pose.tilt = -0.14;
    pose.nod = -0.35;
    pose.propUp = 0.22;
  },
};

/** The whole of a toy's body, for everybody and everything there is to do. `time` is how long it has been at it. */
export function pose(doing: Doing, beat: Beat, time: number, isMoving: boolean, into: Pose): Pose {
  Object.assign(into, REST);
  if (doing === "fall") {
    const down = smoothstep(0, 0.32, time) * (1 - smoothstep(1.15, 1.6, time));
    into.lean = down * 1.42 + Math.max(0, wave(time - 0.32, 1.5)) * 0.1 * down;
    into.up = time > 1.15 ? hop(time - 1.15, 0.12) : 0;
    into.stretch = time > 1.15 && time < 1.535 ? springy(time - 1.15) : 0;
    return into;
  }
  if (isMoving) {
    into.up = hop(time);
    into.stretch = springy(time);
    into.lean = Math.sin(time * HOPS_A_SECOND * Math.PI) * ROCK;
    into.tilt = 0.06;
    into.attention = doing === "aside" ? 0.7 : 0;
    return into;
  }
  if (doing === "watch") return into;
  if (doing === "look") {
    const up = held(time, LOOK_SECONDS);
    into.tilt = -0.2 * up;
    into.nod = 0.06 * up;
    into.propUp = 0.26 * up;
    into.propTurn = wave(time, 0.8) * 0.3 * up;
    into.attention = 1;
    return into;
  }
  if (beat.do === "work") WORKING[beat.as](time, beat.seconds, into);
  else if (beat.do === "wait" && beat.as) WORKING[beat.as](time, Infinity, into);
  if (doing === "aside") into.attention = 1;
  return into;
}

const STANDING: Beat = { do: "work", as: "stand", seconds: 1 };
const SHOWING: Beat = { do: "work", as: "show", seconds: 1, facing: "track" };
/** From one angle towards another, the short way round. */
export const turnTowards = (from: number, to: number, rate: number, dt: number) => from + Math.atan2(Math.sin(to - from), Math.cos(to - from)) * (1 - Math.exp(-rate * dt));

export interface Point {
  x: number;
  y: number;
  z: number;
}
/** What a job tells one of its toys to do. */
export interface Orders {
  goal: Point | null;
  pace: Pace;
  as: Work;
  look: Point | null;
}
interface Start {
  data: KindData;
  loop?: readonly Beat[];
  prop?: PropId | null;
  /** The side it belongs to. */
  side: -1 | 1;
  /** Its own place along the line. */
  z: number;
  lane?: number;
  /** How far out it is behind a door. */
  behindDoor: number;
  /** Seconds it has been at it already, so that no two do the same at once. */
  head?: number;
  /** Waits with its story for the wagon. */
  isLead?: boolean;
  /** Metres it stands above the floor, on a ladder. */
  perch?: number;
}

/** One toy: where it is, what it is doing, and what comes next. */
export class Toy {
  readonly data: KindData;
  readonly side: -1 | 1;
  readonly behindDoor: number;
  loop: readonly Beat[];
  x: number;
  y = FLOOR;
  z: number;
  /** What `into` is counted from. */
  home: number;
  perch: number;
  /** 0 faces whoever comes along the line. */
  yaw = 0;
  doing: Doing = "duty";
  prop: PropId | null;
  isMoving = false;
  isGone = false;
  /** For one frame: a hop has ended, it has fallen over, or it has put this down. */
  hasLanded = false;
  hasFallen = false;
  putDown: PropId | null = null;
  /** Life's queues move up by raising this. */
  served = 0;
  /** What a job wants. Null: it does what its kind does. */
  orders: Orders | null = null;
  /** Counts down to a hop for joy. */
  cheerIn = Infinity;
  /** A second thing, which it never puts down. */
  extra: PropId | null = null;
  /** Where its head has turned to, from where its body faces. */
  readonly gaze = { turn: 0, nod: 0 };
  /** What it does instead of looking, when it hears the whistle. */
  isFriendly = false;
  /** It holds up what it sells instead. */
  isSelling = false;
  private since = 0;
  private index = 0;
  private time = 0;
  private walked = 0;
  private lit = 0;
  private passing = 0;
  private isCrossing = false;
  private crossTo = 0;
  private wasServed = 0;
  private readonly isLead: boolean;
  private hasBegun = false;
  private wasCalled = false;

  constructor({ data, loop = data.loop, prop = data.prop, side, z, lane = LANES.wall, behindDoor, head = 0, isLead = false, perch = 0 }: Start) {
    this.data = data;
    this.loop = loop;
    this.side = side;
    this.prop = prop;
    this.behindDoor = behindDoor;
    this.x = side * lane;
    this.z = this.home = z;
    this.perch = perch;
    this.y = FLOOR + perch;
    this.isLead = isLead;
    this.time = head;
    this.yaw = this.facing(this.beat);
  }

  get beat(): Beat {
    return this.loop[this.index % this.loop.length] ?? STANDING;
  }
  /** What it looks like it is doing, for `pose`. */
  get shown(): { beat: Beat; time: number } {
    if (this.isMoving) return { beat: this.beat, time: this.walked };
    if (this.orders) return { beat: { do: "work", as: this.orders.as, seconds: Infinity }, time: this.time };
    if (this.doing === "look" && this.wasCalled && this.isSelling) return { beat: SHOWING, time: this.since };
    if (this.doing !== "duty") return { beat: STANDING, time: this.since };
    if (this.passing > 0) return { beat: { do: "work", as: this.data.onPass!, seconds: Infinity }, time: this.passing };
    return { beat: this.beat, time: this.time };
  }

  /** `light` is how squarely the lamp is on it, and `watched` is what there is to look at. */
  step(dt: number, seen: Omit<Seen, "ahead" | "lit" | "out"> & { wagonZ: number; light: number }, watched: Point): void {
    this.hasLanded = this.hasFallen = false;
    this.putDown = null;
    const wasMoving = this.isMoving;
    this.isMoving = false;
    if (seen.light < 0.12) this.lit = 0;
    else if (this.lit >= 0) this.lit += dt;
    const now: Seen = { ...seen, ahead: seen.wagonZ - this.z, out: Math.abs(this.x), lit: Math.max(0, this.lit) };
    this.time += dt;
    this.cheerIn -= dt;
    if (this.orders) this.obey(dt, now, watched);
    else this.live(dt, now, watched);
    this.y = approach(this.y, this.perch + (Math.abs(this.x) < TRACK_HALF_WIDTH ? TRACK_TOP : FLOOR), 16, dt);
    if (!this.isMoving) {
      if (wasMoving) this.hasLanded = true;
      this.walked = 0;
      return;
    }
    const before = Math.floor(this.walked * HOPS_A_SECOND);
    this.walked += dt;
    this.hasLanded = Math.floor(this.walked * HOPS_A_SECOND) > before;
  }

  private live(dt: number, seen: Seen, watched: Point): void {
    const { beat } = this;
    // It has been waiting for the lamp, and doesn't mind it.
    if (beat.do === "wait" && beat.until === "lit" && seen.lit >= NOTICE_SECONDS) return this.next();
    const doing = decide(this.doing, this.since, seen, this.data);
    this.since += dt;
    if (doing !== this.doing) {
      if (doing === "fall") this.hasFallen = true;
      // Once is enough: the lamp has to leave it first.
      if (doing === "look") {
        this.lit = -1;
        this.wasCalled = seen.whistled && (this.isFriendly || this.isSelling);
      }
      this.doing = doing;
      this.since = 0;
      if (doing === "duty") this.time = 0;
    }
    if (doing === "duty") return this.work(dt, seen);
    if (doing === "aside") return this.stepAside(dt);
    if (doing !== "fall") this.turnTo(Math.atan2(watched.x - this.x, watched.z - this.z), 7, dt);
  }
  /** Waves back at whoever blew the whistle. */
  get isWaving(): boolean {
    return this.doing === "look" && this.wasCalled && !this.isSelling;
  }

  private stepAside(dt: number): void {
    const out = this.data.fearsLamp ? this.behindDoor : LANES.wall;
    const goal = (Math.sign(this.x) || this.side) * out;
    if (Math.abs(goal - this.x) > 0.02) return this.go({ x: goal, z: this.data.fearsLamp ? this.z - 0.4 : this.z }, PACES.run, dt);
    this.turnTo(this.facing({ do: "work", as: "stand", seconds: 1, facing: "track" }), 8, dt);
  }

  private work(dt: number, seen: Seen): void {
    const { onPass } = this.data;
    const isPassing = onPass !== null && seen.ahead > PASSED_AT && seen.ahead < (PASS_LATER[onPass] ?? PASS_AT);
    this.passing = isPassing ? this.passing + dt : 0;
    if (isPassing) {
      this.time -= dt;
      return this.turnTo(onPass === "cling" ? (this.side * Math.PI) / 2 : -this.side * 0.7, 8, dt);
    }
    if (this.isLead && !this.hasBegun) {
      if (seen.ahead > STORY_AT) {
        this.time = 0;
        return this.turnTo(this.facing(this.beat), 6, dt);
      }
      this.hasBegun = true;
    }
    const { beat } = this;
    switch (beat.do) {
      case "walk": {
        const { side, lane, into } = beat.to;
        const usual = lane === "door" ? this.behindDoor : LANES[lane];
        const out = isComing(seen) ? Math.max(LANES.wall, usual) : usual;
        const goal = { x: this.side * side * out, z: this.home - into };
        if (Math.hypot(goal.x - this.x, goal.z - this.z) < 0.03) return this.next();
        return this.go(goal, PACES[beat.pace], dt);
      }
      case "cross": {
        if (!this.isCrossing) {
          if (!mayCross(seen.ahead, seen.speed)) return this.turnTo(this.facing({ do: "work", as: "stand", seconds: 1, facing: "track" }), 8, dt);
          this.isCrossing = true;
          this.crossTo = -Math.sign(this.x) * LANES.near;
        }
        if (Math.abs(this.x - this.crossTo) < 0.03) {
          this.isCrossing = false;
          return this.next();
        }
        return this.go({ x: this.crossTo, z: this.z }, PACES.run, dt);
      }
      case "carry":
        if (beat.prop === null) this.putDown = this.prop;
        this.prop = beat.prop;
        return this.next();
      case "work":
        this.turnTo(this.facing(beat), 7, dt);
        if (this.time >= beat.seconds) this.next();
        return;
      case "wait": {
        this.turnTo(this.facing(beat), 7, dt);
        const isOver = beat.until === "passed" ? seen.ahead < PASSED_AT : beat.until === "near" ? seen.ahead < STORY_AT : beat.until === "served" && this.served > this.wasServed;
        if (!isOver) return;
        this.wasServed = this.served;
        return this.next();
      }
      case "lead": {
        // Overtaken: that was that.
        if (seen.ahead < 4 || this.home - this.z >= beat.metres) return this.next();
        const pace = clamp(seen.speed + (LEAD - seen.ahead) * 1.4, 0, LEAD_FASTEST);
        if (pace > 0.3) this.go({ x: this.side * LANES.near, z: this.home - beat.metres }, pace, dt);
        return;
      }
      case "leave":
        this.isGone = true;
    }
  }

  private obey(dt: number, seen: Seen, watched: Point): void {
    const { goal, pace, look } = this.orders!;
    this.since += dt;
    if (seen.hit && this.doing !== "fall") {
      this.doing = "fall";
      this.since = 0;
      this.hasFallen = true;
    }
    if (this.doing === "fall") {
      if (this.since < FALL_SECONDS) return;
      this.doing = "duty";
    }
    if (goal && Math.hypot(goal.x - this.x, goal.z - this.z) > 0.03) {
      this.perch = Math.max(0, goal.y);
      return this.go(goal, PACES[pace], dt, false);
    }
    const at = look ?? watched;
    this.turnTo(Math.atan2(at.x - this.x, at.z - this.z), 7, dt);
  }

  /** Along the wall and through a door, never straight through the bricks. */
  private go(goal: { x: number; z: number }, pace: number, dt: number, turnsCorners = true): void {
    let [x, z] = [goal.x - this.x, goal.z - this.z];
    if (turnsCorners) {
      const outside = LANES.wall + 0.25;
      if (Math.abs(this.x) > outside && Math.abs(z) > 0.05) z = 0;
      if (Math.abs(goal.x) > outside && Math.abs(z) > 0.05) x = Math.sign(goal.x) * LANES.wall - this.x;
      if (x === 0 && z === 0) z = goal.z - this.z;
      if (Math.abs(this.x) > outside && z === 0 && Math.abs(goal.z - this.z) > 0.05) x = Math.sign(this.x) * LANES.wall - this.x;
    }
    const left = Math.hypot(x, z);
    if (left < 1e-4) return;
    this.isMoving = true;
    // It gets on while it is in the air, and hardly at all when it touches the floor.
    const share = 1 - 0.55 * Math.cos(this.walked * HOPS_A_SECOND * Math.PI * 2);
    const step = Math.min(left, pace * share * dt);
    this.x += (x / left) * step;
    this.z += (z / left) * step;
    this.turnTo(Math.atan2(x, z), 12, dt);
  }
  private turnTo(yaw: number, rate: number, dt: number): void {
    this.yaw = turnTowards(this.yaw, yaw, rate, dt);
  }
  private facing(beat: Beat): number {
    const facing: Facing = ("facing" in beat && beat.facing) || "ahead";
    return facing === "ahead" ? Math.PI + this.side * 0.12 : facing === "back" ? -this.side * 0.25 : (facing === "track" ? -1 : 1) * this.side * (Math.PI / 2 - 0.35 * (facing === "track" ? 1 : 0));
  }
  private next(): void {
    this.index = (this.index + 1) % this.loop.length;
    this.time = 0;
  }
  /** Starts on something else. */
  begin(loop: readonly Beat[]): void {
    this.loop = loop;
    this.index = 0;
    this.time = 0;
  }
}
