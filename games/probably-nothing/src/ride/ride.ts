import * as THREE from "three";
import type { Chapter } from "../../shared/chapters.ts";
import type { LevelData } from "../../shared/types.ts";
import type { SongId } from "../engine/audio.ts";
import { approach, clamp } from "../engine/math.ts";
import type { Place, Services } from "../services.ts";
import { BARKS, ENVELOPES, STORY, type Line } from "../story/script.ts";
import { formatAnswer } from "../story/lines.ts";
import { Console, standBefore } from "../cabin/console.ts";
import { Cart, TUBE } from "../world/cart.ts";
import { Dust } from "../world/dust.ts";
import { hallLamps, HALL_LENGTH } from "../world/hall-light.ts";
import { line } from "../world/line.ts";
import { LINES } from "./lines.ts";
import { clearScreen, PHOSPHOR_DIM, write } from "../world/screen.ts";
import { COLD, Tunnel, type Hall, type StyleId, type ThingRecord } from "../world/tunnel.ts";
import type { Ending } from "./endings.ts";
import { loadEnding } from "./endings.ts";
import type { SetPiece } from "./set-piece.ts";
import { loadSetPiece } from "./set-pieces.ts";
import type { Spot } from "./spot.ts";

const CRUISE = 6.4;
const FAST = 13;
const REACH = 23;
const DWELL_SECONDS = 0.2;
/** Metres of tunnel left when the cart starts to brake. */
const BRAKING = 9;

const LOOKS: Record<string, { style: StyleId; song: SongId; fog: number; lamp?: number }> = {
  genesis: { style: "nursery", song: "bright", fog: 0.024 },
  dao: { style: "courthouse", song: "grand", fog: 0.028 },
  kitties: { style: "wool", song: "silly", fog: 0.028 },
  defi: { style: "market", song: "silly", fog: 0.028 },
  jpegs: { style: "theatre", song: "grand", fog: 0.026 },
  peg: { style: "towers", song: "grief", fog: 0.036 },
  merge: { style: "winter", song: "engine", fog: 0.034 },
  halt: { style: "makeBelieve", song: "grief", fog: 0.03 },
  weekend: { style: "bank", song: "uneasy", fog: 0.03 },
  letters: { style: "cutouts", song: "uneasy", fog: 0.044 },
  head: { style: "unfinished", song: "engine", fog: 0.036 },
  locks: { style: "lightsOn", song: "uneasy", fog: 0.03 },
  dyor: { style: "denim", song: "cabin", fog: 0.028 },
  morning: { style: "morning", song: "together", fog: 0.012 },
};

export interface RideResult {
  read: number;
  halls: number;
  records: number;
}

/** Down the mine and as far as the chapter goes. */
export class Ride implements Place {
  readonly scene = new THREE.Scene();
  /** The driver's eyes in line space, where the whole ride is worked out. What is drawn is seen from where the line bends them to. */
  readonly camera = new THREE.PerspectiveCamera(62, 1, 0.03, 900);
  readonly services: Services;
  readonly chapter: Chapter;
  readonly level: LevelData;
  readonly tunnel: Tunnel;
  readonly cart: Cart;
  readonly result: RideResult = { read: 0, halls: 0, records: 0 };
  private readonly dust = new Dust();
  private readonly setPiece: SetPiece;
  private readonly ending: Ending;
  private readonly aimPoint = new THREE.Vector3(0, 1.5, -12);
  private readonly ray = new THREE.Raycaster();
  private readonly look = { yaw: 0, pitch: 0 };
  private readonly lines: { hall: number; lines: Line[] }[];
  private readonly barked = new Set<string>();
  private run = 0;
  private sinceRead = 9;
  private lastHall = -1;
  private joint = 0;
  private screenIn = 0;
  private arrived = false;
  private left = false;
  z = 3;
  speed = 0;
  charge = 1;
  fast = false;
  braked = false;
  /** Set pieces hold the cart back with this: 0 stops it. */
  hold = 1;
  /** 0 to 1: how far the driver can turn to look round. Out in the open, a lot further. */
  headroom = 0;
  /** Something the driver turns to by themselves. */
  glanceAt: THREE.Vector3 | null = null;
  /** Things that aren't records and still answer to the lamp. */
  readonly spots: Spot[] = [];
  onDone: ((result: RideResult) => void) | null = null;
  /** Back to the cabin without seeing the end of it. */
  onQuit: (() => void) | null = null;
  /** The settings, on the cart's own set, with the brake on. */
  private readonly console: Console;
  private lean = 0;

  static async load(services: Services, chapter: Chapter, source: LevelData, look: string = chapter.id): Promise<Ride> {
    const { style } = LOOKS[look]!;
    const level = structuredClone(source);
    const envelope = look === chapter.id ? ENVELOPES[chapter.id] : undefined;
    const block = envelope && level.blocks[envelope.hall];
    if (block) block.targets = [{ kind: "envelope", label: "0xINES to 0xLUCIA  $140", tx: "did it arrive?" }, ...block.targets.slice(0, 7)];
    const [tunnel, cart, setPiece, ending] = await Promise.all([
      Tunnel.load(level.blocks, style),
      Cart.load(services.gfx.shadowSize),
      loadSetPiece(look),
      loadEnding(look, chapter),
      services.voices.prepare("cabin", look),
    ]);
    return new Ride(services, chapter, level, look, tunnel, cart, setPiece, ending);
  }

  private constructor(services: Services, chapter: Chapter, level: LevelData, look: string, tunnel: Tunnel, cart: Cart, setPiece: SetPiece, ending: Ending) {
    this.services = services;
    this.chapter = chapter;
    this.level = level;
    this.tunnel = tunnel;
    this.cart = cart;
    this.setPiece = setPiece;
    this.ending = ending;
    this.lines = look === chapter.id ? [...STORY[chapter.id].ride] : [];
    this.result.records = tunnel.halls.reduce((sum, hall) => sum + hall.records.length, 0);
    const { song, fog } = LOOKS[look]!;
    const { scene } = this;
    scene.fog = new THREE.FogExp2("#050608", fog);
    scene.background = new THREE.Color("#020203");
    scene.environment = services.environment;
    scene.environmentIntensity = 0.16;
    scene.add(tunnel.group, this.dust.points, new THREE.HemisphereLight("#8fa4c8", "#40342a", 0.06));
    cart.addTo(scene);
    hallLamps.clear();
    hallLamps.on = true;
    tunnel.onLit = (hall) => this.lit(hall);

    this.console = new Console(services, cart.screen, { leave: () => this.resume(), goHome: () => this.onQuit?.() });

    const { audio, talk, gfx, input } = services;
    talk.printer = cart.printer;
    talk.pan = { radio: -0.45, telephone: 0.3, intercom: 0, air: 0 };
    cart.printer.onStrike = () => audio.strike();
    gfx.onQuality = (size) => cart.setShadowSize(size);
    audio.play(song);
    audio.gateMusic(1, 2);
    audio.setSpace(1);
    audio.setWind(0.05);
    input.aim.x = 0;
    input.aim.y = 0.05;
    line.lay(LINES[look] ?? [], { banks: !gfx.reducedMotion });
    line.bendLights(scene);
    setPiece.start?.(this);
    ending.start(this);
    this.moveCamera(1);
    tunnel.update(0.01, this.z, this.camera);
    this.showLine();
  }

  get hallIndex(): number {
    return clamp(Math.floor(-this.z / HALL_LENGTH), 0, this.tunnel.halls.length - 1);
  }
  get hall(): Hall {
    return this.tunnel.halls[this.hallIndex]!;
  }
  /** Metres to the end of the tunnel. */
  get remaining(): number {
    return this.z - this.tunnel.endZ;
  }

  pause(): void {
    if (this.braked || this.arrived) return;
    this.braked = true;
    this.fast = false;
    this.console.open("settings");
    this.services.input.onKey = (event) => this.console.key(event);
    this.services.audio.brake();
    this.services.audio.gateMusic(0.25, 0.5);
  }
  private resume(): void {
    this.braked = false;
    this.services.input.onKey = null;
    this.services.input.releaseAll();
    this.services.gfx.renderer.domElement.style.cursor = "";
    this.services.audio.gateMusic(1, 1);
  }
  private useConsole(dt: number): void {
    const { input, gfx } = this.services;
    this.ray.setFromCamera(new THREE.Vector2(input.aim.x, input.aim.y), this.camera);
    const hit = this.ray.intersectObject(this.cart.screen.mesh)[0];
    gfx.renderer.domElement.style.cursor = this.console.point(hit?.uv ?? null) ? "pointer" : "default";
    if (this.lean > 0.7 && input.justPressed("press") && hit) this.console.press();
    if (input.justPressed("pause") && this.lean > 0.3) this.resume();
    this.console.update(dt);
  }
  /** What a careful driver would light next. */
  nextTarget(): THREE.Vector3 | null {
    for (const spot of this.spots) if (!spot.read && this.z - spot.position.z < 16 && this.z - spot.position.z > 1) return spot.position;
    for (const record of this.targets()) if (!record.read && this.z - record.position.z > 3) return record.position;
    return null;
  }
  get arrivedOutside(): boolean {
    return this.arrived && this.ending.stopShort < 0;
  }

  bark(kind: keyof typeof BARKS, once = true): void {
    if ((once && this.barked.has(kind)) || this.services.talk.busy) return;
    this.barked.add(kind);
    const options = BARKS[kind]!;
    void this.services.talk.say([options[Math.floor(Math.random() * options.length)]!]);
  }

  private lit(hall: Hall): void {
    const cold = hall.color.getHex() === COLD.getHex();
    const distance = Math.abs(-hall.index * HALL_LENGTH - this.z);
    if (cold) return this.services.audio.coldLamp();
    this.services.audio.clunk(clamp(1.1 - distance / 60, 0.15, 1));
  }

  private read(record: ThingRecord): void {
    const { audio } = this.services;
    this.run = this.sinceRead < 1.2 ? this.run + 1 : 0;
    this.sinceRead = 0;
    audio.read(this.run);
    this.result.read++;
    this.charge = Math.min(1, this.charge + (this.fast ? 0.004 : 0.022));
    if (this.tunnel.markRead(record)) {
      this.result.halls++;
      this.charge = Math.min(1, this.charge + (this.fast ? 0.01 : 0.09));
    }
    this.setPiece.onRead?.(this, record);
    if (record.data.kind === "envelope") {
      const { line } = ENVELOPES[this.chapter.id]!;
      void this.services.talk.say([line]);
    } else if (record.data.kind === "approval" && record.data.label.startsWith("Approved unlimited")) this.bark("approval");
    else if (record.data.kind === "deploy") this.bark("deploy");
    this.screenIn = 0;
  }

  /** What the lamp is pointed at, helped along a little by whatever is close to it. The pointer is on what is seen, so this looks along the bent line. */
  private aim(): void {
    const { input, gfx } = this.services;
    line.seeThrough(this.camera, gfx.camera);
    this.ray.setFromCamera(new THREE.Vector2(input.aim.x, input.aim.y), gfx.camera);
    const { origin, direction } = this.ray.ray;
    line.march(this.ray.ray, this.z, 21, ({ x, y }) => Math.abs(x) > 2.7 || y < 0.1 || y > 3.7, this.aimPoint);
    let best = 0.075;
    let pick: THREE.Vector3 | null = null;
    const to = new THREE.Vector3();
    for (const { position, read } of [...this.targets(), ...this.spots]) {
      if (read) continue;
      line.toWorld(position, to).sub(origin);
      const distance = to.length();
      if (distance > REACH || to.dot(direction) < 2.2) continue;
      const angle = to.divideScalar(distance).angleTo(direction) + distance * 0.0012;
      if (angle < best) {
        best = angle;
        pick = position;
      }
    }
    if (pick) this.aimPoint.lerp(pick, 0.8);
  }
  private *targets(): Generator<ThingRecord> {
    for (let i = this.hallIndex; i <= this.hallIndex + 2; i++) yield* this.tunnel.halls[i]?.records ?? [];
  }

  private readByLight(dt: number): void {
    if (this.cart.power < 0.15) return;
    for (const record of this.targets()) {
      if (record.read) continue;
      const ahead = this.z - record.position.z;
      if (ahead < 0.6 || ahead > REACH) continue;
      // In the fast gear the lamp takes in the whole hall.
      const light = this.fast ? (ahead < 12 ? 1 : 0) : this.cart.lights(record.position);
      if (light > 0.12) {
        record.progress += (dt * (0.55 + light * 0.45)) / (this.fast ? 0.1 : DWELL_SECONDS);
        if (record.progress >= 1) this.read(record);
      } else record.progress = Math.max(0, record.progress - dt * 2);
    }
  }

  private drive(dt: number): void {
    const { input, audio, talk } = this.services;
    if (input.justPressed("fast") && !this.arrived) {
      if (this.charge > 0.12) {
        this.fast = !this.fast;
        if (this.fast) audio.fastGear();
      } else audio.denied();
    }
    if (this.fast && this.charge < 0.03) this.fast = false;
    const remaining = this.remaining - this.ending.stopShort;
    const slowing = clamp(remaining / BRAKING, 0, 1);
    if (remaining < BRAKING) this.fast = false;
    const wanted = this.braked ? 0 : (this.fast ? FAST : this.charge < 0.03 ? CRUISE * 0.6 : CRUISE) * this.hold * (remaining < BRAKING ? 0.12 + slowing * 0.88 : 1);
    this.speed = remaining <= 0.02 ? 0 : approach(this.speed, wanted, this.braked || this.hold < 0.5 ? 3.2 : 1.1, dt);
    this.z -= this.speed * dt;
    if (!this.arrived && remaining <= 0.12) {
      this.arrived = true;
      this.speed = 0;
      audio.brake();
      void this.ending.arrive(this).then(() => this.finish());
    }
    if (this.speed > 0.5 && !this.arrived) this.charge = Math.max(0, this.charge - dt * (this.fast ? 0.1 : 0.017));
    if (this.charge < 0.03) this.bark("flat");
    this.cart.power = this.charge < 0.03 ? 0.22 : 0.62 + 0.38 * Math.min(1, this.charge * 2.4);
    this.cart.charge.value = this.charge;
    this.joint += this.speed * dt;
    if (this.joint > HALL_LENGTH / 2) {
      this.joint = 0;
      audio.railJoint(this.speed);
    }
    audio.setCart(this.speed);
    if (talk.busy && input.justPressed("skip")) talk.skip();
  }

  private finish(): void {
    if (this.left) return;
    this.left = true;
    this.onDone?.(this.result);
  }

  private moveCamera(dt: number): void {
    const { input, gfx } = this.services;
    const { camera } = this;
    const still = gfx.reducedMotion ? 0.4 : 1;
    let yaw = -input.aim.x * (0.42 + this.headroom * 0.55);
    let pitch = input.aim.y * 0.2 - 0.09;
    if (this.glanceAt) {
      const to = this.glanceAt.clone().sub(camera.position);
      yaw = Math.atan2(-to.x, -to.z) + yaw * 0.12;
      pitch = Math.atan2(to.y, Math.hypot(to.x, to.z)) + pitch * 0.12;
    }
    this.look.yaw = approach(this.look.yaw, yaw, this.glanceAt ? 1.6 : 5, dt);
    this.look.pitch = approach(this.look.pitch, pitch, this.glanceAt ? 1.6 : 5, dt);
    const { eye, body } = this.cart;
    camera.position.set(eye.x, eye.y + body.position.y * still, eye.z + this.z);
    camera.rotation.set(this.look.pitch + body.rotation.x * still, this.look.yaw, body.rotation.z * still, "YXZ");
    // Holding the button is leaning in for a closer look.
    const wanted = input.held.has("press") ? 34 : this.fast && still === 1 ? 72 : 62;
    camera.fov = approach(camera.fov, wanted, 4, dt);
    this.lean = approach(this.lean, this.braked ? 1 : 0, 5, dt);
    if (this.lean > 0.002) {
      camera.fov += (40 - camera.fov) * this.lean;
      const before = standBefore(this.cart.screen.mesh, TUBE, camera, camera.fov);
      camera.position.lerp(before.position, this.lean);
      camera.quaternion.slerp(before.quaternion, this.lean);
    }
    camera.aspect = gfx.camera.aspect;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
  }

  /** Bends everything, whatever was added since, and looks at it from the driver's seat. */
  private showLine(): void {
    line.bend(this.scene);
    line.seeThrough(this.camera, this.services.gfx.camera);
  }

  update(dt: number): void {
    const { audio, talk, input } = this.services;
    this.sinceRead += dt;
    this.drive(dt);
    this.moveCamera(dt);
    if (this.braked) this.useConsole(dt);
    else {
      this.aim();
      if (input.justPressed("pause")) this.pause();
    }
    this.cart.update(dt, this.z, this.speed, this.aimPoint);
    this.readByLight(dt);
    const index = this.hallIndex;
    if (index !== this.lastHall) {
      this.lastHall = index;
      const { data } = this.hall;
      audio.setHash(data.hash);
      if (this.level.whale?.block === data.number) this.bark("whale");
      while (this.lines[0] && this.lines[0].hall <= index) void talk.say(this.lines.shift()!.lines);
      this.setPiece.enter?.(this, this.hall);
      if (index === 14 && this.result.read < 12 && this.result.records > 60) this.bark("missed");
    }
    for (const spot of this.spots) spot.update(this, dt);
    this.setPiece.update?.(this, dt);
    this.ending.update(this, dt);
    this.tunnel.update(dt, this.z, this.camera);
    this.dust.update(dt, this.camera.position, this.cart, this.services.gfx.renderer.domElement.height);
    this.screenIn -= dt;
    if (this.screenIn <= 0 && !this.braked) {
      this.screenIn = 0.25;
      this.drawScreen();
    }
    this.showLine();
  }

  private drawScreen(): void {
    const { screen } = this.cart;
    const { data } = this.hall;
    const context = clearScreen(screen);
    context.save();
    context.scale(screen.canvas.width / 512, screen.canvas.height / 384);
    write(context, this.level.chainName.toUpperCase(), 34, 52, 24, PHOSPHOR_DIM);
    write(context, new Date(data.time * 1000).toISOString().slice(0, 10), 330, 52, 24, PHOSPHOR_DIM);
    write(context, data.number.toLocaleString("en-US"), 32, 116, 58, undefined, 600);
    write(context, `${this.result.read} read`, 34, 172, 32);
    const width = 444;
    context.strokeStyle = PHOSPHOR_DIM;
    context.lineWidth = 2;
    context.strokeRect(34, 190, width, 16);
    context.fillStyle = PHOSPHOR_DIM;
    context.fillRect(37, 193, (width - 6) * clamp(1 - (this.remaining - this.ending.stopShort) / (this.tunnel.halls.length * HALL_LENGTH), 0, 1), 10);
    const { run } = this.services.backend;
    if (run) {
      const { progress, spec } = run;
      write(context, `indexer ${spec.contract.name}`, 34, 252, 24, PHOSPHOR_DIM, 500, width);
      write(context, progress.status === "realtime" ? "following the head" : progress.status, 34, 284, 24, PHOSPHOR_DIM);
      const decimals = spec.measure.kind === "sum" ? spec.measure.decimals : 0;
      write(context, formatAnswer(progress.answer, decimals), 32, 340, 44, undefined, 600, width);
    } else if (data.baseFee) write(context, `base fee ${data.baseFee < 1 ? data.baseFee : Math.round(data.baseFee).toLocaleString("en-US")} gwei`, 34, 252, 26, PHOSPHOR_DIM);
    this.setPiece.screen?.(this, context);
    context.restore();
    screen.commit();
  }

  dispose(): void {
    const { audio, gfx, talk } = this.services;
    talk.printer = null;
    gfx.onQuality = null;
    gfx.renderer.domElement.style.cursor = "";
    this.services.input.onKey = null;
    this.setPiece.dispose?.();
    this.ending.dispose?.();
    this.tunnel.dispose();
    this.cart.dispose();
    this.dust.dispose();
    hallLamps.on = false;
    line.off();
    for (const set of [audio.setCart, audio.setRigs, audio.setSteam, audio.cryo]) set.call(audio, 0);
  }
}
