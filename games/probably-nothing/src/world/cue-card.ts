import * as THREE from "three";
import { approach, clamp } from "../engine/math.ts";
import { canvasTexture, FONTS } from "../engine/text.ts";
import type { Saying } from "../story/talk.ts";
import { COLOR_OF, drawPlateFace } from "./speaker-faces.ts";
import { readable } from "./toys.ts";

// Everything here is measured in the height of the lettering, which is 1.
const CARD = { width: 13.6, height: 3.15, thick: 0.16 };
const PLATE = 1.85;
const LINE = 1.16;
const TEXT_WIDTH = CARD.width - 1.1;
/** Below the card, where the sticks show that something holds it up. */
const FOOT = 0.42;
/**
 * The lettering against the height of the picture: 46 pixels of 1080 is what the Game Accessibility Guidelines ask
 * of subtitles. On a phone, whichever way it is held, no less than `least` of the pixels a finger is measured in.
 */
const LETTERING = { share: 46 / 1080, least: 25 };
/** Metres from the eye, when nothing nearer is being looked at. Nothing on a wagon or a desk comes this near, and src/engine/raytrace-focus.ts keeps it sharp. */
const ARM = 0.78;
/** After whatever else is seen through or shines in the air, up to the motes of src/world/dust.ts: light that is added over it washes the words out. */
const DRAWN_LAST = 40;
const PIXELS = 72;
const COMES_UP_IN = 0.28;
const WAITS = 0.35;

/** Pushed up on its sticks from below, or let down on them by somebody on the roof. */
export type CueCardFrom = "below" | "above";

/** Which way round, and how big, for a picture of this size. */
export function cueCardLayout(width: number, height: number, from: CueCardFrom = "below") {
  // Held upright there is only room for the card, and the plate looks over the edge of it: over the top down to its name, and under the bottom with all of its face.
  // It is smaller over the top, where the toys of the room lie, and what is to be pressed.
  const isTall = width < height * 0.8;
  const across = isTall ? CARD.width : CARD.width + PLATE * 2 - 0.5;
  const letter = Math.min(Math.max(height * LETTERING.share, LETTERING.least), (width * 0.965) / across);
  const plate = isTall ? { x: -CARD.width / 2 + PLATE * 0.8, ...(from === "below" ? { y: CARD.height / 2 + PLATE * 0.55, scale: 0.66 } : { y: -CARD.height / 2 - PLATE * 0.76, scale: 0.8 }) } : { x: -CARD.width / 2 - PLATE + 0.5, y: 0.12, scale: 1 };
  /** The share of the picture that it takes up, from the edge that it comes in at. */
  const takes = ((FOOT + CARD.height / 2 + Math.abs(plate.y) + PLATE * plate.scale) * letter) / height;
  return { letter, isTall, cardAt: isTall ? 0 : PLATE - 0.25, plate, takes };
}

/**
 * What is being said, on a card on two sticks that comes into the picture whenever anybody speaks, wherever the player is.
 * It leans after the player's eyes: it would like to be read. Who holds the sticks can't be seen from here.
 */
export class CueCard {
  readonly group = new THREE.Group();
  private readonly card = new THREE.Group();
  private readonly plate = new THREE.Group();
  private readonly sticks: THREE.Group[] = [];
  private readonly words = document.createElement("canvas");
  private readonly face = document.createElement("canvas");
  private readonly wordsMap: THREE.CanvasTexture;
  private readonly faceMap: THREE.CanvasTexture;
  isStill: boolean;
  private from: CueCardFrom = "below";
  private saying: Saying | null = null;
  private shown: Saying | null = null;
  private up = 0;
  private quietFor = 0;
  private nod = 0;
  private turning = 0;
  private lag = 0;
  private yaw = 0;
  /** Where it is in the picture, -1 to 1 on both axes. */
  private readonly covers = { left: 0, right: 0, bottom: 0, top: 0 };

  constructor({ isStill }: { isStill: boolean }) {
    this.isStill = isStill;
    [this.words.width, this.words.height] = [CARD.width * PIXELS, CARD.height * PIXELS];
    this.face.width = this.face.height = 320;
    this.wordsMap = canvasTexture(this.words);
    this.faceMap = canvasTexture(this.face);
    // Its own materials: those of the workshop bend with the line, and this doesn't.
    const wood = new THREE.MeshStandardMaterial({ color: "#d9a868", roughness: 0.85, emissive: "#d9a868", emissiveIntensity: 0.14 });
    const board = new THREE.MeshStandardMaterial({ color: "#c79a63", roughness: 0.95, emissive: "#c79a63", emissiveIntensity: 0.14 });
    const paper = (map: THREE.Texture) => readable(new THREE.MeshStandardMaterial({ transparent: true, map, color: "#a8a8a8", roughness: 0.95, emissive: "#fff", emissiveMap: map, emissiveIntensity: 0.42, envMapIntensity: 0.2 }));
    const add = (parent: THREE.Object3D, geometry: THREE.BufferGeometry, material: THREE.Material, x: number, y: number, z: number, lean = 0) => {
      const mesh = new THREE.Mesh(geometry, material);
      mesh.position.set(x, y, z);
      mesh.rotation.z = lean;
      // It throws no shadow: this near the lamp in the player's hand it would be over everything they look at.
      mesh.receiveShadow = true;
      if (material.transparent) mesh.renderOrder = DRAWN_LAST;
      parent.add(mesh);
      return mesh;
    };
    add(this.card, new THREE.BoxGeometry(CARD.width, CARD.height, CARD.thick), board, 0, 0, -CARD.thick / 2 - 0.01);
    add(this.card, new THREE.PlaneGeometry(CARD.width - 0.12, CARD.height - 0.12), paper(this.wordsMap), 0, 0, 0);
    const [underCard, underPlate] = [new THREE.Group(), new THREE.Group()];
    this.sticks.push(underCard, underPlate);
    for (const side of [-1, 1]) {
      const x = side * CARD.width * 0.36;
      add(underCard, new THREE.CylinderGeometry(0.13, 0.13, 7, 10), wood, x, -3.6, -CARD.thick - 0.16, side * 0.03);
      // A clothes peg.
      for (const [across, turn] of [[-0.13, 0.05], [0.13, -0.05]] as const) add(underCard, new THREE.BoxGeometry(0.22, 0.95, 0.3), wood, x + across, -CARD.height / 2 - 0.12, 0.06, turn);
    }
    add(this.plate, new THREE.CylinderGeometry(PLATE, PLATE * 0.93, 0.1, 40).rotateX(Math.PI / 2), board, 0, 0, -0.07);
    add(this.plate, new THREE.CircleGeometry(PLATE * 0.985, 48), paper(this.faceMap), 0, 0, 0);
    add(underPlate, new THREE.BoxGeometry(0.34, 7, 0.08), wood, 0, -3.8, -0.2);
    this.card.add(underCard);
    this.plate.add(underPlate);
    this.group.add(this.card, this.plate);
    this.group.userData["unbent"] = true;
    this.group.visible = false;
  }

  say(saying: Saying | null): void {
    this.saying = saying;
    if (!saying) return;
    const { shown } = this;
    this.shown = saying;
    if (shown?.text !== saying.text) this.write(saying);
    if (shown?.name !== saying.name) {
      drawPlateFace(this.face, saying);
      this.faceMap.needsUpdate = true;
      if (this.up > 0) this.turning = 1;
    }
    this.nod = 1;
  }
  /** Whether a finger there is on it. */
  isUnder({ x, y }: { x: number; y: number }): boolean {
    const { left, right, bottom, top } = this.covers;
    return this.up > 0.5 && x > left && x < right && y > bottom && y < top;
  }

  /** `focus` is how far away whatever the player looks at is. It is put away while the game is `isPaused`, and comes back after. */
  update(dt: number, camera: THREE.PerspectiveCamera, size: { width: number; height: number }, { focus, from, isPaused }: { focus: number; from: CueCardFrom; isPaused: boolean }): void {
    this.quietFor = this.saying ? 0 : this.quietFor + dt;
    if (this.up === 0) this.from = from;
    const isWanted = this.quietFor < WAITS && this.shown !== null && !isPaused && from === this.from;
    this.up = this.isStill ? Number(isWanted) : clamp(this.up + (isWanted ? dt : -dt) / COMES_UP_IN, 0, 1);
    this.group.visible = this.up > 0;
    const ahead = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
    const yaw = Math.atan2(-ahead.x, -ahead.z);
    // On its sticks it gets there a little after the head does.
    const turned = Math.atan2(Math.sin(yaw - this.yaw), Math.cos(yaw - this.yaw));
    this.yaw = yaw;
    this.lag = this.isStill ? 0 : clamp(approach(this.lag, 0, 6, dt) + turned * 9, -0.9, 0.9);
    this.nod = this.isStill ? 0 : approach(this.nod, 0, 11, dt);
    this.turning = this.isStill ? 0 : Math.max(0, this.turning - dt / 0.3);
    if (!this.group.visible) return;

    const { letter, isTall, cardAt, plate } = cueCardLayout(size.width, size.height, this.from);
    const depth = Math.min(ARM, focus * 0.6);
    const half = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * depth;
    const unit = (letter / size.height) * half * 2;
    const risen = 1 - (1 - this.up) ** 3;
    const height = FOOT + CARD.height / 2 - (1 - risen) * (CARD.height + PLATE * 2 + 1) - this.nod * 0.12;
    this.group.scale.setScalar(unit);
    this.group.quaternion.copy(camera.quaternion);
    // Everything is worked out from the edge that it comes in at.
    const inwards = this.from === "below" ? 1 : -1;
    for (const stick of this.sticks) stick.rotation.z = inwards > 0 ? 0 : Math.PI;
    this.group.position.set((cardAt + this.lag) * unit, inwards * (height * unit - half), -depth).applyQuaternion(camera.quaternion).add(camera.position);
    this.card.rotation.z = -0.006 - this.lag * 0.025;
    this.plate.position.set(plate.x, plate.y, isTall ? -0.35 : 0.12);
    this.plate.scale.setScalar(plate.scale);
    this.plate.rotation.set(0, this.turning * Math.PI, 0.05 - this.lag * 0.05);
    const across = (units: number) => (units * letter * 2) / size.width;
    const reach = 1 - ((FOOT + CARD.height) * letter * 2) / size.height;
    Object.assign(this.covers, { left: across(cardAt + plate.x - (isTall ? 0 : PLATE)), right: across(cardAt + CARD.width / 2), ...(inwards > 0 ? { bottom: -1, top: -reach } : { bottom: reach, top: 1 }) });
  }

  private write({ who, text }: Saying): void {
    const context = this.words.getContext("2d")!;
    const { width, height } = this.words;
    context.fillStyle = COLOR_OF[who];
    context.fillRect(0, 0, width, height);
    context.fillStyle = "#fff8e6";
    context.beginPath();
    context.roundRect(PIXELS * 0.16, PIXELS * 0.16, width - PIXELS * 0.32, height - PIXELS * 0.32, PIXELS * 0.2);
    context.fill();
    let size = PIXELS;
    let lines: string[];
    do {
      context.font = `600 ${size}px ${FONTS.sign}`;
      lines = twoLines(text, (part) => context.measureText(part).width, TEXT_WIDTH * PIXELS);
    } while (lines.some((line) => context.measureText(line).width > TEXT_WIDTH * PIXELS) && --size > PIXELS / 2);
    context.fillStyle = "#1e140d";
    context.textAlign = "left";
    context.textBaseline = "alphabetic";
    const top = height / 2 - ((lines.length - 1) * LINE * size) / 2 + size * 0.34;
    for (const [i, line] of lines.entries()) context.fillText(line, (width - TEXT_WIDTH * PIXELS) / 2, top + i * LINE * size);
    this.wordsMap.needsUpdate = true;
  }
}

/** What a break costs that isn't after a sentence or a comma, in shares of the length of it all. */
const BREAKS = { sentence: 0, comma: 0.05, anywhere: 0.2 };

/** On one line if it fits, and else on two: broken where a sentence or a part of one ends, if that leaves neither too long, and about as long as each other. */
export function twoLines(text: string, widthOf: (text: string) => number, most: number): string[] {
  if (widthOf(text) <= most) return [text];
  const words = text.split(" ");
  const all = widthOf(text);
  let best = { cost: Infinity, lines: [text] };
  for (let at = 1; at < words.length; at++) {
    const lines = [words.slice(0, at).join(" "), words.slice(at).join(" ")];
    const longest = Math.max(...lines.map(widthOf));
    const before = words[at - 1]!;
    const cost = longest / all + (longest > most ? 1 : 0) + (/[.!?]["”']?$/.test(before) ? BREAKS.sentence : /[,:;]$/.test(before) ? BREAKS.comma : BREAKS.anywhere);
    if (cost <= best.cost) best = { cost, lines };
  }
  return best.lines;
}
