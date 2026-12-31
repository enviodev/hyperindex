import * as THREE from "three";
import type { GameAudio } from "../engine/audio.ts";
import type { Grip } from "../play/hands.ts";
import { OnTray } from "../play/jobs/tray-job.ts";
import { Machine } from "../play/machines/machine.ts";
import type { Step } from "../play/quest.ts";
import type { SlipWords } from "../play/slip.ts";
import type { Ride } from "../ride/ride.ts";
import type { Line } from "../story/script.ts";
import { Booths } from "./booths.ts";
import { EnvelopeModel } from "./envelope-model.ts";
import { type Journey, optionsAt, type StopId } from "./journey.ts";
import type { OnTheWagon } from "./on-the-wagon.ts";
import { SAID } from "./words.ts";

/** What the jobs of a ride have in common. */
export interface Travels {
  journey: Journey;
  /** Null until the ride has loaded. */
  aboard: OnTheWagon | null;
  hasToldOfNotebook: boolean;
}

/** One envelope, and it goes aboard. */
class HandedOver extends Machine {
  private isTaken = false;
  private since = 0;
  private readonly envelope: EnvelopeModel;
  constructor(sounds: GameAudio, envelope: EnvelopeModel) {
    super(sounds);
    this.envelope = envelope;
    this.moving(envelope.group, 0, 0.005, 0.1).scale.setScalar(1.7);
    this.grips.push({ id: "ines-envelope", verb: "press", clicks: "quiet", on: this.group, object: envelope.group, radius: 0.24, isWhole: true, enabled: false, onPress: () => this.take() });
  }
  get grip(): Grip {
    return this.grips[0]!;
  }
  private take(): void {
    this.isTaken = true;
    this.grip.enabled = false;
    this.sounds.pop();
    this.send(this.envelope.group, new THREE.Vector3(0, 0.5, 1.4), { seconds: 0.6, hop: 0.3, then: () => (this.envelope.group.visible = false) });
  }
  get isOver(): boolean {
    return this.isTaken && this.since > 0.6;
  }
  finish(): void {
    if (!this.isTaken) this.take();
  }
  override update(dt: number): void {
    super.update(dt);
    if (this.isTaken) this.since += dt;
  }
}

/** Ines gives us the envelope. */
export class FromInes extends OnTray<HandedOver> {
  readonly why = SAID.ines.why;
  readonly slip = { what: SAID.ines.slip };
  readonly ending = SAID.ines.said;
  readonly steps: Step[] = [{ id: "take", isDone: () => this.machine.isOver, act: () => (this.machine.grip.enabled ? { do: "press", grip: this.machine.grip } : { do: "wait" }) }];
  private readonly travels: Travels;
  private isAboard = false;
  constructor(travels: Travels) {
    super({ id: "envelope-ines", hall: 0, trayWords: "for my mother, Lucía" });
    this.travels = travels;
  }
  protected async build({ services: { audio } }: Ride): Promise<HandedOver> {
    return new HandedOver(audio, await EnvelopeModel.load());
  }
  protected open(): void {
    if (!this.machine.isOver) this.machine.grip.enabled = !this.isDone;
  }
  protected get isDone(): boolean {
    return this.machine.isOver;
  }
  override update(dt: number): void {
    super.update(dt);
    if (!this.machine.isOver || this.isAboard) return;
    this.isAboard = true;
    this.travels.aboard!.isAway = false;
  }
}

const TRAY_WORDS: Record<StopId, string> = { cats: "one envelope each, please", machines: "money wanted", shop: "last chance (again)", loan: "only if you want to" };

/** The wagon stands before two or three booths, and the envelope goes into one of them. Nobody helps with that. */
export class ChooseBooth extends OnTray<Booths> {
  readonly steps: Step[] = [
    { id: "choose", isDone: () => this.machine.chosen !== null, act: () => (this.machine.choices.length > 0 ? { do: "choose", among: this.machine.choices } : { do: "wait" }) },
    { id: "see", hint: null, isDone: () => this.machine.isOver, act: () => ({ do: "wait" }) },
  ];
  private readonly travels: Travels;
  private readonly stop: StopId;
  private isOnTray = false;
  /** Seconds that they have stood open. */
  private openFor = 0;

  constructor(travels: Travels, { stop, hall, intoHall }: { stop: StopId; hall: number; intoHall?: number }) {
    super({ id: `envelope-${stop}`, hall, trayWords: TRAY_WORDS[stop], ...(intoHall !== undefined && { intoHall }) });
    [this.travels, this.stop] = [travels, stop];
  }
  private get words(): { why: string; slip: string } {
    const { stop, travels: { journey } } = this;
    if (stop === "loan") return journey.canLend || this.machine.chosen ? SAID.loan : SAID.gift;
    return stop === "shop" && journey.atShop > 0 ? SAID.shopHasIt : SAID[stop];
  }
  get why(): string {
    return this.words.why;
  }
  get slip(): SlipWords {
    return { what: this.words.slip };
  }
  get ending(): Line | null {
    return this.machine.chosen?.said ?? null;
  }
  protected build({ services: { audio, talk } }: Ride): Promise<Booths> {
    return Booths.load(audio, {
      onChosen: (option) => this.travels.journey.choose(option),
      onAsked: ({ notebook }) => {
        talk.hush();
        void talk.say([notebook.said]);
      },
    });
  }
  protected override arrive(): void {
    const { journey } = this.travels;
    this.machine.offer(optionsAt(this.stop, journey), journey.atShop > 0 ? "slip" : journey.inEnvelope);
  }
  protected open(): void {
    const { aboard } = this.travels;
    this.machine.open(aboard!.at);
    if (this.isOnTray || this.machine.chosen) return;
    aboard!.isAway = this.isOnTray = true;
  }
  protected get isDone(): boolean {
    return this.machine.isOver;
  }
  override update(dt: number): void {
    super.update(dt);
    const { travels, ride: { services: { talk } } } = this;
    if (this.isOnTray && this.machine.isOver) {
      this.isOnTray = false;
      travels.aboard!.isAway = false;
    }
    if (travels.hasToldOfNotebook || this.machine.choices.length === 0) return;
    this.openFor += dt;
    if (this.openFor < 1 || talk.busy) return;
    travels.hasToldOfNotebook = true;
    void talk.say([SAID.askFirst], { givesWay: true });
  }
}
