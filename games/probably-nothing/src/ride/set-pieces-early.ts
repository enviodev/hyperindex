import * as THREE from "three";
import { approach, clamp, Random, smoothstep } from "../engine/math.ts";
import { FORK } from "../story/script.ts";
import { Crowd, type Model } from "../world/assets.ts";
import { HALL_LENGTH } from "../world/hall-light.ts";
import { type Hall } from "../world/tunnel.ts";
import type { Ride } from "./ride.ts";
import { Spot } from "./spot.ts";
import { at, type SetPiece } from "./set-piece.ts";
import { ONE_NOTEBOOK, TWO_NOTEBOOKS } from "./sights/two-notebooks.ts";

/** July 2016. One notebook becomes two, and both are the real one. */
export class Fork implements SetPiece {
  private readonly gentleman = new Spot(new THREE.Vector3(1.25, 1.2, -TWO_NOTEBOOKS * HALL_LENGTH - 5.5), 0.6, HALL_LENGTH + 5.5);
  private asked = false;
  start(ride: Ride): void {
    ride.spots.push(this.gentleman);
    void this.gentleman.lit().then(() => {
      ride.services.audio.tock(2);
      void ride.services.talk.say(FORK.classic);
    });
  }
  enter(ride: Ride, hall: Hall): void {
    if (hall.index !== ONE_NOTEBOOK || this.asked) return;
    this.asked = true;
    void ride.services.talk.say(FORK.ask);
  }
}

interface Cat {
  position: THREE.Vector3;
  turn: number;
  hall: number;
  watched: number;
  counted: boolean;
  /** Where beside the track it trots to, once it has been seen on it. */
  goesTo?: number;
}
/** How fast a cat that has been seen leaves, in metres a second, and how high it bounds. */
const TROT = { speed: 2.4, high: 0.09 };
/** Where the wagon stops for a cat, in metres. Nose to nose, it gives way by itself, this many times slower than in the light. */
const STANDS_AT = 2.3;
/** Halls, and metres. */
const QUEUES = [[13, 14], [16, 21]] as const;
const QUEUES_APART = 2.6;
/** What they all do when they hear a whistle, but one, who is late: seconds in which they sit up, and in which they have had enough of it. */
const HEARS = { up: 1.5, down: 1.2, late: 0.8, taller: 1.3, flatter: 0.62 };
const STARING = 0.1;
/** December 2017. They multiply while nobody is looking, and they sit on the line. */
export class Cats implements SetPiece {
  private static readonly LIMIT = 90;
  private static readonly PER_HALL = 7;
  private readonly crowd: Crowd;
  private readonly cats: Cat[] = [];
  private readonly random = new Random("kitties");
  /** Seconds since they heard the whistle. */
  private heard = Infinity;
  /** It has heard enough whistles to know how it is done. */
  private isTooting = false;
  private isStill = false;
  private breedIn = 1;
  private changed = true;
  constructor(model: Model) {
    this.crowd = new Crowd(model, Cats.LIMIT);
  }
  start(ride: Ride): void {
    ride.scene.add(this.crowd.group);
    for (let hall = 3; hall < 36; hall += 1) if (!ride.isClaimed(hall)) this.add(hall, this.random.range(-0.5, 0.5), -hall * HALL_LENGTH - this.random.range(2, 11));
    // The queue for the counter where he only wants to send some money: one behind another, and nobody else gets in.
    for (const [first, last] of QUEUES) for (let z = -first * HALL_LENGTH - 1.5; z > -(last + 1) * HALL_LENGTH + 1; z -= QUEUES_APART) this.cats.push({ position: new THREE.Vector3(1.5, 0.02, z), turn: Math.PI, hall: Math.floor(-z / HALL_LENGTH), watched: 0, counted: true });
  }
  private add(hall: number, x: number, z: number): void {
    this.cats.push({ position: new THREE.Vector3(x, Math.abs(x) < 0.75 ? 0.1 : 0.02, z), turn: 0, hall, watched: 0, counted: false });
    this.changed = true;
  }
  update(ride: Ride, dt: number): void {
    const { audio } = ride.services;
    const near = this.cats.filter((cat) => cat.position.z < ride.z + 3 && cat.position.z > ride.z - 45);
    let blocked = Infinity;
    for (const cat of near) {
      const ahead = ride.z - cat.position.z;
      const eye = cat.position.clone().setY(0.25);
      const watched = ahead > 0.5 && ahead < 24 && (ride.cart.lights(eye) > 0.05 || (ride.fast && ahead < 9));
      const isStaring = ahead > 0 && ahead < STANDS_AT && Math.abs(cat.position.x) < 0.75;
      if (watched || isStaring) {
        cat.watched += watched ? dt : dt * STARING;
        if (cat.watched > 0.35 && !cat.counted) {
          cat.counted = true;
          audio.read(cat.hall);
          audio.meow();
          // It has somewhere else to be, whether or not anybody goes on looking.
          if (Math.abs(cat.position.x) < 0.9) cat.goesTo = (cat.position.x < 0 ? -1 : 1) * this.random.range(1.15, 1.7);
        }
      } else if (!cat.counted) cat.watched = Math.max(0, cat.watched - dt);
      if (cat.goesTo !== undefined) this.trot(cat, cat.goesTo, dt);
      if (ahead > 0 && Math.abs(cat.position.x) < 0.75) blocked = Math.min(blocked, ahead);
    }
    ride.brakes.set("cats", blocked < STANDS_AT ? 0 : blocked < 5 ? 0.4 : 1);

    const before = this.heard;
    this.heard += dt;
    if (this.isTooting && before < HEARS.up && this.heard >= HEARS.up) {
      this.isTooting = false;
      audio.kettle(0.8);
    }
    this.breedIn -= dt;
    if (this.breedIn <= 0) {
      this.breedIn = 0.55;
      const parents = near.filter((cat) => !cat.counted && ride.z - cat.position.z > 5 && ride.cart.lights(cat.position.clone().setY(0.25)) < 0.02);
      const parent = parents[this.random.int(0, Math.max(0, parents.length - 1))];
      if (parent && !ride.isClaimed(Math.floor(-parent.position.z / HALL_LENGTH)) && this.cats.filter((cat) => cat.hall === parent.hall).length < Cats.PER_HALL) {
        this.add(parent.hall, this.random.range(-1.7, 1.7), parent.position.z + this.random.range(-1.6, 1.6));
        audio.scrape();
      }
    }
    if (!this.changed && near.length === 0) return;
    this.crowd.begin();
    this.isStill = ride.services.gfx.reducedMotion;
    for (const [i, cat] of near.entries()) {
      // Whoever is in the queue looks at the back of the one before it.
      if (cat.turn !== Math.PI) cat.turn = Math.atan2(-cat.position.x, ride.z + 0.5 - cat.position.z);
      this.crowd.add(at(cat.position.x, cat.position.y, cat.position.z, cat.turn, 1.75).scale(new THREE.Vector3(1, this.heightOf(i === near.length >> 1), 1)));
    }
    this.crowd.end();
    this.changed = false;
  }
  answerWhistle(inARow: number): void {
    this.heard = 0;
    this.isTooting = inARow % 3 === 0;
  }
  private heightOf(isLate: boolean): number {
    const since = this.heard - (isLate ? HEARS.late : 0);
    if (this.isStill || since < 0 || since > HEARS.up + HEARS.down + 0.3) return 1;
    const up = smoothstep(0, 0.18, since) * (1 - smoothstep(HEARS.up, HEARS.up + 0.2, since));
    const down = smoothstep(HEARS.up, HEARS.up + 0.25, since) * (1 - smoothstep(HEARS.up + HEARS.down, HEARS.up + HEARS.down + 0.3, since));
    return 1 + up * (HEARS.taller - 1) - down * (1 - HEARS.flatter);
  }
  private trot(cat: Cat, to: number, dt: number): void {
    const { position } = cat;
    const left = to - position.x;
    const step = TROT.speed * dt;
    position.x = Math.abs(left) <= step ? to : position.x + Math.sign(left) * step;
    position.y = 0.02 + Math.abs(Math.sin(left * 9)) * TROT.high;
    if (position.x !== to) return;
    position.y = 0.02;
    delete cat.goesTo;
  }
  dispose(): void {
    this.crowd.dispose();
  }
}

/** May 2022. Steam from the walls, as much of it as the real price of gas. */
export class GasLeak implements SetPiece {
  private static readonly COUNT = 260;
  private readonly points: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private pressure = 0;
  constructor() {
    const seeds = new Float32Array(GasLeak.COUNT * 3);
    for (let i = 0; i < seeds.length; i++) seeds[i] = Math.random();
    const geometry = new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(seeds, 3));
    this.points = new THREE.Points(
      geometry,
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        uniforms: { uTime: { value: 0 }, uPressure: { value: 0 }, uStart: { value: 0 }, uScale: { value: 700 } },
        vertexShader: /* glsl */ `
          uniform float uTime, uPressure, uStart, uScale; varying float vFade; varying float vSeed;
          void main() {
            float age = fract(position.x + uTime * (0.32 + position.y * 0.2));
            float jet = floor(position.z * 14.0);
            float side = mod(jet, 2.0) * 2.0 - 1.0;
            vec3 p = vec3(side * (3.1 - age * (1.5 + uPressure * 1.8)), 0.35 + age * age * 2.6 + fract(position.y * 7.0) * 0.25, uStart - jet * 3.6 - 4.0 + (fract(position.y * 13.0) - 0.5) * age * 1.6);
            vFade = sin(age * 3.1416) * step(fract(position.y * 31.0), uPressure); vSeed = position.y;
            vec4 view = viewMatrix * vec4(p, 1.0);
            gl_Position = projectionMatrix * view;
            gl_PointSize = min(520.0, uScale * (0.35 + age * 1.3) / max(0.6, -view.z));
            vFade *= smoothstep(0.8, 3.0, -view.z);
          }
        `,
        fragmentShader: /* glsl */ `
          varying float vFade, vSeed;
          void main() {
            vec2 p = gl_PointCoord - 0.5; float r = length(p) * 2.0;
            float puff = smoothstep(1.0, 0.0, r) * (0.75 + 0.25 * sin(p.x * 9.0 + vSeed * 40.0) * cos(p.y * 11.0 - vSeed * 17.0));
            gl_FragColor = vec4(vec3(0.33, 0.27, 0.21), puff * vFade * 0.2);
          }
        `,
      }),
    );
    this.points.frustumCulled = false;
  }
  start(ride: Ride): void {
    ride.scene.add(this.points);
  }
  update(ride: Ride, dt: number): void {
    const uniforms = this.points.material.uniforms;
    const goal = clamp(Math.log(Math.max(1, ride.hall.data.baseFee) / 120) / Math.log(8600 / 120), 0, 1);
    this.pressure = approach(this.pressure, goal, 1, dt);
    uniforms["uTime"]!.value += dt;
    uniforms["uPressure"]!.value = this.pressure;
    // Steps by whole pairs of vents, so they stay put as the cart goes by.
    uniforms["uStart"]!.value = Math.ceil(ride.z / 7.2) * 7.2;
    uniforms["uScale"]!.value = ride.services.gfx.drawnHeight;
    ride.services.audio.setSteam(this.pressure * 0.22);
  }
  fact({ hall }: Ride): string {
    return `a place costs ${Math.round(hall.data.baseFee).toLocaleString("en-US")}`;
  }
  dispose(): void {
    this.points.geometry.dispose();
    this.points.material.dispose();
  }
}
