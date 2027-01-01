import * as THREE from "three";
import { approach, clamp, Random, smoothstep } from "../engine/math.ts";
import { Crowd, type Model } from "../world/assets.ts";
import { HALL_LENGTH } from "../world/hall-light.ts";
import type { Ride } from "./ride.ts";
import { springs } from "./rooms/people.ts";
import { at, type SetPiece } from "./set-piece.ts";

interface Cat {
  position: THREE.Vector3;
  turn: number;
  hall: number;
  watched: number;
  counted: boolean;
  /** How many steps it takes to a metre, compared with the others. */
  steps: number;
  /** Seconds since it has come out from behind another, and where it was then. */
  born?: { age: number; from: THREE.Vector3 };
  /** Seconds since it has made room for one of those. */
  aside: number;
  /** Where it trots to: beside the track once it has been seen on it, or to a place of its own. */
  trots?: Trot;
}
interface Trot {
  to: THREE.Vector3;
  /** Seconds since it has made up its mind, and metres a second. */
  age: number;
  speed: number;
  /** Which way it goes, and how far it has turned to there. */
  heading: number;
  turned: number;
}
/** A cat that has been seen leaves: it ducks, turns to where it goes, and is under way. Metres, seconds, and metres a second, also for each second. `hops` is for each metre. */
const TROT = { speed: 2.4, faster: 12, slower: 9, high: 0.09, hops: 4.5, ducks: 0.12, flat: 0.85, turns: 0.15, turnsBack: 0.3 };
/** One that is new comes out from behind another, a little of the way to its own place at first. Metres, seconds, and shares of its height. */
const COMES = { behind: 0.35, out: 0.48, seconds: 0.4, small: 0.55, aside: 0.04 };
/** From how near a cat gives way by itself, in metres. */
const GIVES_WAY = 2.3;
/** Halls, and metres. */
const QUEUES = [[6, 6]] as const;
/** How slowly the wagon comes up to a cat on the line. It never has to stand: a cat that is this close gets up. */
const CREEPS = 0.3;
const QUEUES_APART = 2.6;
/** What they all do when they hear a whistle, but one, who is late: seconds in which they sit up, and in which they have had enough of it. */
const HEARS = { up: 1.5, down: 1.2, late: 0.8, taller: 1.3, flatter: 0.62 };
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
    for (let hall = 1; hall < 8; hall += 1) if (!ride.isClaimed(hall, 0)) this.add(hall, this.random.range(-0.5, 0.5), -hall * HALL_LENGTH - this.random.range(2, 11));
    // The queue for the counter where he only wants to send some money: one behind another, and nobody else gets in.
    for (const [first, last] of QUEUES) for (let z = -first * HALL_LENGTH - 1.5; z > -(last + 1) * HALL_LENGTH + 1; z -= QUEUES_APART) this.cats.push({ position: new THREE.Vector3(1.5, 0.02, z), turn: Math.PI, hall: Math.floor(-z / HALL_LENGTH), watched: 0, counted: true, steps: 1, aside: Infinity });
  }
  private add(hall: number, x: number, z: number): Cat {
    const cat: Cat = { position: new THREE.Vector3(x, floorAt(x), z), turn: 0, hall, watched: 0, counted: false, steps: 0.88 + 0.24 * ((this.cats.length * 0.618) % 1), aside: Infinity };
    this.cats.push(cat);
    this.changed = true;
    return cat;
  }
  /** One more, out from behind one that is there. */
  private breed(parent: Cat, x: number, z: number, isStill: boolean): Cat {
    const cat = this.add(parent.hall, x, z);
    if (isStill) return cat;
    const to = cat.position.clone();
    const from = parent.position.clone();
    from.z -= COMES.behind;
    cat.born = { age: 0, from };
    cat.position.copy(from);
    cat.trots = trotTo(cat, to);
    parent.aside = 0;
    return cat;
  }
  update(ride: Ride, dt: number): void {
    const { audio } = ride.services;
    const near = this.cats.filter((cat) => cat.position.z < ride.z + 3 && cat.position.z > ride.z - 45);
    let blocked = Infinity;
    for (const cat of near) {
      const ahead = ride.z - cat.position.z;
      const eye = cat.position.clone().setY(0.25);
      const watched = ahead > 0.5 && ahead < 24 && ride.cart.lights(eye) > 0.05;
      const isStaring = ahead > 0 && ahead < GIVES_WAY && Math.abs(cat.position.x) < 0.75;
      if (watched || isStaring) {
        cat.watched += dt;
        if (cat.watched > 0.35 && !cat.counted) {
          cat.counted = true;
          audio.read(cat.hall);
          audio.meow();
        }
      } else if (!cat.counted) cat.watched = Math.max(0, cat.watched - dt);
      cat.aside += dt;
      if (cat.born) comesOut(cat, cat.born, dt);
      else if (cat.trots) trot(cat, cat.trots, dt);
      // It has somewhere else to be, whether or not anybody goes on looking.
      else if (cat.counted && Math.abs(cat.position.x) < 0.9) cat.trots = trotTo(cat, new THREE.Vector3((cat.position.x < 0 ? -1 : 1) * this.random.range(1.15, 1.7), 0.02, cat.position.z));
      if (ahead > 0 && Math.abs(cat.position.x) < 0.75) blocked = Math.min(blocked, ahead);
    }
    ride.brakes.set("cats", blocked < GIVES_WAY ? CREEPS : blocked < 5 ? 0.6 : 1);

    const before = this.heard;
    this.heard += dt;
    if (this.isTooting && before < HEARS.up && this.heard >= HEARS.up) {
      this.isTooting = false;
      audio.kettle(0.8);
    }
    this.breedIn -= dt;
    if (this.breedIn <= 0) {
      this.breedIn = 0.55;
      const parents = near.filter((cat) => !cat.counted && !cat.trots && ride.z - cat.position.z > 5 && ride.cart.lights(cat.position.clone().setY(0.25)) < 0.02);
      const parent = parents[this.random.int(0, Math.max(0, parents.length - 1))];
      if (parent && !ride.isClaimed(Math.floor(-parent.position.z / HALL_LENGTH), 0) && this.cats.filter((cat) => cat.hall === parent.hall).length < Cats.PER_HALL) {
        near.push(this.breed(parent, this.random.range(-1.7, 1.7), parent.position.z + this.random.range(-1.6, 1.6), ride.services.gfx.reducedMotion));
        audio.scrape();
      }
    }
    if (!this.changed && near.length === 0) return;
    this.crowd.begin();
    this.isStill = ride.services.gfx.reducedMotion;
    for (const [i, cat] of near.entries()) {
      // Whoever is in the queue looks at the back of the one before it.
      if (cat.turn !== Math.PI) cat.turn = Math.atan2(-cat.position.x, ride.z + 0.5 - cat.position.z);
      const { position: { x, y, z }, turn, trots } = cat;
      const facing = trots ? turn + Math.atan2(Math.sin(trots.heading - turn), Math.cos(trots.heading - turn)) * trots.turned : turn;
      const aside = COMES.aside * Math.sin(clamp(cat.aside / (COMES.seconds * 1.5), 0, 1) * Math.PI);
      const { wide, tall } = shapeOf(cat);
      this.crowd.add(at(x + aside, y, z, facing, 1.75).scale(new THREE.Vector3(wide, tall * this.heightOf(i === near.length >> 1), wide)));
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
  dispose(): void {
    this.crowd.dispose();
  }
}

/** The bed of the track is a little higher than the floor beside it. */
const floorAt = (x: number): number => 0.02 + 0.08 * (1 - smoothstep(0.72, 0.9, Math.abs(x)));
const trotTo = ({ position }: Cat, to: THREE.Vector3): Trot => ({ to, age: 0, speed: 0, heading: Math.atan2(to.x - position.x, to.z - position.z), turned: 0 });
/** Out from behind another, on the way to a place of its own. */
function comesOut(cat: Cat, born: NonNullable<Cat["born"]>, dt: number): void {
  const { position, trots } = cat;
  born.age += dt;
  const way = trots!.to.clone().sub(born.from).setY(0);
  position.copy(born.from).addScaledVector(way.normalize(), Math.min(COMES.out, trots!.to.distanceTo(born.from)) * smoothstep(0, COMES.seconds, born.age));
  position.y = floorAt(position.x);
  if (born.age < COMES.seconds) return;
  delete cat.born;
  cat.trots = trotTo(cat, trots!.to);
}
function trot(cat: Cat, way: Trot, dt: number): void {
  const { position, steps } = cat;
  way.age += dt;
  const left = Math.hypot(way.to.x - position.x, way.to.z - position.z);
  if (left < 1e-3) {
    position.set(way.to.x, floorAt(way.to.x), way.to.z);
    way.turned -= dt / TROT.turnsBack;
    if (way.turned <= 0) delete cat.trots;
    return;
  }
  const { ducks, turns } = TROT;
  way.turned = clamp((way.age - ducks) / turns, 0, 1);
  if (way.age < ducks + turns) return;
  way.speed = Math.min(TROT.speed, way.speed + TROT.faster * dt, Math.sqrt(2 * TROT.slower * left) + 0.01);
  const step = Math.min(left, way.speed * dt);
  position.x += ((way.to.x - position.x) / left) * step;
  position.z += ((way.to.z - position.z) / left) * step;
  // It begins somewhere in a bound, so that it ends in none, and only gets off the floor as it gets under way.
  position.y = floorAt(position.x) + Math.sin((left - step) * TROT.hops * steps) ** 2 * TROT.high * Math.min(1, way.speed / TROT.speed);
}
/** How wide and how tall a cat is, of its size: small as long as it comes out, and flat before it is off. */
function shapeOf({ born, trots }: Cat): { wide: number; tall: number } {
  if (born) {
    const { small } = COMES;
    return { wide: small + (1 - small) * smoothstep(0, COMES.seconds, born.age), tall: small + (1 - small) * springs(clamp(born.age / COMES.seconds, 0, 1)) };
  }
  if (!trots || trots.speed > 0) return { wide: 1, tall: 1 };
  const { ducks, turns, flat } = TROT;
  return { wide: 1, tall: 1 - (1 - flat) * smoothstep(0, ducks, trots.age) * (1 - smoothstep(ducks, ducks + turns, trots.age)) };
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
    return `the price of a place: ${Math.round(hall.data.baseFee).toLocaleString("en-US")}`;
  }
  dispose(): void {
    this.points.geometry.dispose();
    this.points.material.dispose();
  }
}
