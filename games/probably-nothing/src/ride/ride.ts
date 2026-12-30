import * as THREE from "three";
import type { CardId } from "../collapse/cards.ts";
import { Closer, type Frame, frameAround, smallestAt } from "../engine/closer.ts";
import { FORKS } from "../collapse/forks.ts";
import type { Chapter, ChapterId } from "../../shared/chapters.ts";
import type { LevelData } from "../../shared/types.ts";
import type { SongId } from "../engine/audio.ts";
import { AHEAD, type Look, OUTSIDE_AT } from "../engine/gaze.ts";
import { approach, clamp, smoothstep } from "../engine/math.ts";
import { Damage, wheelFor } from "../play/damage.ts";
import { Duck } from "../play/duck.ts";
import { type Grip, Hands, type Readable } from "../play/hands.ts";
import { jobsFor } from "../play/jobs/index.ts";
import { Souvenir } from "../play/keepsake.ts";
import { Life } from "../life/life.ts";
import { LooseToys } from "../play/loose.ts";
import { Physics, type Surroundings } from "../play/physics.ts";
import type { Kept } from "../engine/raytrace-focus.ts";
import { turnsFor } from "../engine/turns-for.ts";
import { type Job, PRAISE, Quests } from "../play/quest.ts";
import { Shelves } from "../play/shelf.ts";
import { Slip } from "../play/slip.ts";
import { littleHall, loadLittleThing, type LittleThing } from "../play/little-things.ts";
import { loadTemptations } from "../play/temptations/index.ts";
import type { Temptation } from "../play/temptations/temptation.ts";
import type { Place, Services } from "../services.ts";
import { RIDES } from "../together/rides.ts";
import { holdingIn } from "../toys/holding.ts";
import { MaskOn } from "../toys/mask-on.ts";
import type { MaskId } from "../toys/masks.ts";
import { BARKS, ENVELOPES, type Line, MORNING, type RideLines, type SceneAbout, STORY } from "../story/script.ts";
import { formatAnswer } from "../story/lines.ts";
import { type NotePlace, RIDE_NOTES } from "../story/notes.ts";
import { Console, standBefore } from "../cabin/console.ts";
import { Cart, TUBE } from "../world/cart.ts";
import { Daylight, type DaylightChapter, type Gap } from "../world/daylight.ts";
import { sunnySide } from "../world/daylight-hours.ts";
import { SplashLights } from "../world/splash-lights.ts";
import { Dust } from "../world/dust.ts";
import { cornerLight, hallLamps, HALL_LENGTH } from "../world/hall-light.ts";
import { line, type Stretch } from "../world/line.ts";
import { CRUISE, Driver, type Orders, type Way } from "./driving.ts";
import { LINES } from "./lines.ts";
import { answerOf, Answers } from "./answers.ts";
import { clearScreen, PHOSPHOR_DIM, wrap, write } from "../world/screen.ts";
import { FONTS } from "../engine/text.ts";
import { yearOf } from "../world/year.ts";
import { TAG } from "../world/hall-plan.ts";
import { mayTakeAll, tagOf } from "../world/tag-label.ts";
import { bayZ, COLD, Tunnel, type Hall, type StyleId, type ThingRecord } from "../world/tunnel.ts";
import { scrapWithPictures } from "../world/workshop.ts";
import type { Ending } from "./endings.ts";
import { loadEnding } from "./endings.ts";
import type { SetPiece } from "./set-piece.ts";
import { loadSetPiece } from "./set-pieces.ts";
import { DressingUp, mirrorHall } from "./dressing-up.ts";
import { LyingToy, lyingHalls } from "./lying-toys.ts";
import { hideGems } from "./gems.ts";
import { OddOne } from "./odd-one.ts";
import { loadRooms, roomHalls } from "./rooms/index.ts";
import type { Room } from "./rooms/room.ts";
import type { People } from "./rooms/people.ts";
import { loadPeople, loadSights, sightHalls, sightSides } from "./sights/index.ts";
import type { Sight } from "./sights/sight.ts";
import type { Spot } from "./spot.ts";
import { TrailingLight } from "./trailing-light.ts";
import { Finger } from "../engine/finger.ts";
import { TouchedDucks } from "./touched-ducks.ts";
import { beside, Head, type Looking, Steering } from "./steering.ts";
import { looksStraightAt, USUAL_RADIUS } from "./looked-at.ts";
import { PlainSight } from "./plain-sight.ts";
import { Storyteller } from "./storyteller.ts";
import { type Stop, stopFor, stopsOf, stopsOnTrip } from "./stops.ts";
import type { Tale } from "./tale.ts";
import { entriesOf, type Entry, type Sighting, ToldWhenSeen } from "./told-when-seen.ts";
import { drawOtherDays } from "./when.ts";
import { YearCounter } from "./year-counter.ts";

const REACH = 23;
const DWELL_SECONDS = 0.2;
/** Degrees from top to bottom of what is seen. Upright screens would lose the walls. `atWork` is while the wagon stands for a job. */
const VIEW = { wide: 62, atWork: 56, upright: 78, fast: 72, leaningIn: { most: 34, least: 14, room: 1.35 }, leaningOut: 44 };
/**
 * While the wagon stands for a job, and for some metres after it, since a tray hangs there until the wagon is
 * under it. The torch would burn a hole in what is that close, and the hall's lamp only shines at a share of
 * what it can. The head turns less, so that whoever reaches for one end of the tray still sees the other.
 */
const AT_WORK = { metres: 3.2, lamp: 0.75, turn: 0.45, turnNarrow: 0.12 };
/** Metres from the driver's eyes to the front of the wagon, and from its middle to its side. The lamp can't shine on what is in there. */
const WAGON = { front: 2, side: 0.95 };
/** How fast the lamp goes over from what is near to what is far. There in a twentieth of a second. */
const LAMP_TURNS = 60;
/** Metres to the furthest scene that is kept sharp whatever the pointer is on. */
const SCENE_WITHIN = 14;
/** Metres to the furthest hole that somebody looks out of, and not just at. */
const LOOKS_OUT_WITHIN = 14;
/** What the wagon tells its driver is within this many metres of its screen, and a slip within this of its middle. */
const WAGON_RADIUS = 0.75;
const SLIP_RADIUS = 0.3;
/** Somebody who breaks a wall makes a new list of holes, and the old ones are still where they were. */
const gapId = ({ side, z }: Gap) => `hole ${side} ${z}`;

export const LOOKS: Record<DaylightChapter, { style: StyleId; song: SongId; fog: number; lamp?: number }> = {
  genesis: { style: "nursery", song: "bright", fog: 0.024 },
  dao: { style: "courthouse", song: "grand", fog: 0.028 },
  kitties: { style: "wool", song: "silly", fog: 0.028 },
  defi: { style: "market", song: "silly", fog: 0.028 },
  jpegs: { style: "theatre", song: "grand", fog: 0.026 },
  peg: { style: "towers", song: "grief", fog: 0.036 },
  merge: { style: "winter", song: "engine", fog: 0.034 },
  halt: { style: "makeBelieve", song: "grief", fog: 0.03 },
  weekend: { style: "bank", song: "uneasy", fog: 0.03 },
  letters: { style: "cutouts", song: "uneasy", fog: 0.034 },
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
/** On a short line the first hall may be an empty box, with nothing in it to learn on. */
const HALLS_OF_LESSON = 3;
/** Seconds that the year takes to get there: at the start and the end of a ride, and between two halls. The wagon waits for the first. */
const YEARS_RUN = { far: 1.6, near: 0.8 };
/** Metres that the last words stay up for, once the wagon goes on. */
const LEFT_UP_FOR = 5;
/** Metres before a stop from which its scene is told of, so that the wagon need not dawdle there until all is said, and past it. */
const [TOLD_FROM, TOLD_UNTIL] = [13, 2.5];
/** Metres before it from which it is told of even if it isn't in the picture yet: somebody may be looking elsewhere. */
const TOLD_UNSEEN_FROM = 3;
/** Metres that a thing beside the line is out of an upright picture sooner than out of a wide one. */
const OUT_OF_UPRIGHT_SOONER = 2.5;
/** Metres from the middle of a thing on a shelf to its edge. */
const RECORD_RADIUS = 0.2;
/** What GM-9 has to say about a kind of thing, wherever it turns up. */
const ANYWHERE: readonly RideLines[] = [
  { hall: 0, about: "approval", lines: BARKS["approval"]! },
  { hall: 0, about: "approval", lines: BARKS["approvalAgain"]! },
];
/** Halves of the height of the picture between a finger and the thing that it is still on. */
const BESIDE_FINGER = 0.1;
/** Halves of the picture that a finger goes before it is on something else. */
const SLIDES_OFF = 0.14;
/** Metres that anybody can throw something. */
const THROWN_AT_MOST = 12;
/** The part of a duck a metre tall that a toy bounces off. */
const DUCK_BODY = { up: 0.42, radius: 0.36 };
/** Rides on which people lost what they had, and the hall from which it gets frightening. */
const QUIET_RIDES: readonly string[] = ["peg", "halt", "weekend"];
const FRIGHTENING_FROM: Partial<Record<string, number>> = { letters: 4, head: 20 };
/** Metres ahead between which GM-9 glances at a scene that rushes by. */
const RUSHES_BY = { from: 12, to: 4 };
/** Radians beside the way ahead at which something is as far to the side as he looks. */
const BESIDE = 0.35;
/** The middle of a note beside the line, and what can be read on a tag. */
const NOTE = { x: 1.8, y: 1.7, radius: 0.65 };
const TAG_RADIUS = 0.16;
/** Where a ride begins, in line space: nobody goes back further. */
const STARTS_AT = 3;
/** What the lamp uses up in a metre. */
const DRAINS = { usual: 0.0027, fast: 0.0077 };
/** Metres that the wagon rolls for each pixel of the mouse wheel. */
const METRES_A_PIXEL = 0.004;
/** Shares of half the picture that a pointer moves before the wagon goes by the eyes again, and not by the keys. */
const EYES_AGAIN = 0.15;
/** Radians from which the line behind the wagon comes into the picture. */
const LOOKS_ROUND = 0.9;
/** Radians. Whoever has turned the head this far doesn't want it led anywhere. */
const TURNED = 0.12;
/** Radians below the way ahead that the driver looks, to see the wagon as well. */
const LOOKS_DOWN = 0.09;
/** How closely the picture follows the finger that drags it. */
const DRAGGED = 30;
/** Metres to the furthest thing that the wagon goes up to. */
const COMES_FROM = 16;
/** Whoever drives by key and comes to a job may still be pressing it. */
const KEY_IGNORED = 3;

/** A ride that no chapter has: the looks of one, the sun of another, and its own words and end. See src/together/any-day.ts. */
export interface Trip {
  look: ChapterId;
  sun: ChapterId;
  lines: RideLines[];
  notes: NotePlace[];
  way: Stretch[];
  ending: Ending;
  /** Somebody aboard has never held the lamp. */
  teaches: boolean;
}

/** The hall in which this can be brought down, if there is one. */
const temptedIn = (look: string): number | undefined => Object.values(FORKS).flatMap((fork) => (fork && "ride" in fork && fork.ride === look ? [fork.hall] : []))[0];
/** Halls with a toy that somebody forgot, or with the mirror. */
const toyHalls = (look: string): number[] => [...lyingHalls(look), mirrorHall(look)].filter((hall) => hall !== null);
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
  /** Metres from the eyes to there. */
  private lampReaches = 12;
  /** The thing that the lamp points at, and else the hole that it points out of. */
  private heldOn: { record: ThingRecord; finger: { x: number; y: number } } | null = null;
  private aimedAt: { thing: THREE.Vector3 | null; gap: Gap | null } = { thing: null, gap: null };
  private readonly ray = new THREE.Raycaster();
  private readonly look = { yaw: 0, pitch: 0 };
  /** How far the driver has turned round. */
  private readonly head = new Head();
  private readonly steering = new Steering();
  /** Where the pointer was when a key or the mouse wheel took over from the eyes. Null: the wagon goes where they look. */
  private keysFrom: { x: number; y: number } | null = null;
  private readonly touch = new Finger();
  private readonly light = new TrailingLight();
  /** Radians that the head is turned towards the pointer, on top of that. */
  private turnedBy = 0;
  /** Decides what is said on the way. */
  readonly told: ToldWhenSeen;
  /** Where something was last said. */
  private saidAt = 0;
  /** Where the wagon stands by itself, from the start of the ride to its end. */
  readonly stops: readonly Stop[];
  private readonly storyteller = new Storyteller();
  private readonly plainSight: PlainSight;
  private hasSaidGoodbye = false;
  private run = 0;
  private sinceRead = 9;
  private lastHall = -1;
  private joint = 0;
  private screenIn = 0;
  private arrived = false;
  private left = false;
  /** The end has come while the settings were open. */
  private isOver = false;
  z = STARTS_AT;
  /** Metres a second, and less than nothing on the way back. */
  speed = 0;
  charge = 1;
  /** What the driver has said: where to, and how. */
  private readonly driver = new Driver(STARTS_AT);
  isPaused = false;
  /** 0 to 1: how far the driver can turn to look round. Out in the open, a lot further. */
  headroom = 0;
  /** What going on means once the line has ended. */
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
  /** The settings, on the cart's own set. */
  private readonly console: Console;
  private lean = 0;
  private readonly closer = new Closer();
  private fov = VIEW.wide;
  private wasLeaning = false;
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
  /** Of those, what shuts off the end of the line. */
  private readonly endOfLine: readonly THREE.Object3D[];
  /** Everything on the wagon that can be used, by its id. */
  private readonly controls: Record<string, Grip>;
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
  /** The scenes of the story. */
  private sights: readonly Sight[] = [];
  private readonly sightHalls: readonly number[];
  private readonly sightSides: ReturnType<typeof sightSides>;
  /** What another story has aboard. */
  private goesAlong: Awaited<ReturnType<Tale["goesAlong"]>> | null = null;
  /** Everybody in those scenes. Each scene draws its own, whenever it is posed. */
  people!: People;
  private ducks!: TouchedDucks;
  private readonly years: YearCounter;
  /** The year at home. */
  private readonly home = new Date().getFullYear();
  /** Something to touch, for a laugh. */
  private littleThing: LittleThing | null = null;
  private readonly littleHall: number | null;
  private lyingToys: readonly LyingToy[] = [];
  private dressingUp: DressingUp | null = null;
  private readonly toyHalls: readonly number[];
  /** What the driver has on, and the duck with them. */
  private readonly maskOn: MaskOn;

  static async load(services: Services, chapter: Chapter, source: LevelData, look: string = chapter.id, { trip, tale }: { trip?: Trip | undefined; tale?: Tale | undefined } = {}): Promise<Ride> {
    const sun = (trip?.sun ?? look) as DaylightChapter;
    const { style } = LOOKS[(trip?.look ?? look) as DaylightChapter];
    const level = structuredClone(source);
    const odd = trip ? undefined : RIDES.find((ride) => ride === look);
    if (!trip) drawOtherDays(level, look);
    const oddTag = odd && hideGems(level, odd);
    const jobs = tale?.jobs ?? jobsFor(look).map((make) => make());
    const envelope = look === chapter.id && !tale ? ENVELOPES[chapter.id] : undefined;
    const block = envelope && !claimedBy(jobs, envelope.hall) && level.blocks[envelope.hall];
    if (block) block.targets = [{ kind: "envelope", label: "Ines to Lucía  $140", tx: "did it arrive?" }, ...block.targets.slice(0, 7)];
    const notes = trip?.notes ?? (look === chapter.id ? RIDE_NOTES[chapter.id] : []);
    const [tunnel, cart, setPiece, ending, daylight] = await Promise.all([
      Tunnel.load(level.blocks, style, sunnySide(sun), trip ? undefined : sightSides(look, tale), new Map(notes.map(({ hall, bay }) => [hall, bay]))),
      Cart.load(services.gfx.shadowSize),
      loadSetPiece(look),
      trip?.ending ?? tale?.end?.ending ?? loadEnding(look, { found: services.save.data.cards }),
      Daylight.load(services.gfx, sun),
      services.voices.prepare("cabin", "collapse", look, ...(trip?.teaches ? ["genesis"] : []), ...(tale ? [tale.reel] : [])),
    ]);
    const scene = new THREE.Scene();
    const { gfx, input, audio } = services;
    const hands = new Hands({ scene, camera: gfx.camera, input, audio });
    const damage = await Damage.load({ cart, scene, sounds: audio });
    damage.set(wheelFor(chapter.id));
    const { wagon } = cart;
    const [duck, slip, souvenir] = await Promise.all([Duck.load(wagon), Slip.load(wagon, audio), jobs.length && !tale ? Souvenir.load(chapter.id, wagon, audio) : null]);
    const { save, talk } = services;
    const oddOne = odd && oddTag ? OddOne.make({ ride: odd, oddTag, tunnel, wagon, sounds: audio, isFound: save.data.oddOnes.includes(odd), isStill: gfx.reducedMotion, saying: () => talk.line, onFound: ({ said }) => {
      save.data.oddOnes.push(odd);
      save.write();
      ride.told.answer([said], { isBusy: !talk.isFreeForThings });
    } }) : null;
    for (const { hall, note } of notes) tunnel.pin(note, hall);
    for (const { claims } of jobs) tunnel.claim(...claims);
    const tempted = trip || tale ? undefined : temptedIn(look);
    if (tempted !== undefined) tunnel.claim(tempted);
    if (!trip) for (const hall of [...roomHalls(look), ...sightHalls(look, tale)]) tunnel.claim(hall);
    if (!trip) tunnel.walk([...roomHalls(look), ...sightHalls(look, tale)]);
    const little = trip || tale ? null : littleHall(look);
    if (little !== null) tunnel.claim(little);
    if (!trip) for (const hall of toyHalls(look)) tunnel.claim(hall);
    const ride = new Ride({ services, chapter, level, look, tunnel, cart, setPiece, ending, jobs, scene, hands, damage, daylight, aboard: { duck, slip, souvenir, oddOne }, trip, tale });
    const cutBefore = tunnel.openings;
    [ride.life, ride.people] = await Promise.all([Life.load(ride, style), loadPeople(look, services.gfx.quality)]);
    // Where somebody lives the floor has to be clear, so those halls have been built again.
    daylight.moveOpenings(cutBefore, tunnel.openings);
    scene.add(ride.people.group);
    const [looseToys] = await Promise.all([LooseToys.load({ scene, hands, physics: ride.physics, hashes: level.blocks.map(({ hash }) => hash), isClear: (hall) => !ride.isClaimed(hall) }), ...jobs.map((job) => job.load(ride))]);
    ride.looseToys = looseToys;
    if (!trip) [ride.temptations, ride.rooms, ride.littleThing, ride.lyingToys, ride.dressingUp, ride.sights] = await Promise.all([tale ? [] : loadTemptations(look, ride), loadRooms(look, ride), tale ? null : loadLittleThing(look, ride), LyingToy.loadAll(look, ride), DressingUp.load(look, ride, holdingIn(services, { scene, eyes: ride.camera, wordsFrom: "above" })), loadSights(look, ride, tale)]);
    if (tale) ride.goesAlong = await tale.goesAlong(ride);
    ride.ducks = new TouchedDucks({
      scene, hands, people: ride.people, audio: services.audio, isStill: gfx.reducedMotion,
      get z() { return ride.z; },
      answer: (line) => talk.answer(line),
    });
    await ride.life.ready();
    // Everything the ride will ever show is in the scene by now, so that nothing has to be made ready on the way.
    scene.add(services.cueCard.group);
    line.bend(ride.scene);
    await gfx.prepare(scene);
    return ride;
  }

  private constructor({ services, chapter, level, look, tunnel, cart, setPiece, ending, jobs, scene, hands, damage, daylight, aboard, trip, tale }: { services: Services; chapter: Chapter; level: LevelData; look: string; tunnel: Tunnel; cart: Cart; setPiece: SetPiece; ending: Ending; jobs: Job[]; scene: THREE.Scene; hands: Hands; damage: Damage; daylight: Daylight; aboard: Aboard; trip: Trip | undefined; tale: Tale | undefined }) {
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
    this.tempted = trip || tale ? undefined : temptedIn(look);
    this.roomHalls = trip ? [] : roomHalls(look);
    this.sightHalls = trip ? [] : sightHalls(look, tale);
    this.sightSides = sightSides(look, tale);
    this.littleHall = trip || tale ? null : littleHall(look);
    this.toyHalls = trip ? [] : toyHalls(look);
    this.scene = scene;
    this.hands = hands;
    this.damage = damage;
    this.daylight = daylight;
    this.aboard = aboard;
    this.spots.push(...(aboard.oddOne?.spots ?? []));
    this.teaches = trip?.teaches ?? false;
    const lines: RideLines[] = tale ? tale.lines : look === "morning" ? MORNING.ride : look === chapter.id ? STORY[chapter.id].ride : [];
    const anywhere = trip ? [] : ANYWHERE.map((entry) => ({ ...entry, kind: "remark" as const }));
    // On a trip everything is about the day that one is in.
    const entries: Entry[] = trip ? trip.lines.map((entry) => ({ ...entry, kind: "where" })) : entriesOf(lines);
    this.told = new ToldWhenSeen([...entries, ...anywhere], { told: services.save, say: (said, isAboutThing) => (isAboutThing ? talk.sayOfThing(said) : void talk.say(said)) });
    this.stops = trip ? stopsOnTrip(trip.lines) : stopsOf(look, tale);
    this.plainSight = new PlainSight(scene, [cart.group]);
    this.years = new YearCounter(this.home, services.gfx.reducedMotion);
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
    talk.pan = { radio: 0.3, telephone: -0.3, intercom: 0 };
    gfx.onQuality = (size) => cart.setShadowSize(size);
    audio.play(song);
    audio.gateMusic(1, 2);
    audio.setSpace(1);
    audio.setWind(0.05);
    Object.assign(input.finger, { x: 0, y: 0.05 });
    line.lay(trip?.way ?? LINES[look] ?? [], { banks: !gfx.reducedMotion });
    line.bendLights(scene);
    daylight.addTo(scene);
    this.splashes = new SplashLights(tunnel.style.bounce.floor, tunnel.style.bounce.walls);
    scene.add(this.splashes.group);
    this.physics = new Physics({ floorY: 0, halfWidth: tunnel.style.wall, limit: gfx.quality === "low" || input.usesTouch ? 12 : 24 }, this.surroundings);
    this.physics.onImpact = ({ object, body }, speed) => audio.impact(body.mass, speed, object.userData["madeOf"], body.position.x / 4);
    this.shelves = new Shelves({ scene, tunnel, hands });
    this.shelves.onTug = () => this.answer(BARKS["tug"]!);
    this.quests = new Quests({ stage: { hands, talk, brakes: this.brakes, slip: aboard.slip }, wagon: this, jobs, remembers: services.save });
    const { onFinished } = this.quests;
    this.quests.onFinished = (job, byHand) => {
      onFinished?.(job, byHand);
      if (byHand) aboard.souvenir?.comeAboard();
    };
    const { duck } = aboard;
    this.maskOn = new MaskOn({ holding: holdingIn(services, { scene, eyes: this.camera, wordsFrom: "above" }), worn: services.save.data.worn, duck: duck.object });
    // Before she has sat down there is nobody to help.
    this.quests.helper = duck.object;
    cart.wagon.narrow = this.isNarrow;
    cart.wagon.hasKeyCard = this.teaches || (look === "genesis" && !services.save.data.completed.includes("genesis"));
    const controls = cart.wagon.controls({ onWhistle: () => this.blowWhistle(), onPoke: () => (talk.busy ? talk.skip() : this.storyteller.poke()), onTelevision: () => this.pause() });
    for (const grip of controls) hands.add(grip);
    this.controls = Object.fromEntries(controls.map((grip) => [grip.id, grip]));
    hands.readables = () => this.readables();
    const before = new Set(scene.children);
    setPiece.start?.(this);
    // Whoever needs a hall has said so by now, and its holes are where they stay.
    daylight.setOpenings(tunnel.openings);
    const beforeTheEnd = new Set(scene.children);
    ending.start(this);
    this.props = scene.children.filter((object) => !before.has(object));
    this.endOfLine = scene.children.filter((object) => !beforeTheEnd.has(object));
    this.brakes.set("years", 0);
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
  /** Whether a job, a scene, or something that is better left alone needs this hall, or this side of it, for itself. Everybody else keeps out of it. `0` is the line in the middle, where no scene is. */
  isClaimed(hall: number, side?: -1 | 0 | 1): boolean {
    const { claims } = this.setPiece;
    return hall === this.tempted || hall === this.littleHall || this.toyHalls.includes(hall) || this.roomHalls.includes(hall) || (this.sightHalls.includes(hall) && (side === undefined || this.sightSides.get(hall)!.some((taken) => taken === side))) || claimedBy(this.jobs, hall) || (claims != null && hall >= claims[0] && hall <= claims[1]);
  }
  /** Something is in the hand, or the wagon stands before the mirror: the hands belong to that. */
  private get isHolding(): boolean {
    return this.lyingToys.some(({ isHeld }) => isHeld) || this.dressingUp?.isBefore === true || this.setPiece.isHolding === true;
  }
  /** There is something to do here, and the eyes belong to that too. */
  get hasHandsFull(): boolean {
    return this.isStanding || this.isHolding;
  }
  wear(id: MaskId): void {
    this.maskOn.wear(id);
  }
  /** Pixels at the top of the picture. */
  get coveredByMask(): number {
    return this.maskOn.covers;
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
  get duck(): Duck {
    return this.aboard.duck;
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
    this.driver.stop();
    this.speed = 0;
    for (const toy of this.lyingToys) toy.drop();
    this.z = -clamp(hall, 0, this.tunnel.halls.length - 1) * HALL_LENGTH - 0.01;
    this.told.skipTo(hall);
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
    if (this.isPaused || this.left || this.lyingToys.some(({ isHeld }) => isHeld) || this.dressingUp?.isBusy || this.setPiece.putBack?.()) return;
    this.dressingUp?.hide(true);
    this.hands.letGo();
    this.services.input.releaseAll();
    this.isPaused = true;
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
    this.isPaused = false;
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
    gfx.looksAt = { as: "held", distance: mesh.getWorldPosition(new THREE.Vector3()).distanceTo(this.camera.position) };
  }
  private get isBusy(): boolean {
    return this.services.talk.busy || this.hasHandsFull;
  }
  /** The next scene within so many metres that nobody has been told of, and what there is to say about it. Nothing is told of what comes after a job or the mirror. */
  private sceneToCome(within: number): { at: THREE.Vector3; lines: readonly Line[] } | null {
    const until = Math.max(this.z - within, this.waitsAt);
    let next: { at: THREE.Vector3; lines: readonly Line[]; z: number } | null = null;
    for (const { about, hall, lines } of this.told.untoldScenes) {
      const { at, stop } = this.sceneAt(about, hall);
      if (at && stop && stop.z < this.z && stop.z > until && (!next || stop.z > next.z)) next = { at, lines, z: stop.z };
    }
    return next;
  }
  /** What comes after a job tells how it ends, and nobody sees past the mirror. */
  private get waitsAt(): number {
    return Math.max(this.stopAt ?? -Infinity, this.dressingUp?.stopAt ?? -Infinity);
  }
  /** Where a scene, or a place that is told of like one, is now, and the stop that it is told at. */
  private sceneAt(about: SceneAbout, hall: number): { at: THREE.Vector3 | null; stop: Stop | undefined } {
    // Some scenes go along with the wagon, so where one is now doesn't say which stop is its own.
    if (about === "scene") return { at: this.sights.map((one) => one.pointIn(hall)).find((point) => point) ?? null, stop: this.stops.find(({ id }) => id === `scene ${hall}`) };
    const at = new THREE.Vector3(about[0], about[1], -hall * HALL_LENGTH - about[2]);
    return { at, stop: stopFor(this.stops, at.z) };
  }
  /** The story goes first: a scene is told as soon as it has been quiet for long enough. */
  private get isSceneNext(): boolean {
    return this.sceneToCome(TOLD_FROM) !== null;
  }
  /** Says something about what has just been touched or read, if nobody speaks and no scene is about to be told. */
  private answer(lines: RideLines["lines"], onlyEver = false): void {
    this.told.answer(lines, { isBusy: !this.services.talk.isFreeForThings || this.isSceneNext || this.hasHandsFull || this.temptations.some(({ isNear }) => isNear), onlyEver });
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
    if (!this.services.gfx.reducedMotion) this.shelves.hop(record);
    this.setPiece.onRead?.(this, record);
    if (record.data.kind === "envelope") {
      const { line } = ENVELOPES[this.chapter.id]!;
      const { save } = this.services;
      if (!save.data.stamps.includes(this.chapter.id)) save.data.stamps.push(this.chapter.id);
      save.write();
      this.answer([line]);
    }
    this.screenIn = 0;
  }

  /** The lamp shines exactly at what the pointer is on, as it is seen, so this looks along the bent line. */
  private aim(dt: number): void {
    const { input, gfx } = this.services;
    line.seeThrough(this.camera, gfx.camera);
    const eye = scratchEuler.setFromQuaternion(this.camera.quaternion, "YXZ");
    this.light.update(dt, { eye: { yaw: eye.y, pitch: eye.x }, half: this.halfView, goal: !this.isFingerMeant ? MIDDLE : this.heldOn ? this.inPicture(this.heldOn.record.position) : input.finger, isBusy: !input.byTouch || this.isFingerBusy, isHeld: this.touch.does === "stays", isStill: gfx.reducedMotion });
    this.ray.setFromCamera(new THREE.Vector2(this.light.at.x, this.light.at.y), gfx.camera);
    const { origin, direction } = this.ray.ray;
    this.cart.pointing.copy(this.ray.ray);
    const wallAtTheEnd = this.ending.stopShort > 0 ? this.tunnel.endZ - (this.ending.depth ?? 0) : -Infinity;
    line.march(this.ray.ray, this.z, 21, ({ x, y, z }) => Math.abs(x) > this.tunnel.style.wall || y < 0.1 || y > 3.7 || z < wallAtTheEnd, this.aimPoint);
    let nearest = 0.075;
    /** That has been read is no reason to look away. */
    let thing: THREE.Vector3 | null = null;
    const to = new THREE.Vector3();
    for (const { position } of [...this.targets(), ...this.spots]) {
      line.toWorld(position, to).sub(origin);
      const distance = to.length();
      if (distance > REACH || to.dot(direction) < 2.2) continue;
      const angle = to.divideScalar(distance).angleTo(direction);
      if (angle < nearest) [nearest, thing] = [angle, position];
    }
    const gap = this.daylight.gapAt(this.aimPoint);
    this.aimedAt = { thing, gap: thing ? null : gap };
    this.shineOnWhatIsSeen(gap !== null, dt);
  }
  /**
   * The lamp hangs beside the eyes, so it has to know how far away that is which the pointer is on, or its light would lie
   * beside it. Until that has been drawn it is the wall behind, and so it is for what is carried and for the wagon itself.
   */
  private shineOnWhatIsSeen(isHole: boolean, dt: number): void {
    const { hands, services: { gfx }, ray: { ray } } = this;
    const toWall = line.toWorld(this.aimPoint).distanceTo(ray.origin);
    let along = hands.held?.verb === "carry" ? toWall : (gfx.metresAlong(ray) ?? toWall);
    // What is outside is too far for the lamp, and all there is to see of its light is the rim of the hole.
    if (isHole) along = Math.min(along, toWall);
    const at = line.toLine(ray.at(along, new THREE.Vector3()), this.z - along);
    const isOnWagon = Math.abs(at.x) < WAGON.side && Math.abs(at.z - this.camera.position.z) < WAGON.front;
    if (isOnWagon) along = toWall;
    // Where one thing ends and the next is further away, the light goes over in a moment and doesn't jump.
    this.lampReaches = 1 / approach(1 / this.lampReaches, 1 / along, LAMP_TURNS, dt);
    line.toLine(ray.at(this.lampReaches, at), this.z - this.lampReaches, this.aimPoint);
  }
  /** Where what GM-9 speaks of is, while he does, in line space. */
  get speaksOf(): THREE.Vector3 | null {
    return this.told.speaksOf(this.services.talk.line);
  }
  /** Whether somebody looks straight at a thing in line space: not past it, not at what stands before it, and not in a hurry. */
  private looksAt(at: THREE.Vector3, radius: number): boolean {
    if (this.fast) return false;
    const { ray: { origin, direction } } = this.ray;
    const { gfx } = this.services;
    const middle = gfx.camera.getWorldDirection(new THREE.Vector3());
    // A finger that slides or has let go points nowhere, and there are only the eyes.
    const lamp = this.isFingerMeant ? direction : middle;
    return looksStraightAt({ eye: origin, lamp, middle, isNarrow: this.isNarrow }, line.toWorld(at), radius) && this.plainSight.sees(this.camera.position, at, radius);
  }
  private inPicture(at: THREE.Vector3): { x: number; y: number } {
    const { x, y } = line.toWorld(at, new THREE.Vector3()).project(this.services.gfx.camera);
    return { x: clamp(x, -1, 1), y: clamp(y, -1, 1) };
  }
  private isInPicture(at: THREE.Vector3): boolean {
    const { x, y, z } = line.toWorld(at, new THREE.Vector3()).project(this.services.gfx.camera);
    // Behind the eye it is further off than the end of the view.
    return Math.abs(x) < 1 && Math.abs(y) < 1 && z < 1;
  }
  /** The tag that a finger stays on, in the last picture. The view may bring it in from the edge, away from under the finger, and it is still the one that is meant. */
  private wordsHeldOn(): Frame | null {
    const { finger } = this.services.input;
    if (this.touch.does !== "stays") this.heldOn = null;
    else if (!this.heldOn || Math.hypot(finger.x - this.heldOn.finger.x, finger.y - this.heldOn.finger.y) > SLIDES_OFF) {
      const tagged = this.tunnel.halls.flatMap(({ records }) => records).filter(({ data }) => tagOf(data));
      const away = ({ position }: ThingRecord) => position.distanceTo(this.camera.position);
      const isUnderFinger = (record: ThingRecord) => {
        const frame = this.frameOfTag(record);
        return frame !== null && smallestAt([frame], finger) !== null;
      };
      const isSeen = ({ position }: ThingRecord) => this.plainSight.sees(this.camera.position, position, TAG.width / 2);
      // A finger may be on the thing that the tag belongs to. Where the lamp is says nothing: it is still on its way there.
      const isBesideFinger = (record: ThingRecord) => {
        const { x, y } = this.inPicture(record.position);
        return this.frameOfTag(record) !== null && Math.hypot((x - finger.x) * this.camera.aspect, y - finger.y) < BESIDE_FINGER;
      };
      const byDistance = (one: ThingRecord, other: ThingRecord) => away(one) - away(other);
      const meant = [...tagged.filter(isUnderFinger).sort(byDistance), ...tagged.filter(isBesideFinger).sort(byDistance)];
      const record = meant.find(isSeen);
      this.heldOn = record ? { record, finger: { x: finger.x, y: finger.y } } : null;
    }
    return this.heldOn && this.frameOfTag(this.heldOn.record);
  }
  private frameOfTag(record: ThingRecord): Frame | null {
    if (record.position.distanceTo(this.camera.position) > REACH) return null;
    const corners = [-1, 1].flatMap((right) => [-1, 1].map((up) => line.toWorld(new THREE.Vector3((right * TAG.width) / 2, (up * TAG.height) / 2, 0).applyMatrix4(record.tag))));
    return frameAround(record, corners, this.services.gfx.camera);
  }
  /** Where what a line is about is, from here. */
  private find(about: RideLines["about"], hall: number, isAsked: boolean): Sighting {
    if (about === undefined || about === "lamp") {
      if (this.hallIndex < hall) return { is: "ahead" };
      return this.hallIndex > hall + 1 ? { is: "past" } : { is: "lookedAt", at: null };
    }
    if (typeof about === "string" && about !== "scene") {
      if (!isAsked || this.hallIndex < hall) return { is: "ahead" };
      const lit = [...this.targets()].find(({ position, data }) => data.kind === about && !data.thing && position === this.aimedAt.thing && (about !== "approval" || mayTakeAll(data)));
      return lit && this.looksAt(lit.position, RECORD_RADIUS) ? { is: "lookedAt", at: lit.position } : { is: "ahead" };
    }
    // It stays where it is, so whoever comes back to its stop finds it again.
    const { at, stop } = this.sceneAt(about, hall);
    if (stop && stop.z < this.waitsAt) return { is: "ahead" };
    const from = at && this.isInPicture(at) ? TOLD_FROM : TOLD_UNSEEN_FROM;
    return at && stop && !this.fast && stop.z - this.z > -from && stop.z - this.z < TOLD_UNTIL ? { is: "stop", at } : { is: "ahead" };
  }
  /** What a thrown toy can hit. */
  private readonly surroundings: Surroundings = {
    solidsNear: (z) => {
      const { tunnel } = this;
      const hall = tunnel.hallAt(z)!.index;
      const onKnock = (record: ThingRecord) => this.services.gfx.reducedMotion || this.shelves.hop(record);
      return tunnel.halls.slice(Math.max(0, hall - 1), hall + 2).flatMap((one) => tunnel.solidsIn(one, onKnock));
    },
    ducks: () => this.people.drawn.flatMap(({ root, size }, id) => {
      const at = new THREE.Vector3().setFromMatrixPosition(root);
      return Math.abs(at.z - this.z) < THROWN_AT_MOST ? [{ id, at: at.setY(at.y + DUCK_BODY.up * size), radius: DUCK_BODY.radius * size }] : [];
    }),
    onDuck: (id) => this.ducks.touch(id),
    sceneBetween: (from, to) => {
      const way = to.clone().sub(from);
      const ray = new THREE.Raycaster(from, way.clone().normalize(), 0, way.length());
      const [hit] = this.sights.flatMap((sight) => sight.hitBy(ray) ?? []).sort((one, other) => one.distance - other.distance);
      return hit ? { at: hit.point, normal: hit.face!.normal.clone().transformDirection(hit.object.matrixWorld) } : null;
    },
  };
  /** What the eye is on instead of what the pointer is on. */
  private get seen(): Look | null {
    // An ending turns the head by itself, and whatever the pointer comes past then isn't looked at.
    if (this.temptations.some(({ isFalling }) => isFalling)) return { as: "led", distance: AHEAD };
    const { leaningTo } = this.hands;
    if (!leaningTo) return null;
    return leaningTo.isOutside ? { as: "outside", distance: OUTSIDE_AT } : { as: "held", distance: Math.max(0.3, line.toWorld(leaningTo.at).distanceTo(this.services.gfx.camera.position)) };
  }
  /** What stays sharp while the eye is on something else, what matters most first: what somebody touches, reads or hears about, and the scene that they have come to. The wagon gives way only to the world outside. */
  private *kept(): Generator<Kept> {
    const { hands, services: { gfx } } = this;
    const inHand = hands.held ?? hands.hovered;
    if (inHand) yield { at: hands.pointOf(inHand), radius: inHand.radius * 1.5, share: 1 };
    const scene = this.sights.map((sight) => ({ at: sight.pointIn(sight.hall)!, radius: sight.radius })).filter(({ at }) => at.z < this.z && at.z > this.z - SCENE_WITHIN).sort((one, other) => other.at.z - one.at.z)[0];
    if (scene) yield { at: scene.at, radius: scene.radius * 2, share: 1 };
    const { speaksOf } = this;
    if (speaksOf) yield { at: speaksOf, radius: USUAL_RADIUS * 1.5, share: 1 };
    yield { at: this.cart.screen.mesh.getWorldPosition(new THREE.Vector3()), radius: WAGON_RADIUS, share: 1 - smoothstep(0.35, 0.9, gfx.outside) };
    const slip = this.quests.current && this.aboard.slip.at;
    if (slip) yield { at: slip, radius: SLIP_RADIUS, share: 1 };
    for (const grip of hands.breathing) yield { at: hands.pointOf(grip), radius: grip.radius * 1.2, share: 1 };
  }
  private useEyes(): void {
    const { hands, services: { gfx } } = this;
    gfx.looksAt = this.seen;
    gfx.kept = [...this.kept()].map((kept) => ({ ...kept, at: line.toWorld(kept.at) }));
    gfx.renderer.domElement.style.cursor = hands.hovered || hands.readableUnderPointer ? "pointer" : "";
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
    const { gap } = this.aimedAt;
    if (gap && gap.side !== 0 && this.z - gap.z < LOOKS_OUT_WITHIN) yield { id: gapId(gap), at: new THREE.Vector3(gap.x, gap.y, gap.z), radius: Math.hypot(gap.width, gap.height) / 2, isOutside: true };
  }
  /** Nobody knows yet what a lamp is for here: the first thing glows until it is lit. */
  private teachTheLamp(): void {
    if (this.chapterLook !== "genesis" && !this.teaches) return;
    const { firstThings } = this;
    const isLesson = this.result.read === 0 && (this.teaches ? this.hallIndex < HALLS_OF_LESSON : this.hallIndex === firstThings);
    if (!isLesson && !this.isLesson) return;
    this.isLesson = isLesson;
    if (!isLesson) {
      this.hands.breathing = [];
      return;
    }
    const ahead = this.hall.records.filter(({ position, thing }) => thing && this.z - position.z > 1);
    // What somebody did, sooner than the pay for the box.
    const first = ahead.find(({ data }) => data.kind !== "reward") ?? ahead[0];
    const grip = first && this.shelves.gripOf(first);
    this.hands.breathing = grip ? [grip] : [];
  }
  /** The first hall with anything to read in it. */
  private get firstThings(): number {
    return this.tunnel.halls.findIndex(({ records }) => records.length > 0);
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
      // For whoever goes fast the lamp takes in the whole hall.
      const light = this.fast ? (ahead < 12 ? 1 : 0) : this.cart.lights(record.position);
      if (light > 0.12) {
        record.progress += (dt * (0.55 + light * 0.45)) / (this.fast ? 0.1 : DWELL_SECONDS);
        if (record.progress >= 1) this.read(record);
      } else record.progress = Math.max(0, record.progress - dt * 2);
    }
  }

  // ---- Driving ----

  /** Somebody goes on faster than usual, and has no eyes for anything. */
  get fast(): boolean {
    return this.driver.isFast;
  }
  /** The end of the line, where its ending is. */
  private get end(): number {
    return this.tunnel.endZ + this.ending.stopShort;
  }
  private get way(): Way {
    const isThere = ({ kind, z }: Stop) => (kind === "job" ? this.quests.isToDo(z) : kind === "mirror" ? this.dressingUp?.stopAt != null : kind === "street" ? this.setPiece.claims != null : true);
    return { z: this.z, speed: this.speed, stops: this.stops.filter(isThere).map(({ z }) => z), end: this.end };
  }
  /** The same for eyes that look ahead: they are only stopped where there is something to do. It rolls past the rest slowly, as it is told of. */
  private get wayAhead(): Way {
    const { way } = this;
    return { ...way, stops: this.stops.filter(({ kind, z }) => (kind === "job" || kind === "mirror") && way.stops.includes(z)).map(({ z }) => z) };
  }
  /** Something comes down, or the line has ended: there is nowhere to go to. */
  private get isStuck(): boolean {
    return this.arrived || this.temptations.some(({ isFalling }) => isFalling);
  }
  /** On to the next thing. At a job it is also the way past it, and at the end of the line whatever comes after. */
  private go(byKey = false): void {
    if (this.arrived) return this.onLever?.();
    if (this.isStuck) return;
    this.hands.sitBack();
    if (this.dressingUp?.isBefore) this.dressingUp.goOn();
    else if (this.isHolding) return;
    if (this.isStanding) {
      if (byKey && this.quests.stoodFor < KEY_IGNORED) return;
      this.quests.leave();
    }
    const wasFast = this.fast;
    this.driver.go(this.way);
    if (this.fast && !wasFast) this.services.audio.fastGear();
  }
  private goBack(): void {
    if (this.isStuck || this.isHolding || !this.driver.canGoBack(this.z)) return;
    this.driver.back(this.way);
  }
  /** Here and now. */
  stop(): void {
    if (this.speed !== 0) this.services.audio.brake();
    this.driver.stop();
  }
  private useKeys(): void {
    const { driver, hands, speed, services: { input } } = this;
    // Whatever is held up, asked or told at the end has the keys to itself.
    input.drives = !this.isPaused && !this.isStuck && !this.isHolding;
    if (this.isPaused) return;
    if (input.justPressed("go") || input.justPressed("back") || input.wheel !== 0) this.keysFrom = { ...input.finger };
    else if (this.keysFrom && Math.hypot(input.finger.x - this.keysFrom.x, input.finger.y - this.keysFrom.y) > EYES_AGAIN) this.keysFrom = null;
    if (input.justPressed("go")) this.go(true);
    if (input.justPressed("back")) {
      if (speed > 0) this.stop();
      else this.goBack();
    }
    if (hands.claimedAt && input.drives && !this.isStanding) driver.reachFor(hands.claimedAt.z, this.wayAhead);
    if (input.wheel !== 0 && input.drives && !hands.held && (speed === 0 || driver.isRolled)) driver.roll(input.wheel * METRES_A_PIXEL, this.way);
  }
  /** Radians from the middle of the picture to its side, and to its top. */
  private get halfView(): { x: number; y: number } {
    const { fov, aspect } = this.camera;
    const up = Math.tan(THREE.MathUtils.degToRad(fov / 2));
    return { x: Math.atan(up * aspect), y: Math.atan(up) };
  }
  /** What the driver looks at by themselves, whatever the view is led to. */
  private get looking(): Looking {
    const { head, hands, aimedAt, z, services: { input } } = this;
    const across = input.byTouch ? 0 : Math.atan(input.finger.x * Math.tan(this.halfView.x));
    const angle = Math.abs(Math.atan2(Math.sin(head.yaw + this.turnedBy - across), Math.cos(head.yaw + this.turnedBy - across)));
    const at = hands.leaningTo?.at ?? (input.byTouch ? null : (hands.readableUnderPointer?.at ?? aimedAt.thing));
    const thing = at && Math.abs(z - at.z) < COMES_FROM ? at : null;
    const isAtRest = input.byTouch ? this.touch.does === "stays" : !input.isHere;
    return { angle, thing, isAtRest: isAtRest || hands.held !== null };
  }
  /** Something wants all of the eyes. */
  private get isLed(): boolean {
    return this.isKeptAhead || (this.isStanding && !this.looksAbout);
  }
  /** Nobody can look anywhere else now. */
  private get isKeptAhead(): boolean {
    return this.isStuck || this.isHolding || this.isPaused || this.headroom > 0;
  }
  /** A finger has turned the head where there is something to do, and it isn't turned back. */
  private looksAbout = false;
  /** What the view was led to when a finger turned it away. */
  private turnedFrom: THREE.Vector3 | null = null;
  /** There is something in the hand: then a finger is what a mouse is. */
  private get isFingerBusy(): boolean {
    return this.isKeptAhead || this.hands.held !== null || this.hands.claimed !== null;
  }
  /** The light belongs where the pointer is, and not in the middle of what somebody looks at. */
  private get isFingerMeant(): boolean {
    return !this.services.input.byTouch || this.isFingerBusy || this.touch.does === "stays";
  }
  /** On, back or up to a thing: the wagon goes where the driver looks. */
  private steer(dt: number): void {
    const { driver, hands, services: { input } } = this;
    this.touch.update(dt, input.finger, input.byTouch && !this.isFingerBusy && input.held.has("press"), input.size);
    if (this.isPaused || this.isStuck || this.isHolding || this.isStanding || this.keysFrom || hands.claimed) return;
    if (this.temptations.some(({ isThoughtAbout }) => isThoughtAbout)) return this.stop();
    const { leaningTo } = hands;
    // Whoever has pressed a thing means it, wherever it is.
    if (leaningTo) return leaningTo.isOutside ? this.stop() : driver.goTo(beside(leaningTo.at), this.wayAhead);
    const wish = this.steering.update(dt, this.looking);
    if (wish.to === "stand") this.stop();
    else if (wish.to === "thing") driver.goTo(wish.z, this.wayAhead);
    else if (wish.to === "back") {
      if (driver.canGoBack(this.z) && (driver.goesTo === null || driver.goesTo < this.z)) driver.back(this.way);
    } else if (wish.to === "on" && (driver.goesTo === null || driver.goesTo > this.z)) driver.go(this.wayAhead);
  }

  private drive(dt: number): void {
    const { input, audio, talk } = this.services;
    this.useKeys();
    this.steer(dt);
    const isFlat = this.charge < 0.03;
    const { isPaused, isStanding } = this;
    const barrier = Math.max(this.end, this.stopAt ?? -Infinity, this.dressingUp?.stopAt ?? -Infinity);
    const wasMoving = this.speed !== 0;
    Object.assign(this, this.driver.drive({ z: this.z, speed: this.speed }, barrier, { isLingering: this.hands.reaching, tellsOf: this.tellsOf, brakes: isPaused ? [0] : this.brakes.values() }, dt));
    if (wasMoving && this.speed === 0) audio.creak(1.3);
    if (!this.arrived && this.z <= this.end) {
      this.arrived = true;
      this.speed = 0;
      audio.brake();
      this.years.runTo(this.home, YEARS_RUN.far);
      void this.ending.arrive(this).then(() => this.finish());
    }
    this.charge = Math.max(0, this.charge - Math.max(0, this.speed) * dt * (this.fast ? DRAINS.fast : DRAINS.usual));
    if (isFlat) this.answer(BARKS["flat"]!, true);
    this.cart.power = isFlat ? (this.chapterLook === "locks" ? 0.22 : 0.6) : 0.62 + 0.38 * Math.min(1, this.charge * 2.4);
    if (isStanding) this.workedAt = this.z;
    this.atWork = approach(this.atWork, this.workedAt - this.z < AT_WORK.metres ? 1 : 0, 4, dt);
    this.cart.wagon.sinkWhistle(this.aboard.slip.asksForWhistle ? 0 : this.atWork);
    if (!this.staysDark) this.cart.power *= 1 - this.atWork;
    for (const { torch } of this.temptations) this.cart.power *= torch;
    this.cart.power *= this.ending.torch ?? 1;
    this.cart.charge.value = this.charge;
    this.joint += Math.abs(this.speed) * dt;
    if (this.joint > HALL_LENGTH / 2) {
      this.joint = 0;
      audio.railJoint(Math.abs(this.speed));
    }
    audio.setCart(Math.abs(this.speed));
    if (!isPaused && talk.busy && input.justPressed("skip")) talk.skip();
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
    if (this.isPaused) {
      this.isOver = true;
      return;
    }
    this.left = true;
    this.onDone?.(this.result);
  }

  /** The driver looks there at once: between two pictures, for whoever wants nothing to move. */
  cutTo(point: THREE.Vector3): void {
    this.glanceAt = point;
    const to = point.clone().sub(this.camera.position);
    this.look.yaw = Math.atan2(-to.x, -to.z);
    this.look.pitch = Math.atan2(to.y, Math.hypot(to.x, to.z));
    this.fov = this.isNarrow ? VIEW.upright : VIEW.wide;
  }
  /** So narrow a view that what somebody leans in to fills the picture. */
  private viewOf({ at, radius }: Readable): number {
    const { most, least, room } = VIEW.leaningIn;
    const { camera } = this;
    return clamp(THREE.MathUtils.radToDeg(2 * Math.atan((radius * room) / Math.min(1, camera.aspect) / at.distanceTo(camera.position))), least, most);
  }
  private moveCamera(dt: number): void {
    const { input, gfx } = this.services;
    const { camera } = this;
    const still = gfx.reducedMotion ? 0.4 : 1;
    // What is to be pressed stays where it is while the hand goes there.
    const follows = this.isHolding ? 0.12 : 1;
    const { hands, headroom } = this;
    // A finger that has nothing in it drags the picture round. Otherwise it is where the driver looks, as a mouse is.
    const isDragging = this.touch.does === "slides" && !hands.leaningTo;
    this.looksAbout = this.isStanding && (this.looksAbout || isDragging);
    this.head.update(dt, { pointer: input.finger, isDragging, isByMouse: !input.byTouch && input.isHere && !hands.held, isOnThing: Boolean(hands.hovered || hands.readableUnderPointer), half: this.halfView, isLed: this.isLed, looks: { yaw: this.look.yaw, pitch: this.look.pitch + LOOKS_DOWN }, isRolling: !input.byTouch || this.speed !== 0 });
    const isFollowed = !input.byTouch || this.isKeptAhead || hands.held !== null;
    this.turnedBy = !isFollowed ? 0 : -turnsFor(input.finger.x) * follows * (0.42 + headroom * 0.55) * (1 + ((this.isNarrow ? AT_WORK.turnNarrow : AT_WORK.turn) - 1) * this.atWork);
    let yaw = this.head.yaw + this.turnedBy;
    let pitch = this.head.pitch + (isFollowed ? turnsFor(input.finger.y) * follows * 0.2 : 0) - LOOKS_DOWN;
    const { leaningTo } = this.hands;
    // The view is only led as long as nobody turns it.
    if (isDragging || this.glanceAt === null) this.turnedFrom = this.glanceAt;
    const outcome = this.isNarrow && !this.head.isDragged ? this.quests.current?.step.showsAt?.() : null;
    const lookAt = leaningTo?.at ?? outcome ?? (this.head.isDragged || (input.byTouch && (this.glanceAt === this.turnedFrom || Math.abs(this.head.yaw) > TURNED)) ? null : this.glanceAt);
    if (lookAt) {
      const to = lookAt.clone().sub(camera.position);
      yaw = Math.atan2(-to.x, -to.z) + yaw * 0.12;
      pitch = Math.atan2(to.y, Math.hypot(to.x, to.z)) + pitch * 0.12;
    }
    // A finger comes down out of nowhere, and what it is on mustn't jump from under it.
    const isCut = gfx.reducedMotion && this.wasLeaning !== (leaningTo !== null);
    this.wasLeaning = leaningTo !== null;
    const rate = isCut ? 1000 : this.head.isDragged ? DRAGGED : leaningTo ? 4 : lookAt ? 1.6 : input.byTouch ? 5 : 9;
    // The short way round.
    this.look.yaw = approach(this.look.yaw, this.look.yaw + Math.atan2(Math.sin(yaw - this.look.yaw), Math.cos(yaw - this.look.yaw)), rate, dt);
    this.look.pitch = approach(this.look.pitch, pitch, rate, dt);
    const { eye, body } = this.cart;
    camera.position.set(eye.x, eye.y + body.position.y * still, eye.z + this.z);
    camera.rotation.set(this.look.pitch + body.rotation.x * still, this.look.yaw, body.rotation.z * still, "YXZ");
    const ordinary = this.isNarrow ? VIEW.upright : this.isStanding ? VIEW.atWork : VIEW.wide;
    const wanted = leaningTo ? (leaningTo.isOutside ? VIEW.leaningOut : this.viewOf(leaningTo)) : this.fast && still === 1 ? Math.max(ordinary, VIEW.fast) : ordinary;
    this.fov = isCut ? wanted : approach(this.fov, wanted, 4, dt);
    camera.fov = this.fov;
    this.lean = approach(this.lean, this.isPaused ? 1 : 0, 5, dt);
    if (this.lean > 0.002) {
      camera.fov += (40 - camera.fov) * this.lean;
      const before = standBefore(this.cart.screen.mesh, TUBE, camera, camera.fov);
      camera.position.lerp(before.position, this.lean);
      camera.quaternion.slerp(before.quaternion, this.lean);
    }
    camera.aspect = gfx.camera.aspect;
    this.closer.update(dt, {
      pointer: input.finger, aspect: camera.aspect, under: this.hands.frameUnderPointer, find: () => null, isCut: gfx.reducedMotion,
      isFree: this.isStanding && !leaningTo && !this.hands.held && !this.isPaused && !input.byTouch && !input.held.has("press"),
      isHeld: this.touch.does === "stays" && !leaningTo, words: this.wordsHeldOn(),
    });
    this.closer.apply(camera);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
  }

  /** Bends everything, whatever was added since, and looks at it from the driver's seat. */
  private showLine(): void {
    line.bend(this.scene);
    line.seeThrough(this.camera, this.services.gfx.camera);
  }

  /**
   * The speed carries the story. Somebody speaks of a thing that is still there to be looked at: the wagon mustn't run away
   * from it. And before a scene that is still to be told, it goes just so fast that the quiet and the whole of the telling fit in.
   */
  private get tellsOf(): Orders["tellsOf"] {
    const { speaksOf, z, services: { talk } } = this;
    const { secondsLeft, secondsUntilRested } = talk;
    const sooner = this.isNarrow ? OUT_OF_UPRIGHT_SOONER : 0;
    if (speaksOf && z - speaksOf.z > -1) return { ahead: z - speaksOf.z - sooner, secondsLeft };
    const next = this.sceneToCome(Math.max(TOLD_FROM, CRUISE * secondsUntilRested));
    return next && { ahead: z - next.at.z - sooner, secondsLeft: secondsUntilRested + talk.secondsFor(next.lines) };
  }
  private get rushingBy(): { thing: Sight; at: THREE.Vector3 } | null {
    if (!this.fast) return null;
    for (const thing of this.sights) {
      const at = thing.pointIn(thing.hall)!;
      if (this.z - at.z < RUSHES_BY.from && this.z - at.z > RUSHES_BY.to) return { thing, at };
    }
    return null;
  }
  private moveStoryteller(dt: number): void {
    const { services: { talk }, camera: { position }, chapterLook } = this;
    const { speaksOf } = this;
    const sees = speaksOf ? { thing: speaksOf, at: speaksOf } : this.rushingBy;
    this.hasSaidGoodbye ||= talk.line !== null && MORNING.goodbye.includes(talk.line);
    const side = sees && clamp(Math.atan2(sees.at.x - position.x, position.z - sees.at.z) / BESIDE, -1, 1);
    this.cart.wagon.gm9.update(dt, this.storyteller.update(dt, {
      line: talk.line,
      isBusy: talk.busy,
      isRemark: this.told.isRemark(talk.line),
      sees: sees && { thing: sees.thing, at: { side: side!, up: 1 - Math.abs(side!) } },
      isFrightening: this.temptations.some(({ isFalling }) => isFalling),
      isApplauding: this.quests.current?.step.id === PRAISE.id,
      untouchedFor: this.hands.untouchedFor,
      looksTo: this.services.input.finger,
      isPaused: this.isPaused,
      isQuiet: QUIET_RIDES.includes(chapterLook),
      isCloser: this.hallIndex >= (FRIGHTENING_FROM[chapterLook] ?? Infinity),
      isGoodbye: this.hasSaidGoodbye,
    }));
  }

  update(dt: number): void {
    this.hands.choose();
    this.cart.wagon.narrow = this.isNarrow;
    this.drive(dt);
    this.moveCamera(dt);
    if (this.isPaused) {
      this.useConsole(dt);
      this.cart.update(dt, this.z, this.speed, this.aimPoint);
    } else this.play(dt);
    this.moveStoryteller(dt);
    this.tunnel.update(dt, this.z, Math.abs(this.head.yaw) > LOOKS_ROUND);
    this.daylight.along = this.share;
    this.daylight.update(dt, this.z, this.camera);
    this.splashes.update(dt, this.daylight, this.services.gfx.camera.position);
    this.showLine();
  }
  /** Everything that waits while the settings are open. */
  private play(dt: number): void {
    const { audio, talk, input, save } = this.services;
    this.sinceRead += dt;
    if (talk.busy) this.saidAt = this.z;
    else if (Math.abs(this.z - this.saidAt) > LEFT_UP_FOR) talk.goOn();
    this.aim(dt);
    this.cart.update(dt, this.z, this.speed, this.aimPoint);
    this.shelves.update(this.hallIndex, dt);
    this.teachTheLamp();
    this.aboard.duck.update();
    // At a job he stands right behind what there is to do.
    this.controls["gm9"]!.enabled = talk.busy || !this.isStanding;
    if (!this.isHolding) this.hands.update(dt);
    this.quests.update(dt);
    for (const temptation of this.temptations) temptation.update(dt);
    for (const room of this.rooms) room.update(dt);
    this.people.begin();
    for (const sight of this.sights) sight.update(dt);
    this.people.end();
    this.ducks.update(dt);
    this.littleThing?.update(dt);
    for (const toy of this.lyingToys) toy.update(dt);
    this.dressingUp?.update(dt);
    this.maskOn.isAtMirror = this.dressingUp?.isBefore === true;
    this.maskOn.update(dt);
    this.looseToys?.update(dt, this.z);
    this.physics.update(dt, this.z);
    this.life.update(dt);
    this.damage.update(dt, this.speed);
    this.aboard.slip.update(dt, this.isNarrow, this.cart.eye, { yaw: this.look.yaw, half: this.halfView.x });
    this.aboard.souvenir?.update(dt);
    this.aboard.oddOne?.update(dt);
    if (!this.isHolding) this.useEyes();
    this.lightTheJob(dt);
    this.readByLight(dt);
    const index = this.hallIndex;
    if (index !== this.lastHall) {
      this.lastHall = index;
      const { data } = this.hall;
      audio.setHash(data.hash);
      this.setPiece.enter?.(this, this.hall);
    }
    save.data.played += dt;
    this.plainSight.update(dt);
    this.told.update(dt, { isBusy: this.isBusy, isResting: talk.isResting, isFreeForThings: talk.busy && talk.isFreeForThings && !this.hasHandsFull, find: (about, hall, isAsked) => this.find(about, hall, isAsked) });
    this.turnTheYear(dt);
    for (const spot of this.spots) spot.update(this, dt);
    this.setPiece.update?.(this, dt);
    this.answers.update(dt, { isBusy: talk.busy || this.quests.current !== null || this.arrived, isAboutToPull: this.hands.hovered?.id === "whistle" });
    this.goesAlong?.update(dt);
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
    context.scale(screen.canvas.width / SCREEN.width, screen.canvas.height / SCREEN.height);
    context.textAlign = "center";
    write(context, String(this.years.year), SCREEN.width / 2, SCREEN.year, SCREEN.yearSize, undefined, 600);
    const { run } = this.services.backend;
    const decimals = run?.spec.measure.kind === "sum" ? run.spec.measure.decimals : 0;
    const fact = run ? `${run.spec.contract.name}: ${formatAnswer(run.progress.answer, decimals)}` : this.years.isRunning || this.arrived || data.drawn ? "" : (this.setPiece.fact?.(this) ?? "");
    context.font = `600 ${SCREEN.factSize}px ${FONTS.screen}`;
    for (const [i, row] of wrap(context, fact, SCREEN.width - 40).entries()) write(context, row, SCREEN.width / 2, SCREEN.fact + i * SCREEN.factRow, SCREEN.factSize, PHOSPHOR_DIM, 600, SCREEN.width - 40);
    context.restore();
    screen.commit();
  }
  /** On to the year of this hall. The wagon waits for the first one: whoever comes from today sees how far it is. */
  private turnTheYear(dt: number): void {
    const { years, brakes, services: { audio } } = this;
    const isFirst = this.brakes.has("years");
    if (!this.arrived) years.runTo(yearOf(this.hall.data), isFirst ? YEARS_RUN.far : YEARS_RUN.near);
    const heard = years.update(dt);
    if (heard === "tick") audio.tock(1, 0.25);
    if (heard === "lands") audio.plate();
    if (years.isRunning || heard) this.screenIn = Math.min(this.screenIn, 0);
    if (isFirst && !years.isRunning) brakes.delete("years");
  }

  /** Whoever brings the halls down does the same to the wall at their end, or it would stand in the wood by itself. */
  hideEndOfLine(): void {
    for (const prop of this.endOfLine) prop.visible = false;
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
    this.ducks.dispose();
    this.people.dispose();
    this.littleThing?.dispose();
    for (const toy of this.lyingToys) toy.dispose();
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
    this.goesAlong?.dispose();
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

/** The wagon's screen, in the units that it is written in. */
const SCREEN = { width: 512, height: 384, year: 196, yearSize: 184, fact: 274, factSize: 46, factRow: 56 };

/** Frees what was made for one ride only, and its materials. What they share with others comes back by itself when it is next drawn. */
function scrapWithMaterials(root: THREE.Object3D): void {
  scrapWithPictures(root);
  root.traverse((node) => {
    if (node instanceof THREE.Mesh || node instanceof THREE.Points || node instanceof THREE.Line) for (const material of [node.material].flat() as THREE.Material[]) material.dispose();
  });
}
const scratchEuler = new THREE.Euler();
const MIDDLE = { x: 0, y: 0 };
