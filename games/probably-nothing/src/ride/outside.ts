import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import type { ChapterId } from "../../shared/chapters.ts";
import { KEEPSAKES, dashedBox } from "../cabin/furniture.ts";
import { approach, clamp, smoothstep } from "../engine/math.ts";
import { FONTS, type TextLine } from "../engine/text.ts";
import type { Grip, Socket } from "../play/hands.ts";
import { MORNING } from "../story/script.ts";
import { place } from "../world/assets.ts";
import { den, type Den } from "../world/den.ts";
import { HALL_LENGTH } from "../world/hall-light.ts";
import { archPath, beam } from "../world/surfaces.ts";
import { placePart } from "../world/toys.ts";
import { board, cutOut, Label, PAINT, put, turned, Workbench } from "../world/workshop.ts";
import type { Ending } from "./endings.ts";
import { Machine } from "./machine.ts";
import type { Ride } from "./ride.ts";
import { otherColor } from "./visitors.ts";

const wait = (seconds: number) => new Promise<void>((done) => setTimeout(done, seconds * 1000));
/** How far into the den the line goes. */
const INTO = 27;
/** Seconds until the child goes first. */
const PATIENCE = 25;

const typed = (text: string, size = 31, weight = 400): TextLine => ({ text, size, weight, font: FONTS.typed });
/** Three sheets on a board by the line. */
const NOTICES: TextLine[][] = [
  [
    typed("WHAT WAS REAL", 50, 700),
    typed(" "),
    typed("Every hall number, date and hash."),
    typed("Every tag on every shelf."),
    typed("The graffiti. The price of gas."),
    typed("The dollar that wasn't, sale by sale."),
    typed("The withdrawals, and when they stopped."),
    typed("The base fee going to eight thousand."),
    typed("The fork. The cats. The yam."),
    typed(" "),
    typed("Read from the chain with HyperSync."),
    typed("Counted by indexers built with Envio."),
    typed("You made some of them. They work."),
  ],
  [
    typed("WHAT WE MADE UP", 50, 700),
    typed(" "),
    typed("The railway. The brooms. The year."),
    typed("GM-9. The rat. The elephant."),
    typed("Delegate Quorum. So far."),
    typed("Nobody has read those letters. Yet."),
    typed("The locks are being changed. Slowly."),
    typed(" "),
    typed("Ines and Lucía are invented."),
    typed("The Tuesdays are not. People send"),
    typed("money home like that every week."),
    typed(" "),
    typed("They are why it's worth"),
    typed("doing properly.", 31, 700),
  ],
  [
    typed("BEFORE YOU GO", 50, 700),
    typed(" "),
    typed("The twelve words are a real phrase"),
    typed("and everybody has them. NEVER send"),
    typed("anything to that wallet.", 31, 700),
    typed(" "),
    typed("Never type yours into any window"),
    typed("that will ask you first."),
    typed(" "),
    typed("The ledger's public. Go and read it."),
    typed("envio.dev", 40, 700),
    typed(" "),
    typed("Pull the red lever to go back in."),
  ],
];


interface Made {
  room: Den;
  track: THREE.InstancedMesh;
  front: THREE.Group;
  boards: THREE.Group;
  nextHall: THREE.Group;
  duck: THREE.Group;
  toys: { id: ChapterId; object: THREE.Object3D }[];
}

/** The end of the line, some while after sunrise was due. Somebody lives here when they can. */
export class Outside implements Ending {
  readonly stopShort = -(INTO - 13);
  private readonly lamp = new THREE.PointLight("#ffd9a0", 0, 26, 1.35);
  private readonly glow = new THREE.HemisphereLight("#ffdfb8", "#c98a5c", 0);
  private readonly made: Made;
  private readonly machine = new Machine();
  private readonly inside = new THREE.PointLight("#ffd08a", 0, 9, 1.8);
  private grips: Extract<Grip, { verb: "carry" }>[] = [];
  private socket: Socket | null = null;
  private outline: THREE.Object3D | null = null;
  private onFilled: (() => void) | null = null;
  private filled = 0;
  private isFilled = false;
  private time = 0;
  private home: (() => void) | null = null;

  static async load(kept: readonly ChapterId[]): Promise<Outside> {
    // Any of the player's own will do. A block is what everybody has.
    const ids = [...new Set<ChapterId>([...kept, "genesis"])].slice(0, 3);
    const [room, track, front, boards, nextHall, duck, toys] = await Promise.all([
      den(), placePart("track"), Outside.front(), Outside.boards(), Outside.nextHall(), place("rubber_duck_toy", { height: 0.62 }),
      Promise.all(ids.map(async (id) => ({ id, object: await KEEPSAKES[id]!.make() }))),
    ]);
    return new Outside({ room, track, front, boards, nextHall, duck, toys });
  }
  /** What the railway comes out of. It says what it is. */
  private static async front(): Promise<THREE.Group> {
    const shape = new THREE.Shape([[-7.5, -0.4], [7.5, -0.4], [7.5, 4.6], [-7.5, 4.6]].map(([x, y]) => new THREE.Vector2(x, y)));
    shape.holes.push(archPath(0, 0.97));
    const group = await new Workbench("front").add("card", cutOut(shape, 0.12, 0.02)).glue();
    const name = new Label([{ text: "MINE", size: 1250, font: FONTS.hand, weight: 400 }], 2.4, 1.06, { background: "#c39a67", ink: "#a8372a" }, 0.05);
    name.mesh.position.set(-5.2, 3.5, 0.14);
    name.mesh.rotation.z = 0.05;
    return group.add(name.mesh);
  }
  private static async boards(): Promise<THREE.Group> {
    const bench = new Workbench("boards");
    const group = new THREE.Group();
    const brass = new Label(
      [
        { text: "IT IS THE YEAR 2140.", size: 122 },
        { text: "The last bitcoin has been mined. It was a Tuesday. We checked.", size: 72, weight: 500 },
        { text: "What people chose to share is in here:", size: 72, weight: 500 },
        { text: "deeds, weddings, weather, the recipe for bread.", size: 72, weight: 500 },
        { text: "Nobody owns it. You don't have to ask.", size: 72, weight: 500 },
        { text: "Anybody can read it.", size: 122 },
      ],
      2, 0.977, { background: "#e3bd68", ink: "#241806", border: "#3b290c", wear: 0.1 }, 0.16,
    );
    const frame = (width: number, height: number, x: number, y: number, z: number, turn: number, color: string) => {
      bench.add("paint", put(board(width, height, 0.09, 0.03), x, y, z, { turn }), color, 0.9);
      for (const side of [-1, 1]) bench.add("paint", put(turned(0.06, 0.07, y + 0.2, 20, 0.01), x + Math.cos(turn) * side * width * 0.4 - Math.sin(turn) * 0.09, (y + 0.2) / 2, z - Math.sin(turn) * side * width * 0.4 - Math.cos(turn) * 0.09), PAINT.cream, 0.8);
    };
    const pin = (label: Label, x: number, y: number, z: number, turn: number, along = 0) => {
      label.mesh.position.set(x + Math.sin(turn) * 0.05 + Math.cos(turn) * along, y, z + Math.cos(turn) * 0.05 - Math.sin(turn) * along);
      label.mesh.rotation.y = turn;
      group.add(label.mesh);
    };
    // Over the top of the blocks of the next hall, which stand in front of it.
    frame(2.2, 1.18, -2.75, 2.16, 0, 0.5, PAINT.navy);
    pin(brass, -2.75, 2.16, 0, 0.5);
    frame(3, 1.36, 3.05, 1.72, -0.3, -0.55, PAINT.green);
    for (const [i, lines] of NOTICES.entries()) pin(new Label(lines.map((line) => ({ ...line, size: line.size * 1.2 })), 0.86, 1.17, { background: "#fbf3df", ink: "#1f1a14", align: "left" }, 0.16), 3.05, 1.72, -0.3, -0.55, (i - 1) * 0.94);
    pin(new Label([{ text: "ONE DUCK. PAID IN FULL,", size: 74, font: FONTS.hand }, { text: "at the price on the day we filed.", size: 58, font: FONTS.hand, weight: 400 }], 1.05, 0.28, { background: "#ffd9cf", ink: "#33271d" }, 0.16), 3.05, 0.82, -0.3, -0.55, -0.4);
    return group.add(await bench.glue());
  }
  /** Four walls and a floor, and nothing in it yet. */
  private static async nextHall(): Promise<THREE.Group> {
    const bench = new Workbench("next-hall");
    for (const [i, x] of [-0.31, 0, 0.31].entries()) bench.add("paint", put(board(0.3, 0.09, 0.62, 0.015), x, 1.0, 0), [PAINT.yellow, PAINT.cream, PAINT.yellow][i]!, 0.7);
    for (const side of [-1, 1]) for (let i = 0; i < 2; i++) bench.add("paint", put(board(0.12, 0.3, 0.62, 0.015), side * 0.42, 1.2 + i * 0.3, 0), [PAINT.red, PAINT.teal, PAINT.blue, PAINT.pink][i * 2 + (side > 0 ? 1 : 0)]!, 0.9);
    for (let i = 0; i < 3; i++) bench.add("paint", put(board(0.3, 0.6, 0.09, 0.015), (i - 1) * 0.31, 1.35, -0.27), [PAINT.orange, PAINT.cream, PAINT.green][i]!, 0.9);
    bench.add("paint", put(turned(0.2, 0.2, 0.035, 36, 0.008), 0, 1.06, 0.03), PAINT.cream, 0.3);
    for (const [x, z] of [[-0.3, -0.2], [0.3, -0.2], [-0.3, 0.2], [0.3, 0.2]] as const) bench.add("wood", put(turned(0.035, 0.03, 0.96, 14, 0.004), x, 0.48, z));
    // The stool that whatever could go in it waits on.
    bench.add("paint", put(turned(0.46, 0.44, 0.07, 40, 0.02), 2.75, 0.98, 0.15), PAINT.red, 0.8);
    for (let i = 0; i < 3; i++) bench.add("wood", put(turned(0.03, 0.035, 0.96, 14, 0.004), 2.75 + Math.cos(i * 2.1) * 0.28, 0.48, 0.15 + Math.sin(i * 2.1) * 0.28));
    const group = await bench.glue();
    const label = new Label([{ text: "THE NEXT HALL", size: 74, font: FONTS.hand, weight: 400 }], 0.62, 0.13, { background: "#fbf0d4", ink: "#33271d" }, 0.2);
    label.mesh.position.set(0, 0.98, 0.33);
    return group.add(label.mesh);
  }

  private constructor(made: Made) {
    this.made = made;
  }

  start(ride: Ride): void {
    const { scene, tunnel } = ride;
    const { room, track, front, boards, nextHall, duck, toys } = this.made;
    const mouth = tunnel.endZ;
    const stop = mouth - INTO;
    room.group.position.z = mouth;
    front.position.z = mouth - 0.16;
    front.rotation.y = Math.PI;
    ride.daylight.setOpenings([...tunnel.openings, ...room.gaps(mouth, Math.round(-mouth / HALL_LENGTH) + 1)], [room.inside(mouth)]);
    // It was a lampshade all along, so that is what it does.
    this.machine.awake = 0.35;
    this.machine.group.scale.setScalar(0.42);
    this.machine.group.position.copy(room.hook);
    room.group.add(this.machine.group);
    this.lamp.position.copy(room.hook).add(new THREE.Vector3(0, -1.6, 1.5));
    this.lamp.castShadow = true;
    this.lamp.shadow.mapSize.setScalar(1024);
    this.lamp.shadow.radius = 2;
    room.group.add(this.lamp);
    scene.add(room.group, front, this.glow);

    const rails = new THREE.InstancedMesh(track.geometry, track.material, Math.ceil(INTO / 3.25));
    for (let i = 0; i < rails.count; i++) {
      rails.setMatrixAt(i, new THREE.Matrix4().makeTranslation(0, 0, mouth - i * 3.25));
      rails.setColorAt(i, new THREE.Color("#fff"));
    }
    rails.castShadow = rails.receiveShadow = true;
    rails.frustumCulled = false;
    scene.add(rails);
    boards.position.set(0, 0, stop + 7.2);
    duck.position.set(1.62, 0.02, stop + 7.9);
    duck.rotation.y = -0.5;
    nextHall.position.set(-1.35, 0, stop + 9.4);
    scene.add(boards, duck, nextHall);
    this.inside.position.set(0, 1.5, 0.1);
    nextHall.add(this.inside);

    this.outline = dashedBox(0.2, 0.24, 0.2);
    this.outline.position.set(0, 1.21, 0.03);
    this.outline.visible = false;
    nextHall.add(this.outline);
    this.socket = { id: "next-hall", on: nextHall, at: new THREE.Vector3(0, 1.08, 0.03), accepts: ({ id }) => id.startsWith("first-") };
    for (const [i, { id, object }] of toys.entries()) {
      object.scale.multiplyScalar(2.1);
      object.position.set(2.75 + (i - (toys.length - 1) / 2) * 0.28, 1.015, 0.15);
      nextHall.add(object);
      const grip: Extract<Grip, { verb: "carry" }> = { id: `first-${id}`, verb: "carry", on: nextHall, object, radius: 0.14, enabled: false, mass: 0.2, sockets: [this.socket], onDrop: (landed) => landed && this.settle(ride) };
      ride.hands.add(grip);
      this.grips.push(grip);
    }

    // A lamp for each of the people who came down. They were left on.
    const bulbs = new THREE.InstancedMesh(new THREE.SphereGeometry(0.1, 16, 12), new THREE.MeshBasicMaterial(), 26);
    const posts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 26; i++) {
      const row = Math.floor(i / 2);
      const x = (i % 2 ? 1 : -1) * (2.05 + (row % 3) * 0.55);
      const z = mouth - 2 - row * 1.75 - (i % 2) * 0.6;
      const y = 0.55 + (i % 4) * 0.16;
      bulbs.setMatrixAt(i, new THREE.Matrix4().makeTranslation(x, y, z));
      bulbs.setColorAt(i, new THREE.Color(otherColor(i)).multiplyScalar(2.6));
      posts.push(beam(0.05, y, 0.05, x, y / 2 - 0.05, z));
    }
    const pegs = new THREE.Mesh(mergeGeometries(posts), new THREE.MeshStandardMaterial({ color: PAINT.cream, roughness: 0.7 }));
    pegs.castShadow = true;
    scene.add(bulbs, pegs);
  }
  private settle(ride: Ride): void {
    if (this.isFilled) return;
    this.isFilled = true;
    for (const grip of this.grips) grip.enabled = false;
    ride.hands.breathing = [];
    this.outline!.visible = false;
    ride.services.audio.clunk(0.8);
    ride.services.audio.confirm();
    this.onFilled?.();
  }

  update(ride: Ride, dt: number): void {
    const { audio, input } = ride.services;
    const { room } = this.made;
    this.time += dt;
    const after = ride.tunnel.endZ - ride.z;
    const inside = smoothstep(-26, 3, after);
    for (const object of [room.group, this.made.front]) object.visible = after > -60;
    this.lamp.intensity = 3 * inside;
    this.glow.intensity = 0.03 * inside;
    audio.setSpace(1 - inside * 0.8);
    ride.cart.power = approach(ride.cart.power, 1 - smoothstep(-4, 6, after), 8, dt);
    ride.headroom = clamp(after / 8, 0, 1);
    this.machine.update(dt);
    this.filled = approach(this.filled, this.isFilled ? 1 : 0, 2, dt);
    this.inside.intensity = (this.outline?.visible ? 1.4 : 0) + this.filled * 7;
    if (this.home && input.justPressed("fast")) this.home();
  }

  async arrive(ride: Ride): Promise<void> {
    const { talk, audio, save } = ride.services;
    const { room, nextHall } = this.made;
    const at = (x: number, y: number, z: number) => room.group.localToWorld(new THREE.Vector3(x, y, z));
    const lines = MORNING.outside;
    while (talk.busy) await wait(0.2);
    await wait(2.2);
    ride.glanceAt = at(0.6, 6.4, -20);
    await wait(2);
    await talk.say(lines.slice(0, 3));
    await talk.say(lines.slice(3, 8));
    ride.glanceAt = at(room.hook.x, room.hook.y - 0.5, room.hook.z);
    await talk.say(lines.slice(8, 11));
    ride.glanceAt = at(0.65, 2.6, -25);
    await talk.say(lines.slice(11, 13));
    ride.glanceAt = nextHall.localToWorld(new THREE.Vector3(1.1, 1.1, 0));
    await talk.say(lines.slice(13));
    await this.goFirst(ride);
    ride.glanceAt = new THREE.Vector3(-2.75, 1.7, ride.tunnel.endZ - INTO + 7.2);
    await wait(1);
    await talk.say(MORNING.plaque);
    ride.glanceAt = null;
    await wait(2.6);
    await talk.say(MORNING.last);
    await wait(1.6);
    await talk.say(MORNING.reply);
    audio.confirm();
    await wait(2);
    ride.glanceAt = new THREE.Vector3(3.05, 1.6, ride.tunnel.endZ - INTO + 6.9);
    await wait(4);
    ride.glanceAt = null;
    save.data.finished = true;
    save.write();
    await new Promise<void>((done) => {
      this.home = done;
      ride.onLever = done;
    });
  }
  /** Something of the player's goes into a hall that is still empty. If they would rather not, the child does. */
  private async goFirst(ride: Ride): Promise<void> {
    this.outline!.visible = true;
    for (const grip of this.grips) grip.enabled = true;
    ride.hands.breathing = this.grips;
    ride.glanceAt = null;
    const filled = new Promise<void>((done) => (this.onFilled = done));
    const { talk } = ride.services;
    if (!(await Promise.race([filled.then(() => true), wait(PATIENCE).then(() => false)]))) {
      if (!ride.hands.held) {
        await talk.say(MORNING.first);
        if (!this.isFilled) ride.hands.help({ do: "carry", grip: this.grips[0]!, to: this.socket! });
      }
      await filled;
    }
    await wait(1.2);
  }
  dispose(): void {
    this.lamp.dispose();
  }
}
