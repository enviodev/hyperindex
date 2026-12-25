import * as THREE from "three";
import type { GameAudio } from "../engine/audio.ts";
import type { Quality } from "../engine/gfx.ts";
import { clamp, Random } from "../engine/math.ts";
import type { LevelBlock } from "../../shared/types.ts";
import { HALL_LENGTH } from "../world/hall-light.ts";
import { type Bay, bayZ } from "../world/hall-plan.ts";
import type { StyleId } from "../world/looks.ts";
import { PRAISE } from "../play/quest.ts";
import { blow } from "./air.ts";
import { type BodyId, posed, TAIL, Troupe, WOODS, type Looks } from "./bodies.ts";
import { KINDS, LANES, walk, work, type Beat, type Kind, type Pace, type PropId } from "./kinds.ts";
import { Toy, type Point } from "./moves.ts";
import { crew, ONLOOKERS, POSTINGS, QUEUE_GAP, type Member } from "./postings.ts";

/** Metres in front of the wagon at which there is somebody, at which they move, and how far behind it they are forgotten. */
const SEEN_FROM = 45;
const MOVE_FROM = 32;
const FORGOTTEN = 5;
/** Further than the wagon goes in a frame: somebody has skipped ahead. */
const JUMP = 6;
/** How near a stop everybody sees that there is a job. */
const NOTICES_JOB = 20;
const CALM_IN = 1.2;
const CALM_OUT = 2;
/** The eyes of whoever drives. */
const EYES = { y: 1.7, back: 0.5 };
const HEARD_FROM = 11;
const HEARD_AT_ONCE = 3;
/** Seconds between two customers, at the least. */
const SERVING = 0.9;
const PUFF_SECONDS = 0.6;

interface LifeJob {
  id: string;
  claims: [from: number, to: number];
  stopAt: number | null;
  steps: readonly { id: string }[];
}
/** What life has to know about a ride. */
export interface LifeHost {
  readonly scene: THREE.Scene;
  /** The wagon, in line space. */
  readonly z: number;
  readonly speed: number;
  readonly tunnel: {
    readonly halls: readonly { data: Pick<LevelBlock, "hash" | "fullness"> }[];
    readonly style: { wall: number };
    /** Where notes stand beside the line. */
    notesIn(hall: number): readonly Bay[];
    /** Keeps the floor of these halls clear for whoever walks there. */
    walk(halls: readonly number[]): void;
  };
  readonly cart: { lights(point: THREE.Vector3): number };
  readonly quests: { readonly current: { job: LifeJob; step: { id: string } } | null; readonly stopAt: number | null; readonly lookAt: THREE.Vector3 | null };
  readonly physics: { strikes(at: THREE.Vector3, radius: number): boolean };
  readonly services: { audio: Pick<GameAudio, "impact">; talk: { readonly busy: boolean }; gfx: { quality: Quality; reducedMotion: boolean } };
  isClaimed(hall: number): boolean;
}

/** A toy that a job moves. Points are in line space, and y is from the floor. */
export interface Actor {
  readonly at: THREE.Vector3;
  /** It has got to where it was sent. */
  readonly isThere: boolean;
  put(at: THREE.Vector3): void;
  go(to: THREE.Vector3, pace: Pace): void;
  hold(prop: PropId | null): void;
  look(at: THREE.Vector3 | null): void;
  do(as: "stand" | "sit" | "wave" | "show"): void;
  hide(): void;
}

interface Stall {
  x: number;
  z: number;
  place: THREE.Matrix4;
}
interface Resident {
  toy: Toy;
  looks: Looks;
  /** Its own hall. */
  hall: number;
  isQuiet: boolean;
  /** Its place in a queue that moves, from the back. */
  queue?: { place: number; of: number; first: number };
  servedIn?: number;
  isOnlooker?: true;
}

const RED = new THREE.Color("#c93c2c");
const NAVY = new THREE.Color("#2f4a80");
const WHITE = new THREE.Color("#fff");
const dressed = (kind: Kind, { color, wood, size = 1 }: { color: string; wood: string; size?: number }): Looks => ({ color: new THREE.Color(color), wood: new THREE.Color(wood), hat: KINDS[kind].hats[0] ?? null, hatColor: kind === "postie" ? NAVY : RED, propColor: WHITE, size });

/** Whoever stands in the halls and isn't in a scene. */
export class Life {
  /** 0 to 1: how much everybody has stopped to watch a job. */
  calm = 0;
  private readonly host: LifeHost;
  private readonly look: StyleId;
  private readonly troupe: Troupe;
  private residents: Resident[] = [];
  private readonly actors: Resident[] = [];
  private stalls: Stall[] = [];
  private puffs: { at: THREE.Vector3; since: number }[] = [];
  private readonly loading: Promise<void>[] = [];
  /** The next hall that nobody has been put in. */
  private next = 0;
  private lastZ: number;
  private whistled = false;
  private serveIn = 0;
  private owedServices = 0;
  private lastJob: { job: LifeJob; step: string } | null = null;
  private readonly watched: Point = { x: 0, y: 0, z: 0 };
  private readonly at = new THREE.Vector3();

  static async load(host: LifeHost, look: StyleId): Promise<Life> {
    const troupe = await Troupe.load(partsFor(look), host.services.gfx.quality === "low");
    return new Life(host, look, troupe);
  }
  private constructor(host: LifeHost, look: StyleId, troupe: Troupe) {
    this.host = host;
    this.look = look;
    this.troupe = troupe;
    this.lastZ = host.z;
    host.scene.add(troupe.group);
    const halls = host.tunnel.halls.keys();
    host.tunnel.walk([...halls].filter((hall) => this.crewOf(hall).length > 0));
    this.start();
  }

  /** Another toy, for a job to move. Say what it will ever hold, and call `ready` before the ride starts. */
  cast(kind: Kind, holds: readonly PropId[] = []): Actor {
    const data = KINDS[kind];
    const i = this.actors.length;
    const toy = new Toy({ data, prop: null, side: 1, z: 0, behindDoor: LANES.wall });
    toy.orders = { goal: null, pace: "trot", as: "stand", look: null };
    toy.isGone = true;
    this.actors.push({ toy, looks: dressed(kind, { color: data.colors[i % data.colors.length]!, wood: WOODS[(i * 2) % WOODS.length]! }), hall: -1, isQuiet: false });
    this.loading.push(this.troupe.want([...bodyOf(kind), ...holds, ...holds.flatMap(flameOf)]));
    return new CastToy(toy);
  }
  /** Everything that was asked for is in the scene. */
  async ready(): Promise<void> {
    await Promise.all(this.loading);
  }
  whistle(): void {
    this.whistled = true;
  }
  /** One of them has been paid, and the queue moves up. */
  served(): void {
    this.owedServices = Math.min(2, this.owedServices + 1);
  }

  // ---- Putting everybody in their place ----

  private start(): void {
    this.residents = [];
    this.stalls = [];
    this.puffs = [];
    this.next = Math.max(0, Math.floor(-this.host.z / HALL_LENGTH));
  }
  private readonly isClaimed = (hall: number) => this.host.isClaimed(hall);
  private crewOf(hall: number): Member[] {
    const { tunnel, services } = this.host;
    const { hash, fullness } = tunnel.halls[hall]!.data;
    const notes = tunnel.notesIn(hall);
    return crew({
      look: this.look,
      hall,
      hash,
      fullness,
      isClaimed: this.isClaimed,
      isTaken: (side, into) => notes.some((bay) => bay.side === side && Math.abs(bayZ(bay.bay) - into) < 1),
      isPlain: services.gfx.quality === "low",
    });
  }
  /** Metres from a place to the nearest hall of a job, that way along the line. Nobody walks onto a stage. */
  private roomFrom(hall: number, into: number, way: -1 | 1): number {
    for (let i = 1; i < 4; i++) if (this.isClaimed(hall + i * way)) return (way > 0 ? i * HALL_LENGTH - into : (i - 1) * HALL_LENGTH + into) - 1;
    return Infinity;
  }
  private fill(hall: number): void {
    for (const member of this.crewOf(hall)) this.employ(member, hall);
    this.gather(hall);
  }
  private employ({ posting, side, into, place, of, color, wood, size, head, loop }: Member, hall: number): void {
    const { kind, lane, isLead = false, isQuiet = false } = posting;
    const data = isQuiet ? { ...KINDS[kind], onPass: null } : KINDS[kind];
    const [ahead, back] = [this.roomFrom(hall, into, 1), this.roomFrom(hall, into, -1)];
    const within = (beat: Beat): Beat => (beat.do === "walk" ? { ...beat, into: clamp(beat.into, -back, ahead) } : beat);
    const { wall } = this.host.tunnel.style;
    const z = -hall * HALL_LENGTH - into;
    const isQueueing = loop.some((beat) => beat.do === "wait");
    const toy = new Toy({
      data,
      side,
      z,
      loop: loop.map(within),
      ...(posting.prop !== undefined && { prop: posting.prop }),
      lane: lane ?? LANES.wall,
      behindDoor: isQueueing ? Math.min(wall - 0.2, 2.95) : wall + 0.75,
      head,
      isLead,
    });
    if (posting.extra) toy.extra = posting.extra;
    toy.isFriendly = !isQuiet && wood < 0.45;
    toy.isSelling = !isQuiet && kind === "stallholder";
    const looks = dressed(kind, { color, wood: WOODS[Math.floor(wood * WOODS.length)]!, size });
    const resident: Resident = { toy, looks, hall, isQuiet };
    if (isQueueing) resident.queue = { place, of, first: z + place * QUEUE_GAP };
    this.residents.push(resident);
    if (kind === "stallholder") this.stalls.push({ x: side * 1.56, z, place: posed(new THREE.Matrix4(), side * 1.56, 0.03, z, { turn: (-side * Math.PI) / 2, size: [1, 0.72, 1] }) });
  }
  private gather(hall: number): void {
    const onlookers = ONLOOKERS[this.look];
    const { quests: { stopAt }, tunnel, services } = this.host;
    if (hall !== onlookers?.hall || !this.isClaimed(hall) || stopAt === null || Math.abs(stopAt + (hall + 0.5) * HALL_LENGTH) > HALL_LENGTH) return;
    const random = new Random(`${tunnel.halls[hall]!.data.hash}onlookers`);
    // Notes are big, and hide whoever is behind them.
    const isHidden = (side: -1 | 1) => tunnel.notesIn(hall).some((bay) => bay.side === side);
    const side: -1 | 1 = isHidden(1) && !isHidden(-1) ? -1 : 1;
    const { colors } = KINDS.queuer;
    for (let i = 0; i < (services.gfx.quality === "low" ? 1 : onlookers.count); i++) {
      const loop = [work("stand", 2 + i * 0.4, "back"), work("show", 1.2, "track"), work("stand", 1.4, "track")];
      const toy = new Toy({ data: KINDS.queuer, side, z: stopAt - BESIDE_STAGE[i]!, behindDoor: 3, loop, head: i * 0.7 });
      this.residents.push({ toy, looks: dressed("queuer", { color: colors[(i * 3 + hall) % colors.length]!, wood: random.pick(WOODS), size: random.range(0.92, 1.06) }), hall, isQuiet: false, isOnlooker: true });
    }
  }

  // ---- Every frame ----

  update(dt: number): void {
    const { host } = this;
    const { z, speed, tunnel, services } = host;
    if (Math.abs(z - this.lastZ) > JUMP) this.start();
    this.lastZ = z;
    while (this.next < tunnel.halls.length && z + this.next * HALL_LENGTH < SEEN_FROM) this.fill(this.next++);
    blow(z, speed, dt, services.gfx.reducedMotion ? 0.33 : 1);
    this.followJob(dt);
    this.serve(dt);
    for (const resident of [...this.residents, ...this.actors]) this.step(resident, dt);
    this.whistled = false;
    if (!services.talk.busy && this.calm <= 0.5) this.sound(services.audio);
    this.residents = this.residents.filter((resident) => (resident.toy.isGone ? this.returns(resident) : z - resident.toy.z > -FORGOTTEN));
    this.stalls = this.stalls.filter((stall) => z - stall.z > -FORGOTTEN);
    this.draw(dt);
  }

  private step(resident: Resident, dt: number): void {
    const { host, at } = this;
    const { toy } = resident;
    const ahead = host.z - toy.z;
    if (toy.isGone || (!toy.orders && ahead > MOVE_FROM)) return;
    at.set(toy.x, toy.y + toy.data.height * 0.55, toy.z);
    const light = ahead > 0 && ahead < 22 ? host.cart.lights(at) : 0;
    const hears = this.whistled && Math.abs(ahead) < 20 && !resident.isQuiet;
    if (resident.servedIn !== undefined && (resident.servedIn -= dt) < 0) {
      delete resident.servedIn;
      toy.served++;
    }
    toy.step(dt, { wagonZ: host.z, speed: host.speed, light, whistled: hears, hit: host.physics.strikes(at.setY(toy.y + 0.5), 0.34), calm: toy.orders ? 0 : this.calm }, this.gazeOf(toy));
    if (toy.hasFallen) this.puff(toy.x, 0.15, toy.z);
  }
  /** Everybody looks at the job if there is one, and otherwise at whoever drives. */
  private gazeOf(toy: Toy): Point {
    if (toy.orders?.look) return toy.orders.look;
    if (this.calm > 0.5) return this.watched;
    EYE.z = this.host.z + EYES.back;
    return EYE;
  }

  private followJob(dt: number): void {
    const { z, quests } = this.host;
    const { current } = quests;
    const job = current?.job ?? null;
    const isBusy = job !== null && (job.stopAt === null ? -z / HALL_LENGTH >= job.claims[0] : z - job.stopAt < NOTICES_JOB);
    this.calm = clamp(this.calm + (isBusy ? dt / CALM_IN : -dt / CALM_OUT), 0, 1);
    if (isBusy) {
      const tray = (job.stopAt ?? z) - 3.4;
      const { x, y, z: at } = quests.lookAt ?? TRAY.setZ(tray);
      Object.assign(this.watched, { x, y, z: at });
    }
    const before = this.lastJob;
    this.lastJob = current && { job: current.job, step: current.step.id };
    if (!before || (before.job === job && before.step === current?.step.id)) return;
    const onlookers = this.residents.filter(({ isOnlooker }) => isOnlooker);
    // Nobody cheers for a job that was left.
    if (before.job === job && current?.step.id !== PRAISE.id) for (const [i, { toy }] of onlookers.slice(0, 2).entries()) toy.cheerIn = 0.1 + i * 0.16;
    else if (before.job === job || before.step === before.job.steps.at(-1)?.id) for (const [i, { toy }] of onlookers.entries()) toy.cheerIn = 0.1 + i * 0.13;
  }
  private serve(dt: number): void {
    this.serveIn -= dt;
    if (this.serveIn > 0 || this.calm > 0 || this.owedServices === 0) return;
    this.owedServices--;
    this.serveIn = SERVING;
    const { z } = this.host;
    for (const resident of this.residents) {
      const { queue, toy } = resident;
      if (!queue || z - toy.z < 7 || z - toy.z > MOVE_FROM || toy.beat.do === "leave") continue;
      queue.place++;
      if (queue.place < queue.of) {
        toy.home = queue.first - queue.place * QUEUE_GAP;
        // The gap runs from the front to the back.
        resident.servedIn = (queue.of - 1 - queue.place) * 0.13;
      } else toy.begin([walk(toy.home + (resident.hall + 1) * HALL_LENGTH + 0.8, "run", "door"), { do: "leave" }]);
    }
  }
  /** Round the back of the arch, and to the end of the same queue. */
  private returns({ toy, queue, hall }: Resident): boolean {
    const start = -hall * HALL_LENGTH;
    if (!queue || this.host.z - start < 2) return false;
    queue.place = 0;
    toy.isGone = false;
    toy.z = start - 0.75;
    toy.x = toy.side * toy.behindDoor;
    toy.home = queue.first;
    toy.begin([walk(0), { do: "wait" }]);
    return true;
  }

  /** Only the nearest few are heard, or it would be a hailstorm. */
  private sound(sounds: LifeHost["services"]["audio"]): void {
    const { z } = this.host;
    const heard = [...this.residents, ...this.actors].filter(({ toy, isQuiet }) => !isQuiet && !toy.isGone && (toy.hasLanded || toy.hasFallen) && Math.abs(z - toy.z) < HEARD_FROM);
    for (const { toy } of heard.sort((a, b) => Math.abs(z - a.toy.z) - Math.abs(z - b.toy.z)).slice(0, HEARD_AT_ONCE)) {
      sounds.impact(0.2, toy.hasFallen ? 3 : 1.7 * (1 - Math.abs(z - toy.z) / (HEARD_FROM * 1.6)), "wood", clamp(toy.x / 3, -1, 1));
    }
  }
  private puff(x: number, y: number, z: number): void {
    if (!this.host.services.gfx.reducedMotion) this.puffs.push({ at: new THREE.Vector3(x, y, z), since: 0 });
  }

  private draw(dt: number): void {
    const { troupe, host } = this;
    troupe.begin();
    for (const { toy, looks, isQuiet } of [...this.residents, ...this.actors]) {
      if (toy.isGone) continue;
      const ahead = host.z - toy.z;
      const { beat } = toy.shown;
      const isAbsorbed = "as" in beat && beat.as === "argue";
      const isWatching = toy.doing === "watch" || toy.orders?.look;
      // All the heads turn when the wagon goes by. After the bells have stopped, they don't.
      const isPassing = !isQuiet && !isAbsorbed && !toy.isMoving && ahead > -2 && ahead < 9;
      troupe.draw(toy, looks, { gazeAt: this.gazeOf(toy), attention: isWatching || isPassing ? 1 : 0, dt });
      if (toy.data.body === "elephant") this.drawString(toy);
    }
    for (const { x, z, place } of this.stalls) {
      troupe.addContact(x, z, 1.5);
      troupe.add("stall", place);
    }
    for (const puff of this.puffs) {
      puff.since += dt;
      const part = puff.since / PUFF_SECONDS;
      for (let i = 0; i < 5; i++) {
        const [angle, out] = [i * 1.26 + puff.at.z, 0.12 + part * 0.45];
        troupe.add("puff", posed(MATRIX, puff.at.x + Math.cos(angle) * out, puff.at.y + part * 0.28 + (i % 2) * 0.08, puff.at.z + Math.sin(angle) * out, { turn: angle, size: Math.max(0.01, Math.sin(Math.min(1, 0.25 + part * 0.75) * Math.PI) * 1.3) }));
      }
    }
    this.puffs = this.puffs.filter(({ since }) => since < PUFF_SECONDS);
    troupe.end();
  }
  /** Tied to his tail, and nothing at the other end. */
  private drawString({ x, z, yaw, data: { height } }: Toy): void {
    const [out, along] = [Math.sin(yaw), Math.cos(yaw)];
    this.troupe.add("string", posed(MATRIX, x + out * (TAIL * height - 0.95), 0.38, z + along * (TAIL * height - 0.95), { tilt: -Math.asin(0.08 / 0.953), turn: yaw, size: [1, 1, 0.953] }));
  }

  dispose(): void {
    this.host.scene.remove(this.troupe.group);
    this.troupe.dispose();
  }
}
/** Metres past the stop where somebody can be seen beside a stage, and not behind it. */
const BESIDE_STAGE = [2.9, 3.7];
const MATRIX = new THREE.Matrix4();
const EYE: Point = { x: 0, y: EYES.y, z: 0 };
const TRAY = new THREE.Vector3(0, 1.1, 0);

class CastToy implements Actor {
  private readonly toy: Toy;
  private readonly place = new THREE.Vector3();
  constructor(toy: Toy) {
    this.toy = toy;
  }
  get at(): THREE.Vector3 {
    return this.place.set(this.toy.x, this.toy.perch, this.toy.z);
  }
  get isThere(): boolean {
    const { toy } = this;
    const { goal } = toy.orders!;
    return !goal || Math.hypot(goal.x - toy.x, goal.z - toy.z) < 0.04;
  }
  put({ x, y, z }: THREE.Vector3): void {
    const { toy } = this;
    [toy.x, toy.z, toy.perch, toy.isGone] = [x, z, y, false];
    toy.y = y + 0.035;
    toy.orders!.goal = null;
  }
  go({ x, y, z }: THREE.Vector3, pace: Pace): void {
    Object.assign(this.toy.orders!, { goal: { x, y, z }, pace });
  }
  hold(prop: PropId | null): void {
    this.toy.prop = prop;
  }
  look(at: THREE.Vector3 | null): void {
    this.toy.orders!.look = at && { x: at.x, y: at.y, z: at.z };
  }
  do(as: "stand" | "sit" | "wave" | "show"): void {
    this.toy.orders!.as = as;
  }
  hide(): void {
    this.toy.isGone = true;
  }
}

// ---- What a ride needs ----

const bodyOf = (kind: Kind): BodyId[] => (KINDS[kind].body === "peg" ? ["body", "head", ...KINDS[kind].hats] : ["elephant", "string"]);
const flameOf = (prop: PropId): BodyId[] => (prop === "lamp" ? ["flame"] : []);
/** Only the shapes that this ride shows. */
export function partsFor(look: StyleId): Set<BodyId> {
  const kinds = (POSTINGS[look] ?? []).flatMap(({ kind, prop = KINDS[kind].prop, extra, loop = KINDS[kind].loop }) => {
    const held = [prop, extra, ...loop.map((beat) => (beat.do === "carry" ? beat.prop : null))].filter((one) => one != null);
    return [...bodyOf(kind), ...held, ...held.flatMap(flameOf), ...(kind === "stallholder" ? (["stall"] as const) : [])];
  });
  return new Set(["contact", "puff", ...kinds, ...(ONLOOKERS[look] ? bodyOf("queuer") : [])]);
}
