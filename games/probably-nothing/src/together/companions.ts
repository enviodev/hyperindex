import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { canvasTexture, FONTS } from "../engine/text.ts";
import { approach, clamp } from "../engine/math.ts";
import type { Line } from "../story/script.ts";
import { TOGETHER } from "../story/together-lines.ts";
import type { Hall, ThingRecord } from "../world/tunnel.ts";
import { HALL_LENGTH } from "../world/hall-light.ts";
import type { Lamp } from "./lamp-code.ts";
import { MOST_LAMPS } from "./lamp-code.ts";
import { RIDES, type RideId } from "./lamp-list.ts";
import { colorOf, nameOf } from "./lamps.ts";
import type { Companion, Party } from "./party.ts";
import { MOST_IN_PARTY, type Presence } from "./protocol.ts";

/** What this needs of a ride. Tests fake it. */
export interface Railway {
  scene: THREE.Scene;
  /** The driver's eyes, in line space. */
  camera: THREE.Camera;
  z: number;
  speed: number;
  charge: number;
  braked: boolean;
  isStanding: boolean;
  hallIndex: number;
  level: { blocks: { number: number }[] };
  tunnel: { halls: Pick<Hall, "records">[]; markRead(record: ThingRecord): boolean };
  brakes: Map<string, number>;
  cart: { printer: { print(who: string, text: string): void } };
  services: { audio: { toot(volume?: number, far?: number): void }; talk: { busy: boolean; say(lines: Line[]): Promise<void> } };
}

const GLOWS = MOST_LAMPS + MOST_IN_PARTY * 2 + 24;
const TAGS = MOST_LAMPS + MOST_IN_PARTY;
/** Somebody further off than this is a glimmer at that distance: better than nobody at all. */
const FURTHEST = 34;
/** Metres one may be in front before their wagon eases off, for the others to catch up. */
const TOO_FAR_AHEAD = HALL_LENGTH * 1.5;
const EASES_TO = 0.75;
/** Whistling brings light from somebody this near, in metres. */
const EARSHOT = HALL_LENGTH * 4;
const LIGHT_BROUGHT = 0.5;
const RINGS_AGAIN_AFTER = 20;
/** When help comes in `locks`, if nobody has blown a whistle by then. */
const HELP_COMES = 19;
const READS_EVERY = 1.6;

/** A lamp that was given, on this ride. */
interface Given {
  lamp: Lamp;
  position: THREE.Vector3;
  /** 0 to 1. */
  light: number;
  isHere: boolean;
  readsIn: number;
}
interface Spark {
  position: THREE.Vector3;
  color: THREE.Color;
  left: number;
}

/**
 * Other people's lamps on this ride: those that came in a link, and those of whoever is riding right now.
 * Drawn as lights only. They cast none, so no shader is made again when somebody comes or goes.
 */
export class Companions {
  private readonly ride: Railway;
  private readonly rideId: RideId;
  private readonly party: Party | null;
  private readonly given: Given[];
  private readonly glows: THREE.InstancedMesh;
  private readonly tags: THREE.InstancedMesh;
  private readonly beams: THREE.InstancedMesh;
  private readonly wagons: THREE.InstancedMesh;
  private readonly atlas = document.createElement("canvas");
  private readonly atlasTexture: THREE.CanvasTexture;
  private readonly rows: THREE.InstancedBufferAttribute;
  private readonly written = new Array<string>(TAGS).fill("");
  private readonly shown = new Map<Companion, { light: number }>();
  private readonly sparks: Spark[] = [];
  private readonly said = new Set<string>();
  private time = 0;
  private rings = 0;
  private rungAt = -Infinity;
  private readonly color = new THREE.Color();
  private readonly matrix = new THREE.Matrix4();

  constructor({ ride, rideId, given, party }: { ride: Railway; rideId: RideId; given: readonly Lamp[]; party: Party | null }) {
    this.ride = ride;
    this.rideId = rideId;
    this.party = party;
    this.given = given.map((lamp, i) => ({ lamp, position: this.placeOf(i, ride.z).setZ(ride.z + 6), light: 0, isHere: rideId !== "locks", readsIn: 1 + i * 0.4 }));

    const glowing = { transparent: true, depthWrite: false, blending: THREE.AdditiveBlending };
    this.glows = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), new THREE.ShaderMaterial({
      ...glowing,
      vertexShader: /* glsl */ `varying vec2 vUv; varying vec3 vColor; void main() { vUv = uv; vColor = instanceColor; gl_Position = projectionMatrix * viewMatrix * instanceMatrix * vec4(position, 1.0); }`,
      fragmentShader: /* glsl */ `varying vec2 vUv; varying vec3 vColor; void main() { float r = length(vUv - 0.5) * 2.0; gl_FragColor = vec4(vColor * (pow(max(0.0, 1.0 - r), 3.0) * 0.8 + smoothstep(0.12, 0.03, r) * 7.0), 1.0); }`,
    }), GLOWS);
    // Along -z, one metre long, for `reach` to stretch. In slices, so that it follows a bend.
    const cone = new THREE.CylinderGeometry(0.02, 0.14, 1, 14, 10, true).translate(0, -0.5, 0).rotateX(Math.PI / 2);
    this.beams = new THREE.InstancedMesh(cone, new THREE.ShaderMaterial({
      ...glowing,
      side: THREE.DoubleSide,
      vertexShader: /* glsl */ `varying float vAlong; varying vec3 vColor; void main() { vAlong = -position.z; vColor = instanceColor; gl_Position = projectionMatrix * viewMatrix * instanceMatrix * vec4(position, 1.0); }`,
      fragmentShader: /* glsl */ `varying float vAlong; varying vec3 vColor; void main() { gl_FragColor = vec4(vColor * 0.11 * (1.0 - vAlong) * (1.0 - vAlong), 1.0); }`,
    }), MOST_IN_PARTY);

    Object.assign(this.atlas, { width: 256, height: 64 * TAGS });
    this.atlasTexture = canvasTexture(this.atlas);
    const tag = new THREE.PlaneGeometry(0.42, 0.105);
    this.rows = new THREE.InstancedBufferAttribute(new Float32Array(TAGS), 1);
    tag.setAttribute("aRow", this.rows);
    this.tags = new THREE.InstancedMesh(tag, new THREE.ShaderMaterial({
      uniforms: { uNames: { value: this.atlasTexture } },
      vertexShader: /* glsl */ `attribute float aRow; varying vec2 vUv; varying float vLight; void main() { vUv = vec2(uv.x, 1.0 - (aRow + 1.0 - uv.y) / ${TAGS.toFixed(1)}); vLight = instanceColor.r; gl_Position = projectionMatrix * viewMatrix * instanceMatrix * vec4(position, 1.0); }`,
      fragmentShader: /* glsl */ `uniform sampler2D uNames; varying vec2 vUv; varying float vLight; void main() { gl_FragColor = vec4(texture2D(uNames, vUv).rgb * vLight, 1.0); }`,
    }), TAGS);
    // Only its shape against the light: it is far off, and everything else about it would be made up.
    const wagon = mergeGeometries([
      new THREE.BoxGeometry(1.3, 0.55, 1.9).translate(0, 0.72, 0),
      ...[-0.6, 0.6].flatMap((x) => [-0.6, 0.6].map((z) => new THREE.CylinderGeometry(0.27, 0.27, 0.1, 14).rotateZ(Math.PI / 2).translate(x, 0.3, z))),
    ]);
    this.wagons = new THREE.InstancedMesh(wagon, new THREE.MeshBasicMaterial({ color: "#15100d" }), MOST_IN_PARTY);
    for (const mesh of [this.glows, this.tags, this.beams, this.wagons]) {
      if (mesh !== this.wagons) mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(mesh.instanceMatrix.count * 3), 3);
      mesh.count = 0;
      mesh.frustumCulled = false;
      ride.scene.add(mesh);
    }
    if (party) {
      party.events = {
        read: (companion, { ride: where, block, hall, record }) => this.isHere({ ride: where, block }) && this.theyRead(companion, hall, record),
        whistled: (companion) => this.theyWhistled(companion),
        left: (companion) => {
          this.shown.delete(companion);
          if (companion.latest) this.sayOnce("left", TOGETHER.theyLeft);
        },
      };
    }
  }

  /** Lamps that are really here, for a ride that counts its helpers. */
  get helping(): number {
    return this.given.filter(({ isHere }) => isHere).length + this.together().length;
  }

  // ---- What the player does ----

  /** The player read something. */
  read(record: ThingRecord): void {
    if (!this.party) return;
    const at = this.ride.tunnel.halls[record.hall]?.records.indexOf(record) ?? -1;
    if (at >= 0) this.party.say({ kind: "read", read: { ...this.place, hall: record.hall, record: at } });
  }
  /** The player blew the whistle. */
  whistle(): void {
    const { ride, party } = this;
    party?.say({ kind: "whistle" });
    this.rings++;
    if (this.rideId === "locks") this.comeAndHelp();
    // Whoever is near lends some light. You only have to ask.
    const isNear = this.together().some(({ here }) => Math.abs(here.z / 100 - ride.z) < EARSHOT);
    if (!isNear || this.time - this.rungAt < RINGS_AGAIN_AFTER) return;
    this.rungAt = this.time;
    ride.charge = Math.min(1, ride.charge + LIGHT_BROUGHT);
    ride.services.audio.toot(0.8, 0.5);
  }

  // ---- What the others do ----

  private theyWhistled(companion: Companion): void {
    const here = companion.at(this.party!.now);
    const distance = here && this.isHere(here) ? Math.abs(here.z / 100 - this.ride.z) : FURTHEST * 2;
    this.ride.services.audio.toot(1, clamp(distance / (HALL_LENGTH * 8), 0.15, 0.9));
    this.ride.cart.printer.print(nameOf(companion.who).toUpperCase(), "Toot.");
  }
  private theyRead(companion: Companion, hall: number, index: number): void {
    const record = this.ride.tunnel.halls[hall]?.records[index];
    if (!record) return;
    this.spark(record.position, colorOf(companion.who));
    // In that one, whoever gets there first saves it for everybody. In the others each has the things for themselves.
    if (this.rideId === "locks" && !record.read) this.ride.tunnel.markRead(record);
  }
  private spark(at: THREE.Vector3, color: string): void {
    if (this.sparks.length < 24) this.sparks.push({ position: at.clone(), color: new THREE.Color(color), left: 1 });
  }
  /** The lamps that were given come from behind: the friend's own on the first ring, and by name. */
  private comeAndHelp(): void {
    const { ride } = this;
    const [first, ...others] = this.given;
    if (!first) return;
    if (!first.isHere) {
      this.send(first);
      ride.cart.printer.print(nameOf(first.lamp).toUpperCase(), "You rang.");
      this.sayOnce("comesFirst", TOGETHER.comesFirst);
    } else for (const other of others) if (!other.isHere) this.send(other);
  }
  private send(given: Given): void {
    given.isHere = true;
    given.position.z = this.ride.z + 7;
  }
  private sayOnce(id: string, lines: Line[]): void {
    const { talk } = this.ride.services;
    if (this.said.has(id) || talk.busy) return;
    this.said.add(id);
    void talk.say(lines);
  }

  // ---- Every frame ----

  private get place(): { ride: number; block: number } {
    return { ride: RIDES.indexOf(this.rideId), block: this.ride.level.blocks[0]!.number };
  }
  private isHere(there: { ride: number; block: number }): boolean {
    const { ride, block } = this.place;
    return there.ride === ride && there.block === block;
  }
  /** Everybody on this ride who hasn't gone quiet. */
  private together(): { companion: Companion; here: Presence }[] {
    const { party } = this;
    if (!party) return [];
    return [...party.companions.values()].flatMap((companion) => {
      const here = companion.isQuiet(party.now) ? null : companion.at(party.now);
      return here && this.isHere(here) ? [{ companion, here }] : [];
    });
  }
  /** Up by the walls and out of the way: the middle is where things are done. */
  private placeOf(i: number, z: number): THREE.Vector3 {
    const side = i % 2 ? 1 : -1;
    return new THREE.Vector3(side * (1.62 + (i % 3) * 0.12), 2.2 + Math.sin(i * 2.1) * 0.16, z - 5.2 - i * 1.5);
  }

  /** `aim` is what the player's lamp points at, in line space. */
  update(dt: number, aim: THREE.Vector3): void {
    this.time += dt;
    const { ride, party } = this;
    party?.here({
      ...this.place,
      z: Math.round(ride.z * 100),
      speed: Math.round(clamp(ride.speed * 100, 0, 3000)),
      aim: [Math.round(clamp(aim.x, -4, 4) * 100), Math.round(clamp(aim.y, -1, 6) * 100), Math.round(clamp(ride.z - aim.z, -10, 40) * 100)],
      isPaused: ride.braked,
    });
    const together = this.together();
    this.keepTogether(together, dt);
    if (this.rideId === "locks") this.beforeHelp();
    this.moveGiven(dt);
    this.draw(together, dt);
  }
  private beforeHelp(): void {
    if (this.given.length === 0) return;
    if (this.ride.hallIndex >= 2 && this.rings === 0) this.sayOnce("staysBehind", TOGETHER.staysBehind);
    // Nobody rang. They come anyway.
    if (this.ride.hallIndex >= HELP_COMES && !this.given[0]!.isHere) this.comeAndHelp();
    if (this.ride.hallIndex >= HELP_COMES + 2 && this.given.some(({ isHere }) => !isHere)) this.comeAndHelp();
  }
  /** Whoever is in front goes a little easier. Nobody is stopped, and nobody waits for a wagon with its brake on. */
  private keepTogether(together: { here: Presence }[], dt: number): void {
    const { ride } = this;
    const last = Math.max(...together.filter(({ here }) => !here.isPaused && here.speed > 50).map(({ here }) => here.z / 100));
    const goal = last - ride.z > TOO_FAR_AHEAD && last - ride.z < HALL_LENGTH * 8 ? EASES_TO : 1;
    const share = approach(ride.brakes.get("together") ?? 1, goal, 1.5, dt);
    if (share > 0.995) ride.brakes.delete("together");
    else ride.brakes.set("together", share);
    if (together.length === 0) return;
    if (together.some(({ here }) => Math.abs(here.z / 100 - ride.z) < FURTHEST)) this.sayOnce("somebody", TOGETHER.somebodyIsThere);
    if (ride.charge < 0.12 && this.time - this.rungAt > RINGS_AGAIN_AFTER) this.sayOnce("ring", TOGETHER.ringForLight);
  }
  private moveGiven(dt: number): void {
    const { ride } = this;
    for (const [i, given] of this.given.entries()) {
      const goal = this.placeOf(i, ride.z);
      if (!given.isHere) goal.z = ride.z + 9;
      given.position.x = approach(given.position.x, goal.x, 1.4, dt);
      given.position.y = approach(given.position.y, goal.y, 1.4, dt);
      // The wagon's own speed first, or they'd always be a few metres short.
      given.position.z = approach(given.position.z - ride.speed * dt, goal.z, 0.9, dt);
      given.light = approach(given.light, given.isHere ? 1 : 0, 0.8, dt);
      if (this.rideId === "locks" && given.isHere && given.light > 0.7) this.helpRead(given, dt);
    }
  }
  /** Each of them really helps: it reads something the other reader hasn't got to yet. */
  private helpRead(given: Given, dt: number): void {
    given.readsIn -= dt;
    if (given.readsIn > 0) return;
    given.readsIn = READS_EVERY;
    const { halls } = this.ride.tunnel;
    for (let hall = this.ride.hallIndex + 1; hall <= this.ride.hallIndex + 3; hall++) {
      const record = halls[hall]?.records.find(({ read }) => !read);
      if (!record) continue;
      this.ride.tunnel.markRead(record);
      this.spark(record.position, colorOf(given.lamp));
      return;
    }
  }

  // ---- The picture ----

  private draw(together: { companion: Companion; here: Presence }[], dt: number): void {
    for (const mesh of [this.glows, this.tags, this.beams, this.wagons]) mesh.count = 0;
    const { ride } = this;
    const eye = ride.camera.position;
    for (const [i, { lamp, position, light }] of this.given.entries()) {
      if (light < 0.02) continue;
      const at = this.bob(position, i * 1.7, 1);
      this.glow(at, 0.62, colorOf(lamp), light * 0.42);
      this.tag(i, nameOf(lamp), at.setY(at.y - 0.2), light * 0.4);
    }
    const riding = new Set(together.map(({ companion }) => companion));
    for (const { companion, here } of together) {
      const state = this.shown.get(companion) ?? { light: 0 };
      this.shown.set(companion, state);
      state.light = approach(state.light, here.isPaused ? 0.35 : 1, 1.6, dt);
      this.drawCompanion(companion, here, state.light, eye);
    }
    for (const companion of this.shown.keys()) if (!riding.has(companion)) this.shown.delete(companion);
    for (const spark of this.sparks) {
      spark.left -= dt * 1.4;
      this.glow(spark.position, 0.5 + (1 - spark.left) * 0.8, `#${spark.color.getHexString()}`, Math.max(0, spark.left) * 0.5);
    }
    while (this.sparks[0] && this.sparks[0].left <= 0) this.sparks.shift();
    for (const mesh of [this.glows, this.tags, this.beams, this.wagons]) {
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
    this.rows.needsUpdate = true;
  }
  private drawCompanion({ seat, who }: Companion, here: Presence, light: number, eye: THREE.Vector3): void {
    const { ride } = this;
    const ahead = ride.z - here.z / 100;
    // Side by side there is no room for two, so they are seen just in front.
    const shownAhead = clamp(ahead, -FURTHEST, FURTHEST);
    const z = ride.z - (Math.abs(shownAhead) < 5 ? 5 : shownAhead);
    const nearness = 1 - clamp((Math.abs(shownAhead) - 6) / FURTHEST, 0, 0.6);
    const lane = (seat % 2 ? 1 : -1) * (0.5 + (seat >> 1) * 0.35);
    const at = this.bob(new THREE.Vector3(lane, 1.62, z), seat * 2.3, here.speed > 20 && !here.isPaused ? 1 : 0.15);
    const color = colorOf(who);
    this.glow(at, 1.5, color, light * 0.75 * nearness);
    if (Math.abs(shownAhead) < 22) this.tag(MOST_LAMPS + seat, nameOf(who), at.clone().setY(at.y + 0.34), light * 0.55 * nearness);
    if (Math.abs(shownAhead) > 6) this.wagons.setMatrixAt(this.wagons.count++, this.matrix.makeTranslation(0, 0, z + 0.9));
    if (here.isPaused) return;
    const [x, y, reach] = here.aim;
    const aim = new THREE.Vector3(x / 100, y / 100, z - reach / 100);
    const distance = at.distanceTo(aim);
    if (distance < 0.5 || at.distanceTo(eye) < 1) return;
    const turn = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, -1), aim.clone().sub(at).divideScalar(distance));
    const i = this.beams.count++;
    this.beams.setMatrixAt(i, this.matrix.compose(at, turn, new THREE.Vector3(distance, distance, distance)));
    this.paint(this.beams, i, color, light);
    this.glow(aim.lerp(at, 0.03), 1.9, color, light * 0.13);
  }
  private bob(at: THREE.Vector3, phase: number, walking: number): THREE.Vector3 {
    return new THREE.Vector3(at.x + Math.sin(this.time * 1.9 + phase) * 0.05 * walking, at.y + Math.abs(Math.sin(this.time * 3.6 + phase)) * 0.05 * walking, at.z);
  }
  private glow(at: THREE.Vector3, size: number, color: string, light: number): void {
    if (this.glows.count >= GLOWS) return;
    const i = this.glows.count++;
    this.glows.setMatrixAt(i, this.matrix.compose(at, this.ride.camera.quaternion, new THREE.Vector3(size, size, size)));
    this.paint(this.glows, i, color, light);
  }
  private paint(mesh: THREE.InstancedMesh, i: number, color: string, light: number): void {
    const { r, g, b } = this.color.set(color).multiplyScalar(light);
    mesh.instanceColor!.setXYZ(i, r, g, b);
  }
  private tag(row: number, name: string, at: THREE.Vector3, light: number): void {
    if (this.written[row] !== name) this.write(row, name);
    const i = this.tags.count++;
    this.rows.setX(i, row);
    this.tags.setMatrixAt(i, this.matrix.compose(at, this.ride.camera.quaternion, new THREE.Vector3(1, 1, 1)));
    this.tags.instanceColor!.setXYZ(i, light, 0, 0);
  }
  private write(row: number, name: string): void {
    this.written[row] = name;
    const context = this.atlas.getContext("2d")!;
    context.fillStyle = "#e9d6ab";
    context.fillRect(0, row * 64, 256, 64);
    context.fillStyle = "#2b2320";
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.font = `400 50px ${FONTS.hand}`;
    context.fillText(name, 128, row * 64 + 34, 240);
    this.atlasTexture.needsUpdate = true;
  }

  dispose(): void {
    // The party goes on in the room, and to the next ride.
    if (this.party) this.party.events = {};
    this.ride.brakes.delete("together");
    this.atlasTexture.dispose();
    for (const mesh of [this.glows, this.tags, this.beams, this.wagons]) {
      mesh.geometry.dispose();
      (mesh.material as THREE.Material).dispose();
      mesh.dispose();
    }
  }
}
