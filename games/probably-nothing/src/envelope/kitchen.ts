import * as THREE from "three";
import { clamp, smoothstep } from "../engine/math.ts";
import { FONTS } from "../engine/text.ts";
import type { Grip } from "../play/hands.ts";
import { catShape } from "../play/machines/cat-box.ts";
import { type Ending, endWall, solid } from "../ride/endings.ts";
import { Waits } from "../ride/waits.ts";
import type { Ride } from "../ride/ride.ts";
import type { Person } from "../ride/rooms/people.ts";
import { type At, DUCKS, lay, scene } from "../ride/sights/scene.ts";
import type { SightList } from "../ride/sights/list.ts";
import { HALL_LENGTH } from "../world/hall-light.ts";
import { toySurface } from "../world/toys.ts";
import { board, Label, PAINT, plain, put, scrapWithPictures, turned, Workbench } from "../world/workshop.ts";
import { EnvelopeModel } from "./envelope-model.ts";
import { nameSign } from "./people-on-the-way.ts";
import { type Journey, mothersThings, type Thing } from "./journey.ts";
import { SAID } from "./words.ts";

/** Metres before the end of the line at which the wagon stands, and where the kitchen is. */
const STANDS = 4.7;
const FROM_END = 1.35;
/** Seconds from one thing that she can pay for to the next, after the envelope has been opened. */
const OPENS = 1.6;
const EACH = 1.5;
const SEEN_FROM = 20;
/** A drop at the hole in the roof: seconds from one to the next, the share of them in which it gathers there, and how high that is. */
const DRIPS = { every: 1.7, gathers: 0.55, from: 2.1, down: 1.9 };
const LAMP = { cold: 4, warm: 11 };
const COLOR = { ines: DUCKS.crab, lucia: DUCKS.hodler } as const;
/** So that what she gets for it can be seen to come. */
const ORDER: readonly Thing[] = ["soup", "stove", "roof", "visit"];

/** At the end of the line stands her mother's kitchen, with a hole in its roof and a cold stove. What is in the envelope decides what happens to them. */
export class Kitchen implements Ending {
  readonly stopShort = STANDS;
  private readonly waits = new Waits();
  /** What the player wants next. */
  wants: "again" | "whole" = "again";
  /** It leaves the wagon. */
  onHandedOver: (() => void) | null = null;
  /** Seconds since she has begun to open it. Null: it hasn't come. */
  private since: number | null = null;
  private readonly journey: Journey;
  private notebook: Notebook | null = null;
  private envelope: EnvelopeModel | null = null;
  constructor(journey: Journey) {
    this.journey = journey;
  }
  start(ride: Ride): void {
    ride.scene.add(endWall(toySurface("felt", { color: "#f2c98f" }), ride.tunnel.endZ));
  }
  /** The scene, which stands in the last hall. */
  sight(hall: number): SightList["sights"][number] {
    return { hall, side: 1, x: 0, turn: 0, into: HALL_LENGTH - FROM_END, seenFrom: STANDS - FROM_END, load: this.scene };
  }
  /** 0 to 1: how much of a thing has come. */
  private share(thing: Thing): number {
    if (this.since === null || !mothersThings(this.journey).includes(thing)) return 0;
    return smoothstep(0, 0.7, this.since - OPENS - ORDER.indexOf(thing) * EACH);
  }
  private readonly scene = scene({
    still: 0,
    looksAt: 1.15,
    make: async () => {
      const envelope = await EnvelopeModel.load();
      const roofOf = (bench: Workbench) => {
        for (const side of [-1, 1]) for (let i = 0; i < 4; i++) {
          // One board is missing, on the right.
          if (side === 1 && i === 1) continue;
          bench.add("wood", put(board(0.34, 0.05, 0.9, 0.012), side * (0.16 + i * 0.31), 2.42 - i * 0.13, 0, { lean: -side * 0.4 }), i % 2 ? "#b5633f" : "#a75536");
        }
        for (const side of [-1, 1]) bench.add("wood", put(board(0.08, 2.05, 0.08, 0.015), side * 1.24, 1.02, -0.3));
        return bench.add("wood", put(board(2.5, 0.08, 0.08, 0.015), 0, 1.98, -0.3));
      };
      const [table, stove, pipe, roof, patch, bucket, drop, pot, steam, cat, stool] = await Promise.all([
        new Workbench("Lucía's table").add("wood", put(board(1.25, 0.05, 0.46, 0.015), 0, 0.64, 0)).add("knit", put(board(0.8, 0.012, 0.47, 0.004), 0, 0.671, 0), PAINT.red)
          .add("wood", put(board(0.06, 0.62, 0.06, 0.01), -0.55, 0.31, 0.16)).add("wood", put(board(0.06, 0.62, 0.06, 0.01), 0.55, 0.31, 0.16)).glue(),
        new Workbench("Lucía's stove").add("paint", put(board(0.52, 0.72, 0.42, 0.04), 0, 0.42, 0), "#7d4a63", 0.4).add("gold", put(board(0.56, 0.04, 0.46, 0.012), 0, 0.79, 0), "#b9b2a2").add("matt", put(board(0.34, 0.26, 0.02, 0.01), 0, 0.44, 0.212), "#2a1a26").glue(),
        new Workbench("its pipe").add("gold", put(turned(0.06, 0.06, 1.3, 20), 0, 0, 0), "#8f8a99").glue(),
        roofOf(new Workbench("her roof")).glue(),
        new Workbench("a new board").add("wood", put(board(0.34, 0.055, 0.9, 0.012), 0, 0, 0), "#f0c878").glue(),
        new Workbench("a bucket").add("gold", put(turned(0.15, 0.11, 0.22, 24), 0, 0.11, 0), "#9fb6c8").glue(),
        new Workbench("a drop").add("gloss", put(plain(new THREE.SphereGeometry(0.035, 12, 10).scale(0.8, 1.3, 0.8)), 0, 0, 0), "#7fb8dc").glue(),
        new Workbench("soup").add("gloss", put(turned(0.15, 0.12, 0.17, 28), 0, 0.085, 0), PAINT.teal).add("felt", put(turned(0.13, 0.13, 0.012, 24), 0, 0.172, 0), "#f0a03c").glue(),
        new Workbench("steam").add("felt", put(plain(new THREE.SphereGeometry(0.05, 12, 10)), 0, 0, 0), "#fff6ea").glue(),
        catShape("#f0913f"),
        new Workbench("a stool").add("wood", put(turned(0.2, 0.22, 0.3, 24), 0, 0.15, 0)).glue(),
      ]);
      const fire = new THREE.Group().add(new THREE.Mesh(new THREE.PlaneGeometry(0.27, 0.19), new THREE.MeshBasicMaterial({ color: "#ff9a3a" })));
      const name = new THREE.Group().add(new Label([{ text: "LUCÍA", size: 120, weight: 700 }], 0.5, 0.18, { background: "#fff6df", ink: "#5a2f4a", border: "#9c7ad6" }, 0.35).mesh);
      const ticket = new THREE.Group().add(new Label([{ text: "HOME", size: 92, weight: 700 }, { text: "one ticket", size: 48, font: FONTS.hand, weight: 400 }], 0.28, 0.17, { background: "#ffe28a", ink: "#3a2536", border: "#c93c2c" }, 0.35).mesh);
      const ines = nameSign("INES", "#e0566f");
      this.envelope = envelope;
      return { table, stove, pipe, roof, patch, bucket, drop, pot, steam, cat, stool, fire, name, ticket, ines, envelope: envelope.group };
    },
    pose: (stage, parts, time) => {
      const { since, journey } = this;
      const [soup, warm, dry, visit] = ORDER.map((thing) => this.share(thing)) as [number, number, number, number];
      const comes = since === null ? 0 : smoothstep(0, 0.8, since);
      const glad = clamp(soup + warm + dry + visit, 0, 1);
      lay(parts.table, [0, 0, 0.47]);
      lay(parts.stove, [-0.98, 0, -0.1], { turn: 0.25 });
      lay(parts.pipe, [-1.0, 1.42, -0.18]);
      lay(parts.fire, [-0.925, 0.44, 0.122], { turn: 0.25 }, warm * (1 + Math.sin(time * 2.2) * 0.04));
      lay(parts.roof, [0, 0, -0.35]);
      const fits = 1 - (1 - dry) ** 2;
      lay(parts.patch, [0.47, 2.29 + (1 - fits) * 0.9, -0.34], { lean: -0.4 }, dry > 0 ? 1 : 0);
      lay(parts.bucket, [0.94, 0, 0.1]);
      const drips = stage.lap(time, DRIPS.every).part / DRIPS.every;
      const falls = Math.max(0, (drips - DRIPS.gathers) / (1 - DRIPS.gathers));
      lay(parts.drop, [0.94, DRIPS.from - falls ** 2 * DRIPS.down, 0.1], {}, dry < 0.5 ? smoothstep(0, DRIPS.gathers, drips) * (1 - smoothstep(0.95, 1, drips)) : 0);
      lay(parts.stool, [-0.36, 0, -0.18]);
      const lucia: Person = { x: -0.36, y: 0.3, z: -0.18, size: 1.5, color: COLOR.lucia, tilt: 0.06 * comes * (1 - glad), nods: 0.26 * comes * (1 - glad), lean: glad * Math.sin(time * 3) * 0.04, looks: -0.35 * warm * (1 - dry) + 0.5 * visit, arms: [{ fore: 0.9, out: -0.1 }, { fore: 0.9, out: -0.1 }] };
      stage.person(lucia);
      lay(parts.name, [-0.3, 0.54, 0.715]);
      const from: At = [-0.1, 0.8, 2.6];
      const to: At = [-0.3, 0.68, 0.53];
      lay(parts.envelope, [from[0] + (to[0] - from[0]) * comes, from[1] + (to[1] - from[1]) * comes + Math.sin(comes * Math.PI) * 0.5, from[2] + (to[2] - from[2]) * comes], {}, since === null ? 0 : 1.15);
      lay(parts.pot, [0.44, 0.67, 0.43], {}, soup);
      lay(parts.steam, [0.44 + Math.sin(time * 1.4) * 0.03, 0.92 + ((time * 0.25) % 1) * 0.3, 0.43], {}, soup * (1 - ((time * 0.25) % 1)));
      lay(parts.cat, [0.06, 0.67, 0.47], { turn: 0.35 }, journey.hasKitten ? 1.5 * comes : 0);
      // She has come with the train before ours.
      const ines: Person = { x: 0.36 + (1 - visit) * 1.6, y: 0.3 + Math.sin(visit * Math.PI * 3) * 0.05, z: -0.18, size: 1.35, turn: -0.3, lean: Math.sin(time * 3 + 1) * 0.04 * visit, color: COLOR.ines, arms: [{ fore: 1.2, out: 0.3 }, { fore: 1.2, out: 0.3 }] };
      lay(parts.ines, [0, 0, 0], {}, 0);
      if (visit > 0) {
        stage.person(ines);
        lay(parts.ines, [0.3, 0.54, 0.715]);
      }
      lay(parts.ticket, [0.16, 0.8, 0.59], { tilt: -0.3, lean: 0.12 }, visit);
    },
  });

  update(ride: Ride, dt: number): void {
    const [, lamp] = ride.borrowedLights;
    if (ride.z < ride.tunnel.endZ + SEEN_FROM) {
      lamp.color.set("#ffc88a");
      lamp.position.set(0, 1.9, ride.tunnel.endZ + FROM_END + 1.5);
      lamp.intensity = LAMP.cold + (LAMP.warm - LAMP.cold) * this.share("stove");
    }
    if (this.since !== null) this.since += dt;
    this.notebook?.update(dt);
  }
  async arrive(ride: Ride): Promise<void> {
    const { talk, audio } = ride.services;
    const { journey } = this;
    audio.gateMusic(0.5, 2);
    while (talk.busy) await this.waits.wait(0.2);
    journey.arrive();
    this.envelope?.write(journey.inEnvelope);
    this.onHandedOver?.();
    this.since = 0;
    audio.pop();
    await talk.say([SAID.end.opens]);
    const things = mothersThings(journey);
    for (const _ of things) {
      audio.bell(0.5);
      await this.waits.wait(0.9);
    }
    do await this.waits.wait(0.1);
    while (this.since < OPENS + ORDER.length * EACH * (things.length / ORDER.length) + 0.4);
    if (things.length > 2) audio.fanfare();
    await talk.say([SAID.end[things.at(-1) ?? "nothing"], ...(journey.hasKitten ? [SAID.end.kitten] : []), ...(journey.atShop > 0 ? [SAID.end.owed] : [])]);
    await this.waits.wait(0.8);
    void talk.say([SAID.end.notebook]);
    this.notebook = new Notebook(ride, journey);
    this.wants = await this.notebook.chosen;
  }
  dispose(): void {
    this.waits.leave();
    this.notebook?.dispose();
  }
}

const PAPER = { wide: 1.02, high: 0.98 };
/** On a phone held upright: how much of the picture's width it takes, and where its upper edge is, from 0 for the middle to 1 for the top. */
const NARROW = { wide: 0.86, top: 0.42 };
/** Everything that has happened to the envelope, held up before the kitchen, and two tags to go on with. */
class Notebook {
  readonly chosen: Promise<"again" | "whole">;
  private readonly group = new THREE.Group();
  private readonly grips: Grip[] = [];
  private readonly ride: Ride;
  private since = 0;
  constructor(ride: Ride, { steps, inEnvelope, atShop }: Journey) {
    this.ride = ride;
    const { receipt, buttons } = SAID;
    const paper = document.createElement("canvas");
    const pixels = 1000;
    [paper.width, paper.height] = [PAPER.wide * pixels, PAPER.high * pixels];
    drawNotebook(paper, [
      ...steps.map(({ what, change }) => ({ what, amount: `${change < 0 ? "-" : "+"} $${Math.abs(change)}` })),
    ], { what: receipt.left, amount: `$${inEnvelope}` }, atShop > 0 ? { what: receipt.owed, amount: `$${atShop}` } : null);
    const map = new THREE.CanvasTexture(paper);
    map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = 8;
    const sheet = solid(new THREE.PlaneGeometry(PAPER.wide, PAPER.high), new THREE.MeshBasicMaterial({ map, color: "#dcd2c4" }));
    this.group.add(sheet);
    this.chosen = new Promise((done) => {
      for (const [i, id] of (["again", "whole"] as const).entries()) {
        const { mesh } = new Label([{ text: buttons[id], size: i ? 50 : 74, weight: 700 }], 0.49, 0.15, { background: i ? "#fff6df" : PAINT.yellow, ink: "#3a2536", border: "#c93c2c" }, 0.1);
        const tag = new THREE.Group().add(mesh);
        tag.position.set((i - 0.5) * 0.53, -PAPER.high / 2 - 0.1, 0.02);
        this.group.add(tag);
        const grip: Grip = { id: `envelope-${id}`, verb: "press", clicks: "key", on: this.group, object: tag, radius: 0.16, isWhole: true, enabled: false, onPress: () => done(id) };
        this.grips.push(grip);
        ride.hands.add(grip);
      }
    });
    ride.scene.add(this.group);
    ride.services.audio.key();
    this.update(0);
  }
  update(dt: number): void {
    const { ride, group } = this;
    this.since += dt;
    const t = smoothstep(0, 0.8, this.since);
    // Beside the kitchen, or before it where there is no room beside it: then it is as wide as the picture, for a finger, and under what is being said.
    if (ride.isNarrow) {
      const { fov, aspect, position } = ride.camera, up = Math.tan(THREE.MathUtils.degToRad(fov) / 2), near = PAPER.wide / (2 * NARROW.wide * up * aspect);
      group.position.set(0, position.y + near * up * NARROW.top - PAPER.high / 2 - (1 - t) * 1.9, position.z - near);
    } else group.position.set(1.3, 1.82 - (1 - t) * 1.9, ride.z - 2.3);
    group.rotation.y = ride.isNarrow ? 0 : -0.4;
    for (const grip of this.grips) grip.enabled = t === 1;
    ride.hands.breathing = t === 1 ? [this.grips[0]!] : [];
  }
  dispose(): void {
    for (const grip of this.grips) this.ride.hands.remove(grip);
    this.group.removeFromParent();
    scrapWithPictures(this.group);
  }
}
interface Row {
  what: string;
  amount: string;
}
function drawNotebook(canvas: HTMLCanvasElement, rows: readonly Row[], left: Row, owed: Row | null): void {
  const { width, height } = canvas;
  const context = canvas.getContext("2d")!;
  context.fillStyle = "#fdf3d8";
  context.fillRect(0, 0, width, height);
  const { receipt } = SAID;
  context.fillStyle = "#c93c2c";
  context.fillRect(0, 0, width, 128);
  context.textBaseline = "middle";
  const write = (text: string, x: number, y: number, size: number, color: string, align: CanvasTextAlign, font = `400 ${size}px ${FONTS.hand}`) => {
    context.font = font;
    context.fillStyle = color;
    context.textAlign = align;
    context.fillText(text, x, y);
  };
  write(receipt.title, 48, 66, 84, "#fff6df", "left", `700 84px ${FONTS.sign}`);
  write(receipt.by, width - 44, 70, 52, "#ffe28a", "right");
  const all = rows.length + (owed ? 2 : 1);
  const line = Math.min(92, (height - 160) / all);
  const size = line * 0.78;
  rows.forEach(({ what, amount }, i) => {
    const y = 148 + (i + 0.5) * line;
    context.fillStyle = "rgba(74,102,176,.25)";
    context.fillRect(40, y + line / 2 - 3, width - 80, 3);
    write(what, 56, y, size, "#3a2536", "left");
    write(amount, width - 56, y, size, amount.startsWith("-") ? "#b3261e" : "#1f6d3a", "right");
  });
  for (const [i, row] of [left, ...(owed ? [owed] : [])].entries()) {
    const y = 148 + (rows.length + i + 0.5) * line;
    write(row.what, 56, y, size * 1.08, i ? "#8b7480" : "#3a2536", "left", `700 ${size}px ${FONTS.sign}`);
    write(row.amount, width - 56, y, size * 1.08, i ? "#8b7480" : "#3a2536", "right", `700 ${size * 1.1}px ${FONTS.sign}`);
  }
}
