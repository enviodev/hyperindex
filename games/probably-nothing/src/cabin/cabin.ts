import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { approach, clamp } from "../engine/math.ts";
import { canvasTexture, FONTS, plateTexture, type PlateLook, type TextLine } from "../engine/text.ts";
import { brassPlate } from "../ride/endings.ts";
import type { Place, Services } from "../services.ts";
import { loadSurface, place, type SurfaceId } from "../world/assets.ts";
import { hallLamps } from "../world/hall-light.ts";
import { Printer } from "../world/printer.ts";
import { Screen } from "../world/screen.ts";
import { beam } from "../world/surfaces.ts";
import { Console, standBefore, type ConsoleEvents } from "./console.ts";

export type ThingId = "terminal" | "phone" | "door" | "stove" | "coats" | "tin" | "board" | "window" | "wire" | "clock" | "spike" | "send" | "poster" | "lamp" | "plates";
type Mood = "ordinary" | "dark" | "morning";

const HALF = 2.7;
const BACK = -1.5;
const FRONT = 2.3;
const CEILING = 2.62;
const DESK = 0.79;
const EYE = new THREE.Vector3(0, 1.5, 0.95);
const TELEVISION = 1.12;
const TUBE = { width: 0.397 * TELEVISION, height: 0.298 * TELEVISION };

interface Touchable {
  id: ThingId;
  object: THREE.Object3D;
}
export interface CabinState {
  /** Chapters ridden. */
  progress: number;
  /** The plates found so far, in order. */
  words: string[];
  slips: number;
  mood: Mood;
}

/** A warm room at the top of a mine. Everything the player can do between rides is a thing in it. */
export class Cabin implements Place {
  readonly scene = new THREE.Scene();
  readonly console: Console;
  readonly printer: Printer;
  onTouch: ((id: ThingId) => void) | null = null;
  /** Rings until it is picked up. */
  ringing = false;
  private ringIn = 0;
  private readonly services: Services;
  private readonly state: CabinState;
  private readonly screen: Screen;
  private readonly touchables: Touchable[] = [];
  private readonly ray = new THREE.Raycaster();
  private readonly look = { yaw: 0, pitch: -0.05 };
  private turn = 0;
  /** At the terminal. */
  private seated = false;
  private lean = 0;
  private readonly doorPanel = new THREE.Group();
  private doorGoal = 0;
  private readonly doorLamp = new THREE.MeshBasicMaterial();
  private readonly doorLight = new THREE.PointLight("#ff4020", 0.5, 2.4, 2);
  private readonly phoneLamp = new THREE.MeshBasicMaterial({ color: "#200" });
  private readonly fire = new THREE.PointLight("#ff7a2c", 5, 6.5, 2);
  private readonly fireGlow = new THREE.MeshBasicMaterial({ color: "#000" });
  private readonly overhead = new THREE.SpotLight("#ffd09a", 30, 9, 1.25, 0.85, 2);
  private readonly deskLight = new THREE.SpotLight("#ffc98a", 16, 5, 0.75, 0.6, 2);
  private readonly bounce = new THREE.HemisphereLight("#ffd9b0", "#5b3a22", 0.42);
  private readonly tube = new THREE.PointLight("#ffb055", 0.6, 2.2, 2);
  /** The portable one, for when the others are out. */
  private readonly torch = new THREE.SpotLight("#fff0d6", 0, 14, 0.24, 0.55, 2);
  private readonly torchModel: THREE.Group;
  torchHeld = false;
  private readonly snow: THREE.ShaderMaterial;
  private readonly plates: { mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial>; read: number }[] = [];
  onPlateRead: ((count: number) => void) | null = null;
  private readonly radio: THREE.Group;
  private radioLift = 0;
  private readonly sendKey: THREE.Mesh;
  private keyDip = 0;
  private time = 0;
  unlocked = false;

  static async load(services: Services, state: CabinState, events: ConsoleEvents): Promise<Cabin> {
    const surfaces = {} as Record<"planks" | "floor" | "metal" | "green" | "concrete", THREE.MeshStandardMaterial>;
    const wanted: [keyof typeof surfaces, SurfaceId][] = [["planks", "weathered_planks"], ["floor", "wooden_planks"], ["metal", "rusty_metal_04"], ["green", "green_metal_rust"], ["concrete", "concrete_wall_006"]];
    const [models] = await Promise.all([
      Promise.all([
        place("metal_office_desk"), place("desk_lamp_arm_01", { scale: 0.85 }), place("barrel_stove", { scale: 1.15 }), place("korean_public_payphone_01", { scale: 0.92 }),
        place("standing_chalkboard_01", { scale: 1.05 }), place("wall_clock", { scale: 1.15 }), place("Television_01", { scale: TELEVISION }),
        place("vintage_radio_transceiver", { scale: 0.92, only: (material) => material === "vintage_radio_transceiver" }), place("hanging_industrial_lamp", { scale: 0.62 }),
        place("rubber_boots", { scale: 0.95 }), place("binder_notebook", { scale: 0.8 }), place("portable_searchlight", { scale: 1.3 }), place("old_military_crate", { height: 0.45 }), place("GreenChair_01", { scale: 0.95 }),
      ]),
      ...wanted.map(async ([name, id]) => (surfaces[name] = await loadSurface(id))),
      services.voices.prepare("cabin"),
    ]);
    const names = ["desk", "lamp", "stove", "phone", "board", "clock", "television", "radio", "hanging", "boots", "binder", "searchlight", "crate", "chair"] as const;
    return new Cabin(services, state, events, surfaces, Object.fromEntries(names.map((name, i) => [name, models[i]!])) as Record<(typeof names)[number], THREE.Group>);
  }

  private constructor(
    services: Services,
    state: CabinState,
    events: ConsoleEvents,
    surfaces: Record<"planks" | "floor" | "metal" | "green" | "concrete", THREE.MeshStandardMaterial>,
    models: Record<"desk" | "lamp" | "stove" | "phone" | "board" | "clock" | "television" | "radio" | "hanging" | "boots" | "binder" | "searchlight" | "crate" | "chair", THREE.Group>,
  ) {
    this.services = services;
    this.state = state;
    const { scene } = this;
    const { planks, floor, metal, green } = surfaces;
    hallLamps.on = false;
    scene.background = new THREE.Color("#020202");
    scene.environment = services.environment;
    scene.environmentIntensity = 0.1;
    scene.add(this.bounce);
    const brass = new THREE.MeshStandardMaterial({ color: "#b08a4a", metalness: 1, roughness: 0.34 });
    const dark = new THREE.MeshStandardMaterial({ color: "#17130f", roughness: 0.6 });
    const solid = (geometry: THREE.BufferGeometry, material: THREE.Material, parent: THREE.Object3D = scene) => {
      const mesh = new THREE.Mesh(geometry, material);
      mesh.castShadow = mesh.receiveShadow = true;
      parent.add(mesh);
      return mesh;
    };
    const touch = (id: ThingId, object: THREE.Object3D) => this.touchables.push({ id, object });
    const set = (object: THREE.Object3D, x: number, y: number, z: number, turn = 0) => {
      object.position.set(x, y, z);
      object.rotation.y = turn;
      scene.add(object);
      return object;
    };

    // ---- The room ----
    const boards = (length: number, width: number, count: number, along: "x" | "z") =>
      mergeGeometries(Array.from({ length: count }, (_, i) => {
        const offset = (i + 0.5) * (width / count) - width / 2;
        const jitter = Math.sin(i * 91.7) * 0.005;
        return along === "x" ? beam(length, 0.03, width / count - 0.006, 0, jitter, offset, 1.4) : beam(width / count - 0.006, 0.03, length, offset, jitter, 0, 1.4);
      }));
    const depth = FRONT - BACK;
    const middle = (FRONT + BACK) / 2;
    solid(boards(depth, HALF * 2, 27, "z"), floor).position.set(0, -0.015, middle);
    solid(boards(HALF * 2, depth, 15, "x"), planks).position.set(0, CEILING, middle);
    const upright = (width: number, count: number) => boards(width, CEILING, count, "x").rotateX(Math.PI / 2);
    solid(upright(HALF * 2, 15), planks).position.set(0, CEILING / 2, BACK - 0.015);
    solid(upright(HALF * 2, 15), planks).position.set(0, CEILING / 2, FRONT + 0.015);
    for (const side of [-1, 1]) solid(upright(depth, 15).rotateY(Math.PI / 2), planks).position.set(side * (HALF + 0.015), CEILING / 2, middle);
    solid(mergeGeometries([-1.5, 0, 1.5].map((x) => beam(0.13, 0.17, depth, x, CEILING - 0.09, middle))), planks);
    solid(mergeGeometries([beam(HALF * 2, 0.12, 0.03, 0, 0.06, BACK + 0.015), beam(0.03, 0.12, depth, -HALF + 0.015, 0.06, middle), beam(0.03, 0.12, depth, HALF - 0.015, 0.06, middle)]), green);

    const lettering = (lines: TextLine[], width: number, height: number, look: PlateLook, seed = 3) => {
      const map = plateTexture(lines, Math.round(width * 1500), Math.round(height * 1500), look, seed);
      return solid(new THREE.PlaneGeometry(width, height), new THREE.MeshStandardMaterial({ map, roughness: 0.7 }));
    };

    // ---- The desk ----
    set(models.desk, 0, 0, -0.98);
    set(models.television, -0.02, DESK, -1.06);
    this.screen = new Screen(1024, 768, { ...TUBE, bulge: 0.03 });
    this.screen.mesh.position.set(-0.02 - 0.0364 * TELEVISION, DESK + 0.259 * TELEVISION, -1.06 + 0.262 * TELEVISION);
    scene.add(this.screen.mesh);
    this.tube.position.set(-0.05, DESK + 0.3, -0.35);
    scene.add(this.tube);
    this.console = new Console(services, this.screen, { ...events, leave: () => this.stand() });
    this.console.words = state.words;
    touch("terminal", models.television);
    touch("terminal", this.screen.mesh);

    // One radio, sitting on one biscuit tin.
    const tin = new THREE.Group();
    const tinSide = plateTexture([{ text: "GINGER BISCUITS", size: 58 }, { text: "KEEP IT SAFE", size: 34, weight: 500 }], 1024, 170, { background: "#7d1a17", ink: "#e8c987", border: "#e8c987", wear: 0.7 });
    tinSide.wrapS = THREE.RepeatWrapping;
    tinSide.repeat.x = 2;
    solid(new THREE.CylinderGeometry(0.19, 0.19, 0.1, 48, 1, true), new THREE.MeshStandardMaterial({ map: tinSide, metalness: 0.4, roughness: 0.4 }), tin).position.y = 0.05;
    solid(new THREE.CylinderGeometry(0.196, 0.196, 0.022, 48), new THREE.MeshStandardMaterial({ color: "#7d1a17", metalness: 0.45, roughness: 0.38 }), tin).position.y = 0.108;
    tin.rotation.y = 2.2;
    set(tin, -0.7, DESK, -1.02, 2.4);
    this.radio = models.radio;
    set(this.radio, -0.7, DESK + 0.12, -1.02, 0.42);
    touch("tin", tin);
    touch("tin", this.radio);

    set(models.lamp, 0.45, DESK, -1.22, -0.35);
    this.deskLight.position.set(0.4, DESK + 0.62, -0.88);
    this.deskLight.target.position.set(0.42, DESK, -0.72);
    this.deskLight.castShadow = true;
    this.deskLight.shadow.mapSize.setScalar(1024);
    this.deskLight.shadow.camera.near = 0.12;
    this.deskLight.shadow.normalBias = 0.01;
    scene.add(this.deskLight, this.deskLight.target);

    this.printer = new Printer(green, 0.3);
    set(this.printer.group, 0.68, DESK, -0.82, -0.32);

    const spike = new THREE.Group();
    solid(new THREE.CylinderGeometry(0.055, 0.06, 0.018, 28), brass, spike).position.y = 0.009;
    solid(new THREE.CylinderGeometry(0.0022, 0.003, 0.2, 8), brass, spike).position.y = 0.1;
    const slip = plateTexture([{ text: "did it arrive?", size: 60, font: FONTS.typed, weight: 400 }], 400, 130, { background: "#e4dabd", ink: "#1e1813" });
    const slipMaterial = new THREE.MeshStandardMaterial({ map: slip, roughness: 0.95, side: THREE.DoubleSide });
    for (let i = 0; i < Math.min(16, 5 + state.slips); i++) {
      const paper = solid(new THREE.PlaneGeometry(0.15, 0.049).rotateX(-Math.PI / 2 + 0.06 * Math.sin(i * 4)), slipMaterial, spike);
      paper.position.y = 0.024 + i * 0.0075;
      paper.rotation.y = i * 2.4;
    }
    set(spike, 0.93, DESK, -0.62);
    touch("spike", spike);

    const send = new THREE.Group();
    solid(new THREE.BoxGeometry(0.15, 0.03, 0.1), green, send).position.y = 0.015;
    this.sendKey = solid(new THREE.CylinderGeometry(0.03, 0.032, 0.03, 28), new THREE.MeshStandardMaterial({ color: "#8d1f16", roughness: 0.35 }), send);
    this.sendKey.position.y = 0.042;
    const label = lettering([{ text: "SEND", size: 24 }], 0.07, 0.022, { background: "#ddd6c2", ink: "#1f1c18" });
    label.rotation.x = -Math.PI / 2;
    label.position.set(0, 0.0315, 0.038);
    send.add(label);
    if (state.progress < 11) {
      const tape = lettering([{ text: "OUT OF GAS", size: 28, font: FONTS.typed, weight: 700 }], 0.13, 0.028, { background: "#d8c98a", ink: "#2b1c0c", wear: 0.3 });
      tape.rotation.set(-Math.PI / 2, 0, 0.16);
      tape.position.set(0, 0.06, 0);
      send.add(tape);
    }
    set(send, 0.36, DESK, -0.6, -0.14);
    touch("send", send);

    set(models.binder, -0.52, DESK, -0.62, 0.35);
    this.torchModel = models.searchlight;
    set(this.torchModel, -0.86, DESK, -0.66, 2.7);
    touch("lamp", this.torchModel);

    // ---- The wall behind it ----
    for (let i = 0; i < 12; i++) {
      const x = -1.02 + (i % 6) * 0.43;
      const y = 2.02 - Math.floor(i / 6) * 0.26;
      const word = state.words[i];
      const nail = solid(new THREE.CylinderGeometry(0.004, 0.004, 0.05, 6).rotateX(Math.PI / 2), brass);
      nail.position.set(x, y + 0.075, BACK + 0.02);
      if (!word) continue;
      const plate = brassPlate(word.toUpperCase(), 0.38, 0.15);
      plate.position.set(x, y, BACK + 0.028);
      plate.rotation.set(-0.05, 0, Math.sin(i * 5.3) * 0.03);
      scene.add(plate);
      this.plates.push({ mesh: plate, read: 0 });
      touch("plates", plate);
    }
    set(models.clock, 0.06, 2.24, BACK + 0.01);
    touch("clock", models.clock);

    // The window. It is very even snow.
    this.snow = snowScreen();
    const pane = new THREE.Mesh(new THREE.PlaneGeometry(0.92, 0.82), this.snow);
    pane.position.set(-1.83, 1.62, BACK + 0.012);
    scene.add(pane);
    const frame = [beam(1.06, 0.07, 0.07, 0, 0.44, 0), beam(1.16, 0.05, 0.16, 0, -0.45, 0.04), beam(0.07, 0.9, 0.07, -0.49, 0, 0), beam(0.07, 0.9, 0.07, 0.49, 0, 0), beam(0.03, 0.84, 0.04, 0, 0, 0), beam(0.94, 0.03, 0.04, 0, 0.05, 0)];
    solid(mergeGeometries(frame), planks).position.set(-1.83, 1.62, BACK + 0.035);
    touch("window", pane);
    if (state.mood !== "morning") {
      const cold = new THREE.PointLight("#8fb0e8", 0.7, 2.6, 2);
      cold.position.set(-1.8, 1.6, BACK + 0.45);
      scene.add(cold);
    }

    set(models.phone, 1.72, 1.02, BACK + 0.17);
    solid(mergeGeometries([beam(0.52, 0.04, 0.36, 1.72, 1, BACK + 0.18), beam(0.04, 0.2, 0.28, 1.55, 0.9, BACK + 0.14), beam(0.04, 0.2, 0.28, 1.89, 0.9, BACK + 0.14)]), planks);
    const lampOnPhone = new THREE.Mesh(new THREE.SphereGeometry(0.018, 14, 10), this.phoneLamp);
    lampOnPhone.position.set(1.72, 1.79, BACK + 0.14);
    scene.add(lampOnPhone);
    touch("phone", models.phone);
    const cable = new THREE.CatmullRomCurve3([[1.9, 1.2, -1.42], [2.12, 1.05, -1.47], [2.2, 0.75, -1.48], [2.22, 0.3, -1.48], [2.24, -0.05, -1.46]].map(([x, y, z]) => new THREE.Vector3(x, y, z)));
    const wire = solid(new THREE.TubeGeometry(cable, 30, 0.008, 8), dark);
    solid(new THREE.TorusGeometry(0.03, 0.012, 8, 20).rotateX(Math.PI / 2), metal).position.set(2.24, 0.01, -1.46);
    touch("wire", wire);
    const hitWire = new THREE.Mesh(new THREE.BoxGeometry(0.16, 1.2, 0.1), new THREE.MeshBasicMaterial({ visible: false }));
    hitWire.position.set(2.19, 0.6, -1.45);
    scene.add(hitWire);
    touch("wire", hitWire);

    // ---- The right wall: the door, and the pegs ----
    const doorZ = 0.15;
    const doorway = new THREE.Group();
    doorway.position.set(HALF, 0, doorZ);
    doorway.rotation.y = -Math.PI / 2;
    scene.add(doorway);
    solid(mergeGeometries([beam(0.11, 2.16, 0.12, -0.55, 1.08, 0.03), beam(0.11, 2.16, 0.12, 0.55, 1.08, 0.03), beam(1.21, 0.12, 0.12, 0, 2.15, 0.03)]), green, doorway);
    const beyond = new THREE.Mesh(new THREE.PlaneGeometry(1, 2.1), new THREE.MeshBasicMaterial({ color: "#000" }));
    beyond.position.set(0, 1.05, 0.004);
    doorway.add(beyond);
    this.doorPanel.position.set(-0.49, 0, 0.03);
    doorway.add(this.doorPanel);
    solid(mergeGeometries([beam(0.98, 2.06, 0.05, 0.49, 1.03, 0), ...[0.3, 1.03, 1.8].map((y) => beam(0.94, 0.13, 0.03, 0.49, y, 0.035))]), planks, this.doorPanel);
    solid(mergeGeometries([new THREE.CylinderGeometry(0.012, 0.012, 0.18, 10).translate(0.88, 1.03, 0.085), new THREE.BoxGeometry(0.02, 0.02, 0.06).translate(0.88, 1.1, 0.055), new THREE.BoxGeometry(0.02, 0.02, 0.06).translate(0.88, 0.96, 0.055)].map((part) => part.toNonIndexed())), brass, this.doorPanel);
    const facing = state.mood === "morning" ? "OUT" : "TO THE LEDGER";
    const sign = lettering([{ text: facing, size: 105 }, { text: state.mood === "morning" ? "MIND THE STEP" : "THIS WAY DOWN", size: 58, weight: 500 }], 0.52, 0.18, { background: "#17352c", ink: "#ece5cf", border: "#ece5cf", wear: 0.8 });
    sign.position.set(0.49, 1.5, 0.056);
    this.doorPanel.add(sign);
    const stencil = lettering([{ text: "US-EAST-1", size: 84 }], 0.52, 0.09, { background: "#c9b88a", ink: "#2a1c10", wear: 1 }, 9);
    stencil.position.set(0, 2.36, 0.012);
    doorway.add(stencil);
    const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.035, 18, 12), this.doorLamp);
    bulb.position.set(0.42, 2.32, 0.06);
    this.doorLight.position.set(0.42, 2.25, 0.25);
    doorway.add(bulb, this.doorLight);
    touch("door", this.doorPanel);

    const pegs = new THREE.Group();
    pegs.position.set(HALF, 1.72, -0.98);
    pegs.rotation.y = -Math.PI / 2;
    scene.add(pegs);
    solid(beam(1, 0.11, 0.025, 0, 0, 0.015), planks, pegs);
    for (const [i, name] of ["NONCE", "MAX", "SER", ""].entries()) {
      const x = -0.37 + i * 0.245;
      solid(new THREE.CylinderGeometry(0.011, 0.014, 0.09, 10).rotateX(Math.PI / 2 - 0.25).translate(x, 0, 0.06), brass, pegs);
      const plate = name ? lettering([{ text: name, size: 38 }], 0.13, 0.035, { background: "#a98d57", ink: "#1b1409", wear: 0.5 }, i) : solid(new THREE.PlaneGeometry(0.13, 0.035), metal);
      plate.position.set(x, 0.095, 0.006);
      pegs.add(plate);
      if (!name) continue;
      // The last lot's coats.
      const coat = solid(coatGeometry(i), new THREE.MeshStandardMaterial({ color: ["#8a6a1f", "#3f4438", "#5b2f27"][i]!, roughness: 0.72, side: THREE.DoubleSide }), pegs);
      coat.position.set(x, -0.02, 0.085);
      if (i !== 0) continue;
      const helmet = solid(new THREE.SphereGeometry(0.1, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, 0.8, 1.15), new THREE.MeshStandardMaterial({ color: "#b8860b", roughness: 0.4 }), pegs);
      helmet.position.set(x, 0.005, 0.1);
      solid(new THREE.CylinderGeometry(0.118, 0.122, 0.008, 28), helmet.material, pegs).position.set(x, 0.005, 0.105);
    }
    touch("coats", pegs);
    set(models.boots, HALF - 0.32, 0, -1.02, -1.4);

    // ---- The left wall: the stove, the poster, the board ----
    set(models.stove, -2.18, 0, -0.28, 0.95);
    solid(new THREE.CylinderGeometry(0.07, 0.07, 1.7, 20), dark).position.set(-2.18, 0.95 + 0.85, -0.28);
    this.fire.position.set(-1.72, 0.45, 0.02);
    scene.add(this.fire);
    const glow = new THREE.Mesh(new THREE.PlaneGeometry(0.17, 0.05), this.fireGlow);
    glow.position.set(-1.935, 0.3, -0.105);
    glow.rotation.y = 0.95;
    scene.add(glow);
    touch("stove", models.stove);
    set(models.crate, -2.32, 0, 0.55, 1.5);
    const poster = lettering(
      [{ text: "HAVE YOU TRIED", size: 92 }, { text: "RESYNCING?", size: 150 }, { text: " ", size: 40 }, { text: "IT FIXES EVERYTHING", size: 54, weight: 500 }],
      0.62, 0.44, { background: "#b8331f", ink: "#f0e2c0", border: "#f0e2c0", wear: 0.9 }, 5,
    );
    poster.position.set(-HALF + 0.008, 1.62, 0.52);
    poster.rotation.set(0, Math.PI / 2, 0.02, "YXZ");
    touch("poster", poster);
    set(models.board, -1.98, 0, 1.45, 1.95);
    const days = state.progress >= 6 ? "36,500" : String(Math.max(0, 3 - (state.progress % 4)));
    const chalk = chalkTexture(days);
    const writing = new THREE.Mesh(new THREE.PlaneGeometry(0.74, 0.62), new THREE.MeshStandardMaterial({ map: chalk, transparent: true, roughness: 1, emissiveMap: chalk, emissive: "#ffffff", emissiveIntensity: 0.12, polygonOffset: true, polygonOffsetFactor: -4 }));
    writing.position.set(0, 1.03, 0.09);
    writing.rotation.x = -0.13;
    models.board.add(writing);
    touch("board", models.board);
    set(models.chair, 1.5, 0, 1.55, -2.4);

    // ---- The light ----
    const top = new THREE.Box3().setFromObject(models.hanging).max.y;
    models.hanging.position.set(0.15, CEILING - top - 0.05, 0.35);
    scene.add(models.hanging);
    this.overhead.position.set(0.15, CEILING - top * 0.82, 0.35);
    this.overhead.target.position.set(0.1, 0, -0.1);
    this.overhead.castShadow = true;
    this.overhead.shadow.mapSize.setScalar(services.gfx.shadowSize);
    this.overhead.shadow.camera.near = 0.3;
    this.overhead.shadow.normalBias = 0.015;
    this.overhead.shadow.radius = 3;
    scene.add(this.overhead, this.overhead.target);
    this.torch.castShadow = true;
    this.torch.shadow.mapSize.setScalar(1024);
    this.torch.shadow.camera.near = 0.2;
    scene.add(this.torch, this.torch.target);
    if (state.mood === "dark") {
      this.overhead.intensity = 0;
      this.deskLight.intensity = 0;
      this.fire.intensity = 0.1;
      this.bounce.intensity = 0.05;
      scene.environmentIntensity = 0.02;
    }

    const { audio, talk, gfx } = services;
    talk.printer = this.printer;
    talk.pan = { radio: -0.5, telephone: 0.55, intercom: 0, air: 0 };
    this.printer.onStrike = () => audio.strike();
    gfx.onQuality = (size) => {
      const { shadow } = this.overhead;
      shadow.mapSize.setScalar(size);
      shadow.map?.dispose();
      shadow.map = null;
    };
    gfx.grey = state.mood === "dark" ? 0.35 : 0;
    gfx.exposure = state.mood === "morning" ? 1.15 : 1;
    audio.setSpace(0.12);
    audio.setWind(state.mood === "dark" ? 0.01 : 0.07);
    this.console.update(1);
    this.moveCamera(1);
  }

  /** Sits down at the terminal. */
  sit(): void {
    if (this.seated) return;
    this.seated = true;
    this.services.input.onKey = (event) => this.console.key(event);
  }
  stand(): void {
    this.seated = false;
    this.services.input.onKey = null;
  }
  get atTerminal(): boolean {
    return this.seated;
  }
  openDoor(): Promise<void> {
    this.doorGoal = 1.35;
    this.services.audio.door(1.2);
    return new Promise((done) => setTimeout(done, 900));
  }
  pressSend(): void {
    this.keyDip = 1;
    this.services.audio.key();
  }
  liftRadio(): void {
    this.radioLift = 1;
  }
  takeTorch(): void {
    this.torchHeld = true;
    this.torchModel.visible = false;
    this.services.audio.clunk(0.6);
  }
  /** The window goes dark, once everybody knows. */
  windowOff(): void {
    this.snow.uniforms["uOn"]!.value = 0;
  }

  private under(): ThingId | null {
    const hits = this.ray.intersectObjects(this.touchables.map(({ object }) => object), true);
    for (const { object } of hits) {
      for (let node: THREE.Object3D | null = object; node; node = node.parent) {
        const found = this.touchables.find((entry) => entry.object === node);
        if (found) return found.id;
      }
    }
    return null;
  }

  update(dt: number): void {
    const { input, audio, gfx, talk } = this.services;
    this.time += dt;
    this.moveCamera(dt);
    const canvas = gfx.renderer.domElement;
    this.ray.setFromCamera(new THREE.Vector2(input.aim.x, input.aim.y), gfx.camera);
    let pointer = "default";
    if (this.seated) {
      const hit = this.ray.intersectObject(this.screen.mesh)[0];
      if (this.console.point(hit?.uv ?? null)) pointer = "pointer";
      if (this.lean > 0.75 && input.justPressed("press")) {
        if (hit) this.console.press();
        else this.console.back();
      }
      if (input.justPressed("pause")) this.console.back();
    } else {
      const id = this.under();
      if (id) pointer = "pointer";
      if (id && this.lean < 0.4 && input.justPressed("press")) this.onTouch?.(id);
      if (input.justPressed("skip") || (input.justPressed("press") && !id)) talk.skip();
      if (input.justPressed("pause") && this.lean < 0.2) {
        this.console.open("settings");
        this.sit();
      }
    }
    canvas.style.cursor = this.torchHeld ? "none" : pointer;
    this.console.update(dt);
    this.printer.update(dt);

    // Embers. Slow, and never by much.
    const ember = 0.86 + 0.09 * Math.sin(this.time * 2.3) + 0.05 * Math.sin(this.time * 5.1 + 1);
    const lit = this.state.mood === "dark" ? 0.04 : 1;
    this.fire.intensity = 5 * ember * lit;
    this.fireGlow.color.setRGB(3.4 * ember * lit, 1.0 * ember * lit, 0.2 * ember * lit);
    if (this.unlocked) this.doorLamp.color.setRGB(0.4, 2.6, 0.7);
    else this.doorLamp.color.setRGB(2, 0.16, 0.08);
    this.doorLight.color.set(this.unlocked ? "#58ff8c" : "#ff4020");
    this.doorPanel.rotation.y = approach(this.doorPanel.rotation.y, -this.doorGoal, 2.4, dt);
    this.ringIn -= dt;
    if (this.ringing && this.ringIn <= 0) {
      this.ringIn = 3;
      audio.ring();
    }
    const flash = this.ringing && this.ringIn > 1.7 ? 1 : 0;
    this.phoneLamp.color.setRGB(0.1 + flash * 3.4, 0.02 + flash * 0.35, 0.02);
    this.snow.uniforms["uTime"]!.value = this.time;
    this.keyDip = approach(this.keyDip, 0, 5, dt);
    this.sendKey.position.y = 0.042 - this.keyDip * 0.014;
    if (this.radioLift) {
      this.radio.position.x = approach(this.radio.position.x, -0.98, 2.5, dt);
      this.radio.position.y = approach(this.radio.position.y, DESK, 2.5, dt);
      this.radio.position.z = approach(this.radio.position.z, -1.12, 2.5, dt);
    }
    this.shineTorch(dt);
  }

  private shineTorch(dt: number): void {
    this.torch.intensity = approach(this.torch.intensity, this.torchHeld ? 46 : 0, 4, dt);
    if (!this.torchHeld) return;
    const { camera } = this.services.gfx;
    this.torch.position.set(0.22, -0.2, 0).applyQuaternion(camera.quaternion).add(camera.position);
    this.torch.target.position.copy(this.ray.ray.direction).multiplyScalar(3).add(this.ray.ray.origin);
    const direction = this.torch.target.position.clone().sub(this.torch.position).normalize();
    for (const plate of this.plates) {
      const angle = plate.mesh.position.clone().sub(this.torch.position).normalize().angleTo(direction);
      const before = plate.read;
      if (angle < 0.085 && !this.seated) plate.read = Math.min(1, plate.read + dt / 0.35);
      plate.mesh.material.emissiveIntensity = 0.05 + plate.read * 0.5;
      if (before < 1 && plate.read === 1) {
        this.services.audio.plate();
        this.onPlateRead?.(this.plates.filter(({ read }) => read === 1).length);
      }
    }
  }

  private moveCamera(dt: number): void {
    const { input, gfx } = this.services;
    const { camera } = gfx;
    // Looking towards an edge turns the head that way.
    const push = Math.sign(input.aim.x) * Math.max(0, Math.abs(input.aim.x) - 0.5) * 2;
    const turning = this.seated || (input.usesTouch && !input.held.has("press")) ? 0 : push;
    this.turn = clamp(this.turn - turning * dt * 1.9, -1.55, 1.75);
    this.look.yaw = approach(this.look.yaw, this.turn - input.aim.x * 0.16, 6, dt);
    this.look.pitch = approach(this.look.pitch, input.aim.y * 0.34 - 0.13, 6, dt);
    this.lean = approach(this.lean, this.seated ? 1 : 0, 4.5, dt);
    if (this.seated && this.lean > 0.995) this.lean = 1;
    const wide = clamp(62 + (1.5 - camera.aspect) * 14, 62, 78);
    camera.fov = wide + (40 - wide) * this.lean;
    camera.updateProjectionMatrix();
    const breath = gfx.reducedMotion ? 0 : Math.sin(this.time * 1.4) * 0.004;
    const position = EYE.clone();
    position.y += breath;
    const quaternion = new THREE.Quaternion().setFromEuler(new THREE.Euler(this.look.pitch, this.look.yaw, 0, "YXZ"));
    if (this.lean > 0.001) {
      const before = standBefore(this.screen.mesh, TUBE, camera, camera.fov);
      const ease = this.lean * this.lean * (3 - 2 * this.lean);
      position.lerp(before.position, ease);
      quaternion.slerp(before.quaternion, ease);
    }
    camera.position.copy(position);
    camera.quaternion.copy(quaternion);
    camera.updateMatrixWorld();
  }

  /** For tests: as if the torch had been over every plate. */
  readAllPlates(): void {
    for (const plate of this.plates) plate.read = 1;
    this.onPlateRead?.(this.plates.length);
  }
  /** Turns the player's head, for something they shouldn't miss. */
  lookTowards(yaw: number): void {
    this.turn = yaw;
  }

  dispose(): void {
    const { talk, gfx, input } = this.services;
    talk.printer = null;
    gfx.onQuality = null;
    input.onKey = null;
    gfx.renderer.domElement.style.cursor = "";
    this.screen.dispose();
    this.printer.dispose();
    for (const light of [this.overhead, this.deskLight, this.torch]) light.shadow.map?.dispose();
  }
}

/** Something waxed, hanging from one point. */
function coatGeometry(seed: number): THREE.BufferGeometry {
  const around = 40;
  const down = 22;
  const geometry = new THREE.PlaneGeometry(1, 1, around, down);
  const position = geometry.getAttribute("position");
  for (let i = 0; i < position.count; i++) {
    const angle = (position.getX(i) + 0.5) * Math.PI * 2;
    const t = 0.5 - position.getY(i);
    const shoulders = Math.min(1, t * 6) ** 0.55;
    const width = 0.02 + shoulders * (0.095 + t * 0.045);
    const fold = 1 + 0.13 * Math.sin(angle * 7 + seed * 2) * t + 0.08 * Math.sin(angle * 3 + seed + t * 5) * t;
    position.setXYZ(i, Math.cos(angle) * width * fold + Math.sin(t * 7 + seed) * 0.006, -t * (0.86 + seed * 0.07), Math.sin(angle) * width * 0.46 * fold);
  }
  geometry.computeVertexNormals();
  return geometry;
}

function chalkTexture(days: string): THREE.Texture {
  const canvas = document.createElement("canvas");
  canvas.width = 740;
  canvas.height = 620;
  const context = canvas.getContext("2d")!;
  context.textAlign = "center";
  const chalk = (text: string, y: number, size: number) => {
    context.font = `500 ${size}px ${FONTS.sign}`;
    for (let i = 0; i < 5; i++) {
      context.fillStyle = `rgba(236,232,218,${0.16 + i * 0.05})`;
      context.fillText(text, 370 + Math.sin(i * 9) * 1.8, y + Math.cos(i * 7) * 1.8);
    }
  };
  // Where the last number was, and the one before.
  context.fillStyle = "rgba(225,222,210,.07)";
  for (let i = 0; i < 14; i++) {
    context.beginPath();
    context.ellipse(370 + Math.sin(i * 5) * 130, 390 + Math.cos(i * 3) * 50, 130, 36, i, 0, 7);
    context.fill();
  }
  chalk("DAYS SINCE", 105, 92);
  chalk("LAST EXPLOIT", 200, 92);
  chalk(days, 470, days.length > 2 ? 210 : 260);
  // Dust: chalk only catches the high spots.
  context.globalCompositeOperation = "destination-out";
  for (let i = 0; i < 5200; i++) {
    context.fillStyle = `rgba(0,0,0,${Math.random() * 0.8})`;
    context.fillRect(Math.random() * 740, Math.random() * 620, 2, 2);
  }
  return canvasTexture(canvas);
}

/** What the window shows. Snow, at night, and it never lands on anything. */
function snowScreen(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uOn: { value: 1 } },
    vertexShader: /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */ `
      uniform float uTime, uOn; varying vec2 vUv;
      float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      void main() {
        vec3 color = mix(vec3(0.035, 0.05, 0.085), vec3(0.012, 0.02, 0.045), vUv.y);
        color = mix(vec3(0.12, 0.14, 0.18), color, smoothstep(0.16, 0.2, vUv.y + sin(vUv.x * 7.0) * 0.015));
        for (int layer = 0; layer < 4; layer++) {
          float scale = 9.0 + float(layer) * 6.0;
          vec2 p = vUv * scale + vec2(sin(uTime * 0.3 + float(layer)) * 0.4, uTime * (1.6 - float(layer) * 0.2));
          vec2 cell = floor(p);
          vec2 flake = fract(p) - 0.5 - (vec2(hash(cell + float(layer) * 17.0), hash(cell + 31.0)) - 0.5) * 0.7;
          color += vec3(0.55, 0.6, 0.7) * smoothstep(0.12, 0.02, length(flake)) * (0.7 - float(layer) * 0.13);
        }
        gl_FragColor = vec4(color * uOn + vec3(0.004), 1.0);
      }
    `,
  });
}
