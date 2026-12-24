import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { approach, clamp, Random } from "../engine/math.ts";
import { FONTS, plateTexture } from "../engine/text.ts";
import { isPlugOut } from "../play/jobs/merge.ts";
import { LAMPS_BACK_AFTER } from "../play/machines/hamster-engine.ts";
import { Crowd, type Model } from "../world/assets.ts";
import { HALL_LENGTH, litByHalls } from "../world/hall-light.ts";
import { write } from "../world/screen.ts";
import { beam, HALF_WIDTH } from "../world/surfaces.ts";
import { bayZ, type Hall, type ThingRecord } from "../world/tunnel.ts";
import type { Ride } from "./ride.ts";
import { otherColor, Visitors } from "./visitors.ts";
import { at, solid, type SetPiece } from "./set-piece.ts";

/** A dollar, as a pressure gauge. The needle is what the last one really sold for. */
export class Dials implements SetPiece {
  private readonly rim: THREE.Material;
  private readonly dims: boolean;
  private readonly needles: { needle: THREE.Mesh; price: number; shown: number }[] = [];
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
    context.font = `600 38px ${FONTS.sign}`;
    context.fillText("ONE DOLLAR", 0, 96);
    context.font = `500 27px ${FONTS.sign}`;
    context.fillText("LAST SALE", 0, 136);
    const map = new THREE.CanvasTexture(canvas);
    map.colorSpace = THREE.SRGBColorSpace;
    const face = new THREE.MeshStandardMaterial({ map, roughness: 0.55, emissiveMap: map, emissive: "#ffcf92", emissiveIntensity: 0.34 });
    const red = new THREE.MeshStandardMaterial({ color: "#2a0d08", roughness: 0.5 });
    for (const hall of ride.tunnel.halls) {
      const dial = new THREE.Group();
      const disc = new THREE.Mesh(new THREE.CircleGeometry(0.4, 40), face);
      const needle = new THREE.Mesh(new THREE.BoxGeometry(0.017, 0.37, 0.008).translate(0, 0.13, 0), red);
      needle.position.set(0, -0.012, 0.03);
      dial.add(disc, solid(new THREE.TorusGeometry(0.41, 0.035, 12, 44), this.rim), solid(beam(0.05, 0.5, 0.05, 0, 0.62, -0.05), this.rim), needle);
      dial.position.set(1.72, 2.6, -hall.index * HALL_LENGTH + 0.22);
      dial.rotation.y = -0.2;
      ride.scene.add(dial);
      const price = hall.data.price ?? 1;
      this.needles.push({ needle, price, shown: 1 });
      // A stretch of tunnel worth seventy cents gets seventy-cent light.
      if (this.dims) hall.bright = clamp((price - 0.67) / 0.1, 0.22, 1);
    }
  }
  update(ride: Ride, dt: number): void {
    for (const [i, dial] of this.needles.entries()) {
      const ahead = ride.z + i * HALL_LENGTH;
      dial.needle.parent!.visible = ahead > -2 && ahead < 60;
      // It drops as you come up to it.
      if (ahead < 24) dial.shown = approach(dial.shown, dial.price, 1.6, dt);
      dial.needle.rotation.z = dialAngle(dial.shown);
    }
    if (this.dims) ride.services.audio.gateMusic(clamp(((ride.hall.data.price ?? 1) - 0.69) / 0.08, 0.1, 1), 2);
  }
  screen(ride: Ride, context: CanvasRenderingContext2D): void {
    write(context, `$1 = $${(ride.hall.data.price ?? 1).toFixed(3)}`, 262, 172, 28);
  }
}
const dialAngle = (price: number) => 2.05 - (clamp(price, 0.58, 1.01) - 0.6) * (4.1 / 0.4);

/** March 2023. Closed until Monday, on both sides. */
export class Bank extends Dials {
  private readonly shutter: THREE.MeshStandardMaterial;
  constructor(shutter: THREE.MeshStandardMaterial, rim: THREE.Material) {
    super(rim, false);
    this.shutter = shutter;
  }
  override start(ride: Ride): void {
    super.start(ride);
    const slats: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 24; i++) slats.push(new THREE.CylinderGeometry(0.055, 0.055, 2, 8, 1, false, 0, Math.PI).rotateZ(Math.PI / 2).rotateX(Math.PI / 2).translate(0, 0.98 + i * 0.075, 0).toNonIndexed());
    slats.push(beam(2.3, 0.2, 0.2, 0, 2.84, 0), beam(0.12, 2.9, 0.16, -1.08, 1.45, 0), beam(0.12, 2.9, 0.16, 1.08, 1.45, 0), beam(2.2, 0.9, 0.12, 0, 0.45, -0.02));
    const geometry = mergeGeometries(slats);
    const windows = new THREE.InstancedMesh(geometry, this.shutter, ride.tunnel.halls.length * 2);
    windows.castShadow = windows.receiveShadow = true;
    windows.frustumCulled = false;
    const oak = new THREE.MeshStandardMaterial({ color: "#3b2414", roughness: 0.4 });
    litByHalls(oak);
    const counters = new THREE.InstancedMesh(beam(2.4, 0.07, 0.5, 0, 0.95, 0.2), oak, ride.tunnel.halls.length * 2);
    counters.castShadow = counters.receiveShadow = true;
    counters.frustumCulled = false;
    const map = plateTexture([{ text: "CLOSED", size: 120 }, { text: "OPEN MONDAY 8.30", size: 54 }], 560, 260, { background: "#ddd6c2", ink: "#1f1c18", border: "#1f1c18", wear: 0.5 });
    const paper = new THREE.MeshStandardMaterial({ map, roughness: 0.8 });
    litByHalls(paper);
    const notices = new THREE.InstancedMesh(new THREE.PlaneGeometry(0.72, 0.335), paper, ride.tunnel.halls.length * 2);
    notices.frustumCulled = false;
    notices.receiveShadow = true;
    for (const hall of ride.tunnel.halls) {
      for (const [i, side] of [-1, 1].entries()) {
        const z = -hall.index * HALL_LENGTH - bayZ(2);
        const slot = hall.index * 2 + i;
        windows.setMatrixAt(slot, at(side * (HALF_WIDTH - 0.12), 0, z, (-side * Math.PI) / 2));
        counters.setMatrixAt(slot, at(side * (HALF_WIDTH - 0.12), 0, z, (-side * Math.PI) / 2));
        notices.setMatrixAt(slot, at(side * (HALF_WIDTH - 0.24), 1.75 + (slot % 3) * 0.05, z + ((slot % 5) - 2) * 0.12, (-side * Math.PI) / 2));
      }
    }
    ride.scene.add(windows, counters, notices);
  }
}

/** September 2022. Forty rigs, and then none, except for one. */
export class Rigs implements SetPiece {
  /** The first block without them, 15,537,394. */
  private static readonly QUIET = 24;
  private static readonly LEFT_ON = 42;
  private readonly generators: Crowd;
  private readonly fans: Crowd;
  private readonly lights: THREE.InstancedMesh;
  private off = false;
  private darkFor = 0;
  constructor(generator: Model, fan: Model) {
    this.generators = new Crowd(generator, 24);
    this.fans = new Crowd(fan, 24);
    this.lights = new THREE.InstancedMesh(new THREE.SphereGeometry(0.018, 8, 6), new THREE.MeshBasicMaterial(), 60);
    this.lights.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(180), 3);
    this.lights.frustumCulled = false;
  }
  start(ride: Ride): void {
    ride.scene.add(this.generators.group, this.fans.group, this.lights);
    for (const hall of ride.tunnel.halls) if (hall.index < Rigs.QUIET) hall.bright = 0.7;
    this.arrange(ride);
  }
  enter(ride: Ride, hall: Hall): void {
    if (hall.index === Rigs.QUIET && !this.off) this.switchOff(ride);
    this.arrange(ride);
  }
  /** The roar goes, and the tune that was under it all the time goes on. */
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
  private arrange(ride: Ride): void {
    this.generators.begin();
    this.fans.begin();
    let lights = 0;
    const first = Math.max(0, ride.hallIndex - 1);
    for (let hall = first; hall < Math.min(ride.tunnel.halls.length, first + 7); hall++) {
      for (const bay of [1, 3]) {
        for (const side of [-1, 1]) {
          const z = -hall * HALL_LENGTH - bayZ(bay);
          const fan = (bay === 1) === (side === 1);
          (fan ? this.fans : this.generators).add(at(side * 2.55, 0.02, z, (-side * Math.PI) / 2, fan ? 1.35 : 1.5));
          const on = !this.off || (hall === Rigs.LEFT_ON && bay === 3 && side === 1);
          this.lights.setMatrixAt(lights, at(side * 2.02, 0.72, z + 0.3));
          this.lights.instanceColor!.setXYZ(lights++, on ? 0.5 : 0.02, on ? 4 : 0.02, on ? 0.9 : 0.02);
        }
      }
    }
    this.lights.count = lights;
    this.lights.instanceMatrix.needsUpdate = this.lights.instanceColor!.needsUpdate = true;
    this.generators.end();
    this.fans.end();
  }
  update(ride: Ride, dt: number): void {
    const { audio, gfx } = ride.services;
    if (!this.off && isPlugOut(ride.quests)) {
      this.switchOff(ride);
      this.arrange(ride);
    }
    if (!this.off) {
      audio.setRigs(0.3);
      if (Math.random() < dt * 5) gfx.addShake(0.05);
      return;
    }
    if (this.darkFor > 0) {
      this.darkFor -= dt;
      if (this.darkFor > 0) return;
      // Every lamp back on, and it costs next to nothing.
      for (const hall of ride.tunnel.halls) {
        if (hall.index < Rigs.QUIET - 2) continue;
        hall.bright = 0.9;
        ride.tunnel.switchOn(hall, "#fff0d8");
      }
      audio.play("bright");
    }
    const near = ride.z + (Rigs.LEFT_ON + 0.6) * HALL_LENGTH;
    audio.setRigs(clamp(1 - Math.abs(near) / 45, 0, 1) * 0.13);
  }
  dispose(): void {
    this.generators.dispose();
    this.fans.dispose();
  }
}

/** November 2022. One stroke of the bell for each withdrawal. */
export class Withdrawals implements SetPiece {
  private readonly suitcases: Crowd;
  private readonly rolling: { x: number; z: number }[] = [];
  private readonly metal: THREE.Material;
  private strokes = 0;
  private nextIn = 0;
  private spacing = 0.3;
  constructor(suitcase: Model, metal: THREE.Material) {
    this.suitcases = new Crowd(suitcase, 24);
    this.metal = metal;
  }
  start(ride: Ride): void {
    ride.scene.add(this.suitcases.group);
    const map = plateTexture([{ text: "WITHDRAWALS ARE", size: 74 }, { text: "PROCESSING", size: 104 }], 720, 250, { background: "#0f3b28", ink: "#e8ffe9" });
    const face = new THREE.MeshStandardMaterial({ map, emissiveMap: map, emissive: "#ffffff", emissiveIntensity: 1.1, roughness: 0.4 });
    const box = beam(1.24, 0.46, 0.12);
    for (let hall = 2; hall < ride.tunnel.halls.length; hall += 3) {
      const sign = new THREE.Group();
      const front = new THREE.Mesh(new THREE.PlaneGeometry(1.16, 0.4), face);
      front.position.z = 0.064;
      sign.add(solid(box, this.metal), front);
      sign.position.set(-1.78, 2.72, -hall * HALL_LENGTH + 0.2);
      sign.rotation.y = 0.22;
      ride.scene.add(sign);
    }
    // Rails for luggage, on the right of the line.
    const track = solid(mergeGeometries([beam(0.04, 0.05, ride.tunnel.halls.length * HALL_LENGTH, 1.3, 0.1, 0), beam(0.04, 0.05, ride.tunnel.halls.length * HALL_LENGTH, 1.72, 0.1, 0)]), this.metal);
    track.position.z = ride.tunnel.endZ / 2;
    ride.scene.add(track);
  }
  enter(ride: Ride, hall: Hall): void {
    this.strokes = hall.data.paidOut ?? 0;
    this.spacing = clamp(1.7 / Math.max(1, this.strokes), 0.13, 0.6);
    if (hall.index === 25) {
      ride.services.audio.gateMusic(0, 0.6);
      ride.services.audio.setWind(0.02);
    }
    for (let i = 0; i < (hall.data.collected ?? 0) + (hall.index > 32 ? 1 : 0); i++) this.rolling.push({ x: 1.51, z: ride.z - 38 - i * 1.6 });
  }
  update(ride: Ride, dt: number): void {
    this.nextIn -= dt;
    if (this.strokes > 0 && this.nextIn <= 0) {
      this.strokes--;
      this.nextIn = this.spacing;
      ride.services.audio.bell(0.8);
      ride.life.served();
    }
    this.suitcases.begin();
    for (const suitcase of this.rolling) {
      suitcase.z += dt * 2.6;
      if (suitcase.z > ride.z + 4) continue;
      this.suitcases.add(at(suitcase.x, 0.13, suitcase.z, Math.PI / 2, 0.8));
    }
    this.suitcases.end();
  }
  screen(ride: Ride, context: CanvasRenderingContext2D): void {
    write(context, `paid out ${ride.hall.data.paidOut ?? 0}`, 262, 172, 28);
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
    if (hall.index === 7) for (const ahead of [halls[10], halls[12]]) if (ahead) ride.tunnel.chill(ahead);
    if (hall.index >= 11) {
      const ahead = halls[hall.index + (hall.index < 22 ? 5 : 4)];
      if (ahead && !ahead.lit && (hall.index > 20 || hall.index % 2 === 0)) {
        ride.tunnel.chill(ahead, ahead.records.filter(() => random.chance(clamp(hall.index / 34, 0.3, 1))));
      }
    }
    if (hall.index === 21) audio.gateMusic(0, 6);
    if (hall.index >= 26) audio.cryo(clamp((hall.index - 25) / 18, 0, 1) * 0.16);
    ride.services.gfx.grey = clamp((hall.index - 14) / 28, 0, 1) * 0.4;
  }
  dispose(): void {}
}

/** January 2026. A race that one lamp loses. */
export class ManyLamps implements SetPiece {
  private static readonly HELP_COMES = 19;
  private static readonly STOPPED = 32;
  /** How many halls it has got through. */
  private front = 5;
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
    if (hall.index === ManyLamps.HELP_COMES) {
      audio.play("together");
      audio.gateMusic(0.25, 1);
    }
    if (hall.index > ManyLamps.HELP_COMES) {
      audio.gateMusic(clamp((hall.index - ManyLamps.HELP_COMES) / 12, 0.25, 1), 2);
      // From here on somebody else gets to some of them first.
      for (const other of ride.tunnel.halls.slice(hall.index + 1, hall.index + 5)) {
        if (other.lit || new Random(other.data.hash).next() > (hall.index - ManyLamps.HELP_COMES) / 9) continue;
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
    // It can't move while it's being watched: point the lamp right down the line and it stops.
    const watched = services.input.aim.y > -0.12 && Math.abs(services.input.aim.x) < 0.09 && ride.cart.power > 0.3;
    if (!watched && helped < 1) {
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
    if (index >= ManyLamps.HELP_COMES) {
      this.arrivals -= dt;
      if (this.arrivals <= 0 && this.visitors.count < 90) {
        this.arrivals = 0.5 - helped * 0.33;
        const i = this.visitors.count;
        const side = i % 2 ? 1 : -1;
        this.visitors.add(side * (1.15 + Math.random() * 0.75), 1.45 + Math.random() * 0.35, ride.z + 5, ride.tunnel.endZ + 8 + Math.random() * 26, 8.5 + Math.random() * 5, otherColor(i));
      }
    }
    services.audio.cryo(0.13 - helped * 0.06);
    services.gfx.grey = 0.3 * (1 - helped);
    this.visitors.update(dt, ride.camera);
  }
  screen(ride: Ride, context: CanvasRenderingContext2D): void {
    write(context, `readers ${ride.hallIndex < ManyLamps.HELP_COMES ? 2 : 2 + this.visitors.count}`, 262, 172, 28);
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
      if (hall.index % 2) this.visitors.add((hall.index % 4 === 1 ? 1 : -1) * 1.7, 1.5, -hall.index * HALL_LENGTH - 4, -hall.index * HALL_LENGTH + 40, 1.2, otherColor(hall.index));
    }
    ride.services.gfx.grey = 0;
  }
  update(ride: Ride, dt: number): void {
    ride.charge = 1;
    this.visitors.update(dt, ride.camera);
    // One by one they go out behind the cart. Nobody needs them.
    const from = ride.tunnel.halls.length - 9;
    const behind = ride.tunnel.halls[ride.hallIndex - 1];
    if (behind && behind.index > from && behind.lit) ride.tunnel.switchOff(behind);
  }
}
