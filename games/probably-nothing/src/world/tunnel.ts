import * as THREE from "three";
import { flutter, stringLift } from "../life/air.ts";
import type { LevelBlock, Target } from "../../shared/types.ts";
import { ATLAS_SIDE, portraitAtlas } from "../engine/jpeg.ts";
import { approach, clamp, Random } from "../engine/math.ts";
import { canvasTexture, FONTS } from "../engine/text.ts";
import type { Solid } from "../play/physics.ts";
import type { Model } from "./assets.ts";
import { setHallBounce } from "./bounce.ts";
import { Cards } from "./cards.ts";
import { ChosenPieces, type Cone, PiecesInSight } from "./chosen-pieces.ts";
import { hallLamps, HALL_LENGTH, LAMP_HEIGHT, litByHalls } from "./hall-light.ts";
import { HallPaint } from "./hall-paint.ts";
import { type BuiltIn, type Bay, BAYS, bayZ, HallPlan, isAmong, type Opening, poseMatrix, SCENE_BAYS, SHELF_TOPS, SHELF_X, TAG, tagBefore } from "./hall-plan.ts";
import { PackedHall, type PackedKind, type Standing } from "./packed-hall.ts";
import { paintOrder, ranked } from "./paint-order.ts";
import { scrapWithPictures } from "./workshop.ts";
import { isJokeThing, JOKE_THINGS } from "./joke-things.ts";
import { JOKE_TOYS, type JokeToy } from "./joke-toys.ts";
import { STYLES, type Style, type StyleId, type Thing, THINGS } from "./looks.ts";
import { faceLines, hasTwoFaces, TAG_PICTURE, tagOf } from "./tag-label.ts";
import { ARCH, type ArchSize, fromAtlas, type LoadedPart, loadPart, loadToyModel, type PartId, SHELF_DEEP, type StickyNote, stickyNote, toyMaterial } from "./toys.ts";
import { plainBlock } from "./toy-shapes.ts";
import { isStill } from "../settings.ts";
import { wayIn } from "./way-in.ts";
import { startsAnotherYear } from "./year.ts";

export { bayZ } from "./hall-plan.ts";
export type { Opening } from "./hall-plan.ts";
export type { StyleId } from "./looks.ts";

export interface ThingRecord {
  data: Target;
  hall: number;
  position: THREE.Vector3;
  matrix: THREE.Matrix4;
  /** Null for a picture: those hang in a frame. */
  thing: Thing | null;
  color: THREE.Color;
  bay: Bay;
  picture: number;
  /** Where it is now, and which side of it is to the front: src/world/tag-swing.ts moves it. */
  tag: THREE.Matrix4;
  /** 1 is the punchline. A tag that has all of its words on one side never turns. */
  face: 0 | 1;
  bulb: THREE.Matrix4;
  /** 0 to 1, how far the lamp has got with it. */
  progress: number;
  read: boolean;
  /** Taken by the other reader. */
  cold: boolean;
}
/** What a hall is made of and what is in it, for whatever brings it down. */
export type Piece = PartId | "tag" | "thing" | "date" | "ink";
/** Which piece of a hall it is, counted from here on for each kind. What the hall is built of comes first. */
const PLACES = { built: 0, records: 2048, bulbs: 3072, notes: 4088, lamp: 4094, date: 4095, each: 4096 } as const;
/** What there is of one record. */
const OF_RECORD = { tag: 0, thing: 1, picture: 2, bulb: 3, each: 4 } as const;
const recordAt = (index: number, what: keyof typeof OF_RECORD): number => PLACES.records + index * OF_RECORD.each + OF_RECORD[what];
export interface Hall {
  data: LevelBlock;
  index: number;
  records: ThingRecord[];
  readCount: number;
  lit: boolean;
  /** Its strings glow a little before anybody has lit the lamp. Not once it has been switched off. */
  powered: boolean;
  /** Seconds since its lamp was switched. */
  since: number;
  level: number;
  /** What the lamp settles at. */
  goal: number;
  color: THREE.Color;
  /** How bright its lamp can get. */
  bright: number;
  /** One colour for everything in it. Tags and dates stay as they are. */
  readonly paint: HallPaint;
  /** Raised with every change of what stands in it: until then nobody looks again. */
  version: number;
  /** Its walls are somewhere else: a set piece has built its own. */
  open: boolean;
  /** Something is going to happen here: see `Tunnel.claim`. */
  claimed: boolean;
  /** Somebody walks beside the track. */
  walked: boolean;
}
/** The pictures in the frames, and the frames, are no parts. */
type Kind = PartId | Thing | "frame" | "picture";
interface HallPiece extends Standing<Kind> {
  piece: Piece;
  /** Which of its hall: see `PLACES`. */
  place: number;
}
/** What a hall is made of, until something about it changes. */
interface Built {
  plan: HallPlan;
  version: number;
}
/** The same as numbers, for the graphics card. */
interface Packed {
  hall: PackedHall<Kind>;
  /** In the order in which they are drawn. */
  pieces: readonly HallPiece[];
  /** What shines, whose colour is another one in every picture. */
  shines: { strung: Shining | null; lamp: Shining; tagBulbs: Shining | null; records: readonly ThingRecord[] };
  version: number;
}
interface Shining {
  pieces: readonly HallPiece[];
  packed: PackedKind<Kind>;
}
/** What a line has to know of whoever rides it. */
interface Told {
  /** Halls that the player has brought down: src/collapse/mended.ts. */
  mended?: readonly number[];
  /** A trip to some day, or a tale. Grandad writes in neither. */
  isAnotherStory?: boolean;
}
interface Pinned {
  bay: Bay;
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
}

const AHEAD = 7;
/** The entrance is built like a hall that no ride has, so that nothing of theirs is in it twice, and then moved to before the first. */
const BUILT_LIKE = 43;
/** While somebody looks back it is as far that way. */
const BEHIND = { usual: 2, lookingBack: 7 };
/** Halls ahead, and one behind, that are near enough for the lamp's shadows to be seen. */
const IN_LAMPLIGHT = 2;
/** Halls ahead that the sun gives shadows in: src/world/daylight.ts fits them to three and a half. */
const IN_SUNLIGHT = 4;
/** Metres. The most that a gust moves anything that hangs in a hall: see src/life/air.ts. */
const MOST_SWING = 0.1;
/** They shine, each time a little differently. */
const SHINES: ReadonlySet<Kind> = new Set(["bulb", "lampBulb", "tagBulb"]);
/** After everything that a hall is built of, for they hang before it, and before the wood behind its holes. */
const CARDS_PAINTED_AT = 0.95;
/** Metres. The card and the entrance are both turned a little, and what is written at one end of it mustn't end up in the wood. */
const CLEAR_OF_ENTRANCE = 0.12;
/** The rest of a hall's bays are for holes, notes and pictures. */
const MOST_RECORDS = 8;
const SPARE_BAYS = 2;
export const COLD = new THREE.Color("#cfd0ff");
const UNREAD = new THREE.Color(0.06, 0.03, 0.015);
const READ = new THREE.Color(6, 2.6, 0.7);
const TAKEN = new THREE.Color(2.4, 2.8, 2.7);
/** How bright a bulb of the strings looks, for each candela it gives. */
const BULB_GLOW = 2.6;
const LAMP_GLOW = 3.4;
/** One bulb, in candela, in every hall that the sun doesn't fill. A beam wants some shade around it, and no ride is a cellar. */
const STRINGS_BESIDE_BEAM = 0.62;
/** The sun lights the line. Lamps are what is warm in the dark between two holes, and no more than that. */
const LAMPLIGHT = 0.13;

/** How much of the paint of a hall is on the glass of its bulbs, and in their light: with no white left in that, the paint would be dark. */
const BULBS_TAKE_PAINT = 0.85;
const LIGHT_TAKES_PAINT = 0.25;

/** Seconds a lamp takes to come on. It only ever gets brighter on the way: nothing here may flash. */
const WARM_UP = 1.4;
export const warmUp = (since: number): number => THREE.MathUtils.smoothstep(since, 0, WARM_UP);

/** The railway, as far as anybody can see. One hall a block. */
export class Tunnel {
  readonly group = new THREE.Group();
  readonly halls: Hall[] = [];
  readonly style: Style;
  private readonly length: number;
  /** Where the wagon waits before the first hall. Nothing in it is on the chain, and nobody rides through it. */
  private readonly entrance: Hall;
  private door: THREE.Group | null = null;
  private readonly built = new Map<Hall, Built>();
  private readonly packed = new Map<Hall, Packed>();
  /** Those that can be seen, from the back to the front. */
  private readonly visible: Hall[] = [];
  private readonly pins = new Map<Hall, Pinned[]>();
  private readonly builtIn = new Map<Hall, (BuiltIn & { side: -1 | 1 })[]>();
  /** Draws of them what is in the picture. Whatever moves a piece raises the version of its hall, or writes on the `matrix` of a record: a place that is written anywhere else is forgotten as soon as somebody looks round. */
  private readonly sight = new PiecesInSight();
  private readonly crowds = new Map<Kind, ChosenPieces>();
  /** What is drawn of a part from where nobody can tell the difference. */
  private readonly farCrowds = new Map<Kind, ChosenPieces>();
  private readonly loading = new Map<PartId | Thing, Promise<void>>();
  private readonly frames = new Map<Kind, ChosenPieces>();
  private readonly tags: Cards<ThingRecord>;
  /** How large they are written, on each side, in pixels of the picture of a tag. */
  private readonly letters = new Map<ThingRecord, { 0?: number; 1?: number }>();
  private readonly dates: Cards<Hall>;
  private readonly stringColor = new THREE.Color(0, 0, 0);
  private first = -99;
  /** Halls that are kept behind the wagon. */
  private behind = BEHIND.usual;
  private changed = true;
  /** Whether there is room for all that will ever be drawn, and an order to paint it in. */
  private isMeasured = false;
  private disposed = false;
  /** What the pictures in the frames are drawn on, made for this line alone. */
  private portraits: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial> | null = null;
  private time = 0;
  onLit: ((hall: Hall) => void) | null = null;
  /** Moves every piece of the halls, every frame, while they come down. What it gets is where a piece belongs, and is not to be written on. `key` is the same for the same piece every time, and no other piece has it. Nothing puts them up again but another ride. */
  falls: ((matrix: THREE.Matrix4, piece: Piece, key: number) => THREE.Matrix4) | null = null;
  /** The share of all lamplight that a hall has now, from 0 to 1. Its strings keep more of it than its lamp, so that nobody is ever in the dark. */
  breath: ((hall: number) => number) | null = null;
  /** What is written on every tag and every date, in place of what they say. */
  private everySign: string | null = null;

  /** `scenes`: on which sides of a hall something is played. No shelf, picture or note stands in front of it. `noted`: halls that a note will be pinned in, which has the best place there, or the bay that is given for it. */
  static async load(blocks: LevelBlock[], styleId: StyleId, sunny: -1 | 1, scenes: ReadonlyMap<number, readonly (-1 | 1)[]> = new Map(), noted: ReadonlyMap<number, number | undefined> = new Map(), story: Told = {}): Promise<Tunnel> {
    // Everything with writing on it is drawn once, so its letters have to be there.
    await document.fonts.load(`400 40px ${FONTS.hand}`);
    const tunnel = new Tunnel(blocks, STYLES[styleId], sunny, scenes, noted, story);
    const { walls, floor } = tunnel.style.bounce;
    await Promise.all([setHallBounce(new THREE.Color(walls), new THREE.Color(floor)), tunnel.loadAll()]);
    return tunnel;
  }

  private readonly sunny: -1 | 1;
  private readonly scenes: ReadonlyMap<number, readonly (-1 | 1)[]>;
  private readonly noted: ReadonlyMap<number, number | undefined>;
  private readonly mended: readonly number[];
  private readonly isAnotherStory: boolean;
  private constructor(blocks: LevelBlock[], style: Style, sunny: -1 | 1, scenes: ReadonlyMap<number, readonly (-1 | 1)[]>, noted: ReadonlyMap<number, number | undefined>, { mended = [], isAnotherStory = false }: Told) {
    this.noted = noted;
    this.mended = mended;
    this.isAnotherStory = isAnotherStory;
    this.sunny = sunny;
    this.scenes = scenes;
    this.style = style;
    this.length = blocks.length;
    for (const color of style.strings.colors) this.stringColor.add(new THREE.Color(color));
    this.stringColor.multiplyScalar(1 / style.strings.colors.length);
    this.tags = new Cards({ pixels: [TAG_PICTURE.width, TAG_PICTURE.height], size: [TAG.width, TAG.height], columns: 6, rows: 13, strings: MOST_STRINGS, edge: TAG_PICTURE.edge }, (context, record, width, height, face) => {
      if (this.everySign) drawWord(context, this.everySign, width, height);
      else if (hasTwoFaces(record.data)) this.letters.set(record, { ...this.letters.get(record), [face]: drawFace(context, record, face) });
      else drawTag(context, record, width, height);
    }, ({ data }) => (hasTwoFaces(data) ? 2 : 1));
    this.dates = new Cards({ pixels: [512, 224], size: [1.12, 0.49], columns: 2, rows: 6 }, (context, hall, width, height) => (this.everySign ? drawWord(context, this.everySign, width, height) : drawDate(context, hall, width, height)));
    [this.tags.crowd.group.name, this.dates.crowd.group.name] = ["tags", "dates"];
    for (const { crowd } of [this.tags, this.dates]) for (const mesh of crowd.meshes) mesh.renderOrder = CARDS_PAINTED_AT;
    this.group.add(this.sight, this.tags.crowd.group, this.dates.crowd.group);
    for (const [index, data] of blocks.entries()) this.addHall(data, index);
    this.entrance = Object.assign(this.newHall(blocks[0]!, -1), { claimed: true });
  }

  private async loadAll(): Promise<void> {
    const parts = new Set<PartId>(["bulb", "lampBulb", "tagBulb", "lollyStick"]);
    const things = new Set<Thing>();
    this.door = await wayIn();
    this.group.add(this.door);
    for (const hall of [this.entrance, ...this.halls]) {
      for (const { part } of this.build(hall).placed) parts.add(part);
      for (const { thing } of hall.records) if (thing) things.add(thing);
    }
    const hasPictures = this.halls.some((hall) => hall.records.some(({ thing }) => !thing));
    await Promise.all([...[...parts, ...things].map((kind) => this.load(kind)), hasPictures ? this.loadFrames() : null]);
  }
  private load(kind: PartId | Thing): Promise<void> {
    let entry = this.loading.get(kind);
    if (!entry) {
      entry = (typeof kind === "string" ? loadPart(kind) : loadThing(kind)).then((made) => {
        const loaded = typeof kind === "string" ? flutter(kind, made) : made;
        const [{ geometry, material }] = loaded.parts as [(typeof loaded.parts)[number]];
        const how = { ...loaded, swing: loaded !== made || kind === "bulb" ? MOST_SWING : 0 }, plain = plainBlock(geometry);
        if (this.disposed) return;
        const crowd = this.include(this.crowds, kind, nameOf(kind), new ChosenPieces(loaded, how));
        if (plain) crowd.standsFor(this.include(this.farCrowds, kind, `${nameOf(kind)}, far off`, new ChosenPieces({ parts: [{ geometry: plain, material }] }, how)));
      });
      this.loading.set(kind, entry);
    }
    return entry;
  }
  private include(among: Map<Kind, ChosenPieces>, kind: Kind, name: string, pieces: ChosenPieces): ChosenPieces {
    pieces.group.name = name;
    among.set(kind, pieces);
    this.sight.include(pieces, SHINES.has(kind));
    this.changed = true;
    this.isMeasured = false;
    return pieces;
  }
  private async loadFrames(): Promise<void> {
    const frame = await loadPart("pictureFrame");
    if (this.disposed) return;
    this.portraits = new THREE.Mesh(new THREE.PlaneGeometry(0.42, 0.52), new THREE.MeshStandardMaterial({ map: portraitAtlas(), roughness: 0.85 }));
    const { geometry, material } = this.portraits;
    litByHalls(material);
    this.include(this.frames, "frame", "frame", new ChosenPieces(frame));
    this.include(this.frames, "picture", "picture", new ChosenPieces({ parts: [{ geometry, material: fromAtlas(material) }] }, { shadow: false, takesShadow: false, extra: 4 }));
  }

  private newHall(data: LevelBlock, index: number): Hall {
    let isOpen = false;
    return {
      data, index, records: [], readCount: 0, lit: false, powered: true, since: 0, level: 0, goal: 0, color: new THREE.Color(this.style.lamp), bright: 1, paint: new HallPaint(), version: 0, claimed: false, walked: false,
      get open() {
        return isOpen;
      },
      set open(open) {
        if (open !== isOpen) this.version++;
        isOpen = open;
      },
    };
  }
  addHall(data: LevelBlock, index = this.halls.length): Hall {
    const random = new Random(`${data.hash}shelves`);
    const { style } = this;
    const hall = this.newHall(data, index);
    const kept = style.keptBays(index, this.isAnotherStory);
    const cleared = this.clearedIn(index);
    let bays = random.shuffle(Array.from({ length: BAYS * 2 }, (_, slot): Bay => ({ side: slot % 2 ? 1 : -1, bay: slot >> 1 })).filter((bay) => !isAmong([...cleared, ...kept], bay)));
    const targets = data.targets.slice(0, Math.min(MOST_RECORDS, bays.length - (kept.length > 0 || this.scenes.has(index) ? 1 : SPARE_BAYS)));
    const note = this.noted.has(index) ? this.noteBays(index)[0] : undefined;
    if (note) bays = bays.filter((bay) => !isAmong([note], bay));
    // The arch is in front of the first bay, so nothing that is written goes there as long as there is another one.
    bays.sort((one, other) => Number(one.bay === 0) - Number(other.bay === 0));
    const before = this.halls[index - 1]?.records.filter(({ data }) => tagOf(data)).map(({ bay }) => bay) ?? [];
    const tagged: Bay[] = [];
    for (const target of targets) {
      const isNextTo = (others: Bay[], bay: Bay) => others.some((other) => other.side === bay.side && Math.abs(other.bay - bay.bay) <= 1);
      /** What is wrong with a place for a tag, the worst first. The arch stands before the first bay, and what is played at one side, or a shop of the street, before the bays there. */
      const wrongWith = (bay: Bay): number => {
        const wrong = [
          bay.bay === 0,
          this.scenes.get(index)?.includes(bay.side) === true,
          // Tags of two neighbours are before each other, and too close together for a finger.
          isNextTo(tagged, bay),
          // The note is on a stick beside the line, before whatever comes next.
          note !== undefined && note.side === bay.side && note.bay === bay.bay - 1,
          // Whoever has an upright phone looks over at what is played, there and from the hall before, and sees nothing of the other side.
          bay.bay > 2 && [index, index + 1].some((hall) => this.scenes.get(hall)?.includes(-bay.side as -1 | 1) === true),
          // Nearly the same place in the hall before is before it, too, but further off.
          isNextTo(before, bay),
        ];
        return wrong.reduce((all, is) => all * 2 + Number(is), 0);
      };
      const place = bays.reduce((best, bay) => (wrongWith(bay) < wrongWith(best) ? bay : best));
      const [bay] = bays.splice(tagOf(target) ? bays.indexOf(place) : 0, 1);
      if (tagOf(target)) tagged.push(bay!);
      hall.records.push(this.record(target, hall, bay!, random));
    }
    this.halls[index] = hall;
    this.changed = true;
    return hall;
  }
  /** Where a note can stand in a hall, the best first. The nearer it is to the arch before it, the later it comes out from behind that. On the shady side the beam of the hall is down on the floor already. */
  private noteBays(hall: number): Bay[] {
    const shady = this.sunny === 1 ? -1 : 1;
    const at = (side: -1 | 1, ...of: number[]) => of.map((bay): Bay => ({ side, bay }));
    const bay = this.noted.get(hall);
    const given = bay === undefined ? [] : [bay];
    const all = [...at(shady, ...given), ...at(this.sunny, ...given), ...at(shady, 2, 3), ...at(this.sunny, 2, 3), ...at(shady, 4, 1), ...at(this.sunny, 4, 1), ...at(shady, 0), ...at(this.sunny, 0)];
    return all.filter((bay) => !isAmong([...this.clearedIn(hall), ...this.style.keptBays(hall, this.isAnotherStory)], bay));
  }
  /** Where a hall gets no shelf, picture or note. */
  private clearedIn(hall: number): Bay[] {
    return [...this.style.clearBays.flatMap((bay): Bay[] => [{ side: -1, bay }, { side: 1, bay }]), ...(this.scenes.get(hall) ?? []).flatMap((side) => SCENE_BAYS.map((bay): Bay => ({ side, bay })))];
  }
  private record(data: Target, hall: Hall, bay: Bay, random: Random): ThingRecord {
    const { side } = bay;
    const z = -(hall.index * HALL_LENGTH) - bayZ(bay.bay);
    const facing = (-side * Math.PI) / 2;
    const common = { data, hall: hall.index, bay, picture: random.int(0, ATLAS_SIDE ** 2 - 1), progress: 0, read: false, cold: false, face: 0 as const };
    const tagAt = (front: number, y: number) => tagBefore(front, side, y, z, random.range(-0.06, 0.06));
    if (data.kind === "mint" || data.kind === "nft") {
      const x = side * (this.style.wall - 0.03);
      const y = 1.72 + random.range(-0.15, 0.15);
      // Every other one hangs lower, or one tag is behind the next.
      const below = bay.bay % 2 ? 0.6 + TAG.height : 0.6;
      return { ...common, thing: null, color: new THREE.Color("#fff"), position: new THREE.Vector3(x, y, z), matrix: poseMatrix(x, y - 0.44, z, { turn: facing, size: 1.15, lean: random.range(-0.05, 0.05) }), ...tagAt(this.style.wall - 0.06, y - below) };
    }
    const thing: Thing = data.thing && isJokeThing(data.thing) ? JOKE_THINGS[data.thing] : random.pick(this.style.things[data.kind] ?? THINGS[data.kind]);
    const isLow = random.chance(0.6);
    // On the lower one the wagon and whatever stands on the floor hide what is written.
    const top = isLow && !tagOf(data) ? SHELF_TOPS[1] : SHELF_TOPS[2];
    const x = side * (SHELF_X - 0.06);
    return {
      ...common,
      thing,
      color: new THREE.Color(thing.colors ? random.pick(thing.colors) : "#fff"),
      position: new THREE.Vector3(x, top + 0.12, z),
      // Turned a little towards whoever is coming.
      matrix: poseMatrix(x, top + 0.004, z, { turn: facing + side * (0.5 + (thing.turn ?? 0)), size: thing.scale }),
      ...tagAt(SHELF_X - SHELF_DEEP / 2, top - 0.1),
    };
  }

  /** Puts a note up on a stick beside the line, where there is room. `hall` is counted from the first. */
  pin(note: StickyNote, hall: number): void {
    const place = this.halls[hall];
    if (!place) return;
    const pinned = this.pins.get(place) ?? [];
    const random = new Random(`${place.data.hash}note`);
    const isTaken = ({ bay, side }: Bay) => [...place.records, ...pinned].some((other) => other.bay.bay === bay && other.bay.side === side);
    const bay = this.noteBays(hall).find((candidate) => !isTaken(candidate));
    if (!bay) return;
    const mesh = stickyNote(note);
    mesh.position.set(bay.side * NOTE.x, NOTE.top, -(hall * HALL_LENGTH) - bayZ(bay.bay) + 0.04);
    mesh.rotation.set(-0.05, -bay.side * NOTE.turn, random.range(-0.07, 0.07), "YXZ");
    mesh.visible = false;
    this.group.add(mesh);
    this.pins.set(place, [...pinned, { bay, mesh }]);
    place.version++;
  }

  /** Keeps the floor beside the track clear, 1.6 m to either side, from one hall up to and including another. */
  claim(from: number, to = from): void {
    for (const hall of this.halls.slice(from, to + 1)) {
      if (!hall.claimed) hall.version++;
      hall.claimed = true;
    }
  }
  /** Keeps the floor of these halls clear, for whoever walks or stands there. */
  walk(halls: readonly number[]): void {
    for (const index of halls) {
      const hall = this.halls[index]!;
      if (!hall.walked) hall.version++;
      hall.walked = true;
    }
  }
  /** Opens the wall for the front of something that is built into it: see `HallPlan.buildIn`. */
  async buildIn(index: number, side: -1 | 1, place: BuiltIn): Promise<void> {
    await this.load("board");
    const hall = this.halls[index]!;
    this.builtIn.set(hall, [...(this.builtIn.get(hall) ?? []), { ...place, side }]);
    hall.version++;
  }
  /** Where notes stand beside the line in a hall. */
  notesIn(hall: number): Bay[] {
    return (this.pins.get(this.halls[hall]!) ?? []).map(({ bay }) => bay);
  }

  private build(hall: Hall): HallPlan {
    const before = this.built.get(hall);
    return before?.version === hall.version ? before.plan : this.buildAgain(hall);
  }
  private buildAgain(hall: Hall): HallPlan {
    const pinned = this.pins.get(hall) ?? [];
    const { style } = this;
    const taken = [...pinned.map(({ bay }) => bay), ...hall.records.filter(({ thing }) => !thing).map(({ bay }) => bay), ...this.clearedIn(hall.index)];
    const index = hall === this.entrance ? BUILT_LIKE : hall.index;
    const plan = new HallPlan({ data: hall.data, index, startsAnotherYear: hall === this.entrance || startsAnotherYear(this.halls.map(({ data }) => data), index), along: hall === this.entrance ? 0 : clamp(index / Math.max(1, this.length - 1), 0, 1), open: hall.open, quiet: index >= style.quietFrom, claimed: hall.claimed, walked: hall.walked, scenes: this.scenes.get(hall.index) ?? [], sunny: this.sunny, shelved: hall.records.filter(({ thing }) => thing).map(({ bay, data, position }) => (tagOf(data) ? bay : { ...bay, free: position.y > SHELF_TOPS[2] ? 1 : 2 })), kept: hall === this.entrance ? [] : style.keptBays(index, this.isAnotherStory), isMended: this.mended.includes(index), taken }, style);
    style.build(plan);
    for (const { side, ...place } of this.builtIn.get(hall) ?? []) plan.buildIn(place, side, style.bounce.walls, (part) => this.boxOf(part));
    for (const { bay } of pinned) plan.put("lollyStick", bay.side * NOTE.x, 0, bayZ(bay.bay), { turn: -bay.side * NOTE.turn });
    if (hall === this.entrance) plan.move(HALL_LENGTH * (BUILT_LIKE + 1));
    this.built.set(hall, { plan, version: hall.version });
    return plan;
  }
  /** All that stands in a hall, first what it is built of and then its records. */
  private piecesOf(hall: Hall): HallPiece[] {
    const { placed } = this.build(hall);
    return [
      ...placed.map(({ part, matrix, color, extra, isOnlyInk }, i): HallPiece => ({ kind: part, matrix, color, extra, piece: isOnlyInk ? "ink" : part, place: PLACES.built + i })),
      ...hall.records.flatMap(({ thing, matrix, color, bay: { side }, position: { x, y, z }, picture }, i): HallPiece[] => {
        const place = recordAt(i, "thing");
        if (thing) return [{ kind: thing, matrix, color, extra: NO_PRINT, piece: "thing", place, isLoose: true }];
        return [
          { kind: "frame", matrix, color: WHITE, extra: [], piece: "thing", place },
          { kind: "picture", matrix: poseMatrix(x - side * 0.045, y, z, { turn: (-side * Math.PI) / 2, size: 1.1 }), color: WHITE, extra: [(picture % ATLAS_SIDE) / ATLAS_SIDE, Math.floor(picture / ATLAS_SIDE) / ATLAS_SIDE, 1 / ATLAS_SIDE, 1 / ATLAS_SIDE], piece: "thing", place: recordAt(i, "picture") },
        ];
      }),
    ];
  }
  /** Every hall is packed while the ride is loaded, and after that only one that has changed. */
  private pack(hall: Hall): Packed {
    const before = this.packed.get(hall);
    return before?.version === hall.version ? before : this.packAgain(hall);
  }
  private packAgain(hall: Hall): Packed {
    const records = hall.records.filter(({ data }) => tagOf(data));
    const shining = (kind: Kind & Piece, matrix: THREE.Matrix4, place: number): HallPiece => ({ kind, matrix, color: new THREE.Color(), extra: [], piece: kind, place });
    const pieces = [
      ...this.piecesOf(hall),
      ...this.build(hall).bulbs.map(({ matrix }, i) => shining("bulb", matrix.clone(), PLACES.bulbs + i)),
      // The hall's light comes from here, whether or not somebody has bumped into the shade.
      shining("lampBulb", new THREE.Matrix4().makeTranslation(0, LAMP_HEIGHT - 0.01, -(hall.index + 0.5) * HALL_LENGTH), PLACES.lamp),
      ...records.map((record) => shining("tagBulb", record.bulb, recordAt(hall.records.indexOf(record), "bulb"))),
    ];
    const packed = new PackedHall(hall.index, pieces);
    const shines = (kind: Kind): Shining | null => {
      const found = packed.kinds.find((one) => one.kind === kind);
      return found ? { pieces: pieces.filter((piece) => piece.kind === kind), packed: found } : null;
    };
    const made: Packed = { hall: packed, pieces, shines: { strung: shines("bulb"), lamp: shines("lampBulb")!, tagBulbs: shines("tagBulb"), records }, version: hall.version };
    this.packed.set(hall, made);
    return made;
  }

  /** Only where another day begins: the same card on every arch tells nobody anything. */
  private hasDate(hall: Hall): boolean {
    if (hall === this.entrance) return false;
    const before = this.halls[hall.index - 1];
    return dateOf(hall) !== null && (!before || dateOf(before) !== dateOf(hall));
  }
  /** The card on the arch of a hall. */
  dateAt(hall: number): THREE.Vector3 {
    const { dateSide, entranceDepth } = this.style;
    return new THREE.Vector3(dateSide * 2.2, 2.74, -hall * HALL_LENGTH + entranceDepth + CLEAR_OF_ENTRANCE);
  }
  /** Every hole to the outside, for whatever shines in. */
  get openings(): Opening[] {
    return [this.entrance, ...this.halls].flatMap((hall) => this.build(hall).openings);
  }
  hallAt(z: number): Hall | undefined {
    return this.halls[clamp(Math.floor(-z / HALL_LENGTH), 0, this.halls.length - 1)];
  }
  /** What a thing on a shelf is made of, one shape for each part. None while it is loading. */
  shapesOf(thing: Thing): THREE.BufferGeometry[] {
    return this.crowds.get(thing)?.meshes.map(({ geometry }) => geometry) ?? [];
  }
  private boxOf(kind: PartId | Thing): THREE.Box3 | null {
    const geometry = this.crowds.get(kind)?.meshes[0]?.geometry;
    if (!geometry) return null;
    if (!geometry.boundingBox) geometry.computeBoundingBox();
    return geometry.boundingBox;
  }
  /** The shelves of a hall and what is on them, its arch, and whatever large stands about in it. */
  solidsIn(hall: Hall, onKnock: (record: ThingRecord) => void): Solid[] {
    const box = (kind: PartId | Thing, matrix: THREE.Matrix4): Solid[] => {
      const boundingBox = this.boxOf(kind);
      if (!boundingBox) return [];
      const [at, turn, size] = [new THREE.Vector3(), new THREE.Quaternion(), new THREE.Vector3()];
      matrix.decompose(at, turn, size);
      const half = boundingBox.getSize(new THREE.Vector3()).multiply(size).multiplyScalar(0.5);
      return [{ half, at: boundingBox.getCenter(new THREE.Vector3()).applyMatrix4(matrix), turn }];
    };
    const { placed } = this.build(hall);
    const isRound = placed.some(({ part }) => part === "plushArch");
    return [
      ...placed.filter(({ part }) => SOLID.has(part)).flatMap(({ part, matrix }) => box(part, matrix)),
      ...(isRound || placed.some(({ part }) => part === "arch") ? archSolids(isRound ? PLUSH_ARCH : ARCH, -hall.index * HALL_LENGTH) : []),
      ...hall.records.flatMap((record) => (record.thing ? box(record.thing, record.matrix).map((solid) => ({ ...solid, onKnock: () => onKnock(record) })) : [])),
    ];
  }
  get endZ(): number {
    return -this.halls.length * HALL_LENGTH;
  }

  /** Marks one thing as read. Returns true when that lights its hall. */
  markRead(record: ThingRecord): boolean {
    record.read = true;
    record.cold = false;
    const hall = this.halls[record.hall]!;
    hall.readCount++;
    if (hall.readCount < Math.max(1, Math.ceil(hall.records.length * 0.55))) return false;
    if (hall.lit && hall.color.getHex() !== COLD.getHex()) return false;
    this.switchOn(hall);
    return true;
  }
  switchOn(hall: Hall, color: THREE.ColorRepresentation = this.style.lamp, goal = hall.bright): void {
    hall.lit = hall.powered = true;
    hall.since = 0;
    hall.goal = goal;
    hall.color.set(color);
    this.onLit?.(hall);
  }
  /** The other reader has been here. */
  chill(hall: Hall, records: ThingRecord[] = hall.records): void {
    for (const record of records) if (!record.read) record.cold = true;
    if (!hall.lit) this.switchOn(hall, COLD, 0.5);
  }
  switchOff(hall: Hall): void {
    hall.lit = hall.powered = false;
    hall.goal = 0;
  }

  /** Its tag is somewhere else, or shows another side. `eye` sees it swing on its string: in line space, as if the line went on straight from the tag. Null: it is at home. */
  showTag(record: ThingRecord, eye: THREE.Vector3 | null): void {
    this.tags.show(record, record.tag, record.face, eye && stringTo(record, eye));
  }
  /** Metres that the letters on one side of a tag are high, as it hangs at home. 0: nobody has been near enough to need them. */
  lettersOf(record: ThingRecord, face: 0 | 1): number {
    return ((this.letters.get(record)?.[face] ?? 0) / TAG_PICTURE.height) * TAG.height;
  }

  /** Every sign in sight says this from now on. */
  makeEverySignSay(word: string): void {
    this.everySign = word;
    this.tags.redraw();
    this.dates.redraw();
    this.changed = true;
  }

  update(dt: number, z: number, isLookingBack = false): void {
    this.time += dt;
    const behind = isLookingBack ? BEHIND.lookingBack : BEHIND.usual;
    this.changed ||= behind !== this.behind;
    this.behind = behind;
    const first = Math.floor(-z / HALL_LENGTH) - behind;
    for (const hall of this.halls) {
      hall.since += dt;
      hall.paint.update(dt);
      hall.level = approach(hall.level, hall.goal * (hall.lit ? warmUp(hall.since) : 1), hall.lit ? 22 : 5, dt);
    }
    if (first !== this.first || this.changed) {
      this.first = first;
      this.changed = true;
      this.visible.length = 0;
      if (first < 0) this.visible.push(this.entrance);
      for (let index = Math.max(0, first); index <= first + behind + AHEAD && index < this.halls.length; index++) this.visible.push(this.halls[index]!);
    }
    for (const hall of this.visible) this.changed ||= this.packed.get(hall)?.version !== hall.version;
    if (!this.isMeasured) this.measure();
    if (this.falls) {
      this.shine();
      this.fall(this.falls);
    } else {
      if (this.changed || this.sight.isFalling) this.arrange();
      for (const hall of this.visible) this.pack(hall).hall.follow(this.hasMoved);
      this.shine();
      this.sight.shone();
    }
    this.changed = false;
  }
  private readonly hasMoved = ({ kind }: PackedKind<Kind>): void => {
    for (const crowds of [this.crowds, this.farCrowds]) {
      const crowd = crowds.get(kind);
      if (crowd) this.sight.moved(crowd);
    }
  };

  private isInLamplight(index: number): boolean {
    const wagon = this.first + this.behind;
    return index >= wagon - 1 && index <= wagon + IN_LAMPLIGHT;
  }
  /** For whoever knows where the sun gets to: only what touches this throws a shadow in it, and with null all halls do that are near enough. Say it as often as you like. */
  chosenFor(cone: Cone | null): void {
    this.sight.chosenFor(cone);
  }
  /** What each kind is drawn with in a hall. Whatever isn't there yet is asked for. */
  private crowdOf(kind: Kind, isNear: boolean): ChosenPieces | undefined {
    const crowd = (!isNear && this.farCrowds.get(kind)) || this.crowds.get(kind) || this.frames.get(kind);
    if (!crowd && kind !== "frame" && kind !== "picture") void this.load(kind);
    return crowd;
  }
  /** Makes room for the most that can ever be seen of each kind, and says what is painted before what. */
  private measure(): void {
    const halls = [this.entrance, ...this.halls].map((hall) => this.pack(hall).hall.kinds);
    const kinds = [...new Set(halls.flat().map(({ kind }) => kind))];
    const mostInARow = (counts: readonly number[], many: number) => Math.max(...counts.map((_, from) => counts.slice(from, from + many).reduce((sum, count) => sum + count, 0)));
    const [seen, lamplit, sunlit] = [BEHIND.lookingBack + AHEAD + 1, IN_LAMPLIGHT + 2, BEHIND.lookingBack + IN_SUNLIGHT + 1];
    const orders = new Map<Kind, number>();
    for (const kind of kinds) {
      const crowd = this.crowdOf(kind, true), far = this.farCrowds.get(kind);
      if (!crowd) continue;
      const all = halls.map((packed) => packed.find((one) => one.kind === kind)), counts = all.map((packed) => packed?.count ?? 0);
      crowd.makeRoom(mostInARow(counts, far ? lamplit : seen), mostInARow(counts, lamplit), mostInARow(counts, far ? lamplit : sunlit));
      far?.makeRoom(mostInARow(counts, seen), 0, mostInARow(counts, sunlit));
      orders.set(kind, paintOrder(crowd.meshes[0]!, all.flatMap((packed) => packed ?? [])));
    }
    for (const [kind, order] of ranked(orders)) for (const crowds of [this.crowds, this.farCrowds, this.frames]) {
      const crowd = crowds.get(kind);
      if (crowd) crowd.paintedAt = order;
    }
    this.isMeasured = true;
  }

  /** The halls that the lamp reaches come first, and then those that only the sun does: see `ChosenPieces.add`. */
  private *inOrder(): Generator<{ hall: Hall; isIn: { lamplight: boolean; sunlight: boolean } }> {
    for (const lamplight of [true, false]) for (const hall of this.visible) {
      if (this.isInLamplight(hall.index) === lamplight) yield { hall, isIn: { lamplight, sunlight: lamplight || hall.index <= this.first + this.behind + IN_SUNLIGHT } };
    }
  }
  /** Says what stands in the halls that can be seen. Runs when one comes into sight. */
  private arrange(): void {
    const crowds = [...this.crowds.values(), ...this.farCrowds.values(), ...this.frames.values()];
    for (const crowd of crowds) crowd.begin();
    for (const { hall, isIn } of this.inOrder()) for (const packed of this.pack(hall).hall.kinds) this.crowdOf(packed.kind, isIn.lamplight)?.add(packed, isIn);
    for (const crowd of crowds) crowd.end();
    this.sight.changed();
    this.hangSigns();
  }
  /** Every picture, while they come down. */
  private fall(falls: NonNullable<Tunnel["falls"]>): void {
    const crowds = [...this.crowds.values(), ...this.farCrowds.values(), ...this.frames.values()];
    for (const crowd of crowds) crowd.beginFalling();
    for (const { hall, isIn } of this.inOrder()) for (const { kind, matrix, color, extra, piece, place } of this.pack(hall).pieces) this.crowdOf(kind, isIn.lamplight)?.put(falls(matrix, piece, hall.index * PLACES.each + place), color, extra, isIn);
    for (const crowd of crowds) crowd.endFalling();
    this.sight.isFalling = true;
    this.hangSigns();
  }
  /** Tags, dates, notes and the door. There are few of them, and all of those that can be seen are drawn. */
  private hangSigns(): void {
    const { visible: halls } = this;
    const at = (matrix: THREE.Matrix4, piece: Piece, hall: Hall, place: number) => this.falls?.(matrix, piece, hall.index * PLACES.each + place) ?? matrix;
    const shown = new Set(halls);
    this.tags.begin(halls.flatMap((hall) => this.pack(hall).shines.records));
    this.dates.begin(halls.filter((hall) => this.hasDate(hall)));
    this.door!.visible = shown.has(this.entrance);
    for (const [hall, pinned] of this.pins)
      for (const [i, { mesh }] of pinned.entries()) {
        mesh.visible = shown.has(hall);
        if (!this.falls || !mesh.visible) continue;
        mesh.matrixAutoUpdate = false;
        mesh.matrix.copy(at(noteMatrix.compose(mesh.position, mesh.quaternion, mesh.scale), "tag", hall, PLACES.notes + i));
      }
    for (const { hall } of this.inOrder()) {
      for (const record of this.pack(hall).shines.records) this.tags.add(record, at(record.tag, "tag", hall, recordAt(hall.records.indexOf(record), "tag")), record.face);
      if (!this.hasDate(hall)) continue;
      const { x, y, z } = this.dateAt(hall.index);
      this.dates.add(hall, at(poseMatrix(x, y, z, { lean: ((hall.index * 7) % 5) * 0.03 - 0.06, turn: -this.style.dateSide * 0.12 }), "date", hall, PLACES.date));
    }
    this.tags.end();
    this.dates.end();
  }

  /** How bright everything that gives light is, every frame. */
  private shine(): void {
    const { strings, brightness } = this.style;
    for (const hall of this.visible) {
      const isCold = hall.color.equals(COLD), { paint } = hall;
      const { strung, lamp, tagBulbs, records } = this.pack(hall).shines, { sunshine, bulbs } = this.build(hall);
      const waiting = !hall.powered ? 0 : sunshine === "blazing" ? strings.waiting : STRINGS_BESIDE_BEAM;
      const breath = this.breath?.(hall.index) ?? 1;
      const candela = (waiting + (Math.max(strings.lit, waiting) - waiting) * hall.level * (isCold ? 0.4 : 1)) * Math.sqrt(breath);
      hallLamps.setPaint(hall.index, paint.color, paint.amount);
      const level = Math.max(hall.level, paint.lampLevel) * breath;
      hallLamps.set(hall.index, inPaint(hall.color, paint, LIGHT_TAKES_PAINT), level * brightness * LAMPLIGHT);
      hallLamps.setFairyLights(hall.index, inPaint(isCold ? COLD : this.stringColor, paint, LIGHT_TAKES_PAINT), candela * LAMPLIGHT);
      for (let i = 0; i < bulbs.length; i++) {
        const flicker = isStill() ? 0.94 : 0.94 + 0.06 * Math.sin(this.time * (1.3 + (i % 5) * 0.4) + i * 2.4);
        const { color, matrix } = bulbs[i]!, { elements } = strung!.pieces[i]!.matrix;
        elements[13] = matrix.elements[13]! + stringLift(matrix.elements[14]!);
        strung!.packed.matrices[i * 16 + 13] = elements[13]!;
        glows(strung!, i, inPaint(isCold ? COLD : color, paint, BULBS_TAKE_PAINT).multiplyScalar(0.04 + candela * BULB_GLOW * flicker));
      }
      glows(lamp, 0, inPaint(hall.color, paint, BULBS_TAKE_PAINT).multiplyScalar(0.05 + level * LAMP_GLOW));
      for (let i = 0; i < records.length; i++) glows(tagBulbs!, i, records[i]!.read ? READ : records[i]!.cold ? TAKEN : UNREAD);
    }
  }

  dispose(): void {
    this.disposed = true;
    for (const crowd of [...this.crowds.values(), ...this.farCrowds.values(), ...this.frames.values()]) crowd.dispose();
    const pinned = [...this.pins.values()].flat().map(({ mesh }) => mesh);
    for (const mesh of this.portraits ? [...pinned, this.portraits] : pinned) {
      mesh.geometry.dispose();
      mesh.material.map?.dispose();
      mesh.material.dispose();
    }
    if (this.door) scrapWithPictures(this.door);
    this.tags.dispose();
    this.dates.dispose();
    hallLamps.clear();
  }
}
/** What a toy bounces off, of all that a hall is built of. */
const SOLID: ReadonlySet<PartId> = new Set(["shelf", "saggingShelf", "dowel", "looseCube", "slab", "book", "bigParcel", "column", "lintel"]);
const PLUSH_ARCH = { half: 3.25, radius: 2.65, spring: 0.75, depth: 0.6 };
const ARCH_STONES = 9;
/** A box has no hole to ride through, so an arch is a ring of them. */
export function archSolids({ half, radius, spring, depth }: Pick<ArchSize, "half" | "radius" | "spring" | "depth">, z: number): Solid[] {
  const thick = (half - radius) / 2;
  const legs = [-1, 1].map((side) => ({ half: new THREE.Vector3(thick, spring / 2, depth / 2), at: new THREE.Vector3(side * (radius + thick), spring / 2, z), turn: new THREE.Quaternion() }));
  const stones = Array.from({ length: ARCH_STONES }, (_, i) => {
    const angle = ((i + 0.5) / ARCH_STONES) * Math.PI;
    const out = radius + thick;
    return { half: new THREE.Vector3(thick, (out * Math.PI) / ARCH_STONES / 2, depth / 2), at: new THREE.Vector3(Math.cos(angle) * out, spring + Math.sin(angle) * out, z), turn: new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, angle)) };
  });
  return [...legs, ...stones];
}
export const NOTE = { x: 1.8, top: 2.4, turn: 0.42 };
const NO_PRINT = [-1, 0.2] as const;
const WHITE = new THREE.Color("#fff");
const glow = new THREE.Color();
/** What is left of a colour in a hall that is being painted. */
const inPaint = (color: THREE.Color, paint: HallPaint, takes: number): THREE.Color => glow.copy(color).lerp(paint.color, paint.amount * takes);
/** Runs a few hundred times for each picture, and leaves nothing behind. */
function glows({ pieces, packed: { colors } }: Shining, i: number, color: THREE.Color): void {
  pieces[i]!.color.copy(color);
  colors[i * 3] = color.r;
  colors[i * 3 + 1] = color.g;
  colors[i * 3 + 2] = color.b;
}
const noteMatrix = new THREE.Matrix4();

/** One tag is out while another goes home. */
const MOST_STRINGS = 2;
/** Metres that a string is thick. */
const STRING = 0.012;
/** From the bulb to the upper corner of a tag that is on the side of the shelf, flat to whoever looks. */
function stringTo({ bulb, tag, bay: { side } }: ThingRecord, eye: THREE.Vector3): THREE.Matrix4 {
  const from = new THREE.Vector3().setFromMatrixPosition(bulb), to = new THREE.Vector3((side * TAG.width) / 2, TAG.height / 2, 0).applyMatrix4(tag);
  const middle = from.clone().add(to).multiplyScalar(0.5), along = to.sub(from);
  const front = eye.clone().sub(middle), across = front.clone().cross(along).normalize();
  front.copy(along).cross(across).normalize();
  return new THREE.Matrix4().makeBasis(along.divideScalar(TAG.width), across.multiplyScalar(STRING / TAG.height), front).setPosition(middle);
}

/** What a crowd of them is called, for whoever wants to know what is seen. */
const nameOf = (kind: PartId | Thing): string => (typeof kind === "string" ? kind : String(Object.values(kind.shape)[0]));
const jokes = new Map<JokeToy, THREE.BufferGeometry>();
function loadThing({ shape }: Thing): Promise<LoadedPart> {
  if ("part" in shape) return loadPart(shape.part);
  if ("joke" in shape) {
    const geometry = jokes.get(shape.joke) ?? JOKE_TOYS[shape.joke]();
    jokes.set(shape.joke, geometry);
    return toyMaterial("gloss").then((material) => ({ parts: [{ geometry, material: material as THREE.MeshStandardMaterial }], shadow: true, extra: 0 }));
  }
  if ("model" in shape) return loadToyModel(shape.model, shape.madeOf, shape.only);
  const paper = papers.get(shape.paper) ?? paperModel(shape.paper);
  papers.set(shape.paper, paper);
  return Promise.resolve({ ...paper, shadow: true, extra: 0 });
}

/** What a tag on a shelf is written with: its first line, and the smaller one under that. */
export const TAG_COLORS = { paper: "#fbf0d6", ink: "#3a2f28", under: "#8a5a3c" } as const;
/** One word, as large as it goes. */
function drawWord(context: CanvasRenderingContext2D, word: string, width: number, height: number): void {
  context.fillStyle = "#fbf0d6";
  context.fillRect(0, 0, width, height);
  context.fillStyle = "#c4473a";
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.font = `400 ${Math.round(height * 0.8)}px ${FONTS.hand}`;
  context.fillText(word, width / 2, height * 0.54, width * 0.92);
}
const TAG_PAPERS = ["#fbf0d6", "#fff3cf"] as const;
/** One side of a tag that has two: all of it is one piece of writing, as large as it goes. How large that is comes back. */
function drawFace(context: CanvasRenderingContext2D, { data }: ThingRecord, face: 0 | 1): number {
  const { width, height, edge } = TAG_PICTURE, { title, under } = tagOf(data)!;
  context.fillStyle = TAG_PAPERS[face];
  context.fillRect(0, 0, width, height);
  context.fillStyle = "#e0604f";
  context.fillRect(0, 0, width, edge);
  const { lines, size } = faceLines(face === 0 ? title : under, (text, size) => {
    context.font = `400 ${size}px ${FONTS.hand}`;
    return context.measureText(text).width;
  });
  context.fillStyle = TAG_COLORS.ink;
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.font = `400 ${size}px ${FONTS.hand}`;
  for (const [i, line] of lines.entries()) context.fillText(line, width / 2, (height + edge) / 2 + (i - (lines.length - 1) / 2) * size, width - edge);
  return size;
}
/** What is in the recording, on one side: what it says, and a smaller line under that. */
function drawTag(context: CanvasRenderingContext2D, { data }: ThingRecord, width: number, height: number): void {
  context.fillStyle = TAG_COLORS.paper;
  context.fillRect(0, 0, width, height);
  context.fillStyle = "#e0604f";
  context.fillRect(0, 0, width, 9);
  context.fillStyle = TAG_COLORS.ink;
  context.textAlign = "left";
  context.textBaseline = "middle";
  context.font = `400 57px ${FONTS.hand}`;
  const { title, under } = tagOf(data)!;
  context.fillText(title, 14, 43, width - 28);
  context.fillStyle = TAG_COLORS.under;
  context.font = `400 30px ${FONTS.hand}`;
  context.fillText(under, 14, 89, width - 28);
}
const CARD_PAPER = ["#fff3cf", "#ffe0dc", "#dff0ff", "#e3f3d3"] as const;
const DAY = { size: 118, least: 72 };
/** The day that a hall shows, without its year: that is on the arch. Null: nothing but the year. */
function dateOf({ data: { drawn, time } }: Hall): string | null {
  if (drawn) return drawn.card && drawn.card.replace(/ \d{4}$/, "");
  return new Date(time * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" });
}
/** On the entrance, beside its year. */
function drawDate(context: CanvasRenderingContext2D, hall: Hall, width: number, height: number): void {
  const day = dateOf(hall)!;
  context.fillStyle = CARD_PAPER[hall.index % CARD_PAPER.length]!;
  context.fillRect(0, 0, width, height);
  context.fillStyle = "#dcb975";
  context.fillRect(width / 2 - 62, 0, 124, 20);
  context.fillStyle = "#31508a";
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.font = `400 ${day.length > 14 ? DAY.least : DAY.size}px ${FONTS.hand}`;
  context.fillText(day, width / 2, 118, width - 32);
}

/** Drawn once, however many rides have them. */
const papers = new Map<"letter" | "envelope", Pick<Model, "parts">>();
/** Paper that stands against the back of the shelf. */
function paperModel(kind: "letter" | "envelope"): Pick<Model, "parts"> {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 340;
  const context = canvas.getContext("2d")!;
  context.fillStyle = kind === "envelope" ? "#d9a864" : "#fbefd9";
  context.fillRect(0, 0, 512, 340);
  context.strokeStyle = "rgba(70,45,20,.45)";
  context.lineWidth = 4;
  if (kind === "envelope") {
    context.fillStyle = "#f2bd3c";
    context.fillRect(380, 22, 108, 112);
    context.fillStyle = "#6e4900";
    context.font = `400 88px ${FONTS.hand}`;
    context.fillText("140", 384, 106, 100);
    context.fillStyle = TAG_COLORS.ink;
    context.font = `400 190px ${FONTS.hand}`;
    context.fillText("LUCÍA", 26, 300, 460);
    context.font = `400 88px ${FONTS.hand}`;
    context.fillText("from Ines", 28, 84, 330);
  } else {
    context.beginPath();
    context.moveTo(0, 0);
    context.lineTo(256, 190);
    context.lineTo(512, 0);
    context.stroke();
    // A heart, near enough, in crayon.
    context.fillStyle = "#d9483b";
    context.beginPath();
    context.moveTo(256, 240);
    context.bezierCurveTo(150, 170, 196, 110, 256, 158);
    context.bezierCurveTo(316, 110, 362, 170, 256, 240);
    context.fill();
  }
  const material = new THREE.MeshStandardMaterial({ map: canvasTexture(canvas), roughness: 0.92 });
  litByHalls(material);
  return { parts: [{ geometry: new THREE.BoxGeometry(0.42, 0.28, 0.012).rotateX(-0.22).translate(0, 0.14, 0), material }] };
}
