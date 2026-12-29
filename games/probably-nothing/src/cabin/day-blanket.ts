import * as THREE from "three";
import { approach, clamp, lerp, smoothstep } from "../engine/math.ts";
import { FONTS } from "../engine/text.ts";
import type { Services } from "../services.ts";
import { BLANKET } from "../story/blanket-lines.ts";
import { DAY_PAGE, daysSince, inWords, loadDay, signsFor, wasHard } from "../together/any-day.ts";
import { type Blanket, cornerOf, dayFurther, dayNear, endsOf, lastDay, type Place, placeAt, placeOf, ROWS, sizeOf, stripsOf, unfinished, WEEK, yearOf } from "../together/blanket.ts";
import { bestFactOf } from "../together/day-fact.ts";
import { blanketCloth, type Cloth, hangingWool, PATCH, YARN } from "../world/blanket-cloth.ts";
import { cueCardLayout } from "../world/cue-card.ts";
import { wrap } from "../world/screen.ts";
import { board, cord, Label, PAINT, plain, put, roundedShape, scrap, turned, Workbench } from "../world/workshop.ts";
import { paperMaterial } from "./indexer-toy-parts.ts";

/** Metres. */
const WIDTH = 2.1;
/** Its middle is this far above the floor. */
const HANGS_AT = 1.36;
const OFF_THE_WALL = 0.05;
const POLE = 1.13;
/** Pegs along its upper edge. */
const PEGS = 7;
/** Seconds to turn round, and to come close. */
const TURNS_IN = 0.7;
const COMES_IN = 0.5;
/** From the eye to all of it, and how the eye looks at one strip. */
const WHOLE = { away: 2.55, margin: 1.14 };
const NEAR = { fov: 50, rows: ROWS + 3 };
/** The tag, in pixels as a finger is measured in, and what is drawn for each of those. */
const TAG = { width: 240, height: 290, detail: 3 } as const;
/** How wide it is beside a strip: so many metres, or more if that is fewer pixels than `least`. `nearer` is how much of the way from the eye to the cloth it is at. */
const DAY_TAG = { most: 0.5, least: 228, gap: 0.034, margin: 0.012, nearer: 0.93 } as const;
/** On a tall screen, over the blanket while a year is chosen. Further out, or the ceiling would be in its way. */
const YEAR_TAG = { width: 1.15, above: 0.16, nearer: 0.5 } as const;
/** What is on it, from its upper edge, and how far down its hole is. */
const ON_TAG = { hole: 118, date: 46, year: 81, week: 94, square: 26, fact: 163, buttons: 226 } as const;
const SIDE_BUTTON = 64;
const HOLE_AT = 11;
/** How far the chosen patch stands out, and how much bigger it is then. */
const STANDS = { out: 0.03, size: 2 };
const LIES = { out: 0.004, size: 1.15 };
/** Squares that its cushion is bent out of, along each side. */
const BULGES = 6;
/** A finger that is this many patches beside the strip still means it. */
const BESIDE = 1.6;
/** Seconds on one day before its fact is fetched. Whoever slides by doesn't want to know. */
const RESTS_FOR = 0.2;
const DIM = { whole: 0.42, near: 0.5 };
const INK = "#33271d";
const KEYS: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -WEEK, ArrowDown: WEEK };

type Stage = "hangs" | "whole" | "near";
interface Eye {
  at: THREE.Vector3;
  fov: number;
}

/** How far the cloth stands off the wall, in folds that start at its pegs. Both from 0 to 1, `down` from the top. */
const fold = (across: number, down: number) => 0.022 + 0.011 * Math.sin(across * Math.PI * 2 * (PEGS - 1) + 0.8) * (1 - 0.55 * down) + 0.012 * Math.sin(across * 7.3 + down * 2.1) * down;
/** How far its upper edge hangs through between two pegs. */
const sag = (across: number) => 0.017 * Math.abs(Math.sin(across * Math.PI * (PEGS - 1)));

/** The blanket of days, on a line between two brooms. Every patch is a day that can be ridden. Its origin is its middle, and it faces +z. */
export class DayBlanket {
  readonly group: THREE.Group;
  readonly face: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial>;
  /** 0 on its wall behind the player, 1 before their eyes. */
  turnedTo = 0;
  onLeft: (() => void) | null = null;
  private stage: Stage = "hangs";
  /** 0 to all of it, 1 to one strip. */
  private closeness = 0;
  private strip: number;
  private day: string;
  private fact = "";
  private problem = "";
  private rested = 0;
  private isGoing = false;
  /** A finger is on it, and has been since it was in front of the player. */
  private isSliding = false;
  private readonly pointedWas = { x: 0, y: 0 };
  private readonly size: { width: number; height: number };
  /** Metres. */
  private readonly patch: number;
  private readonly blanket: Blanket;
  private readonly picture: HTMLCanvasElement;
  private readonly services: Services;
  private readonly ride: (day: string) => Promise<boolean>;
  private readonly lit = new THREE.Vector3(0, 1, 0);
  private readonly eye: Eye = { at: new THREE.Vector3(), fov: 60 };
  private readonly chosen: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial>;
  private readonly frame: THREE.Mesh<THREE.ShapeGeometry, THREE.MeshStandardMaterial>;
  private readonly tag: THREE.Mesh<THREE.ShapeGeometry, THREE.MeshStandardMaterial>;
  private readonly paper = document.createElement("canvas");
  private readonly thread: THREE.Mesh<THREE.CylinderGeometry, THREE.MeshStandardMaterial>;
  private tagSays = "";
  /** Where its upper edge is, in metres on the cloth. */
  private tagTop: number | null = null;
  private readonly ray = new THREE.Raycaster();
  private readonly spoken = document.createElement("p");

  /** Null when it can't be had. Then nobody misses it. */
  static async load(services: Services, ride: (day: string) => Promise<boolean>): Promise<DayBlanket | null> {
    const cloth = await blanketCloth();
    return cloth && new DayBlanket(services, cloth, await props(cloth.blanket), ride);
  }
  private constructor(services: Services, cloth: Cloth, things: THREE.Group, ride: (day: string) => Promise<boolean>) {
    this.services = services;
    this.blanket = cloth.blanket;
    this.picture = cloth.picture.image as HTMLCanvasElement;
    this.ride = ride;
    this.day = lastDay(this.blanket);
    this.strip = placeOf(this.day).strip;
    const { across, down } = sizeOf(this.blanket);
    this.patch = WIDTH / across;
    this.size = { width: WIDTH, height: down * this.patch };
    this.group = things;
    this.face = new THREE.Mesh(this.weave(), hangingWool(cloth, this.lit));
    this.face.castShadow = this.face.receiveShadow = true;

    [this.paper.width, this.paper.height] = [TAG.width * TAG.detail, TAG.height * TAG.detail];
    this.chosen = new THREE.Mesh(pillow(), paperMaterial(this.picture));
    // The same picture as the cloth's, not one more of it on the graphics card.
    this.chosen.material.map = this.chosen.material.emissiveMap = cloth.picture;
    this.frame = new THREE.Mesh(rim(), paperMaterial(sheetOf("#fffaf0")));
    this.tag = new THREE.Mesh(tagShape(), paperMaterial(this.paper));
    this.tag.castShadow = true;
    this.thread = new THREE.Mesh(new THREE.CylinderGeometry(0.0022, 0.0022, 1, 6).rotateX(Math.PI / 2), paperMaterial(sheetOf(PAINT.red)));
    this.group.add(this.face, this.chosen, this.frame, this.tag, this.thread);
    for (const part of [this.chosen, this.frame, this.tag, this.thread]) part.visible = false;
    document.querySelector("#spoken")?.append(this.spoken);
  }
  /** The sheet itself, with its folds. */
  private weave(): THREE.PlaneGeometry {
    const geometry = new THREE.PlaneGeometry(this.size.width, this.size.height, 96, 24);
    const [position, uv] = [geometry.getAttribute("position"), geometry.getAttribute("uv")];
    const shades = new Float32Array(position.count * 3);
    for (let i = 0; i < position.count; i++) {
      const [across, down] = [uv.getX(i), 1 - uv.getY(i)];
      // Light falls in steps here, and folds as soft as these wouldn't get one.
      shades.fill(clamp(0.86 + (fold(across, down) - 0.012) * 7, 0.8, 1), i * 3, i * 3 + 3);
      position.setY(i, position.getY(i) - sag(across) * (1 - down));
      position.setZ(i, fold(across, down));
    }
    geometry.setAttribute("color", new THREE.BufferAttribute(shades, 3));
    geometry.computeVertexNormals();
    return geometry;
  }

  get isOpen(): boolean {
    return this.stage !== "hangs";
  }
  /** From the eye to what is being looked at. */
  get distance(): number {
    return this.eye.at.z;
  }
  /** Its place in the room, `z` being the wall. There is a rail along that, which it hangs clear of. */
  hangAt(x: number, z: number): void {
    this.group.position.set(x, HANGS_AT, z - OFF_THE_WALL);
    this.group.rotation.y = Math.PI;
  }
  /** The end of it that is furthest round, where the newest year is. */
  get lastDay(): THREE.Vector3 {
    return this.group.localToWorld(new THREE.Vector3(WIDTH / 2, 0, 0));
  }
  open(): void {
    if (this.isOpen) return;
    this.stage = "whole";
    this.aimEye(1);
    this.services.input.onKey = (event) => this.key(event);
    this.spoken.textContent = BLANKET.whole;
  }
  /** One step back: from a strip to all of it, and from there into the room. */
  back(): void {
    this.isSliding = false;
    this.services.audio.key();
    if (this.stage === "near") {
      this.stage = "whole";
      this.spoken.textContent = BLANKET.whole;
      return;
    }
    this.stage = "hangs";
    this.services.input.onKey = null;
    this.spoken.textContent = "";
    this.onLeft?.();
  }
  private comeNear(): void {
    this.stage = "near";
    this.services.audio.scrape(0.5);
    this.choose(this.day, true);
  }
  private choose(day: string, isNew = day !== this.day): void {
    if (!isNew || this.isGoing) return;
    this.day = day;
    this.strip = placeOf(day).strip;
    [this.fact, this.problem, this.rested] = ["", "", 0];
    // Nothing is cheerful about those, not even a click.
    if (!wasHard(day)) this.services.audio.tock(placeOf(day).column % 5, 0.18);
  }
  private async tell(day: string): Promise<void> {
    const found = await loadDay(day).catch(() => null);
    if (day !== this.day) return;
    if (found) this.fact = bestFactOf(found);
    else this.problem = DAY_PAGE.stuck;
    this.spoken.textContent = `${inWords(day)}. ${this.fact || this.problem} ${BLANKET.near}`;
  }
  private async go(): Promise<void> {
    if (this.isGoing) return;
    this.isGoing = true;
    if (!wasHard(this.day)) this.services.audio.confirm();
    const isThere = await this.ride(this.day);
    if (isThere) return;
    this.isGoing = false;
    this.problem = DAY_PAGE.stuck;
  }

  private key({ key }: KeyboardEvent): void {
    const by = KEYS[key];
    if (this.turnedTo < 1) return;
    if (this.stage === "near") {
      if (by) this.choose(dayFurther(this.blanket, this.day, by));
      else if (key === "Enter") void this.go();
    } else if (by) {
      this.strip = clamp(this.strip + Math.sign(by), 0, stripsOf(this.blanket) - 1);
      this.spoken.textContent = yearOf(this.strip);
    } else if (key === "Enter") {
      this.day = dayNear(this.blanket, { ...placeOf(this.day), strip: this.strip });
      this.comeNear();
    }
  }

  /** What the pointer is on. A press on none of it goes back. Returns whether there is something to press. */
  point(): boolean {
    const { input, gfx: { camera } } = this.services;
    if (input.justPressed("pause")) {
      this.back();
      return false;
    }
    if (this.turnedTo < 1 || this.isGoing) return false;
    const { finger } = input;
    this.ray.setFromCamera(new THREE.Vector2(finger.x, finger.y), camera);
    const isPress = input.justPressed("press");
    const isHeld = input.held.has("press");
    const onTag = this.stage === "near" && this.closeness > 0.9 && !this.isSliding ? this.ray.intersectObject(this.tag)[0]?.uv : undefined;
    if (onTag) {
      if (isPress) this.pressTag(onTag.x * TAG.width, (1 - onTag.y) * TAG.height);
      return true;
    }
    const { x, y, isOn } = this.patchesAt();
    const place = placeAt(this.blanket, x, y);
    // Not a pointer that only lies there while somebody uses the keys.
    const hasMoved = Math.hypot(finger.x - this.pointedWas.x, finger.y - this.pointedWas.y) > 0.004 && !Object.keys(KEYS).some((key) => input.keys.has(key));
    if (hasMoved) Object.assign(this.pointedWas, finger);
    if (this.stage === "whole") {
      if (isPress && !isOn) this.back();
      else if (isPress) this.isSliding = true;
      if ((isOn || this.isSliding) && (this.isSliding || (hasMoved && !input.byTouch))) this.strip = place.strip;
      if (this.isSliding && !isHeld) {
        this.isSliding = false;
        this.day = dayNear(this.blanket, { ...place, strip: this.strip });
        this.comeNear();
      }
      return isOn;
    }
    // From here on it is about one strip: a finger may leave it as long as it is down.
    const column = x - cornerOf({ strip: this.strip, column: 0, row: 0 }).x;
    const isBeside = !isOn || column < -BESIDE || column > WEEK + BESIDE;
    if (isPress && isBeside) this.back();
    else if (isPress) this.isSliding = true;
    if (this.isSliding && (isHeld || isPress)) this.choose(dayNear(this.blanket, { strip: this.strip, column, row: place.row }));
    else this.isSliding = false;
    return !isBeside;
  }
  private pressTag(x: number, y: number): void {
    if (y > ON_TAG.buttons - 6 && x < SIDE_BUTTON) this.choose(dayFurther(this.blanket, this.day, -1));
    else if (y > ON_TAG.buttons - 6 && x > TAG.width - SIDE_BUTTON) this.choose(dayFurther(this.blanket, this.day, 1));
    else void this.go();
  }
  /** Where the pointer is on the cloth, in patches, or on the wall as if the cloth went on. */
  private patchesAt(): { x: number; y: number; isOn: boolean } {
    const { across, down } = sizeOf(this.blanket);
    const uv = this.ray.intersectObject(this.face)[0]?.uv;
    if (uv) return { x: uv.x * across, y: (1 - uv.y) * down, isOn: true };
    const wall = new THREE.Plane().setFromNormalAndCoplanarPoint(new THREE.Vector3(0, 0, -1), this.group.position);
    const at = this.ray.ray.intersectPlane(wall, new THREE.Vector3());
    if (!at) return { x: 0, y: 0, isOn: false };
    this.group.worldToLocal(at);
    return { x: (at.x / this.size.width + 0.5) * across, y: (0.5 - at.y / this.size.height) * down, isOn: false };
  }

  /** The middle of a patch, or of anything measured in patches. */
  private spot(x: number, y: number): THREE.Vector3 {
    const { width, height } = this.size;
    const [across, down] = [(x * this.patch) / width, (y * this.patch) / height];
    return new THREE.Vector3((across - 0.5) * width, (0.5 - down) * height - sag(across) * (1 - down), fold(across, down));
  }
  private middleOf({ strip, column, row }: Place): THREE.Vector3 {
    const { x, y } = cornerOf({ strip, column, row });
    return this.spot(x + 0.5, y + 0.5);
  }

  /** How it is all laid out for this screen. */
  private get layout(): { eye: Eye; tag: { width: number; left: number }; isTall: boolean } {
    const { input: { size: screen }, talk, save } = this.services;
    const aspect = screen.width / screen.height;
    // What is said comes up below, and never over it.
    const free = 1 - (save.data.cueCard && talk.busy ? cueCardLayout(screen.width, screen.height).takes : 0);
    const { width, height } = this.size;
    const isTall = aspect < 1;
    if (this.stage !== "near") {
      const high = Math.max((height * WHOLE.margin) / free, ((width + 0.12) * WHOLE.margin) / aspect);
      return { eye: { at: new THREE.Vector3(0, -(high * (1 - free)) / 2, WHOLE.away), fov: THREE.MathUtils.radToDeg(2 * Math.atan(high / 2 / WHOLE.away)) }, tag: { width: 0, left: 0 }, isTall };
    }
    const high = (NEAR.rows * this.patch) / free;
    const away = high / 2 / Math.tan(THREE.MathUtils.degToRad(NEAR.fov / 2));
    const strip = WEEK * this.patch;
    const room = high * aspect - strip - DAY_TAG.gap - DAY_TAG.margin * 2;
    const tag = Math.min(room, Math.max(DAY_TAG.most, (DAY_TAG.least * high) / screen.height));
    const left = this.middleOf({ strip: this.strip, column: 3, row: ROWS >> 1 });
    const x = left.x - strip / 2 + (strip + DAY_TAG.gap + tag) / 2;
    return { eye: { at: new THREE.Vector3(x, left.y - (high * (1 - free)) / 2, away), fov: NEAR.fov }, tag: { width: tag, left: left.x + strip / 2 + DAY_TAG.gap }, isTall };
  }
  private aimEye(share: number): void {
    const { eye } = this.layout;
    this.eye.at.lerp(eye.at, share);
    this.eye.fov = lerp(this.eye.fov, eye.fov, share);
  }
  /** Turns the head to it, and brings it close. `position` and `turn` are where the player's eyes would be otherwise. */
  leadEyes(camera: THREE.PerspectiveCamera, position: THREE.Vector3, turn: THREE.Quaternion): void {
    if (this.turnedTo === 0) return;
    const t = smoothstep(0, 1, this.turnedTo);
    position.lerp(this.group.localToWorld(this.eye.at.clone()), t);
    turn.slerp(this.group.quaternion, t);
    camera.fov = lerp(camera.fov, this.eye.fov, t);
    camera.updateProjectionMatrix();
  }

  update(dt: number): void {
    const isStill = this.services.gfx.reducedMotion;
    const { isOpen } = this;
    const step = (from: number, goal: number, seconds: number) => (isStill ? goal : clamp(from + Math.sign(goal - from) * (dt / seconds), Math.min(from, goal), Math.max(from, goal)));
    this.turnedTo = step(this.turnedTo, isOpen ? 1 : 0, TURNS_IN);
    const isNear = this.stage === "near";
    this.closeness = step(this.closeness, isNear ? 1 : 0, COMES_IN);
    if (isOpen) this.aimEye(isStill ? 1 : 1 - Math.exp(-9 * dt));

    const { x } = cornerOf({ strip: this.strip, column: 0, row: 0 });
    const { across } = sizeOf(this.blanket);
    this.lit.set((x - 0.3) / across, (x + WEEK + 0.3) / across, approach(this.lit.z, isOpen ? lerp(DIM.whole, DIM.near, this.closeness) : 0, 6, dt));
    if (isNear && this.fact === "" && this.problem === "" && this.rested < RESTS_FOR && (this.rested += dt) >= RESTS_FOR) void this.tell(this.day);

    const { chosen, frame, tag, thread } = this;
    const layout = this.layout;
    const isThere = isOpen && this.turnedTo === 1;
    const showsYear = isThere && this.stage === "whole" && layout.isTall && this.closeness === 0;
    chosen.visible = isThere && isNear && !isStill;
    frame.visible = isThere && isNear;
    tag.visible = thread.visible = showsYear || (isThere && this.closeness > 0.6 && isNear);
    if (!tag.visible) return void ([this.tagSays, this.tagTop] = ["", null]);
    this.writeTag(showsYear);
    if (showsYear) this.placeYearTag();
    else this.placeDay(layout, isStill ? 1 : 1 - Math.exp(-14 * dt));
  }
  /** Puts the tag in front of a spot on the cloth, by its upper left corner. `width` is what it seems to be there. */
  private hangTag(left: number, top: number, width: number, nearer: number): void {
    const { tag, eye } = this;
    tag.position.copy(eye.at).lerp(new THREE.Vector3(left, top, 0), nearer);
    tag.scale.setScalar((width * nearer) / TAG.width);
  }
  private placeYearTag(): void {
    const { width } = YEAR_TAG;
    const at = this.spot(cornerOf({ strip: this.strip, column: 3, row: 0 }).x + 0.5, 1);
    const reach = (this.size.width - width) / 2;
    const bottom = this.size.height / 2 + YEAR_TAG.above;
    this.hangTag(clamp(at.x, -reach, reach) - width / 2, bottom + (width * TAG.height) / TAG.width, width, YEAR_TAG.nearer);
    this.tie(at, new THREE.Vector3(at.x, bottom + 0.02, 0).lerp(this.eye.at, 1 - YEAR_TAG.nearer));
  }
  private placeDay({ eye, tag: { width, left } }: DayBlanket["layout"], share: number): void {
    const { chosen, frame, tag } = this;
    const place = placeOf(this.day);
    const at = this.middleOf(place);
    const { x, y } = cornerOf(place);
    const { across, down } = sizeOf(this.blanket);
    const uv = chosen.geometry.getAttribute("uv");
    for (let i = 0; i < uv.count; i++) uv.setXY(i, (x + (i % (BULGES + 1)) / BULGES) / across, 1 - (y + Math.floor(i / (BULGES + 1)) / BULGES) / down);
    uv.needsUpdate = true;
    // Lying still it has only a rim, that fits round it.
    const { out, size } = chosen.visible ? STANDS : LIES;
    for (const part of [chosen, frame]) {
      part.position.set(at.x, at.y, at.z + out);
      part.scale.setScalar(this.patch * size);
      part.material.emissiveIntensity = this.isGoing ? 0.75 : 0.3;
    }
    const high = (width * TAG.height) / TAG.width;
    const half = Math.tan(THREE.MathUtils.degToRad(NEAR.fov / 2)) * eye.at.z - DAY_TAG.margin;
    // It goes along with a finger that slides, a little above it. Under a thumb that goes on a day at a time it keeps still.
    const beside = this.isSliding || this.tagTop === null ? at.y + high * 0.72 : clamp(this.tagTop, at.y + high * 0.1, at.y + high * 0.95);
    const top = clamp(beside, eye.at.y - half + high, eye.at.y + half);
    this.tagTop = this.tagTop === null ? top : lerp(this.tagTop, top, share);
    this.hangTag(left, this.tagTop, width, DAY_TAG.nearer);
    this.tie(new THREE.Vector3(at.x + this.patch * size * 0.62, at.y, at.z + out), new THREE.Vector3(tag.position.x + HOLE_AT * tag.scale.x, tag.position.y - ON_TAG.hole * tag.scale.y, tag.position.z + 0.002));
  }
  /** The thread that says what a tag belongs to. */
  private tie(from: THREE.Vector3, to: THREE.Vector3): void {
    this.thread.position.copy(from).lerp(to, 0.5);
    this.thread.scale.z = from.distanceTo(to);
    this.thread.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), to.sub(from).normalize());
  }

  private writeTag(showsYear: boolean): void {
    const says = showsYear ? `${this.strip} ${this.isSliding}` : [this.day, this.fact, this.problem, this.isGoing].join("|");
    if (says === this.tagSays) return;
    this.tagSays = says;
    const pen = this.paper.getContext("2d")!;
    pen.setTransform(TAG.detail, 0, 0, TAG.detail, 0, 0);
    pen.fillStyle = "#fff7e6";
    pen.fillRect(0, 0, TAG.width, TAG.height);
    pen.textAlign = "center";
    pen.fillStyle = pen.strokeStyle = INK;
    if (showsYear) this.drawYear(pen);
    else this.drawDay(pen);
    this.tag.material.map!.needsUpdate = true;
  }
  private drawYear(pen: CanvasRenderingContext2D): void {
    const middle = TAG.width / 2;
    const [first, last] = endsOf(this.blanket, this.strip);
    letter(pen, yearOf(this.strip), middle, 104, 98);
    // The strip on its side: it is under the finger, and this isn't.
    const { x, y } = cornerOf({ strip: this.strip, column: 0, row: 0 });
    const long = 212;
    const high = (long * WEEK) / ROWS;
    pen.save();
    pen.translate(middle - long / 2, 132 + high);
    pen.rotate(-Math.PI / 2);
    pen.transform(-1, 0, 0, 1, high, 0);
    pen.drawImage(this.picture, x * PATCH, y * PATCH, WEEK * PATCH, ROWS * PATCH, 0, 0, high, long);
    pen.restore();
    letter(pen, BLANKET.lunchtimes(daysSince(last) - daysSince(first) + 1), middle, 200, 29);
    letter(pen, this.isSliding ? BLANKET.letGo : BLANKET.slide, middle, 246, 25, PAINT.red);
  }
  private drawDay(pen: CanvasRenderingContext2D): void {
    const middle = TAG.width / 2 + 6;
    const [dayAndMonth, year] = signsFor(this.day);
    letter(pen, dayAndMonth!, middle, ON_TAG.date, 41, INK, 196);
    letter(pen, year!, middle, ON_TAG.year, 29);
    this.drawWeek(pen, middle);
    if (this.problem || this.fact) {
      let size = 20;
      let lines: string[];
      do {
        pen.font = `400 ${(size -= 1)}px ${FONTS.hand}`;
        lines = wrap(pen, this.problem || this.fact, 196);
      } while (lines.length * size * 1.08 > 66 && size > 13);
      const top = ON_TAG.fact + (66 - lines.length * size * 1.08) / 2;
      for (const [i, text] of lines.entries()) letter(pen, text, middle, top + i * size * 1.08, size, this.problem ? "#b8331f" : INK);
    }
    const { buttons } = ON_TAG;
    for (const [x, width, way] of [[8, SIDE_BUTTON - 12, -1], [TAG.width - SIDE_BUTTON + 4, SIDE_BUTTON - 12, 1]] as const) {
      pen.fillStyle = "#f0dcb2";
      pen.beginPath();
      pen.roundRect(x, buttons, width, 54, 11);
      pen.fill();
      pen.strokeStyle = INK;
      pen.lineWidth = 4.5;
      pen.lineCap = pen.lineJoin = "round";
      pen.beginPath();
      pen.moveTo(x + width / 2 - way * 6, buttons + 15);
      pen.lineTo(x + width / 2 + way * 7, buttons + 27);
      pen.lineTo(x + width / 2 - way * 6, buttons + 39);
      pen.stroke();
    }
    pen.fillStyle = PAINT.red;
    pen.beginPath();
    pen.roundRect(SIDE_BUTTON + 2, buttons, TAG.width - SIDE_BUTTON * 2 - 4, 54, 11);
    pen.fill();
    letter(pen, this.isGoing ? BLANKET.going : BLANKET.go, TAG.width / 2, buttons + 36, 27, "#fff6e0", 100);
  }
  /** The seven days round it, as they are knitted: a thumb covers all of them on the blanket itself. */
  private drawWeek(pen: CanvasRenderingContext2D, middle: number): void {
    const { square: side, week: top } = ON_TAG;
    const place = placeOf(this.day);
    const left = middle - (WEEK * side) / 2;
    const { x, y } = cornerOf({ ...place, column: 0 });
    pen.drawImage(this.picture, x * PATCH, y * PATCH, WEEK * PATCH, PATCH, left, top, WEEK * side, side);
    for (const [i, name] of [..."MTWTFSS"].entries()) letter(pen, name, left + (i + 0.5) * side, top + side + 15, 15, i === place.column ? PAINT.red : "#8f7a5e");
    pen.strokeStyle = INK;
    pen.lineWidth = 3;
    pen.strokeRect(left + place.column * side, top - 1, side, side + 2);
  }

  dispose(): void {
    this.spoken.remove();
    for (const part of [this.face, this.chosen, this.frame, this.tag, this.thread]) part.material.dispose();
    for (const { material } of [this.frame, this.tag, this.thread]) material.map!.dispose();
    scrap(this.group);
  }
}

function letter(pen: CanvasRenderingContext2D, text: string, x: number, y: number, size: number, ink = INK, most: number = TAG.width - 24): void {
  pen.font = `400 ${size}px ${FONTS.hand}`;
  pen.fillStyle = ink;
  pen.fillText(text, x, y, most);
}
/** Paper of one colour. */
function sheetOf(color: string): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 4;
  const pen = canvas.getContext("2d")!;
  pen.fillStyle = color;
  pen.fillRect(0, 0, 4, 4);
  return canvas;
}
/** One unit across, with its middle at the origin: the patch that stands out of the cloth, and the rim round it. */
function pillow(): THREE.PlaneGeometry {
  const geometry = new THREE.PlaneGeometry(1, 1, BULGES, BULGES);
  const position = geometry.getAttribute("position");
  for (let i = 0; i < position.count; i++) position.setZ(i, 0.16 * Math.cos(position.getX(i) * Math.PI) * Math.cos(position.getY(i) * Math.PI));
  geometry.computeVertexNormals();
  return geometry;
}
function rim(): THREE.ShapeGeometry {
  const shape = roundedShape(1.3, 1.3, 0.12);
  shape.holes.push(roundedShape(0.98, 0.98, 0.04));
  return new THREE.ShapeGeometry(shape);
}
/** As on a parcel: two corners are cut off, and between them is a hole. Its upper left corner is the origin, and a pixel is one unit. */
function tagShape(): THREE.ShapeGeometry {
  const { width, height } = TAG;
  const cut = 20;
  const shape = new THREE.Shape([[cut, 0], [width, 0], [width, -height], [cut, -height], [0, -height + cut], [0, -cut]].map(([x, y]) => new THREE.Vector2(x, y)));
  shape.holes.push(new THREE.Path().absarc(HOLE_AT, -ON_TAG.hole, 4.5, 0, Math.PI * 2, true) as THREE.Path);
  const geometry = new THREE.ShapeGeometry(shape);
  const uv = geometry.getAttribute("uv");
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) / width, 1 + uv.getY(i) / height);
  return geometry;
}

/** Two brooms with a line between them, pegs, the needle that the last row is still on, and a basket with every wool in it. */
async function props(blanket: Blanket): Promise<THREE.Group> {
  const { across, down } = sizeOf(blanket);
  const patchSize = WIDTH / across;
  const [height, floor] = [down * patchSize, -HANGS_AT];
  const top = height / 2;
  const bench = new Workbench("the blanket's brooms");
  const wood = "#d8b07a";
  for (const side of [-1, 1]) {
    // Upside down, so that the line can go round the bristles.
    bench.add("paint", put(turned(0.015, 0.017, 2.0, 14, 0.004), side * POLE, floor + 1.0, 0.03, { lean: -side * 0.012 }), wood, 0.4)
      .add("paint", put(board(0.27, 0.055, 0.07, 0.014), side * POLE, floor + 2.02, 0.036), side < 0 ? PAINT.red : PAINT.teal, 0.4);
    for (let i = 0; i < 9; i++) bench.add("paint", put(turned(0.017, 0.012, 0.15, 7, 0.003), side * POLE + (i - 4) * 0.028, floor + 2.11 + (i % 2) * 0.006, 0.036, { lean: (i - 4) * -0.035 }), i % 2 ? "#e8c65a" : "#dcb646", 0.1);
  }
  const line = Array.from({ length: PEGS * 2 + 1 }, (_, i) => i / (PEGS * 2)).map((t) => [(t - 0.5) * POLE * 2, top + 0.014 + 0.05 * (2 * t - 1) ** 2, 0.034] as const);
  bench.add("knit", cord(line, 0.006, 40), PAINT.cream);
  for (let i = 0; i < PEGS; i++) {
    const x = (i / (PEGS - 1) - 0.5) * (WIDTH - 0.03);
    for (const lean of [-0.07, 0.07]) bench.add("paint", put(board(0.013, 0.075, 0.02, 0.003), x + lean * 0.05, top + 0.004, 0.036, { lean }), [PAINT.yellow, wood, PAINT.pink][i % 3], 0.2);
  }
  // What was being knitted when somebody was called away.
  const { row, below } = unfinished(blanket);
  const edge = top - below.y * patchSize;
  const [from, to] = [(below.x / across - 0.5) * WIDTH, WIDTH / 2];
  bench.add("paint", put(turned(0.0075, 0.0055, to - from + 0.16, 10, 0.002).rotateZ(Math.PI / 2), (from + to) / 2 + 0.02, edge + 0.002, 0.05, { lean: 0.03 }), "#7fb5c9", 0.1)
    .add("paint", put(plain(new THREE.SphereGeometry(0.02, 14, 10)), to + 0.1, edge + 0.006, 0.05), PAINT.red, 0.1);
  for (let x = from + 0.016; x < to - 0.03; x += 0.0125) bench.add("knit", put(plain(new THREE.TorusGeometry(0.0095, 0.0032, 6, 10), 0.3), x, edge + 0.001, 0.05, { turn: Math.PI / 2 - 0.3 }), YARN.at(-1));
  const loose = (row.x / across - 0.5) * WIDTH;
  const ball = { x: 0.62, y: floor + 0.075, z: 0.5 };
  bench.add("knit", cord([[loose, edge + 0.02, 0.046], [loose + 0.05, edge - 0.12, 0.075], [loose - 0.03, floor + 0.3, 0.1], [loose - 0.06, floor + 0.012, 0.2], [loose - 0.24, floor + 0.01, 0.36], [ball.x + 0.04, floor + 0.012, 0.42], [ball.x, ball.y, 0.44]], 0.0048, 70), YARN.at(-1));
  const wound = (x: number, y: number, z: number, radius: number, color: string, seed: number) => {
    bench.add("knit", put(plain(new THREE.SphereGeometry(radius, 20, 14), 0.4), x, y, z, { lean: seed, tilt: seed * 0.7 }), color);
    for (let i = 0; i < 5; i++) bench.add("knit", put(plain(new THREE.TorusGeometry(radius * 0.99, radius * 0.075, 6, 24), 0.4), x, y, z, { turn: seed + i * 0.62, tilt: seed * 2 + i * 0.35 }), color);
  };
  wound(ball.x, ball.y, ball.z, 0.075, YARN.at(-1)!, 0.4);
  // On the side that can be seen from the desk.
  const basket = { x: -1.0, z: 0.26 };
  bench.add("knit", put(plain(new THREE.CylinderGeometry(0.23, 0.18, 0.2, 28, 1, true), 0.5), basket.x, floor + 0.1, basket.z), "#c79a5e").add("knit", put(plain(new THREE.TorusGeometry(0.23, 0.016, 8, 36).rotateX(Math.PI / 2), 0.4), basket.x, floor + 0.2, basket.z), "#b98a52");
  for (const [i, color] of YARN.entries()) {
    const ring = i === 0 ? 0 : 0.142;
    wound(basket.x + Math.cos(i * 0.785) * ring, floor + (i === 0 ? 0.265 : 0.19 + (i % 2) * 0.03), basket.z + Math.sin(i * 0.785) * ring, 0.068, color, i * 1.3);
  }
  const things = await bench.glue();
  const hand = (text: string, size: number) => ({ text, size, font: FONTS.hand, weight: 400 });
  const sign = new Label([hand(BLANKET.sign.title, 84), hand(BLANKET.sign.text, 50)], 0.98, 0.2, { background: "#f6ecd2", ink: INK });
  sign.mesh.position.set(0.1, -top - 0.19, 0.012 - OFF_THE_WALL);
  sign.mesh.rotation.z = -0.012;
  things.add(sign.mesh);
  return things;
}
