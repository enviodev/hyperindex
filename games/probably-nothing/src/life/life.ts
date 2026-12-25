import * as THREE from "three";
import type { GameAudio } from "../engine/audio.ts";
import type { Quality } from "../engine/gfx.ts";
import { clamp, Random } from "../engine/math.ts";
import type { LevelBlock } from "../../shared/types.ts";
import { HALL_LENGTH } from "../world/hall-light.ts";
import { type Bay, bayZ } from "../world/hall-plan.ts";
import { line } from "../world/line.ts";
import type { StyleId } from "../world/looks.ts";
import { PRAISE } from "../play/quest.ts";
import { blow } from "./air.ts";
import { type BodyId, posed, Troupe, WOODS, type Looks } from "./bodies.ts";
import { DominoChain, DuckOnWheels, Furniture, type Happening, Heaps, Ladder, type Now, PaperChain, ParcelChain, Pile, RatString, RunawayMarble } from "./chains.ts";
import { KINDS, LANES, PORTERAGE, staying, walk, work, type Beat, type HatId, type Kind, type Pace, type PropId } from "./kinds.ts";
import { Toy, type Point } from "./moves.ts";
import { chainIn, chainSide, crew, isCalmHall, LIFE, ONLOOKERS, type Member, type Onlookers } from "./postings.ts";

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
/** Seconds between two customers, where no bell says so. */
const SERVING = 2.7;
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
    readonly halls: readonly { data: Pick<LevelBlock, "hash" | "fullness">; records: readonly { bay: Bay }[]; lit: boolean; powered: boolean }[];
    readonly openings: readonly { hall: number; side: -1 | 0 | 1; z: number; height: number }[];
    readonly style: { wall: number };
    /** Where notes stand beside the line. */
    notesIn(hall: number): readonly Bay[];
    /** Keeps the floor of these halls clear for whoever walks there. */
    walk(halls: readonly number[]): void;
  };
  readonly cart: { lights(point: THREE.Vector3): number };
  readonly quests: { readonly current: { job: LifeJob; step: { id: string } } | null; readonly stopAt: number | null; readonly lookAt: THREE.Vector3 | null };
  readonly physics: { strikes(at: THREE.Vector3, radius: number): boolean };
  readonly services: { audio: Pick<GameAudio, "impact" | "rattle" | "squeak" | "creak">; talk: { readonly busy: boolean }; gfx: { quality: Quality; reducedMotion: boolean } };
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

interface Resident {
  toy: Toy;
  looks: Looks;
  /** Its own hall. */
  hall: number;
  isQuiet: boolean;
  /** Where the lamp has to be for it to notice, if that isn't where it is. */
  doorstep?: THREE.Vector3;
  /** Its place in a queue that moves, from the back. */
  queue?: { place: number; of: number; first: number };
  servedIn?: number;
  isOnlooker?: true;
}

const RED = new THREE.Color("#c93c2c");
const NAVY = new THREE.Color("#2f4a80");
const WHITE = new THREE.Color("#fff");
const MUGS = ["#d9483b", "#4a86c5", "#efb52f", "#5fa364"].map((color) => new THREE.Color(color));
const WOOLS = ["#d9574a", "#6fa9c9", "#f0b84a", "#7fb58a"].map((color) => new THREE.Color(color));
const dressed = (kind: Kind, { color, wood, hat = KINDS[kind].hats[0] ?? null, size = 1 }: { color: string; wood: string; hat?: HatId | null; size?: number }): Looks => ({ color: new THREE.Color(color), wood: new THREE.Color(wood), hat, hatColor: kind === "postie" ? NAVY : RED, propColor: WHITE, size });

/** Whoever works in the halls: a crowd that is somebody's day, and not a job of the player's. */
export class Life {
  /** 0 to 1: how much everybody has stopped to watch a job. */
  calm = 0;
  private readonly host: LifeHost;
  private readonly look: StyleId;
  private readonly troupe: Troupe;
  private residents: Resident[] = [];
  private readonly actors: Resident[] = [];
  private happenings: Happening[] = [];
  private puffs: { at: THREE.Vector3; since: number }[] = [];
  private readonly loading: Promise<void>[] = [];
  /** The next hall that nobody has been put in. */
  private next = 0;
  /** Strings that wait for somebody to switch them on. */
  private dark: ReadonlySet<number> = new Set();
  private lastZ: number;
  private whistled = false;
  private serveIn = SERVING;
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
    host.tunnel.walk([...halls].filter((hall) => this.crewOf(hall).length > 0 || this.chainIn(hall) !== null));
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
  /** One of them has been paid, and the queue moves up. For rides whose queue waits for a bell. */
  served(): void {
    this.owedServices = Math.min(2, this.owedServices + 1);
  }

  // ---- Putting everybody in their place ----

  private start(): void {
    this.residents = [];
    this.happenings = [];
    this.puffs = [];
    this.next = Math.max(0, Math.floor(-this.host.z / HALL_LENGTH));
    const { halls } = this.host.tunnel;
    const switched = [...halls.keys()].filter((hall) => this.chainIn(hall - 2) === "dominoes");
    this.dark = new Set([...(LIFE[this.look].dark ?? []), ...switched].filter((hall) => hall >= this.next && halls[hall] && !halls[hall].lit));
    for (const hall of this.dark) halls[hall]!.powered = false;
  }
  private readonly isClaimed = (hall: number) => this.host.isClaimed(hall);
  private chainIn(hall: number) {
    return chainIn(this.look, hall, this.isClaimed);
  }
  private crewOf(hall: number): Member[] {
    const { tunnel, services } = this.host;
    const { data, records } = tunnel.halls[hall]!;
    const before = tunnel.halls[hall - 1];
    const notes = tunnel.notesIn(hall);
    const isNear = (bays: readonly Bay[], reach: number) => (side: -1 | 1, into: number) => bays.some((bay) => bay.side === side && Math.abs(bayZ(bay.bay) - into) < reach);
    return crew({
      look: this.look,
      hall,
      hash: data.hash,
      fullness: data.fullness,
      isClaimed: this.isClaimed,
      isTaken: isNear(notes, 1),
      isShelved: isNear(records.map(({ bay }) => bay), 1),
      doors: tunnel.openings.filter((opening) => opening.hall === hall && opening.side !== 0 && opening.height > 2.5).map(({ side, z }) => ({ side: side as -1 | 1, into: -hall * HALL_LENGTH - z })),
      dominoes: before && this.chainIn(hall - 1) === "dominoes" ? chainSide(this.look, before.data.hash) : null,
      isPlain: services.gfx.quality === "low",
    });
  }
  /** Metres from a place to the nearest hall of a job, that way along the line. Nobody walks onto a stage. */
  private roomFrom(hall: number, into: number, way: -1 | 1): number {
    for (let i = 1; i < 4; i++) if (this.isClaimed(hall + i * way)) return (way > 0 ? i * HALL_LENGTH - into : (i - 1) * HALL_LENGTH + into) - 1;
    return Infinity;
  }
  private fill(hall: number): void {
    const { tunnel } = this.host;
    const { hash } = tunnel.halls[hall]!.data;
    const start = -hall * HALL_LENGTH;
    const random = new Random(`${hash}belongings`);
    let first: Resident | null = null;
    for (const member of this.crewOf(hall)) {
      const resident = this.employ(member, hall);
      this.furnish(resident, member, random);
      if (member.posting.kind !== "sitter" || member.of !== 2) continue;
      if (member.place === 0) first = resident;
      else if (first) this.happenings.push(new SharedBlanket(first.toy, resident.toy, random.pick(WOOLS)));
    }
    const chain = this.chainIn(hall);
    const side = chainSide(this.look, hash);
    const slope = this.slope;
    if (chain === "parcel") this.happenings.push(new ParcelChain(this.hire("porter", hall, side, 1.4, hash)));
    if (chain === "papers") this.happenings.push(new PaperChain(this.hire("porter", hall, side, 7, hash, [work("show", 1.4, "ahead"), walk(1.4, "stroll"), work("show", 1.4, "ahead"), walk(0, "stroll")])));
    if (chain === "ratString") this.happenings.push(new RatString(this.hire("rat", hall, side, 5.6, hash, undefined, 1.5), LIFE[this.look].spills ?? "marble", slope));
    if (chain === "dominoes") {
      const isLong = tunnel.halls[hall + 1] !== undefined && !this.isClaimed(hall + 1);
      const lights = tunnel.halls[hall + 2];
      this.happenings.push(new DominoChain(side, start - 1.4, isLong ? 24 : 10.5, () => lights && (lights.powered = true)));
    }
    const left = LIFE[this.look].left?.[hall];
    if (left === "broom") this.happenings.push(new Furniture("broom", side * (tunnel.style.wall - 0.42), 0.66, start - 6.5, { lean: -side * 0.2, turn: (-side * Math.PI) / 2 }, { shadow: 0.7 }));
    else if (left) this.happenings.push(new Furniture(left, side * 1.9, 0.2, start - 6.5, { lean: Math.PI / 2, turn: 0.6, size: 1.25 }, { shadow: 0.8 }));
    for (const onlookers of ONLOOKERS[this.look] ?? []) this.gather(onlookers, hall);
  }
  private readonly slope = (z: number) => line.at(z + 1).position.y - line.at(z - 1).position.y;

  private employ({ posting, side, into, place, of, color, wood, size, head, loop }: Member, hall: number): Resident {
    const { kind, lane, isLead = false, isQuiet = false } = posting;
    const data = isQuiet || isCalmHall(this.look, hall) ? { ...KINDS[kind], onPass: null } : KINDS[kind];
    const [ahead, back] = [this.roomFrom(hall, into, 1), this.roomFrom(hall, into, -1)];
    const within = (beat: Beat): Beat => (beat.do === "walk" ? { ...beat, to: { ...beat.to, into: clamp(beat.to.into, -back, ahead) } } : beat.do === "lead" ? { ...beat, metres: Math.min(beat.metres, ahead) } : beat);
    const { wall } = this.host.tunnel.style;
    const z = -hall * HALL_LENGTH - into;
    const isQueueing = loop.some((beat) => beat.do === "wait" && beat.until === "served");
    const toy = new Toy({
      data,
      side,
      z,
      loop: loop.map(within),
      ...(posting.prop !== undefined && { prop: posting.prop }),
      lane: posting.isIndoors ? wall + 0.75 : (lane ?? LANES.wall),
      behindDoor: isQueueing ? Math.min(wall - 0.2, 2.95) : wall + 0.75,
      head,
      isLead,
      perch: kind === "mender" ? 1.42 : 0,
    });
    if (posting.extra) toy.extra = posting.extra;
    toy.isFriendly = !isQuiet && wood < 0.45;
    toy.isSelling = !isQuiet && kind === "stallholder";
    const looks = dressed(kind, { color, wood: WOODS[Math.floor(wood * WOODS.length)]!, size, ...(posting.hat && { hat: posting.hat }) });
    if (toy.prop === "mug") looks.propColor = MUGS[place % MUGS.length]!;
    const resident: Resident = { toy, looks, hall, isQuiet };
    if (posting.isIndoors) resident.doorstep = new THREE.Vector3(side * (wall - 0.1), 1.1, z);
    if (isQueueing) resident.queue = { place, of, first: z + place * QUEUE_STEP };
    this.residents.push(resident);
    return resident;
  }
  /** Somebody for a chain to happen to. */
  private hire(kind: Kind, hall: number, side: -1 | 1, into: number, seed: string, loop?: readonly Beat[], lane: number = LANES.wall): Toy {
    const random = new Random(`${seed}hired`);
    const data = KINDS[kind];
    const toy = new Toy({ data: { ...data, onPass: null }, side, z: -hall * HALL_LENGTH - into, behindDoor: 2.35, lane, ...(loop && { loop }) });
    this.residents.push({ toy, looks: dressed(kind, { color: random.pick(data.colors), wood: random.pick(WOODS) }), hall, isQuiet: false });
    return toy;
  }
  /** What a kind needs besides what it holds. */
  private furnish({ toy, looks }: Resident, { posting, of }: Member, random: Random): void {
    const { side, home } = toy;
    switch (posting.kind) {
      case "porter":
        if (toy.prop === "parcel" && !posting.loop) this.happenings.push(new Heaps(toy, PORTERAGE));
        return;
      case "sweeper":
        if (toy.prop === "broom") this.happenings.push(new Pile(toy, posting.pile ?? "crumbs"));
        return;
      case "chaser":
        this.happenings.push(new RunawayMarble(toy, this.slope));
        return;
      case "mender": {
        toy.x = side * MENDER_X;
        const hall = this.host.tunnel.halls[Math.floor(-home / HALL_LENGTH)]!;
        const flickers = this.chainIn(Math.floor(-home / HALL_LENGTH)) === "ladder";
        this.happenings.push(new Ladder(toy, flickers ? (isOn) => void (hall.lit || (hall.powered = isOn)) : null));
        return;
      }
      case "elephant":
        // He sits by himself where there is no string to hold.
        if (posting.loop?.[0]?.do !== "work") this.happenings.push(new DuckOnWheels(toy, posting.loop === undefined));
        return;
      case "stallholder":
        this.happenings.push(new Furniture("stall", side * 1.56, 0.03, home, { turn: (-side * Math.PI) / 2, size: [1, 0.72, 1] }, { shadow: 1.5 }));
        return;
      case "stoker":
        if (toy.prop === "shovel") this.happenings.push(new Furniture("snow", side * 2.22, 0.03, home + 0.72, { turn: random.range(0, 6), size: 1.35 }, { shadow: 1 }));
        return;
      case "sitter":
        // Half a blanket, until somebody else hasn't got one.
        if (of === 1) {
          const other = this.hire("sitter", Math.floor(-home / HALL_LENGTH), side, -home % HALL_LENGTH + 1.7, `${home}`, [work("stand", 600, "back")]);
          this.happenings.push(new SharedBlanket(toy, other, random.pick(WOOLS)));
        }
        return;
      case "queuer":
        if (looks.hat === "hardHat" && posting.isLead) this.happenings.push(new Furniture("bigParcel", side * 2.05, 0.03, home - 0.75, { turn: 0.2 }, { shadow: 1.2 }));
    }
  }
  private gather({ hall: jobHall, kind, count, prop }: Onlookers, hall: number): void {
    if (!this.isClaimed(hall)) return;
    const { quests, tunnel, services } = this.host;
    const { stopAt } = quests;
    // It rolls through these halls, and there is a pair in each.
    const isRolling = kind === "stoker";
    if (isRolling ? Math.abs(hall - jobHall) > 1 : stopAt === null || hall !== jobHall || Math.abs(stopAt + (hall + 0.5) * HALL_LENGTH) > HALL_LENGTH) return;
    const random = new Random(`${tunnel.halls[hall]!.data.hash}onlookers`);
    // Notes are big, and hide whoever is behind them.
    const isHidden = (side: -1 | 1) => tunnel.notesIn(hall).some((bay) => bay.side === side);
    const clear: -1 | 1 = isHidden(1) && !isHidden(-1) ? -1 : 1;
    const many = services.gfx.quality === "low" ? Math.ceil(count / 2) : count;
    const data = KINDS[kind];
    for (let i = 0; i < many; i++) {
      const side = isRolling ? (i % 2 ? 1 : -1) : i < BESIDE_STAGE.length ? clear : (-clear as -1 | 1);
      const z = isRolling ? -hall * HALL_LENGTH - 4 - i * 4.6 : stopAt! - BESIDE_STAGE[i % BESIDE_STAGE.length]!;
      const loop = [work("stand", 2 + i * 0.4, "back"), work("show", 1.2, "track"), work("stand", 1.4, "track")];
      const toy = new Toy({ data: { ...data, onPass: null }, side, z, behindDoor: 3, loop, ...(prop !== undefined && { prop }), head: i * 0.7 });
      const looks = dressed(kind, { color: data.colors[(i * 3 + hall) % data.colors.length]!, wood: random.pick(WOODS), size: random.range(0.92, 1.06), ...(this.look === "unfinished" && { hat: "hardHat" }) });
      this.residents.push({ toy, looks, hall, isQuiet: false, isOnlooker: true });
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
    this.lightStrings();
    this.serve(dt);
    const isTalking = services.talk.busy;
    const now: Now = { dt, wagonZ: z, speed, isCalm: this.calm > 0.5, sounds: isTalking || this.calm > 0.5 ? null : services.audio, puff: (x, y, at) => this.puff(x, y, at) };
    for (const resident of [...this.residents, ...this.actors]) this.step(resident, dt);
    for (const happening of this.happenings) if (z - happening.end < MOVE_FROM + HALL_LENGTH) happening.update(now);
    this.whistled = false;
    if (now.sounds) this.sound(now.sounds);
    this.residents = this.residents.filter((resident) => (resident.toy.isGone ? this.returns(resident) : z - resident.toy.z > -FORGOTTEN));
    this.happenings = this.happenings.filter(({ end }) => z - end > -FORGOTTEN);
    this.draw(dt);
  }

  private step(resident: Resident, dt: number): void {
    const { host, at } = this;
    const { toy, doorstep } = resident;
    const ahead = host.z - toy.z;
    if (toy.isGone || (!toy.orders && ahead > MOVE_FROM)) return;
    if (doorstep) at.copy(doorstep);
    else at.set(toy.x, toy.y + toy.data.height * 0.55, toy.z);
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
  /** A string comes on when he has touched it. If he never does, it does so by itself before anybody has to be in the dark. */
  private lightStrings(): void {
    const { tunnel, z, services } = this.host;
    for (const { toy } of this.residents) {
      if (toy.data !== KINDS.lamplighter || toy.beat.do !== "lead") continue;
      const hall = tunnel.halls[Math.floor((-toy.z - 1.6) / HALL_LENGTH)];
      if (!hall || hall.powered || hall.lit) continue;
      hall.powered = true;
      if (!services.talk.busy) services.audio.impact(0.05, 2.2, "glass", toy.side * 0.4);
    }
    for (const index of this.dark) {
      const hall = tunnel.halls[index];
      if (hall && !hall.powered && !hall.lit && z + index * HALL_LENGTH < 4) hall.powered = true;
    }
  }

  private serve(dt: number): void {
    this.serveIn -= dt;
    if (this.serveIn > 0 || this.calm > 0) return;
    if (this.look === "makeBelieve") {
      if (this.owedServices === 0) return;
      this.owedServices--;
      this.serveIn = 0.9;
    } else this.serveIn = SERVING;
    const { z } = this.host;
    for (const resident of this.residents) {
      const { queue, toy } = resident;
      if (!queue || z - toy.z < 7 || z - toy.z > MOVE_FROM || toy.beat.do === "leave") continue;
      queue.place++;
      if (queue.place < queue.of) {
        toy.home = queue.first - queue.place * QUEUE_STEP;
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
    toy.begin([walk(0), { do: "wait", until: "served", as: "stand", facing: "ahead" }]);
    return true;
  }

  /** Only the nearest few are heard, or it would be a hailstorm. */
  private sound(sounds: NonNullable<Now["sounds"]>): void {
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
    const { troupe, host, calm } = this;
    troupe.begin();
    for (const { toy, looks, isQuiet } of [...this.residents, ...this.actors]) {
      if (toy.isGone) continue;
      const ahead = host.z - toy.z;
      const { beat } = toy.shown;
      const isAsleep = "as" in beat && beat.as === "sleep";
      const isAbsorbed = "as" in beat && beat.as === "argue";
      const isWatching = toy.doing === "watch" || toy.orders?.look;
      // All the heads turn when the wagon goes by. After the bells have stopped, they don't.
      const isPassing = !isQuiet && !isAbsorbed && !toy.isMoving && ahead > -2 && ahead < 9;
      troupe.draw(toy, looks, { gazeAt: this.gazeOf(toy), attention: isAsleep ? 0 : isWatching || isPassing ? 1 : 0, dt });
    }
    for (const happening of this.happenings) if (calm < 1 || host.z - happening.end > -FORGOTTEN) happening.draw(troupe);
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

  dispose(): void {
    this.host.scene.remove(this.troupe.group);
    this.troupe.dispose();
  }
}
/** Metres past the stop where somebody can be seen beside a stage, and not behind it. */
const BESIDE_STAGE = [2.9, 3.7, 4.5];
const QUEUE_STEP = 0.82;
const MENDER_X = 1.86;
const MATRIX = new THREE.Matrix4();
const EYE: Point = { x: 0, y: EYES.y, z: 0 };
const TRAY = new THREE.Vector3(0, 1.1, 0);

/** Metres between two that share. */
const LAP = 0.62;
/** Two laps, one blanket. They move up a little when somebody comes. */
class SharedBlanket implements Happening {
  private readonly first: Toy;
  private readonly second: Toy;
  private readonly color: THREE.Color;
  /** 0: it is all his. 1: half of it is. */
  private shared: number;
  private isJoined: boolean;
  constructor(first: Toy, second: Toy, color: THREE.Color) {
    this.first = first;
    this.second = second;
    this.color = color;
    this.isJoined = second.loop.some((beat) => beat.do === "work" && beat.as === "sit");
    this.shared = this.isJoined ? 1 : 0;
  }
  get end(): number {
    return this.second.home;
  }
  update({ dt, wagonZ }: Now): void {
    const { first, second } = this;
    if (!this.isJoined && wagonZ - first.home < 12) {
      this.isJoined = true;
      second.begin([walk(second.home - first.home + LAP, "stroll"), ...staying("sit", "track")]);
    }
    if (this.isJoined && first.z - second.z < LAP + 0.15) this.shared = Math.min(1, this.shared + dt / 0.8);
  }
  draw(troupe: Troupe): void {
    const { first, second, shared } = this;
    const z = first.z + ((second.z - first.z) / 2) * shared;
    troupe.add("blanket", posed(MATRIX, first.x - first.side * 0.17, 0.04, z, { turn: (-first.side * Math.PI) / 2, size: [0.74 + shared * 0.62, 0.72, 1] }), this.color);
  }
}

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

const bodyOf = (kind: Kind): BodyId[] => (KINDS[kind].body === "peg" ? ["body", "head", ...KINDS[kind].hats] : KINDS[kind].body === "rat" ? ["rat"] : ["elephant"]);
const flameOf = (prop: PropId): BodyId[] => (prop === "pole" || prop === "lamp" ? ["flame"] : []);
const CHAIN_PARTS: Record<NonNullable<ReturnType<typeof chainIn>>, readonly BodyId[]> = {
  parcel: ["body", "head", "cap", "parcel"],
  dominoes: ["domino", "switch"],
  ratString: ["rat", "parcel", "bigParcel"],
  ladder: ["ladder"],
  papers: ["body", "head", "cap", "paper", "sheet"],
};
/** Only the shapes that this ride shows. */
export function partsFor(look: StyleId): Set<BodyId> {
  const { postings, chains, left = {}, spills = "marble" as const } = LIFE[look];
  const parts = new Set<BodyId>(["contact", "puff"]);
  const want = (...ids: BodyId[]) => {
    for (const id of ids) parts.add(id);
  };
  for (const { kind, prop = KINDS[kind].prop, extra, hat, loop = KINDS[kind].loop, pile = "crumbs" } of postings) {
    want(...bodyOf(kind));
    for (const held of [prop, extra, ...loop.map((beat) => (beat.do === "carry" ? beat.prop : null))]) if (held) want(held, ...flameOf(held));
    if (hat) want(hat);
    if (kind === "sweeper" && prop === "broom") want(pile === "mug" ? "mug" : "crumbs");
    if (loop.some((beat) => beat.do === "work" && beat.as === "sleep")) want("headAsleep");
    if (kind === "mender") want("ladder");
    if (kind === "chaser") want("marble");
    if (kind === "stallholder") want("stall");
    if (kind === "stoker" && prop === "shovel") want("snow");
    if (kind === "sitter") want("blanket");
    if (kind === "elephant") want("string", "duckCart", "duck");
    if (kind === "queuer" && hat === "hardHat") want("bigParcel");
  }
  for (const { kind, prop = KINDS[kind].prop } of ONLOOKERS[look] ?? []) want(...bodyOf(kind), ...(prop ? [prop] : []));
  for (const chain of Object.values(chains)) want(...CHAIN_PARTS[chain], ...(chain === "ratString" ? [spills] : []));
  want(...Object.values(left));
  return parts;
}
