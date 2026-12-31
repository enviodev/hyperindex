import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { approach, clamp, Random } from "../engine/math.ts";
import { canvasTexture, FONTS, plateTexture } from "../engine/text.ts";
import { isBatteryOn } from "../play/jobs/merge.ts";
import { LAMPS_BACK_AFTER } from "../play/machines/lamp-that-stays-on.ts";
import { Crowd, type Model } from "../world/assets.ts";
import { HALL_LENGTH, litByHalls } from "../world/hall-light.ts";
import { beam, HALF_WIDTH } from "../world/surfaces.ts";
import { bayZ, type Hall, type ThingRecord } from "../world/tunnel.ts";
import { NEW_THINGS } from "./hall-book.ts";
import { HeldBreath, HOLDS_ITS_BREATH } from "./held-breath.ts";
import type { Ride } from "./ride.ts";
import { sightSides } from "./sights/index.ts";
import { otherColor, Visitors } from "./visitors.ts";
import { at, solid, type SetPiece } from "./set-piece.ts";

/** A dollar, as a pressure gauge. The needle is what the last one really sold for. */
export class Dials implements SetPiece {
  private readonly rim: THREE.Material;
  private readonly dims: boolean;
  private readonly needles: { needle: THREE.Mesh; price: number; shown: number; hall: number }[] = [];
  constructor(rim: THREE.Material, dims: boolean) {
    this.rim = rim;
    this.dims = dims;
  }
  start(ride: Ride): void {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 512;
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#e6dcc3";
    context.fillRect(0, 0, 512, 512);
    context.translate(256, 270);
    context.textAlign = "center";
    context.textBaseline = "middle";
    for (let cents = 60; cents <= 100; cents++) {
      const angle = dialAngle(cents / 100) + Math.PI / 2;
      const long = cents % 5 === 0;
      context.strokeStyle = context.fillStyle = cents < 95 ? "#93271b" : "#1d1812";
      context.lineWidth = long ? 9 : 4;
      context.beginPath();
      context.moveTo(Math.cos(angle) * 214, -Math.sin(angle) * 214);
      context.lineTo(Math.cos(angle) * (long ? 176 : 194), -Math.sin(angle) * (long ? 176 : 194));
      context.stroke();
      if (cents % 10 === 0) {
        context.font = `600 46px ${FONTS.sign}`;
        context.fillText(cents === 100 ? "1.00" : `.${cents}`, Math.cos(angle) * 138, -Math.sin(angle) * 138);
      }
    }
    context.fillStyle = "#1d1812";
    // Large, or the wagon is past before anybody has read it.
    context.font = `600 84px ${FONTS.sign}`;
    context.fillText("$1 NOW", 0, 140);
    const map = canvasTexture(canvas);
    const face = new THREE.MeshStandardMaterial({ map, roughness: 0.55, emissiveMap: map, emissive: "#ffcf92", emissiveIntensity: 0.34 });
    const red = new THREE.MeshStandardMaterial({ color: "#2a0d08", roughness: 0.5 });
    for (const hall of ride.tunnel.halls) {
      // A drawn day has no price.
      if (hall.data.drawn) continue;
      const dial = new THREE.Group();
      const disc = new THREE.Mesh(new THREE.CircleGeometry(0.4, 40), face);
      const needle = new THREE.Mesh(new THREE.BoxGeometry(0.017, 0.37, 0.008).translate(0, 0.13, 0), red);
      needle.position.set(0, -0.012, 0.03);
      dial.add(disc, solid(new THREE.TorusGeometry(0.41, 0.035, 12, 44), this.rim), solid(beam(0.05, 0.5, 0.22, 0, 0.62, -0.12), this.rim), needle);
      dial.position.set(1.72, 2.6, -hall.index * HALL_LENGTH + ride.tunnel.style.entranceDepth + 0.14);
      dial.rotation.y = -0.2;
      ride.scene.add(dial);
      const price = hall.data.price ?? 1;
      this.needles.push({ needle, price, shown: 1, hall: hall.index });
      // A stretch of tunnel worth seventy cents gets seventy-cent light.
      if (this.dims) hall.bright = clamp((price - 0.67) / 0.1, 0.6, 1);
    }
  }
  update(ride: Ride, dt: number): void {
    for (const dial of this.needles) {
      const ahead = ride.z + dial.hall * HALL_LENGTH;
      dial.needle.parent!.visible = ahead > -2 && ahead < 60;
      // It drops as you come up to it.
      if (ahead < 24) dial.shown = approach(dial.shown, dial.price, 1.6, dt);
      dial.needle.rotation.z = dialAngle(dial.shown);
    }
    if (this.dims) ride.services.audio.gateMusic(clamp(((ride.hall.data.price ?? 1) - 0.69) / 0.08, 0.1, 1), 2);
  }
  fact({ hall }: Ride): string {
    return `this $1 coin: ${Math.round((hall.data.price ?? 1) * 100)} cents`;
  }
}
const dialAngle = (price: number) => 2.05 - (clamp(price, 0.58, 1.01) - 0.6) * (4.1 / 0.4);

/** March 2023. Closed until Monday, on both sides. */
export class Bank extends Dials {
  /** The first hall of Monday. */
  private static readonly OPENS = 8;
  private readonly shutter: THREE.MeshStandardMaterial;
  constructor(shutter: THREE.MeshStandardMaterial, rim: THREE.Material) {
    super(rim, false);
    this.shutter = shutter;
  }
  override start(ride: Ride): void {
    super.start(ride);
    const shut = ride.tunnel.halls.slice(0, Bank.OPENS);
    const slats: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 24; i++) slats.push(new THREE.CylinderGeometry(0.055, 0.055, 2, 8, 1, false, 0, Math.PI).rotateZ(Math.PI / 2).rotateX(Math.PI / 2).translate(0, 0.98 + i * 0.075, 0).toNonIndexed());
    slats.push(beam(2.3, 0.2, 0.2, 0, 2.84, 0), beam(0.12, 2.9, 0.16, -1.08, 1.45, 0), beam(0.12, 2.9, 0.16, 1.08, 1.45, 0), beam(2.2, 0.9, 0.12, 0, 0.45, -0.02));
    const geometry = mergeGeometries(slats);
    const windows = new THREE.InstancedMesh(geometry, this.shutter, shut.length * 2);
    windows.castShadow = windows.receiveShadow = true;
    windows.frustumCulled = false;
    const oak = new THREE.MeshStandardMaterial({ color: "#a86f45", roughness: 0.6 });
    litByHalls(oak);
    const counters = new THREE.InstancedMesh(beam(2.4, 0.07, 0.5, 0, 0.95, 0.2), oak, shut.length * 2);
    counters.castShadow = counters.receiveShadow = true;
    counters.frustumCulled = false;
    const map = plateTexture([{ text: "CLOSED", size: 120 }, { text: "OPEN MONDAY 8.30", size: 62 }], 560, 280, { background: "#fff2d6", ink: "#4a2a5a", border: "#4a2a5a", wear: 0.2 });
    const paper = new THREE.MeshStandardMaterial({ map, roughness: 0.8 });
    litByHalls(paper);
    const notices = new THREE.InstancedMesh(new THREE.PlaneGeometry(1.5, 0.75), paper, shut.length * 2);
    notices.frustumCulled = false;
    notices.receiveShadow = true;
    const scenes = sightSides("weekend");
    let counted = 0;
    for (const hall of shut) {
      for (const [i, side] of ([-1, 1] as const).entries()) {
        const z = -hall.index * HALL_LENGTH - bayZ(2);
        const slot = hall.index * 2 + i;
        windows.setMatrixAt(slot, at(side * (HALF_WIDTH - 0.12), 0, z, (-side * Math.PI) / 2));
        // Whoever is in a scene there needs the room.
        if (!scenes.get(hall.index)?.includes(side)) counters.setMatrixAt(counted++, at(side * (HALF_WIDTH - 0.12), 0, z, (-side * Math.PI) / 2));
        notices.setMatrixAt(slot, at(side * (HALF_WIDTH - 0.19), 1.75 + (slot % 3) * 0.05, z + ((slot % 5) - 2) * 0.12, (-side * Math.PI) / 2));
      }
    }
    counters.count = counted;
    ride.scene.add(windows, counters, notices);
  }
}

const LAMPS_NOW = "#fff0d8";
const AMONG_THE_RIGS = NEW_THINGS.merge.filter(({ isLight }) => !isLight);
/** September 2022. Rows of the computer from the first ride, and then they may all sleep. */
export class Rigs implements SetPiece {
  private readonly digging: Crowd;
  private readonly asleep: Crowd;
  private off = false;
  private darkFor = 0;
  /** While everybody waits whether it has worked. The first block without the machines is 15,537,394. */
  private breath: HeldBreath | null = null;
  private hasHeld = false;
  constructor(digging: Pick<Model, "parts">, asleep: Pick<Model, "parts">) {
    this.digging = new Crowd(digging, 28);
    this.asleep = new Crowd(asleep, 28);
  }
  start(ride: Ride): void {
    ride.scene.add(this.digging.group, this.asleep.group);
    for (const hall of ride.tunnel.halls) if (hall.index < HOLDS_ITS_BREATH) hall.bright = 0.7;
    this.arrange(ride);
  }
  enter(ride: Ride, hall: Hall): void {
    if (hall.index >= HOLDS_ITS_BREATH && !this.hasHeld) {
      this.hasHeld = true;
      const breath = (this.breath = new HeldBreath({ halls: ride.tunnel.halls.length, isStill: ride.services.gfx.reducedMotion }));
      ride.tunnel.breath = (index) => breath.at(index);
    }
    this.arrange(ride);
  }
  /** The battery is on. The roar goes and all lamps with it, and the tune that was under it all the time goes on. */
  private switchOff(ride: Ride): void {
    this.off = true;
    this.darkFor = LAMPS_BACK_AFTER;
    ride.services.audio.powerDown();
    ride.services.audio.setRigs(0, 1.6);
    for (const hall of ride.tunnel.halls) {
      hall.bright = 0;
      ride.tunnel.switchOff(hall);
    }
  }
  /** Every lamp is on, and it costs next to nothing. */
  private shineAnew(ride: Ride): void {
    for (const hall of ride.tunnel.halls) {
      if (hall.index < HOLDS_ITS_BREATH - 2) continue;
      hall.bright = 0.9;
      // One that is on already only turns white, or it would go out and warm up again.
      if (hall.lit) hall.color.set(LAMPS_NOW);
      else ride.tunnel.switchOn(hall, LAMPS_NOW);
    }
    ride.services.audio.play("bright");
  }
  private arrange(ride: Ride): void {
    this.digging.begin();
    this.asleep.begin();
    const first = Math.max(0, ride.hallIndex - 1);
    for (let hall = first; hall < Math.min(ride.tunnel.halls.length, first + 7); hall++) {
      for (const side of [-1, 1] as const) {
        // Where something else happens, there is no room for them. What was made to stand between two of them leaves them where they are.
        if (ride.isClaimed(hall, side) && !AMONG_THE_RIGS.some((one) => one.hall === hall && one.side === side)) continue;
        for (const bay of [1, 3]) {
          const z = -hall * HALL_LENGTH - bayZ(bay);
          (this.off ? this.asleep : this.digging).add(at(side * 2.55, 0.02, z, (-side * Math.PI) / 2, 1.35));
        }
      }
    }
    this.digging.end();
    this.asleep.end();
  }
  update(ride: Ride, dt: number): void {
    const { audio, gfx } = ride.services;
    if (!this.off && isBatteryOn(ride.quests)) {
      this.switchOff(ride);
      this.arrange(ride);
    }
    this.breathe(ride, dt);
    if (!this.off) {
      audio.setRigs(0.3 * (this.breath?.at(HOLDS_ITS_BREATH) ?? 1));
      if (Math.random() < dt * 5) gfx.addShake(0.05);
      return;
    }
    if (this.darkFor <= 0) return;
    this.darkFor -= dt;
    if (this.darkFor <= 0) this.shineAnew(ride);
  }
  /** The lamps go down, and nobody is in the dark. If the machines still run, they lie down while nobody could say when. */
  private breathe(ride: Ride, dt: number): void {
    const { breath } = this;
    if (!breath) return;
    breath.update(dt, { speaks: ride.teller.says === "story", goesOn: ride.fast || ride.hallIndex !== HOLDS_ITS_BREATH });
    if (breath.isTurned && !this.off) {
      this.off = true;
      ride.services.audio.setRigs(0, 1.6);
      this.arrange(ride);
      this.shineAnew(ride);
    }
    if (breath.isOver) this.breath = ride.tunnel.breath = null;
  }
  dispose(): void {
    this.digging.dispose();
    this.asleep.dispose();
  }
}

/** One of the suitcases that roll away with somebody's money. */
export interface Suitcase {
  z: number;
  speed: number;
  /** 0 to 1: it is as large as it gets. */
  size: number;
}
const ROLLS = {
  /** Metres a second, and how much faster or slower one is than another. */
  speed: 2.6, differs: 0.1,
  /** Metres to the next one, which slows down behind it. */
  apart: 0.7,
  /** Metres from one joint of the floor to the next, how high a suitcase jumps there, and how far it tilts. */
  joint: 1.3, up: 0.025, tilt: (4 * Math.PI) / 180, jumpsFor: 0.35,
  /** Seconds in which one comes and goes, and metres behind the wagon at which it does. */
  comes: 0.5, goesAt: 3,
} as const;
/** The first in the list is the first on the way. */
export function rollOn(suitcases: Suitcase[], dt: number, wagon: number): void {
  for (const [i, one] of suitcases.entries()) {
    const before = suitcases[i - 1];
    one.z += dt * one.speed;
    if (before) one.z = Math.min(one.z, before.z - ROLLS.apart);
    one.size = clamp(one.size + (one.z > wagon + ROLLS.goesAt ? -dt : dt) / ROLLS.comes, 0, 1);
  }
  while (suitcases[0] && suitcases[0].size === 0 && suitcases[0].z > wagon + ROLLS.goesAt) suitcases.shift();
}
/** 0 to 1: how far up it is over a joint of the floor. */
export function jumpAt(z: number): number {
  const along = (((z % ROLLS.joint) + ROLLS.joint) % ROLLS.joint) / ROLLS.jumpsFor;
  return along < 1 ? Math.sin(along * Math.PI) ** 2 : 0;
}
const SUITCASES = ["#ee8a7a", "#7fb8dc", "#8fd0bd"].map((color) => new THREE.Color(color));
const tilt = new THREE.Matrix4();
/** November 2022. One stroke of the bell for each withdrawal. */
export class Withdrawals implements SetPiece {
  private readonly suitcases: Crowd;
  private readonly rolling: (Suitcase & { color: number })[] = [];
  private readonly random = new Random("suitcases");
  private rolled = 0;
  private strokes = 0;
  private nextIn = 0;
  private spacing = 0.3;
  constructor(suitcase: Pick<Model, "parts">) {
    this.suitcases = new Crowd(suitcase, 24);
  }
  start(ride: Ride): void {
    ride.scene.add(this.suitcases.group);
    const paperSaying = (lines: readonly string[]) => {
      const map = plateTexture(lines.map((text) => ({ text, size: 50 })), 256, 200, { background: "#fff6df", ink: "#4a3a6a" });
      const paper = new THREE.MeshStandardMaterial({ map, emissiveMap: map, emissive: "#ffffff", emissiveIntensity: 0.25, roughness: 0.85 });
      litByHalls(paper);
      return paper;
    };
    const shape = new THREE.PlaneGeometry(0.84, 0.656);
    // On an arch, up where it is wide: beside it they were out of an upright picture before anybody had read them. The box with the date is on the other side.
    for (const [index, ...lines] of [[2, "YOUR MONEY", "IS ON", "ITS WAY"], [5, "STOPPED", "FOR LUNCH"]] as const) {
      const sheet = new THREE.Mesh(shape, paperSaying(lines));
      sheet.receiveShadow = true;
      sheet.position.set(-1.95, 2.8 + (index % 2) * 0.05, -index * HALL_LENGTH + 0.36);
      sheet.rotation.z = (index % 4) * 0.03 - 0.045;
      ride.scene.add(sheet);
    }
  }
  enter(ride: Ride, hall: Hall): void {
    this.strokes = hall.data.paidOut ?? 0;
    this.spacing = clamp(1.7 / Math.max(1, this.strokes), 0.13, 0.6);
    if (hall.index === 5) {
      ride.services.audio.gateMusic(0, 0.6);
      ride.services.audio.setWind(0.025);
    }
    for (let i = 0; i < (hall.data.collected ?? 0) + (hall.index > 6 ? 1 : 0); i++) {
      const z = ride.z - 38 - i * 1.6;
      // On another day nobody packs.
      if (!ride.tunnel.halls[Math.floor(-z / HALL_LENGTH)]?.data.drawn) this.rolling.push({ z, size: 0, speed: ROLLS.speed * (1 + (this.random.next() * 2 - 1) * ROLLS.differs), color: this.rolled++ });
    }
  }
  update(ride: Ride, dt: number): void {
    this.nextIn -= dt;
    if (this.strokes > 0 && this.nextIn <= 0) {
      this.strokes--;
      this.nextIn = this.spacing;
      ride.services.audio.bell(0.8);
      ride.life.served();
    }
    rollOn(this.rolling, dt, ride.z);
    const isStill = ride.services.gfx.reducedMotion;
    this.suitcases.begin();
    for (const { z, size, color } of this.rolling) {
      if (size === 0) continue;
      const jump = isStill ? 0 : jumpAt(z);
      // The model lies across the way, so its own x is the way it goes.
      this.suitcases.add(at(1.51, 0.02 + jump * ROLLS.up, z, Math.PI / 2, 1.1 * size).multiply(tilt.makeRotationZ(jump * ROLLS.tilt)), SUITCASES[color % SUITCASES.length]);
    }
    this.suitcases.end();
  }
  fact({ hall }: Ride): string {
    return `paid back: ${hall.data.paidOut ?? 0}`;
  }
  dispose(): void {
    this.suitcases.dispose();
  }
}

/** July 2023. Somebody has been this way already, and is not very far ahead. */
export class OtherReader implements SetPiece {
  enter(ride: Ride, hall: Hall): void {
    const { audio } = ride.services;
    const { halls } = ride.tunnel;
    const random = new Random(hall.data.hash);
    if (hall.index === 2) for (const ahead of [halls[3], halls[5]]) if (ahead) ride.tunnel.chill(ahead);
    if (hall.index >= 3) {
      const ahead = halls[hall.index + 2];
      if (ahead && !ahead.lit && (hall.index > 4 || hall.index % 2 === 0)) {
        ride.tunnel.chill(ahead, ahead.records.filter(() => random.chance(clamp(hall.index / 7, 0.3, 1))));
      }
    }
    if (hall.index === 5) audio.gateMusic(0, 6);
    if (hall.index >= 6) audio.cryo(clamp((hall.index - 5) / 3, 0, 1) * 0.16);
  }
  dispose(): void {}
}

/** Tonight. A race that one lamp loses. In hall 5 somebody asks for help: src/play/jobs/locks.ts. */
export class ManyLamps implements SetPiece {
  private static readonly HELP_COMES = 5;
  private static readonly STOPPED = 8;
  /** How many halls it has got through. */
  private front = 2;
  private readonly visitors = new Visitors(90);
  private warned = 0;
  private taken = 0;
  private arrivals = 0;
  start(ride: Ride): void {
    ride.scene.add(this.visitors.mesh);
    ride.services.audio.cryo(0.13);
  }
  enter(ride: Ride, hall: Hall): void {
    const { audio } = ride.services;
    if (hall.index > ManyLamps.HELP_COMES) {
      audio.play("together");
      audio.gateMusic(clamp((hall.index - ManyLamps.HELP_COMES) / 3, 0.6, 1), 2);
      // From here on somebody else gets to some of them first.
      for (const other of ride.tunnel.halls.slice(hall.index + 1, hall.index + 4)) {
        if (other.lit || new Random(other.data.hash).next() > (hall.index - ManyLamps.HELP_COMES) / 3) continue;
        ride.tunnel.switchOn(other, otherColor(other.index * 3));
        for (const record of other.records) if (!record.read) this.help(ride, record);
        break;
      }
    }
  }
  private help(ride: Ride, record: ThingRecord): void {
    if (Math.random() < 0.7) {
      ride.tunnel.markRead(record);
      this.warned++;
    }
  }
  onRead(): void {
    this.warned++;
  }
  update(ride: Ride, dt: number): void {
    const { tunnel, services } = ride;
    const index = ride.hallIndex;
    const helped = clamp((index - ManyLamps.HELP_COMES) / (ManyLamps.STOPPED - ManyLamps.HELP_COMES), 0, 1);
    if (!ride.isStanding && helped < 1) {
      const before = Math.floor(this.front);
      const pace = Math.max(0.52, ride.speed / HALL_LENGTH) * (1.06 - helped * 0.75);
      this.front = Math.max(this.front, index + 1.5 - helped) + pace * dt;
      for (let hall = before; hall < Math.floor(this.front); hall++) {
        const taken = tunnel.halls[hall];
        if (!taken || hall >= tunnel.halls.length - 2) continue;
        this.taken += taken.records.filter((record) => !record.read).length;
        tunnel.chill(taken);
      }
    }
    if (index > ManyLamps.HELP_COMES) {
      this.arrivals -= dt;
      if (this.arrivals <= 0 && this.visitors.count < 90) {
        this.arrivals = 0.5 - helped * 0.33;
        const i = this.visitors.count;
        const side = i % 2 ? 1 : -1;
        this.visitors.add(side * (1.15 + Math.random() * 0.75), 1.45 + Math.random() * 0.35, ride.z + 5, ride.tunnel.endZ + 8 + Math.random() * 26, 8.5 + Math.random() * 5, otherColor(i));
      }
    }
    services.audio.cryo(0.13 - helped * 0.06);
    this.visitors.update(dt, ride.camera);
  }
}

/** The way out. Every lamp is somebody else's. */
export class EverybodyElse implements SetPiece {
  private readonly visitors = new Visitors(40);
  start(ride: Ride): void {
    const { tunnel } = ride;
    ride.scene.add(this.visitors.mesh);
    for (const hall of tunnel.halls) {
      // The ones nobody got to in time.
      const lost = hall.index % 7 === 6;
      for (const record of hall.records) if (!lost) record.read = true;
      if (!lost) {
        tunnel.switchOn(hall, otherColor(hall.index * 7), 0.9);
        hall.since = 9;
      }
      if (hall.index % 2 && !hall.data.drawn) this.visitors.add((hall.index % 4 === 1 ? 1 : -1) * 1.7, 1.5, -hall.index * HALL_LENGTH - 4, -hall.index * HALL_LENGTH + 40, 1.2, otherColor(hall.index));
    }
  }
  update(ride: Ride, dt: number): void {
    ride.charge = 1;
    this.visitors.update(dt, ride.camera);
    // One by one they go out behind the cart. Nobody needs them.
    const from = ride.tunnel.halls.length - 5;
    const behind = ride.tunnel.halls[ride.hallIndex - 1];
    if (behind && behind.index > from && behind.lit) ride.tunnel.switchOff(behind);
  }
}
