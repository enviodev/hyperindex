import * as THREE from "three";
import { clamp } from "../engine/math.ts";
import { FONTS } from "../engine/text.ts";
import type { Grip, Socket } from "../play/hands.ts";
import { Machine, type MachineSounds } from "../play/machines/machine.ts";
import { board, Label, PAINT, put, turned, Workbench } from "../world/workshop.ts";
import { ENVELOPE, EnvelopeModel } from "./envelope-model.ts";
import { ENVELOPE_SIZE } from "./on-the-wagon.ts";
import type { Option } from "./journey.ts";

const BOOTH = { wide: 0.66, high: 0.72, apart: 0.715, z: -0.1 };
const SIGN = { wide: 0.63, high: 0.42, y: 0.5 };
const SLOT = { y: 0.012, z: 0.045 };
const ASKS = { radius: 0.062, x: 0.22, y: 0.16 };
/** From the left. A colour says nothing about what is good. */
const ROOFS = [PAINT.yellow, PAINT.teal, PAINT.pink];
/** Seconds after it has been put in that it is gone from there. */
const STAYS = 1.1;

interface Booth {
  group: THREE.Group;
  sign: Label;
  asks: THREE.Object3D;
  option: Option | null;
  grip: Grip;
}
export interface Chooses {
  /** It has been put into one of them. That can't be undone. */
  onChosen(option: Option): void;
  onAsked(option: Option): void;
}

/** Two or three booths side by side, and one envelope to put into one of them. Each has a question mark on it, and only one of them answers. */
export class Booths extends Machine {
  /** What was chosen. */
  chosen: Option | null = null;
  private hasAsked = false;
  private hasLeftWagon = false;
  private isOpen = false;
  private since = 0;
  private readonly booths: readonly Booth[];
  private readonly envelope: EnvelopeModel;
  private readonly carried: Grip;
  private readonly chooses: Chooses;

  static async load(sounds: MachineSounds, chooses: Chooses): Promise<Booths> {
    await document.fonts.load(`600 40px ${FONTS.sign}`);
    const envelope = await EnvelopeModel.load();
    const made = await Promise.all(ROOFS.map(async (roof, i) => {
      const { wide, high } = BOOTH;
      const back = new Workbench(`booth ${i}`).add("card", put(board(wide, high, 0.03, 0.02), 0, high / 2, 0)).add("paint", put(board(wide + 0.03, 0.05, 0.12, 0.015), 0, high + 0.02, 0.04, { tilt: 0.25 }), roof);
      for (const side of [-1, 1]) back.add("wood", put(board(0.035, 0.26, 0.16, 0.008), side * (wide / 2 - 0.02), 0.13, 0.07));
      // The slot that the envelope goes into.
      back.add("wood", put(board(ENVELOPE.wide + 0.05, 0.045, 0.03, 0.008), 0, 0.022, 0.1)).add("matt", put(board(ENVELOPE.wide + 0.02, 0.2, 0.006, 0.002), 0, 0.12, 0.018), "#3a2536");
      const asks = await new Workbench(`question ${i}`).add("paint", put(turned(ASKS.radius, ASKS.radius, 0.03, 28), 0, 0, 0, { tilt: Math.PI / 2 }), PAINT.cream, 0.1).glue();
      const mark = new Label([{ text: "?", size: 100, weight: 700 }], 0.085, 0.085, { background: PAINT.cream, ink: "#8b3a2a" }, 0.4);
      mark.mesh.position.z = 0.0165;
      asks.add(mark.mesh);
      return { back: await back.glue(), asks };
    }));
    return new Booths(sounds, chooses, made, envelope);
  }
  private constructor(sounds: MachineSounds, chooses: Chooses, made: readonly { back: THREE.Group; asks: THREE.Group }[], envelope: EnvelopeModel) {
    super(sounds);
    [this.chooses, this.envelope] = [chooses, envelope];
    this.booths = made.map(({ back, asks }, i) => {
      const group = new THREE.Group().add(back);
      const sign = new Label([{ text: " ", size: 60 }], SIGN.wide, SIGN.high, { background: "#fff6df", ink: "#3a2536" }, 0.35);
      sign.mesh.position.set(0, SIGN.y, 0.018);
      asks.position.set(ASKS.x, ASKS.y, 0.05);
      group.add(sign.mesh, asks);
      group.position.z = BOOTH.z;
      this.group.add(group);
      const booth: Booth = {
        group, sign, asks, option: null,
        grip: { id: `ask-${i}`, verb: "press", clicks: "quiet", on: this.group, object: asks, radius: ASKS.radius * 1.3, enabled: false, onPress: () => this.ask(booth) },
      };
      this.sockets.push({ id: `booth-${i}`, on: group, at: new THREE.Vector3(0, SLOT.y, SLOT.z), snapsWithin: 0.17, accepts: () => booth.option !== null && this.chosen === null });
      return booth;
    });
    this.moving(envelope.group, 0, 0, 0).visible = false;
    this.carried = { id: "the-envelope", verb: "carry", mass: 0.2, madeOf: "paper", on: this.group, object: envelope.group, radius: 0.14, isWhole: true, enabled: false, sockets: this.sockets, onDrop: (socket) => this.put(socket) };
    this.grips.push(this.carried, ...this.booths.map(({ grip }) => grip));
  }
  /** What is offered here, and what there is to give: so many dollars, or the slip for an envelope that isn't here. */
  offer(options: readonly Option[], gives: number | "slip"): void {
    if (gives === "slip") this.envelope.showSlip();
    else this.envelope.write(gives);
    for (const [i, booth] of this.booths.entries()) {
      const option = options[i] ?? null;
      booth.option = option;
      booth.group.visible = option !== null;
      booth.group.position.x = (i - (options.length - 1) / 2) * BOOTH.apart;
      if (option) this.sign(booth, option, option.offer);
    }
  }
  private sign({ sign }: Booth, { name }: Option, below: string, isAnswer = false): void {
    // As large as the board lets them be.
    const size = Math.min(150, 1240 / name.length);
    const small = Math.min(105, 1640 / below.length);
    sign.write([{ text: name, size, weight: 700, color: "#3a2536" }, { text: isAnswer ? `"${below}"` : below, size: small, weight: 700, color: isAnswer ? "#0f6b4a" : "#b3361e" }]);
  }
  /** Of what can be done now, for whoever lights it. */
  get choices(): Grip[] {
    return this.isOpen && !this.chosen ? [this.carried, ...(this.hasAsked ? [] : this.booths.flatMap(({ grip, option }) => (option ? [grip] : [])))] : [];
  }
  /** `from` is where the envelope is on the wagon. It is taken from there. */
  open(from: THREE.Vector3): void {
    this.isOpen = true;
    if (!this.chosen) {
      const { group } = this.envelope;
      group.visible = this.carried.enabled = true;
      group.scale.setScalar(ENVELOPE_SIZE);
      if (!this.hasLeftWagon) group.position.copy(this.group.worldToLocal(from));
      this.hasLeftWagon = true;
    }
    for (const { grip, option } of this.booths) grip.enabled = !this.hasAsked && !this.chosen && option !== null;
  }
  private ask(asked: Booth): void {
    const { option } = asked;
    if (!option || this.hasAsked || this.chosen) return;
    this.hasAsked = true;
    this.sounds.rattle(9, 0.7, "wood");
    this.sounds.bell(0.4);
    this.sign(asked, option, option.notebook.written, true);
    for (const { asks, grip } of this.booths) {
      grip.enabled = false;
      asks.visible = asks === asked.asks;
    }
    this.chooses.onAsked(option);
  }
  private put(socket: Socket | null): void {
    const booth = this.booths[this.sockets.indexOf(socket!)];
    if (!booth?.option || this.chosen) return;
    this.choose(booth.option);
  }
  private choose(option: Option): void {
    this.chosen = option;
    this.since = 0;
    for (const grip of this.grips) grip.enabled = false;
    this.sounds.tock(3);
    this.sounds.bell(0.5);
    this.chooses.onChosen(option);
  }
  get isOver(): boolean {
    return this.chosen !== null && this.since > STAYS;
  }
  /** Whoever goes on without it has kept it, if that can be done, and else has done what costs least. */
  finish(): void {
    if (this.chosen) return;
    const options = this.booths.flatMap(({ option }) => option ?? []);
    this.choose(options.find(({ id }) => ["keep", "wait", "sorry", "let-him"].includes(id)) ?? options[0]!);
    this.since = STAYS;
  }
  override update(dt: number): void {
    super.update(dt);
    if (!this.chosen) return;
    const before = this.since;
    this.since += dt;
    const { group } = this.envelope;
    // Into the shop, or up and back to the wagon.
    const t = clamp((this.since - STAYS * 0.6) / 0.4, 0, 1);
    group.scale.setScalar(Math.max(0.001, 1 - t) * ENVELOPE_SIZE);
    if (before < STAYS && this.since >= STAYS) group.visible = false;
  }
}
