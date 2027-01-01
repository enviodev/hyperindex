import * as THREE from "three";
import type { ChapterId } from "../../shared/chapters.ts";
import { Closer, type Frame, frameOf, smallestAt } from "../engine/closer.ts";
import { type Chapter, specFor } from "../../shared/chapters.ts";
import type { IndexerRun, LiveAccess, Research } from "../data/backend.ts";
import type { CardId } from "../collapse/cards.ts";
import { CardPage } from "../cards/card-page.ts";
import { type WayBack, wayBackTo } from "../collapse/forks.ts";
import { PackedAway } from "../collapse/packed-away.ts";
import { type RoomFall, RubberFall, TinFall } from "../collapse/room-falls.ts";
import type { Marked } from "../collapse/score.ts";
import type { Look } from "../engine/gaze.ts";
import { turnsFor } from "../engine/turns-for.ts";
import { approach, clamp, lerp, Random } from "../engine/math.ts";
import { canvasTexture, FONTS, plateTexture } from "../engine/text.ts";
import { Hands, type Grip, type Socket, type Task } from "../play/hands.ts";
import { KEEPSAKE_OF } from "../play/made-of.ts";
import { NamesForReaders } from "../play/names-for-readers.ts";
import type { Place, Services } from "../services.ts";
import type { PostcardShelf } from "../together/postcard-shelf.ts";
import type { Side } from "../story/script.ts";
import { WAYS_BACK } from "../story/collapse-lines.ts";
import { wrongLine } from "../story/lines.ts";
import { ROOM_NOTES } from "../story/notes.ts";
import type { PageId } from "../story/pages.ts";
import { place } from "../world/assets.ts";
import { hubBounce } from "../world/bounce.ts";
import { hallLamps, litByHalls } from "../world/hall-light.ts";
import { Printer } from "../world/printer.ts";
import { Screen } from "../world/screen.ts";
import { NOTE_SIZE, stickyNote, toyMaterial, toySurface } from "../world/toys.ts";
import { cueCardLayout } from "../world/cue-card.ts";
import { TUBE as SMALL_TUBE } from "../world/television-size.ts";
import { television } from "../world/wagon.ts";
import { powerOfSet } from "./power-of-set.ts";
import { Gm9 } from "../world/gm9.ts";
import { DraggedView, Finger } from "../engine/finger.ts";
import { Storyteller } from "../ride/storyteller.ts";
import { PAINT, plain, scrapWithPictures, Workbench } from "../world/workshop.ts";
import { CardString, type Hanging } from "./card-string.ts";
import type { Corners } from "../desktop/corners.ts";
import { OutOfGlass } from "./out-of-glass.ts";
import { Console, standBefore, type ConsoleEvents } from "./console.ts";
import { BOOK_DISTANCE, ExerciseBook, isTall } from "./exercise-book.ts";
import { growthChart } from "./growth-chart.ts";
import { IndexerToy, type ToyPicks } from "./indexer-toy.ts";
import { PHONE_BOOK_DISTANCE, PhoneBook } from "./phone-book.ts";
import { Daylight, type HourId } from "../world/daylight.ts";
import { Dust } from "../world/dust.ts";
import { line } from "../world/line.ts";
import { SplashLights } from "../world/splash-lights.ts";
import { BACK, CEILING, DESK, FRIDGE_STANDS, FRONT, HALF, PIG_STANDS, TEAR, WINDOW } from "./floor-plan.ts";
import { DarkRoom, type DarkThing, SLIT, SUN_FROM } from "./dark-room.ts";
import { LIST_IN_VIEW, wallInView } from "./dark-list.ts";
import { DayBlanket } from "./day-blanket.ts";
import { TURNS, turnsToBlanket } from "./turns.ts";
import { PutStraight } from "./put-straight.ts";
import { TodaysCorner } from "./todays-corner.ts";
import { ForgottenToys } from "./forgotten-toys.ts";
import { mendedInRoom } from "./mended-in-room.ts";
import { PaperDuck, SHADOW, SHADOW_SEEN } from "./paper-duck.ts";
import { RoomStirs } from "./room-stirs.ts";
import { roomSurprises, type Surprise } from "./room-surprises.ts";
import type { WoodenIndexer } from "./wooden-indexer.ts";
import { biscuitTin, ceiling, coats, desk, doorBolt, doorFrame, doorPanel, type DoorWords, EVIDENCE_PLACE, KEEPSAKES, keepsakeShelf, lining, miningRig, pieceBlock, piggyBank, POSTER, plateClock, rug, shell, SOCK_DRAWER_AT, socketBoard, telephone, toyChest, windowFrame } from "./furniture.ts";

type RoomThing = "terminal" | "toy" | "today" | "days" | "phone" | "door" | "stove" | "coats" | "tin" | "board" | "window" | "wire" | "clock" | "poster" | "lamp" | "plug" | "shelf" | "pig" | "paper-duck";
/** Never, if a name is in both: one of the two would answer to a press on the other, and the story would wait for ever. */
type Apart<One extends string, Other extends string> = [One & Other] extends [never] ? One | Other : never;
export type ThingId = Apart<RoomThing, DarkThing>;
/** Seconds that a thing which knows its own place lies about first, for anybody who would like to carry it there. */
const HOP_AFTER = 2;
type Mood = "ordinary" | "dark" | "morning";

const EYE = new THREE.Vector3(0, 1.5, 0.95);
/** The television is the wagon's, made for somebody with more room. */
const TELEVISION = 2;
const TUBE = { width: SMALL_TUBE.width * TELEVISION, height: SMALL_TUBE.height * TELEVISION };
const NOTE_WIDTH = 0.28;
/** Of its own letters, with the sticks under it. */
const CUE_CARD_HIGH = 3.75;
/** Where the wooden indexer waits on the desk. */
const TOY_STANDS = { x: 0.84, z: -0.74, turn: -0.46, size: 0.78 };
/** The end of the desk that its box stands at, on a leaf. */
const DESK_END = 1.02;
const TODAY_STANDS_AT = -0.72;
/** On the wall behind the player, far enough to the right for its edge to be seen past the door. */
const BLANKET_HANGS_AT = 1.32;
/** From here on, of 1, somebody wants to see more, even with the pointer on something large. */
const AT_THE_EDGE = 0.9;
/** Seconds that a press may last to be a tap, and how far it may go, in halves of the picture. */
const TAP = { seconds: 0.35, moves: 0.06 };
/** What only says something when it is pressed, so that the same press can come closer to it. */
const READS_WITH: ReadonlySet<string> = new Set(["shelf", "board", "poster", "coats", "clock", "plug", "pig"]);
/** Radians that a finger tilts it up and down, below what somebody looks at who does neither, and how closely the picture follows that finger. */
const NODS = { most: 0.5, rest: 0.13, follows: 30 };
/** The lamp's light, borrowed for the blanket, from where it hangs. */
const LIGHT_ON_BLANKET = { from: new THREE.Vector3(0.75, 0.95, 2.1), color: new THREE.Color("#fff3e4"), intensity: 21 };
const LAMP = { from: new THREE.Vector3(0.4, DESK + 0.62, -0.88), to: new THREE.Vector3(0.42, DESK, -0.72), color: "#ffdcb4", intensity: 0.6 };
/** Seen from the player: over the left shoulder, as the sun comes in. */
const SUN_ON_TOY = { from: new THREE.Vector3(-0.95, 0.8, 0.1), to: new THREE.Vector3(0, -0.02, -1.2), color: new THREE.Color("#ffd592"), intensity: 10 };
/** Seconds that a finger or a pointer may take to find the thing it was after, before the note goes back. */
const NOTE_HOLD = { distance: 0.62, seconds: 0.35 };
/** Metres round the telephone that a press picks it up from, and while it rings: as far as the note over it. */
const PHONE_REACH = { still: 0.2, rings: 0.55 };
/** For what moves by itself: from that share of half the picture on it is in its outer half, so much of it has to be in the picture at all, and so many radians from where they point somebody is looking at it. */
const ASIDE = { from: 0.5, shown: 0.4, lookedAt: THREE.MathUtils.degToRad(8) };
/** How far a pointer goes, of half the picture, before it may turn the head away again from what it has just been turned to. */
const STIRRED = 0.06;

/** What the room can bring about. */
export interface CabinEvents extends Omit<ConsoleEvents, "leave"> {
  /** The right question got the right indexer, or didn't. */
  answered(chapter: Chapter, run: IndexerRun, isRight: boolean, picks: ToyPicks): void;
  /** Once more on a ride that has been ridden. */
  ride(ride: PageId): void;
  /** To a machine out of the telephone book. */
  rideResearch(found: Research, run: IndexerRun): void;
}
export interface CabinState {
  /** Chapters ridden, and how many. */
  completed: readonly string[];
  progress: number;
  mood: Mood;
  /** Every ride has been ridden. */
  isOver: boolean;
  /** Chapters whose job the player did by hand, and whose keepsake is on the shelf already. */
  kept: ReadonlySet<ChapterId>;
  /** One that has just ridden home. */
  fresh: ChapterId | null;
  /** The next ride. */
  leadsTo: Chapter | null;
  /** Whose question is to be answered here. */
  asks: Chapter | null;
  /** Rides with a page in the exercise book. */
  pages: readonly PageId[];
  /** Rides on which the odd one out was found. */
  oddOnes: readonly string[];
  /** What has fallen down so far. */
  cards: readonly CardId[];
  /** What can bring the room down now, once nothing is being told any more. */
  tempts: ReadonlySet<CardId>;
  /** There is a box beside the wooden indexer, with a new question every day. */
  hasTodaysBox: boolean;
  /** The blanket of days hangs behind the player. */
  hasBlanket: boolean;
  /** The telephone book hangs beside the telephone. */
  hasPhoneBook: boolean;
  /** A friend's link has led here, for this one thing. Until it has been done, nothing else in reach can be mistaken for it. */
  sentFor: RoomCard | null;
  /** The tin has brought it all down, and somebody still has to put the radio straight. */
  isAfterTin: boolean;
  score: Marked;
}
/** What the room itself can end in. */
type RoomCard = "tin" | "rubber";
/** How far the tin comes out before anybody has said anything about it, and how far of that counts as a go: a tap is one, too. */
const TIN_STICKS_AT = 0.35;
const TIN_TRIED_AT = 0.15;
/** On the tin. A go at that makes it hop, so that anybody can see who is speaking and why. */
const GM9_AT = { x: -0.74, y: DESK + 0.122, z: -1.04 };
/** An upright picture ends at the middle of the tin, so he is smaller there and stands on the near edge of it. */
const GM9_IN = { wide: { x: GM9_AT.x, size: 1.25 }, narrow: { x: -0.655, size: 1 } };
const HOP = { seconds: 0.55, high: 0.07 };
/** Goes, after which it comes out: a tap can't pull it all the way. */
const TIN_GOES = 2;
/** Seconds after the first in which another is still the same one: a double click hasn't been warned. */
const SAME_GO = 1.2;
/** Pixels that a finger has gone with the tin in its hand and the tin hasn't: it went some other way, and meant this one. */
const TIN_STRAYS_AT = 40;
/** Seconds of nothing, before the thing somebody was sent for moves by itself, and before a word is said about it. */
const IDLES = { moves: 12, said: 30 };
/** How the head turns when everything goes, so that none of it happens beside the picture: between GM-9 and the telephone, or to the middle of the paper. An upright phone has no room for the telephone: the tin is why it falls. */
const WATCHES = {
  tin: { wide: { yaw: -0.1, fov: 72 }, tall: { yaw: 0, fov: 100 } },
  rubber: { wide: { yaw: 0.05, fov: 62 }, tall: { yaw: 0.14, fov: 100 } },
} satisfies Record<RoomCard, object>;
/** Where the string is, and how far up. */
const STRING_AT = new THREE.Vector3(-HALF + 0.012, 2.2, 0.72);
/** Goes of the rubber: before a line stays out, and before the rest goes after it. */
const RUBS = { once: 9, again: 6 };

interface Note {
  mesh: THREE.Mesh;
  home: { position: THREE.Vector3; turn: THREE.Quaternion; scale: number };
  /** 0 on its wall, 1 before the player's eyes. */
  lifted: number;
}

/** Where the door goes. */
function doorWords({ mood, isOver, leadsTo }: CabinState): DoorWords {
  if (mood === "morning" || !leadsTo) return isOver ? ["WHERE TO?", "look in the book"] : ["OUT", "mind the step"];
  if (leadsTo.id === "head") return ["NOW", "this way"];
  if (leadsTo.id === "locks") return ["TONIGHT", "this way"];
  return [leadsTo.era.match(/\d{4}/)![0], "this way back"];
}
/** What the room is furnished with. */
async function furnish(state: CabinState, { audio, gfx }: Services) {
  const embers = new THREE.MeshBasicMaterial({ color: "#000" });
  const pieces = {
    shell: shell(), ceiling: ceiling(), rug: rug(), window: windowFrame(WINDOW.width, WINDOW.height), desk: desk(DESK), television: television(), gm9: Gm9.load({ hasReel: false }), tin: biscuitTin(), telephone: telephone(), rig: miningRig(embers),
    pig: piggyBank(state.mood === "morning"), chest: toyChest(), clock: plateClock(), coats: coats(), doorFrame: doorFrame(),
    door: doorPanel(doorWords(state)), sockets: socketBoard(), shelf: keepsakeShelf(state.kept), fresh: state.fresh ? KEEPSAKES[state.fresh]!.make() : null,
    printerPaint: toySurface("paint", { color: PAINT.green, rough: 0.7 }), card: toyMaterial("card"),
    lamp: place("desk_lamp_arm_01", { scale: 0.85 }), board: place("standing_chalkboard_01", { scale: 1.05 }), boots: place("rubber_boots", { scale: 0.95 }), stool: place("painted_wooden_stool", { height: 0.48 }),
    torch: place("pastic_torch_6v", { scale: 1.72 }), book: ExerciseBook.load(), bolt: doorBolt(), duck: place("rubber_duck_toy", { height: 0.17 }), pillow: place("throw_pillows_01", { height: 0.2 }), hanging: hangingLamp(), shelfBrackets: phoneShelf(),
    mended: mendedInRoom(state.mood === "dark" || state.sentFor ? [] : state.cards),
    surprises: roomSurprises(audio, () => gfx.reducedMotion),
  };
  return { embers, ...(Object.fromEntries(await Promise.all(Object.entries(pieces).map(async ([id, piece]) => [id, await piece]))) as { [Id in keyof typeof pieces]: Awaited<(typeof pieces)[Id]> }) };
}
type Furniture = Awaited<ReturnType<typeof furnish>>;

/** An enamel shade on a bit of flex. Its rim is at y = 0. */
async function hangingLamp(): Promise<THREE.Group> {
  const outline = [[0.03, 0.2], [0.05, 0.17], [0.075, 0.13], [0.17, 0.07], [0.235, 0.0], [0.24, -0.006], [0.23, 0], [0.165, 0.06], [0.07, 0.12], [0.03, 0.15]].map(([x, y]) => new THREE.Vector2(x, y));
  const group = await new Workbench("hanging").add("gloss", plain(new THREE.LatheGeometry(outline, 44)), PAINT.red).add("matt", plain(new THREE.CylinderGeometry(0.007, 0.007, 0.5, 8).translate(0, 0.44, 0)), "#33271d").glue();
  const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.05, 22, 16), new THREE.MeshBasicMaterial({ color: new THREE.Color(5, 3.6, 2.1) }));
  bulb.position.y = 0.055;
  bulb.name = "bulb";
  return group.add(bulb);
}
const phoneShelf = () => new Workbench("phone-shelf").add("paint", plain(new THREE.BoxGeometry(0.92, 0.035, 0.36)), PAINT.yellow, 0.6).add("wood", plain(new THREE.BoxGeometry(0.035, 0.18, 0.26).translate(-0.34, -0.1, -0.05))).add("wood", plain(new THREE.BoxGeometry(0.035, 0.18, 0.26).translate(0.34, -0.1, -0.05))).glue();

const ROOM = new THREE.Box3(new THREE.Vector3(-HALF, 0, BACK), new THREE.Vector3(HALF, CEILING, FRONT));
const OVER_THE_DESK = ROOM.clone();
OVER_THE_DESK.min.y = DESK;
const HOLES = [{ ...WINDOW, z: BACK, side: "ahead", bars: [0, 0], inside: { ivy: 0.12, floor: false } }, { x: TEAR.x, y: CEILING + 0.05, z: TEAR.z, width: TEAR.deep, height: TEAR.along, side: 0, bars: [0, 0] }] as const;
/** What time it is outside. The story knows that it never is any other. */
const HOUR = { ordinary: "afternoon", dark: "longShadows", morning: "morning" } as const satisfies Record<CabinState["mood"], HourId>;

/** How much of its light is left while somebody's blanket hangs over the window. Bounced light is traced from medium up, and fills the shadows that this room is about: there it gets less to begin with. `stove` is a small fire for one corner. */
const DARK = { exposure: 0.5, exposureTraced: 0.34, grey: 0.22, lamps: 0.06, stove: { share: 0.4, reach: 2.2 }, fireReach: 6.5 };

/** A warm room under a bed, at the end of a toy train line. Everything the player can do between rides is a thing in it. */
export class Cabin implements Place {
  readonly scene: THREE.Scene;
  readonly console: Console;
  readonly printer: Printer;
  onTouch: ((id: ThingId) => void) | null = null;
  /** Rings until it is picked up. */
  ringing = false;
  private ringIn = 0;
  private readonly services: Services;
  private readonly state: CabinState;
  private readonly screen: Screen;
  private readonly hands: Hands;
  private readonly names: NamesForReaders;
  private readonly furniture: Furniture;
  private readonly notes: Note[] = [];
  /** The one that is being read. */
  private reading: Note | null = null;
  private readonly ray = new THREE.Raycaster();
  private readonly look = { yaw: 0, pitch: -0.13 };
  private turn = 0;
  /** On the way out of the first screen, which is the one on the desk. */
  private comingOut: OutOfGlass | null = null;
  /** At the television. */
  private seated = false;
  private lean = 0;
  private readonly doorHinge = new THREE.Group();
  private doorGoal = 0;
  private readonly doorLamp = new THREE.MeshBasicMaterial();
  private readonly doorLight = new THREE.PointLight("#ff4020", 0.5, 2.4, 2);
  private readonly phoneLamp = new THREE.MeshBasicMaterial({ color: "#200" });
  private readonly fire = new THREE.PointLight("#ff9a52", 0.8, 6.5, 2);
  private readonly overhead = new THREE.SpotLight("#ffe0b8", 0.35, 9, 1.05, 0.85, 2);
  private readonly deskLight = new THREE.SpotLight(LAMP.color, LAMP.intensity, 5, 0.75, 0.6, 2);
  private readonly bounce = new THREE.HemisphereLight("#ffe6c4", "#8a5b3a", 0.012);
  private readonly tube = new THREE.PointLight("#ffb055", 0.3, 2.2, 2);
  private readonly pane = new THREE.PointLight("#ffe2b8", 0.12, 3.4, 2);
  /** The portable one, for when the others are out. */
  private readonly torch = new THREE.SpotLight("#fff0d6", 0, 14, 0.24, 0.55, 2);
  torchHeld = false;
  private readonly daylight: Daylight;
  /** After the head ride, and never again. */
  dark: DarkRoom | null = null;
  /** On its thread for good, from the first time that it frightened somebody, and out of sight in the dark room before that. */
  private paperDuck: PaperDuck | null = null;
  private packedAway: PackedAway | null = null;
  private putStraight: PutStraight | null = null;
  /** What the story waits for. */
  private asked: string | null = null;
  private readonly dust = new Dust();
  private readonly splashes = new SplashLights("#d8a873");
  private readonly storyteller = new Storyteller();
  private plugAt = 0;
  private readonly grips = new Map<ThingId, Grip>();
  /** What a touch sets swinging, and since when. */
  private readonly swinging = new Map<THREE.Object3D, { turn: THREE.Euler; since: number }>();
  private doorRattle = 0;
  /** 0 on the hook, 1 lying beside the telephone with somebody talking out of it. */
  private receiverOff = 0;
  isAnswered = false;
  /** Beside the telephone, for whoever has questions of their own. */
  private readonly phoneBook: PhoneBook | null;
  /** The keepsake that hops where it belongs by itself, if nobody carries it. */
  private readonly errands: { grip: Extract<Grip, { verb: "carry" }>; left: number }[] = [];
  onKept: ((id: ChapterId) => void) | null = null;
  /** A page has been turned to. */
  onPage: ((id: PageId) => void) | null = null;
  private readonly onRideAgain: (ride: PageId) => void;
  private stopWatching = () => {};
  private readonly postcards: PostcardShelf;
  private readonly string: CardString;
  /** A card off the string, held up. It has hands of its own, so nothing behind it can be touched. */
  /** Off the string, open before the room. */
  private cardOpen: CardPage | null = null;
  /** What is behind the planks. */
  private readonly outside: THREE.Object3D;
  private readonly falls: Record<RoomCard, RoomFall>;
  private falling: RoomFall | null = null;
  private fallen: RoomCard | null = null;
  /** The first go does something small, and somebody says a word. */
  private readonly warned = new Set<RoomCard>();
  onWarned: ((card: RoomCard) => void) | null = null;
  /** It has come down, and the cloth is next. */
  onCollapse: ((card: RoomCard) => void) | null = null;
  onGoBackTo: ((way: WayBack) => void) | null = null;
  private readonly tin = { goes: 0, triedAt: -Infinity, isOut: false, comesDown: false, from: null as { x: number; y: number } | null };
  private readonly biscuits: Grip;
  /** Seconds that nobody has touched anything, for somebody who was sent for one thing. */
  private idle = { for: 0, moves: 0, touches: 0 };
  onIdle: ((card: RoomCard) => void) | null = null;
  /** The room starts to come down. */
  onFalling: ((card: RoomCard) => void) | null = null;
  /** The head is tilted up, for something on the wall. */
  private isLookingUp = false;
  /** What lies about. Not in the dark, nor before somebody who was sent for one thing. */
  private forgottenToys: ForgottenToys | null = null;
  private readonly rubbing = { isOn: false, from: 0, mayFinish: false };
  /** Nothing is being told any more: the player may go where they like. */
  isTold = false;
  /** The wooden indexer that answers the question. It has hands of its own when it is held up. */
  private readonly toy: IndexerToy<IndexerRun> | null;
  private readonly toyHands: Hands;
  /** The box beside it, and the machine as it is with today's question in it. */
  private readonly today: TodaysCorner | null;
  /** The machine was put down with today's question in it, and whether that has been answered. */
  onTodayPutDown: ((isAnswered: boolean) => void) | null = null;
  /** Where any day at all can be chosen. */
  private readonly blanket: DayBlanket | null;
  /** What the room has of the lamp, wherever that shines. */
  private readonly lampAtRest = new THREE.SpotLight(LAMP.color, LAMP.intensity);
  /** Whoever was busy with the toy or the television has the room before them again. */
  private onBackInRoom: (() => void) | null = null;
  /** Where the pointer was when the head was turned for the player. */
  private readonly pointedWas = { x: 0, y: 0 };
  /** The question has been asked, so the toy can be picked up. */
  isAsked = false;
  private time = 0;
  unlocked = false;
  /** Null where nothing stirs by itself. */
  private readonly stirs: RoomStirs | null;

  static async load(services: Services, state: CabinState, events: CabinEvents): Promise<Cabin> {
    const scene = new THREE.Scene();
    line.off();
    const [furniture, string, daylight] = await Promise.all([
      furnish(state, services), CardString.load(state.cards), Daylight.forWindow(services.gfx, scene, state.mood === "dark" ? [SLIT] : HOLES, HOUR[state.mood], OVER_THE_DESK), hubBounce.load(), services.voices.prepare("cabin"),
    ]);
    // From the left, over the desk and into the room.
    daylight.sunSide = SUN_FROM[state.mood === "dark" ? "slit" : "window"];
    const { audio, gfx } = services;
    const outside = lining();
    furniture.shell.group.add(furniture.ceiling);
    scene.add(outside);
    // It only runs once the room is there.
    let cabin: Cabin | null = null;
    const toy = state.asks && (await IndexerToy.load<IndexerRun>(audio, state.asks, {
      build: async (picks) => {
        const run = await services.backend.deploy(specFor(state.asks!, picks, await services.backend.head()));
        services.save.data.indexers++;
        services.save.write();
        return run;
      },
      answered: (run, isRight, picks) => events.answered(state.asks!, run, isRight, picks),
      takeHome: (run) => {
        services.backend.takeHome(run).save();
        services.together.tookCrate(run.spec, services.talk);
      },
      whyWrong: (picks) => wrongLine(state.asks!.id, picks),
    }, gfx.reducedMotion));
    const [tin, rubber, today, blanket, phoneBook] = await Promise.all([
      TinFall.load({
        scene, gm9: furniture.gm9.group, tin: furniture.tin, duck: furniture.duck, shell: furniture.shell.group, backWall: furniture.shell.backWall, lining: outside, lamp: furniture.hanging, forest: daylight.forestAllRound(), audio, gfx,
        shutHoles: () => daylight.setOpenings([]),
      }),
      RubberFall.load({ scene, audio, gfx, eyesAt: EYE.z, isUpright: isTall(gfx.camera), hasSeenIt: state.cards.includes("rubber") }),
      state.hasTodaysBox ? TodaysCorner.load(services) : null,
      state.hasBlanket ? DayBlanket.load(services, async (day) => {
        const isThere = (await events.rideDay?.(day)) ?? false;
        if (isThere) {
          furniture.door.says([day.slice(0, 4), "this way back"]);
          void cabin!.openDoor();
        }
        return isThere;
      }) : null,
      state.hasPhoneBook ? PhoneBook.load(services, (found, run) => events.rideResearch(found, run)) : null,
    ]);
    cabin = new Cabin({ services, state, events, furniture, string, toy, today, blanket, phoneBook, scene, outside, daylight, falls: { tin, rubber } });
    if (state.isAfterTin) cabin.putStraight = await PutStraight.load({ scene, gm9: furniture.gm9.group, audio, gfx });
    if (state.mood === "dark") await cabin.goDark();
    else if (!state.sentFor) await cabin.layToysAbout();
    const isShadowSeen = services.save.data.heard.includes(SHADOW_SEEN);
    if (!state.sentFor && (isShadowSeen || state.mood === "dark")) cabin.hangPaperDuck(isShadowSeen);
    return cabin;
  }

  private constructor({ services, state, events, furniture, string, toy, today, blanket, phoneBook, scene, outside, daylight, falls }: { services: Services; state: CabinState; events: CabinEvents; phoneBook: PhoneBook | null; furniture: Furniture; string: CardString; toy: IndexerToy<IndexerRun> | null; today: TodaysCorner | null; blanket: DayBlanket | null; scene: THREE.Scene; outside: THREE.Object3D; daylight: Daylight; falls: Record<RoomCard, RoomFall> }) {
    this.services = services;
    this.state = state;
    this.furniture = furniture;
    this.string = string;
    this.falls = falls;
    this.toy = toy;
    this.today = today;
    this.blanket = blanket;
    this.phoneBook = phoneBook;
    this.scene = scene;
    this.outside = outside;
    this.daylight = daylight;
    hallLamps.on = false;
    scene.background = new THREE.Color("#0b0806");
    scene.environment = services.environment;
    scene.environmentIntensity = 0.02;
    scene.add(this.bounce);
    this.hands = new Hands({ scene, camera: services.gfx.camera, input: services.input, audio: services.audio });
    this.names = new NamesForReaders(services.input);
    this.toyHands = new Hands({ scene, camera: services.gfx.camera, input: services.input, audio: services.audio });
    const set = <T extends THREE.Object3D>(object: T, x: number, y: number, z: number, turn = 0): T => {
      object.position.set(x, y, z);
      object.rotation.y = turn;
      scene.add(object);
      return object;
    };
    /** In front of the list, only the list answers: whoever presses on it means the paper, and not what hangs behind it. */
    const isReadingList = () => this.dark?.isReading === true;
    /** Everything that does something shows a warm edge under the pointer, here as on the railway. */
    const touch = (id: ThingId, object: THREE.Object3D, radius: number | (() => number), { isWhole = false, isFree = (): boolean => true } = {}) => {
      const grip: Grip = {
        id, verb: "press", clicks: "key", on: scene, object, isWhole,
        get radius() {
          return typeof radius === "number" ? radius : radius();
        },
        get enabled() {
          return !isReadingList() && isFree();
        },
        onPress: () => {
          this.swinging.set(object, { turn: this.swinging.get(object)?.turn ?? object.rotation.clone(), since: this.time });
          if (!this.fallen) this.onTouch?.(id);
        },
      };
      this.hands.add(grip);
      this.grips.set(id, grip);
    };

    /** Not while anything is being told, and not once it is on its way down. */
    const isTempting = (card: RoomCard) => this.isTold && !this.falling && !this.fallen && state.tempts.has(card);

    // ---- The room ----
    scene.add(furniture.shell.group);
    furniture.shell.backWall.add(furniture.mended.back);
    furniture.shell.group.add(furniture.mended.elsewhere);
    set(furniture.rug, 0.15, 0, 0.75);

    // ---- The desk ----
    set(furniture.desk, 0, 0, -0.98);
    const set1 = set(new THREE.Group(), 0.03, DESK, -0.98);
    furniture.television.scale.setScalar(TELEVISION);
    this.screen = new Screen(1024, 768, { ...TUBE, bulge: 0.02 });
    this.screen.mesh.position.set(-0.066 * TELEVISION, 0.19 * TELEVISION, 0.003);
    set1.add(furniture.television, this.screen.mesh);
    const knobs = new THREE.Group();
    for (const [i, y] of [0.246, 0.128].entries()) {
      const knob = new THREE.Mesh(new THREE.CylinderGeometry(0.044 * TELEVISION, 0.048 * TELEVISION, 0.03, 32).rotateX(Math.PI / 2), litMaterial([PAINT.yellow, PAINT.cream][i]!));
      const mark = new THREE.Mesh(new THREE.BoxGeometry(0.007 * TELEVISION, 0.035 * TELEVISION, 0.008), litMaterial("#33271d"));
      mark.position.set(0, 0.018 * TELEVISION, 0.016);
      knob.add(mark);
      knob.position.set(0.163 * TELEVISION, y * TELEVISION, 0.01);
      knob.rotation.z = i ? 0.7 : -0.5;
      knobs.add(knob);
    }
    set1.add(knobs);
    this.tube.position.set(-0.05, DESK + 0.3, -0.35);
    scene.add(this.tube);
    this.console = new Console(services, this.screen, { ...events, leave: () => this.stand() });
    this.onRideAgain = (ride) => events.ride(ride);
    const power = powerOfSet();
    power.scale.setScalar(TELEVISION);
    power.position.copy(this.screen.mesh.position).setZ(0);
    set1.add(power);
    touch("terminal", set1, 0.36);

    set(furniture.tin, -0.74, DESK, -1.04, 0.42);
    set(furniture.gm9.group, GM9_AT.x, GM9_AT.y, GM9_AT.z, 0.72);
    if (!state.sentFor) touch("tin", furniture.gm9.group, 0.18);
    const tinAt = furniture.tin.position.clone();
    this.biscuits = {
      id: "biscuits", verb: "pull", madeOf: "brass", on: scene, object: furniture.tin, springsBack: true,
      get radius() {
        return state.sentFor === "tin" ? 0.3 : 0.16;
      },
      get enabled() {
        return isTempting("tin");
      },
      path: (t) => new THREE.Vector3(tinAt.x + t * 0.14, tinAt.y, tinAt.z + t * 0.34),
      most: () => (this.warned.has("tin") ? 1 : TIN_STICKS_AT),
      onMove: (t) => this.moveTin(t),
      onDone: () => this.fall("tin"),
    };
    this.hands.add(this.biscuits);

    // In the dark somebody has turned it aside: it would hang before the list on the wall.
    set(furniture.lamp, 0.63, DESK, -1.24, state.mood === "dark" ? 0.3 : -0.35);
    this.deskLight.position.copy(LAMP.from);
    this.deskLight.target.position.copy(LAMP.to);
    this.deskLight.castShadow = true;
    this.deskLight.shadow.mapSize.setScalar(1024);
    this.deskLight.shadow.camera.near = 0.12;
    this.deskLight.shadow.normalBias = 0.01;
    scene.add(this.deskLight, this.deskLight.target);

    this.printer = new Printer(furniture.printerPaint, 0.3);
    set(this.printer.group, 0.58, DESK, -0.86, -0.28);
    if (toy) {
      toy.home.at.set(TOY_STANDS.x, DESK, TOY_STANDS.z);
      toy.home.turn.setFromEuler(new THREE.Euler(0, TOY_STANDS.turn, 0));
      toy.home.size = TOY_STANDS.size;
      scene.add(toy.group);
      toy.hold(services.gfx.camera, 0);
      const cabin = this;
      const grip: Grip = {
        id: "toy", verb: "press", clicks: "key", on: scene, object: toy.silhouette, radius: 0.3,
        get enabled() {
          return cabin.isAsked;
        },
        onPress: () => this.onTouch?.("toy"),
      };
      this.hands.add(grip);
      for (const part of toy.grips) this.toyHands.add(part);
    }
    // Two misses would make it as wide as the toy.
    this.toyHands.onCatchRadius = () => (this.toyHands.catchRadius = this.machine!.catchRadius);
    if (today) {
      set(today.group, DESK_END, DESK, TODAY_STANDS_AT);
      this.standTodaysMachine();
      this.pressForToday("today", today.box.group, 0.14);
    }
    if (blanket) {
      blanket.hangAt(BLANKET_HANGS_AT, FRONT);
      scene.add(blanket.group);
      blanket.onLeft = () => this.onBackInRoom?.();
      const isTold = () => this.isTold;
      this.hands.add({
        id: "days", verb: "press", clicks: "key", on: scene, object: blanket.face, radius: 0.6, isWhole: true,
        get enabled() {
          return isTold();
        },
        onPress: () => this.onTouch?.("days"),
      });
    }
    const { book } = furniture;
    set(book.group, -0.41, DESK, -0.665, 0.16);
    book.rest();
    book.has(state.pages, state.oddOnes, state.mood !== "dark" && !state.sentFor);
    book.onTurn = (id) => id && this.onPage?.(id);
    if (!state.sentFor) this.hands.add({ id: "book", verb: "press", clicks: "quiet", on: scene, object: book.group, radius: 0.15, get enabled() { return !isReadingList(); }, onPress: () => this.openBook() });
    set(book.rubber, -0.13, DESK, -0.6, 0.6);
    this.hands.add({ id: "rubber", verb: "carry", on: scene, object: book.rubber, radius: 0.05, get enabled() { return !isReadingList(); }, mass: 0.1, madeOf: "rubber", sockets: [], rubsOn: book.page, onDrop: () => {} });
    furniture.torch.rotation.order = "YXZ";
    // End on, so that it isn't in front of the tin.
    set(furniture.torch, -0.88, DESK, -0.6, 0.28);
    if (!state.sentFor) touch("lamp", furniture.torch, 0.15);
    set(furniture.duck, 0.27, DESK, -0.6, 0.5);

    // ---- The wall behind it ----
    set(furniture.clock, 0.06, 2.34, BACK + 0.02);
    touch("clock", furniture.clock, 0.17);
    set(furniture.sockets.group, 1.23, 1.3, BACK + 0.02);
    touch("plug", furniture.sockets.group, 0.17);
    set(furniture.sockets.jar, 2.14, 1.018, BACK + 0.16);
    this.stopWatching = services.backend.onAccess((access) => this.showAccess(access));

    set(furniture.window, WINDOW.x, WINDOW.y, BACK + 0.035);
    // There is a blanket over it.
    if (state.mood !== "dark") touch("window", furniture.window, 0.45);
    this.pane.position.set(-1.8, 1.6, -1.05);
    this.dust.room = ROOM;
    scene.add(this.pane, this.dust.points, this.splashes.group);

    set(furniture.shelfBrackets, 1.78, 1, BACK + 0.18);
    set(furniture.telephone.group, 1.82, 1.018, BACK + 0.2, -0.22);
    const lampOnPhone = new THREE.Mesh(new THREE.SphereGeometry(0.02, 14, 10), this.phoneLamp);
    lampOnPhone.position.set(0, 0.255, 0.012);
    furniture.telephone.group.add(lampOnPhone);
    if (phoneBook) {
      phoneBook.hangIn(scene, new THREE.Vector3(1.66, 1.58, BACK + 0.012));
      const isFree = () => !isReadingList() && !this.ringing;
      this.hands.add({
        id: "phone-book", verb: "press", clicks: "quiet", on: scene, object: phoneBook.group, radius: 0.13,
        get enabled() {
          return isFree();
        },
        onPress: () => this.openPhoneBook(phoneBook),
      });
    }
    touch("phone", furniture.telephone.group, () => (this.ringing ? PHONE_REACH.rings : PHONE_REACH.still));
    set(furniture.pig, PIG_STANDS.x, PIG_STANDS.y, PIG_STANDS.z, PIG_STANDS.turn);
    // Whoever is asked for the telephone or its wire, and presses beside that, doesn't mean the pig.
    if (!state.sentFor) touch("pig", furniture.pig, 0.1, { isFree: () => !this.ringing && this.asked !== "phone" && this.asked !== "wire-plug" });
    /** From the telephone through the floor, by way of wherever somebody has pulled it to. */
    const cable = (by: THREE.Vector3) => new THREE.TubeGeometry(new THREE.CatmullRomCurve3([[2.0, 1.04, -1.42], [2.14, 0.95, -1.47], [2.2, 0.7, -1.47], by.toArray(), [2.24, -0.05, -1.45]].map(([x, y, z]) => new THREE.Vector3(x, y, z))), 30, 0.009, 8);
    const wire = new THREE.Mesh(cable(new THREE.Vector3(2.22, 0.3, -1.47)), litMaterial(PAINT.navy));
    wire.castShadow = true;
    scene.add(wire);
    // In the dark it has to come out, and a press on it wouldn't do that.
    if (state.mood !== "dark") touch("wire", wire, 0.1);
    else {
      const isAsked = (id: string) => this.asked === id;
      const ball = new THREE.Mesh(new THREE.SphereGeometry(0.045, 24, 18), litMaterial(PAINT.red));
      scene.add(ball);
      this.hands.add({
        id: "wire-plug", verb: "pull", madeOf: "wood", on: scene, object: ball, radius: 0.07, springsBack: false,
        get enabled() {
          return isAsked("wire-plug");
        },
        path: (t) => new THREE.Vector3(2.2 - t * 0.4, 0.42 + t * 0.04, -1.44 + t * 0.55),
        onMove: () => {
          wire.geometry.dispose();
          wire.geometry = cable(ball.position);
        },
        onDone: () => {
          wire.visible = ball.visible = false;
          this.dark!.dropWire(ball.position);
          this.onTouch?.("wire");
        },
      });
    }

    // ---- What does something silly ----
    const { drawer, button, fridge, calendar } = furniture.surprises;
    drawer.group.position.set(SOCK_DRAWER_AT.x, SOCK_DRAWER_AT.y, drawer.group.position.z);
    furniture.desk.add(drawer.group);
    set(button.group, 2.34, 1.5, BACK + 0.005);
    set(fridge.group, FRIDGE_STANDS.x, FRIDGE_STANDS.y, FRIDGE_STANDS.z, FRIDGE_STANDS.turn);
    set(calendar.group, 1.3, 1.84, BACK + 0.005);
    const isInTheWay = () => isReadingList() || this.ringing;
    this.stirs = state.sentFor || state.mood === "dark" ? null : new RoomStirs(furniture.surprises, new Random(Math.random() * 2 ** 32));
    for (const [id, surprise, radius] of [["drawer", drawer, 0.14], ["button", button, 0.12], ["fridge", fridge, 0.24], ["calendar", calendar, 0.15]] as const) {
      if (!this.stirs) break;
      this.hands.add({
        id, verb: "press", clicks: "quiet", on: scene, object: surprise.handle, radius,
        get enabled() {
          return !isInTheWay() && surprise.isResting;
        },
        onPress: () => {
          surprise.press();
          this.stirs!.found(id);
        },
      });
    }

    // ---- The right wall: the door, the pegs, and what rode home ----
    const doorway = new THREE.Group();
    doorway.position.set(HALF, 0, 0.15);
    doorway.rotation.y = -Math.PI / 2;
    scene.add(doorway);
    doorway.add(furniture.doorFrame);
    const beyond = new THREE.Mesh(new THREE.PlaneGeometry(1.02, 2.1), new THREE.MeshBasicMaterial({ color: "#050302" }));
    beyond.position.set(0, 1.05, 0.008);
    doorway.add(beyond);
    this.doorHinge.position.set(-0.49, 0, 0.045);
    this.doorHinge.add(furniture.door.group);
    doorway.add(this.doorHinge);
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.045, 22, 16), this.doorLamp);
    lamp.position.set(0, 2.3, 0.07);
    this.doorLight.position.set(0, 2.2, 0.28);
    doorway.add(lamp, this.doorLight);
    furniture.bolt.position.set(0.44, 1.32, 0.115);
    doorway.add(furniture.bolt);
    touch("door", furniture.door.group, 0.62, { isWhole: true });

    const chart = growthChart(new Set(state.pages));
    set(chart, HALF - 0.008, 1.34, 0.86, -Math.PI / 2);

    set(furniture.coats, HALF, 1.72, -0.98, -Math.PI / 2);
    touch("coats", furniture.coats, 0.36);
    set(furniture.boots, HALF - 0.32, 0, -1.02, -1.4);
    set(furniture.shelf.group, HALF - 0.005, 0.98, 1.5, -Math.PI / 2);
    touch("shelf", furniture.shelf.group, 0.5);
    if (state.fresh && furniture.fresh) this.bringKeepsake(state.fresh, furniture.fresh);

    this.postcards = services.together.postcardShelf();
    set(this.postcards.group, HALF - 0.005, 1.93, 1.5, -Math.PI / 2);
    this.hands.add(this.postcards.grip(scene, (text) => this.printer.print("SHELF", text)));

    // ---- The left wall: the rig, the poster, the board ----
    set(furniture.rig.group, -2.18, 0, -0.28, 0.95);
    this.fire.position.set(-1.72, 0.45, 0.02);
    scene.add(this.fire);
    touch("stove", furniture.rig.group, 0.42);
    set(furniture.chest, -2.3, 0, 0.55, 1.5);
    const poster = new THREE.Mesh(new THREE.PlaneGeometry(0.62, 0.46), litMaterial("#fff"));
    poster.material.map = plateTexture(POSTER.lines, POSTER.width, POSTER.height, POSTER.look);
    poster.position.set(-HALF + 0.012, 1.36, 0.62);
    poster.rotation.set(0, Math.PI / 2, 0.03, "YXZ");
    scene.add(poster);
    touch("poster", poster, 0.3);
    set(furniture.board, -1.98, 0, 1.45, 1.95);
    const days = String(3 - (state.progress % 4));
    const chalk = chalkTexture(days);
    const writing = new THREE.Mesh(new THREE.PlaneGeometry(0.88, 0.74), new THREE.MeshStandardMaterial({ map: chalk, transparent: true, roughness: 1, emissiveMap: chalk, emissive: "#ffffff", emissiveIntensity: 0.12, polygonOffset: true, polygonOffsetFactor: -4 }));
    writing.position.set(0, 1.0, 0.16);
    writing.rotation.x = -0.21;
    furniture.board.add(writing);
    touch("board", furniture.board, 0.5);
    set(string.group, ...STRING_AT.toArray(), Math.PI / 2);
    for (const hanging of string.hanging) if (!hanging.isEmpty) this.hands.add({ id: `card-${hanging.id}`, verb: "press", clicks: "quiet", on: scene, object: hanging.object, radius: 0.16, enabled: true, onPress: () => void this.holdCard(hanging) });
    set(furniture.stool, 1.5, 0, 1.55, -2.4);
    set(furniture.pillow, -0.95, 0, 1.6, 0.7);

    // ---- The notes ----
    writing.updateWorldMatrix(true, false);
    const onBoard = writing.localToWorld(new THREE.Vector3(0.2, -0.22, 0.012));
    const pinned: [keyof typeof ROOM_NOTES, number, number, number, number][] = [
      ["window", -0.94, 2.06, BACK + 0.012, 0],
      ["stove", -HALF + 0.012, 1.5, -0.95, Math.PI / 2], ["board", onBoard.x, onBoard.y, onBoard.z, 0],
      ["tin", -0.94, 1.7, BACK + 0.012, 0], ["notebook", -0.61, 1.7, BACK + 0.012, 0],
    ];
    for (const [i, [id, x, y, z, turn]] of pinned.entries()) {
      const mesh = stickyNote(ROOM_NOTES[id]!);
      const scale = NOTE_WIDTH / NOTE_SIZE;
      mesh.scale.setScalar(scale);
      set(mesh, x, y, z, turn);
      // The board leans, and what sticks to it does too.
      if (id === "board") writing.getWorldQuaternion(mesh.quaternion);
      mesh.rotateZ(Math.sin(i * 5.7) * 0.09);
      const note: Note = { mesh, home: { position: mesh.position.clone(), turn: mesh.quaternion.clone(), scale }, lifted: 0 };
      this.notes.push(note);
      // Whoever presses there while the telephone rings means the telephone.
      if (!state.sentFor) this.hands.add({ id: `note-${id}`, verb: "press", clicks: "quiet", on: scene, object: mesh, radius: 0.12, get enabled() { return !isReadingList(); }, onPress: () => this.read(note) });
    }

    // ---- What one comes closer to ----
    const reads = (id: string, object: THREE.Object3D) => {
      object.updateWorldMatrix(true, true);
      this.worthReading.push({ id, box: new THREE.Box3().setFromObject(object) });
    };
    if (state.mood !== "dark") {
      for (const [i, { mesh }] of this.notes.entries()) reads(`note ${i}`, mesh);
      for (const [id, { spot }] of furniture.shelf.places) {
        reads(`evidence ${id}`, spot);
        // All of its place, and not only what stands there.
        this.worthReading.at(-1)!.box.max.y += Math.max(0, EVIDENCE_PLACE - this.worthReading.at(-1)!.box.getSize(new THREE.Vector3()).y);
      }
      for (const [id, object] of [["shelf", furniture.shelf.group], ["poster", poster], ["board", writing], ["sockets", furniture.sockets.group], ["chart", chart], ["postcard", this.postcards.group], ["calendar", calendar.group], ["clock", furniture.clock], ["pig", furniture.pig]] as const) reads(id, object);
    }

    // ---- The light ----
    set(furniture.hanging, 0.15, 1.96, 0.35);
    this.overhead.position.set(0.15, 1.93, 0.35);
    this.overhead.target.position.set(0.1, 0, -0.1);
    this.overhead.castShadow = true;
    this.overhead.shadow.mapSize.setScalar(services.gfx.shadowSize);
    this.overhead.shadow.camera.near = 0.3;
    this.overhead.shadow.normalBias = 0.015;
    this.overhead.shadow.radius = 3;
    scene.add(this.overhead, this.overhead.target);
    this.torch.castShadow = true;
    this.torch.shadow.mapSize.setScalar(1024);
    this.torch.shadow.camera.near = 0.2;
    this.torch.shadow.normalBias = 0.015;
    scene.add(this.torch, this.torch.target);
    if (state.mood === "dark") {
      this.deskLight.intensity = 0;
      this.fire.intensity = 0;
      this.bounce.intensity = 0.006;
    }
    hubBounce.on = true;

    const { audio, talk, gfx } = services;
    talk.pan = { radio: -0.5, telephone: 0.55, intercom: 0 };
    this.printer.onStrike = () => audio.strike();
    gfx.onQuality = (size) => {
      const { shadow } = this.overhead;
      shadow.mapSize.setScalar(size);
      shadow.map?.dispose();
      shadow.map = null;
    };
    gfx.grey = state.mood === "dark" ? DARK.grey : 0;
    gfx.exposure = state.mood === "morning" ? 1.15 : 0.9;
    audio.setRoom("cabin");
    audio.setWind(state.mood === "dark" ? 0.0125 : 0.0875);
    this.console.update(1);
    this.moveCamera(1);
  }

  /** The plug sits in the socket it is in, and the board says why. */
  private showAccess({ live, canBeLive, reason, marbles }: LiveAccess): void {
    const { sockets } = this.furniture;
    this.plugAt = live ? 1 : 0;
    sockets.bulb.color.setRGB(...((live ? [0.6, 3, 0.8] : canBeLive ? [1.6, 1, 0.25] : [0.03, 0.03, 0.02]) as [number, number, number]));
    sockets.jar.visible = canBeLive;
    for (const [i, marble] of sockets.marbles.entries()) marble.visible = i < marbles.left;
    const text = live ? "today's chain" : canBeLive ? "from the tape" : (reason ?? "") && "tape only, here";
    sockets.says.write([{ text, size: 27, font: FONTS.hand, weight: 400 }]);
  }
  // ---- What can go wrong in it ----

  private moveTin(t: number): void {
    const { tin } = this;
    if (t > TIN_TRIED_AT && !tin.isOut) {
      tin.isOut = true;
      this.tugged();
    } else if (t < 0.04 && tin.isOut) {
      tin.isOut = false;
      // Let go of, it has gone back, and now they have been told.
      this.warned.add("tin");
      tin.comesDown = tin.goes >= TIN_GOES;
    }
  }
  private tugged(): void {
    const { tin, services } = this;
    services.audio.creak(0.4 + tin.goes * 0.15);
    if (this.time - tin.triedAt < SAME_GO) return;
    tin.triedAt = this.time;
    if (tin.goes++ === 0) this.onWarned?.("tin");
  }
  /** Whichever way a finger goes with the tin, it has had a go at it. */
  private tug(): void {
    const { tin, hands, biscuits, warned } = this;
    const { finger, size } = this.services.input;
    if (tin.comesDown) {
      tin.comesDown = false;
      return hands.help({ do: "pull", grip: biscuits } as Task);
    }
    if (hands.held !== biscuits) return void (tin.from = null);
    tin.from ??= { ...finger };
    if (hands.pulled(biscuits) > TIN_TRIED_AT || Math.hypot((finger.x - tin.from.x) * size.width, (finger.y - tin.from.y) * size.height) / 2 < TIN_STRAYS_AT) return;
    hands.letGo();
    if (warned.has("tin")) return void (tin.comesDown = true);
    this.swinging.set(this.furniture.tin, { turn: this.furniture.tin.rotation.clone(), since: this.time });
    this.tugged();
    warned.add("tin");
  }
  /** Somebody was sent for one thing, and is only looking at it. */
  private waitForThem(dt: number): void {
    const { idle, hands, state } = this;
    if (!state.sentFor || !this.isTold || this.fallen || hands.touches !== idle.touches) return void Object.assign(idle, { for: 0, moves: 0, touches: hands.touches });
    const before = idle.for;
    idle.for += dt;
    if (idle.for > (idle.moves + 1) * IDLES.moves) {
      idle.moves++;
      const grip = hands.find(state.sentFor === "tin" ? "biscuits" : "rubber");
      if (grip && !this.services.gfx.reducedMotion) hands.wiggle(grip);
      this.services.audio.rattle(3, 0.4, "wood");
    }
    if (before < IDLES.said && idle.for >= IDLES.said) this.onIdle?.(state.sentFor);
  }
  /** A line in the notebook goes, and stays gone. After that it is only a matter of rubbing. */
  private rub(): void {
    const { rubbing, warned, state } = this;
    const { book } = this.furniture;
    const isOn = this.isRubbing;
    if (isOn && !rubbing.isOn) Object.assign(rubbing, { from: book.rubs, mayFinish: warned.has("rubber") });
    rubbing.isOn = isOn;
    if (!isOn) return;
    book.rub();
    if (!state.tempts.has("rubber") || !this.isTold || this.falling) return;
    const rubs = book.rubs - rubbing.from;
    if (rubbing.mayFinish && rubs >= RUBS.again) this.fall("rubber");
    else if (!warned.has("rubber") && rubs >= RUBS.once) {
      warned.add("rubber");
      book.keepOut();
      this.services.audio.denied();
      this.onWarned?.("rubber");
    }
  }
  private fall(card: RoomCard): void {
    if (this.falling || this.fallen) return;
    this.services.talk.hush();
    this.suggest(null);
    this.ringing = false;
    this.hands.letGo();
    this.fallen = card;
    // Whoever is in a hurry pulls it out while the hand is still there.
    this.putStraight?.dispose();
    this.falling = this.falls[card];
    this.falling.start();
    this.turn = this.watches.yaw;
    if (this.services.gfx.reducedMotion) this.look.yaw = this.turn;
    this.onFalling?.(card);
  }

  /** Takes a card off the string for a closer look. */
  private async holdCard({ id }: Hanging): Promise<void> {
    if (this.cardOpen || this.falling) return;
    const { services, state } = this;
    const way = this.isTold ? wayBackTo(id, state) : null;
    const { audio, together } = services;
    audio.key();
    this.cardOpen = new CardPage({ card: id, comes: "known", score: state.score.score, on: { way: "close", text: WAYS_BACK.close }, ...(way && { also: { way: "back", text: WAYS_BACK.back } }), over: "place", url: together.cardLink(id), home: () => this.string.placeOf(id, services.gfx.camera), audio });
    const chosen = await this.cardOpen.open();
    this.cardOpen = null;
    if (chosen !== "back" || !way) return;
    if (way.to === "room" && way.beside) this.lookAt(way.beside);
    else this.onGoBackTo?.(way);
  }
  /** One has only just been hung up: the head turns to it. */
  showOnString(card: CardId): void {
    this.string.swing(card);
    const at = this.string.hanging.find(({ id }) => id === card)!.object.getWorldPosition(new THREE.Vector3());
    this.nod = 0;
    this.turn = Math.atan2(-(at.x - EYE.x), -(at.z - EYE.z));
    this.isLookingUp = true;
  }
  /** Turns the head to something, without a word about it. */
  lookAt(card: RoomCard | CardId | null): void {
    const object = card === "tin" ? this.furniture.tin : card === "rubber" ? this.furniture.book.group : null;
    this.isLookingUp = false;
    this.nod = 0;
    if (object) this.turn = clamp(Math.atan2(-(object.position.x - EYE.x), -(object.position.z - EYE.z)), this.turnsRight, TURNS.left);
  }

  // ---- What the story asks of it ----

  openBook(): void {
    this.furniture.book.open();
    this.services.audio.scrape();
  }
  private openPhoneBook(book: PhoneBook): void {
    book.open();
    this.services.audio.scrape();
    this.services.input.onKey = (event) => book.key(event);
  }
  private closePhoneBook(): void {
    this.services.input.onKey = null;
    this.services.audio.clunk(0.3);
  }
  /** This is what to do next: its edge breathes, and the player's head turns to it, once. */
  suggest(id: ThingId | "biscuits" | "rubber" | "book" | "wire-plug" | null): void {
    this.asked = id;
    const grip = id && !this.fallen && !this.isPackedAway && this.hands.find(id);
    this.hands.breathing = grip ? [grip] : [];
    this.isLookingUp = false;
    if (!grip) return;
    // A note that is held up would lie over it, and take the press.
    this.reading = null;
    const at = this.hands.pointOf(grip);
    this.nod = 0;
    this.turn = clamp(Math.atan2(-(at.x - EYE.x), -(at.z - EYE.z)), this.turnsRight, TURNS.left);
    Object.assign(this.pointedWas, this.services.input.finger);
  }
  /** On which side it is of the middle of the picture. */
  sideOf(id: ThingId | "biscuits" | "rubber" | "book" | "wire-plug"): Side {
    const grip = this.hands.find(id);
    if (!grip) return "right";
    return this.services.gfx.camera.worldToLocal(this.hands.pointOf(grip)).x < 0 ? "left" : "right";
  }
  /** Makes a thing move by itself, for somebody who has been told twice. With less motion there is only the sound of it. */
  stir(id: ThingId | "wire-plug"): void {
    const { hands, services: { audio, gfx } } = this;
    audio.rattle(3, 0.4, "wood");
    if (gfx.reducedMotion) return;
    if (id === "paper") this.dark?.list.flutter();
    else {
      const grip = hands.find(id);
      if (grip) hands.stir(grip);
    }
  }
  get isRubbing(): boolean {
    return this.hands.held?.id === "rubber";
  }
  /** He looks there for as long as it is set, whatever is said meanwhile. */
  gm9LooksAt(id: ThingId | null): void {
    this.looksAt = id && (this.grips.get(id) ?? null);
  }
  private looksAt: Grip | null = null;
  rattleDoor(): void {
    this.doorRattle = 1;
  }
  private bringKeepsake(id: ChapterId, object: THREE.Object3D): void {
    const { spot, keep } = this.furniture.shelf.places.get(id)!;
    object.position.set(0.16, DESK, -0.52);
    this.scene.add(object);
    const socket: Socket = { id: `shelf-${id}`, on: spot, at: new THREE.Vector3(), accepts: ({ id: held }) => held === `keepsake-${id}` };
    this.sendOff({
      id: `keepsake-${id}`, verb: "carry", on: this.scene, object, radius: 0.09, enabled: true, mass: 0.2, madeOf: KEEPSAKE_OF[id as keyof typeof KEEPSAKE_OF], sockets: [socket],
      onDrop: (landed) => {
        if (!landed) return;
        keep();
        this.onKept?.(id);
      },
    });
  }
  /** Drops the wooden block that a right answer earns onto the wooden indexer, wherever that is. */
  async dropPiece(name: string): Promise<void> {
    const block = await pieceBlock(name);
    await this.toy?.wear(block);
    this.services.audio.clunk(1);
  }
  private sendOff(grip: Extract<Grip, { verb: "carry" }>): void {
    this.hands.add(grip);
    this.errands.push({ grip, left: HOP_AFTER });
  }
  private runErrands(dt: number): void {
    if (this.furniture.book.isOpen) return;
    for (const errand of this.errands) {
      const { grip } = errand;
      if (!grip.enabled || this.hands.held === grip) continue;
      if (grip.object.parent !== this.scene) {
        grip.enabled = false;
        continue;
      }
      errand.left -= dt;
      if (errand.left > 0 || this.hands.isHelping) continue;
      errand.left = HOP_AFTER;
      this.hands.help({ do: "carry", grip, to: grip.sockets[0]! });
    }
  }

  /** Lifts a note off the wall, or puts back the one that is being read. */
  private read(note: Note): void {
    this.reading = this.reading === note ? null : note;
    this.services.audio.key();
  }

  /** The share of the picture, from below, that the card with the words on it takes. */
  private get keptForWords(): number {
    const { save, input: { size } } = this.services;
    return save.data.cueCard ? (CUE_CARD_HIGH * cueCardLayout(size.width, size.height).letter) / size.height : 0;
  }
  /** Holds the wooden indexer up, to play with. */
  holdToy(): void {
    const { toy, services } = this;
    if (!toy || toy.isHeld || this.fallen) return;
    toy.isHeld = true;
    services.audio.scrape();
    services.input.onKey = (event) => toy.key(event);
  }
  /** The same with today's question in it. After midnight that is another one. */
  async holdToday(): Promise<void> {
    const { today, services } = this;
    if (!today || today.isRenewing || this.machine?.isHeld || this.fallen) return;
    today.box.open();
    const was = today.machine;
    if (await today.renew()) {
      for (const grip of was.grips) this.toyHands.remove(grip);
      this.standTodaysMachine();
    }
    today.machine.isHeld = true;
    today.readOut();
    services.audio.scrape();
    services.input.onKey = (event) => today.machine.key(event);
  }
  /** Not while the story is still being told: it isn't to stand in the way of that. */
  private pressForToday(id: string, object: THREE.Object3D, radius: number): void {
    const isTold = () => this.isTold;
    this.hands.add({
      id, verb: "press", clicks: "key", on: this.scene, object, radius,
      get enabled() {
        return isTold();
      },
      onPress: () => this.onTouch?.("today"),
    });
  }
  /** There is a box, and it hasn't been answered. */
  get isBoxWaiting(): boolean {
    return this.today !== null && !this.today.machine.isAnswered;
  }
  private standTodaysMachine(): void {
    const { machine } = this.today!;
    // With no question of the story's in it, the machine itself leads to today's as well.
    if (!this.toy) {
      const last = this.hands.find("todays-machine");
      if (last) this.hands.remove(last);
      this.pressForToday("todays-machine", machine.silhouette, 0.3);
    }
    machine.home.at.set(TOY_STANDS.x, DESK, TOY_STANDS.z);
    machine.home.turn.setFromEuler(new THREE.Euler(0, TOY_STANDS.turn, 0));
    machine.home.size = TOY_STANDS.size;
    this.scene.add(machine.group);
    machine.hold(this.services.gfx.camera, 0);
    for (const grip of machine.grips) this.toyHands.add(grip);
  }
  /** The wooden indexer, with whichever question is in it. There is only ever one of it to be seen. */
  private get machine(): WoodenIndexer | null {
    const todays = this.today?.machine ?? null;
    return todays && (todays.isHeld || todays.lifted > 0 || !this.toy) ? todays : this.toy;
  }
  putToyDown(): void {
    const { machine, today, services } = this;
    if (!machine?.isHeld) return;
    machine.isHeld = false;
    if (machine === today?.machine) {
      today.putDown();
      this.onTodayPutDown?.(today.machine.isAnswered);
    }
    services.audio.clunk(0.4);
    services.input.onKey = null;
    this.onBackInRoom?.();
  }
  /** Resolves once neither the toy, the television nor the blanket is in front of whoever plays. */
  whenBackInRoom(): Promise<void> {
    return this.seated || this.machine?.isHeld || this.blanket?.isOpen ? new Promise((done) => (this.onBackInRoom = done)) : Promise.resolve();
  }
  /** For whoever has got the answer without it: the toy says the same. */
  finishToy(run: IndexerRun): void {
    if (this.toy && !this.toy.isAnswered) this.toy.finish(run);
  }

  /** The first screen goes onto the television, and stays there until somebody uses it. */
  showDesktop(picture: HTMLCanvasElement): void {
    this.console.lend(picture);
  }
  /** Puts the eye so close before the glass that there is nothing else to see. */
  standAtGlass(): void {
    this.hands.lookAway();
    this.comingOut = new OutOfGlass(this.screen, TUBE);
  }
  /** From there back into the room. */
  async comeOut(seconds: number, follow: (corners: Corners, opacity: number) => void): Promise<void> {
    await this.comingOut!.go(seconds, follow);
    this.comingOut = null;
  }

  /** Turns round to the blanket. */
  openBlanket(): void {
    if (!this.fallen) this.blanket?.open();
  }
  private get turnsRight(): number {
    const { fov, aspect } = this.services.gfx.camera;
    if (this.blanket) {
      const end = this.blanket.lastDay;
      return turnsToBlanket(Math.atan2(-(end.x - EYE.x), -(end.z - EYE.z)), Math.atan(Math.tan(THREE.MathUtils.degToRad(fov / 2)) * aspect));
    }
    // An upright picture is so narrow that the shelf has to be in its middle to be in it whole.
    const { x, z } = this.furniture.shelf.group.position;
    return aspect < 1 ? Math.min(TURNS.right, Math.atan2(-(x - EYE.x), -(z - EYE.z))) : TURNS.right;
  }

  /** Sits down at the television. */
  sit(): void {
    if (this.seated) return;
    this.seated = true;
    this.services.input.onKey = (event) => this.console.key(event);
  }
  stand(): void {
    this.seated = false;
    this.services.input.onKey = null;
    this.onBackInRoom?.();
  }
  openDoor(): Promise<void> {
    this.doorGoal = 1.35;
    this.services.audio.door(1.2);
    return new Promise((done) => setTimeout(done, 900));
  }
  private async layToysAbout(): Promise<void> {
    const { services, scene, hands, furniture } = this;
    this.forgottenToys = await ForgottenToys.load({ services, scene, hands, chest: furniture.chest, isFree: () => !this.ringing && this.dark?.isReading !== true && !this.fallen });
  }
  private async goDark(): Promise<void> {
    const { scene, services, hands, daylight, furniture } = this;
    this.dark = await DarkRoom.load({ scene, hands, daylight, audio: services.audio, lamp: furniture.hanging, get isStill() { return services.gfx.reducedMotion; }, touch: (id) => this.onTouch?.(id), isAsked: (id) => this.asked === id });
    this.packedAway = await PackedAway.load({ scene, audio: services.audio, gfx: services.gfx, ceiling: furniture.ceiling, lamp: furniture.hanging, forest: daylight.forestAllRound(), duck: furniture.duck, shutHoles: () => daylight.setOpenings([]), walls: [furniture.shell.group, this.outside], carried: [furniture.gm9.group, furniture.television.parent!, furniture.desk], eyesAt: EYE.z });
  }
  /** Until the radio stands on its tin as it should. At once, if nobody has pulled that out just now. */
  async whenStraight(): Promise<void> {
    if (this.putStraight && !this.putStraight.isOver) await this.putStraight.whenOver();
  }
  /** Then there is nothing left to do in here. */
  get isPackedAway(): boolean {
    return this.packedAway?.isPlaying === true;
  }
  /** Whoever has given the words away is put somewhere very safe. */
  packAway(): Promise<void> {
    this.stand();
    this.suggest(null);
    // It doesn't go out, whatever else does.
    this.torchHeld = true;
    this.furniture.torch.visible = false;
    return this.packedAway!.start();
  }
  /** The blanket is down, and the room is what it always was. */
  letSunIn(): void {
    this.dark?.letSunIn();
    this.daylight.setOpenings(HOLES.map((hole) => ({ hall: 0, ...hole })), [OVER_THE_DESK]);
    this.daylight.setTime(HOUR.ordinary, 1.6);
    this.torchHeld = false;
    this.furniture.torch.visible = true;
  }
  takeTorch(): void {
    this.torchHeld = true;
    this.furniture.torch.visible = false;
    this.services.audio.clunk(0.6);
  }
  /** Something large and horned is on the wall, for as long as it takes to see what it is. It waits for nobody, and nobody waits for it. */
  castShadow(): void {
    const { yaw, pitch } = SHADOW;
    this.lookTowards(yaw);
    this.nod = pitch + NODS.rest;
    Object.assign(this.pointedWas, this.services.input.finger);
    this.paperDuck!.play(this.torchFrom(new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch, yaw, 0, "YXZ")), EYE));
    this.gm9LooksAt("paper-duck");
  }
  /** With the ceiling it goes wherever that goes. */
  private hangPaperDuck(isShown: boolean): void {
    const { scene, hands, furniture, services: { audio, gfx } } = this;
    const duck = (this.paperDuck = new PaperDuck(audio, () => gfx.reducedMotion, EYE));
    duck.group.visible = isShown;
    furniture.ceiling.add(duck.group);
    const isFree = () => duck.group.visible && !duck.isBusy && this.dark?.isReading !== true;
    const grip: Grip = {
      id: "paper-duck", verb: "press", clicks: "quiet", on: scene, object: duck.card, radius: 0.07,
      get enabled() {
        return isFree();
      },
      onPress: () => duck.squeak(),
    };
    hands.add(grip);
    this.grips.set("paper-duck", grip);
  }

  private point(): void {
    const { input: { finger }, gfx } = this.services;
    this.ray.setFromCamera(new THREE.Vector2(finger.x, finger.y), gfx.camera);
  }

  update(dt: number): void {
    const { input, audio, gfx, talk } = this.services;
    const { furniture } = this;
    if (this.forgottenToys?.isShowing) return this.forgottenToys.update(dt);
    this.time += dt;
    this.stirs?.settle();
    // A press is for what was drawn there, and the head turns after a new finger.
    const isPress = input.justPressed("press");
    if (isPress) this.point();
    // The first press only sits back again.
    const sitsBack = this.closer.isPinned && (isPress || input.justPressed("pause") || input.justPressed("skip"));
    if (sitsBack) this.closer.unpin();
    const pressedOn = sitsBack ? null : this.hands.choose();
    if (isPress) this.tapOn = !sitsBack && (!pressedOn || READS_WITH.has(pressedOn.id)) ? { id: smallestAt(this.framesToRead, input.finger)?.id, at: this.time, ...input.finger } : null;
    this.toyHands.choose();
    this.moveCamera(dt);
    audio.listensFrom(gfx.camera);
    if (!isPress) this.point();
    const canvas = gfx.renderer.domElement;
    let pointer = "default";
    let lightIsOn: Grip | null = null;
    if (this.falling) {
      // Only so that no edge stays lit where a thing was.
      this.hands.update(0);
      if (this.falling.update(dt)) {
        this.falling = null;
        this.onCollapse?.(this.fallen!);
      }
    } else if (this.fallen || this.comingOut || this.cardOpen) pointer = "default";
    else if (this.forgottenToys?.isBusy) this.forgottenToys.update(dt);
    else if (this.machine?.isHeld) {
      const { machine: toy, toyHands } = this;
      const { touches } = toyHands;
      toyHands.catchRadius = toy.catchRadius;
      toyHands.breathing = toy.breathing;
      toyHands.update(dt);
      lightIsOn = toyHands.hovered;
      if (lightIsOn) pointer = "pointer";
      const isLoose = input.justPressed("press") && toyHands.touches === touches && !toyHands.claimed;
      if ((isLoose && !toy.pressed(input.finger, gfx.camera)) || (input.justPressed("pause") && !toy.back())) this.putToyDown();
    } else if (this.blanket?.isOpen) {
      if (this.blanket.point()) pointer = "pointer";
    } else if (this.seated) {
      const hit = this.ray.intersectObject(this.screen.mesh)[0];
      if (this.console.point(hit?.uv ?? null)) pointer = "pointer";
      if (this.lean > 0.75 && input.justPressed("press")) {
        if (hit) this.console.press();
        else this.console.back();
      }
      if (input.justPressed("pause")) this.console.back();
    } else if (this.reading) {
      if (this.reading.lifted > 0.5 && (input.justPressed("press") || input.justPressed("pause") || input.justPressed("skip"))) this.reading = null;
      pointer = "pointer";
    } else if (this.phoneBook?.isOpen) {
      const { phoneBook } = this;
      if (phoneBook.point(this.ray)) pointer = "pointer";
      if (input.justPressed("pause") || (phoneBook.lifted === 1 && input.justPressed("press") && !phoneBook.press(this.ray))) phoneBook.back();
      if (!phoneBook.isOpen) this.closePhoneBook();
    } else if (furniture.book.isOpen) {
      pointer = "pointer";
      const isWayOut = input.justPressed("pause") || input.justPressed("skip");
      if (isWayOut) furniture.book.close();
      else if (furniture.book.lifted === 1 && input.justPressed("press")) {
        const ride = furniture.book.ticketUnder(this.ray);
        if (ride) {
          furniture.book.close();
          audio.clunk(0.6);
          return void this.openDoor().then(() => this.onRideAgain(ride));
        }
        audio.scrape();
        furniture.book.turn(input.finger.x < -0.1 ? -1 : 1, isTall(gfx.camera));
      }
    } else if (sitsBack) pointer = "default";
    else if (this.lean < 0.4) {
      this.hands.update(dt);
      const { tapOn } = this;
      if (tapOn?.id && input.justReleased("press") && this.time - tapOn.at < TAP.seconds && Math.hypot(input.finger.x - tapOn.x, input.finger.y - tapOn.y) < TAP.moves) this.closer.pinTo(tapOn.id);
      this.tug();
      this.waitForThem(dt);
      lightIsOn = this.hands.hovered;
      if (lightIsOn) pointer = "pointer";
      if (input.justPressed("skip")) talk.skip();
      if (input.justPressed("pause") && this.lean < 0.2) {
        this.console.open("settings");
        this.sit();
      }
    }
    this.names.update(lightIsOn);
    canvas.style.cursor = this.torchHeld && !this.seated ? "none" : pointer;
    this.console.update(dt);
    const { machine } = this;
    for (const one of [this.toy, this.today?.machine]) {
      if (!one) continue;
      one.group.visible = one === machine;
      one.hold(gfx.camera, dt, this.keptForWords);
      one.update(dt);
    }
    this.today?.box.update(dt);
    this.blanket?.update(dt);
    this.printer.update(dt);
    this.moveNotes(dt);
    this.postcards.update(dt);
    for (const surprise of Object.values(furniture.surprises)) surprise.update(dt);
    this.hintAt(dt);
    this.runErrands(dt);
    this.rub();
    this.string.update(dt, gfx.reducedMotion);
    furniture.book.update(dt, gfx.camera);
    this.phoneBook?.update(dt, gfx.camera);
    for (const [object, { turn, since }] of this.swinging) {
      const age = this.time - since;
      const swing = age > 1.2 ? 0 : Math.sin(age * 17) * 0.05 * (1 - age / 1.2) ** 2;
      object.rotation.z = turn.z + swing;
      if (age > 1.2) this.swinging.delete(object);
    }

    // Embers. Slow, and never by much.
    const ember = 0.86 + 0.09 * Math.sin(this.time * 2.3) + 0.05 * Math.sin(this.time * 5.1 + 1);
    const { dark } = this;
    const lit = dark ? Math.max(dark.stove, dark.dawn) : 1;
    this.fire.intensity = 0.8 * ember * (dark ? Math.max(dark.stove * DARK.stove.share, dark.dawn) : 1);
    furniture.embers.color.setRGB(2.6 * ember * lit, 0.95 * ember * lit, 0.22 * ember * lit);
    for (const [i, fan] of furniture.rig.fans.entries()) fan.rotation.z -= dt * (3.1 + i * 0.6) * lit;
    if (this.unlocked) this.doorLamp.color.setRGB(0.4, 2.6, 0.7);
    else this.doorLamp.color.setRGB(2, 0.16, 0.08);
    this.doorLight.color.set(this.unlocked ? "#58ff8c" : "#ff4020");
    if (dark) this.dim(dark);
    this.packedAway?.update(dt);
    this.doorRattle = Math.max(0, this.doorRattle - dt / 0.5);
    this.doorHinge.rotation.y = approach(this.doorHinge.rotation.y, -this.doorGoal, 2.4, dt);
    furniture.door.group.rotation.y = -0.012 * Math.abs(Math.sin(this.doorRattle * 14)) * this.doorRattle;
    furniture.bolt.position.x = approach(furniture.bolt.position.x, this.unlocked ? 0.66 : 0.44, 6, dt);
    this.ringIn -= dt;
    if (this.ringing && this.ringIn <= 0) {
      this.ringIn = 3;
      audio.from(furniture.telephone.group.position, () => audio.ring());
    }
    // It jumps on its hook for as long as it rings, so nobody has to find it by ear.
    const isLoud = this.ringing && this.ringIn > 1.7;
    this.phoneLamp.color.setRGB(isLoud ? 3.5 : 0.1, isLoud ? 0.37 : 0.02, 0.02);
    const { receiver } = furniture.telephone;
    this.receiverOff = approach(this.receiverOff, this.isAnswered ? 1 : 0, 6, dt);
    const off = this.receiverOff;
    receiver.position.set(-0.32 * off, 0.287 + (0.03 - 0.287) * off + Math.sin(off * Math.PI) * 0.12 + (isLoud ? Math.abs(Math.sin(this.time * 26)) * 0.014 : 0), -0.055 + 0.06 * off);
    receiver.rotation.set(0, off * 1.1, isLoud ? Math.sin(this.time * 26) * 0.05 : 0);
    const { plug } = furniture.sockets;
    plug.position.set(approach(plug.position.x, -0.08 + this.plugAt * 0.16, 7, dt), 0.035, 0);
    plug.position.z = Math.abs(plug.position.x + 0.08 - this.plugAt * 0.16) > 0.012 ? 0.06 : 0;
    if (!this.fallen && !gfx.reducedMotion) {
      const hopping = Math.min(1, (this.time - this.tin.triedAt) / HOP.seconds);
      // Twice, and the second time not so high.
      furniture.gm9.group.position.y = GM9_AT.y + Math.abs(Math.sin(hopping * Math.PI * 2)) * HOP.high * (1 - hopping);
    }
    if (!this.fallen) this.putStraight?.update(dt);
    this.moveStoryteller(dt);
    this.daylight.update(dt, 0, gfx.camera);
    this.splashes.update(dt, this.daylight, gfx.camera.position);
    this.dust.update(dt, gfx.camera.position, null, gfx.drawnHeight);
    this.dark?.update(dt, gfx.camera, this.ray.ray);
    if (this.paperDuck) {
      const { isBusy } = this.paperDuck;
      this.paperDuck.update(dt);
      if (isBusy && !this.paperDuck.isBusy) this.gm9LooksAt(null);
    }
    this.shineTorch(dt);
    this.lightToy();
    this.lightBlanket();
    hubBounce.follow({ overhead: this.overhead, desk: machine || this.blanket ? this.lampAtRest : this.deskLight, stove: this.fire, window: this.pane, tube: this.tube });
    gfx.looksAt = this.seen;
    if (this.fallen) this.falls[this.fallen].keepGone?.();
    this.packedAway?.keepPacked();
  }
  /** Something small moves by itself, at the edge of the picture. */
  private hintAt(dt: number): void {
    const { stirs, hands, putStraight, closer, services: { gfx, input, talk } } = this;
    if (!stirs || gfx.reducedMotion) return;
    const { camera } = gfx;
    const placeOf = (surprise: Surprise) => new THREE.Box3().setFromObject(surprise.handle);
    /** From -1 to 1 across the picture and up it. */
    const inPicture = ({ min, max }: THREE.Box3) => {
      const corners = [min.x, max.x].flatMap((x) => [min.y, max.y].flatMap((y) => [min.z, max.z].map((z) => new THREE.Vector3(x, y, z).applyMatrix4(camera.matrixWorldInverse))));
      return corners.some(({ z }) => z > -camera.near) ? null : new THREE.Box3().setFromPoints(corners.map((corner) => corner.applyMatrix4(camera.projectionMatrix)));
    };
    stirs.update(dt, {
      isFree: !this.isTakenUp && !this.fallen && !this.comingOut && !this.ringing && !this.isAnswered && !hands.held && !closer.isClose && (putStraight?.isOver ?? true) && !this.isLookingUp && this.doorGoal === 0,
      says: talk.busy ? "story" : null, isStoryNext: !this.isTold && this.asked === null, touches: hands.touches,
      isAside: (surprise) => {
        const box = inPicture(placeOf(surprise));
        if (!box) return false;
        const isShown = (["x", "y"] as const).every((axis) => Math.min(1, box.max[axis]) - Math.max(-1, box.min[axis]) >= ASIDE.shown * (box.max[axis] - box.min[axis]));
        const { x, y } = box.getCenter(new THREE.Vector3());
        // An upright picture is so narrow that all of it is in the corner of an eye.
        return isShown && (isTall(camera) || Math.max(Math.abs(x), Math.abs(y)) >= ASIDE.from);
      },
      isLookedAt: (surprise) => (!input.byTouch || input.held.has("press")) && this.ray.ray.direction.angleTo(placeOf(surprise).getCenter(new THREE.Vector3()).sub(this.ray.ray.origin)) < ASIDE.lookedAt,
    });
  }
  private moveStoryteller(dt: number): void {
    const { hands, furniture: { gm9 }, services: { talk, gfx, input } } = this;
    const { x, size } = GM9_IN[gfx.camera.aspect < 1 ? "narrow" : "wide"];
    gm9.group.scale.setScalar(size);
    if (!this.fallen) gm9.group.position.x = x;
    const grip = this.looksAt ?? hands.held;
    // He looks at whatever somebody has in their hand.
    const at = grip && hands.pointOf(grip).sub(GM9_AT as THREE.Vector3);
    gm9.update(dt, this.storyteller.update(dt, {
      line: talk.line, isBusy: talk.busy, isRemark: false,
      // A thing that is new in every picture is one that he doesn't take his eyes off.
      sees: at && { thing: this.looksAt ? this.time : grip, at: { side: clamp(at.x, -1, 1), up: clamp(at.y, -1, 1) } },
      isRocked: !this.fallen && this.time - this.tin.triedAt < HOP.seconds,
      isFrightening: this.fallen !== null, isApplauding: false, untouchedFor: hands.untouchedFor, looksTo: input.finger, isPaused: false,
      isQuiet: false, isCloser: (this.dark?.dawn ?? 1) < 0.5, isGoodbye: false,
    }));
  }
  /** What the eye is on instead of what the pointer is on: what is held up comes first, then the set. */
  private get seen(): Look | null {
    const { furniture, machine, dark, services: { gfx } } = this;
    const held = (distance: number): Look => ({ as: "held", distance });
    if (this.falling) return this.falling.look;
    if (this.packedAway && this.isPackedAway) return this.packedAway.look;
    if (furniture.book.isOpen) return held(BOOK_DISTANCE);
    if (this.phoneBook?.isOpen) return held(PHONE_BOOK_DISTANCE);
    if (this.reading) return held(NOTE_HOLD.distance);
    if (this.cardOpen) return held(BOOK_DISTANCE);
    if (machine?.isHeld) return held(machine.distance);
    if (this.blanket?.isOpen) return held(this.blanket.distance);
    // Whoever has just come out of the glass still has their eyes on it.
    if (this.seated || this.comingOut) return held(this.screen.mesh.getWorldPosition(new THREE.Vector3()).distanceTo(gfx.camera.position));
    if (dark?.isReading) return held(LIST_IN_VIEW.away);
    return null;
  }

  /** One lamp goes out, one stove goes on, and then somebody lets the sun in. */
  private dim({ bulb, dawn }: DarkRoom): void {
    const { gfx } = this.services;
    const between = (dark: number, light: number) => dark + (light - dark) * dawn;
    gfx.exposure = between((gfx.quality === "low" ? DARK.exposure : DARK.exposureTraced) + 0.2 * bulb, 0.9);
    this.fire.distance = between(DARK.stove.reach, DARK.fireReach);
    if (dawn > 0) gfx.grey = between(DARK.grey, 0);
    this.overhead.intensity = 0.35 * Math.max(bulb, dawn);
    this.deskLight.intensity = 0.6 * dawn;
    this.bounce.intensity = between(0.006, 0.012);
    this.scene.environmentIntensity = between(0.002 + 0.012 * bulb, 0.02);
    this.pane.intensity = between(0.02, 0.12);
    this.tube.intensity = between(0.1, 0.3);
    this.doorLight.intensity = 0.5 * between(DARK.lamps, 1);
    this.doorLamp.color.multiplyScalar(between(DARK.lamps, 1));
    (this.furniture.hanging.getObjectByName("bulb") as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>).material.color.setRGB(5, 3.6, 2.1).multiplyScalar(Math.max(bulb, dawn) * 0.98 + 0.02);
  }

  /** Whoever holds it up holds it in the sun. That is the lamp's light, borrowed: one more would be paid for by everything. */
  private lightToy(): void {
    const { machine: toy, deskLight, services: { gfx: { camera } } } = this;
    if (!toy) return;
    const t = toy.lifted * toy.lifted * (3 - 2 * toy.lifted);
    const rest = LAMP.intensity * (this.dark?.dawn ?? 1);
    this.lampAtRest.intensity = rest;
    const from = SUN_ON_TOY.from.clone().applyQuaternion(camera.quaternion).add(camera.position);
    const to = SUN_ON_TOY.to.clone().applyQuaternion(camera.quaternion).add(camera.position);
    deskLight.position.lerpVectors(LAMP.from, from, t);
    deskLight.target.position.lerpVectors(LAMP.to, to, t);
    deskLight.color.set(LAMP.color).lerp(SUN_ON_TOY.color, t);
    deskLight.intensity = rest + (SUN_ON_TOY.intensity - rest) * t;
  }
  /** Whoever stands before it has the lamp with them, too. */
  private lightBlanket(): void {
    const { blanket, deskLight } = this;
    if (!blanket || this.machine?.lifted) return;
    const t = blanket.turnedTo;
    const [from, to] = [LIGHT_ON_BLANKET.from.clone(), new THREE.Vector3()].map((at) => blanket.group.localToWorld(at)) as [THREE.Vector3, THREE.Vector3];
    deskLight.position.lerpVectors(LAMP.from, from, t);
    deskLight.target.position.lerpVectors(LAMP.to, to, t);
    deskLight.color.set(LAMP.color).lerp(LIGHT_ON_BLANKET.color, t);
    deskLight.intensity = lerp(LAMP.intensity, LIGHT_ON_BLANKET.intensity, t);
  }
  private moveNotes(dt: number): void {
    const { camera } = this.services.gfx;
    for (const note of this.notes) {
      const goal = note === this.reading ? 1 : 0;
      if (note.lifted === goal) if (goal === 0) continue;
      note.lifted = clamp(note.lifted + (goal ? dt : -dt) / NOTE_HOLD.seconds, 0, 1);
      const t = note.lifted * note.lifted * (3 - 2 * note.lifted);
      // As big as the view allows, on a wide screen and on a tall one.
      const half = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * NOTE_HOLD.distance;
      const width = Math.min(half * 1.35, half * camera.aspect * 1.7);
      const held = new THREE.Vector3(0, width / 2, -NOTE_HOLD.distance).applyQuaternion(camera.quaternion).add(camera.position);
      note.mesh.position.lerpVectors(note.home.position, held, t);
      note.mesh.quaternion.slerpQuaternions(note.home.turn, camera.quaternion, t);
      // The lamp is right above whoever is reading.
      (note.mesh.material as THREE.MeshStandardMaterial).color.setScalar(1 - 0.72 * t);
      note.mesh.scale.setScalar(note.home.scale + (width / NOTE_SIZE - note.home.scale) * t);
    }
  }

  private shineTorch(dt: number): void {
    // Close to the paper, it would only be white.
    this.torch.intensity = approach(this.torch.intensity, this.torchHeld ? 46 - 45 * this.reach : 0, 4, dt);
    const { camera } = this.services.gfx;
    const isShadowSeen = this.paperDuck?.isBeforeLamp === true && Math.abs(this.look.yaw - SHADOW.yaw) < SHADOW.lets;
    this.led = approach(this.led, isShadowSeen ? 1 : 0, 9, dt);
    this.torch.angle = Math.max(0.24 + 0.08 * this.reach, lerp(0.24, SHADOW.wide, this.led));
    if (!this.torchHeld) return;
    this.torch.position.copy(this.torchFrom(camera.quaternion, camera.position));
    // The torch is beside the eye, so what it lights is only where somebody points if it aims at that very spot.
    const { ray } = this.ray;
    const target = ray.at(this.services.gfx.metresAlong(ray) ?? 3, this.torch.target.position);
    if (this.led < 0.001) return;
    const [aims, thing] = [target.clone(), SHADOW.at].map((at) => at.clone().sub(this.torch.position).normalize()) as [THREE.Vector3, THREE.Vector3];
    const away = aims.angleTo(thing);
    const strays = lerp(away, Math.min(away, SHADOW.strays), this.led);
    const turned = new THREE.Quaternion().slerp(new THREE.Quaternion().setFromUnitVectors(thing, aims), strays / Math.max(1e-6, away));
    target.copy(thing).applyQuaternion(turned).multiplyScalar(3).add(this.torch.position);
  }
  /** How far the light in the hand is led to what it throws a shadow of, 0 to 1. */
  private led = 0;
  private torchFrom(turned: THREE.Quaternion, eye: THREE.Vector3): THREE.Vector3 {
    return new THREE.Vector3(0.22, -0.2, 0).applyQuaternion(turned).add(eye);
  }

  private get watches() {
    return WATCHES[this.fallen ?? "tin"][isTall(this.services.gfx.camera) ? "tall" : "wide"];
  }
  /** 1 in front of the list that hangs in the dark. */
  private reach = 0;
  private widened = 0;
  private nearing = 0;
  private readonly closer = new Closer();
  /** What a press came down on. One that is held turns the head, and only a tap comes closer. */
  private tapOn: { id: unknown; at: number; x: number; y: number } | null = null;
  /** What hangs in the room to be read, and doesn't come to the hand by itself. */
  private readonly worthReading: { id: string; box: THREE.Box3 }[] = [];
  /** Something is held up, or happens, that has the picture to itself. */
  private get isTakenUp(): boolean {
    return Boolean(this.seated || this.reading || this.cardOpen || this.machine?.isHeld || this.blanket?.isOpen || this.falling || this.furniture.book.isOpen || this.phoneBook?.isOpen || this.forgottenToys?.isBusy);
  }
  /** Those in the picture. A note comes closer as well, before anybody lifts it off the wall. */
  private get framesToRead(): Frame[] {
    const { camera } = this.services.gfx;
    return this.worthReading.flatMap(({ id, box }) => frameOf(id, box, camera) ?? []);
  }
  /** What a finger that has nothing in it is doing, and the picture that it drags. */
  private readonly touch = new Finger();
  private readonly dragged = new DraggedView();
  /** Radians that a finger has left the head tilted, up is more than nothing. */
  private nod = 0;
  private dragAbout(dt: number): void {
    const { input, gfx: { camera } } = this.services;
    const { touch, dragged, look } = this;
    const isFree = !this.isTakenUp && !this.fallen && !this.comingOut && !this.dark?.isReading && !this.closer.isPinned;
    const { does } = touch;
    touch.update(dt, input.finger, isFree && input.byTouch && input.held.has("press") && !this.hands.held && !this.hands.claimed, input.size);
    if (!isFree) {
      dragged.stop();
      this.nod = 0;
      return;
    }
    const slides = touch.does === "slides";
    // From where the picture is now, whatever the head was on its way to.
    if (slides && does !== "slides") {
      this.isLookingUp = false;
      this.turn = look.yaw;
      this.nod = look.pitch + NODS.rest;
    }
    const up = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    const goes = dragged.update(dt, slides ? input.finger : null, { x: Math.atan(up * camera.aspect), y: Math.atan(up) });
    this.turn += goes.left;
    this.nod = clamp(this.nod + goes.up, -NODS.most, NODS.most);
  }
  /** What a finger stays on. It is still that once the view has brought it in from the edge. */
  private heldOn: unknown = null;
  private comeCloser(dt: number): void {
    const { input, gfx } = this.services;
    const frames = this.framesToRead;
    this.heldOn = this.touch.does === "stays" ? (this.heldOn ?? smallestAt(frames, input.finger)?.id ?? null) : null;
    this.closer.update(dt, {
      pointer: input.finger, aspect: gfx.camera.aspect, under: smallestAt(frames, input.finger), find: (id) => frames.find((frame) => frame.id === id) ?? null, isCut: gfx.reducedMotion,
      isFree: !this.isTakenUp && !this.paperDuck?.isBeforeLamp && !this.fallen && !this.comingOut && !this.dark?.isReading && !this.hands.held && !input.byTouch && !input.held.has("press"),
      isHeld: this.touch.does === "stays", words: frames.find(({ id }) => id === this.heldOn) ?? null,
    });
  }
  private moveCamera(dt: number): void {
    const { input, gfx } = this.services;
    const { camera } = gfx;
    // Looking towards an edge turns the head that way.
    const { pointedWas } = this;
    this.comeCloser(dt);
    if (Math.hypot(input.finger.x - pointedWas.x, input.finger.y - pointedWas.y) > STIRRED) pointedWas.x = pointedWas.y = Infinity;
    // Not while it is only still lying where it last pressed on something.
    const push = pointedWas.x === Infinity ? Math.sign(input.finger.x) * Math.max(0, Math.abs(input.finger.x) - 0.5) * 2 : 0;
    // One finger is there for looking about as well: it drags the picture round, until there is something in it.
    const isPointing = !input.byTouch || this.hands.held !== null;
    this.dragAbout(dt);
    const isShadowSeen = this.paperDuck?.isBeforeLamp === true;
    const turning = !isPointing || this.isTakenUp || isShadowSeen || this.closer.isPinned || ((this.hands.hovered || this.closer.isClose) && !this.hands.held && Math.abs(input.finger.x) < AT_THE_EDGE) ? 0 : push;
    this.turn = clamp(this.turn - turning * dt * 1.4, this.turnsRight, TURNS.left);
    // What is held up goes along with the head. A small thing is easier to hit when it keeps still, and the lamp over the table would be in the way.
    const sway = this.machine?.isHeld || isShadowSeen ? 0.1 : 1;
    // A finger comes down out of nowhere, and what it is on mustn't jump from under it.
    const rate = this.dragged.isMoving ? NODS.follows : input.byTouch ? 6 : 9;
    const [across, up] = isPointing ? [turnsFor(input.finger.x) * 0.16 * sway, turnsFor(input.finger.y) * 0.34 * sway] : [0, 0];
    this.look.yaw = approach(this.look.yaw, this.turn - across, rate, dt);
    this.look.pitch = approach(this.look.pitch, this.nod + up - (this.isLookingUp ? -0.1 : this.machine?.isHeld ? 0.2 : NODS.rest), this.isLookingUp ? 3 : rate, dt);
    this.lean = approach(this.lean, this.seated ? 1 : 0, 4.5, dt);
    if (this.seated && this.lean > 0.995) this.lean = 1;
    const wide = clamp(62 + (1.5 - camera.aspect) * 14, 62, 78);
    if (this.fallen) this.widened = this.services.gfx.reducedMotion ? 1 : approach(this.widened, 1, 5, dt);
    // Nearer, too: they are small.
    this.nearing = approach(this.nearing, this.isLookingUp ? 1 : 0, 3, dt);
    camera.fov = wide - 20 * this.nearing + (40 - wide) * this.lean + Math.max(0, this.watches.fov - wide) * this.widened;
    camera.updateProjectionMatrix();
    const breath = gfx.reducedMotion ? 0 : Math.sin(this.time * 1.4) * 0.004;
    const position = EYE.clone();
    position.y += breath;
    const quaternion = new THREE.Quaternion().setFromEuler(new THREE.Euler(this.look.pitch, this.look.yaw, 0, "YXZ"));
    if (this.lean > 0.001) {
      // What is said is held up under the glass, and nothing on it is ever covered.
      const before = standBefore(this.screen.mesh, TUBE, camera, camera.fov, cueCardLayout(input.size.width, input.size.height).takes);
      const ease = this.lean * this.lean * (3 - 2 * this.lean);
      position.lerp(before.position, ease);
      quaternion.slerp(before.quaternion, ease);
    }
    this.reach = approach(this.reach, this.dark?.isReading ? 1 : 0, 3, dt);
    if (this.reach > 0.001) {
      const { at, away, height } = LIST_IN_VIEW;
      // What is said is held up below the paper, and never over it.
      const { takes } = cueCardLayout(input.size.width, input.size.height);
      const tall = wallInView(camera.aspect, takes);
      const ease = this.reach * this.reach * (3 - 2 * this.reach);
      camera.fov += (THREE.MathUtils.radToDeg(2 * Math.atan(tall / 2 / away)) - camera.fov) * ease;
      camera.updateProjectionMatrix();
      position.lerp(new THREE.Vector3(at.x, Math.min(at.y, at.y - height / 2 + tall * (0.5 - takes)), at.z + away), ease);
      quaternion.slerp(new THREE.Quaternion(), ease);
    }
    if (this.comingOut) return this.comingOut.move(camera, { position, quaternion, fov: camera.fov });
    this.blanket?.leadEyes(camera, position, quaternion);
    this.packedAway?.leadEyes(camera, position, quaternion, dt);
    camera.position.copy(position);
    camera.quaternion.copy(quaternion);
    this.closer.apply(camera);
    camera.updateMatrixWorld();
  }

  /** Turns the player's head, for something they shouldn't miss. */
  lookTowards(yaw: number): void {
    this.turn = yaw;
  }

  /** Right after each picture. */
  afterPicture(dt: number): void {
    this.forgottenToys?.afterPicture(dt);
  }
  dispose(): void {
    const { gfx, input } = this.services;
    gfx.onQuality = null;
    input.onKey = null;
    gfx.renderer.domElement.style.cursor = "";
    this.stopWatching();
    this.postcards.dispose();
    this.dark?.dispose();
    this.paperDuck?.dispose();
    this.packedAway?.dispose();
    this.putStraight?.dispose();
    this.daylight.dispose();
    this.splashes.dispose();
    this.dust.dispose();
    for (const fall of Object.values(this.falls)) fall.dispose?.();
    this.cardOpen?.remove();
    this.forgottenToys?.dispose();
    this.toyHands.dispose();
    this.toy?.dispose();
    this.today?.dispose();
    this.blanket?.dispose();
    this.phoneBook?.dispose();
    this.string.dispose();
    this.names.dispose();
    this.hands.dispose();
    this.screen.dispose();
    this.printer.dispose();
    this.furniture.book.dispose();
    this.furniture.surprises.calendar.dispose();
    hubBounce.on = false;
    for (const light of [this.overhead, this.deskLight, this.torch]) light.shadow.map?.dispose();
    scrapWithPictures(this.scene);
  }
}

function litMaterial(color: THREE.ColorRepresentation): THREE.MeshStandardMaterial {
  const material = new THREE.MeshStandardMaterial({ color, roughness: 0.65 });
  litByHalls(material);
  return material;
}

function chalkTexture(days: string): THREE.Texture {
  const canvas = document.createElement("canvas");
  canvas.width = 740;
  canvas.height = 620;
  const context = canvas.getContext("2d")!;
  context.textAlign = "center";
  const chalk = (text: string, y: number, size: number) => {
    context.font = `400 ${size}px ${FONTS.hand}`;
    for (let i = 0; i < 5; i++) {
      context.fillStyle = `rgba(236,232,218,${0.16 + i * 0.05})`;
      context.fillText(text, 370 + Math.sin(i * 9) * 1.8, y + Math.cos(i * 7) * 1.8);
    }
  };
  // Where the last number was, and the one before.
  context.fillStyle = "rgba(225,222,210,.07)";
  for (let i = 0; i < 14; i++) {
    context.beginPath();
    context.ellipse(370 + Math.sin(i * 5) * 130, 390 + Math.cos(i * 3) * 50, 130, 36, i, 0, 7);
    context.fill();
  }
  chalk("DAYS SINCE", 105, 92);
  chalk("LAST ROBBERY", 200, 92);
  chalk(days, 470, days.length > 2 ? 210 : 260);
  // Dust: chalk only catches the high spots.
  context.globalCompositeOperation = "destination-out";
  for (let i = 0; i < 5200; i++) {
    context.fillStyle = `rgba(0,0,0,${Math.random() * 0.8})`;
    context.fillRect(Math.random() * 740, Math.random() * 620, 2, 2);
  }
  return canvasTexture(canvas);
}

