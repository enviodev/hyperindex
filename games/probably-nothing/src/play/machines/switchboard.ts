import * as THREE from "three";
import { Crayon } from "../../cabin/crayon.ts";
import { approach, smoothstep } from "../../engine/math.ts";
import { markMoving } from "../../engine/raytrace-surface.ts";
import { canvasTexture, FONTS } from "../../engine/text.ts";
import type { Caller } from "../../story/script.ts";
import { litByHalls } from "../../world/hall-light.ts";
import { readable } from "../../world/toys.ts";
import { board, cord, PAINT, put, scrapWithPictures, turned as lathe, Workbench } from "../../world/workshop.ts";
import { withConstant } from "../../world/toy-shapes.ts";
import type { Grip, Socket } from "../hands.ts";
import { turned } from "./machine.ts";

/** From left to right, and what stands on each card. */
export const CALLERS = ["jar", "ticket", "envelope"] as const satisfies readonly Caller[];
const WORDS: Record<Caller, string> = { jar: "JAR", ticket: "TICKET", envelope: "ENVELOPE" };

/** Metres over the floor. */
export const BOARD_MIDDLE = 1.46;
const BOARD = { wide: 1, high: BOARD_MIDDLE, tall: 0.46, thick: 0.04 };
const FRONT = BOARD.thick / 2;
const PLACES = { apart: 0.31, lamp: 0.175, socket: 0.085, card: -0.105 };
const CARD = { wide: 0.25, tall: 0.21, pixels: 1600 };
const xOf = (caller: Caller): number => (CALLERS.indexOf(caller) - 1) * PLACES.apart;

/** Seconds: each lamp is on for so long, one after another, and then again. Never two at once. */
export const BLINKS = { on: 0.6, apart: 1.2, all: 3.6, edge: 0.18 };
/** 0 to 1: how brightly each lamp calls. */
export function calling(time: number, isCalm: boolean): number[] {
  return CALLERS.map((_, i) => {
    if (isCalm) return 0.5;
    const at = (((time - i * BLINKS.apart) % BLINKS.all) + BLINKS.all) % BLINKS.all;
    return smoothstep(0, BLINKS.edge, at) * (1 - smoothstep(BLINKS.on - BLINKS.edge, BLINKS.on, at));
  });
}
const LAMP = { radius: 0.034, out: new THREE.Color("#6b4a2a").multiplyScalar(0.5), lit: new THREE.Color(2.6, 1.75, 0.55) };

/** On the right, as the whistle stands before the left. Where the plug hangs with its tip up, and where its cord comes out of the board. */
const HOOK = new THREE.Vector3(0.565, -0.06, 0.03);
const CORD = { from: new THREE.Vector3(0.5, -0.2, 0), long: 1.05, radius: 0.011, pieces: 20, tail: 0.1 };

/** Three lamps blink over three pictures, and whoever the plug is put under is put through to the Helpline. Its origin is on the floor. */
export class Switchboard {
  readonly group = new THREE.Group();
  readonly grips: Grip[] = [];
  readonly sockets: Socket[] = [];
  /** Whoever has been put through. */
  connected: Caller | null = null;
  onConnected: ((caller: Caller) => void) | null = null;
  /** Somebody has pressed a picture, and the plug may go there by itself. */
  onAsked: ((caller: Caller) => void) | null = null;
  readonly plug: Grip;
  private readonly lamps: THREE.InstancedMesh;
  private readonly shares = CALLERS.map(() => 0);
  private readonly cord: THREE.Mesh;
  /** Where the end of the plug was when the cord was last drawn. */
  private readonly drawnTo = new THREE.Vector3(Infinity, 0, 0);
  private time = 0;

  static async load(): Promise<Switchboard> {
    const { wide, high, tall, thick } = BOARD;
    const stand = new Workbench("the switchboard").add("wood", put(board(wide, tall, thick, 0.014), 0, high, 0));
    for (const side of [-1, 1]) {
      stand.add("wood", put(board(0.06, high + tall / 2 - 0.03, 0.045, 0.01), side * 0.4, (high + tall / 2) / 2 - 0.015, -0.045));
      stand.add("wood", put(board(0.07, 0.05, 0.42, 0.012), side * 0.4, 0.025, -0.02));
    }
    stand.add("wood", put(board(0.76, 0.06, 0.03, 0.008), 0, 0.42, -0.05));
    stand.add("paint", put(board(wide + 0.03, 0.03, thick + 0.03, 0.008), 0, high + tall / 2, 0), PAINT.teal);
    for (const caller of CALLERS) {
      const x = xOf(caller);
      stand.add("paint", put(lathe(0.045, 0.05, 0.014, 20), x, high + PLACES.lamp, FRONT + 0.004, { tilt: Math.PI / 2 }), PAINT.navy);
      stand.add("paint", put(lathe(0.034, 0.038, 0.016, 20), x, high + PLACES.socket, FRONT + 0.004, { tilt: Math.PI / 2 }), PAINT.yellow);
      stand.add("paint", put(lathe(0.018, 0.018, 0.003, 12), x, high + PLACES.socket, FRONT + 0.0135, { tilt: Math.PI / 2 }), "#2c2230", 0);
    }
    // The clip that the plug hangs in, and the wire that comes along the floor from what hangs behind it.
    stand.add("paint", put(board(0.12, 0.022, 0.03, 0.006), HOOK.x - 0.03, high + HOOK.y, 0.008), PAINT.teal);
    stand.add("paint", cord([[0, 0.62, -3.1], [0.15, 0.12, -2.6], [0.35, 0.05, -1.6], [0.52, 0.06, -0.5], [0.52, 0.5, -0.06], [CORD.from.x, high + CORD.from.y, 0]], 0.02, 24), PAINT.navy, 0);
    const plug = new Workbench("the plug")
      .add("paint", put(lathe(0.036, 0.03, 0.1, 24), 0, 0, 0.06, { tilt: Math.PI / 2 }), PAINT.red)
      .add("paint", put(lathe(0.014, 0.014, 0.05, 16), 0, 0, -0.005, { tilt: Math.PI / 2 }), PAINT.yellow);
    await document.fonts.load(`400 40px ${FONTS.hand}`);
    const [made, red] = await Promise.all([stand.glue(), plug.glue()]);
    return new Switchboard(made, red);
  }
  private constructor(stand: THREE.Group, plug: THREE.Group) {
    this.group.name = "the switchboard and all that is on it";
    this.group.add(stand);
    const { high } = BOARD;
    this.lamps = new THREE.InstancedMesh(new THREE.SphereGeometry(LAMP.radius, 20, 12), new THREE.MeshBasicMaterial(), CALLERS.length);
    this.lamps.name = "lamps of the switchboard";
    this.lamps.frustumCulled = false;
    this.group.add(this.lamps);
    const paper = paperOf(drawCards());
    for (const [i, caller] of CALLERS.entries()) {
      const at = new THREE.Vector3(xOf(caller), high, FRONT);
      this.lamps.setMatrixAt(i, new THREE.Matrix4().makeTranslation(at.x, high + PLACES.lamp, FRONT + 0.012));
      const card = new THREE.Mesh(cardShape(i), paper);
      card.name = `card ${caller}`;
      card.receiveShadow = true;
      card.position.set(at.x, high + PLACES.card, FRONT + 0.004);
      this.group.add(card);
      const socket: Socket = { id: caller, on: this.group, at: new THREE.Vector3(at.x, high + PLACES.socket, FRONT + 0.012), turn: turned(0), snapsWithin: 0.07, accepts: () => this.connected === null };
      this.sockets.push(socket);
      this.grips.push({ id: `helpline-${caller}`, verb: "press", on: this.group, object: card, radius: 0.13, isWhole: true, enabled: false, onPress: () => this.onAsked?.(caller) });
    }
    plug.position.set(HOOK.x, high + HOOK.y, HOOK.z);
    plug.quaternion.copy(turned(Math.PI / 2));
    this.group.add(plug);
    this.plug = {
      id: "helpline-plug", verb: "carry", on: this.group, object: plug, radius: 0.09, mass: 0.2, enabled: false, sockets: [...this.sockets],
      onDrop: (socket) => {
        if (socket) this.connect(socket.id as Caller);
      },
    };
    this.grips.push(this.plug);
    this.cord = new THREE.Mesh(this.cordTo(this.endOfPlug()), (plug.children[0] as THREE.Mesh).material);
    this.cord.name = "cord of the plug";
    this.cord.frustumCulled = false;
    this.group.add(this.cord);
    for (const part of [plug, this.cord]) markMoving(part);
    this.shine();
  }

  /** Whether somebody may take hold of anything. */
  set isOpen(isOpen: boolean) {
    for (const grip of this.grips) grip.enabled = isOpen;
  }
  /** 0 to 1 each. */
  get lit(): readonly number[] {
    return this.shares;
  }
  socketOf(caller: Caller): Socket {
    return this.sockets.find(({ id }) => id === caller)!;
  }

  private connect(caller: Caller): void {
    if (this.connected) return;
    this.connected = caller;
    this.isOpen = false;
    this.onConnected?.(caller);
  }
  update(dt: number, isCalm: boolean): void {
    this.time += dt;
    const shares = calling(this.time, isCalm);
    for (const [i, caller] of CALLERS.entries()) this.shares[i] = this.connected ? approach(this.shares[i]!, Number(caller === this.connected), 5, dt) : shares[i]!;
    this.shine();
    // A tap on the plug answers whoever calls just then.
    if (this.plug.verb === "carry" && !this.connected) {
      const now = shares.indexOf(Math.max(...shares));
      this.plug.sockets.splice(0, 3, ...CALLERS.map((_, i) => this.sockets[(now + i) % CALLERS.length]!));
    }
    this.pullCord();
  }
  private shine(): void {
    const color = new THREE.Color();
    for (const [i, share] of this.shares.entries()) this.lamps.setColorAt(i, color.lerpColors(LAMP.out, LAMP.lit, share));
    this.lamps.instanceColor!.needsUpdate = true;
  }
  private endOfPlug(): THREE.Vector3 {
    return this.group.worldToLocal(this.plug.object.localToWorld(new THREE.Vector3(0, 0, CORD.tail)));
  }
  /** It hangs through, from the board to wherever the plug is. */
  private cordTo(to: THREE.Vector3): THREE.BufferGeometry {
    const from = new THREE.Vector3(0, BOARD.high, 0).add(CORD.from);
    const sinks = 0.5 * Math.sqrt(Math.max(0, CORD.long ** 2 - from.distanceToSquared(to))) + 0.01;
    const middle = from.clone().lerp(to, 0.5);
    const shape = cord([from.toArray(), [middle.x, Math.max(0.06, middle.y - sinks), Math.max(middle.z, 0.05)], to.toArray()], CORD.radius, CORD.pieces);
    return withConstant(shape, "color", new THREE.Color(PAINT.navy).toArray());
  }
  private pullCord(): void {
    const to = this.endOfPlug();
    if (to.distanceToSquared(this.drawnTo) < 1e-7) return;
    this.drawnTo.copy(to);
    const next = this.cordTo(to);
    for (const name of ["position", "normal"]) {
      const kept = this.cord.geometry.getAttribute(name) as THREE.BufferAttribute;
      kept.copyArray(next.getAttribute(name).array);
      kept.needsUpdate = true;
    }
    next.dispose();
  }
  dispose(): void {
    this.group.removeFromParent();
    scrapWithPictures(this.group);
  }
}

/** One paper has all three on it, and each card shows its third. */
function cardShape(index: number): THREE.PlaneGeometry {
  const shape = new THREE.PlaneGeometry(CARD.wide, CARD.tall);
  const uv = shape.getAttribute("uv");
  for (let i = 0; i < uv.count; i++) uv.setX(i, (uv.getX(i) + index) / CALLERS.length);
  return shape;
}
function paperOf(canvas: HTMLCanvasElement): THREE.MeshStandardMaterial {
  const map = canvasTexture(canvas);
  const paper = new THREE.MeshStandardMaterial({ map, roughness: 0.95, emissive: "#fff", emissiveMap: map, emissiveIntensity: 0.34, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
  litByHalls(paper);
  return readable(paper);
}
/** Somebody who can't read finds the picture, and nobody else is in doubt. */
function drawCards(): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  const [wide, high] = [Math.round(CARD.wide * CARD.pixels), Math.round(CARD.tall * CARD.pixels)];
  [canvas.width, canvas.height] = [wide * CALLERS.length, high];
  const context = canvas.getContext("2d")!;
  for (const [i, caller] of CALLERS.entries()) {
    context.setTransform(1, 0, 0, 1, i * wide, 0);
    context.fillStyle = "#fbf3df";
    context.fillRect(0, 0, wide, high);
    PICTURES[caller](new Crayon(context, 11 + i * 17));
    // In ink: wax is too pale to be read in the dark.
    context.font = `400 68px ${FONTS.hand}`;
    context.textAlign = "center";
    context.fillStyle = "#38312d";
    context.globalAlpha = 1;
    context.fillText(WORDS[caller], wide / 2, high - 16);
  }
  return canvas;
}
/** 400 wide, with 250 for the picture. */
const PICTURES: Record<Caller, (draw: Crayon) => void> = {
  jar: (draw) => {
    draw.shape([[138, 66], [262, 66], [284, 100], [284, 232], [116, 232], [116, 100]], "sky", "blue");
    for (const [x, y] of [[152, 204], [200, 206], [248, 204], [176, 168], [226, 166], [200, 132]] as const) draw.ball(x, y, 25, "yellow", 1, "orange");
    draw.box(130, 30, 140, 36, "red");
  },
  ticket: (draw) => {
    const bite = (x: number, way: number) => [[x, 100], [x + way * 24, 112], [x + way * 32, 134], [x + way * 24, 156], [x, 168]] as const;
    draw.shape([[50, 50], [350, 50], ...bite(350, -1), [350, 218], [50, 218], ...[...bite(50, 1)].reverse()], "pink", "red");
    draw.duck(208, 158, 50);
  },
  envelope: (draw) => {
    draw.box(60, 44, 280, 184, "tan", "brown").line([[60, 44], [200, 150], [340, 44]], "brown", 9);
    draw.box(268, 60, 56, 62, "yellow", "orange");
  },
};
