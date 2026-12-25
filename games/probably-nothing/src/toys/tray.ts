import * as THREE from "three";
import { Random, smoothstep } from "../engine/math.ts";
import { canvasTexture, FONTS } from "../engine/text.ts";
import { litByHalls } from "../world/hall-light.ts";
import { board, Label, PAINT, put, scrap, scrapWithPictures, Workbench } from "../world/workshop.ts";
import { Aloud, BeforeEyes, type Holding, type Spot } from "./before-eyes.ts";
import { type Mask, MASKS, type PlaythingId } from "./masks.ts";
import { type PaperTag, PaperTags, type TagPlace } from "./paper-tags.ts";
import { loadToy, TOY_SIZE, type ToyModel } from "./toy-model.ts";
import { type Toy, TOYS } from "./toys.ts";

/** What is written on it. Nowhere does it say how many there are, or that one is missing. */
export const ON_THE_TRAY = { shut: "Shut the chest", masks: "The masks", toys: "The toys", nothing: "Nothing yet. That's fine.", choose: "Take one out." } as const;

const SECONDS = { comes: 0.55, turnsOver: 0.4 };
const PIXELS = 900;
/** Of a place on the tray, how much a toy takes up. */
const FILLS = 0.78;
type Side = "toys" | "masks";

export interface TrayLayout {
  tray: Spot & { width: number; height: number };
  /** One for each that is there, in the order they were given: never a place for one that isn't. */
  places: readonly (Spot & { size: number })[];
  words: TagPlace;
  tags: readonly TagPlace[];
}
/** In heights of the picture, from its middle. A few are big, and many still fit under a finger. */
export function trayLayout(aspect: number, count: number): TrayLayout {
  const isTall = aspect < 0.8;
  const width = isTall ? Math.min(aspect * 0.95, 0.62) : Math.min(aspect * 0.92, 1.56);
  const tray = { x: 0, y: isTall ? 0.055 : 0.07, width, height: isTall ? 0.81 : 0.78 };
  const [wide, high] = [width - 0.05, tray.height - 0.13];
  let best = { across: 1, size: 0 };
  for (let across = 1; across <= Math.max(1, count); across++) {
    const size = Math.min(wide / across, high / Math.ceil(count / across), 0.34);
    if (size > best.size + 1e-6) best = { across, size };
  }
  const { across, size } = best;
  const rows = Math.ceil(count / across);
  const apart = { x: Math.min(wide / across, size * 1.25), y: Math.min(high / Math.max(1, rows), size * 1.2) };
  const middle = tray.y + 0.035;
  const places = Array.from({ length: count }, (_, i) => {
    const row = Math.floor(i / across);
    const inRow = Math.min(across, count - row * across);
    return { x: ((i % across) - (inRow - 1) / 2) * apart.x, y: middle + ((rows - 1) / 2 - row) * apart.y, size };
  });
  const [first, second] = isTall ? [width * 0.5, width * 0.4] : [0.42, 0.32];
  return {
    tray, places, words: { x: 0, y: tray.y - tray.height / 2 + 0.052, width: width * 0.8, height: 0.066, letters: 0.042 },
    tags: [{ x: -second / 2 - 0.008, y: -0.435, width: first, height: 0.08, letters: 0.042 }, { x: first / 2 + 0.008, y: -0.435, width: second, height: 0.072, letters: 0.036 }],
  };
}

interface Lying {
  toy: Toy | Mask;
  model: ToyModel;
  middle: THREE.Vector3;
  place: Spot & { size: number };
  holder: THREE.Group;
  lifted: number;
}

/** The tray out of the toy chest, held up to choose from. Each toy that has been found lies in a hole of its own shape. */
export class ToyTray {
  /** Told when one is taken out. It stays out until `putBack`. */
  onTake: ((toy: Toy | Mask, model: ToyModel, home: () => THREE.Matrix4) => void) | null = null;
  private readonly holding: Holding;
  private readonly before: BeforeEyes;
  private readonly isStill: boolean;
  /** Both sides, in their order. */
  private readonly toys: Record<Side, readonly (Toy | Mask)[]>;
  private readonly models = new Map<PlaythingId, ToyModel>();
  private readonly tags: PaperTags;
  private readonly aloud = new Aloud();
  private readonly tray = new THREE.Group();
  private side: Side = "toys";
  private lying: Lying[] = [];
  private holes: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial> | null = null;
  private box: THREE.Group | null = null;
  private words: Label | null = null;
  private written = "";
  private outside: PlaythingId | null = null;
  private pressing: Lying | null = null;
  private age = 0;
  /** When a toy last asked where it lies, which it does only on its way out and back. */
  private flewAt = 0;
  private lowered = 0;
  private goingFor: number | null = null;
  private turningFor = 0;
  private isMaking = false;
  private isDisposed = false;

  constructor({ holding, found }: { holding: Holding; found: ReadonlySet<PlaythingId> }) {
    this.holding = holding;
    this.isStill = holding.gfx.reducedMotion;
    this.before = new BeforeEyes(holding);
    this.before.group.add(this.tray);
    const has = ({ id, isOn }: Toy | Mask) => isOn && found.has(id);
    this.toys = { toys: TOYS.filter(has), masks: MASKS.filter(has) };
    if (this.toys.toys.length === 0 && this.toys.masks.length > 0) this.side = "masks";
    this.tags = new PaperTags({ before: this.before, input: holding.input, audio: holding.audio, isStill: this.isStill, about: "The toy chest" });
    holding.audio.creak(0.6);
    void this.layOut();
  }

  /** Fetches what lies on this side, and cuts the holes for it. */
  private async layOut(): Promise<void> {
    if (this.isMaking) return;
    this.isMaking = true;
    const { side, before: { aspect } } = this;
    const toys = this.toys[side];
    const layout = trayLayout(aspect, toys.length);
    const models = await Promise.all(toys.map(async ({ id }) => this.models.get(id) ?? (await loadToy(id, this.isStill))));
    const { width, height, x, y } = layout.tray;
    const bench = new Workbench("tray").add("card", put(board(width, height, 0.02, 0.008), 0, 0, -0.035));
    for (const end of [-1, 1]) {
      bench.add("paint", put(board(width + 0.03, 0.024, 0.075, 0.01), 0, (end * height) / 2, 0), side === "toys" ? PAINT.green : PAINT.yellow, 0.7);
      bench.add("paint", put(board(0.024, height, 0.075, 0.01), (end * width) / 2, 0, 0), side === "toys" ? PAINT.green : PAINT.yellow, 0.7);
    }
    const box = await bench.glue();
    if (this.isDisposed) {
      scrap(box);
      for (const { group } of models) scrapWithPictures(group);
      return;
    }
    this.clear();
    this.isMaking = false;
    this.tray.position.set(x, y, 0);
    const holes = document.createElement("canvas");
    [holes.width, holes.height] = [Math.round(width * PIXELS), Math.round(height * PIXELS)];
    const context = holes.getContext("2d")!;
    this.lying = toys.map((toy, i) => {
      const model = models[i]!;
      this.models.set(toy.id, model);
      // Some are a toy and a mask, and lay on the other side a moment ago.
      model.group.removeFromParent();
      model.group.position.setScalar(0);
      model.group.quaternion.identity();
      model.group.scale.setScalar(1);
      const middle = new THREE.Box3().setFromObject(model.group).getCenter(new THREE.Vector3());
      const seat = layout.places[i]!;
      const place = { x: seat.x - x, y: seat.y - y, size: seat.size * FILLS };
      cutHole(context, model.group, middle, { x: (place.x + width / 2) * PIXELS, y: (height / 2 - place.y) * PIXELS, scale: (place.size / TOY_SIZE) * PIXELS }, toy.id);
      const holder = new THREE.Group();
      holder.add(model.group);
      this.tray.add(holder);
      return { toy, model, middle, place, holder, lifted: 0 };
    });
    const map = canvasTexture(holes);
    const material = new THREE.MeshStandardMaterial({ map, transparent: true, roughness: 0.95, envMapIntensity: 0.3 });
    litByHalls(material);
    this.holes = new THREE.Mesh(new THREE.PlaneGeometry(width, height), material);
    this.holes.position.z = -0.0235;
    this.box = box;
    const { words } = layout;
    this.words = new Label([], words.width, words.height, { background: "#f6e6bf", ink: "#33271d" }, 0.35);
    this.words.mesh.position.set(words.x - x, words.y - y, -0.02);
    this.tray.add(box, this.holes, this.words.mesh);
    this.write(toys.length ? ON_THE_TRAY.choose : ON_THE_TRAY.nothing);
    this.hangTags(layout);
    this.aloud.say(toys.length ? `${side === "toys" ? ON_THE_TRAY.toys : ON_THE_TRAY.masks}: ${toys.map(({ name }) => name).join(", ")}.` : ON_THE_TRAY.nothing);
  }
  private clear(): void {
    if (this.holes) {
      this.holes.material.map?.dispose();
      this.holes.material.dispose();
      this.holes.geometry.dispose();
    }
    if (this.box) scrap(this.box);
    this.words?.dispose();
    this.tray.clear();
    this.lying = [];
    this.written = "";
  }
  private hangTags(layout: TrayLayout): void {
    const other: Side = this.side === "toys" ? "masks" : "toys";
    const [first, second] = layout.tags as [TagPlace, TagPlace];
    const hasOther = this.toys[other].length > 0;
    const isTurnable = hasOther ? [{ text: ON_THE_TRAY[other], at: second, press: () => this.turnOver(other) }] : [];
    // Each toy can be tabbed to as well. Its button lies under it, and is never seen.
    const taking = this.lying.map((lying): PaperTag => ({ text: lying.toy.name, at: { x: lying.place.x + layout.tray.x, y: lying.place.y + layout.tray.y, width: lying.place.size, height: lying.place.size, letters: 0.01 }, isHidden: true, press: () => this.take(lying) }));
    this.tags.hang([{ text: ON_THE_TRAY.shut, at: hasOther ? first : { ...first, x: 0 }, isFirst: true, press: () => this.putAway() }, ...isTurnable, ...taking]);
  }
  private write(text: string): void {
    if (text === this.written) return;
    this.written = text;
    this.words?.write([{ text, size: 40, font: FONTS.hand, weight: 400 }]);
  }
  private turnOver(to: Side): void {
    if (this.isMaking) return;
    this.side = to;
    this.turningFor = SECONDS.turnsOver;
    this.holding.audio.creak(0.5);
    void this.layOut();
  }
  private take(lying: Lying): void {
    if (this.outside || this.goingFor !== null || !this.onTake) return;
    this.outside = lying.toy.id;
    this.flewAt = this.age;
    this.tags.hang([]);
    this.write("");
    this.onTake(lying.toy, lying.model, () => this.homeOf(lying));
  }
  /** Where it lies, in the space of the scene. */
  private homeOf({ holder, middle }: Lying): THREE.Matrix4 {
    this.flewAt = this.age;
    holder.updateWorldMatrix(true, false);
    return holder.matrixWorld.clone().multiply(new THREE.Matrix4().makeTranslation(middle.clone().negate()));
  }
  /** The one that was taken out lies in its hole again. */
  putBack(): void {
    const lying = this.lying.find(({ toy }) => toy.id === this.outside);
    this.outside = null;
    lying?.holder.add(lying.model.group);
    this.write(ON_THE_TRAY.choose);
    this.hangTags(trayLayout(this.before.aspect, this.lying.length));
    this.holding.audio.tock(1);
  }

  putAway(): void {
    if (this.goingFor !== null) return;
    this.goingFor = 0;
    this.holding.audio.thump(0.5);
  }
  get isGone(): boolean {
    return this.goingFor !== null && this.goingFor >= (this.isStill ? 0 : SECONDS.comes);
  }
  /** Once the eyes are where they will look from. While a toy is out, only its own hand listens. */
  update(dt: number): void {
    const { before, holding: { input }, isStill } = this;
    before.update();
    this.age += dt;
    this.turningFor = Math.max(0, this.turningFor - dt);
    if (this.goingFor !== null) this.goingFor += dt;
    const isListening = this.outside === null && this.goingFor === null;
    if (isListening) {
      this.tags.update(dt);
      if (input.justPressed("pause")) this.putAway();
    }
    const hidden = isStill ? 0 : 1 - smoothstep(0, 1, this.age / SECONDS.comes) + (this.goingFor === null ? 0 : smoothstep(0, 1, this.goingFor / SECONDS.comes));
    // It goes down out of the way of what was taken out, and comes up again to meet it.
    const goal = Number(this.outside !== null && this.age - this.flewAt > 0.1);
    this.lowered = THREE.MathUtils.lerp(this.lowered, goal, isStill ? 1 : 1 - Math.exp(-dt * 9));
    this.tray.position.y = trayLayout(before.aspect, 0).tray.y - Math.max(hidden, this.lowered) * 1.2;
    this.tray.rotation.set(-0.16 - hidden * 0.7, isStill ? 0 : (this.turningFor / SECONDS.turnsOver) * 1.4, 0);
    const under = isListening ? this.under() : null;
    if (isListening && this.lying.length) this.write(under ? under.toy.name : ON_THE_TRAY.choose);
    for (const [i, lying] of this.lying.entries()) {
      const { place, holder, middle, model, toy } = lying;
      if (toy.id === this.outside) lying.lifted = 0;
      const isUnder = lying === under;
      lying.lifted = isStill ? Number(isUnder) : THREE.MathUtils.lerp(lying.lifted, Number(isUnder), 1 - Math.exp(-dt * 14));
      const scale = (place.size / TOY_SIZE) * (1 + lying.lifted * 0.14);
      holder.scale.setScalar(scale);
      // Half sunk in, until somebody points at it.
      holder.position.set(place.x, place.y, 0.012 + lying.lifted * 0.05);
      holder.rotation.set(0.08, isStill ? 0 : Math.sin(this.age * 3.1 + i) * 0.35 * lying.lifted, isStill ? 0 : Math.sin(this.age * 6.2 + i) * 0.05 * lying.lifted);
      if (toy.id === this.outside) continue;
      model.group.position.copy(middle).negate();
      if (isUnder) model.update?.(dt);
    }
  }
  private under(): Lying | null {
    const { tabbedTo } = this.tags;
    if (tabbedTo) return this.lying.find(({ toy }) => toy.name === tabbedTo) ?? null;
    const { x, y } = this.before.pointer;
    const { byTouch, held } = this.holding.input;
    if (byTouch && !held.has("press")) return this.pressing;
    const { position } = this.tray;
    this.pressing = this.lying.find(({ place }) => Math.abs(x - place.x - position.x) < place.size * 0.56 && Math.abs(y - place.y - position.y) < place.size * 0.56) ?? null;
    return this.pressing;
  }
  dispose(): void {
    this.isDisposed = true;
    this.clear();
    for (const { group } of this.models.values()) scrapWithPictures(group);
    this.tags.dispose();
    this.aloud.dispose();
    this.before.dispose();
  }
}

/** The shape of a toy, seen from its front, as somebody cuts it out of cardboard: a bit too big, and not quite straight. */
function cutHole(context: CanvasRenderingContext2D, group: THREE.Group, middle: THREE.Vector3, { x, y, scale }: { x: number; y: number; scale: number }, seed: string): void {
  const random = new Random(seed);
  group.updateMatrixWorld(true);
  const corner = new THREE.Vector3();
  const path = new Path2D();
  group.traverse((node) => {
    if (!(node instanceof THREE.Mesh)) return;
    const { index } = node.geometry;
    const position = node.geometry.getAttribute("position");
    const count = index?.count ?? position.count;
    for (let i = 0; i < count; i++) {
      corner.fromBufferAttribute(position, index ? index.getX(i) : i).applyMatrix4(node.matrixWorld).sub(middle);
      path[i % 3 ? "lineTo" : "moveTo"](x + corner.x * scale, y - corner.y * scale);
      if (i % 3 === 2) path.closePath();
    }
  });
  context.lineJoin = "round";
  // Paper torn a little at the rim, the hole, and the shadow that its upper edge throws into it.
  for (const [color, grown, down] of [["#fff3d6", 30, 0], ["#7d5430", 22, 0], ["#a5713f", 17, 5 + random.next() * 2]] as const) {
    context.save();
    context.translate(0, down);
    context.fillStyle = context.strokeStyle = color;
    context.lineWidth = grown;
    context.stroke(path);
    context.fill(path);
    context.restore();
  }
}
