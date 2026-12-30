import * as THREE from "three";
import { flutter, stringLift } from "../life/air.ts";
import type { LevelBlock, Target } from "../../shared/types.ts";
import { ATLAS_SIDE, portraitAtlas } from "../engine/jpeg.ts";
import { approach, clamp, Random } from "../engine/math.ts";
import { canvasTexture, FONTS } from "../engine/text.ts";
import type { Solid } from "../play/physics.ts";
import { Crowd, type Model } from "./assets.ts";
import { setHallBounce } from "./bounce.ts";
import { Cards } from "./cards.ts";
import { hallLamps, HALL_LENGTH, LAMP_HEIGHT, litByHalls } from "./hall-light.ts";
import { HallPaint } from "./hall-paint.ts";
import { type BuiltIn, type Bay, BAYS, bayZ, HallPlan, isAmong, type Opening, poseMatrix, SCENE_BAYS, SHELF_TOPS, SHELF_X, TAG, tagBefore } from "./hall-plan.ts";
import { scrapWithPictures } from "./workshop.ts";
import { isJokeThing, JOKE_THINGS } from "./joke-things.ts";
import { JOKE_TOYS, type JokeToy } from "./joke-toys.ts";
import { STYLES, type Style, type StyleId, type Thing, THINGS } from "./looks.ts";
import { tagOf } from "./tag-label.ts";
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
  tag: THREE.Matrix4;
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
  /** Its walls are somewhere else: a set piece has built its own. */
  open: boolean;
  /** Something is going to happen here: see `Tunnel.claim`. */
  claimed: boolean;
  /** Somebody walks beside the track. */
  walked: boolean;
}
/** What a hall is made of, until something about it changes. */
interface Built {
  plan: HallPlan;
  /** What it was built for: `open`, `claimed` and its notes. */
  key: string;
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
  /** What it was built for when it was last drawn. Somebody may have asked for its holes since, and had it built again. */
  private readonly drawnFor = new Map<Hall, string>();
  private readonly pins = new Map<Hall, Pinned[]>();
  private readonly builtIn = new Map<Hall, (BuiltIn & { side: -1 | 1 })[]>();
  private readonly crowds = new Map<PartId | Thing, Crowd>();
  /** What is drawn of a part from where nobody can tell the difference. */
  private readonly farCrowds = new Map<PartId | Thing, Crowd>();
  private readonly loading = new Map<PartId | Thing, Promise<void>>();
  private readonly frames = new Map<"frame" | "picture", Crowd>();
  private readonly tags: Cards<ThingRecord>;
  private readonly dates: Cards<Hall>;
  private readonly stringColor = new THREE.Color(0, 0, 0);
  private first = -99;
  /** Halls that are kept behind the wagon. */
  private behind = BEHIND.usual;
  private changed = true;
  private disposed = false;
  /** What the pictures in the frames are drawn on, made for this line alone. */
  private portraits: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial> | null = null;
  private time = 0;
  onLit: ((hall: Hall) => void) | null = null;
  /** Moves every piece of the halls, every frame, while they come down. What it gets is where a piece belongs, and is not to be written on. `key` is the same for the same piece every time, and no other piece has it. Nothing puts them up again but another ride. */
  falls: ((matrix: THREE.Matrix4, piece: Piece, key: number) => THREE.Matrix4) | null = null;
  /** What is written on every tag and every date, in place of what they say. */
  private everySign: string | null = null;

  /** `scenes`: on which sides of a hall something is played. No shelf, picture or note stands in front of it. `noted`: halls that a note will be pinned in, which has the best place there, or the bay that is given for it. */
  static async load(blocks: LevelBlock[], styleId: StyleId, sunny: -1 | 1, scenes: ReadonlyMap<number, readonly (-1 | 1)[]> = new Map(), noted: ReadonlyMap<number, number | undefined> = new Map()): Promise<Tunnel> {
    // Everything with writing on it is drawn once, so its letters have to be there.
    await document.fonts.load(`400 40px ${FONTS.hand}`);
    const tunnel = new Tunnel(blocks, STYLES[styleId], sunny, scenes, noted);
    const { walls, floor } = tunnel.style.bounce;
    await Promise.all([setHallBounce(new THREE.Color(walls), new THREE.Color(floor)), tunnel.loadAll()]);
    return tunnel;
  }

  private readonly sunny: -1 | 1;
  private readonly scenes: ReadonlyMap<number, readonly (-1 | 1)[]>;
  private readonly noted: ReadonlyMap<number, number | undefined>;
  private constructor(blocks: LevelBlock[], style: Style, sunny: -1 | 1, scenes: ReadonlyMap<number, readonly (-1 | 1)[]>, noted: ReadonlyMap<number, number | undefined>) {
    this.noted = noted;
    this.sunny = sunny;
    this.scenes = scenes;
    this.style = style;
    this.length = blocks.length;
    for (const color of style.strings.colors) this.stringColor.add(new THREE.Color(color));
    this.stringColor.multiplyScalar(1 / style.strings.colors.length);
    this.tags = new Cards({ pixels: [340, 112], size: [TAG.width, TAG.height], columns: 6, rows: 13 }, (context, record, width, height) => (this.everySign ? drawWord(context, this.everySign, width, height) : drawTag(context, record, width, height)));
    this.dates = new Cards({ pixels: [512, 224], size: [1.12, 0.49], columns: 2, rows: 6 }, (context, hall, width, height) => (this.everySign ? drawWord(context, this.everySign, width, height) : drawDate(context, hall, width, height)));
    [this.tags.crowd.group.name, this.dates.crowd.group.name] = ["tags", "dates"];
    this.group.add(this.tags.crowd.group, this.dates.crowd.group);
    for (const [index, data] of blocks.entries()) this.addHall(data, index);
    this.entrance = { ...this.newHall(blocks[0]!, -1), claimed: true };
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
        const crowd = new Crowd(loaded, 32, loaded.shadow, loaded.extra);
        for (const mesh of crowd.meshes) mesh.receiveShadow = true;
        if (this.disposed) return crowd.dispose();
        this.crowds.set(kind, crowd);
        crowd.group.name = nameOf(kind);
        this.group.add(crowd.group);
        const [{ geometry, material }] = loaded.parts as [(typeof loaded.parts)[number]];
        const plain = plainBlock(geometry);
        if (plain) {
          const farCrowd = new Crowd({ parts: [{ geometry: plain, material }] }, 32, loaded.shadow, loaded.extra);
          this.farCrowds.set(kind, farCrowd);
          farCrowd.group.name = `${nameOf(kind)}, far off`;
          this.group.add(farCrowd.group);
        }
        this.changed = true;
      });
      this.loading.set(kind, entry);
    }
    return entry;
  }
  private async loadFrames(): Promise<void> {
    const frame = await loadPart("pictureFrame");
    if (this.disposed) return;
    this.portraits = new THREE.Mesh(new THREE.PlaneGeometry(0.42, 0.52), new THREE.MeshStandardMaterial({ map: portraitAtlas(), roughness: 0.85 }));
    const { geometry, material } = this.portraits;
    litByHalls(material);
    this.frames.set("frame", new Crowd(frame, 32));
    this.frames.set("picture", new Crowd({ parts: [{ geometry, material: fromAtlas(material) }] }, 32, false, 4));
    for (const [name, crowd] of this.frames) {
      crowd.group.name = name;
      this.group.add(crowd.group);
    }
  }

  private newHall(data: LevelBlock, index: number): Hall {
    return { data, index, records: [], readCount: 0, lit: false, powered: true, since: 0, level: 0, goal: 0, color: new THREE.Color(this.style.lamp), bright: 1, paint: new HallPaint(), open: false, claimed: false, walked: false };
  }
  addHall(data: LevelBlock, index = this.halls.length): Hall {
    const random = new Random(`${data.hash}shelves`);
    const { style } = this;
    const hall = this.newHall(data, index);
    const kept = style.keptBays(index);
    const cleared = this.clearedIn(index);
    let bays = random.shuffle(Array.from({ length: BAYS * 2 }, (_, slot): Bay => ({ side: slot % 2 ? 1 : -1, bay: slot >> 1 })).filter((bay) => !isAmong([...cleared, ...kept], bay)));
    const targets = data.targets.slice(0, Math.min(MOST_RECORDS, bays.length - (kept.length > 0 || this.scenes.has(index) ? 1 : SPARE_BAYS)));
    if (this.noted.has(index)) bays = bays.filter((bay) => !isAmong(this.noteBays(index).slice(0, 1), bay));
    // The arch is in front of the first bay, so nothing that is written goes there as long as there is another one.
    bays.sort((one, other) => Number(one.bay === 0) - Number(other.bay === 0));
    const before = this.halls[index - 1]?.records.filter(({ data }) => tagOf(data)).map(({ bay }) => bay) ?? [];
    const tagged: Bay[] = [];
    for (const target of targets) {
      // Tags of two neighbours are before each other, and too close together for a finger. So is one at nearly the same place in the hall before.
      const isClear = (bay: Bay) => [...before, ...tagged].every((other) => other.side !== bay.side || Math.abs(other.bay - bay.bay) > 1);
      // What is played at one side, and the shops of the street, would stand before it.
      const isBesideScene = ({ side }: Bay) => this.scenes.get(index)?.includes(side) === true;
      const isInFront = (bay: Bay) => bay.bay !== 0 && isClear(bay);
      const place = bays.find((bay) => isInFront(bay) && !isBesideScene(bay)) ?? bays.find((bay) => bay.bay !== 0 && !isBesideScene(bay)) ?? bays.find(isInFront) ?? bays[0]!;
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
    return all.filter((bay) => !isAmong([...this.clearedIn(hall), ...this.style.keptBays(hall)], bay));
  }
  /** Where a hall gets no shelf, picture or note. */
  private clearedIn(hall: number): Bay[] {
    return [...this.style.clearBays.flatMap((bay): Bay[] => [{ side: -1, bay }, { side: 1, bay }]), ...(this.scenes.get(hall) ?? []).flatMap((side) => SCENE_BAYS.map((bay): Bay => ({ side, bay })))];
  }
  private record(data: Target, hall: Hall, bay: Bay, random: Random): ThingRecord {
    const { side } = bay;
    const z = -(hall.index * HALL_LENGTH) - bayZ(bay.bay);
    const facing = (-side * Math.PI) / 2;
    const common = { data, hall: hall.index, bay, picture: random.int(0, ATLAS_SIDE ** 2 - 1), progress: 0, read: false, cold: false };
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
    this.changed = true;
  }

  /** Keeps the floor beside the track clear, 1.6 m to either side, from one hall up to and including another. */
  claim(from: number, to = from): void {
    for (const hall of this.halls.slice(from, to + 1)) hall.claimed = true;
  }
  /** Keeps the floor of these halls clear, for whoever walks or stands there. */
  walk(halls: readonly number[]): void {
    for (const index of halls) this.halls[index]!.walked = true;
  }
  /** Opens the wall for the front of something that is built into it: see `HallPlan.buildIn`. */
  async buildIn(index: number, side: -1 | 1, place: BuiltIn): Promise<void> {
    await this.load("board");
    const hall = this.halls[index]!;
    this.builtIn.set(hall, [...(this.builtIn.get(hall) ?? []), { ...place, side }]);
    this.changed = true;
  }
  /** Where notes stand beside the line in a hall. */
  notesIn(hall: number): Bay[] {
    return (this.pins.get(this.halls[hall]!) ?? []).map(({ bay }) => bay);
  }

  private keyOf(hall: Hall): string {
    return `${hall.open} ${hall.claimed} ${hall.walked} ${this.pins.get(hall)?.length ?? 0} ${this.builtIn.get(hall)?.length ?? 0}`;
  }
  private build(hall: Hall): HallPlan {
    const pinned = this.pins.get(hall) ?? [];
    const key = this.keyOf(hall);
    const before = this.built.get(hall);
    if (before?.key === key) return before.plan;
    const { style } = this;
    const taken = [...pinned.map(({ bay }) => bay), ...hall.records.filter(({ thing }) => !thing).map(({ bay }) => bay), ...this.clearedIn(hall.index)];
    const index = hall === this.entrance ? BUILT_LIKE : hall.index;
    const plan = new HallPlan({ data: hall.data, index, startsAnotherYear: hall === this.entrance || startsAnotherYear(this.halls.map(({ data }) => data), index), along: hall === this.entrance ? 0 : clamp(index / Math.max(1, this.length - 1), 0, 1), open: hall.open, quiet: index >= style.quietFrom, claimed: hall.claimed, walked: hall.walked, scenes: this.scenes.get(hall.index) ?? [], sunny: this.sunny, shelved: hall.records.filter(({ thing }) => thing).map(({ bay, data, position }) => (tagOf(data) ? bay : { ...bay, free: position.y > SHELF_TOPS[2] ? 1 : 2 })), kept: hall === this.entrance ? [] : style.keptBays(index), taken }, style);
    style.build(plan);
    for (const { side, ...place } of this.builtIn.get(hall) ?? []) plan.buildIn(place, side, style.bounce.walls, (part) => this.boxOf(part));
    for (const { bay } of pinned) plan.put("lollyStick", bay.side * NOTE.x, 0, bayZ(bay.bay), { turn: -bay.side * NOTE.turn });
    if (hall === this.entrance) plan.move(HALL_LENGTH * (BUILT_LIKE + 1));
    this.built.set(hall, { plan, key });
    return plan;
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
    if (first !== this.first || this.changed || this.falls || this.visible.some((hall) => this.drawnFor.get(hall) !== this.keyOf(hall))) {
      this.first = first;
      this.changed = false;
      this.arrange();
    }
    this.shine();
  }

  private get visible(): Hall[] {
    const entrance = this.first < 0 ? [this.entrance] : [];
    return [...entrance, ...this.halls.slice(Math.max(0, this.first), Math.max(0, this.first + this.behind + AHEAD + 1))];
  }

  /** Puts everything where it belongs. Runs when a hall comes into sight. */
  private arrange(): void {
    const at = this.whereItIs;
    const halls = this.visible;
    const shown = new Set(halls);
    const crowds = [...this.crowds.values(), ...this.farCrowds.values(), ...this.frames.values()];
    for (const crowd of crowds) crowd.begin();
    this.tags.begin(halls.flatMap((hall) => hall.records.filter(({ data }) => tagOf(data))));
    this.dates.begin(halls.filter((hall) => this.hasDate(hall)));
    this.door!.visible = halls.includes(this.entrance);
    for (const [hall, pinned] of this.pins)
      for (const [i, { mesh }] of pinned.entries()) {
        mesh.visible = shown.has(hall);
        if (!this.falls || !mesh.visible) continue;
        mesh.matrixAutoUpdate = false;
        mesh.matrix.copy(at(noteMatrix.compose(mesh.position, mesh.quaternion, mesh.scale), "tag", hall, PLACES.notes + i));
      }
    const isInLamplight = ({ index }: Hall) => index >= this.first + this.behind - 1 && index <= this.first + this.behind + IN_LAMPLIGHT;
    const far = halls.filter((hall) => !isInLamplight(hall));
    const firstInShade = far.find(({ index }) => index > this.first + this.behind + IN_SUNLIGHT);
    for (const hall of [...halls.filter(isInLamplight), ...far]) {
      if (hall === far[0]) for (const crowd of crowds) crowd.endOfLamplight();
      if (hall === firstInShade) for (const crowd of crowds) crowd.endOfSunlight();
      this.drawnFor.set(hall, this.keyOf(hall));
      for (const [i, { part, matrix, color, extra, isOnlyInk }] of this.build(hall).placed.entries()) {
        const crowd = (far.includes(hall) && this.farCrowds.get(part)) || this.crowds.get(part);
        if (crowd) crowd.add(at(matrix, isOnlyInk ? "ink" : part, hall, PLACES.built + i), color, extra);
        else void this.load(part);
      }
      for (const [i, record] of hall.records.entries()) {
        if (tagOf(record.data)) this.tags.add(record, at(record.tag, "tag", hall, recordAt(i, "tag")));
        if (record.thing) {
          const crowd = this.crowds.get(record.thing);
          if (crowd) crowd.add(at(record.matrix, "thing", hall, recordAt(i, "thing")), record.color, NO_PRINT);
          else void this.load(record.thing);
          continue;
        }
        const { side } = record.bay;
        const { x, y, z } = record.position;
        this.frames.get("frame")?.add(at(record.matrix, "thing", hall, recordAt(i, "thing")));
        this.frames.get("picture")?.add(at(poseMatrix(x - side * 0.045, y, z, { turn: (-side * Math.PI) / 2, size: 1.1 }), "thing", hall, recordAt(i, "picture")), undefined, [(record.picture % ATLAS_SIDE) / ATLAS_SIDE, Math.floor(record.picture / ATLAS_SIDE) / ATLAS_SIDE, 1 / ATLAS_SIDE, 1 / ATLAS_SIDE]);
      }
      if (!this.hasDate(hall)) continue;
      const { x, y, z } = this.dateAt(hall.index);
      this.dates.add(hall, at(poseMatrix(x, y, z, { lean: ((hall.index * 7) % 5) * 0.03 - 0.06, turn: -this.style.dateSide * 0.12 }), "date", hall, PLACES.date));
    }
    for (const crowd of crowds) crowd.end();
    this.tags.end();
    this.dates.end();
  }

  private readonly whereItIs = (matrix: THREE.Matrix4, piece: Piece, hall: Hall, place: number): THREE.Matrix4 => this.falls?.(matrix, piece, hall.index * PLACES.each + place) ?? matrix;

  /** How bright everything that gives light is, every frame. */
  private shine(): void {
    const at = this.whereItIs;
    const [bulbs, lamps, tagBulbs] = [this.crowds.get("bulb"), this.crowds.get("lampBulb"), this.crowds.get("tagBulb")];
    const { strings, brightness } = this.style;
    for (const crowd of [bulbs, lamps, tagBulbs]) crowd?.begin();
    for (const hall of this.visible) {
      const isCold = hall.color.getHex() === COLD.getHex();
      const { bulbs: strung, sunshine } = this.built.get(hall)?.plan ?? this.build(hall);
      const waiting = !hall.powered ? 0 : sunshine === "blazing" ? strings.waiting : STRINGS_BESIDE_BEAM;
      const candela = waiting + (Math.max(strings.lit, waiting) - waiting) * hall.level * (isCold ? 0.4 : 1);
      const { paint } = hall;
      const inPaint = (color: THREE.Color, takes = BULBS_TAKE_PAINT): THREE.Color => glow.copy(color).lerp(paint.color, paint.amount * takes);
      hallLamps.setPaint(hall.index, paint.color, paint.amount);
      const level = Math.max(hall.level, paint.lampLevel);
      hallLamps.set(hall.index, inPaint(hall.color, LIGHT_TAKES_PAINT), level * brightness * LAMPLIGHT);
      hallLamps.setFairyLights(hall.index, inPaint(isCold ? COLD : this.stringColor, LIGHT_TAKES_PAINT), candela * LAMPLIGHT);
      for (const [i, bulb] of strung.entries()) {
        const flicker = isStill() ? 0.94 : 0.94 + 0.06 * Math.sin(this.time * (1.3 + (i % 5) * 0.4) + i * 2.4);
        bulbs?.add(at(lampMatrix.copy(bulb.matrix).setPosition(bulbAt.setFromMatrixPosition(bulb.matrix).setY(bulbAt.y + stringLift(bulbAt.z))), "bulb", hall, PLACES.bulbs + i), inPaint(isCold ? COLD : bulb.color).multiplyScalar(0.04 + candela * BULB_GLOW * flicker));
      }
      // The hall's light comes from here, whether or not somebody has bumped into the shade.
      lamps?.add(at(lampMatrix.makeTranslation(0, LAMP_HEIGHT - 0.01, -(hall.index + 0.5) * HALL_LENGTH), "lampBulb", hall, PLACES.lamp), inPaint(hall.color).multiplyScalar(0.05 + level * LAMP_GLOW));
      for (const [i, { data, bulb, read, cold }] of hall.records.entries()) if (tagOf(data)) tagBulbs?.add(at(bulb, "tagBulb", hall, recordAt(i, "bulb")), read ? READ : cold ? TAKEN : UNREAD);
    }
    for (const crowd of [bulbs, lamps, tagBulbs]) crowd?.end();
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
const NOTE = { x: 1.8, top: 2.4, turn: 0.42 };
const NO_PRINT = [-1, 0.2] as const;
const glow = new THREE.Color();
const bulbAt = new THREE.Vector3();
const noteMatrix = new THREE.Matrix4();
const lampMatrix = new THREE.Matrix4();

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

const INK = "#3a2f28";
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
/** On the shelf: what it says, and a smaller line under that. */
function drawTag(context: CanvasRenderingContext2D, { data }: ThingRecord, width: number, height: number): void {
  context.fillStyle = "#fbf0d6";
  context.fillRect(0, 0, width, height);
  context.fillStyle = "#e0604f";
  context.fillRect(0, 0, width, 9);
  context.fillStyle = INK;
  context.textAlign = "left";
  context.textBaseline = "middle";
  context.font = `400 57px ${FONTS.hand}`;
  const { title, under } = tagOf(data)!;
  context.fillText(title, 14, 43, width - 28);
  context.fillStyle = "#8a5a3c";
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
    context.fillStyle = "#7a5200";
    context.font = `400 84px ${FONTS.hand}`;
    context.fillText("140", 384, 106, 100);
    context.fillStyle = INK;
    context.font = `400 190px ${FONTS.hand}`;
    context.fillText("LUCÍA", 26, 300, 460);
    context.font = `400 84px ${FONTS.hand}`;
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
