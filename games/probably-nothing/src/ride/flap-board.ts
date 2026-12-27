import * as THREE from "three";
import { smoothstep } from "../engine/math.ts";
import type { Grip } from "../play/hands.ts";
import { type FlapId, flapsOf, type FlapWords } from "../story/flap-words.ts";
import type { Line } from "../story/script.ts";
import { board, PAINT, put, Workbench } from "../world/workshop.ts";
import { paperMaterial } from "./den-pages.ts";
import { drawFlap, PAGE } from "./flap-drawings.ts";
import type { Ride } from "./ride.ts";
import { Sight, type SightHost } from "./sights/sight.ts";

type FlapHost = SightHost & Pick<Ride, "brakes"> & { answer(line: Line): void };
/** Metres. */
const PAPER = { wide: 1.7, high: (1.7 * PAGE.height) / PAGE.width, above: 0.72 };
/** Right over the top, so that it is out of the way of what was under it. */
const OPENS = { angle: 2.75, seconds: 0.9 };
/** Seconds in which the wagon waits beside an answer: about as long as it takes to say one. */
const WAITS = 6;
/** The torch comes nearer to these than to other paper, and pale paper would swallow the words. */
const PAPER_LOOK = { color: "#bdb8ae", glow: 0.05 };

/** A picture with a question on it, on two posts, and the answer behind it. It stays open. */
class FlapBoard extends Sight {
  private readonly flap = new THREE.Group();
  private readonly grip: Extract<Grip, { verb: "press" }>;
  private readonly flaps: FlapHost;
  /** Seconds since it was lifted. */
  private open: number | null = null;
  protected readonly still = 0;

  static async load(host: FlapHost, flap: FlapWords & { id: FlapId }): Promise<FlapBoard> {
    const [middle, half] = [PAPER.above + PAPER.high / 2, PAPER.wide / 2];
    const bench = new Workbench("board with a flap").add("wood", put(board(PAPER.wide + 0.16, PAPER.high + 0.16, 0.07, 0.03), 0, middle, -0.045), PAINT.teal);
    for (const side of [-1, 1]) bench.add("wood", put(board(0.11, middle, 0.09, 0.03), side * (half - 0.2), middle / 2, -0.12)).add("wood", put(board(0.14, 0.1, 0.62, 0.03), side * (half - 0.2), 0.05, -0.1));
    const lid = new Workbench("flap").add("card", put(board(PAPER.wide, PAPER.high, 0.024, 0.008), 0, -PAPER.high / 2, 0.014), "#f1d999");
    lid.add("felt", put(board(0.34, 0.13, 0.03, 0.012), 0, -PAPER.high - 0.04, 0.014), PAINT.red);
    return new FlapBoard(host, flap, await bench.glue(), await lid.glue());
  }
  private constructor(host: FlapHost, { id, hall, side, line }: FlapWords & { id: FlapId }, frame: THREE.Group, lid: THREE.Group) {
    super(host, { hall, side, x: 1.95, turn: 0.42 });
    this.flaps = host;
    const pictures = drawFlap(id);
    const paper = (picture: HTMLCanvasElement) => {
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(PAPER.wide - 0.05, PAPER.high - 0.05), paperMaterial(picture, PAPER_LOOK.glow));
      mesh.material.color.set(PAPER_LOOK.color);
      mesh.receiveShadow = true;
      return mesh;
    };
    const [outside, inside] = [paper(pictures.flap), paper(pictures.inside)];
    outside.position.set(0, -PAPER.high / 2, 0.028);
    inside.position.set(0, PAPER.above + PAPER.high / 2, -0.004);
    this.flap.position.set(0, PAPER.above + PAPER.high, 0);
    this.flap.add(lid, outside);
    this.show(frame, inside, this.flap);
    this.grip = { id: `flap-${id}`, verb: "press", on: this.group, object: this.flap, radius: 0.75, isWhole: true, enabled: false, onPress: () => {
      this.open = 0;
      this.grip.enabled = false;
      host.brakes.set(this.grip.id, 0);
      host.services.audio.creak(1.5);
      host.answer(line);
    } };
    host.hands.add(this.grip);
  }
  override update(dt: number): void {
    super.update(dt);
    this.grip.enabled = this.group.visible && this.ahead > 0 && this.open === null;
    if (this.open === null) return;
    const before = this.open;
    this.open += dt;
    const t = this.flaps.services.gfx.reducedMotion ? 1 : this.open / OPENS.seconds;
    // Over the top it falls against the back, and comes up a little once more.
    this.flap.rotation.x = -OPENS.angle * smoothstep(0, 1, t) + (t > 1 ? 0.1 * Math.sin((t - 1) * 9) * Math.exp((1 - t) * 4) : 0);
    if (this.open > WAITS || this.ahead < 0) this.flaps.brakes.delete(this.grip.id);
    if (before < OPENS.seconds && this.open >= OPENS.seconds) this.flaps.services.audio.tock();
  }
  protected pose(): void {}
  override dispose(): void {
    this.flaps.hands.remove(this.grip);
    this.flaps.brakes.delete(this.grip.id);
    super.dispose();
  }
}
export type { FlapBoard };
export const loadFlaps = (look: string, host: FlapHost): Promise<FlapBoard[]> => Promise.all(flapsOf(look).map((flap) => FlapBoard.load(host, flap)));
