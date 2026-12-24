import * as THREE from "three";
import type { Ending } from "../ride/endings.ts";
import type { Ride } from "../ride/ride.ts";
import { FONTS, type TextLine } from "../engine/text.ts";
import type { Grip } from "../play/hands.ts";
import { beam } from "../world/surfaces.ts";
import { toySurface } from "../world/toys.ts";
import { Label, PAINT } from "../world/workshop.ts";
import { DAY_LINES, DAY_SIGNS } from "./any-day-lines.ts";
import type { Outcome } from "./sharing.ts";

/** Where somebody goes from the end of a day. */
export type AfterDay = "home" | "whole ride";

/** Metres. It stands beside the line and leans a little towards whoever is on it. */
const SIGN = { width: 0.92, height: 0.42, top: 1.42, side: 1.32, before: 1.9 };
/** Eight halls would be over before anybody had read one: a share of the usual speed. */
const PACE = 0.4;

/** Seconds a sign says what became of the link before it can be sent again. */
const ANSWER_SECONDS = 8;
/** On two lines, if it needs them. */
function lettering(text: string): TextLine[] {
  const style = { font: FONTS.hand, weight: 400 };
  const words = text.split(" ");
  if (text.length < 9) return [{ text, size: 190, ...style }];
  const half = Math.ceil(words.length / 2);
  return [words.slice(0, half), words.slice(half)].map((part) => ({ text: part.join(" "), size: text.length > 18 ? 124 : 150, ...style }));
}

interface Sign {
  label: Label;
  grip: Grip;
}

/** The ordinary end of a line, with the date on it, and signs to press beside it. */
export class DayEnding implements Ending {
  readonly stopShort: number;
  /** Which way was chosen. */
  next: AfterDay = "home";
  private readonly stop: Ending;
  private readonly isFamous: boolean;
  private readonly send: () => Promise<Outcome>;
  private readonly signs: Sign[] = [];
  private choose!: () => void;
  private readonly chosen = new Promise<void>((done) => (this.choose = done));
  private answered: { label: Label; left: number } | null = null;
  private onRemoved: (() => void) | null = null;

  /** `stop` is what the line ends at, with the date on it already. */
  constructor({ stop, isFamous, send }: { stop: Ending; isFamous: boolean; send: () => Promise<Outcome> }) {
    this.stop = stop;
    this.stopShort = stop.stopShort;
    this.isFamous = isFamous;
    this.send = send;
  }

  start(ride: Ride): void {
    this.stop.start(ride);
    ride.brakes.set("a short line", PACE);
    const sending = this.put(ride, DAY_SIGNS.send, PAINT.red, -1, () => void this.share(sending));
    const goes = (next: AfterDay) => () => {
      this.next = next;
      this.choose();
    };
    if (this.isFamous) this.put(ride, DAY_SIGNS.whole, PAINT.yellow, 1, goes("whole ride"));
    this.put(ride, DAY_SIGNS.home, PAINT.blue, 1, goes("home"), this.isFamous ? SIGN.top - SIGN.height - 0.16 : SIGN.top);
    this.onRemoved = () => ride.brakes.delete("a short line");
  }
  private put(ride: Ride, text: string, color: THREE.ColorRepresentation, side: -1 | 1, press: () => void, top = SIGN.top): Sign {
    const place = new THREE.Group();
    const board = new THREE.Group();
    const post = new THREE.Mesh(beam(0.09, top, 0.09, 0, -top / 2, -0.05), toySurface("wood"));
    const back = new THREE.Mesh(beam(SIGN.width + 0.1, SIGN.height + 0.1, 0.07, 0, 0, -0.01), toySurface("paint", { color }));
    const label = new Label(lettering(text), SIGN.width, SIGN.height, { background: "#fbf0d6", ink: "#2b1710", wear: 0.08 }, 0.1);
    label.mesh.position.z = 0.032;
    for (const part of [post, back]) part.castShadow = part.receiveShadow = true;
    // A hand goes for the middle of what it can press, and that isn't halfway down the post.
    board.add(back, label.mesh);
    place.add(post, board);
    place.position.set(side * SIGN.side, top, ride.tunnel.endZ + SIGN.before);
    place.rotation.set(-0.04, -side * 0.28, side * 0.025);
    ride.scene.add(place);
    const grip: Grip = { id: `day-${text}`, on: place, object: board, radius: 0.24, enabled: false, verb: "press", onPress: press };
    ride.hands.add(grip);
    const sign = { label, grip };
    this.signs.push(sign);
    return sign;
  }
  private async share({ label, grip }: Sign): Promise<void> {
    grip.enabled = false;
    const outcome = await this.send();
    label.write(lettering(outcome === "cancelled" ? DAY_SIGNS.kept : outcome === "shared" ? DAY_SIGNS.shared : outcome === "copied" ? DAY_SIGNS.copied : DAY_SIGNS.send));
    grip.enabled = true;
    this.answered = { label, left: ANSWER_SECONDS };
  }

  update(ride: Ride, dt: number): void {
    this.stop.update(ride, dt);
    if (!this.answered || (this.answered.left -= dt) > 0) return;
    this.answered.label.write(lettering(DAY_SIGNS.send));
    this.answered = null;
  }
  async arrive(ride: Ride): Promise<void> {
    await this.stop.arrive(ride);
    for (const { grip } of this.signs) grip.enabled = true;
    ride.hands.breathing = this.signs.map(({ grip }) => grip);
    ride.onLever = () => this.choose();
    void ride.services.talk.say(this.isFamous ? [] : [DAY_LINES.signs[0]!]);
    await this.chosen;
  }
  dispose(): void {
    this.onRemoved?.();
    for (const { label } of this.signs) label.dispose();
    this.stop.dispose?.();
  }
}
