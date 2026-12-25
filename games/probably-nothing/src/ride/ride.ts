import * as THREE from "three";
import type { CardId } from "../collapse/cards.ts";
import { FORKS } from "../collapse/forks.ts";
import type { Chapter, ChapterId } from "../../shared/chapters.ts";
import type { LevelData } from "../../shared/types.ts";
import type { SongId } from "../engine/audio.ts";
import { type Look, type LookId, OUTSIDE_AT } from "../engine/gaze.ts";
import { approach, clamp, smoothstep } from "../engine/math.ts";
import { Damage, wheelFor } from "../play/damage.ts";
import { Duck } from "../play/duck.ts";
import { type Grip, Hands, type Readable } from "../play/hands.ts";
import { jobsFor } from "../play/jobs/index.ts";
import { Souvenir } from "../play/keepsake.ts";
import { Life } from "../life/life.ts";
import { LooseToys } from "../play/loose.ts";
import { Physics } from "../play/physics.ts";
import type { Kept } from "../engine/raytrace-focus.ts";
import { type Job, Quests } from "../play/quest.ts";
import { Shelves } from "../play/shelf.ts";
import { Slip } from "../play/slip.ts";
import { littleHall, loadLittleThing, type LittleThing } from "../play/little-things.ts";
import { loadTemptations } from "../play/temptations/index.ts";
import type { Temptation } from "../play/temptations/temptation.ts";
import type { Place, Services } from "../services.ts";
import { RIDES } from "../together/lamp-list.ts";
import { holdingIn } from "../toys/holding.ts";
import { MaskOn } from "../toys/mask-on.ts";
import type { MaskId } from "../toys/masks.ts";
import { BARKS, ENVELOPES, STORY, type Line } from "../story/script.ts";
import { formatAnswer } from "../story/lines.ts";
import { ODD_HELLO } from "../story/odd-lines.ts";
import { type Note, RIDE_NOTES } from "../story/notes.ts";
import { Console, standBefore } from "../cabin/console.ts";
import { Cart, TUBE } from "../world/cart.ts";
import { Daylight, type DaylightChapter, type Gap } from "../world/daylight.ts";
import { sunnySide } from "../world/daylight-hours.ts";
import { SplashLights } from "../world/splash-lights.ts";
import { Dust } from "../world/dust.ts";
import { cornerLight, hallLamps, HALL_LENGTH } from "../world/hall-light.ts";
import { line, type Stretch } from "../world/line.ts";
import { drive } from "./driving.ts";
import { LINES } from "./lines.ts";
import { answerOf, Answers } from "./answers.ts";
import { clearScreen, PHOSPHOR_DIM, write } from "../world/screen.ts";
import { mayTakeAll } from "../world/tag-label.ts";
import { bayZ, COLD, Tunnel, type Hall, type StyleId, type ThingRecord } from "../world/tunnel.ts";
import type { Ending } from "./endings.ts";
import { loadEnding } from "./endings.ts";
import type { SetPiece } from "./set-piece.ts";
import { loadSetPiece } from "./set-pieces.ts";
import { DressingUp, mirrorHall } from "./dressing-up.ts";
import { LyingToy, lyingHall } from "./lying-toys.ts";
import { OddOne, showTheOddOne } from "./odd-one.ts";
import { loadRooms, roomHalls } from "./rooms/index.ts";
import type { Room } from "./rooms/room.ts";
import { loadSights, sightHalls } from "./sights/index.ts";
import type { Sight } from "./sights/sight.ts";
import type { Spot } from "./spot.ts";

const REACH = 23;
const DWELL_SECONDS = 0.2;
/** Degrees from top to bottom of what is seen. Upright screens would lose the walls. `atWork` is while the wagon stands for a job. */
const VIEW = { wide: 62, atWork: 53, upright: 78, fast: 72, leaningIn: 34, leaningOut: 44 };
/**
 * While the wagon stands for a job, and for some metres after it, since a tray hangs there until the wagon is
 * under it. The torch would burn a hole in what is that close, and the hall's lamp only shines at a share of
 * what it can. The head turns less, so that whoever reaches for one end of the tray still sees the other.
 */
const AT_WORK = { metres: 3.2, lamp: 0.75, turn: 0.45, turnNarrow: 0.12 };
/** Metres to the furthest thing that the eye goes to because the lamp is on it. Further off the lamp only sweeps by. */
const LOOKS_AT_WITHIN = 9;
/** Metres to the furthest hole that somebody looks out of, and not just at. */
const LOOKS_OUT_WITHIN = 14;
/** What the wagon tells its driver is within this many metres of its screen, and a slip within this of its middle. */
const WAGON_RADIUS = 0.75;
const SLIP_RADIUS = 0.3;
/** Somebody who breaks a wall makes a new list of holes, and the old ones are still where they were. */
const gapId = ({ side, z }: Gap) => `hole ${side} ${z}`;

const LOOKS: Record<DaylightChapter, { style: StyleId; song: SongId; fog: number; lamp?: number }> = {
  genesis: { style: "nursery", song: "bright", fog: 0.024 },
  dao: { style: "courthouse", song: "grand", fog: 0.028 },
  kitties: { style: "wool", song: "silly", fog: 0.028 },
  defi: { style: "market", song: "silly", fog: 0.028 },
  jpegs: { style: "theatre", song: "grand", fog: 0.026 },
  peg: { style: "towers", song: "grief", fog: 0.036 },
  merge: { style: "winter", song: "engine", fog: 0.034 },
  halt: { style: "makeBelieve", song: "grief", fog: 0.03 },
  weekend: { style: "bank", song: "uneasy", fog: 0.03 },
  letters: { style: "cutouts", song: "uneasy", fog: 0.044 },
  head: { style: "unfinished", song: "engine", fog: 0.036 },
  locks: { style: "lightsOn", song: "uneasy", fog: 0.03 },
  dyor: { style: "denim", song: "cabin", fog: 0.028 },
  morning: { style: "morning", song: "together", fog: 0.012 },
};

export interface RideResult {
  read: number;
  halls: number;
  records: number;
}

/** What rides on the wagon with the driver, besides what it is made of. */
interface Aboard {
  duck: Duck;
  slip: Slip;
  souvenir: Souvenir | null;
  oddOne: OddOne | null;
}
/** The hall of the first ride in which the duck turns up. */
const DUCK_LANDS_IN = 1;
/** The hall of the first ride in which the riddle on the wagon is pointed out: the lamp has been learned by then. */
const ODD_HELLO_IN = 8;
/** Until the first thing of all has been read, the wagon goes at this share of its speed, and no further than the first hall. */
const FIRST_LIGHT = 0.3;
/** On a short line the first hall may be an empty box, with nothing in it to learn on. */
const HALLS_OF_LESSON = 3;
/** The middle of a note beside the line, and what can be read on a tag. */
const NOTE = { x: 2.12, y: 1.7, radius: 0.65 };
const TAG_RADIUS = 0.16;
/** The red lever sticks here when there is no fast gear to be had. */
const LEVER_STICKS_AT = 0.4;

/** A ride that no chapter has: the looks of one, the sun of another, and its own words and end. See src/together/any-day.ts. */
export interface Trip {
  look: ChapterId;
  sun: ChapterId;
  lines: { hall: number; lines: Line[] }[];
  notes: { hall: number; note: Note }[];
  way: Stretch[];
  ending: Ending;
  /** Somebody aboard has never held the lamp. */
  teaches: boolean;
}

/** The hall in which this can be brought down, if there is one. */
const temptedIn = (look: string): number | undefined => Object.values(FORKS).flatMap((fork) => (fork && "ride" in fork && fork.ride === look ? [fork.hall] : []))[0];
/** Halls with a toy that somebody forgot, or with the mirror. */
const toyHalls = (look: string): number[] => [lyingHall(look), mirrorHall(look)].filter((hall) => hall !== null);
const claimedBy = (jobs: Job[], hall: number) => jobs.some(({ claims: [from, to] }) => hall >= from && hall <= to);

/** Down the mine and as far as the chapter goes. */
export class Ride implements Place {
  readonly scene: THREE.Scene;
  /** The driver's eyes in line space, where the whole ride is worked out. What is drawn is seen from where the line bends them to. */
  readonly camera = new THREE.PerspectiveCamera(62, 1, 0.03, 900);
  readonly services: Services;
  readonly chapter: Chapter;
  readonly level: LevelData;
  readonly tunnel: Tunnel;
  readonly cart: Cart;
  readonly result: RideResult = { read: 0, halls: 0, records: 0 };
  private readonly dust = new Dust();
  private readonly setPiece: SetPiece;
  private readonly answers: Answers;
  private readonly ending: Ending;
  private readonly aimPoint = new THREE.Vector3(0, 1.5, -12);
  /** The thing that the lamp points at, and else the hole that it points out of. */
  private aimedAt: { thing: THREE.Vector3 | null; gap: Gap | null } = { thing: null, gap: null };
  private readonly ray = new THREE.Raycaster();
  private readonly look = { yaw: 0, pitch: 0 };
  private readonly lines: { hall: number; lines: Line[] }[];
  private readonly barked = new Set<string>();
  private run = 0;
  private sinceRead = 9;
  private lastHall = -1;
  private joint = 0;
  private screenIn = 0;
  private arrived = false;
  private left = false;
  /** The end has come while the brake was on. */
  private isOver = false;
  z = 3;
  speed = 0;
  charge = 1;
  fast = false;
  braked = false;
  /** 0 to 1: how far the driver can turn to look round. Out in the open, a lot further. */
  headroom = 0;
  /** What the red lever does once the line has ended. */
  onLever: (() => void) | null = null;
  /** What a job does with the whistle, besides the noise. */
  onWhistle: (() => void) | null = null;
  /** Something the driver turns to by themselves. */
  glanceAt: THREE.Vector3 | null = null;
  private onDay: ((day: string | null) => void) | null = null;
  private readonly teaches: boolean;
  private isLesson = false;
  /** Things that aren't records and still answer to the lamp. */
  readonly spots: Spot[] = [];
  onDone: ((result: RideResult) => void) | null = null;
  /** It has all come down, because of something the player did twice. Whatever tempts them calls this once its own fall has been seen: the cloth comes next. */
  onCollapse: ((card: CardId) => void) | null = null;
  /** A fork has started to come down. Whoever closes the page now still keeps the card. */
  onFalling: ((card: CardId) => void) | null = null;
  /** Back to the cabin without seeing the end of it. */
  onQuit: (() => void) | null = null;
  /** The settings, on the cart's own set, with the brake on. */
  private readonly console: Console;
  private lean = 0;
  /** Set pieces and jobs hold the cart back with these: each is a share of its speed, and 0 stops it. */
  readonly brakes = new Map<string, number>();
  readonly hands: Hands;
  readonly quests: Quests;
  /** Loose toys, which fall over and roll away. */
  readonly physics: Physics;
  /** What the wagon has lost, and what stands in for it. */
  readonly damage: Damage;
  /** Jobs add no lights, or every shader would be made again. They take these, which cast no shadow, and put them back at 0. */
  readonly borrowedLights: readonly [THREE.PointLight, THREE.PointLight] = [new THREE.PointLight("#fff", 0, 6, 2), new THREE.PointLight("#fff", 0, 6, 2)];
  /** What shines in through the holes in the walls. A set piece may put lamps on in the house out there. */
  readonly daylight: Daylight;
  private readonly splashes: SplashLights;
  private readonly jobs: Job[];
  private readonly chapterLook: string;
  /** What the set piece and the ending have put in the scene. */
  private readonly props: THREE.Object3D[];
  private readonly talkers: Grip[];
  private readonly shelves: Shelves;
  private readonly aboard: Aboard;
  /** 1 while the wagon stands for a job, and until it is past it. */
  private atWork = 0;
  /** Where that was, last. */
  private workedAt = Infinity;
  /** Whoever lives beside the line. */
  life!: Life;
  /** For no reason at all. */
  private looseToys: LooseToys | null = null;
  /** What is better left alone. */
  private temptations: readonly Temptation[] = [];
  private readonly tempted: number | undefined;
  /** Halls that break the look of the ride, for a joke. */
  private rooms: readonly Room[] = [];
  private readonly roomHalls: readonly number[];
  /** What says which year it is, and nobody stops for. */
  private sights: readonly Sight[] = [];
  private readonly sightHalls: readonly number[];
  /** Something to touch, for a laugh. */
  private littleThing: LittleThing | null = null;
  private readonly littleHall: number | null;
  private lyingToy: LyingToy | null = null;
  private dressingUp: DressingUp | null = null;
  private readonly toyHalls: readonly number[];
  /** What the driver has on, and the duck with them. */
  private readonly maskOn: MaskOn;
  /** Where the lamp waits while a hand is full, and how far it has got there. */
  private readonly parked = { share: 0, at: new THREE.Vector3() };

  static async load(services: Services, chapter: Chapter, source: LevelData, look: string = chapter.id, trip?: Trip): Promise<Ride> {
    const sun = (trip?.sun ?? look) as DaylightChapter;
    const { style } = LOOKS[(trip?.look ?? look) as DaylightChapter];
    const level = structuredClone(source);
    const odd = trip ? undefined : RIDES.find((ride) => ride === look);
    const oddTags = odd && showTheOddOne(level, odd);
    const jobs = jobsFor(look).map((make) => make());
    const envelope = look === chapter.id ? ENVELOPES[chapter.id] : undefined;
    const block = envelope && !claimedBy(jobs, envelope.hall) && level.blocks[envelope.hall];
    if (block) block.targets = [{ kind: "envelope", label: "Ines to Lucía  $140", tx: "did it arrive?" }, ...block.targets.slice(0, 7)];
    const [tunnel, cart, setPiece, ending, daylight] = await Promise.all([
      Tunnel.load(level.blocks, style, sunnySide(sun)),
      Cart.load(services.gfx.shadowSize, services.input.usesTouch),
      loadSetPiece(look),
      trip?.ending ?? loadEnding(look, chapter, { found: services.save.data.cards, isStill: services.gfx.reducedMotion }),
      Daylight.load(services.gfx, sun),
      services.voices.prepare("cabin", "collapse", look, ...(trip?.teaches ? ["genesis"] : [])),
    ]);
    const scene = new THREE.Scene();
    const { gfx, input, audio } = services;
    const hands = new Hands({ scene, camera: gfx.camera, input, audio });
    const damage = await Damage.load({ cart, scene, sounds: audio });
    damage.set(wheelFor(chapter.id));
    const { wagon } = cart;
    const [duck, slip, souvenir] = await Promise.all([Duck.load({ wagon, hands, sounds: audio, say: (line) => services.talk.say([line]) }), Slip.load(wagon, audio), jobs.length ? Souvenir.load(chapter.id, wagon, audio) : null]);
    const { save, talk } = services;
    const oddOne = odd && oddTags ? OddOne.make({ ride: odd, oddTags, tunnel, wagon, sounds: audio, isFound: save.data.oddOnes.includes(odd), isStill: gfx.reducedMotion, saying: () => talk.line, onFound: ({ said }) => {
      save.data.oddOnes.push(odd);
      save.write();
      talk.interject(said);
    } }) : null;
    for (const { hall, note } of trip?.notes ?? (look === chapter.id ? RIDE_NOTES[chapter.id] : [])) tunnel.pin(note, hall);
    for (const { claims } of jobs) tunnel.claim(...claims);
    const tempted = trip ? undefined : temptedIn(look);
    if (tempted !== undefined) tunnel.claim(tempted);
    if (!trip) for (const hall of [...roomHalls(look), ...sightHalls(look)]) tunnel.claim(hall);
    if (!trip) tunnel.walk([...roomHalls(look), ...sightHalls(look)]);
    const little = trip ? null : littleHall(look);
    if (little !== null) tunnel.claim(little);
    if (!trip) for (const hall of toyHalls(look)) tunnel.claim(hall);
    const ride = new Ride({ services, chapter, level, look, tunnel, cart, setPiece, ending, jobs, scene, hands, damage, daylight, aboard: { duck, slip, souvenir, oddOne }, trip });
    ride.life = await Life.load(ride, style);
    const [looseToys] = await Promise.all([LooseToys.load({ scene, hands, physics: ride.physics, hashes: level.blocks.map(({ hash }) => hash), isClear: (hall) => !ride.isClaimed(hall) }), ...jobs.map((job) => job.load(ride))]);
    ride.looseToys = looseToys;
    if (!trip) [ride.temptations, ride.rooms, ride.littleThing, ride.lyingToy, ride.dressingUp, ride.sights] = await Promise.all([loadTemptations(look, ride), loadRooms(look, ride), loadLittleThing(look, ride), LyingToy.load(look, ride), DressingUp.load(look, ride, holdingIn(services, { scene, eyes: ride.camera, wordsFrom: "above" })), loadSights(look, ride)]);
    await ride.life.ready();
    // Everything the ride will ever show is in the scene by now, so that nothing has to be made ready on the way.
    scene.add(services.cueCard.group);
    line.bend(ride.scene);
    await gfx.prepare(scene);
    return ride;
  }

  private constructor({ services, chapter, level, look, tunnel, cart, setPiece, ending, jobs, scene, hands, damage, daylight, aboard, trip }: { services: Services; chapter: Chapter; level: LevelData; look: string; tunnel: Tunnel; cart: Cart; setPiece: SetPiece; ending: Ending; jobs: Job[]; scene: THREE.Scene; hands: Hands; damage: Damage; daylight: Daylight; aboard: Aboard; trip: Trip | undefined }) {
    this.services = services;
    this.chapter = chapter;
    this.level = level;
    this.tunnel = tunnel;
    this.cart = cart;
    this.setPiece = setPiece;
    this.answers = new Answers(trip ? null : answerOf(look, setPiece), () => audio.toot(0.6, 1));
    this.ending = ending;
    this.jobs = jobs;
    this.chapterLook = look;
    this.tempted = trip ? undefined : temptedIn(look);
    this.roomHalls = trip ? [] : roomHalls(look);
    this.sightHalls = trip ? [] : sightHalls(look);
    this.littleHall = trip ? null : littleHall(look);
    this.toyHalls = trip ? [] : toyHalls(look);
    this.scene = scene;
    this.hands = hands;
    this.damage = damage;
    this.daylight = daylight;
    this.aboard = aboard;
    this.spots.push(...(aboard.oddOne?.spots ?? []));
    this.teaches = trip?.teaches ?? false;
    this.lines = trip ? [...trip.lines] : look === chapter.id ? [...STORY[chapter.id].ride] : [];
    if (look === "genesis" && services.save.data.oddOnes.length === 0) this.lines.splice(this.lines.findIndex(({ hall }) => hall > ODD_HELLO_IN), 0, { hall: ODD_HELLO_IN, lines: [ODD_HELLO] });
    this.result.records = tunnel.halls.reduce((sum, hall) => sum + hall.records.length, 0);
    const { song, fog } = LOOKS[(trip?.look ?? look) as DaylightChapter];
    scene.fog = new THREE.FogExp2("#2b1a2c", fog);
    scene.background = new THREE.Color("#020203");
    scene.environment = services.environment;
    scene.environmentIntensity = 0.05;
    scene.add(tunnel.group, this.dust.points, ...this.borrowedLights, cornerLight());
    cart.addTo(scene);
    hallLamps.clear();
    hallLamps.on = true;
    tunnel.onLit = (hall) => this.lit(hall);

    this.console = new Console(services, cart.screen, { leave: () => this.resume(), goHome: () => this.onQuit?.(), rideDay: async (day) => this.answerWhichDay(day) });

    const { audio, talk, gfx, input } = services;
    talk.pan = { radio: -0.45, telephone: 0.3, intercom: 0, air: 0 };
    gfx.onQuality = (size) => cart.setShadowSize(size);
    audio.play(song);
    audio.gateMusic(1, 2);
    audio.setSpace(1);
    audio.setWind(0.05);
    input.aim.x = 0;
    input.aim.y = 0.05;
    line.lay(trip?.way ?? LINES[look] ?? [], { banks: !gfx.reducedMotion });
    line.bendLights(scene);
    daylight.setOpenings(tunnel.openings);
    daylight.addTo(scene);
    this.splashes = new SplashLights(tunnel.style.bounce.floor);
    scene.add(this.splashes.group);
    this.physics = new Physics({ floorY: 0, halfWidth: tunnel.style.wall, limit: gfx.quality === "low" || input.usesTouch ? 12 : 24 });
    this.physics.onImpact = ({ object, body }, speed) => audio.impact(body.mass, speed, object.userData["madeOf"], body.position.x / 4);
    this.shelves = new Shelves({ scene, tunnel, hands });
    this.shelves.onTug = () => this.bark("tug");
    this.quests = new Quests({ stage: { hands, talk, brakes: this.brakes, slip: aboard.slip }, wagon: this, jobs, remembers: services.save });
    const { onFinished } = this.quests;
    this.quests.onFinished = (job, byHand) => {
      onFinished?.(job, byHand);
      if (byHand) aboard.souvenir?.comeAboard();
    };
    const { duck } = aboard;
    this.maskOn = new MaskOn({ holding: holdingIn(services, { scene, eyes: this.camera, wordsFrom: "above" }), worn: services.save.data.worn, duck: duck.object });
    // Before she has sat down there is nobody to help.
    duck.onSeated = () => (this.quests.helper = duck.object);
    if (look !== "genesis") duck.sit();
    const controls = cart.wagon.controls({ onLever: () => this.changeGear(), onBrake: () => this.pause(), onWhistle: () => this.blowWhistle(), onHush: () => talk.skip(), leverRests: () => (this.fast ? 1 : 0), leverGoes: () => (this.canChangeGear ? 1 : LEVER_STICKS_AT) });
    for (const grip of controls) hands.add(grip);
    this.talkers = controls.filter(({ verb }) => verb === "press");
    hands.readables = () => this.readables();
    const before = new Set(scene.children);
    setPiece.start?.(this);
    ending.start(this);
    this.props = scene.children.filter((object) => !before.has(object));
    this.moveCamera(1);
    tunnel.update(0.01, this.z);
    this.showLine();
  }

  get hallIndex(): number {
    return clamp(Math.floor(-this.z / HALL_LENGTH), 0, this.tunnel.halls.length - 1);
  }
  get hall(): Hall {
    return this.tunnel.halls[this.hallIndex]!;
  }
  /** Whether a job, or something that is better left alone, needs this hall for itself. Everybody else keeps out of it. */
  isClaimed(hall: number): boolean {
    const { claims } = this.setPiece;
    return hall === this.tempted || hall === this.littleHall || this.toyHalls.includes(hall) || this.roomHalls.includes(hall) || this.sightHalls.includes(hall) || claimedBy(this.jobs, hall) || (claims != null && hall >= claims[0] && hall <= claims[1]);
  }
  /** A toy is in the hand, or the wagon stands before the mirror: the hands belong to that. */
  private get isHolding(): boolean {
    return this.lyingToy?.isHeld === true || this.dressingUp?.isBefore === true;
  }
  wear(id: MaskId): void {
    this.maskOn.wear(id);
  }
  /** Where the job in hand wants the cart to stand, if it does. */
  private get stopAt(): number | null {
    const { stopAt } = this.quests;
    // Behind it already: somebody has skipped ahead.
    return stopAt === null || this.z < stopAt - 0.5 ? null : stopAt;
  }
  get isNarrow(): boolean {
    return this.services.gfx.camera.aspect < 1;
  }
  /** The piece of paper that says what to do. */
  get slip(): Slip {
    return this.aboard.slip;
  }
  /** The cart stands still for a job. */
  get isStanding(): boolean {
    const { stopAt } = this;
    return stopAt !== null && this.z - stopAt < 0.05;
  }
  /** It has all been told before, so at the last stop there is only what there is to play with. */
  hasBeenOutside = false;
  /** Goes straight to the start of a hall. For tests, and for jumping. */
  skipTo(hall: number): void {
    this.hands.letGo();
    this.lyingToy?.drop();
    this.z = -clamp(hall, 0, this.tunnel.halls.length - 1) * HALL_LENGTH - 0.01;
    while (this.lines[0] && this.lines[0].hall < hall) this.lines.shift();
    this.lastHall = -1;
    this.moveCamera(1);
    this.showLine();
    this.services.gfx.forget();
  }
  /** Metres to the end of the tunnel. */
  get remaining(): number {
    return this.z - this.tunnel.endZ;
  }

  /** How much of the way is done, 0 to 1. */
  private get share(): number {
    return clamp(1 - (this.remaining - this.ending.stopShort) / (this.tunnel.halls.length * HALL_LENGTH), 0, 1);
  }

  pause(): void {
    if (this.braked || this.left || this.lyingToy?.isHeld || this.dressingUp?.isBusy || this.setPiece.putBack?.()) return;
    this.dressingUp?.hide(true);
    this.hands.letGo();
    this.services.input.releaseAll();
    this.braked = true;
    this.fast = false;
    this.console.open("settings");
    this.services.input.onKey = (event) => this.console.key(event);
    this.services.audio.brake();
    this.services.audio.hushMusic(0.25, 0.5);
  }
  /** Leans in to the calendar on the screen. Null if somebody has thought better of it. */
  askWhichDay(): Promise<string | null> {
    this.pause();
    this.console.open("day");
    return new Promise((done) => (this.onDay = done));
  }
  private answerWhichDay(day: string): boolean {
    const { onDay } = this;
    this.onDay = null;
    this.resume();
    onDay?.(day);
    return true;
  }
  private resume(): void {
    this.onDay?.(null);
    this.onDay = null;
    this.braked = false;
    this.dressingUp?.hide(false);
    this.services.input.onKey = null;
    this.services.input.releaseAll();
    this.services.gfx.renderer.domElement.style.cursor = "";
    this.services.audio.hushMusic(1, 1);
    if (this.isOver) this.finish();
  }
  private useConsole(dt: number): void {
    const { input, gfx } = this.services;
    // The console is read and not lit, so a finger presses what it is on.
    this.ray.setFromCamera(new THREE.Vector2(input.finger.x, input.finger.y), this.camera);
    const hit = this.ray.intersectObject(this.cart.screen.mesh)[0];
    gfx.renderer.domElement.style.cursor = this.console.point(hit?.uv ?? null) ? "pointer" : "default";
    if (this.lean > 0.7 && input.justPressed("press") && hit) this.console.press();
    if (input.justPressed("pause") && this.lean > 0.3) this.resume();
    this.console.update(dt);
    const { mesh } = this.cart.screen;
    gfx.looksAt = { as: "held", on: mesh, distance: mesh.getWorldPosition(new THREE.Vector3()).distanceTo(this.camera.position) };
  }
  /** What a careful driver would light next. */
  nextTarget(): THREE.Vector3 | null {
    for (const spot of this.spots) if (!spot.read && this.z - spot.position.z < 16 && this.z - spot.position.z > 1) return spot.position;
    for (const record of this.targets()) if (!record.read && this.z - record.position.z > 3) return record.position;
    return null;
  }
  get arrivedOutside(): boolean {
    return this.arrived && this.ending.stopShort < 0;
  }

  bark(kind: keyof typeof BARKS, once = true): void {
    if ((once && this.barked.has(kind)) || this.services.talk.busy || this.isStanding || this.temptations.some(({ isNear }) => isNear)) return;
    this.barked.add(kind);
    const options = BARKS[kind]!;
    void this.services.talk.say([options[Math.floor(Math.random() * options.length)]!]);
  }

  private lit(hall: Hall): void {
    const cold = hall.color.getHex() === COLD.getHex();
    const distance = Math.abs(-hall.index * HALL_LENGTH - this.z);
    if (cold) return this.services.audio.coldLamp();
    this.services.audio.clunk(clamp(1.1 - distance / 60, 0.15, 1));
  }

  private read(record: ThingRecord): void {
    const { audio } = this.services;
    this.run = this.sinceRead < 1.2 ? this.run + 1 : 0;
    this.sinceRead = 0;
    audio.read(this.run);
    this.result.read++;
    this.charge = Math.min(1, this.charge + (this.fast ? 0.004 : 0.022));
    if (this.tunnel.markRead(record)) {
      this.result.halls++;
      this.charge = Math.min(1, this.charge + (this.fast ? 0.01 : 0.09));
    }
    this.setPiece.onRead?.(this, record);
    if (record.data.kind === "envelope") {
      const { line } = ENVELOPES[this.chapter.id]!;
      const { save } = this.services;
      if (!save.data.stamps.includes(this.chapter.id)) save.data.stamps.push(this.chapter.id);
      save.write();
      void this.services.talk.say([line]);
    } else if (record.data.kind === "approval" && mayTakeAll(record.data.label)) this.bark("approval");
    else if (record.data.kind === "deploy") this.bark("deploy");
    this.screenIn = 0;
  }

  /** What the lamp is pointed at, helped along a little by whatever is close to it. The pointer is on what is seen, so this looks along the bent line. */
  private aim(): void {
    const { input, gfx } = this.services;
    line.seeThrough(this.camera, gfx.camera);
    this.ray.setFromCamera(new THREE.Vector2(input.aim.x, input.aim.y), gfx.camera);
    const { origin, direction } = this.ray.ray;
    const wallAtTheEnd = this.ending.stopShort > 0 ? this.tunnel.endZ - (this.ending.depth ?? 0) : -Infinity;
    line.march(this.ray.ray, this.z, 21, ({ x, y, z }) => Math.abs(x) > 2.7 || y < 0.1 || y > 3.7 || z < wallAtTheEnd, this.aimPoint);
    let [best, bestSeen] = [0.075, 0.075];
    let pick: THREE.Vector3 | null = null;
    /** That has been read is no reason to look away. */
    let thing: THREE.Vector3 | null = null;
    const to = new THREE.Vector3();
    for (const { position, read } of [...this.targets(), ...this.spots]) {
      line.toWorld(position, to).sub(origin);
      const distance = to.length();
      if (distance > REACH || to.dot(direction) < 2.2) continue;
      const angle = to.divideScalar(distance).angleTo(direction) + distance * 0.0012;
      if (angle < bestSeen) [bestSeen, thing] = [angle, position];
      if (!read && angle < best) {
        best = angle;
        pick = position;
      }
    }
    this.aimedAt = { thing, gap: thing ? null : this.daylight.gapAt(this.aimPoint) };
    if (pick) this.aimPoint.lerp(pick, 0.8);
  }
  /** While a hand is full the lamp shows where the thing goes, and the pointer is free to carry it there. */
  private parkLight(dt: number): void {
    const { lightAt } = this.quests;
    if (lightAt) this.parked.at.copy(lightAt);
    this.parked.share = approach(this.parked.share, lightAt ? 1 : 0, 10, dt);
    this.aimPoint.lerp(this.parked.at, this.parked.share);
  }
  /** What somebody looks at: what is in their hand, what they lean in to, what the pointer or the lamp is on, and the world outside. */
  private get seen(): Look | null {
    const { hands, aimedAt: { thing, gap }, services: { input } } = this;
    const { lookedAt, leaningTo, readableUnderPointer } = hands;
    const outside = (on: unknown): Look => ({ as: "outside", on, distance: OUTSIDE_AT });
    const lookAt = (as: LookId, on: unknown, middle: THREE.Vector3): Look => ({ as, on, distance: Math.max(0.3, line.toWorld(middle).distanceTo(this.services.gfx.camera.position)) });
    if (lookedAt) return lookAt(lookedAt === hands.held ? "held" : "thing", lookedAt, hands.pointOf(lookedAt));
    if (leaningTo) return leaningTo.isOutside ? outside(leaningTo.id) : lookAt("held", leaningTo.id, leaningTo.at);
    if (readableUnderPointer && !readableUnderPointer.isOutside) return lookAt("thing", readableUnderPointer.id, readableUnderPointer.at);
    if (thing && this.z - thing.z < LOOKS_AT_WITHIN) return lookAt("lit", thing, thing);
    // A finger that has let go has stopped looking out, and wants its wagon back.
    // A hole in the roof is straight ahead of whoever just rides.
    if (gap && gap.side !== 0 && this.z - gap.z < LOOKS_OUT_WITHIN && !(input.byTouch && !input.held.has("press"))) return outside(gapId(gap));
    return null;
  }
  /** What has to be readable while the eye is on something else. The wagon gives way only to the world outside, and the job in hand to nothing. */
  private *kept(): Generator<Kept> {
    const { gfx } = this.services;
    yield { at: this.cart.screen.mesh.getWorldPosition(new THREE.Vector3()), radius: WAGON_RADIUS, share: 1 - smoothstep(0.35, 0.9, gfx.outside) };
    const slip = this.quests.current && this.aboard.slip.at;
    if (slip) yield { at: slip, radius: SLIP_RADIUS, share: 1 };
    for (const grip of this.hands.breathing) yield { at: this.hands.pointOf(grip), radius: grip.radius * 1.2, share: 1 };
  }
  private useEyes(): void {
    const { gfx } = this.services;
    gfx.looksAt = this.seen;
    gfx.kept = [...this.kept()].map((kept) => ({ ...kept, at: line.toWorld(kept.at) }));
  }
  /** There is only the torch to work by here. */
  private get staysDark(): boolean {
    return this.chapterLook === "locks" || (this.chapterLook === "letters" && this.hallIndex === 40);
  }
  /** Somebody has left a light on where there is work to do. */
  private lightTheJob(dt: number): void {
    const { hall } = this;
    if (!this.isStanding || this.staysDark) return;
    if (!hall.lit) {
      hall.lit = hall.powered = true;
      // Past the flicker of a lamp that has just been switched on.
      hall.since = 9;
      hall.goal = 0;
    }
    hall.goal = approach(hall.goal, hall.bright * AT_WORK.lamp, 1.6, dt);
  }
  /** What there is to read with one's own eyes: notes, and the tags of things. */
  private *readables(): Generator<Readable> {
    for (let hall = this.hallIndex; hall <= this.hallIndex + 1; hall++) {
      if (this.tunnel.halls[hall]) for (const { side, bay } of this.tunnel.notesIn(hall)) yield { id: `note ${hall} ${side} ${bay}`, at: new THREE.Vector3(side * NOTE.x, NOTE.y, -hall * HALL_LENGTH - bayZ(bay)), radius: NOTE.radius };
    }
    for (const { tag } of this.targets()) yield { id: tag, at: new THREE.Vector3().setFromMatrixPosition(tag), radius: TAG_RADIUS };
    if (this.aboard.oddOne && !this.arrivedOutside) yield this.aboard.oddOne.toRead;
    const { gap } = this.aimedAt;
    if (gap && gap.side !== 0 && this.z - gap.z < LOOKS_OUT_WITHIN) yield { id: gapId(gap), at: new THREE.Vector3(gap.x, gap.y, gap.z), radius: Math.hypot(gap.width, gap.height) / 2, isOutside: true };
  }
  /** Nobody knows yet what a lamp is for here: the first thing glows, and the wagon takes its time until it is lit. */
  private teachTheLamp(): void {
    if (this.chapterLook !== "genesis" && !this.teaches) return;
    const isLesson = this.result.read === 0 && this.hallIndex < (this.teaches ? HALLS_OF_LESSON : 1);
    if (!isLesson && !this.isLesson) return;
    this.isLesson = isLesson;
    if (!isLesson) {
      this.brakes.delete("first light");
      this.hands.breathing = [];
      return;
    }
    // A short line is slow already.
    if (!this.teaches) this.brakes.set("first light", FIRST_LIGHT);
    const first = this.hall.records.find(({ position, thing }) => thing && this.z - position.z > 1);
    const grip = first && this.shelves.gripOf(first);
    this.hands.breathing = grip ? [grip] : [];
  }
  private *targets(): Generator<ThingRecord> {
    for (let i = this.hallIndex; i <= this.hallIndex + 2; i++) yield* this.tunnel.halls[i]?.records ?? [];
  }

  private readByLight(dt: number): void {
    if (this.cart.power < 0.15) return;
    for (const record of this.targets()) {
      if (record.read) continue;
      const ahead = this.z - record.position.z;
      if (ahead < 0.6 || ahead > (this.aboard.oddOne?.reachOf(record.data) ?? REACH)) continue;
      // In the fast gear the lamp takes in the whole hall.
      const light = this.fast ? (ahead < 12 ? 1 : 0) : this.cart.lights(record.position);
      if (light > 0.12) {
        record.progress += (dt * (0.55 + light * 0.45)) / (this.fast ? 0.1 : DWELL_SECONDS);
        if (record.progress >= 1) this.read(record);
      } else record.progress = Math.max(0, record.progress - dt * 2);
    }
  }

  /** The lever can be pulled all the way: for the fast gear, to go on without a job, or to go home. */
  private get canChangeGear(): boolean {
    return this.arrived || this.isStanding || this.fast || (this.charge > 0.12 && !this.damage.isBroken);
  }
  private changeGear(byKey = false): void {
    const { audio } = this.services;
    if (this.arrived) return this.onLever?.();
    if (this.isStanding) return this.quests.leave(byKey);
    if (!this.canChangeGear) return audio.denied();
    this.fast = !this.fast;
    if (this.fast) audio.fastGear();
  }

  private drive(dt: number): void {
    const { input, audio, talk } = this.services;
    // With the brake on, the keys are the console's.
    if (!this.braked && input.justPressed("fast")) {
      if (this.dressingUp?.isBefore) this.dressingUp.goOn();
      else if (!this.isHolding) this.changeGear(true);
    }
    const isFlat = this.charge < 0.03;
    const stopAt = Math.max(this.tunnel.endZ + this.ending.stopShort, this.stopAt ?? -Infinity, this.dressingUp?.stopAt ?? -Infinity);
    const { braked, isStanding } = this;
    Object.assign(this, drive({ z: this.z, speed: this.speed, fast: this.fast && !isFlat }, { stopAt, braked, isReaching: this.hands.reaching, brakes: this.brakes.values() }, dt));
    if (!this.arrived && this.remaining - this.ending.stopShort <= 0.12) {
      this.arrived = true;
      if (this.arrivedOutside) this.aboard.oddOne?.putAway();
      this.speed = 0;
      audio.brake();
      void this.ending.arrive(this).then(() => this.finish());
    }
    if (this.isStanding && !isStanding) audio.creak(1.3);
    if (this.speed > 0.5 && !this.arrived && !this.isStanding) this.charge = Math.max(0, this.charge - dt * (this.fast ? 0.1 : 0.017));
    if (isFlat) this.bark("flat");
    this.cart.power = isFlat ? (this.chapterLook === "locks" ? 0.22 : 0.6) : 0.62 + 0.38 * Math.min(1, this.charge * 2.4);
    if (isStanding) this.workedAt = this.z;
    this.atWork = approach(this.atWork, this.workedAt - this.z < AT_WORK.metres ? 1 : 0, 4, dt);
    if (!this.staysDark) this.cart.power *= 1 - this.atWork;
    for (const { torch } of this.temptations) this.cart.power *= torch;
    this.cart.charge.value = this.charge;
    this.joint += this.speed * dt;
    if (this.joint > HALL_LENGTH / 2) {
      this.joint = 0;
      audio.railJoint(this.speed);
    }
    audio.setCart(this.speed);
    if (!braked && talk.busy && input.justPressed("skip")) talk.skip();
  }

  private blowWhistle(): void {
    this.services.audio.toot();
    this.answers.toot();
    this.life.whistle();
    for (const room of this.rooms) room.whistle();
    if (this.onWhistle) this.onWhistle();
    else this.maskOn.trick();
  }
  private finish(): void {
    if (this.left) return;
    if (this.braked) {
      this.isOver = true;
      return;
    }
    this.left = true;
    this.onDone?.(this.result);
  }

  private moveCamera(dt: number): void {
    const { input, gfx } = this.services;
    const { camera } = this;
    const still = gfx.reducedMotion ? 0.4 : 1;
    // What is to be pressed stays where it is while the hand goes there.
    const follows = this.isHolding ? 0.12 : 1;
    let yaw = -input.aim.x * follows * (0.42 + this.headroom * 0.55) * (1 + ((this.isNarrow ? AT_WORK.turnNarrow : AT_WORK.turn) - 1) * this.atWork);
    let pitch = input.aim.y * follows * 0.2 - 0.09;
    const { leaningTo } = this.hands;
    const lookAt = leaningTo?.at ?? this.glanceAt;
    if (lookAt) {
      const to = lookAt.clone().sub(camera.position);
      yaw = Math.atan2(-to.x, -to.z) + yaw * 0.12;
      pitch = Math.atan2(to.y, Math.hypot(to.x, to.z)) + pitch * 0.12;
    }
    const rate = leaningTo ? 4 : lookAt ? 1.6 : 5;
    this.look.yaw = approach(this.look.yaw, yaw, rate, dt);
    this.look.pitch = approach(this.look.pitch, pitch, rate, dt);
    const { eye, body } = this.cart;
    camera.position.set(eye.x, eye.y + body.position.y * still, eye.z + this.z);
    camera.rotation.set(this.look.pitch + body.rotation.x * still, this.look.yaw, body.rotation.z * still, "YXZ");
    const ordinary = this.isNarrow ? VIEW.upright : this.isStanding ? VIEW.atWork : VIEW.wide;
    const wanted = leaningTo ? (leaningTo.isOutside ? VIEW.leaningOut : VIEW.leaningIn) : this.fast && still === 1 ? Math.max(ordinary, VIEW.fast) : ordinary;
    camera.fov = approach(camera.fov, wanted, 4, dt);
    this.lean = approach(this.lean, this.braked ? 1 : 0, 5, dt);
    if (this.lean > 0.002) {
      camera.fov += (40 - camera.fov) * this.lean;
      const before = standBefore(this.cart.screen.mesh, TUBE, camera, camera.fov);
      camera.position.lerp(before.position, this.lean);
      camera.quaternion.slerp(before.quaternion, this.lean);
    }
    camera.aspect = gfx.camera.aspect;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
  }

  /** Bends everything, whatever was added since, and looks at it from the driver's seat. */
  private showLine(): void {
    line.bend(this.scene);
    line.seeThrough(this.camera, this.services.gfx.camera);
  }

  update(dt: number): void {
    this.cart.wagon.narrow = this.isNarrow;
    this.drive(dt);
    this.moveCamera(dt);
    if (this.braked) {
      this.useConsole(dt);
      this.cart.update(dt, this.z, this.speed, this.aimPoint);
    } else this.play(dt);
    this.tunnel.update(dt, this.z);
    this.daylight.along = this.share;
    this.daylight.update(dt, this.z, this.camera);
    this.splashes.update(dt, this.daylight, this.services.gfx.camera.position);
    this.showLine();
  }
  /** Everything that waits while the brake is on. */
  private play(dt: number): void {
    const { audio, talk, input } = this.services;
    this.sinceRead += dt;
    this.aim();
    this.parkLight(dt);
    this.cart.update(dt, this.z, this.speed, this.aimPoint);
    this.shelves.update(this.hallIndex);
    this.teachTheLamp();
    // One thing at a time: she doesn't ask for anything once there is a job.
    if (this.quests.current) this.aboard.duck.settle();
    this.aboard.duck.update(dt);
    for (const grip of this.talkers) grip.enabled = talk.busy;
    if (!this.isHolding) this.hands.update(dt);
    this.quests.update(dt);
    for (const temptation of this.temptations) temptation.update(dt);
    for (const room of this.rooms) room.update(dt);
    for (const sight of this.sights) sight.update(dt);
    this.littleThing?.update(dt);
    this.lyingToy?.update(dt);
    this.dressingUp?.update(dt);
    this.maskOn.isAtMirror = this.dressingUp?.isBefore === true;
    this.maskOn.update(dt);
    this.looseToys?.update(dt, this.z);
    this.physics.update(dt, this.z);
    this.life.update(dt);
    this.damage.update(dt, this.speed);
    this.aboard.slip.update(dt, this.quests, this.isNarrow);
    this.aboard.souvenir?.update(dt);
    this.aboard.oddOne?.update(dt, this.isNarrow);
    if (!this.isHolding) this.useEyes();
    this.lightTheJob(dt);
    this.readByLight(dt);
    const index = this.hallIndex;
    if (index !== this.lastHall) {
      this.lastHall = index;
      const { data } = this.hall;
      audio.setHash(data.hash);
      if (this.level.whale?.block === data.number) this.bark("whale");
      while (this.lines[0] && this.lines[0].hall <= index) void talk.say(this.lines.shift()!.lines);
      if (index >= DUCK_LANDS_IN) this.aboard.duck.land();
      this.setPiece.enter?.(this, this.hall);
    }
    for (const spot of this.spots) spot.update(this, dt);
    this.setPiece.update?.(this, dt);
    this.answers.update(dt, { isBusy: talk.busy || this.quests.current !== null || this.arrived, isAboutToPull: this.hands.hovered?.id === "whistle" });
    this.ending.update(this, dt);
    this.dust.update(dt, this.camera.position, this.cart, this.services.gfx.drawnHeight);
    this.screenIn -= dt;
    if (this.screenIn <= 0) {
      this.screenIn = 0.25;
      this.drawScreen();
    }
    if (input.justPressed("pause")) this.pause();
  }

  /** Right after each picture. */
  afterPicture(dt: number): void {
    this.dressingUp?.afterPicture(dt);
  }
  /** For whoever plays by himself, and wants no mask. */
  goOnFromMirror(): void {
    this.dressingUp?.goOn();
  }

  private drawScreen(): void {
    const { screen } = this.cart;
    const { data } = this.hall;
    const context = clearScreen(screen);
    const word = this.temptations.find(({ everySign }) => everySign)?.everySign;
    if (word) {
      write(context, word, screen.canvas.width * 0.12, screen.canvas.height * 0.62, screen.canvas.height * 0.36, undefined, 600, screen.canvas.width * 0.76);
      return screen.commit();
    }
    context.save();
    context.scale(screen.canvas.width / 512, screen.canvas.height / 384);
    write(context, this.level.chainName.toUpperCase(), 34, 52, 24, PHOSPHOR_DIM);
    write(context, new Date(data.time * 1000).toISOString().slice(0, 10), 330, 52, 24, PHOSPHOR_DIM);
    write(context, data.number.toLocaleString("en-US"), 32, 116, 58, undefined, 600);
    // It jumps when there is one more.
    const isNews = this.sinceRead < 0.25 && this.result.read > 0;
    write(context, `${this.result.read} read`, 34, isNews ? 176 : 172, isNews ? 46 : 32);
    const width = 444;
    context.strokeStyle = PHOSPHOR_DIM;
    context.lineWidth = 2;
    context.strokeRect(34, 190, width, 16);
    context.fillStyle = PHOSPHOR_DIM;
    context.fillRect(37, 193, (width - 6) * this.share, 10);
    const { run } = this.services.backend;
    if (run) {
      const { progress, spec } = run;
      write(context, `reading ${spec.contract.name}`, 34, 252, 24, PHOSPHOR_DIM, 500, width);
      write(context, progress.status === "realtime" ? "and still going" : progress.status, 34, 284, 24, PHOSPHOR_DIM);
      const decimals = spec.measure.kind === "sum" ? spec.measure.decimals : 0;
      write(context, formatAnswer(progress.answer, decimals), 32, 340, 44, undefined, 600, width);
    } else if (data.baseFee) write(context, `to get in: ${data.baseFee < 1 ? data.baseFee : Math.round(data.baseFee).toLocaleString("en-US")} gwei`, 34, 252, 26, PHOSPHOR_DIM);
    this.setPiece.screen?.(this, context);
    context.restore();
    screen.commit();
  }

  dispose(): void {
    const { audio, gfx } = this.services;
    gfx.onQuality = null;
    gfx.renderer.domElement.style.cursor = "";
    this.services.input.onKey = null;
    for (const job of this.jobs) job.dispose();
    this.life.dispose();
    this.looseToys?.dispose();
    for (const temptation of this.temptations) temptation.dispose();
    for (const room of this.rooms) room.dispose();
    for (const sight of this.sights) sight.dispose();
    this.littleThing?.dispose();
    this.lyingToy?.dispose();
    this.dressingUp?.dispose();
    this.maskOn.dispose();
    this.daylight.dispose();
    this.splashes.dispose();
    this.aboard.slip.dispose();
    this.aboard.souvenir?.dispose();
    this.aboard.oddOne?.dispose();
    this.shelves.dispose();
    this.damage.dispose();
    this.hands.dispose();
    this.setPiece.dispose?.();
    this.ending.dispose?.();
    for (const prop of this.props) scrapWithMaterials(prop);
    this.tunnel.dispose();
    this.cart.dispose();
    this.dust.dispose();
    hallLamps.on = false;
    line.off();
    gfx.looksAt = null;
    gfx.kept = [];
    for (const set of [audio.setCart, audio.setRigs, audio.setSteam, audio.cryo, audio.hum, audio.musicBox]) set.call(audio, 0);
  }
}

/** Frees what was made for one ride only, and its materials. What they share with others comes back by itself when it is next drawn. */
function scrapWithMaterials(root: THREE.Object3D): void {
  root.traverse((node) => {
    if (node instanceof THREE.Light) node.dispose();
    if (!(node instanceof THREE.Mesh)) return;
    node.geometry.dispose();
    for (const material of [node.material].flat() as THREE.MeshStandardMaterial[]) {
      for (const picture of [material.map, material.emissiveMap]) if (picture instanceof THREE.CanvasTexture) picture.dispose();
      material.dispose();
    }
  });
}
