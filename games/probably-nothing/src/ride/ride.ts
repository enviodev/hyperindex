import * as THREE from "three";
import type { Chapter, ChapterId } from "../../shared/chapters.ts";
import type { LevelData } from "../../shared/types.ts";
import { Console } from "../cabin/console.ts";
import type { CardId } from "../collapse/cards.ts";
import { mendedHalls } from "../collapse/mended.ts";
import { clamp } from "../engine/math.ts";
import { AFTER_WORDS, OneAtATime } from "../engine/one-at-a-time.ts";
import { Life } from "../life/life.ts";
import { FLOOR_OF } from "../play/made-of.ts";
import { Damage, wheelFor } from "../play/damage.ts";
import { Duck } from "../play/duck.ts";
import { type Grip, Hands, type Readable } from "../play/hands.ts";
import { jobsFor } from "../play/jobs/index.ts";
import { Souvenir } from "../play/keepsake.ts";
import { loadLittleThing, type LittleThing } from "../play/little-things.ts";
import { LooseToys, type Spot as ToySpot } from "../play/loose.ts";
import { NamesForReaders } from "../play/names-for-readers.ts";
import { Physics } from "../play/physics.ts";
import { type Job, Quests } from "../play/quest.ts";
import { Shelves } from "../play/shelf.ts";
import { soundOfTrick } from "../play/tricks.ts";
import { Slip } from "../play/slip.ts";
import { loadTemptations } from "../play/temptations/index.ts";
import type { Temptation } from "../play/temptations/temptation.ts";
import type { Place, Services } from "../services.ts";
import { type NotePlace, RIDE_NOTES } from "../story/notes.ts";
import { BARKS, ENVELOPES, MORNING, type RideLines, STORY } from "../story/script.ts";
import { RIDES } from "../together/rides.ts";
import { holdingIn } from "../toys/holding.ts";
import { MaskOn } from "../toys/mask-on.ts";
import type { MaskId } from "../toys/masks.ts";
import { Cart } from "../world/cart.ts";
import { Daylight, type DaylightChapter } from "../world/daylight.ts";
import { sunnySide } from "../world/daylight-hours.ts";
import { Dust } from "../world/dust.ts";
import { cornerLight, hallLamps, HALL_LENGTH, mistOf } from "../world/hall-light.ts";
import { line, type Stretch } from "../world/line.ts";
import { TagSwings } from "../world/tag-swing.ts";
import { SplashLights } from "../world/splash-lights.ts";
import { type Hall, type ThingRecord, Tunnel } from "../world/tunnel.ts";
import { scrapWithPictures } from "../world/workshop.ts";
import { ByLamp } from "./by-lamp.ts";
import type { Caught } from "./caught.ts";
import { type Entry as BookEntry, bookOf, isClaimed, type Kind, looseToysOn } from "./hall-book.ts";
import { DressingUp } from "./dressing-up.ts";
import { DriverView } from "./driver-view.ts";
import type { Ending } from "./endings.ts";
import { loadEnding } from "./endings.ts";
import { loadExtras, type RideExtra } from "./extras.ts";
import { hideGems } from "./gems.ts";
import { LINES } from "./lines.ts";
import { LOOKS, QUIET_RIDES } from "./looks-of-rides.ts";
import { LyingToy } from "./lying-toys.ts";
import { OddOne } from "./odd-one.ts";
import { RideSounds } from "./ride-sounds.ts";
import { RideStoryteller } from "./ride-storyteller.ts";
import { Rolling } from "./rolling.ts";
import { loadRooms } from "./rooms/index.ts";
import type { People } from "./rooms/people.ts";
import type { Room } from "./rooms/room.ts";
import type { SetPiece } from "./set-piece.ts";
import { loadSetPiece } from "./set-pieces.ts";
import { loadPeople, loadSights, sightSides } from "./sights/index.ts";
import type { Sight } from "./sights/sight.ts";
import type { Spot } from "./spot.ts";
import { type Stop, stopsOf, stopsOnTrip } from "./stops.ts";
import { ducksNear, roomOf, sceneBetween, surroundingsOf } from "./surroundings.ts";
import type { Tale } from "./tale.ts";
import { entriesOf, type Entry, sayOnlyOnce, type ToldWhenSeen } from "./told-when-seen.ts";
import { TouchedDucks } from "./touched-ducks.ts";
import { WagonScreen } from "./wagon-screen.ts";
import { drawOtherDays } from "./when.ts";
import { Whistle } from "./whistle.ts";
import type { YearCounter } from "./year-counter.ts";

/** Radians from which the line behind the wagon comes into the picture. */
const LOOKS_ROUND = 0.9;
/** Where a ride begins, in line space: nobody goes back further. */
const STARTS_AT = 3;
/** What reading a thing gives the lamp back, and what the last one of a hall does. */
const CHARGES = { thing: 0.022, hall: 0.09 };
/** Seconds for which whatever somebody has touched is what there is to look at. */
const TOUCH_LASTS = 2;
/** How loud a tag turns over. */
const FLIP_IS_HEARD = 0.5;
/** What stirs, how many metres ahead it is then, and how long after the last word. Any nearer, and on an upright phone it is beside the picture. */
const SHOWS_ITSELF = { id: "the red ball", seconds: 0.75, at: { from: 3, to: 8.5 }, after: AFTER_WORDS.remark };
/** What GM-9 has to say about a kind of thing, wherever it turns up. */
const ANYWHERE: readonly RideLines[] = [
  { hall: 0, about: "approval", lines: BARKS.approval },
  { hall: 0, about: "approval", lines: BARKS.approvalAgain },
];
/** Nobody laughs on these, and hardly anything stirs. */
const isQuietRide = (look: string): boolean => QUIET_RIDES.includes(look) || look === "letters";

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

/** The street builds its own floor, and people walk about on that. */
const KEEPS_ITS_FLOOR: Kind = "street";
/** Where whoever speaks sits, for the moment that it is asked. */
const SPEAKS_FROM = new THREE.Vector3();
const [HAS_WORK, HAS_PEOPLE]: (readonly Kind[])[] = [["job", "approach"], ["room", "scene"]];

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
  /** Which ride it looks like: a chapter's id, or "morning". */
  readonly chapterLook: string;

  // ---- Where the wagon is ----

  z = STARTS_AT;
  /** Metres a second, and less than nothing on the way back. */
  speed = 0;
  charge = 1;
  arrived = false;
  isPaused = false;
  private lastHall = -1;
  private left = false;
  /** The end has come while the settings were open. */
  private isOver = false;
  /** Where the wagon stands by itself, from the start of the ride to its end. */
  readonly stops: readonly Stop[];
  /** Set pieces and jobs hold the cart back with these: each is a share of its speed, and 0 stops it. */
  readonly brakes = new Map<string, number>();

  // ---- Who does what ----

  /** Whatever moves or sounds without having been touched asks here first, and what the player does is told here. */
  readonly attention: OneAtATime;
  private touches = 0;
  readonly rolling: Rolling;
  readonly view: DriverView;
  readonly byLamp: ByLamp;
  readonly teller: RideStoryteller;
  readonly sounds: RideSounds;
  private readonly whistle: Whistle;
  private readonly screen: WagonScreen;
  readonly hands: Hands;
  readonly quests: Quests;
  /** Loose toys, which fall over and roll away. */
  readonly physics: Physics;
  /** What the wagon has lost, and what stands in for it. */
  readonly damage: Damage;
  readonly shelves: Shelves;
  /** The tags on what is on them. */
  readonly tagSwings: TagSwings;
  /** What the driver has on, and the duck with them. */
  readonly maskOn: MaskOn;
  /** The settings, on the cart's own set. */
  private readonly console: Console;
  /** From the pointer to them. */
  private readonly ray = new THREE.Raycaster();

  // ---- What others say about it ----

  /** 0 to 1: how far the driver can turn to look round. Out in the open, a lot further. */
  headroom = 0;
  /** Something the driver turns to by themselves. */
  glanceAt: THREE.Vector3 | null = null;
  /** It has all been told before, so at the last stop there is only what there is to play with. */
  hasBeenOutside = false;
  /** What going on means once the line has ended. */
  onLever: (() => void) | null = null;
  /** What a job does with the whistle, besides the noise. */
  onWhistle: (() => void) | null = null;
  private onDay: ((day: string | null) => void) | null = null;
  onDone: ((result: RideResult) => void) | null = null;
  /** It has all come down, because of something the player did twice. Whatever tempts them calls this once its own fall has been seen: the cloth comes next. */
  onCollapse: ((card: CardId) => void) | null = null;
  /** A fork has started to come down. Whoever closes the page now still keeps the card. */
  onFalling: ((card: CardId) => void) | null = null;
  /** Back to the cabin without seeing the end of it. */
  onQuit: (() => void) | null = null;

  // ---- What there is on the way ----

  /** Who has which hall. */
  private readonly book: readonly BookEntry[];
  readonly setPiece: SetPiece;
  readonly ending: Ending;
  /** Things that aren't records and still answer to the lamp. */
  readonly spots: Spot[] = [];
  /** Jobs add no lights, or every shader would be made again. They take these, which cast no shadow, and put them back at 0. */
  readonly borrowedLights: readonly [THREE.PointLight, THREE.PointLight] = [new THREE.PointLight("#fff", 0, 6, 2), new THREE.PointLight("#fff", 0, 6, 2)];
  /** What shines in through the holes in the walls. A set piece may put lamps on in the house out there. */
  readonly daylight: Daylight;
  private readonly splashes: SplashLights;
  private readonly jobs: Job[];
  /** What the set piece and the ending have put in the scene. */
  private readonly props: THREE.Object3D[];
  /** Of those, what shuts off the end of the line. */
  private readonly endOfLine: readonly THREE.Object3D[];
  /** Everything on the wagon that can be used, by its id. */
  private readonly controls: Record<string, Grip>;
  readonly aboard: Aboard;
  /** Whoever lives beside the line. */
  life!: Life;
  /** For no reason at all. */
  looseToys!: LooseToys;
  toySpots: readonly ToySpot[] = [];
  /** Seconds. */
  private silentFor = 0;
  private readonly names: NamesForReaders;
  /** What GM-9 does with one that hits him. Null: he only blinks. */
  caught: Caught | null = null;
  /** What is better left alone. */
  temptations: readonly Temptation[] = [];
  /** Halls that break the look of the ride, for a joke. */
  rooms: readonly Room[] = [];
  /** The scenes of the story. */
  sights: readonly Sight[] = [];
  /** What another story has aboard. */
  goesAlong: Awaited<ReturnType<Tale["goesAlong"]>> | null = null;
  /** Everybody in those scenes. Each scene draws its own, whenever it is posed. */
  people!: People;
  ducks!: TouchedDucks;
  /** Something to touch, for a laugh. */
  private littleThing: LittleThing | null = null;
  private lyingToys: readonly LyingToy[] = [];
  dressingUp: DressingUp | null = null;
  /** What lives beside the line and is no part of the story. */
  extras: readonly RideExtra[] = [];

  static async load(services: Services, chapter: Chapter, source: LevelData, look: string = chapter.id, { trip, tale }: { trip?: Trip | undefined; tale?: Tale | undefined } = {}): Promise<Ride> {
    const sun = (trip?.sun ?? look) as DaylightChapter;
    const { style } = LOOKS[(trip?.look ?? look) as DaylightChapter];
    services.audio.prepareRooms(style);
    const level = structuredClone(source);
    const odd = trip ? undefined : RIDES.find((ride) => ride === look);
    if (!trip) drawOtherDays(level, look);
    const oddTag = odd && hideGems(level, odd);
    const jobs = tale?.jobs ?? jobsFor(look).map((make) => make());
    const envelope = look === chapter.id && !tale ? ENVELOPES[chapter.id] : undefined;
    const book = trip ? [] : bookOf(look, { tale });
    const hallsWith = (kinds: readonly Kind[] | undefined) => new Set(book.filter(({ kind }) => kinds?.includes(kind)).map(({ hall }) => hall));
    const block = envelope && !hallsWith(HAS_WORK).has(envelope.hall) && level.blocks[envelope.hall];
    if (block) block.targets = [{ kind: "envelope", label: "Ines to Lucía  $140", tx: "did it arrive?" }, ...block.targets.slice(0, 7)];
    const notes = trip?.notes ?? (look === chapter.id ? RIDE_NOTES[chapter.id] : []);
    const [tunnel, cart, setPiece, ending, daylight] = await Promise.all([
      Tunnel.load(level.blocks, style, sunnySide(sun), trip ? undefined : sightSides(look, tale), new Map(notes.map(({ hall, bay }) => [hall, bay])), { mended: odd && !tale ? mendedHalls(odd, services.save.data.cards) : [], isAnotherStory: !!(trip || tale) }),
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
    const oddOne = odd && oddTag ? OddOne.make({ ride: odd, oddTag, tunnel, wagon, sounds: audio, isFound: save.data.oddOnes.includes(odd), isStill: () => gfx.reducedMotion, saying: () => talk.line, onFound: ({ said }) => {
      save.data.oddOnes.push(odd);
      save.write();
      ride.told.answer([said], { isBusy: !talk.isFreeForThings });
    } }) : null;
    for (const { hall, note } of notes) tunnel.pin(note, hall);
    const clear = book.filter(({ kind }) => kind !== KEEPS_ITS_FLOOR);
    for (const hall of tunnel.halls.keys()) if (isClaimed(clear, hall)) tunnel.claim(hall);
    tunnel.walk([...hallsWith(HAS_PEOPLE)]);
    const ride = new Ride({ book, services, chapter, level, look, tunnel, cart, setPiece, ending, jobs, scene, hands, damage, daylight, aboard: { duck, slip, souvenir, oddOne }, trip, tale });
    const cutBefore = tunnel.openings;
    ride.toySpots = looseToysOn(look, book, level.blocks.map(({ hash }) => hash), tale);
    [ride.life, ride.people] = await Promise.all([Life.load(ride, style), loadPeople(look, services.gfx.quality)]);
    // Where somebody lives the floor has to be clear, so those halls have been built again.
    daylight.moveOpenings(cutBefore, tunnel.openings);
    scene.add(ride.people.group);
    const [looseToys] = await Promise.all([LooseToys.load({ scene, hands, physics: ride.physics, audio, spots: ride.toySpots, aims: ride.aims }), ...jobs.map((job) => job.load(ride))]);
    ride.looseToys = looseToys;
    if (!trip) [ride.temptations, ride.rooms, ride.littleThing, ride.lyingToys, ride.dressingUp, ride.sights] = await Promise.all([tale ? [] : loadTemptations(look, ride), loadRooms(look, ride), tale ? null : loadLittleThing(look, ride), LyingToy.loadAll(look, ride), DressingUp.load(look, ride, holdingIn(services, { scene, eyes: ride.camera, wordsFrom: "above" })), loadSights(look, ride, tale)]);
    if (tale) ride.goesAlong = await tale.goesAlong(ride);
    ride.ducks = new TouchedDucks({
      roomOf: (key) => roomOf(ride, key),
      scene, hands, people: ride.people, audio: services.audio,
      get isStill() { return gfx.reducedMotion; },
      get z() { return ride.z; },
      answer: (line) => void (ride.teller.isStorySoon || sayOnlyOnce(save, line, (one) => talk.answer(one))),
    });
    // Somebody who follows an envelope, looks a contract up or goes out for a day has another line before them.
    if (!trip && !tale && look !== "dyor") ride.extras = await loadExtras(ride, look);
    await ride.life.ready();
    // Everything the ride will ever show is in the scene by now, so that nothing has to be made ready on the way.
    scene.add(services.cueCard.group);
    line.bend(ride.scene);
    await gfx.prepare(scene);
    return ride;
  }

  private constructor({ book, services, chapter, level, look, tunnel, cart, setPiece, ending, jobs, scene, hands, damage, daylight, aboard, trip, tale }: { book: readonly BookEntry[]; services: Services; chapter: Chapter; level: LevelData; look: string; tunnel: Tunnel; cart: Cart; setPiece: SetPiece; ending: Ending; jobs: Job[]; scene: THREE.Scene; hands: Hands; damage: Damage; daylight: Daylight; aboard: Aboard; trip: Trip | undefined; tale: Tale | undefined }) {
    this.book = book;
    this.services = services;
    this.chapter = chapter;
    this.level = level;
    this.tunnel = tunnel;
    this.cart = cart;
    this.setPiece = setPiece;
    this.ending = ending;
    this.jobs = jobs;
    this.chapterLook = look;
    this.attention = new OneAtATime(isQuietRide(look) ? "quietRide" : "ride");
    this.sounds = new RideSounds(services.audio);
    this.whistle = new Whistle(this, look, trip ? null : setPiece);
    this.rolling = new Rolling(this);
    this.view = new DriverView(this);
    this.scene = scene;
    this.hands = hands;
    this.damage = damage;
    this.daylight = daylight;
    this.aboard = aboard;
    this.spots.push(...(aboard.oddOne?.spots ?? []));
    const teaches = trip?.teaches ?? false;
    const lines: RideLines[] = tale ? tale.lines : look === "morning" ? MORNING.ride : look === chapter.id ? STORY[chapter.id].ride : [];
    const anywhere = trip ? [] : ANYWHERE.map((entry) => ({ ...entry, kind: "remark" as const }));
    // On a trip everything is about the day that one is in.
    const entries: Entry[] = trip ? trip.lines.map((entry) => ({ ...entry, kind: "where" })) : entriesOf(lines);
    this.teller = new RideStoryteller(this, [...entries, ...anywhere]);
    // What is told of right at the end of the line is told there.
    this.stops = (trip ? stopsOnTrip(trip.lines) : stopsOf(look, tale)).map((stop) => ({ ...stop, z: Math.max(stop.z, this.end) }));
    this.byLamp = new ByLamp(this, { teaches });
    this.screen = new WagonScreen(this);
    this.names = new NamesForReaders(services.input);
    this.result.records = tunnel.halls.reduce((sum, hall) => sum + hall.records.length, 0);
    const { song, fog, air } = LOOKS[(trip?.look ?? look) as DaylightChapter];
    scene.fog = mistOf(air, fog);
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
    // GM-9 sits on the right of the wagon, the Helpline comes out of the rim on the left, and the machine is behind the door.
    audio.sit({
      radio: () => cart.wagon.gm9.group.getWorldPosition(SPEAKS_FROM),
      telephone: () => cart.wagon.anchors.plugOld.getWorldPosition(SPEAKS_FROM),
      intercom: () => SPEAKS_FROM.set(0, 1.6, this.end - 6),
    });
    gfx.onQuality = (size) => cart.setShadowSize(size);
    this.sounds.begin(song, (trip?.look ?? look) as DaylightChapter);
    Object.assign(input.finger, { x: 0, y: 0.05 });
    line.lay(trip?.way ?? LINES[look] ?? [], { banks: !gfx.reducedMotion });
    line.bendLights(scene);
    daylight.addTo(scene);
    this.splashes = new SplashLights(tunnel.style.bounce.floor, tunnel.style.bounce.walls);
    scene.add(this.splashes.group);
    this.physics = new Physics({ floorY: 0, halfWidth: tunnel.style.wall, limit: gfx.quality === "low" || input.usesTouch ? 12 : 24 }, surroundingsOf(this));
    const floor = FLOOR_OF[LOOKS[(trip?.look ?? look) as DaylightChapter].style];
    this.physics.onImpact = ({ object, body }, speed, on) => audio.from(body.position, () => audio.impact(body.mass, speed, object.userData["madeOf"], 0, on.is === "floor" ? floor : (on.madeOf ?? "wood")));
    this.shelves = new Shelves({ scene, tunnel, hands, isQuiet: QUIET_RIDES.includes(look) });
    this.shelves.onTug = () => this.teller.answer(BARKS.tug, true);
    this.shelves.onTrick = (trick, { position }) => audio.from(position, () => soundOfTrick(trick, audio));
    this.tagSwings = new TagSwings(tunnel);
    const doesItsTrick = (record: ThingRecord) => gfx.reducedMotion || this.shelves.hop(record);
    this.tagSwings.onMissed = doesItsTrick;
    this.tagSwings.onPunchline = (record) => {
      audio.from(record.position, () => audio.tock(0, FLIP_IS_HEARD));
      doesItsTrick(record);
    };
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
    cart.wagon.hasKeyCard = teaches || (look === "genesis" && !services.save.data.completed.includes("genesis"));
    const controls = cart.wagon.controls({ onWhistle: () => this.whistle.blow(), onPoke: () => this.teller.poke(), onTelevision: () => this.pause() });
    for (const grip of controls) hands.add(grip);
    this.controls = Object.fromEntries(controls.map((grip) => [grip.id, grip]));
    hands.readables = () => this.byLamp.readables();
    const before = new Set(scene.children);
    setPiece.start?.(this);
    // Whoever needs a hall has said so by now, and its holes are where they stay.
    daylight.setOpenings(tunnel.openings);
    const beforeTheEnd = new Set(scene.children);
    ending.start(this);
    this.props = scene.children.filter((object) => !before.has(object));
    this.endOfLine = scene.children.filter((object) => !beforeTheEnd.has(object));
    this.view.update(1);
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
    return isClaimed(this.book, hall, side);
  }
  /** People lost what they had here, or somebody is being robbed: no jokes. */
  get isQuiet(): boolean {
    return isQuietRide(this.chapterLook);
  }
  /** What a toy can be thrown at, in line space. */
  private get aims(): Parameters<typeof LooseToys.load>[0]["aims"] {
    const { cart: { wagon: { gm9 } }, hands, controls } = this;
    return {
      ducks: () => ducksNear(this).map(({ at }) => at),
      things: () => this.tunnel.halls.slice(this.hallIndex, this.hallIndex + 2).flatMap(({ records }) => records.map(({ position }) => position)),
      isBlocked: (from, to) => sceneBetween(this, from, to) !== null,
      aboard: () => {
        const { at, radius } = gm9.hitAt[0]!;
        // At the top of his head: the television stands before the rest of him.
        return at.add(new THREE.Vector3(0, radius, this.z));
      },
      isOnAboard: () => hands.isOnBox(controls["gm9"]!),
    };
  }
  /** Something is in the hand, or the wagon stands before the mirror: the hands belong to that. */
  get isHolding(): boolean {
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
  get stopAt(): number | null {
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
  /** Goes straight to the start of a hall. For tests, and for jumping. */
  skipTo(hall: number): void {
    this.hands.letGo();
    this.rolling.forget();
    this.speed = 0;
    for (const toy of this.lyingToys) toy.drop();
    this.z = -clamp(hall, 0, this.tunnel.halls.length - 1) * HALL_LENGTH - 0.01;
    this.told.skipTo(hall);
    this.lastHall = -1;
    this.view.update(1);
    this.showLine();
    this.services.gfx.forget();
  }
  /** Metres to the end of the tunnel. */
  get remaining(): number {
    return this.z - this.tunnel.endZ;
  }

  pause(): void {
    if (this.isPaused || this.left || this.lyingToys.some(({ isHeld }) => isHeld) || this.dressingUp?.isBusy || this.setPiece.putBack?.()) return;
    this.dressingUp?.hide(true);
    this.hands.rest();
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
    this.screen.drawAgain();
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
    if (this.view.lean > 0.7 && input.justPressed("press") && hit) this.console.press();
    if (input.justPressed("pause") && this.view.lean > 0.3) this.resume();
    this.console.update(dt);
    const { mesh } = this.cart.screen;
    gfx.looksAt = { as: "held", distance: mesh.getWorldPosition(new THREE.Vector3()).distanceTo(this.camera.position) };
  }
  private lit(hall: Hall): void {
    this.sounds.lit(hall, Math.abs(-hall.index * HALL_LENGTH - this.z));
  }

  /** The lamp has been on it for long enough. */
  read(record: ThingRecord): void {
    this.sounds.read();
    this.result.read++;
    this.charge = Math.min(1, this.charge + CHARGES.thing);
    if (this.tunnel.markRead(record)) {
      this.result.halls++;
      this.charge = Math.min(1, this.charge + CHARGES.hall);
    }
    if (!this.services.gfx.reducedMotion && !this.tagSwings.letsWait(record)) this.shelves.hop(record);
    this.setPiece.onRead?.(this, record);
    if (record.data.kind === "envelope") {
      const { line } = ENVELOPES[this.chapter.id]!;
      const { save } = this.services;
      if (!save.data.stamps.includes(this.chapter.id)) save.data.stamps.push(this.chapter.id);
      save.write();
      this.teller.answer([line]);
    }
    this.screen.drawAgain();
  }

  /** Where what GM-9 speaks of is, while he does, in line space. */
  get speaksOf(): THREE.Vector3 | null {
    return this.teller.speaksOf;
  }
  /** Decides what is said on the way. */
  get told(): ToldWhenSeen {
    return this.teller.told;
  }

  // ---- Driving ----

  /** Somebody has pressed it twice: nothing beside the line holds the wagon back. It goes no faster. */
  get fast(): boolean {
    return this.rolling.isFast;
  }
  /** Where the pointer was when a key took over from the eyes. */
  get keysFrom(): { x: number; y: number } | null {
    return this.rolling.keysFrom;
  }
  /** The end of the line, where its ending is. */
  get end(): number {
    return this.tunnel.endZ + this.ending.stopShort;
  }
  /** Something comes down, or the line has ended: there is nowhere to go to. */
  get isStuck(): boolean {
    return this.arrived || this.temptations.some(({ isFalling }) => isFalling);
  }
  /** Here and now. */
  stop(): void {
    this.rolling.stop();
  }
  /** The wagon has come to the end of the line. */
  arrive(): void {
    this.arrived = true;
    this.speed = 0;
    this.services.audio.brake();
    this.screen.runHome();
    void this.ending.arrive(this).then(() => this.finish());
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

  // ---- Looking ----

  /** How far the driver has turned round. */
  get head(): DriverView["head"] {
    return this.view.head;
  }
  /** The driver looks there at once: between two pictures, for whoever wants nothing to move. */
  cutTo(point: THREE.Vector3): void {
    this.view.cutTo(point);
  }
  /** Degrees from top to bottom that are seen of what somebody leans in to. */
  viewOf(readable: Readable): number {
    return this.view.viewOf(readable);
  }
  get years(): YearCounter {
    return this.screen.years;
  }

  /** Bends everything, whatever was added since, and looks at it from the driver's seat. */
  private showLine(): void {
    line.bend(this.scene);
    line.seeThrough(this.camera, this.services.gfx.camera);
    this.services.audio.listensFrom(this.services.gfx.camera, line);
  }

  // ---- Every picture ----

  update(dt: number): void {
    this.hands.choose();
    this.view.touch.isFor = this.hands.fingerIsFor;
    this.cart.wagon.narrow = this.isNarrow;
    this.rolling.update(dt);
    this.view.update(dt);
    if (this.isPaused) {
      this.useConsole(dt);
      this.cart.update(dt, this.z, this.speed, this.byLamp.point);
    } else this.play(dt);
    this.teller.moveGm9(dt);
    this.tunnel.update(dt, this.z, Math.abs(this.view.head.yaw) > LOOKS_ROUND);
    this.daylight.update(dt, this.z, this.camera);
    this.tunnel.chosenFor(this.daylight.shadedBy);
    this.splashes.update(dt, this.daylight, this.services.gfx.camera.position);
    this.showLine();
  }
  /** Everything that waits while the settings are open. */
  private play(dt: number): void {
    const { audio, talk, input, save } = this.services;
    const { byLamp, view } = this;
    this.sounds.update(dt);
    this.teller.putAway();
    byLamp.aim(dt);
    this.cart.update(dt, this.z, this.speed, byLamp.point);
    this.shelves.update(this.hallIndex, dt);
    byLamp.teach();
    this.aboard.duck.update();
    // At a job he stands right behind what there is to do.
    this.controls["gm9"]!.enabled = talk.busy || !this.isStanding;
    if (!this.isHolding) this.hands.update(dt);
    this.names.update(this.isHolding ? null : this.hands.hovered);
    this.quests.update(dt);
    this.referee(dt);
    for (const temptation of this.temptations) temptation.update(dt);
    for (const room of this.rooms) room.update(dt);
    this.people.begin();
    for (const sight of this.sights) sight.update(dt);
    for (const extra of this.extras) extra.update(dt);
    this.people.end();
    this.ducks.update(dt);
    this.littleThing?.update(dt);
    for (const toy of this.lyingToys) toy.update(dt);
    this.dressingUp?.update(dt);
    this.maskOn.isAtMirror = this.dressingUp?.isBefore === true;
    this.maskOn.update(dt);
    this.showTheBall(dt);
    this.looseToys.update(dt, this.z);
    this.physics.update(dt, this.z);
    this.life.update(dt);
    this.damage.update(dt, this.speed);
    this.aboard.slip.update(dt, this.isNarrow, this.cart.eye, { yaw: view.look.yaw, half: view.half.x });
    this.aboard.souvenir?.update(dt);
    this.aboard.oddOne?.update(dt);
    if (!this.isHolding) view.focus();
    byLamp.lightTheJob(dt);
    byLamp.read(dt);
    this.tagSwings.update(dt, byLamp.targets(), {
      camera: this.services.gfx.camera, height: input.size.height, isStill: this.services.gfx.reducedMotion, speed: this.speed, isListening: this.teller.says === "story" || (this.isNarrow && !view.turnsToTags),
      isBusy: this.hasHandsFull || this.isStuck || this.fast || (!byLamp.heldTag && this.temptations.some(({ isNear }) => isNear)), leansTo: this.hands.leaningTo?.id ?? null, holds: byLamp.heldTag, isNarrow: this.isNarrow, isHeldBack: this.teller.tellsOf !== null, isLed: view.isLedBySights, turnsToTags: view.turnsToTags, lampFrom: (at) => byLamp.angleTo(at), sees: (tag) => byLamp.seesTag(tag),
    });
    const index = this.hallIndex;
    if (index !== this.lastHall) {
      this.lastHall = index;
      const { data } = this.hall;
      audio.setHash(data.hash);
      this.setPiece.enter?.(this, this.hall);
      for (const extra of this.extras) extra.entered?.(index);
    }
    save.data.played += dt;
    byLamp.update(dt);
    this.teller.update(dt);
    this.screen.turnTheYear(dt);
    for (const spot of this.spots) spot.update(this, dt);
    this.setPiece.update?.(this, dt);
    this.whistle.update(dt);
    this.goesAlong?.update(dt);
    this.ending.update(this, dt);
    this.dust.update(dt, this.camera.position, this.cart, this.services.gfx.drawnHeight);
    this.screen.update(dt);
    if (input.justPressed("pause")) this.pause();
  }

  /** The first ball of all jumps up a bit, once, between two pieces of the story. It is the only word about what can be done with toys. */
  private showTheBall(dt: number): void {
    const { attention, looseToys, teller, services: { gfx } } = this;
    const { at, id, seconds, after } = SHOWS_ITSELF;
    this.silentFor = teller.says ? 0 : this.silentFor + dt;
    if (gfx.reducedMotion || this.silentFor < after || !looseToys.isUntouched(id)) return;
    const ahead = this.z - looseToys.placeOf(id)!.z;
    if (ahead > at.from && ahead < at.to && teller.untilStory > seconds && attention.asks({ kind: "stir", id, seconds, isOnce: true, isLastChance: true, side: 1 })) looseToys.stir(id);
  }
  /** Tells the referee what goes on, before anybody asks to begin something. */
  private referee(dt: number): void {
    const { attention, hands, teller } = this;
    if (hands.touches !== this.touches) attention.answers(TOUCH_LASTS);
    this.touches = hands.touches;
    const isTakenUp = this.hasHandsFull || this.isStuck || this.fast || hands.held !== null || hands.leaningTo !== null;
    const eyesOn = isTakenUp ? "something else" : this.temptations.some(({ isNear }) => isNear) ? "stir" : null;
    // Everybody who asks in this picture wants to know the same.
    let untilStory: number | null = null;
    attention.update(dt, { hall: this.hallIndex, isStanding: this.speed === 0, says: teller.says, untilStory: () => (untilStory ??= teller.untilStory), eyesOn });
  }

  /** Right after each picture. */
  afterPicture(dt: number): void {
    this.dressingUp?.afterPicture(dt);
  }

  /** Whoever brings the halls down does the same to the wall at their end, or it would stand in the wood by itself. */
  hideEndOfLine(): void {
    for (const prop of this.endOfLine) prop.visible = false;
  }
  dispose(): void {
    const { gfx } = this.services;
    gfx.onQuality = null;
    gfx.renderer.domElement.style.cursor = "";
    this.services.input.onKey = null;
    for (const job of this.jobs) job.dispose();
    this.life.dispose();
    this.looseToys.dispose();
    this.names.dispose();
    for (const temptation of this.temptations) temptation.dispose();
    for (const room of this.rooms) room.dispose();
    for (const sight of this.sights) sight.dispose();
    for (const extra of this.extras) extra.dispose();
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
    this.sounds.end();
  }
}

/** Frees what was made for one ride only, and its materials. What they share with others comes back by itself when it is next drawn. */
function scrapWithMaterials(root: THREE.Object3D): void {
  scrapWithPictures(root);
  root.traverse((node) => {
    if (node instanceof THREE.Mesh || node instanceof THREE.Points || node instanceof THREE.Line) for (const material of [node.material].flat() as THREE.Material[]) material.dispose();
  });
}
